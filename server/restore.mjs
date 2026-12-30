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
      live.getMap('meta').set('restoration', crypto.randomUUID())
    })
    return Y.encodeStateAsUpdate(live, vector)
  } finally {
    live.destroy()
    past.destroy()
  }
}
