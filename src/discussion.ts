import { Node } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { BlockBinding, Point } from './binding'
import type { User } from './editor'

export const mention = Node.create({
  name: 'mention', inline: true, group: 'inline', atom: true, selectable: false,
  addAttributes: () => ({
    userId: { default: '', parseHTML: el => el.dataset.mention },
    label: { default: '', parseHTML: el => el.textContent?.slice(1) },
  }),
  parseHTML: () => [{ tag: 'span[data-mention]' }],
  renderHTML: ({ node }) => ['span', { 'data-mention': node.attrs.userId, 'data-blockid': node.attrs.blockId, class: 'mention' }, '@' + node.attrs.label],
  renderText: ({ node }) => '@' + node.attrs.label,
})

export const leaf = (node: PMNode) => node.type.name === 'mention' ? '@' + node.attrs.label : ' '
export type Tag = { start: number; id: string; name: string }
export type Message = { id: string; author: User; created: number; text: string; tags: Tag[] }
export type Reply = Message & { thread: string }
export type Anchor = { from: Point; to: Point; quote: string }
export type Thread = Message & { anchors: Anchor[] }

export function capture(binding: BlockBinding) {
  const { doc, selection: { from, to } } = binding.editorState
  const anchors: Anchor[] = []
  if (from === to) return anchors
  // Anchor each block independently so moving it never expands the range
  // across unrelated paragraphs.
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isLeaf) return false
    const a = Math.max(pos + 1, from), b = Math.min(pos + node.nodeSize - 1, to)
    if (a < b) {
      const quote = doc.textBetween(a, b, ' ', leaf)
      if (quote.trim()) anchors.push({ from: binding.point(doc, a, true), to: binding.point(doc, b), quote })
    }
    return false
  })
  return anchors
}

export function ranges(binding: BlockBinding, doc: PMNode, anchors: Anchor[]) {
  return anchors.flatMap(anchor => {
    const from = binding.resolve(doc, anchor.from, true)
    const to = binding.resolve(doc, anchor.to, true)
    if (from !== undefined && to !== undefined) {
      return from < to && doc.textBetween(from, to, ' ', leaf).trim() ? [{ from, to }] : []
    }
    // A version restore or a block conversion can recreate XML. Fall back
    // only when the exact quote is still at its old position in that block.
    const a = binding.resolve(doc, { id: anchor.from.id, offset: anchor.from.offset })
    const b = binding.resolve(doc, { id: anchor.to.id, offset: anchor.to.offset })
    return a !== undefined && b !== undefined && a < b && doc.textBetween(a, b, ' ', leaf) === anchor.quote
      ? [{ from: a, to: b }] : []
  })
}
