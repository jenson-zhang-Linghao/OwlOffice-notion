import test from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { BlockTree, moveOrigin } from '../src/tree.ts'
import { initialState, examples } from '../server/seed.mjs'

function replica(state) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return new BlockTree(doc)
}
const ids = tree => tree.rows().map(row => row.id)
const fresh = () => replica(initialState('test', examples[0][2]))
function merge(a, b) {
  const left = Y.encodeStateAsUpdate(a.doc), right = Y.encodeStateAsUpdate(b.doc)
  Y.applyUpdate(a.doc, right)
  Y.applyUpdate(b.doc, left)
  assert.deepEqual(a.rows(), b.rows())
  assert.equal(a.body.toString(), b.body.toString())
}

test('same block moved twice while editing: XML identity, marks and text survive offline merge', () => {
  const a = fresh(), b = replica(Y.encodeStateAsUpdate(a.doc))
  const [first, source, last] = ids(a)
  const xml = a.body.get(1)
  const text = b.body.get(1).get(0)
  const original = ids(a).sort()
  const manager = new Y.UndoManager([a.body, a.places], { trackedOrigins: new Set([moveOrigin]) })
  a.move(source, { target: first, side: 'before' }, manager)
  b.move(source, { target: last, side: 'inside' })
  text.insert(0, '共同输入', { bold: {} })
  merge(a, b)
  assert.deepEqual(ids(a).sort(), original)
  assert.equal(a.body.get(1), xml)
  assert.deepEqual(xml.get(0).toDelta()[0], { insert: '共同输入', attributes: { bold: {} } })
  manager.undo()
  merge(a, b)
  assert.deepEqual(ids(b).sort(), original)
  assert.ok(b.body.get(1).toString().includes('共同输入'))
  assert.deepEqual(replica(Y.encodeStateAsUpdate(a.doc)).rows(), b.rows())
})

test('mutual nesting breaks cycles deterministically and preserves descendants when parent is removed', () => {
  const a = fresh(), b = replica(Y.encodeStateAsUpdate(a.doc))
  const [one, two, three] = ids(a)
  a.move(one, { target: two, side: 'inside' })
  b.move(two, { target: one, side: 'inside' })
  merge(a, b)
  const [root, child] = [one, two].sort()
  assert.equal(a.rows().find(row => row.id === root).depth, 0)
  assert.equal(a.rows().find(row => row.id === child).parent, root)
  assert.equal(a.move(root, { target: child, side: 'after' }), false)
  assert.equal(a.move(root, { target: root, side: 'inside' }), false)
  a.move(three, { target: child, side: 'inside' })
  b.body.delete(idsFromXml(b).indexOf(child), 1)
  merge(a, b)
  assert.equal(a.rows().find(row => row.id === three).parent, null)
  assert.deepEqual(ids(a).sort(), idsFromXml(a).sort())
})

const idsFromXml = tree => tree.elements().map(el => el.getAttribute('blockId'))
test('random concurrent reorder and deep nesting never rewrite shared XML or drop a block', () => {
  const a = fresh(), b = replica(Y.encodeStateAsUpdate(a.doc))
  const originals = ids(a)
  const nodes = a.elements()
  let seed = 12345
  const pick = array => array[(seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % array.length]
  for (let round = 0; round < 100; round++) {
    for (const tree of [a, b]) {
      for (let i = 0; i < 8; i++) {
        tree.move(pick(originals), { target: pick(originals), side: pick(['inside', 'after', 'before']) })
      }
    }
    merge(a, b)
    assert.deepEqual(ids(a).sort(), [...originals].sort())
    nodes.forEach((node, i) => assert.equal(node, a.body.get(i)))
    for (const row of a.rows()) if (row.parent) assert.ok(ids(a).indexOf(row.parent) < ids(a).indexOf(row.id))
  }
})
