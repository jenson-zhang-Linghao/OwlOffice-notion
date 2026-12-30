import { useEffect, useRef, useState } from 'react'
import { request } from './media'
import type { Editor } from '@tiptap/core'
import {
  Bold, Italic, Strikethrough, Underline, CodeXml, Highlighter, Link2, List, ListOrdered,
  ListTodo, TextQuote, Heading1, Heading2, Heading3, Pilcrow, SquareCode, Minus, Undo2,
  Redo2, ChevronDown, Check, Image, Table2, Sigma, Radical, type LucideIcon,
} from 'lucide-react'

type Command = {
  title: string; icon: LucideIcon; type: string; level?: 1 | 2 | 3
  run: (editor: Editor) => boolean | void
}
const media: Command[] = [
  { title: '插入图片', icon: Image, type: 'image', run: e => request(e, { type: 'image' }) },
  { title: '插入表格', icon: Table2, type: 'table', run: e => request(e, { type: 'table' }) },
  { title: '插入公式', icon: Sigma, type: 'blockMath', run: e => request(e, { type: 'blockMath' }) },
]
const blocks: Command[] = [
  { title: '正文', icon: Pilcrow, type: 'paragraph', run: e => e.chain().focus().clearNodes().setParagraph().run() },
  ...([1, 2, 3] as const).map(level => ({
    title: ['一级标题', '二级标题', '三级标题'][level - 1], level, type: 'heading',
    icon: [Heading1, Heading2, Heading3][level - 1],
    run: (e: Editor) => e.chain().focus().setHeading({ level }).run(),
  })),
  { title: '无序列表', icon: List, type: 'bulletList', run: e => e.chain().focus().toggleBulletList().run() },
  { title: '有序列表', icon: ListOrdered, type: 'orderedList', run: e => e.chain().focus().toggleOrderedList().run() },
  { title: '待办列表', icon: ListTodo, type: 'taskList', run: e => e.chain().focus().toggleTaskList().run() },
  { title: '引用', icon: TextQuote, type: 'blockquote', run: e => e.chain().focus().toggleBlockquote().run() },
  { title: '代码块', icon: SquareCode, type: 'codeBlock', run: e => e.chain().focus().toggleCodeBlock().run() },
  { title: '分割线', icon: Minus, type: 'horizontalRule', run: e => e.chain().focus().setHorizontalRule().run() },
  ...media,
  { title: '行内公式', icon: Radical, type: 'inlineMath', run: e => request(e, { type: 'inlineMath' }) },
]
const marks: Command[] = [
  { title: '加粗', icon: Bold, type: 'bold', run: e => e.chain().focus().toggleBold().run() },
  { title: '斜体', icon: Italic, type: 'italic', run: e => e.chain().focus().toggleItalic().run() },
  { title: '下划线', icon: Underline, type: 'underline', run: e => e.chain().focus().toggleUnderline().run() },
  { title: '删除线', icon: Strikethrough, type: 'strike', run: e => e.chain().focus().toggleStrike().run() },
  { title: '高亮', icon: Highlighter, type: 'highlight', run: e => e.chain().focus().toggleHighlight().run() },
  { title: '行内代码', icon: CodeXml, type: 'code', run: e => e.chain().focus().toggleCode().run() },
  { title: '链接', icon: Link2, type: 'link', run: e => {
    const href = window.prompt('输入链接地址，留空可取消链接', e.getAttributes('link').href || '')
    if (href === null) return
    const chain = e.chain().focus().extendMarkRange('link')
    if (!href.trim()) return chain.unsetLink().run()
    const url = /^(https?:\/\/|mailto:)/i.test(href) ? href : 'https://' + href
    if (e.state.selection.empty && !e.isActive('link')) {
      return chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href: url } }] }).run()
    }
    return chain.setLink({ href: url }).run()
  } },
]
const active = (e: Editor, c: Command) => e.isActive(c.type, c.level ? { level: c.level } : {})

export function Toolbar({ editor: e, open }: { editor: Editor; open: (anchor: DOMRect) => void }) {
  const current = blocks.slice(1).find(c => active(e, c)) || blocks[0]
  const buttons = (commands: Command[]) => commands.map(c =>
    <button key={c.type} title={c.title} aria-label={c.title} aria-pressed={active(e, c)} onClick={() => c.run(e)}>
      <c.icon />
    </button>)
  return <div className="tools" role="toolbar" aria-label="正文格式" onMouseDown={ev => ev.preventDefault()}>
    <button title="撤销" disabled={!e.can().undo()} onClick={() => e.chain().focus().undo().run()}><Undo2 /></button>
    <button title="重做" disabled={!e.can().redo()} onClick={() => e.chain().focus().redo().run()}><Redo2 /></button>
    <i />
    <button className="format" title="块类型" onClick={ev => open(ev.currentTarget.getBoundingClientRect())}>
      {current.title.replace(/^插入/, '')}<ChevronDown size={14} />
    </button>
    <i />{buttons(marks.slice(0, 5))}<i />{buttons(blocks.slice(4, 8))}<i />
    {buttons(marks.slice(5))}{buttons(blocks.slice(8, 10))}<i />{buttons(media)}
  </div>
}

export type Menu = { x: number; y: number; slash?: number; insert?: number }
export function BlockMenu({ editor, menu, close }: { editor: Editor; menu: Menu; close: () => void }) {
  const [index, select] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const run = (c: Command) => {
    close()
    if (menu.slash !== undefined) {
      const pos = editor.state.selection.from
      if (pos !== menu.slash || pos < 1 || editor.state.doc.textBetween(pos - 1, pos) !== '/') return
      editor.commands.deleteRange({ from: pos - 1, to: pos })
    }
    if (menu.insert !== undefined) {
      editor.chain().insertContentAt(menu.insert, { type: 'paragraph' }).setTextSelection(menu.insert + 1).run()
    }
    c.run(editor)
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return close()
      if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return close()
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') return close()
      if (event.key === 'Enter') return run(blocks[index])
      const next = (index + (event.key === 'ArrowUp' ? -1 : 1) + blocks.length) % blocks.length
      select(next)
      ref.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    }
    const outside = (ev: Event) => { if (!ref.current?.contains(ev.target as Node)) close() }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', outside)
    }
  })
  return <div className="popup blockmenu" ref={ref} style={{
    top: Math.max(6, Math.min(menu.y, innerHeight - 540)), left: Math.max(6, Math.min(menu.x, innerWidth - 204)),
  }} onMouseDown={ev => ev.preventDefault()}>
    {blocks.map((c, i) => <button key={c.title} onMouseMove={() => select(i)} className={i === index ? 'hover' : ''}
      onClick={() => run(c)}><c.icon />{c.title}{!menu.slash && menu.insert === undefined && active(editor, c)
        && (i || !blocks.slice(1).some(b => active(editor, b))) ? <Check className="end" /> : null}</button>)}
  </div>
}
