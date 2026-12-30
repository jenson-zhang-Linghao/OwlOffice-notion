// Built into OwlOffice Cloud. This entry point never opens the standalone
// editor database or creates an independent user, ACL or session.
import { createHash, randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { Hocuspocus, IncomingMessage, MessageType } from '@hocuspocus/server'
import * as Y from 'yjs'
import { initialState } from './seed.mjs'
import { versions } from './versions.mjs'
import { images } from './images.mjs'
import { watch } from './notices.mjs'

const extension = /\.(?:owd|owldoc)$/i
export const blockFile = name => extension.test(name)
const titleOf = name => name.replace(extension,'')
export const blankBlock = name => initialState(titleOf(name))
const editable = d => ['owner','admin','editor'].includes(d.role)
const grant = d => d.id + '-' + (editable(d) ? 'write' : 'read')
const color = id => ['#5266df','#12877e','#a056cd','#d76c37','#b64d81','#387fbb'][parseInt(id.slice(0,4),16)%6]
const person = row => ({ id:row.id, name:row.name, color:row.block_color || color(row.id) })
const iso = ms => new Date(Number(ms)).toISOString()
const today = () => new Date().toISOString()

// The file name belongs to Cloud. Only stamp it onto a detached snapshot.
// An offline replica's meta.title must never rename the live Cloud file.
function stamp(state, name) {
  const copy = new Y.Doc()
  try {
    Y.applyUpdate(copy,state)
    const meta = copy.getMap('meta')
    if (meta.get('title') === titleOf(name)) return state
    meta.set('title',titleOf(name))
    return Buffer.from(Y.encodeStateAsUpdate(copy))
  } finally { copy.destroy() }
}
const cookie = headers => headers.cookie?.match(/(?:^|; *)owl_cloud=([a-f0-9]+)/)?.[1] || ''
export const blockSchema = `
  ALTER TABLE users ADD COLUMN IF NOT EXISTS block_color text;
  CREATE TABLE IF NOT EXISTS cloud_block_imports (
    digest text PRIMARY KEY, created timestamptz DEFAULT now(), manifest jsonb NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cloud_block_versions (
    id text PRIMARY KEY, doc text REFERENCES docs ON DELETE CASCADE, revision integer NOT NULL,
    state bytea NOT NULL, kind text NOT NULL, name text NOT NULL, created text NOT NULL
  );
  ALTER TABLE cloud_block_versions ADD COLUMN IF NOT EXISTS imported boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS block_versions_doc ON cloud_block_versions(doc,revision);
  -- Only rename native documents. Keep old names when an occupied target
  -- or a case-variant sibling would cause a collision.
  UPDATE docs d SET name=left(d.name,-7)||'.owd',version=d.version+1
    WHERE lower(right(d.name,7))='.owldoc' AND length(d.name)>7 AND d.deleted IS NULL
      AND EXISTS (SELECT 1 FROM cloud_block_versions v WHERE v.doc=d.id)
      AND NOT EXISTS (SELECT 1 FROM docs x WHERE x.id<>d.id AND x.space=d.space
        AND x.parent IS NOT DISTINCT FROM d.parent AND x.deleted IS NULL
        AND lower(x.name) IN (lower(d.name),lower(left(d.name,-7)||'.owd')));
  CREATE TABLE IF NOT EXISTS cloud_block_assets (
    doc text REFERENCES docs ON DELETE CASCADE, id text, mime text NOT NULL, bytes bytea NOT NULL,
    PRIMARY KEY(doc,id)
  );
  CREATE TABLE IF NOT EXISTS cloud_notices (
    id text PRIMARY KEY, doc text REFERENCES docs ON DELETE CASCADE, recipient text REFERENCES users,
    actor text REFERENCES users, kind text NOT NULL, target text NOT NULL, created text NOT NULL, seen boolean DEFAULT false
  );
  CREATE INDEX IF NOT EXISTS cloud_notice_user ON cloud_notices(recipient,created);
`

// Use the same access computation as /api/file, including ancestry, archive,
// explicit team roles and live external-link receipts.
const visible = `(cloud_effective(m.role,u.id,d.limits,d.archived) IS NOT NULL OR (k.link=d.share AND d.live))`
const joins = `LEFT JOIN members m ON m.space=d.space AND m.user_id=u.id
  LEFT JOIN marks k ON k.doc=d.id AND k.user_id=u.id`

export function blockStorage({ offers, check, all, get, run, transaction, readable, userFor, checkSize, read, replace }) {
  const listeners = new Set()
  const changes = () => { for (const f of listeners) f() }
  async function inspect(uid, id, write = false) {
    const d = await readable(uid,id)
    check(!d.folder && blockFile(d.name) && (!write || editable(d)))
    return d
  }
  async function snapshot(doc, revision, state, kind, name) {
    if (kind === 'named' || kind === 'backup') {
      const row = await get('SELECT name FROM docs WHERE id=$1',doc)
      state = stamp(state,row.name)
    }
    await run('INSERT INTO cloud_block_versions VALUES ($1,$2,$3,$4,$5,$6,$7)',randomUUID(),doc,revision,state,kind,name,today())
  }
  async function revision(id) {
    return (await get('SELECT max(revision) AS rev FROM cloud_block_versions WHERE doc=$1',id)).rev
  }
  async function save(id, document, expected, notices) {
    const binary = Buffer.from(Y.encodeStateAsUpdate(document))
    const tree = document.getXmlFragment('body')
    const text = []
    for (const node of tree.createTreeWalker(() => true)) {
      if (node instanceof Y.XmlText) text.push(node.toDelta().map(part => part.insert).join(''))
      if (node.nodeName === 'mention') text.push('@' + node.getAttribute('label'))
    }
    return transaction(async () => {
      // These edits were accepted while the writer was authorized. A subsequent
      // move or trash operation must not discard the pending debounce tail.
      const row = await get('SELECT * FROM docs WHERE id=$1',id)
      if (!row) return null
      check(await revision(id) === expected,'文档修订发生冲突',409)
      const state = stamp(binary,row.name)
      const assets = await get('SELECT coalesce(sum(octet_length(bytes)),0)::int AS size FROM cloud_block_assets WHERE doc=$1',id)
      const size = state.length + assets.size
      await checkSize(row.space,size-row.size)
      const updated = Date.now()
      await replace(row,state,size,text.join(' ').replaceAll('\u0000','').slice(0,120000),updated)
      const rev = expected + 1
      await snapshot(id,rev,state,'auto','自动保存')
      await run("DELETE FROM cloud_block_versions WHERE doc=$1 AND kind='auto' AND NOT imported AND revision<=$2",id,rev-50)
      for (const [,actor,recipient,kind,target,key] of notices) {
        if (actor === recipient) continue
        const event = createHash('sha256').update(JSON.stringify([id,recipient,key])).digest('hex')
        await run(`INSERT INTO cloud_notices(id,doc,actor,recipient,kind,target,created)
          SELECT $1,d.id,$2,u.id,$3,$4,$5 FROM cloud_docs d JOIN users u ON u.id=$6 ${joins}
          WHERE d.id=$7 AND d.deleted IS NULL AND ${visible} ON CONFLICT DO NOTHING`,
          event,actor,kind,target,today(),recipient,id)
      }
      return { revision:rev, updated:iso(updated) }
    })
  }
  return {
    offers, inspect, listeners, changes, revision, snapshot, save, userFor,
    async load(id) {
      return transaction(async () => {
        const d = await get('SELECT * FROM docs WHERE id=$1 AND deleted IS NULL',id)
        check(d && d.path && blockFile(d.name))
        return { state:await read(d), revision:await revision(id), owner:d.creator }
      })
    },
    version: (id,key) => get('SELECT state FROM cloud_block_versions WHERE doc=$1 AND id=$2',id,key),
    versions: id => all('SELECT id,revision,kind,name,created FROM cloud_block_versions WHERE doc=$1 ORDER BY revision DESC,created DESC',id),
    async profile(uid) {
      return person(await get('SELECT id,name,block_color FROM users WHERE id=$1',uid))
    },
    async members(uid,d) {
      if (!d.role) return [await this.profile(uid)]
      const rows = await all(`SELECT u.id,u.name,u.block_color FROM cloud_docs d CROSS JOIN users u ${joins}
        WHERE d.id=$1 AND m.role IS NOT NULL AND ${visible} ORDER BY u.name`,d.id)
      return rows.map(person)
    },
    async notifications(uid) {
      return all(`SELECT n.id,n.doc,n.target,n.kind,n.seen,n.created,d.name AS title,a.name
        FROM cloud_notices n JOIN users a ON n.actor=a.id JOIN users u ON n.recipient=u.id
        JOIN cloud_docs d ON d.id=n.doc ${joins}
        WHERE u.id=$1 AND d.deleted IS NULL AND ${visible} ORDER BY n.seen,n.created DESC LIMIT 100`,uid)
    },
    mark: (uid,key) => run("UPDATE cloud_notices SET seen=true WHERE recipient=$1 AND (id=$2 OR $3='all')",uid,key,key),
    starred: async (uid,id) => !!(await get('SELECT star FROM marks WHERE user_id=$1 AND doc=$2',uid,id))?.star,
    image: (id,key) => get('SELECT mime,bytes FROM cloud_block_assets WHERE doc=$1 AND id=$2',id,key),
    putImage: (uid,session,id,key,mime,bytes) => transaction(async () => {
      check(await userFor(session) === uid)
      const d = await inspect(uid,id,true)
      if (await get('SELECT 1 FROM cloud_block_assets WHERE doc=$1 AND id=$2',id,key)) return
      await checkSize(d.space,bytes.length)
      await run('INSERT INTO cloud_block_assets VALUES ($1,$2,$3,$4)',id,key,mime,bytes)
      await run('UPDATE docs SET size=size+$1 WHERE id=$2',bytes.length,id)
    }),
  }
}

export function cloudCollaboration(store, { check, json, body, publicOrigin }) {
  const rooms = new WeakMap()
  const feeds = new Set()
  function signal(uid) {
    for (const feed of feeds) if (!uid || feed.uid === uid) feed.res.write('data: refresh\n\n')
  }
  async function allowed(ctx,id) {
    if (!ctx || ctx.invalid || await store.userFor(ctx.session) !== ctx.user.id) return false
    try {
      const d = await store.inspect(ctx.user.id,id)
      return !ctx.invalid && grant(d) === ctx.grant
    } catch { return false }
  }
  function deny(conn) {
    conn.context.invalid = true
    conn.readOnly = true
    conn.sendStateless('access')
    conn.webSocket.close(4003,'Cloud access changed')
  }
  const collab = new Hocuspocus({
    debounce:350, maxDebounce:1800,
    async onAuthenticate({ requestHeaders, documentName, token, connectionConfig }) {
      const session = cookie(requestHeaders)
      const uid = await store.userFor(session)
      if (!uid) throw { reason:'signed-out' }
      const d = await store.inspect(uid,documentName)
      if (token !== uid + ':' + grant(d)) throw { reason:'access-changed' }
      connectionConfig.readOnly = !editable(d)
      return { session, user:await store.profile(uid), grant:grant(d) }
    },
    async beforeHandleMessage({ context, documentName, update, connection }) {
      const packet = new IncomingMessage(update)
      packet.readVarString()
      const kind = packet.readVarUint()
      // Preserve arrival order even when database checks finish at different times.
      context.tail = (context.tail || Promise.resolve()).then(async () => {
        if (context.invalid || kind === MessageType.BroadcastStateless ||
          ([MessageType.Sync,MessageType.SyncReply].includes(kind) && !await allowed(context,documentName))) {
          deny(connection)
          throw { code:4003, reason:'access-changed' }
        }
      })
      await context.tail
    },
    async onLoadDocument({ document, documentName }) {
      const record = await store.load(documentName)
      Y.applyUpdate(document,record.state)
      const room = { revision:record.revision, owner:record.owner, dirty:false, generation:0, queue:[] }
      rooms.set(document,room)
      watch(document,room)
      document.awareness.on('change',({ added,updated },socket) => {
        const conn = document.getConnections().find(c => c.webSocket === socket)
        if (conn) for (const id of [...added,...updated]) {
          const state = document.awareness.getStates().get(id)
          if (state) state.user = conn.context.user
        }
      })
    },
    async onChange({ document }) {
      const room = rooms.get(document)
      room.generation++
      if (!room.dirty) document.broadcastStateless('saving')
      room.dirty = true
    },
    async onStoreDocument({ document, documentName }) {
      const room = rooms.get(document)
      const generation = room.generation
      const notices = room.queue.slice()
      try {
        const result = await store.save(documentName,document,room.revision,notices)
        if (!result) return
        room.revision = result.revision
        room.queue.splice(0,notices.length)
        for (const uid of new Set(notices.map(n => n[2]))) signal(uid)
        if (generation === room.generation) {
          room.dirty = false
          document.broadcastStateless(JSON.stringify(result))
        }
      } catch (e) {
        console.error('块文档保存失败',e.message)
        document.broadcastStateless('error')
        if (e.status !== 409 && e.status !== 413) collab.storeDocumentHooks(document,{ document, documentName })
      }
    },
  })
  async function refresh(changed = true) {
    if (changed) signal()
    for (const room of collab.documents.values()) {
      for (const conn of room.getConnections()) {
        try {
          if (!await allowed(conn.context,room.name)) deny(conn)
          else if (changed) {
            conn.context.user = await store.profile(conn.context.user.id)
            conn.sendStateless('cloud')
          }
        } catch { deny(conn) }
      }
    }
    for (const feed of feeds) {
      if (await store.userFor(feed.session) !== feed.uid) feed.res.end('data: logout\n\n')
      else if (!changed) feed.res.write(': keepalive\n\n')
    }
  }
  const update = () => refresh().catch(e => console.error('Cloud access refresh',e.message))
  const sockets = new WebSocketServer({ noServer:true,maxPayload:8*1024*1024 })
  function attach(server) {
    store.listeners.add(update)
    const timer = setInterval(() => refresh(false).catch(console.error),5000)
    timer.unref()
    server.on('upgrade',(req,socket,head) => {
      if (req.url !== '/api/blocks/collab') return
      if ((!publicOrigin && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)) ||
        req.headers.origin !== (publicOrigin || 'http://' + req.headers.host) || !cookie(req.headers)) return socket.destroy()
      sockets.handleUpgrade(req,socket,head,ws => collab.handleConnection(ws,req))
    })
    const shutdown = async () => {
      clearInterval(timer)
      store.listeners.delete(update)
      for (const feed of feeds) feed.res.end()
      for (const ws of sockets.clients) ws.terminate()
      sockets.close()
      while (collab.documents.size) await new Promise(r => setTimeout(r,25))
    }
    let stop
    server.closeBlocks = () => stop ??= shutdown()
    server.once('close',server.closeBlocks)
  }
  async function api(req,res,url,uid,session) {
    const path = url.pathname.slice('/api/blocks/'.length)
    check(req.method === 'GET' || req.method === 'POST' || req.method === 'HEAD','请求不支持',405)
    const post = req.method === 'POST'
    if (path === 'events' && !post) {
      res.writeHead(200,{'Content-Type':'text/event-stream'})
      const feed = { uid,session,res }
      feeds.add(feed)
      res.on('close',() => feeds.delete(feed))
      return res.write('data: refresh\n\n')
    }
    if (path === 'notifications') {
      if (post) {
        const { id } = await body(req)
        await store.mark(uid,String(id))
        signal(uid)
      }
      return json(res,{ items:await store.notifications(uid), offers:await store.offers(uid) })
    }
    const match = path.match(/^documents\/([a-f0-9-]+)(?:\/(versions|share|images)(?:\/([a-f0-9-]+))?)?$/)
    check(match,'文档接口不存在',404)
    const [,id,action,key] = match
    const d = await store.inspect(uid,id,post || action === 'versions')
    if (action === 'versions') {
      res.setHeader('Content-Type','application/json')
      return versions(req,res,[null,id,key],store,collab,rooms,() => allowed({ session,user:{id:uid},grant:grant(d) },id))
    }
    if (action === 'images') {
      req.url = '/api/images' + (key ? '/' + key : '')
      return images(req,res,{
        image: asset => store.image(id,asset),
        putImage: (...args) => store.putImage(uid,session,id,...args),
      },() => true)
    }
    check(!post, '请求不支持',405)
    if (action === 'share') return json(res,{ members:await store.members(uid,d) })
    return json(res,{
      filename:d.name, user:await store.profile(uid), starred:await store.starred(uid,id), doc:{
        id,title:titleOf(d.name),kind:'blank',updated:iso(d.changed),
        role:editable(d) ? 'editor' : 'viewer', grant_id:grant(d),
      },
    })
  }
  return { attach,api }
}
