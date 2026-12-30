import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'

// XmlElement.clone() shallow-copies attributes. The table axis is itself
// a shared Y.Array, so it must be cloned before insertion into a live doc.
function copy(node) {
  if (node instanceof Y.XmlText) return node.clone()
  const element = new Y.XmlElement(node.nodeName)
  for (const [key, value] of Object.entries(node.getAttributes())) {
    element.setAttribute(key, value instanceof Y.AbstractType ? value.clone() : value)
  }
  element.insert(0, node.toArray().map(copy))
  return element
}

function content(node) {
  if (node instanceof Y.XmlText) return node.toDelta()
  return [node.nodeName, node.getAttributes(), node.toArray().map(content)]
}

// Stage the transaction on a replica. Validation or cloning errors must not
// leave a half-applied transaction in the collaborative room.
export function restoreUpdate(current, version) {
  const live = new Y.Doc(), past = new Y.Doc()
  try {
    Y.applyUpdate(live, current)
    Y.applyUpdate(past, version)
    const vector = Y.encodeStateVector(live)
    const body = live.getXmlFragment('body')
    const blocks = past.getXmlFragment('body').toArray()
    const desired = new Map(blocks.map(el => [el.getAttribute('blockId'), el]))
    if (!blocks.length || desired.size !== blocks.length || desired.has(undefined)) throw Error('Invalid version')
    live.transact(() => {
      // Keep unchanged XML identities for relative anchors and concurrent edits.
      for (let i = body.length - 1; i >= 0; i--) {
        const el = body.get(i)
        const id = el.getAttribute('blockId')
        if (desired.has(id) && JSON.stringify(content(el)) === JSON.stringify(content(desired.get(id)))) desired.delete(id)
        else body.delete(i)
      }
      body.insert(body.length, [...desired.values()].map(copy))
      for (const key of ['blockBase', 'blockPlaces']) {
        const target = live.getMap(key)
        target.clear()
        for (const [id, value] of past.getMap(key)) target.set(id, value)
      }
      // Initial versions may predate the first client assigning block ranks.
      blocks.forEach((el, index) => {
        const id = el.getAttribute('blockId')
        if (!live.getMap('blockBase').has(id) && !live.getMap('blockPlaces').has(id)) live.getMap('blockBase').set(id, index)
      })
      live.getMap('meta').set('title', past.getMap('meta').get('title'))
      live.getMap('meta').set('restoration', randomUUID())
    })
    return Y.encodeStateAsUpdate(live, vector)
  } finally {
    live.destroy()
    past.destroy()
  }
}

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
