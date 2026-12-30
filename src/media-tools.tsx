import { request as requestAPI } from './api'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { isInTable, selectedRect } from '@tiptap/pm/tables'
import {
  AlignLeft, AlignCenter, AlignRight, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, ArrowDownToLine,
  Columns3, Rows3, Trash2, TableCellsMerge, TableCellsSplit, TableProperties, Maximize2, Replace,
  X, UploadCloud, Table2, Sigma, Image, Check, TextCursorInput, type LucideIcon,
} from 'lucide-react'
import { bindingFor } from './binding'
import { assetURL, drawMath, locate, request, mediaEvent, currentBlock, addTable, insertBlock, type Request } from './media'
import './media.css'

type Close = () => void
function Dialog({ title, icon: Icon, close, children }: { title: string; icon: LucideIcon; close: Close; children: React.ReactNode }) {
  return <div className="screen media-screen" onMouseDown={e => { if (e.target === e.currentTarget) close() }}>
    <section role="dialog" aria-modal="true" aria-label={title}>
      <div className="dialog-title"><Icon />{title}<button className="end" title="关闭" onClick={close}><X /></button></div>
      {children}
    </section>
  </div>
}

function TablePicker({ editor, anchor, close }: { editor: Editor; anchor: string; close: Close }) {
  const [rows, setRows] = useState(3)
  const [cols, setCols] = useState(3)
  const [head, setHead] = useState(true)
  const insert = (r: number, c: number) => {
    if (r > 0 && r <= 50 && c > 0 && c <= 20 && addTable(editor, anchor, r, c, head)) close()
  }
  return <Dialog title="插入表格" icon={Table2} close={close}>
    <div className="grid-preview">{Array.from({ length: 60 }, (_, i) => {
      const r = Math.floor(i / 10) + 1, c = i % 10 + 1
      return <button key={i} title={r + ' 行 × ' + c + ' 列'} className={r <= rows && c <= cols ? 'filled' : ''}
        onMouseEnter={() => { setRows(r); setCols(c) }} onClick={() => insert(r, c)} />
    })}</div>
    <form onSubmit={e => { e.preventDefault(); insert(rows, cols) }}>
      <div className="dimensions">
        <label>行数<input type="number" min="1" max="50" required value={rows || ''} onChange={e => setRows(+e.target.value)}/></label>
        <label>列数<input type="number" min="1" max="20" required value={cols || ''} onChange={e => setCols(+e.target.value)}/></label>
      </div>
      <div className="media-foot">
        <label><input type="checkbox" checked={head} onChange={e => setHead(e.target.checked)}/>首行为表头</label>
        <button className="primary">插入表格</button>
      </div>
    </form>
  </Dialog>
}

function Upload({ editor, tool, close }: { editor: Editor; tool: Request; close: Close }) {
  const picker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const abort = useRef<AbortController | null>(null)
  async function accept(file?: File) {
    if (!file || busy) return
    setError('')
    if (file.size > 10 * 1024 * 1024) return setError('图片大小不能超过 10 MB')
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return setError('请选择 PNG、JPEG、WebP 或 GIF 图片')
    setBusy(true)
    const controller = new AbortController()
    abort.current = controller
    try {
      const bitmap = await createImageBitmap(file).catch(() => null)
      if (!bitmap) return setError('图片损坏或无法读取')
      bitmap.close()
      const response = await requestAPI('/api/images', { method: 'POST', headers: { 'X-Owl-Document': location.hash.slice(1) }, body: file, signal: controller.signal })
      const result = await response.json()
      if (!response.ok) return setError(result.error)
      if (controller.signal.aborted || editor.isDestroyed) return
      const attrs = { asset: result.id, alt: file.name.replace(/\.[^.]+$/, '').slice(0, 150) }
      if (tool.edit) {
        const target = locate(editor, tool.edit)
        if (target?.node.type.name !== 'image') return setError('原图片已被移除')
        editor.view.dispatch(editor.state.tr.setNodeMarkup(target.pos, undefined, { ...target.node.attrs, ...attrs }))
      } else {
        const node = editor.schema.nodes.image.create({ ...attrs, width: Math.min(100, Math.max(20, Math.round(result.width / editor.view.dom.clientWidth * 100))) })
        if (!insertBlock(editor, tool.anchor!, node)) return setError('插入位置已改变，请重新选择')
      }
      close()
    } catch {
      if (!controller.signal.aborted) setError('上传失败，请检查服务连接后重新选择图片')
    } finally { setBusy(false) }
  }
  useEffect(() => {
    if (tool.file) void accept(tool.file)
    return () => abort.current?.abort()
  }, [])
  return <Dialog title={tool.edit ? '替换图片' : '插入图片'} icon={Image} close={close}>
    <input type="file" ref={picker} accept="image/png,image/jpeg,image/gif,image/webp" hidden
      onChange={ev => { void accept(ev.target.files?.[0]); ev.target.value = '' }}/>
    <button className={'upload-zone' + (over ? ' over' : '')} disabled={busy}
      onClick={() => picker.current?.click()}
      onDragOver={ev => { ev.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={ev => { ev.preventDefault(); setOver(false); void accept(ev.dataTransfer.files[0]) }}>
      <UploadCloud /><b>{busy ? '正在上传…' : '点击选择图片，或拖到这里'}</b>
      <small>PNG、JPEG、GIF、WebP · 最大 10 MB</small>
    </button>
    {error && <p className="warning" role="alert">{error}</p>}
  </Dialog>
}

const samples = [
  ['分数', '\\frac{a}{b}'], ['根式', '\\sqrt{x}'], ['求和', '\\sum_{i=1}^{n} i'],
  ['积分', '\\int_0^1 x^2\\,dx'], ['矩阵', '\\begin{pmatrix}a & b \\\\ c & d\\end{pmatrix}'],
]
function Formula({ editor, tool, close }: { editor: Editor; tool: Request; close: Close }) {
  const existing = tool.edit ? locate(editor, tool.edit) : undefined
  const [inline, choose] = useState(tool.type === 'inlineMath')
  const [source, set] = useState(existing?.node.textContent ?? '')
  const [error, report] = useState('')
  const preview = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const removed = !!tool.edit && existing?.node.type.name !== tool.type
  const change = (value: string) => {
    if (removed) return
    set(value)
    if (!existing) return
    const { pos, node } = existing
    const tr = editor.state.tr.replaceWith(pos + 1, pos + node.nodeSize - 1, value ? editor.schema.text(value) : [])
    editor.view.dispatch(tr)
  }
  useLayoutEffect(() => {
    const value = existing?.node.textContent
    if (value === undefined || value === source || removed) return
    const input = area.current!
    const pos = input.selectionStart
    let prefix = 0
    while (prefix < source.length && source[prefix] === value[prefix]) prefix++
    const caret = Math.max(0, pos + (prefix < pos ? value.length - source.length : 0))
    set(value)
    requestAnimationFrame(() => input.setSelectionRange(caret, caret))
  }, [existing?.node.textContent])
  useEffect(() => {
    let cancelled = false
    if (!source.trim()) { preview.current!.textContent = '公式预览'; report(''); return }
    drawMath(preview.current!, source, !inline).then(message => { if (!cancelled) report(message ?? '') })
    return () => { cancelled = true }
  }, [source, inline])
  const submit = () => {
    if (existing || removed) { close(); return }
    if (!source.trim() || error) return
    const node = editor.schema.nodes[inline ? 'inlineMath' : 'blockMath'].create(null, editor.schema.text(source.trim()))
    if (inline) {
      const { $from } = editor.state.selection
      if (!$from.parent.inlineContent || $from.parent.type.spec.code || $from.parent.type.name === 'image') {
        report('请将光标放在可编辑的正文或表格单元格中')
        return
      }
      const tr = editor.state.tr.replaceSelectionWith(node, false)
      editor.view.dispatch(tr.scrollIntoView())
      editor.view.focus()
    } else if (!insertBlock(editor, tool.anchor!, node)) return report('插入位置已改变，请重新选择')
    close()
  }
  return <Dialog title={tool.edit ? '编辑公式' : '插入公式'} icon={Sigma} close={close}>
    {!tool.edit && <div className="formula-tabs">
      <button aria-pressed={!inline} onClick={() => choose(false)}>独立公式</button>
      <button aria-pressed={inline} onClick={() => choose(true)}>行内公式</button>
    </div>}
    <div className="samples">{samples.map(([label, code]) =>
      <button key={label} onMouseDown={ev => ev.preventDefault()} onClick={() => {
        const input = area.current!
        const from = input.selectionStart
        change(source.slice(0, from) + code + source.slice(input.selectionEnd))
        input.focus()
        requestAnimationFrame(() => input.setSelectionRange(from + code.length, from + code.length))
      }}>{label}</button>)}</div>
    <textarea aria-label="LaTeX 公式" autoFocus ref={area} spellCheck={false} maxLength={8000} disabled={removed}
      value={source} onChange={e => change(e.target.value)} placeholder={'输入 LaTeX，例如 E = mc^2'}
      onKeyDown={ev => { if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') { ev.preventDefault(); submit() } }}/>
    <div className="math-preview" ref={preview}/>
    {(error || removed) && <p className="warning" role="alert">{removed ? '公式已被移除' : error}</p>}
    <div className="media-foot">
      {existing && <button className="danger" onClick={() => {
        editor.commands.deleteRange({ from: existing.pos, to: existing.pos + existing.node.nodeSize })
        close()
      }}><Trash2 />删除</button>}
      <small>{tool.edit ? '修改实时同步' : '⌘ / Ctrl + Enter'}</small>
      <button className="primary" disabled={!tool.edit && (!source.trim() || !!error)} onClick={submit}>
        <Check />{tool.edit ? '完成' : '插入公式'}
      </button>
    </div>
  </Dialog>
}

function Controls({ editor: e }: { editor: Editor }) {
  const table = isInTable(e.state)
  const selection = e.state.selection
  const selected = selection instanceof NodeSelection ? selection.node : selection.$from.parent
  const image = selected.type.name === 'image'
  if (!table && !image) return null
  function button(label: string, Icon: LucideIcon, run: () => void, disabled = false, pressed?: boolean) {
    return <button title={label} aria-label={label} key={label} onClick={run} disabled={disabled} aria-pressed={pressed}>
      <Icon/>
    </button>
  }
  const align = [['left', '左对齐', AlignLeft], ['center', '居中', AlignCenter], ['right', '右对齐', AlignRight]] as const
  if (image) {
    const { blockId, width, align: alignment, asset } = selected.attrs
    const patch = (name: string, value: string | number) => {
      const target = locate(e, blockId)
      if (target) e.view.dispatch(e.state.tr.setNodeAttribute(target.pos, name, value))
    }
    return <div className="context-tools" role="toolbar" aria-label="图片工具" onMouseDown={ev => ev.preventDefault()}>
      {align.map(([key, label, icon]) => button(label, icon, () => patch('align', key), false, alignment === key))}
      <i/>
      {[25, 50, 75, 100].map(n => <button key={n} aria-pressed={width === n} onClick={() => patch('width', n)}>{n}%</button>)}
      <i/>
      {button('编辑图注', TextCursorInput, () => {
        const target = locate(e, blockId)
        if (target) e.chain().focus().setTextSelection(target.pos + 1).run()
      })}
      {button('查看大图', Maximize2, () => request(e, { type: 'image', preview: asset }))}
      {button('替换图片', Replace, () => request(e, { type: 'image', edit: blockId }))}
      {button('删除图片', Trash2, () => {
        const target = locate(e, blockId)
        if (target) e.commands.deleteRange({ from: target.pos, to: target.pos + target.node.nodeSize })
      })}
    </div>
  }
  const rect = selectedRect(e.state)
  const alignment = e.getAttributes('tableCell').align ?? e.getAttributes('tableHeader').align ?? 'left'
  const actions = [
    ['上方插入行', ArrowUpToLine, 'addRowBefore'], ['下方插入行', ArrowDownToLine, 'addRowAfter'],
    ['左侧插入列', ArrowLeftToLine, 'addColumnBefore'], ['右侧插入列', ArrowRightToLine, 'addColumnAfter'],
    ['删除行', Rows3, 'deleteRow'], ['删除列', Columns3, 'deleteColumn'],
    ['切换表头', TableProperties, 'toggleHeaderRow'], ['合并单元格', TableCellsMerge, 'mergeCells'],
    ['拆分单元格', TableCellsSplit, 'splitCell'],
  ] as const
  return <div className="context-tools" role="toolbar" aria-label="表格工具" onMouseDown={ev => ev.preventDefault()}>
    <small>{rect.map.height} 行 × {rect.map.width} 列</small><i/>
    {actions.map(([title, Icon, cmd]) => button(title, Icon, () => {
      const undo = bindingFor(e).undo
      undo.stopCapturing()
      e.chain().focus()[cmd]().run()
      undo.stopCapturing()
    }, !e.can()[cmd]() || (cmd === 'deleteRow' && rect.bottom - rect.top === rect.map.height)
       || (cmd === 'deleteColumn' && rect.right - rect.left === rect.map.width)))}
    <i/>
    {align.map(([key, label, icon]) => button(label, icon, () => e.chain().focus().setCellAttribute('align', key).run(), false, alignment === key))}
    <i/>
    {button('删除表格', Trash2, () => { if (window.confirm('删除整张表格？')) e.chain().focus().deleteTable().run() })}
  </div>
}

export function MediaTools({ editor }: { editor: Editor }) {
  const [tool, setTool] = useState<Request>()
  useEffect(() => {
    const dom = editor.view.dom
    const open = (ev: Event) => {
      const data = (ev as CustomEvent<Request>).detail
      bindingFor(editor).undo.stopCapturing()
      setTool({ anchor: currentBlock(editor), ...data })
    }
    dom.addEventListener(mediaEvent, open)
    return () => dom.removeEventListener(mediaEvent, open)
  }, [editor])
  const close = () => {
    bindingFor(editor).undo.stopCapturing()
    setTool(undefined)
  }
  useEffect(() => {
    if (!tool) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) close() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [tool])
  return <>
    <Controls editor={editor} />
    {tool && (tool.preview ? <div className="screen lightbox" onClick={close}><button title="关闭"><X /></button>
      <img alt="查看大图" src={assetURL(tool.preview)}/></div>
      : tool.type === 'table' ? <TablePicker editor={editor} anchor={tool.anchor!} close={close}/>
      : tool.type === 'image' ? <Upload editor={editor} tool={tool} close={close}/>
      : <Formula editor={editor} tool={tool} close={close}/>)}
  </>
}
