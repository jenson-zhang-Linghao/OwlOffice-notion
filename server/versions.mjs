import * as Y from 'yjs'
import { restoreUpdate } from './restore.mjs'
export { restoreUpdate }

export async function versions(req, res, match, store, collab, rooms, authorized) {
  const [, id, version] = match
  const send = (status, data) => res.writeHead(status).end(JSON.stringify(data))
  if (req.method === 'GET' && version) {
    const row = await store.version(id, version)
    if (!row) return send(404, {})
    res.setHeader('Content-Type', 'application/octet-stream')
    return res.end(row.state)
  }
  const revision = await store.revision(id)
  if (revision === undefined) return send(404, {})
  if (req.method === 'GET') return send(200, { revision, items: await store.versions(id) })
  if (req.method !== 'POST' || version) return send(405, {})
  if (req.headers['content-type'] !== 'application/json') return send(415, {})
  let raw = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 1024) return send(413, {})
  }
  let command
  try { command = JSON.parse(raw) } catch { return send(400, {}) }
  const doc = collab.documents.get(id)
  const room = rooms.get(doc)
  if (!room || command?.revision !== revision) return send(409, {})
  await doc.saveMutex.runExclusive(async () => {
    const valid = () => collab.documents.get(id) === doc && !room.dirty && room.revision === revision
    if (!valid()) return send(409, {})
    const name = typeof command.name === 'string' && command.name.trim().slice(0, 48)
    const source = typeof command.restore === 'string' && await store.version(id, command.restore)
    if (!name && !source) return send(400, {})
    if (!await authorized()) return send(403, {})
    if (!valid()) return send(409, {})
    const state = Buffer.from(Y.encodeStateAsUpdate(doc))
    const update = source && restoreUpdate(state, source.state)
    if (update && update.length > 7 * 1024 * 1024) return send(413, {})
    await store.snapshot(id, revision, state, source ? 'backup' : 'named', source ? '恢复前自动备份' : name)
    // Other WebSocket clients can edit during the database await.
    if (!await authorized()) return send(403, {})
    if (!valid()) return send(409, {})
    if (update) Y.applyUpdate(doc, update, 'restore')
    doc.broadcastStateless('versions')
    send(200, {})
  })
}
