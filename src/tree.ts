import * as Y from 'yjs'

export type Place = { parent: string | null; rank: number[] }
export type Row = Place & { id: string; depth: number }
export type Side = 'before' | 'after' | 'inside'
export type Action = 'up' | 'down' | 'indent' | 'outdent'
export type Drop = { target: string; side: Side }
export const moveOrigin = Symbol('move')
export const editOrigin = Symbol('edit')

// Lexicographic fractional positions. A UUID suffix keeps independently chosen
// midpoints distinct, so another insert can always fit between them.
function between(left: number[] = [], right: number[] = []) {
  const rank: number[] = []
  let bounded = true
  for (let i = 0; ; i++) {
    const lo = left[i] ?? 0
    const hi = bounded ? (right[i] ?? 65536) : 65536
    if (hi - lo > 1) {
      rank.push(Math.floor((hi + lo) / 2))
      break
    }
    rank.push(lo)
    if (lo < hi) bounded = false
  }
  const nonce = crypto.randomUUID().replaceAll('-', '')
  for (let i = 0; i < nonce.length; i += 4) rank.push(parseInt(nonce.slice(i, i + 4), 16))
  rank.push(1)
  return rank
}

function compare(a: Row, b: Row) {
  for (let i = 0; i < Math.max(a.rank.length, b.rank.length); i++) {
    const d = (a.rank[i] ?? 0) - (b.rank[i] ?? 0)
    if (d) return d
  }
  return a.id < b.id ? -1 : a.id === b.id ? 0 : 1
}

export class BlockTree {
  readonly body: Y.XmlFragment
  readonly places: Y.Map<Place>
  private readonly base: Y.Map<number>
  readonly doc: Y.Doc
  constructor(doc: Y.Doc, initialize = true) {
    this.doc = doc
    this.body = doc.getXmlFragment('body')
    this.places = doc.getMap('blockPlaces')
    this.base = doc.getMap('blockBase')
    if (!initialize) return
    // Old documents only contain the XML sequence. Assign their initial ranks
    // separately so a late bootstrap cannot overwrite another replica's move.
    doc.transact(() => {
      this.elements().forEach((el, index) => {
        const id = el.getAttribute('blockId')
        if (id && !this.base.has(id) && !this.places.has(id)) this.base.set(id, index)
      })
    }, 'baseline')
  }

  elements() {
    return this.body.toArray() as Y.XmlElement[]
  }

  rows(): Row[] {
    const rows = new Map<string, Row>()
    this.elements().forEach((el, index) => {
      const id = el.getAttribute('blockId')
      if (!id || rows.has(id)) throw Error('文档块标识缺失或重复')
      const base = this.base.get(id) ?? index
      const place = this.places.get(id) ?? { parent: null, rank: [32768, base >>> 16, base & 65535, 1] }
      rows.set(id, { id, ...place, depth: 0 })
    })
    // Concurrent moves can form a cycle. Detach its smallest ID in the view
    // only. Never send a corrective write that could race with another move.
    const done = new Set<string>()
    for (const row of rows.values()) {
      let step: Row | undefined = row
      const path = new Set<string>()
      while (step && !done.has(step.id)) {
        if (path.has(step.id)) {
          const cycle = [...path].slice([...path].indexOf(step.id))
          rows.get(cycle.sort()[0])!.parent = null
          break
        }
        path.add(step.id)
        if (!step.parent || !rows.has(step.parent)) step.parent = null
        step = step.parent ? rows.get(step.parent) : undefined
      }
      for (const id of path) done.add(id)
    }
    const groups = new Map<string | null, Row[]>()
    for (const row of rows.values()) {
      const group = groups.get(row.parent) ?? []
      group.push(row)
      groups.set(row.parent, group)
    }
    const result: Row[] = []
    const stack = (groups.get(null) ?? []).sort(compare).reverse()
    while (stack.length) {
      const row = stack.pop()!
      result.push(row)
      const children = groups.get(row.id)?.sort(compare)
      if (!children) continue
      for (let i = children.length - 1; i >= 0; i--) {
        children[i].depth = row.depth + 1
        stack.push(children[i])
      }
    }
    return result
  }

  move(id: string, drop: Drop, undo?: Y.UndoManager) {
    const rows = this.rows()
    const place = destination(rows, id, drop)
    if (!place) return false
    undo?.stopCapturing()
    this.doc.transact(() => this.places.set(id, place), moveOrigin)
    undo?.stopCapturing()
    return true
  }
}

export function subtree(rows: Row[], id: string) {
  const start = rows.findIndex(r => r.id === id)
  if (start < 0) return []
  let end = start + 1
  while (end < rows.length && rows[end].depth > rows[start].depth) end++
  return rows.slice(start, end)
}

export function actionDrop(rows: Row[], id: string, action: Action): Drop | undefined {
  const row = rows.find(r => r.id === id)
  if (!row) return
  const siblings = rows.filter(r => r.parent === row.parent)
  const index = siblings.indexOf(row)
  if (action === 'outdent') return row.parent ? { target: row.parent, side: 'after' } : undefined
  if (action === 'down') return siblings[index + 1] && { target: siblings[index + 1].id, side: 'after' }
  return index > 0 ? { target: siblings[index - 1].id, side: action === 'indent' ? 'inside' : 'before' } : undefined
}

export function destination(rows: Row[], id: string, drop: Drop): Place | undefined {
  const source = rows.find(r => r.id === id)
  const target = rows.find(r => r.id === drop.target)
  if (!source || !target || subtree(rows, id).includes(target)) return
  const parent = drop.side === 'inside' ? target.id : target.parent
  const peers = rows.filter(r => r.parent === parent && r !== source)
  const index = drop.side === 'inside' ? peers.length : peers.indexOf(target) + Number(drop.side === 'after')
  if (source.parent === parent && rows.filter(r => r.parent === parent).indexOf(source) === index) return
  return { parent, rank: between(peers[index - 1]?.rank, peers[index]?.rank) }
}

// Insert at the current visual gap. New lines inherit their sibling level.
// A new line immediately beneath a parent becomes its first child.
export function insertedPlace(rows: Row[], before?: Row, after?: Row): Place {
  if (!before) return { parent: null, rank: between(undefined, after?.rank) }
  if (after?.parent === before.id) return { parent: before.id, rank: between(undefined, after.rank) }
  const peers = rows.filter(r => r.parent === before.parent)
  return { parent: before.parent, rank: between(before.rank, peers[peers.indexOf(before) + 1]?.rank) }
}
