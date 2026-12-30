import { endpoint } from './api'
import { InputRule, Node, type Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { createTable } from '@tiptap/extension-table'
import { bindingFor } from './binding'
import 'katex/dist/katex.min.css'

export type Tool = 'image' | 'table' | 'blockMath' | 'inlineMath'
export type Request = { type: Tool; edit?: string; file?: File; anchor?: string; preview?: string }
export const mediaEvent = 'owl-media'

export function request(editor: Editor, detail: Request) {
  editor.view.dom.dispatchEvent(new CustomEvent(mediaEvent, { detail }))
}
export function locate(editor: Editor, id: string) {
  let result: { node: PMNode; pos: number } | undefined
  editor.state.doc.descendants((node, pos) => {
    if (node.attrs.blockId === id) result = { node, pos }
    return !result
  })
  return result
}
export function currentBlock(editor: Editor, pos = editor.state.selection.from) {
  const doc = editor.state.doc
  return doc.maybeChild(doc.resolve(pos).index(0))?.attrs.blockId ?? doc.lastChild?.attrs.blockId
}
export function assetURL(id: string) {
  return /^[a-f0-9]{64}$/.test(id) ? endpoint('/api/images/' + id) : ''
}

export function insertBlock(editor: Editor, id: string, value: PMNode) {
  const found = locate(editor, id)
  if (!found) return false
  const { node, pos } = found
  // Preserve the blank line, too. A disconnected peer may be typing into it
  // or inserting another block at the very same location.
  const from = node.type.name === 'paragraph' && !node.content.size ? pos : pos + node.nodeSize
  const undo = bindingFor(editor).undo
  undo.stopCapturing()
  const tr = editor.state.tr
  const content = [value]
  if (from === tr.doc.content.size) content.push(editor.schema.nodes.paragraph.create())
  tr.insert(from, content)
  tr.setSelection(value.type.name === 'table'
    ? TextSelection.near(tr.doc.resolve(from + 1)) : NodeSelection.create(tr.doc, from))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  undo.stopCapturing()
  return true
}
export function addTable(editor: Editor, id: string, rows: number, cols: number, header: boolean) {
  return insertBlock(editor, id, createTable(editor.schema, rows, cols, header))
}

export function receiveFiles(editor: Editor, files?: FileList | null, pos?: number) {
  const file = Array.from(files ?? []).find(f => f.type.startsWith('image/'))
  if (!file) return false
  request(editor, { type: 'image', file, anchor: currentBlock(editor, pos) })
  return true
}

export const picture = Node.create({
  name: 'image',
  group: 'block',
  content: 'text*',
  marks: '',
  isolating: true,
  addAttributes() {
    return {
      asset: { default: '', parseHTML: el => el.dataset.asset },
      width: { default: 100, parseHTML: el => Number(el.dataset.width) || 100 },
      align: { default: 'center', parseHTML: el => el.dataset.align },
      alt: { default: '', parseHTML: el => el.querySelector('img')?.alt },
    }
  },
  parseHTML: () => [{ tag: 'figure[data-asset]', contentElement: 'figcaption' }],
  renderHTML({ node }) {
    const { asset, alt, width, align } = node.attrs
    return ['figure', { 'data-asset': asset, 'data-align': align, 'data-width': width },
      ['img', { src: assetURL(asset), alt }], ['figcaption', 0]]
  },
  renderText: ({ node }) => '[图片] ' + (node.textContent || node.attrs.alt),
  addNodeView() {
    return ({ editor, node, getPos }) => {
      const dom = document.createElement('figure')
      const frame = document.createElement('div')
      const img = document.createElement('img')
      const caption = document.createElement('figcaption')
      const handle = document.createElement('span')
      const missing = document.createElement('span')
      frame.className = 'photo'
      frame.contentEditable = 'false'
      img.draggable = false
      missing.className = 'missing'
      missing.textContent = '图片加载失败，可点击替换'
      missing.hidden = true
      img.onerror = () => { missing.hidden = false; img.hidden = true }
      img.onload = () => { missing.hidden = true; img.hidden = false }
      handle.className = 'resize-image'
      handle.title = '拖动调整图片宽度'
      frame.append(img, missing, handle)
      dom.append(frame, caption)
      function update(next: PMNode) {
        if (next.type !== node.type) return false
        node = next
        dom.dataset.blockid = node.attrs.blockId
        dom.dataset.align = node.attrs.align
        frame.style.width = Math.max(10, Math.min(100, node.attrs.width)) + '%'
        if (img.getAttribute('src') !== assetURL(node.attrs.asset)) img.src = assetURL(node.attrs.asset)
        img.alt = node.attrs.alt
        caption.dataset.empty = String(!node.textContent)
        return true
      }
      update(node)
      frame.onmousedown = e => {
        e.preventDefault()
        const pos = getPos()
        if (pos !== undefined) editor.commands.setNodeSelection(pos)
        editor.view.focus()
      }
      img.ondblclick = () => request(editor, { type: 'image', preview: node.attrs.asset })
      missing.onclick = () => request(editor, { type: 'image', edit: node.attrs.blockId })
      handle.onpointerdown = e => {
        e.preventDefault()
        const start = e.clientX
        const initial = Number(node.attrs.width)
        let width = initial
        const scale = node.attrs.align === 'center' ? 2 : node.attrs.align === 'right' ? -1 : 1
        handle.setPointerCapture(e.pointerId)
        handle.onpointermove = event => {
          width = Math.round(Math.max(10, Math.min(100, initial + scale * 100 * (event.clientX - start) / dom.clientWidth)))
          frame.style.width = width + '%'
        }
        handle.onpointerup = () => {
          handle.onpointermove = null
          const pos = getPos()
          if (pos !== undefined) editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'width', width))
        }
        handle.onpointercancel = () => { handle.onpointermove = null; update(node) }
      }
      return {
        dom, contentDOM: caption, update,
        stopEvent: e => frame.contains(e.target as HTMLElement),
        ignoreMutation: m => m.type !== 'selection' && !caption.contains(m.target),
      }
    }
  },
  addKeyboardShortcuts() {
    return { Enter: () => {
      if (!this.editor.isActive('image')) return false
      return this.editor.commands.exitCode() || this.editor.commands.createParagraphNear() ||
        this.editor.commands.command(({ tr, dispatch }) => {
          const { $from } = tr.selection
          if ($from.parent.type.name !== 'image') return false
          const pos = $from.after()
          if (dispatch) {
            if (tr.doc.nodeAt(pos)?.type.name !== 'paragraph') tr.insert(pos, tr.doc.type.schema.nodes.paragraph.create())
            tr.setSelection(TextSelection.create(tr.doc, pos + 1))
          }
          return true
        })
    } }
  },
})

export async function drawMath(element: HTMLElement, source: string, displayMode: boolean) {
  element.dataset.source = source
  const { default: katex } = await import('katex')
  if (element.dataset.source !== source) return
  try {
    if (source.length > 8000) throw Error('公式过长')
    katex.render(source, element, { displayMode, trust: false, throwOnError: true, maxSize: 24, maxExpand: 500, strict: 'ignore' })
    element.classList.remove('math-error')
    return ''
  } catch (error) {
    element.textContent = source
    element.classList.add('math-error')
    return String(error).replace(/^.*?KaTeX parse error: /, '').slice(0, 180)
  }
}

export function mathNode(inline: boolean) {
  const name = inline ? 'inlineMath' : 'blockMath'
  const tag = inline ? 'span' : 'div'
  return Node.create({
    name, inline, group: inline ? 'inline' : 'block', atom: true,
    content: 'text*', marks: '', isolating: true,
    parseHTML: () => [{ tag: tag + '[data-math]', preserveWhitespace: 'full' as const }],
    renderHTML: () => [tag, { 'data-math': name }, 0],
    renderText: ({ node }) => (inline ? '$' : '$$') + node.textContent + (inline ? '$' : '$$'),
    addInputRules() {
      return [new InputRule({
        find: inline ? /(?<![\\$])\$([^$\n]+)\$$/ : /^\$\$([^$\n]+)\$\$$/,
        handler: ({ state, range, match }) => {
          const pos = state.doc.resolve(range.from)
          const source = match[1].trim()
          if (!source || pos.parent.type.spec.code || pos.parent.type.name === 'image') return null
          const formula = this.type.create(null, state.schema.text(source))
          const tr = state.tr
          if (inline) {
            if (!pos.parent.canReplaceWith(pos.index(), pos.index(), this.type)) return null
            tr.replaceWith(range.from, range.to, formula)
            tr.setSelection(TextSelection.create(tr.doc, range.from + formula.nodeSize))
          } else {
            if (pos.depth !== 1 || pos.parent.type.name !== 'paragraph' || pos.end() !== range.to) return null
            const start = pos.before()
            tr.replaceWith(start, pos.after(), [formula, state.schema.nodes.paragraph.create()])
            tr.setSelection(TextSelection.create(tr.doc, start + formula.nodeSize + 1))
          }
        },
      })]
    },
    addNodeView() {
      return ({ node, editor }) => {
        const dom = document.createElement(tag)
        dom.className = 'formula ' + name
        dom.setAttribute('role', 'math')
        dom.title = '点击编辑公式'
        dom.contentEditable = 'false'
        const update = (next: PMNode) => {
          if (next.type !== node.type) return false
          node = next
          dom.dataset.blockid = node.attrs.blockId
          dom.setAttribute('aria-label', node.textContent)
          if (!node.textContent) {
            dom.dataset.source = ''
            dom.textContent = '空公式'
          } else if (dom.dataset.source !== node.textContent) void drawMath(dom, node.textContent, !inline)
          return true
        }
        update(node)
        dom.onclick = e => {
          e.preventDefault()
          request(editor, { type: name, edit: node.attrs.blockId })
        }
        return { dom, update, ignoreMutation: () => true }
      }
    },
  })
}
