import { watch } from './notices.mjs'
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as Y from 'yjs'
import { examples } from './seed.mjs'

const derive = promisify(scrypt)
const day = 86400000
const secret = () => randomBytes(32).toString('hex')
const digest = value => createHash('sha256').update(value).digest('hex')
const now = () => new Date().toISOString()
const roles = ['viewer', 'commenter', 'editor']
export const writable = role => role === 'owner' || role === 'editor'
export function check(ok, status = 403, message = '没有此操作的权限') {
  if (!ok) throw Object.assign(new Error(message), { status })
}
export async function body(req, max = 8192) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415, '需要 JSON 数据')
  let raw = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    raw += part
    check(raw.length <= max, 413, '内容过长')
  }
  let data
  try { data = JSON.parse(raw) } catch {}
  check(data && typeof data === 'object', 400, '请求格式有误')
  return data
}
export function json(res, data) { res.end(JSON.stringify(data)) }
function profile(input) {
  const name = String(input.name || '').trim()
  check(name && name.length <= 20, 400, '请输入 1 至 20 字的昵称')
  const color = /^#[a-f0-9]{6}$/i.test(input.color) ? input.color : '#5266df'
  return { name, color }
}
async function passwordHash(value, salt) {
  check(typeof value === 'string' && value.length >= 8 && value.length <= 128, 400, '密码需要 8 至 128 个字符')
  return derive(value, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 })
}
const sessionKey = headers => digest(headers.cookie?.match(/(?:^|; *)owl_session=([0-9a-f]{64})(?:;|$)/)?.[1] || '')
const publicUser = ({ id, name, color, login }) => ({ id, name, color, login })
const active = "(m.source='' OR EXISTS (SELECT 1 FROM owl_links l WHERE l.doc=m.doc AND l.token=m.source AND l.expires > "
const schema = [
  'owl_users (id TEXT PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL)',
  'owl_sessions (digest TEXT PRIMARY KEY, uid TEXT NOT NULL, expires TEXT NOT NULL)',
  "owl_members (doc TEXT NOT NULL, uid TEXT NOT NULL, role TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', grant_id TEXT NOT NULL, PRIMARY KEY(doc,uid))",
  'owl_links (doc TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, role TEXT NOT NULL, expires TEXT NOT NULL)',
  'owl_notices (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, doc TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, created TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)',
  'owl_image_refs (asset TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(asset,doc))',
  'owl_legacy (doc TEXT PRIMARY KEY)',
]

export async function access(store, collab) {
  const { run } = store
  const first = async (sql, args) => (await run(sql, args))[0]
  for (const table of schema) await run('CREATE TABLE IF NOT EXISTS ' + table)
  await run('CREATE INDEX IF NOT EXISTS owl_notices_user ON owl_notices(recipient,created)')
  await run('CREATE INDEX IF NOT EXISTS owl_members_user ON owl_members(uid,doc)')
  await run('DELETE FROM owl_sessions WHERE expires <= $1', [now()])
  await run('DELETE FROM owl_legacy WHERE EXISTS (SELECT 1 FROM owl_members m WHERE m.doc=owl_legacy.doc)')
  await run(`INSERT INTO owl_legacy (doc) SELECT id FROM owl_block_docs d
    WHERE NOT EXISTS (SELECT 1 FROM owl_members WHERE doc=d.id) ON CONFLICT DO NOTHING`)
  let importCode
  if (await first('SELECT doc FROM owl_legacy LIMIT 1')) {
    const dir = resolve(process.env.DATA_DIR || '.data')
    mkdirSync(dir, { recursive: true })
    const path = resolve(dir, 'legacy-import.txt')
    try { writeFileSync(path, secret(), { flag: 'wx', mode: 0o600 }) }
    catch (e) { if (e.code !== 'EEXIST') throw e }
    importCode = readFileSync(path, 'utf8').trim()
    console.log('旧文档认领码保存在 ' + path)
    // Existing images predate document ACLs. Grant only actual references,
    // including images that now exist solely in historical versions.
    const legacy = await run('SELECT doc FROM owl_legacy')
    for (const { doc } of legacy) {
      const rows = await run('SELECT state FROM owl_block_versions WHERE doc=$1', [doc])
      const assets = new Set()
      for (const row of rows) {
        const old = new Y.Doc()
        Y.applyUpdate(old, row.state)
        for (const node of old.getXmlFragment('body').toArray()) {
          if (node.nodeName === 'image') assets.add(node.getAttribute('asset'))
        }
        old.destroy()
      }
      for (const asset of assets) if (asset) await ref(doc, asset)
    }
  }
  async function ref(doc, asset) {
    await run('INSERT INTO owl_image_refs (doc,asset) VALUES ($1,$2) ON CONFLICT DO NOTHING', [doc, asset])
  }
  async function session(headers) {
    const key = sessionKey(headers)
    const row = await first(`SELECT u.id,u.login,u.name,u.color,s.expires FROM owl_sessions s JOIN owl_users u ON u.id=s.uid
      WHERE s.digest=$1 AND s.expires>$2`, [key, now()])
    if (row) return { user: publicUser(row), key, expires: Date.parse(row.expires) }
  }
  async function grant(doc, uid) {
    return first(`SELECT m.role,m.grant_id,l.expires FROM owl_members m LEFT JOIN owl_links l ON m.source=l.token AND l.doc=m.doc
      WHERE m.doc=$1 AND m.uid=$2 AND m.role!='blocked' AND (m.source='' OR l.expires>$3)`, [doc, uid, now()])
  }
  const streams = new Set()
  function push(uid, type = 'refresh') {
    for (const s of streams) if (s.uid === uid) s.res.write('data: ' + type + '\n\n')
  }
  function disconnect(predicate) {
    for (const room of collab.documents.values()) {
      for (const conn of room.getConnections()) {
        if (!predicate(conn.context, room.name)) continue
        conn.context.invalid = true
        conn.readOnly = true
        conn.sendStateless('access')
        conn.webSocket.close(4003, 'access changed')
      }
    }
  }
  function membersChanged(doc) {
    const active = collab.documents.get(doc)
    if (!active) return
    for (const uid of new Set(active.getConnections().map(c => c.context.user.id))) push(uid)
  }
  function invalidate(uid, doc) {
    disconnect((ctx, id) => id === doc && ctx.user.id === uid)
    push(uid)
  }
  function logout(key) {
    disconnect(ctx => ctx.key === key)
    for (const s of streams) if (s.key === key) s.res.end('data: logout\n\n')
  }
  const deadlines = new Map()
  function scheduleLink(doc, expires) {
    clearTimeout(deadlines.get(doc))
    deadlines.delete(doc)
    if (!expires) return
    const delay = Date.parse(expires) - Date.now()
    if (delay <= 0) return
    const timer = setTimeout(async () => {
      if (Date.parse(expires) > Date.now()) return scheduleLink(doc, expires)
      deadlines.delete(doc)
      try {
        const affected = await run(`SELECT uid FROM owl_members m JOIN owl_links l ON m.doc=l.doc AND m.source=l.token
          WHERE m.doc=$1 AND l.expires=$2`, [doc,expires])
        for (const row of affected) invalidate(row.uid,doc)
        membersChanged(doc)
      } catch (e) { console.error('Link expiration failed',e) }
    }, Math.min(2147483000,delay))
    timer.unref()
    deadlines.set(doc,timer)
  }
  for (const link of await run('SELECT doc,expires FROM owl_links WHERE expires>$1', [now()])) scheduleLink(link.doc,link.expires)
  const heartbeat = setInterval(() => {
    for (const s of streams) {
      if (s.expires <= Date.now()) s.res.end('data: logout\n\n')
      else s.res.write(': ping\n\n')
    }
    disconnect(ctx => ctx.expires <= Date.now())
  }, 15000)
  heartbeat.unref()
  function subscribe(res, auth) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    const s = { uid: auth.user.id, expires: auth.expires, key: auth.key, res }
    streams.add(s)
    res.on('close', () => streams.delete(s))
    res.write('data: refresh\n\n')
  }
  async function notify(doc, actor, recipient, kind, target = '', event = randomUUID()) {
    if (!recipient || recipient === actor || !await grant(doc, recipient)) return
    const id = digest(JSON.stringify([doc, recipient, event]))
    await run(`INSERT INTO owl_notices (id,recipient,doc,actor,kind,target,created)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [id, recipient, doc, actor, kind, target, now()])
    push(recipient, 'inbox')
  }
  async function create(uid, example = []) {
    const doc = await store.create(...example)
    const grant_id = randomUUID()
    await run("INSERT INTO owl_members(doc,uid,role,grant_id) VALUES ($1,$2,'owner',$3)", [doc.id, uid, grant_id])
    return { ...doc, role: 'owner', grant_id }
  }

  const attempts = new Map()
  async function account(req, res, auth, action) {
    if (action === 'me' && req.method === 'GET') return json(res, { user: auth?.user, legacy: !!importCode })
    check(req.method === 'POST', 405)
    const input = await body(req)
    if (action === 'register' || action === 'login') {
      const login = String(input.login || '').trim().toLowerCase()
      check(/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login), 400, '账号需为 3 至 32 位字母、数字、点、下划线或短横线')
      const recent = (attempts.get(login) || []).filter(t => t > Date.now() - 60000)
      check(recent.length < 8, 429, '操作过于频繁，请稍后重试')
      attempts.set(login, [...recent, Date.now()])
      let user
      if (action === 'register') {
        const { name, color } = profile(input)
        const salt = secret()
        const hash = await passwordHash(input.password, salt)
        user = await first(`INSERT INTO owl_users(id,login,name,color,salt,password)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id,login,name,color`, [randomUUID(), login, name, color, salt, hash.toString('hex')])
        check(user, 409, '该账号已被注册')
        for (const example of examples) await create(user.id, example)
      } else {
        const row = await first('SELECT * FROM owl_users WHERE login=$1', [login])
        const hash = await passwordHash(input.password, row?.salt || secret())
        check(row && timingSafeEqual(hash, Buffer.from(row.password, 'hex')), 401, '账号或密码不正确')
        user = publicUser(row)
      }
      attempts.delete(login)
      if (auth) { await run('DELETE FROM owl_sessions WHERE digest=$1', [auth.key]); logout(auth.key) }
      const token = secret()
      await run('INSERT INTO owl_sessions VALUES ($1,$2,$3)', [digest(token), user.id, new Date(Date.now() + 30 * day).toISOString()])
      res.setHeader('Set-Cookie', 'owl_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000')
      return json(res, { user, legacy: !!importCode })
    }
    check(auth, 401, '请重新登录')
    const { user, key } = auth
    if (action === 'logout') {
      await run('DELETE FROM owl_sessions WHERE digest=$1', [key])
      logout(key)
      res.setHeader('Set-Cookie', 'owl_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
    } else if (action === 'profile') {
      const { name, color } = profile(input)
      await run('UPDATE owl_users SET name=$1,color=$2 WHERE id=$3', [name, color, user.id])
      for (const doc of collab.documents.values()) {
        for (const conn of doc.getConnections()) if (conn.context.user.id === user.id) Object.assign(conn.context.user,{ name, color })
      }
      push(user.id, 'profile')
      return json(res, { user: { ...user, name, color } })
    } else if (action === 'password') {
      const row = await first('SELECT password,salt FROM owl_users WHERE id=$1', [user.id])
      const prior = await passwordHash(input.prior, row.salt)
      check(timingSafeEqual(prior, Buffer.from(row.password, 'hex')), 400, '当前密码不正确')
      const salt = secret()
      const next = await passwordHash(input.password, salt)
      check(await first('UPDATE owl_users SET salt=$1,password=$2 WHERE id=$3 AND password=$4 RETURNING id',
        [salt, next.toString('hex'), user.id, row.password]), 409)
      for (const s of await run('DELETE FROM owl_sessions WHERE uid=$1 AND digest!=$2 RETURNING digest', [user.id,key])) logout(s.digest)
    } else if (action === 'import') {
      check(importCode && importCode === input.code, 403, '认领码无效')
      const imported = await run(`INSERT INTO owl_members(doc,uid,role,grant_id)
        SELECT doc,$1,'owner',$2 FROM owl_legacy WHERE NOT EXISTS (SELECT 1 FROM owl_members m WHERE m.doc=owl_legacy.doc)
        ON CONFLICT DO NOTHING RETURNING doc`, [user.id, randomUUID()])
      check(imported.length, 409, '文档已认领')
      importCode = undefined
      await run('DELETE FROM owl_legacy')
      push(user.id)
      return json(res, { count: imported.length })
    } else check(false, 404)
    json(res, {})
  }

  async function list(uid) {
    return run(`SELECT d.id,d.kind,d.title,d.updated,m.role,m.grant_id FROM owl_block_docs d JOIN owl_members m ON d.id=m.doc
      WHERE m.uid=$1 AND m.role!='blocked' AND ${active}$2)) ORDER BY d.created,d.id`, [uid, now()])
  }
  async function inbox(req, res, uid) {
    if (req.method === 'POST') {
      const { id } = await body(req)
      if (id === 'all') await run('UPDATE owl_notices SET seen=1 WHERE recipient=$1', [uid])
      else await run('UPDATE owl_notices SET seen=1 WHERE recipient=$1 AND id=$2', [uid, String(id)])
      push(uid, 'inbox')
      return json(res, {})
    }
    check(req.method === 'GET', 405)
    json(res, await run(`SELECT n.id,n.doc,n.kind,n.seen,n.created,n.target,u.name,u.color,d.title
      FROM owl_notices n JOIN owl_users u ON n.actor=u.id JOIN owl_block_docs d ON d.id=n.doc
      JOIN owl_members m ON n.doc=m.doc AND n.recipient=m.uid
      WHERE n.recipient=$1 AND m.role!='blocked' AND ${active}$2))
      ORDER BY n.seen ASC,n.created DESC LIMIT 100`, [uid,now()]))
  }
  async function share(req, res, user, doc, role) {
    if (req.method === 'GET') {
      const members = await run(`SELECT u.id,u.login,u.name,u.color,m.role,CASE WHEN source='' THEN 0 ELSE 1 END AS linked
        FROM owl_members m JOIN owl_users u ON m.uid=u.id WHERE m.doc=$1 AND m.role!='blocked' AND ${active}$2))
        ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END,u.login`, [doc,now()])
      const link = role === 'owner' ? await first('SELECT role,expires FROM owl_links WHERE doc=$1 AND expires>$2', [doc,now()]) : undefined
      return json(res, { members, link })
    }
    check(role === 'owner')
    check(req.method === 'POST', 405)
    const input = await body(req)
    check(roles.includes(input.role) || input.role === 'remove', 400, '请选择有效的权限')
    if (input.action === 'link') {
      const previous = await run("SELECT uid FROM owl_members WHERE doc=$1 AND source!=''", [doc])
      let token, expires
      if (input.role === 'remove') await run('DELETE FROM owl_links WHERE doc=$1', [doc])
      else {
        check([1,7,30].includes(input.days), 400)
        token = secret()
        expires = new Date(Date.now()+day*input.days).toISOString()
        await run(`INSERT INTO owl_links(doc,token,role,expires) VALUES ($1,$2,$3,$4)
          ON CONFLICT(doc) DO UPDATE SET token=excluded.token,role=excluded.role,expires=excluded.expires`,
          [doc,digest(token),input.role,expires])
      }
      scheduleLink(doc,expires)
      for (const item of previous) invalidate(item.uid,doc)
      membersChanged(doc)
      return json(res, { token })
    }
    const target = await first('SELECT id FROM owl_users WHERE login=$1', [String(input.login || '').trim().toLowerCase()])
    check(target, 404, '未找到账号，请让对方先注册')
    check(target.id !== user.id, 400, '不能修改所有者权限')
    const prior = await grant(doc,target.id)
    if (prior && !prior.expires && prior.role === input.role) return json(res,{})
    if (input.role === 'remove') {
      const link = await first('SELECT token FROM owl_links WHERE doc=$1', [doc])
      await run("UPDATE owl_members SET role='blocked',source=$1 WHERE doc=$2 AND uid=$3 AND role!='owner'", [link?.token || '',doc,target.id])
    } else {
      await run(`INSERT INTO owl_members(doc,uid,role,grant_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT(doc,uid) DO UPDATE SET role=excluded.role,source='',grant_id=excluded.grant_id WHERE owl_members.role!='owner'`,
        [doc,target.id,input.role,randomUUID()])
    }
    invalidate(target.id,doc)
    membersChanged(doc)
    if (input.role !== 'remove') await notify(doc,user.id,target.id,prior ? 'permission' : 'invite')
    return json(res, {})
  }
  async function join(req, res, user) {
    check(req.method === 'POST', 405)
    const input = await body(req)
    const token = digest(String(input.token))
    const link = await first(`SELECT l.doc,l.role,d.title,l.expires FROM owl_links l JOIN owl_block_docs d ON d.id=l.doc
      WHERE token=$1 AND expires>$2`, [token,now()])
    check(link, 404, '链接已失效或过期')
    const { doc, role } = link
    const current = await first('SELECT * FROM owl_members WHERE doc=$1 AND uid=$2', [doc,user.id])
    check(current?.role !== 'blocked' || current.source !== token, 403, '你已被移出该文档')
    if (!input.accept) return json(res, link)
    const prior = await grant(doc,user.id)
    if (!prior) {
      await run(`INSERT INTO owl_members(doc,uid,role,source,grant_id) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(doc,uid) DO UPDATE SET role=excluded.role,source=excluded.source,grant_id=excluded.grant_id
        WHERE owl_members.source!='' OR owl_members.role='blocked'`, [doc,user.id,role,token,randomUUID()])
      check(await grant(doc,user.id), 403, '链接已失效')
      const owner = await first("SELECT uid FROM owl_members WHERE doc=$1 AND role='owner'", [doc])
      await notify(doc,user.id,owner.uid,'joined')
      membersChanged(doc)
      push(user.id)
    }
    json(res, { doc })
  }
  return { ref, session, subscribe, grant, account, create, list, share, join, inbox, watch, notify, push,
    owner: async doc => (await first("SELECT uid FROM owl_members WHERE doc=$1 AND role='owner'", [doc]))?.uid,
    image: async (uid,asset) => first(`SELECT 1 FROM owl_image_refs r JOIN owl_members m ON m.doc=r.doc
      WHERE r.asset=$1 AND m.uid=$2 AND m.role!='blocked' AND ${active}$3)) LIMIT 1`, [asset,uid,now()]),
    stop() { for (const timer of deadlines.values()) clearTimeout(timer); clearInterval(heartbeat); for (const s of streams) s.res.end() },
  }
}

// Comment-only accounts have read-only WebSockets. Only this narrow command
// can create Yjs entries on their behalf.
export function comment(doc, input, user) {
  const threads = doc.getMap('threads')
  const thread = String(input.thread || '')
  check(!thread || threads.has(thread), 400, '评论不存在')
  const origin = { context: { user } }
  if (typeof input.resolved === 'boolean') {
    check(thread,400)
    doc.transact(() => doc.getMap('resolved').set(thread,input.resolved),origin)
    return
  }
  const { text, tags, anchors, id } = input
  check(typeof text === 'string' && text.trim() && text.length <= 4000 && typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id),400)
  check(!threads.has(id) && !doc.getMap('replies').has(id),409)
  check(Array.isArray(tags) && tags.every(t => typeof t?.name === 'string' && typeof t.id === 'string' &&
    Number.isInteger(t.start) && t.start >= 0 && text.startsWith('@'+t.name,t.start)),400)
  const point = p => typeof p?.id === 'string' && Number.isSafeInteger(p.offset) && p.offset >= 0
    && (!p.relative || (p.relative.type && Number.isFinite(p.relative.type.client) && Number.isFinite(p.relative.type.clock)))
  check(Array.isArray(anchors) && anchors.every(a => typeof a?.quote === 'string' && point(a.from) && point(a.to)),400)
  const message = { id, text, tags, author: user, created: Date.now() }
  doc.transact(() => {
    if (thread) {
      doc.getMap('replies').set(id,{ ...message, thread })
      doc.getMap('resolved').set(thread,false)
    } else threads.set(id,{ ...message, anchors })
  },origin)
}
