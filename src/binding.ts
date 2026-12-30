import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, NodeSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import {
  absolutePositionToRelativePosition, relativePositionToAbsolutePosition,
  updateYFragment, yXmlFragmentToProsemirrorJSON, ySyncPluginKey,
  defaultDeleteFilter, defaultProtectedNodes, type BindingMetadata,
} from '@tiptap/y-tiptap'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import * as Y from 'yjs'
import { BlockTree, actionDrop, insertedPlace, editOrigin, moveOrigin, type Action, type Drop, type Row } from './tree'
import { writeTable, projectTable } from './tables'
import type { User } from './editor'

import { ranges, type Thread, type Reply } from './discussion'

export type Point = { id: string; offset: number; relative?: Y.RelativePosition }
type Cursor = { anchor: Point; head: Point; node?: boolean }
const bindingKey = new PluginKey<BlockBinding>('block-binding')
export function bindingFor(editor: Editor) {
  return bindingKey.getState(editor.state)!
}

function byId(doc: PMNode) {
  const nodes = new Map<string, PMNode>()
  doc.forEach(node => {
    const id = node.attrs.blockId
    if (!id || nodes.has(id)) throw Error('块 ID 无效，已停止同步')
    nodes.set(id, node)
  })
  return nodes
}

export function readContent(tree: BlockTree, rows = tree.rows()) {
  const json = yXmlFragmentToProsemirrorJSON(tree.body)
  for (const item of json.content) {
    if (!Array.isArray(item) && item.type === 'table') projectTable(item as import('@tiptap/core').JSONContent)
  }
  const nodes = new Map(tree.elements().map((el, i) => [el.getAttribute('blockId'), json.content[i]]))
  return { type: 'doc', content: rows.map(row => nodes.get(row.id)!) }
}

// The XML sequence owns content, not presentation order. The editor receives
// the depth-first projection. Only actual edits go through updateYFragment,
// individually, so a reordered PM document can never rewrite a sibling's text.
export class BlockBinding {
  readonly tree: BlockTree
  readonly undo: Y.UndoManager
  private view?: EditorView
  private cursor?: Cursor
  private mapping: BindingMetadata = { mapping: new Map(), isOMark: new Map() }
  private xml = new Map<string, Y.XmlElement>()
  private offsets = new Map<string, number>()
  private projecting = false
  private pendingLayout = false
  private failed = false
  private rows: Row[]

  constructor(private doc: Y.Doc, private provider: Pick<HocuspocusProvider, 'awareness' | 'setAwarenessField'>, user: User, private error: () => void, readonly writable = true) {
    this.tree = new BlockTree(doc, writable)
    this.rows = this.tree.rows()
    this.undo = new Y.UndoManager([this.tree.body, this.tree.places], {
      trackedOrigins: new Set([editOrigin, moveOrigin]),
      deleteFilter: item => defaultDeleteFilter(item, defaultProtectedNodes),
    })
    provider.setAwarenessField('user', user)
  }

  initial() { return readContent(this.tree, this.rows) }

  get editorState() { return this.view!.state }
  get threads() { return this.doc.getMap<Thread>('threads') }
  get replies() { return this.doc.getMap<Reply>('replies') }
  get resolved() { return this.doc.getMap<boolean>('resolved') }
  activeThread = ''
  redraw = () => {
    if (this.view) this.view.dispatch(this.view.state.tr.setMeta('discussion', true))
  }

  private index(doc: PMNode) {
    this.offsets.clear()
    this.xml.clear()
    this.mapping.mapping.clear()
    const elements = new Map<string, Y.XmlElement>()
    for (const el of this.tree.body.createTreeWalker(node => node instanceof Y.XmlElement)) {
      if (el instanceof Y.XmlElement) elements.set(el.getAttribute('blockId')!, el)
    }
    doc.descendants((node, pos, parent) => {
      if (node.isText) return
      const id = node.attrs.blockId
      const el = elements.get(id)
      if (!el) return
      this.mapping.mapping.set(el, node)
      if (parent === doc) {
        this.xml.set(id, el)
        this.offsets.set(id, pos)
      }
    })
  }

  point(doc: PMNode, pos: number, right = false): Point {
    const at = doc.resolve(pos)
    const index = Math.min(at.index(0), doc.childCount - 1)
    const node = doc.child(index)
    const id = node.attrs.blockId
    const offset = pos - (this.offsets.get(id) ?? 0)
    const element = this.xml.get(id)
    let relative = element && offset > 0 && offset < node.nodeSize
      ? absolutePositionToRelativePosition(offset - 1, element, this.mapping.mapping) : undefined
    if (right && element && relative) {
      // Associate the left boundary with the first selected character.
      const next = absolutePositionToRelativePosition(offset, element, this.mapping.mapping)
      const at = Y.createAbsolutePositionFromRelativePosition(next, this.doc)
      if (at?.type instanceof Y.XmlText && at.index) relative = Y.createRelativePositionFromTypeIndex(at.type, at.index - 1, 0)
    }
    return { id, offset, relative }
  }

  resolve(doc: PMNode, point: Point, strict = false) {
    const start = this.offsets.get(point.id)
    const el = this.xml.get(point.id)
    if (start === undefined || !el || start >= doc.content.size || doc.nodeAt(start)?.attrs.blockId !== point.id) return
    const offset = point.relative && relativePositionToAbsolutePosition(
      this.doc, el, Y.createRelativePositionFromJSON(point.relative), this.mapping.mapping)
    if (strict && offset == null) return
    return start + Math.max(0, Math.min(doc.nodeAt(start)!.nodeSize, offset == null ? point.offset : offset + 1))
  }

  private publish() {
    if (!this.view || this.failed) return
    const { doc, selection } = this.view.state
    const anchor = this.point(doc, selection.anchor)
    this.cursor = { anchor, head: selection.empty ? anchor : this.point(doc, selection.head), node: selection instanceof NodeSelection }
    const current = this.provider.awareness?.getLocalState()?.blockCursor
    const next = this.view.hasFocus() ? this.cursor : null
    if (JSON.stringify(current) !== JSON.stringify(next)) this.provider.setAwarenessField('blockCursor', next)
  }

  private project = (transaction: Y.Transaction) => {
    const view = this.view
    if (!view || this.failed || transaction.origin === editOrigin) return
    const parents: ReadonlyMap<unknown, unknown> = transaction.changedParentTypes
    const changes: ReadonlyMap<unknown, unknown> = transaction.changed
    if (changes.has(this.threads) || changes.has(this.replies) || changes.has(this.resolved)) queueMicrotask(this.redraw)
    if ((changes.get(this.doc.getMap('meta')) as Set<string> | undefined)?.has('restoration')) this.undo.clear()
    const content = parents.has(this.tree.body)
    if (!content && !changes.has(this.tree.places) && !changes.has(this.doc.getMap('blockBase'))) return
    // Leave the composing DOM text node alone during a remote reorder.
    if (!content && view.composing) {
      this.pendingLayout = true
      return
    }
    this.render(view, content)
  }

  private render(view: EditorView, content: boolean) {
    this.pendingLayout = false
    this.projecting = true
    try {
      this.rows = this.tree.rows()
      const { state } = view
      const cells = state.selection instanceof CellSelection
        ? [state.selection.$anchorCell.nodeAfter?.attrs.blockId, state.selection.$headCell.nodeAfter?.attrs.blockId] : null
      const nodes = byId(state.doc)
      const next = content ? state.schema.nodeFromJSON(this.initial()) :
        state.doc.copy(Fragment.fromArray(this.rows.map(row => nodes.get(row.id)!)))
      next.check()
      const tr = state.tr.setMeta(ySyncPluginKey, { isChangeOrigin: true }).setMeta('addToHistory', false)
      if (!next.eq(state.doc)) {
        let start = 0, end = 0
        while (start < Math.min(next.childCount, state.doc.childCount) && next.child(start).eq(state.doc.child(start))) start++
        while (end < Math.min(next.childCount, state.doc.childCount) - start &&
          next.child(next.childCount - end - 1).eq(state.doc.child(state.doc.childCount - end - 1))) end++
        tr.replaceWith(state.doc.resolve(0).posAtIndex(start, 0),
          state.doc.resolve(0).posAtIndex(state.doc.childCount - end, 0),
          Fragment.fromArray(next.content.content.slice(start, next.childCount - end)))
      }
      this.index(tr.doc)
      if (this.cursor) {
        const a = this.resolve(tr.doc, this.cursor.anchor)
        const b = this.resolve(tr.doc, this.cursor.head)
        if (a !== undefined && b !== undefined) {
          tr.setSelection(this.cursor.node && tr.doc.nodeAt(a) ? NodeSelection.create(tr.doc, a) :
            TextSelection.between(tr.doc.resolve(a), tr.doc.resolve(b)))
        }
      }
      if (cells?.[0] && cells[1]) {
        const positions = new Map<string, number>()
        tr.doc.descendants((n, pos) => {
          if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') positions.set(n.attrs.blockId, pos)
        })
        const anchor = positions.get(cells[0]), head = positions.get(cells[1])
        if (anchor !== undefined && head !== undefined) tr.setSelection(CellSelection.create(tr.doc, anchor, head))
      }
      view.dispatch(tr)
    } catch (err) {
      this.fail(err)
    } finally {
      this.projecting = false
    }
  }

  private fail(err: unknown) {
    this.failed = true
    console.error('Block sync paused', err)
    this.error()
  }

  private write(previous: PMNode, next: PMNode) {
    const old = byId(previous)
    const current = byId(next)
    const rows = this.rows.filter(row => current.has(row.id))
    const keys = [...current.keys()]
    const retained = keys.filter(id => old.has(id))
    if (retained.length !== rows.length || retained.some((id, i) => rows[i].id !== id)) {
      throw Error('Unexpected structural reorder')
    }
    this.doc.transact(() => {
      const elements = this.tree.elements()
      for (let i = elements.length - 1; i >= 0; i--) {
        const id = elements[i].getAttribute('blockId')!
        const node = current.get(id)
        if (!node || node.type.name !== elements[i].nodeName) this.tree.body.delete(i, 1)
      }
      for (const [i, id] of keys.entries()) {
        const node = current.get(id)!
        if (old.get(id) === node) continue
        let el = this.xml.get(id)
        if (!el || el.nodeName !== node.type.name) {
          el = new Y.XmlElement(node.type.name)
          this.tree.body.insert(this.tree.body.length, [el])
        }
        if (!old.has(id)) {
          const place = insertedPlace(rows, rows[i - 1], rows[i])
          this.tree.places.set(id, place)
          rows.splice(i, 0, { id, ...place, depth: 0 })
        }
        if (node.type.name === 'table') writeTable(this.doc, el, old.get(id), node, this.mapping)
        else updateYFragment(this.doc, el, node, this.mapping)
      }
    }, editOrigin)
    if (!this.pendingLayout) this.rows = this.tree.rows()
    this.index(next)
    if (this.threads.size) queueMicrotask(this.redraw)
    // Recompute decoration depth for newly inserted nodes and project orphans
    // after the current ProseMirror dispatch has finished.
    if (old.size !== current.size || keys.some(id => !old.has(id))) {
      queueMicrotask(() => {
        if (this.view && !this.failed) this.render(this.view, false)
      })
    }
  }

  move(id: string, drop: Drop) {
    if (!this.writable || this.failed || this.view?.composing) return false
    return this.tree.move(id, drop, this.undo)
  }

  action(id: string, action: Action) {
    const drop = actionDrop(this.rows, id, action)
    if (!drop || !this.move(id, drop)) return false
    const pos = this.offsets.get(id)
    if (pos !== undefined) (this.view?.nodeDOM(pos) as HTMLElement)?.scrollIntoView({ block: 'nearest' })
    return true
  }

  private decorations(doc: PMNode) {
    const widgets: Decoration[] = []
    const layout = new Map(this.rows.map(row => [row.id, row]))
    doc.forEach((node, pos) => {
      const row = layout.get(node.attrs.blockId)
      if (!row) return
      widgets.push(Decoration.node(pos, pos + node.nodeSize, {
        'data-depth': String(row.depth), 'data-parent': row.parent ?? '',
        style: '--depth:' + row.depth,
      }))
    })
    for (const [id, thread] of this.threads) {
      if (this.resolved.get(id)) continue
      for (const { from, to } of ranges(this, doc, thread.anchors)) {
        widgets.push(Decoration.inline(from, to, { 'data-thread': id, class: id === this.activeThread ? 'annotated current' : 'annotated' }))
      }
    }
    for (const [client, state] of this.provider.awareness!.getStates()) {
      const { blockCursor, user } = state
      if (client === this.doc.clientID || !blockCursor || !user) continue
      const from = this.resolve(doc, blockCursor.anchor)
      const to = this.resolve(doc, blockCursor.head)
      if (from === undefined || to === undefined) continue
      const color = /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : '#536ae3'
      if (from !== to) widgets.push(Decoration.inline(Math.min(from, to), Math.max(from, to), { style: 'background:' + color + '30' }))
      widgets.push(Decoration.widget(to, () => {
        const caret = document.createElement('span')
        caret.className = 'collaboration-carets__caret'
        caret.style.borderColor = color
        const label = document.createElement('span')
        label.className = 'collaboration-carets__label'
        label.style.background = color
        label.textContent = user.name
        caret.append(label)
        return caret
      }, { key: client + ':' + user.name + color, side: -1 }))
    }
    return DecorationSet.create(doc, widgets)
  }

  extension() {
    const self = this
    const history = (kind: 'undo' | 'redo') => () => ({ tr, dispatch }: import('@tiptap/core').CommandProps) => {
      tr.setMeta('preventDispatch', true)
      const possible = kind === 'undo' ? self.undo.canUndo() : self.undo.canRedo()
      if (possible && dispatch) self.undo[kind]()
      return possible
    }
    return Extension.create({
      name: 'blockBinding',
      priority: 1200,
      addCommands: () => ({
        undo: history('undo'), redo: history('redo'),
        updateUser: (user: Record<string, unknown>) => () => { self.provider.setAwarenessField('user', user); return true },
      }),
      addKeyboardShortcuts() {
        return {
          'Mod-z': () => this.editor.commands.undo(),
          'Mod-y': () => this.editor.commands.redo(),
          'Mod-Shift-z': () => this.editor.commands.redo(),
        }
      },
      addProseMirrorPlugins() {
        return [new Plugin<BlockBinding>({
          key: bindingKey,
          state: { init: () => self, apply: () => self },
          filterTransaction: tr => self.writable || !tr.docChanged || !!tr.getMeta(ySyncPluginKey),
          appendTransaction(transactions, previous, state) {
            if (!transactions.some(tr => tr.docChanged) || transactions.some(tr => tr.getMeta(ySyncPluginKey))) return
            const tr = state.tr
            // Table split/resize commands can copy all of the old cell's
            // attributes. Only the original cell should keep its shared ID.
            state.doc.forEach((table, start) => {
              if (table.type.name !== 'table') return
              const ids = new Set<string>()
              table.descendants((child, pos) => {
                if (child.isText) return
                const id = child.attrs.blockId
                if (!id || ids.has(id)) tr.setNodeAttribute(start + pos + 1, 'blockId', crypto.randomUUID())
                else ids.add(id)
              })
            })
            if (previous.doc.childCount !== state.doc.childCount) return tr.docChanged ? tr : null
            // A wrapper command (paragraph -> quote/list or the inverse)
            // must not take the parent ID away from its existing children.
            state.doc.forEach((node, pos, i) => {
              const before = previous.doc.child(i)
              const id = before.attrs.blockId
              if (before.type === node.type || !id || id === node.attrs.blockId || before.textContent !== node.textContent) return
              if (state.doc.content.content.some(n => n.attrs.blockId === id)) return
              node.descendants((child, offset) => {
                if (child.attrs.blockId === id) tr.setNodeAttribute(pos + offset + 1, 'blockId', node.attrs.blockId)
              })
              tr.setNodeAttribute(pos, 'blockId', id)
            })
            return tr.docChanged ? tr : null
          },
          props: {
            editable: () => self.writable && !self.failed,
            decorations: state => self.decorations(state.doc),
            handleDOMEvents: {
              compositionend() {
                if (self.pendingLayout) setTimeout(() => {
                  if (self.view && !self.failed && self.pendingLayout) self.render(self.view, false)
                }, 0)
                return false
              },
            },
            handleKeyDown(view, event) {
              if (!self.writable || event.isComposing || view.composing || event.keyCode === 229) return false
              const { selection } = view.state
              const id = selection.$from.node(1)?.attrs.blockId
              if (!id || selection.$from.index(0) !== selection.$to.index(0)) return false
              let action: Action | undefined
              if (event.altKey && event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
                action = event.key === 'ArrowUp' ? 'up' : 'down'
              } else if (!event.ctrlKey && !event.altKey && !event.metaKey) {
                const block = selection.$from.node(1)
                if (['codeBlock', 'taskList', 'bulletList', 'orderedList', 'table', 'image', 'blockMath'].includes(block.type.name)) return false
                if (event.key === 'Tab') action = event.shiftKey ? 'outdent' : 'indent'
                if (selection.empty && block.isTextblock && !event.shiftKey && selection.$from.parentOffset === 0
                  && (event.key === 'Backspace' || (event.key === 'Enter' && block.content.size === 0))
                  && self.rows.some(r => r.id === id && r.parent)) action = 'outdent'
              }
              if (!action) return false
              self.action(id, action)
              return true
            },
          },
          view(view) {
            self.view = view
            self.index(view.state.doc)
            self.publish()
            const redraw = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
              if ([...added, ...updated, ...removed].some(id => id !== self.doc.clientID)) {
                queueMicrotask(() => {
                  if (self.view) view.dispatch(view.state.tr.setMeta('presence', true))
                })
              }
            }
            self.doc.on('afterTransaction', self.project)
            self.provider.awareness!.on('change', redraw)
            return {
              update(view, previous) {
                if (self.failed) return
                if (!self.projecting && previous.doc !== view.state.doc) {
                  try { self.write(previous.doc, view.state.doc) }
                  catch (err) { self.fail(err); return }
                }
                self.publish()
              },
              destroy() {
                self.doc.off('afterTransaction', self.project)
                self.provider.awareness!.off('change', redraw)
                self.undo.destroy()
                self.view = undefined
              },
            }
          },
        })]
      },
    })
  }
}
