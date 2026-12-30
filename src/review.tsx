import { api, message, type Notice, type Role } from './api'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import { AtSign, Check, ChevronRight, ListTree, MessageSquarePlus, Plus, RotateCcw, Send, X } from 'lucide-react'
import { bindingFor } from './binding'
import type { User } from './editor'
import { capture, ranges, leaf, type Anchor, type Tag, type Message } from './discussion'

export type Pane = 'comments' | 'outline' | 'history' | null
const narrow = () => innerWidth < 920
const time = (date: number) => new Date(date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const trigger = (before: string) => before.match(/(?<![a-zA-Z0-9._%+-])@([^\s@]{0,12})$/)?.[1]

function Picker({ users, query, rect, choose, close }: {
  users: User[]; query: string; rect: DOMRect | { left: number; top: number; bottom: number }
  choose: (u: User) => void; close: () => void
}) {
  const [index, set] = useState(0)
  const options = users.filter(u => u.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)
  const active = Math.min(index, options.length - 1)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') close()
      else if (active < 0) return
      else if (e.key === 'Enter' || e.key === 'Tab') choose(options[active])
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') set((active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  if (!options.length) return null
  const height = options.length * 37 + 42
  return <div className="popup picker" style={{ left: Math.max(6, Math.min(innerWidth - 234, rect.left)),
    top: rect.bottom + height < innerHeight ? rect.bottom + 5 : Math.max(6, rect.top - height) }}
    onMouseDown={ev => ev.preventDefault()}>
    <small>提及协作者</small>
    {options.map((u, i) => <button key={u.id} className={i === active ? 'hover' : ''} onMouseMove={() => set(i)} onClick={() => choose(u)}>
      <span className="avatar" style={{ backgroundColor: u.color }}>{u.name[0]}</span>{u.name}
      {u === users.at(-1) && <small>我</small>}
    </button>)}
  </div>
}

function mentionQuery(editor: Editor) {
  const { empty, $from } = editor.state.selection
  if (!empty || !editor.view.hasFocus() || editor.view.composing || !$from.parent.canReplaceWith($from.index(), $from.index(), editor.schema.nodes.mention)) return
  return trigger($from.parent.textBetween(0, $from.parentOffset, '', '\uFFFC'))
}

type Draft = { reply: string; anchors: Anchor[]; text: string; tags: Tag[] }
function Composer({ users, draft, edit, send, cancel }: {
  draft: Draft; edit: (draft: Draft) => void
  users: User[]; send: (text: string, tags: Tag[]) => void; cancel: () => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const { text, tags, reply } = draft
  const [query, ask] = useState<string>()
  const update = (value: string, cursor: number, added?: Tag) => {
    let start = 0, suffix = 0
    while (start < text.length && start < cursor && text[start] === value[start]) start++
    while (suffix < Math.min(text.length, value.length) - start && text.at(-1 - suffix) === value.at(-1 - suffix)) suffix++
    const next = tags.flatMap(t => t.start + t.name.length + 1 <= start ? [t] : t.start >= text.length - suffix
      ? [{ ...t, start: t.start + value.length - text.length }] : [])
    if (added) next.push(added)
    edit({ ...draft, text: value, tags: next.sort((a,b) => a.start - b.start) })
    ask(trigger(value.slice(0, cursor)))
  }
  const submit = () => { if (text.trim()) send(text, tags) }
  return <div className="composer">
    <textarea ref={ref} autoFocus aria-label={reply ? '回复内容' : '评论内容'} placeholder="输入内容，@ 提及协作者" rows={3} value={text}
      maxLength={4000} onChange={e => update(e.target.value, e.target.selectionStart)} onBlur={() => ask(undefined)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') submit()
        if (e.key === 'Escape') { e.stopPropagation(); cancel() }
      }} />
    <div className="row">
      <button title="提及协作者" onMouseDown={e => e.preventDefault()} onClick={() => {
        const box = ref.current!
        const pos = box.selectionStart
        update(text.slice(0, pos) + '@' + text.slice(box.selectionEnd), pos + 1)
        box.focus()
        requestAnimationFrame(() => box.setSelectionRange(pos + 1, pos + 1))
      }}><AtSign size={16}/></button>
      <button className="end" onClick={cancel}>取消</button>
      <button className="primary" disabled={!text.trim()} onClick={submit}><Send size={14}/>{reply ? '发送回复' : '发布评论'}</button>
    </div>
    {query !== undefined && ref.current && <Picker users={users} query={query} rect={ref.current.getBoundingClientRect()} close={() => ask(undefined)} choose={u => {
      const box = ref.current!
      const end = box.selectionStart, start = end - query.length - 1
      if (text.slice(start, end) !== '@' + query) return ask(undefined)
      const cursor = start + u.name.length + 2
      update(text.slice(0, start) + '@' + u.name + ' ' + text.slice(end), cursor, { start, id: u.id, name: u.name })
      requestAnimationFrame(() => box.setSelectionRange(cursor, cursor))
    }}/>}
  </div>
}

function Post({ message }: { message: Message }) {
  const { author, created, text, tags } = message
  let end = 0
  const parts = tags.map(t => {
    const plain = text.slice(end, t.start)
    end = t.start + t.name.length + 1
    return <span key={t.start}>{plain}<span className="mention" data-mention={t.id}>@{t.name}</span></span>
  })
  return <div className="post">
    <div className="row"><span className="avatar" style={{ backgroundColor: author.color }}>{author.name[0]}</span>
      <b>{author.name}</b><small>{time(created)}</small></div>
    <div>{parts}{text.slice(end)}</div>
  </div>
}

function jump(editor: Editor, pos: number, close: () => void) {
  const dom = editor.view.domAtPos(pos)
  const el = editor.view.nodeDOM(pos) ?? dom.node
  const target = el instanceof HTMLElement ? el : el.parentElement
  target?.scrollIntoView({ block: 'center' })
  if (target && target !== editor.view.dom) target.animate([{ backgroundColor: '#dfe6ff' }, { backgroundColor: 'transparent' }], 1100)
  if (narrow()) close()
}

function Outline({ editor, close }: { editor: Editor; close: () => void }) {
  const doc = editor.state.doc
  const entries = useMemo(() => {
    const list: { id: string; level: number; pos: number; title: string }[] = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'heading') list.push({ id: node.attrs.blockId, pos, level: node.attrs.level,
        title: node.textBetween(0, node.content.size, '', leaf) || '无标题' })
    })
    return list
  }, [doc])
  const [active, mark] = useState('')
  const [fold, toggle] = useState<Record<string, boolean>>({})
  useLayoutEffect(() => {
    const container = editor.view.dom.closest('.scroll')!
    const update = () => {
      const top = container.getBoundingClientRect().top + 45
      let id = entries[0]?.id
      for (const entry of entries) {
        const node = editor.view.nodeDOM(entry.pos)
        if (!(node instanceof HTMLElement) || node.getBoundingClientRect().top > top) break
        id = entry.id
      }
      mark(id)
    }
    update()
    container.addEventListener('scroll', update)
    return () => container.removeEventListener('scroll', update)
  }, [entries, editor])
  let hidden = 4
  const min = entries.reduce((n, item) => Math.min(n, item.level), 3)
  return <div className="outline panel-body">
    {!entries.length && <div className="hint"><ListTree/>添加一至三级标题后，目录会自动更新。</div>}
    {entries.map(({ id, title, level, pos }, i) => {
      if (level > hidden) return null
      hidden = fold[id] ? level : 4
      return <div key={id} className="row" style={{ paddingLeft: (level - min) * 16 }}>
        {entries[i+1]?.level > level ? <button title={fold[id] ? '展开子目录' : '收起子目录'} onClick={() => toggle({ ...fold, [id]: !fold[id] })}>
          <ChevronRight size={14} style={{ rotate: fold[id] ? '' : '90deg' }}/></button> : <i/>}
        <button title={title} aria-current={active === id} onClick={() => { jump(editor, pos, close); mark(id) }}><span>{title}</span></button>
      </div>
    })}
  </div>
}

const filters = ['未解决', '已解决', '@我的'] as const
type Filter = typeof filters[number]
export function Review({ editor, user, peers, pane, show, onUnread, documentId, role, target }: {
  role: Role; target?: Notice
  onUnread: (value: boolean) => void; documentId: string
  editor: Editor; user: User; peers: User[]; pane: Pane; show: (v: Pane) => void
}) {
  const binding = bindingFor(editor)
  const { threads, resolved, replies } = binding
  const canDiscuss = role !== 'viewer'
  const [error, warn] = useState('')
  const [sending, lock] = useState(false)
  const submit = async (value: object) => {
    if (sending) return false
    warn('')
    lock(true)
    try { await api('documents/' + documentId + '/comments',value); return true }
    catch (e) { warn(message(e)); return false }
    finally { lock(false) }
  }
  const [filter, change] = useState<Filter>('未解决')
  const [selected, select] = useState('')
  const [draft, compose] = useState<Draft>()
  const [dismissed, dismiss] = useState('')
  const [placement, place] = useState<DOMRect>()
  const users = useMemo(() => {
    const list = new Map<string, User>()
    for (const peer of peers) if (peer.id) list.set(peer.id, peer)
    list.delete(user.id)
    return [...list.values(), user]
  }, [user, peers, threads.size, replies.size])
  const doc = editor.state.doc
  const mentions = useMemo(() => {
    const items: { id: string; pos: number; text: string }[] = []
    doc.descendants((node, pos, parent) => {
      if (node.type.name === 'mention' && node.attrs.userId === user.id && parent)
        items.push({ pos, id: node.attrs.blockId, text: parent.textBetween(0, parent.content.size, '', leaf).slice(0, 90) })
    })
    return items
  }, [doc, user.id])
  const inboxKey = 'mentions-' + documentId + '-' + user.id
  const [seen, read] = useState<string[]>(() => JSON.parse(localStorage.getItem(inboxKey) || '[]'))
  const addressed = [...mentions.map(m => m.id), ...[...threads.values(), ...replies.values()]
    .filter(m => m.tags.some(tag => tag.id === user.id)).map(m => m.id)]
  const unread = addressed.some(id => !seen.includes(id))
  useEffect(() => {
    if (unread && pane === 'comments' && filter === '@我的') {
      localStorage.setItem(inboxKey, JSON.stringify(addressed))
      read(addressed)
    }
    onUnread(unread)
  }, [unread, pane, filter, inboxKey, onUnread])
  const query = binding.writable ? mentionQuery(editor) : undefined
  const { from, to } = editor.state.selection
  const token = [from, to, query].join('/')
  useEffect(() => { if (dismissed && dismissed !== token) dismiss('') }, [token, dismissed])
  const close = () => show(null)
  const activate = (id: string) => {
    select(id)
    change('未解决')
    show('comments')
    requestAnimationFrame(() => document.getElementById('discussion-' + id)?.scrollIntoView({ block: 'nearest' }))
  }
  useEffect(() => {
    if (!target?.target) return
    if (target.kind === 'body') {
      const found = mentions.find(m => m.id === target.target)
      if (found) jump(editor,found.pos,close)
      else { show('comments'); change('@我的') }
    } else {
      activate(target.target)
      if (resolved.get(target.target)) change('已解决')
    }
  }, [target])
  const start = () => {
    if (!canDiscuss) return
    if (draft?.text && draft.reply) {
      show('comments')
      change(resolved.get(draft.reply) ? '已解决' : '未解决')
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
      return
    }
    activate('')
    if (!draft?.text) compose({ reply: '', anchors: capture(binding), text: '', tags: [] })
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
  }
  useEffect(() => {
    binding.activeThread = pane === 'comments' ? selected : ''
    binding.redraw()
  }, [selected, pane, binding])
  useEffect(() => {
    const dom = editor.view.dom
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyM' && !e.isComposing) { e.preventDefault(); start() }
    }
    const click = (e: MouseEvent) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-thread]')?.dataset.thread
      if (id && editor.state.selection.empty) activate(id)
    }
    dom.addEventListener('keydown', key, true)
    dom.addEventListener('click', click)
    return () => { dom.removeEventListener('keydown', key, true); dom.removeEventListener('click', click) }
  })
  const floating = canDiscuss && from < to && editor.view.hasFocus() && !!doc.textBetween(from, to, ' ', leaf).trim() && editor.state.selection instanceof TextSelection
  useLayoutEffect(() => {
    const scroll = editor.view.dom.closest('.scroll')!
    const update = () => {
      if (!floating) return place(undefined)
      const range = window.getSelection()
      if (range?.rangeCount && !range.isCollapsed) {
        const box = range.getRangeAt(0).getBoundingClientRect()
        place(box.top > scroll.getBoundingClientRect().top && box.top < innerHeight ? box : undefined)
      }
    }
    update()
    scroll.addEventListener('scroll', update)
    return () => scroll.removeEventListener('scroll', update)
  }, [floating, editor, from, to, doc, pane])
  const composer = draft && <Composer key={draft.reply || 'new'} users={users} edit={compose} draft={draft} cancel={() => compose(undefined)}
    send={async (text, tags) => {
      const msg = { text, tags, id: crypto.randomUUID(), author: user, created: Date.now() }
      if (!binding.writable) {
        if (!await submit({ text, tags, id: msg.id, thread: draft.reply, anchors: draft.anchors })) return
      } else if (draft.reply) {
        binding.tree.doc.transact(() => {
          replies.set(msg.id, { ...msg, thread: draft.reply })
          resolved.set(draft.reply, false)
        })
      } else threads.set(msg.id, { ...msg, anchors: draft.anchors })
      activate(draft.reply || msg.id)
      compose(undefined)
    }} />
  const sorted = (a: Message, b: Message) => a.created - b.created || a.id.localeCompare(b.id)
  const grouped = new Map<string, Message[]>()
  for (const reply of [...replies.values()].sort(sorted)) {
    if (!grouped.has(reply.thread)) grouped.set(reply.thread, [])
    grouped.get(reply.thread)!.push(reply)
  }
  const list = [...threads.values()].sort(sorted).reverse().filter(t => filter === '@我的'
    ? [t, ...grouped.get(t.id) ?? []].some(m => m.tags.some(tag => tag.id === user.id))
    : !!resolved.get(t.id) === (filter === '已解决'))
  return <>
    {query !== undefined && dismissed !== token && <Picker users={users} query={query} rect={editor.view.coordsAtPos(from)} close={() => dismiss(token)} choose={u => {
      if (mentionQuery(editor) !== query) return
      editor.chain().focus().insertContentAt({ from: from - query.length - 1, to: from }, [
        { type: 'mention', attrs: { userId: u.id, label: u.name } }, { type: 'text', text: ' ' },
      ]).run()
    }}/>}
    {floating && placement && !draft && <button className="quick-comment" style={{
      left: Math.max(6, Math.min(innerWidth - 95, placement.left + placement.width / 2 - 40)), top: placement.top - 39,
    }} onMouseDown={e => e.preventDefault()} onClick={start}><MessageSquarePlus size={16}/>添加评论</button>}
    {(pane === 'outline' || pane === 'comments') && <div className={'review ' + pane}>
      <div className="row panel-head">{pane === 'outline' ? '文档目录' : '评论'}
        {canDiscuss && pane === 'comments' && <button className="end" title="新建评论" onMouseDown={e => e.preventDefault()} onClick={start}><Plus/></button>}
        <button className={pane === 'outline' || !canDiscuss ? 'end' : ''} title="关闭面板" onClick={close}><X/></button>
      </div>
      {pane === 'outline' ? <Outline editor={editor} close={close}/> : <>
        <div className="row filters">{filters.map(f => <button key={f} className={f === '@我的' && unread ? 'unread' : ''} aria-pressed={filter === f} onClick={() => change(f)}>{f}</button>)}</div>
        {error && <div className="account-error" role="alert">{error}</div>}
        <div className="panel-body">
          {draft && !draft.reply && <div className="thread selected">
            <div className="quote">{draft.anchors.map(a => a.quote).join(' ') || '整篇文档'}</div>{composer}
          </div>}
          {filter === '@我的' && mentions.map(m => <button className="mention-link" key={m.pos} onClick={() => jump(editor, m.pos, close)}><AtSign size={15}/>{m.text}</button>)}
          {list.map(thread => {
            const { id, anchors } = thread
            const points = ranges(binding, doc, anchors)
            const done = resolved.get(id)
            return <div key={id} id={'discussion-' + id} className={'thread' + (selected === id ? ' selected' : '')}>
              {anchors.length > 0 && <button className="quote" disabled={!points.length} onClick={() => {
                select(id)
                jump(editor, points[0].from, close)
              }}>{!points.length && '原文已删除 · '}{anchors.map(a => a.quote).join(' ')}</button>}
              <Post message={thread}/>
              {grouped.get(id)?.map(reply => <Post key={reply.id} message={reply}/>)}
              {canDiscuss && <div className="row thread-actions">
                <button disabled={!!draft?.text} onClick={() => { select(id); compose({ reply: id, anchors: [], text: '', tags: [] }) }}>回复</button>
                <button className="end" onClick={() => binding.writable ? resolved.set(id, !done) : void submit({ thread: id, resolved: !done })}>
                  {done ? <RotateCcw size={14}/> : <Check size={14}/>}{done ? '重新打开' : '解决评论'}</button>
              </div>}
              {draft?.reply === id && composer}
            </div>
          })}
          {!draft && !list.length && !(filter === '@我的' && mentions.length) && <div className="hint">
            <MessageSquarePlus/>{filter === '未解决' ? canDiscuss ? '选中文字即可添加评论' : '暂无评论' : filter === '@我的' ? '正文和评论中的提及会显示在这里' : '暂无已解决的评论'}
            {canDiscuss && filter === '未解决' && <button onClick={start}>添加文档评论</button>}
          </div>}
        </div>
      </>}
    </div>}
  </>
}
