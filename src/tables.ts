import { TableKit, TableView } from '@tiptap/extension-table'
import { TableMap } from '@tiptap/pm/tables'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { JSONContent } from '@tiptap/core'
import { updateYFragment, type BindingMetadata } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

class BlockTableView extends TableView {
  constructor(...args: ConstructorParameters<typeof TableView>) {
    super(...args)
    // The resize plugin wraps the actual table. Block handles address the wrapper.
    this.dom.dataset.blockid = this.node.attrs.blockId
    this.table.removeAttribute('data-blockid')
  }
}
export const tables = TableKit.configure({
  table: { resizable: true, cellMinWidth: 68, lastColumnResizable: true, View: BlockTableView },
})

// Match rows and cells by identity, never by their previous array offset.
// Inserting a column must not rewrite the text nodes to the right of it.
function reconcile(parent: Y.XmlElement, nodes: readonly PMNode[], type: string) {
  const ids = new Set(nodes.map(n => n.attrs.blockId))
  if (ids.has(null) || ids.size !== nodes.length) throw Error('表格行或单元格标识异常')
  const existing = parent.toArray() as Y.XmlElement[]
  // Both peers may have instantiated the same virtual intersection offline.
  // Collapse duplicate containers only after projectTable has combined their
  // contents. Force a write of the merged value, even for an unchanged cell.
  const combined = new Set<string>()
  const kept = new Set<string>()
  for (let i = existing.length - 1; i >= 0; i--) {
    const key = existing[i].getAttribute('blockId')!
    if (kept.has(key)) combined.add(key)
    if (!ids.has(key) || kept.has(key)) parent.delete(i)
    kept.add(key)
  }
  return nodes.map((node, i) => {
    const el = parent.get(i) as Y.XmlElement | undefined
    if (el && el.getAttribute('blockId') === node.attrs.blockId) {
      return { el, combined: combined.has(node.attrs.blockId) }
    }
    const next = new Y.XmlElement(type)
    next.setAttribute('blockId', node.attrs.blockId)
    parent.insert(i, [next])
    return { el: next, combined: false }
  })
}

function eachCell(node: PMNode, callback: (cell: PMNode, col: number, r: number, c: number) => void) {
  const map = TableMap.get(node)
  node.forEach((row, offset, r) => row.forEach((cell, pos, c) => {
    callback(cell, map.findCell(offset + 1 + pos).left, r, c)
  }))
}

function columns(el: Y.XmlElement, previous: PMNode | undefined, next: PMNode) {
  const table = el as Y.XmlElement<{ axis: Y.Array<string> }>
  let axis = table.getAttribute('axis')
  if (!axis) {
    axis = new Y.Array<string>()
    table.setAttribute('axis', axis)
  }
  const width = TableMap.get(next).width
  if (width === axis.length) return axis.toArray()
  const old = axis.toArray()
  const prior = new Map<string, string>()
  if (previous?.type.name === 'table') eachCell(previous, (cell, col) => prior.set(cell.attrs.blockId, old[col]))
  const ids: string[] = Array(width).fill('')
  const seen = new Set<string>()
  eachCell(next, (cell, col) => {
    const key = prior.get(cell.attrs.blockId)
    if (key && !ids[col] && !seen.has(key)) {
      ids[col] = key
      seen.add(key)
    }
  })
  for (let i = old.length - 1; i >= 0; i--) if (!seen.has(old[i])) axis.delete(i)
  for (let i = 0; i < width; i++) {
    if (!ids[i]) {
      ids[i] = crypto.randomUUID()
      axis.insert(i, [ids[i]])
    }
  }
  return ids
}

export function writeTable(doc: Y.Doc, el: Y.XmlElement, previous: PMNode | undefined, node: PMNode, meta: BindingMetadata) {
  if (el.getAttribute('blockId') !== node.attrs.blockId) el.setAttribute('blockId', node.attrs.blockId)
  const axis = columns(el, previous, node)
  const rows = reconcile(el, node.content.content, 'tableRow').map(item => item.el)
  const cells = rows.map((row, i) => reconcile(row, node.child(i).content.content, 'tableCell'))
  eachCell(node, (cell, col, r, c) => {
    const { el: target, combined } = cells[r][c]
    const key = cell.attrs.blockId
    const row = rows[r]
    if (row.getAttribute(key) !== axis[col]) row.setAttribute(key, axis[col])
    // Store the header flag separately to preserve text identity on a header toggle.
    const header = cell.type.name === 'tableHeader'
    if (header !== row.hasAttribute('h:' + key)) {
      if (header) row.setAttribute('h:' + key, '1')
      else row.removeAttribute('h:' + key)
    }
    if (combined) {
      meta.mapping.delete(target)
      for (const child of target.toArray()) meta.mapping.delete(child)
    }
    if (meta.mapping.get(target) === cell) return
    const value = header ? node.type.schema.nodes.tableCell.create(cell.attrs, cell.content) : cell
    updateYFragment(doc, target, value, meta)
    // Peers starting to type in an empty cell must share a single XML text.
    for (const child of target.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === 'paragraph' && !child.length) {
        child.insert(0, [new Y.XmlText()])
      }
    }
  })
}

// Rows and columns can be added independently while offline. Fill their new
// intersection with a deterministic empty cell, materialized on the next edit.
export function projectTable(table: JSONContent) {
  const axis = table.attrs?.axis as Y.Array<string> | undefined
  if (!axis || !table.content) return
  const columns = axis.toArray()
  const hasSpans = table.content.some(row => row.content?.some(c => c.attrs?.colspan > 1 || c.attrs?.rowspan > 1))
  table.attrs = { blockId: table.attrs!.blockId }
  for (const row of table.content) {
    const attrs = row.attrs!
    const byColumn = new Map<string, JSONContent>()
    for (const cell of row.content ?? []) {
      const key = cell.attrs!.blockId
      if (attrs['h:' + key]) cell.type = 'tableHeader'
      const prior = byColumn.get(attrs[key])
      if (prior && prior.attrs?.blockId === key) {
        const parts = prior.content ??= []
        for (const extra of cell.content ?? []) {
          const original = parts.find(p => p.attrs?.blockId === extra.attrs?.blockId)
          if (original && original.type === extra.type) {
            original.content = [...(original.content ?? []), ...(extra.content ?? [])]
          } else parts.push(extra)
        }
      } else byColumn.set(attrs[key], cell)
    }
    if (!hasSpans && columns.length) {
      const header = row.content?.length && row.content.every(c => c.type === 'tableHeader')
      row.content = columns.map(col => {
        const blockId = attrs.blockId + ':' + col
        return byColumn.get(col) ?? {
          type: header ? 'tableHeader' : 'tableCell', attrs: { blockId },
          content: [{ type: 'paragraph', attrs: { blockId: blockId + ':p' } }],
        }
      })
    }
    row.attrs = { blockId: attrs.blockId }
  }
}
