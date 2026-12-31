import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { Hocuspocus, IncomingMessage, MessageType } from '@hocuspocus/server'
import * as Y from 'yjs'
import sirv from 'sirv'
import { access, writable, json, body, comment, check } from './access.mjs'
import { versions } from './versions.mjs'
import { images } from './images.mjs'
import { openStore } from './store.mjs'

const store = await openStore()
const rooms = new WeakMap()
const collab = new Hocuspocus({
  debounce: 350,
  maxDebounce: 1800,
  async onAuthenticate({ requestHeaders, documentName, token, connectionConfig }) {
    const auth = await acl.session(requestHeaders)
    const grant = auth && await acl.grant(documentName, auth.user.id)
    if (!grant || token !== auth.user.id + ':' + grant.grant_id) throw { reason: 'access-denied' }
    connectionConfig.readOnly = !writable(grant.role)
    return { ...auth, grant: grant.grant_id, expires: Math.min(auth.expires, grant.expires ? Date.parse(grant.expires) : Infinity) }
  },
  async beforeHandleMessage({ context, documentName, requestHeaders, update }) {
    const message = new IncomingMessage(update)
    message.readVarString()
    // Save status and access changes are server-originated events.
    if (message.readVarUint() === MessageType.BroadcastStateless) throw { code: 4003, reason: 'reserved' }
    // Recheck after the asynchronous room load. All later role/session
    // changes invalidate open connections synchronously on this instance.
    context.ready ??= Promise.all([acl.session(requestHeaders),acl.grant(documentName,context.user.id)])
    const [session,grant] = await context.ready
    if (context.invalid || !session || context.expires <= Date.now() || grant?.grant_id !== context.grant)
      throw { code: 4003, reason: 'access-denied' }
  },
  async onLoadDocument({ documentName, document }) {
    const record = await store.load(documentName)
    if (record?.schema_version !== 1) throw new Error('Unknown document or schema')
    Y.applyUpdate(document, record.state)
    const room = { generation: 0, revision: record.revision, dirty: false, queue: [], owner: await acl.owner(documentName) }
    rooms.set(document, room)
    acl.watch(document, room)
    document.awareness.on('change', ({ added, updated }, socket) => {
      const connection = document.getConnections().find(c => c.webSocket === socket)
      if (!connection) return
      for (const id of [...added, ...updated]) {
        const state = document.awareness.getStates().get(id)
        if (state) state.user = connection.context.user
      }
    })
  },
  async onChange({ document }) {
    const room = rooms.get(document)
    room.generation++
    if (!room.dirty) document.broadcastStateless('saving')
    room.dirty = true
  },
  async onStoreDocument({ documentName, document }) {
    const room = rooms.get(document)
    const generation = room.generation
    const title = String(document.getMap('meta').get('title') || '未命名文档').slice(0, 100)
    const state = Buffer.from(Y.encodeStateAsUpdate(document))
    try {
      const notices = room.queue.slice()
      const saved = await store.save(documentName, title, state)
      room.revision = saved.revision
      for (const args of notices) await acl.notify(...args)
      room.queue.splice(0,notices.length)
      if (generation === room.generation) {
        room.dirty = false
        document.broadcastStateless(JSON.stringify(saved))
      }
    } catch (error) {
      console.error('Storage failed', error)
      document.broadcastStateless('error')
      // Keep the room alive until its latest state can be persisted.
      collab.storeDocumentHooks(document, { document, documentName })
    }
  },
})

const acl = await access(store, collab)
const dev = process.argv.includes('--dev')
const vite = dev && await (await import('vite')).createServer({
  server: { middlewareMode: true, hmr: false, fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/*.sqlite*', '**/legacy-import.txt'] } },
})
const serve = vite ? vite.middlewares : sirv(fileURLToPath(new URL('../dist/', import.meta.url)), { single: true, etag: true })
const host = '127.0.0.1'
function allowed(req) {
  const origin = req.headers.origin
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host) && (!origin || origin === 'http://' + req.headers.host)
}
const server = createServer(async (req, res) => {
  if (!allowed(req)) return res.writeHead(403).end()
  if (!req.url.startsWith('/api/')) return serve(req, res)
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  try {
    const auth = await acl.session(req.headers)
    const account = req.url.match(/^\/api\/account\/([a-z]+)$/)
    const expected = req.headers['x-owl-account']
    if (expected) check(auth?.user.id === expected, 401, '账号已切换，请刷新页面')
    if (account) return await acl.account(req,res,auth,account[1])
    check(auth,401,'请登录')
    const { user } = auth
    if (req.url === '/api/events') return acl.subscribe(res, auth)
    if (req.url === '/api/notifications') return await acl.inbox(req,res,user.id)
    if (req.url === '/api/join') return await acl.join(req,res,user)
    if (req.url === '/api/documents') {
      if (req.method === 'GET') return json(res, await acl.list(user.id))
      if (req.method === 'POST') {
        const created = await acl.create(user.id)
        acl.push(user.id)
        return json(res,created)
      }
      check(false,405)
    }
    if (req.url.startsWith('/api/images')) {
      const doc = req.headers['x-owl-document']
      if (req.method === 'POST') check(doc && writable((await acl.grant(doc,user.id))?.role))
      return await images(req,res,store,asset => req.method === 'POST' ? acl.ref(doc,asset) : acl.image(user.id,asset))
    }
    const route = req.url.match(/^\/api\/documents\/([a-f0-9-]+)\/(share|comments|versions)(?:\/([a-f0-9-]+))?$/)
    check(route,404,'接口不存在')
    const [,id,action,version] = route
    const input = action === 'comments' ? await body(req, 100000) : null
    const grant = await acl.grant(id,user.id)
    check(grant)
    if (action === 'share') return await acl.share(req,res,user,id,grant.role)
    if (action === 'comments') {
      check(req.method === 'POST' && grant.role !== 'viewer')
      const room = collab.documents.get(id)
      check(room,409,'请重新连接后再提交')
      comment(room,input,user)
      return json(res,{})
    }
    check(writable(grant.role))
    return await versions(req,res,[null,id,version],store,collab,rooms,async () =>
      (await acl.session(req.headers))?.user.id === user.id && (await acl.grant(id,user.id))?.grant_id === grant.grant_id)
  } catch (error) {
    if (!error.status) console.error(error)
    if (!res.headersSent) res.writeHead(error.status || 500)
    json(res,{ error: error.status ? error.message : '服务暂时不可用' })
  }
})
const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
server.on('upgrade', (req, socket, head) => {
  if (!allowed(req) || req.url !== '/collab') return socket.destroy()
  sockets.handleUpgrade(req, socket, head, ws => collab.handleConnection(ws, req))
})
server.on('error', error => {
  if (error.code !== 'EADDRINUSE') throw error
  console.error('端口已被占用，请通过 PORT 环境变量指定其他端口。')
  process.exit(1)
})
server.listen(Number(process.env.PORT || 5182), host, () => {
  console.log('OwlOffice http://' + host + ':' + server.address().port)
})

async function stop() {
  acl.stop()
  server.close()
  for (const socket of sockets.clients) socket.terminate()
  sockets.close()
  while (collab.documents.size > 0) await new Promise(resolve => setTimeout(resolve, 25))
  if (vite) await vite.close()
  await store.close()
  process.exit(0)
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
