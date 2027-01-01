import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor } from '@tiptap/core'
import {
  ArrowLeft, ArrowUpRight, PanelLeft, Search, Star, Plus, FileText, Ellipsis, CloudCheck, Bell,
  CloudOff, RefreshCw, CircleHelp, X, Pencil, History, MessageSquare, CalendarDays, Lightbulb, NotebookPen,
  Rocket, ListTree, Download, Image, Maximize2, UsersRound, Palette,
} from 'lucide-react'
import { mountEditor, type DocumentInfo, type Peer, type User } from './editor'
import { MediaTools } from './media-tools'
import { BlockHandles } from './handles'
import { Toolbar, BlockMenu, type Menu } from './blocks'
import { Review, type Pane } from './review'
import type { RecoveryCopy } from './recovery'
import { Versions } from './history'
import { bindingFor } from './binding'
import './style.css'
import './review.css'
import { api, demo, cloudFile, request, canWrite, roles, type Notice, type Account } from './api'
import { CloudLink, SessionGate, Share, Inbox, Profile, type Sharing } from './accounts'
import './accounts.css'

const icons = { weekly: Rocket, guide: Palette, meeting: CalendarDays, notes: NotebookPen, ideas: Lightbulb, blank: FileText }
const saved = <T,>(key: string, fallback: T): T => JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
const currentId = () => location.hash.slice(1)
const pageWidths = { standard: '标准', wide: '较宽', full: '全宽' } as const
type PageWidth = keyof typeof pageWidths
export type Panel = 'import' | 'inbox' | 'search' | 'star' | 'profile' | 'share' | 'help' | 'more' | 'peers' | null

function DocIcon({ kind }: { kind: string }) {
  const Icon = icons[kind as keyof typeof icons] || FileText
  return <Icon className={'icon ' + kind} />
}
function Avatar({ user }: { user: User }) {
  return <span className="avatar" style={{ background: user.color }} title={user.name}>{user.name.slice(0, 1)}</span>
}

export function App({ user, legacy, update }: { user: Account; legacy: boolean; update: (u: Account, imported?: boolean) => void }) {
  const [items, inbox] = useState<Notice[]>([])
  const [target, focus] = useState<Notice>()
  const [serial, accessChanged] = useState(0)
  const revision = useRef(0)
  const starsKey = 'stars-' + user.id
  const [docs, setDocs] = useState<DocumentInfo[]>([])
  const [id, select] = useState(currentId)
  const [sidebar, showSidebar] = useState(innerWidth > 860)
  useEffect(() => {
    const desktop = matchMedia('(min-width: 861px)')
    const change = () => showSidebar(desktop.matches)
    desktop.addEventListener('change', change)
    return () => desktop.removeEventListener('change', change)
  }, [])
  const [stars, setStars] = useState<string[]>(() => saved(starsKey, []))
  const [panel, open] = useState<Panel>(null)
  const [query, search] = useState('')
  const [failure, fail] = useState('')
  const [busy, creating] = useState(false)
  const selected = docs.find(d => d.id === id)
  const load = useCallback(async () => {
    try {
      const tick = ++revision.current
      const result = await request('/api/documents')
      if (!result.ok) throw Error()
      const list: DocumentInfo[] = await result.json()
      if (tick !== revision.current) return
      setDocs(previous => list.map(item => {
        const current = previous.find(d => d.id === item.id)
        return current && item.id === currentId() && current.grant_id === item.grant_id && current.updated >= item.updated ? current : item
      }))
      fail('')
      if (list.length && (!currentId() || (demo && !list.some(item => item.id === currentId())))) {
        const first = list.find(d => d.kind === 'weekly') || list[0]
        history.replaceState(null, '', '#' + first.id)
        select(first.id)
      } else if (!list.some(item => item.id === currentId())) document.title = 'OwlOffice'
      return list
    } catch { fail('无法加载文档列表') }
  }, [])
  useEffect(() => {
    load()
    const change = () => { select(currentId()); open(null); load() }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        open('search')
      }
      if (e.key === 'Escape') open(null)
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('online', load)
    window.addEventListener('focus', load)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('online', load)
      window.removeEventListener('focus', load)
      window.removeEventListener('keydown', key)
    }
  }, [load])
  useEffect(() => {
    if (demo) {
      const changed = () => { void load() }
      window.addEventListener('demo-files', changed)
      return () => window.removeEventListener('demo-files', changed)
    }
    const events = new EventSource('/api/events')
    let latest = 0
    const notices = async () => {
      const tick = ++latest
      try {
        const next = await api<Notice[]>('notifications')
        if (tick === latest) inbox(next)
      } catch { /* The stream requests a fresh inbox after reconnect. */ }
    }
    const refresh = async () => {
      void notices()
      const list = await load()
      if (list?.some(item => item.id === currentId())) accessChanged(n => n+1)
    }
    events.onmessage = ({ data }) => {
      if (data === 'logout') window.dispatchEvent(new Event('signed-out'))
      if (data === 'profile') api('account/me').then(data => { if (data.user) update(data.user) }).catch(() => {})
      if (data === 'refresh') refresh()
      if (data === 'inbox') void notices()
    }
    events.onerror = () => { void load() }
    window.addEventListener('reload-access',refresh)
    return () => { events.close(); window.removeEventListener('reload-access',refresh) }
  }, [load])
  useEffect(() => { if (!panel) search('') }, [panel])
  const go = (to: string) => {
    location.hash = to
    open(null)
    if (innerWidth <= 860) showSidebar(false)
  }
  const create = async () => {
    if (busy) return
    creating(true)
    try {
      const response = await request('/api/documents', { method: 'POST' })
      if (!response.ok) throw Error()
      const doc = await response.json()
      setDocs(old => [...old.filter(d => d.id !== doc.id), doc])
      go(doc.id)
    } catch { fail('创建失败，请检查连接') }
    finally { creating(false) }
  }
  const toggleStar = () => {
    const next = stars.includes(id) ? stars.filter(x => x !== id) : [...stars, id]
    setStars(next)
    localStorage.setItem(starsKey, JSON.stringify(next))
  }
  const patch = useCallback((data: Partial<DocumentInfo>) => {
    setDocs(old => old.map(d => d.id === id ? { ...d, ...data } : d))
  }, [id])

  const rows = (items: DocumentInfo[]) => items.map(d =>
    <button className={'doc-row ' + (id === d.id ? 'selected' : '')} key={d.id} onClick={() => go(d.id)}>
      <DocIcon kind={d.kind} /><span>{d.title}</span>
      {stars.includes(d.id) && <Star className="gold end" size={13} />}
    </button>)
  const found = docs.filter(d => panel === 'star' ? stars.includes(d.id) : d.title.toLowerCase().includes(query.toLowerCase()))
  return <div className="app">
    {sidebar && <>
      <div className="screen mobile" onClick={() => showSidebar(false)} />
      <aside>
        <div className="brand"><img src={demo ? "./owl.svg" : "/owl.svg"} alt="" width="31" height="31" />OwlOffice{demo && <small className="demo-tag">Demo</small>}
          <button className="end mobile" title="收起侧栏" onClick={() => showSidebar(false)}><PanelLeft /></button>
        </div>
        <button className="create" onClick={create} disabled={busy}><Plus />新建文档</button>
        <button onClick={() => open('search')}><Search />搜索文档<kbd className="end">⌘ K</kbd></button>
        <button onClick={() => open('star')}><Star />我的收藏</button>
        {!demo && <button aria-label="消息通知" onClick={() => open('inbox')}><Bell/>消息通知{items.some(n => !n.seen) && <small className="end counter">{items.filter(n => !n.seen).length}</small>}</button>}
        <div className="section"><span>我的文档</span><button className="end" title="添加文档" disabled={busy} onClick={create}><Plus size={16}/></button></div>
        <nav>{rows(docs.filter(d => d.role === 'owner'))}
          {docs.some(d => d.role !== 'owner') && <div className="section">与我共享</div>}
          {rows(docs.filter(d => d.role !== 'owner'))}
        </nav>
        {failure && <button onClick={load}>{failure}<RefreshCw /></button>}
        {demo ? <div className="demo-tip">
          <strong>本地体验</strong>
          <span>修改仅保存在此浏览器。点击「双窗协作」，试试同步编辑和评论。</span>
        </div> : <CloudLink/>}
        <button className="help" onClick={() => open('help')}><CircleHelp />使用帮助</button>
        {legacy && <button className="legacy" onClick={() => open('import')}>认领旧文档</button>}
        {demo ? <a className="demo-source" href="https://github.com/jenson-zhang-Linghao/OwlOffice-notion" target="_blank" rel="noopener noreferrer">
          <ArrowUpRight size={16}/>GitHub 源码
        </a> : <button className="account" title="账号设置" onClick={() => open('profile')}><Avatar user={user} />{user.name}<Pencil className="end" size={15}/></button>}
      </aside>
    </>}
    {selected ? <Workspace key={id + selected.grant_id} serial={serial} target={target?.doc === id ? target : undefined} doc={selected} user={user} starred={stars.includes(id)} star={toggleStar}
      toggleSidebar={() => showSidebar(!sidebar)} panel={panel} open={open} patch={patch} />
      : <main className="empty"><button className="mobile" onClick={() => showSidebar(true)}>打开侧栏</button>{failure || (docs.length ? '无权访问或文档不存在' : '正在打开文档…')}
        {(failure || docs.length > 0) && <button onClick={load}>重新加载</button>}</main>}
    {(panel === 'search' || panel === 'star') && <Modal title={panel === 'star' ? '我的收藏' : '搜索文档'} close={() => open(null)}>
      {panel === 'search' && <input autoFocus placeholder="输入文档名称" value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && found.length) go(found[0].id) }} />}
      {found.length ? rows(found) : <p>{panel === 'star' ? '点击右上角的星标即可收藏文档。' : '没有匹配的文档'}</p>}
    </Modal>}
    {(panel === 'profile' || panel === 'import') && <Modal title="账号设置" close={() => open(null)}>
      <Profile claim={panel === 'import'} user={user} legacy={legacy} update={update} close={() => open(null)}/>
    </Modal>}
    {panel === 'inbox' && <Modal title="消息通知" close={() => open(null)}>
      <Inbox items={items} open={item => {
        api('notifications',{ id: item?.id || 'all' }).then(() => inbox(old => old.map(n => item && n.id !== item.id ? n : { ...n, seen: 1 }))).catch(() => fail('标记已读失败'))
        if (item) { focus({ ...item }); go(item.doc) }
      }}/>
    </Modal>}
    {panel === 'help' && <Modal title="编辑快捷方式" close={() => open(null)}>
      <p>在空行输入 / 或点击左侧加号插入块，用方向键选择，回车确认。</p>
      <p>选中文字添加评论，也可按 Ctrl / ⌘ + Alt / Option + M。正文和评论中输入 @，用方向键选人，回车确认。</p>
      <p>右上角可打开实时目录和评论。更多操作中可命名、预览和恢复历史版本。</p>
      <p>从工具栏或 / 菜单插入图片、表格和公式。可以粘贴或拖入图片，双击图片查看大图。</p>
      <p>点击表格显示行列工具，拖选多个单元格可合并。点击公式编辑 LaTeX，已有公式的修改会实时同步。也可键入 $x^2$ 或在空行键入 $$x^2$$。</p>
      <p>拖动块左侧的六点手柄，上下沿用于排序，中间区域用于嵌套。点击手柄可打开移动菜单。移动父块时会带上所有子块。</p>
      <p>按 Alt / Option + Shift + ↑ 或 ↓ 上下移动同级块。正文用 Tab 和 Shift + Tab 调整层级。列表和代码块使用手柄调整整块层级。</p>
      <p>输入 ## 后按空格创建二级标题，输入 - 或 [] 后按空格创建列表或待办。</p>
      <p>⌘ / Ctrl + K 搜索文档，⌘ / Ctrl + Z 撤销自己的正文编辑。</p>
      {demo ? <p>点击「双窗协作」打开另一个标签页。同一浏览器的两个标签页可以一起编辑。数据只保存在本机，清除站点数据会删除文档和图片。</p> :
        <p>所有者可按账号邀请成员，或生成有期限的分享链接。对方登录并加入后即可协作。</p>}
    </Modal>}
  </div>
}

function Modal({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  return <div className="screen" onMouseDown={ev => { if (ev.target === ev.currentTarget) close() }}>
    <section role="dialog" aria-label={title} aria-modal="true">
      <div className="dialog-title">{title}<button title="关闭" className="end" onClick={close}><X /></button></div>
      {children}
    </section>
  </div>
}

export function Workspace({ doc, user, renameCloud, serial, target, starred, star, toggleSidebar, panel, open, patch, embedded }: {
  renameCloud?: (name: string) => Promise<void>
  embedded?: { onReady: (editor: Editor) => void }
  serial: number; target?: Notice; doc: DocumentInfo; user: User; starred: boolean; star: () => void; toggleSidebar: () => void
  panel: Panel; open: (panel: Panel) => void; patch: (data: Partial<DocumentInfo>) => void
}) {
  const editable = canWrite(doc.role)
  const [sharing, members] = useState<Sharing>({ members: [] })
  const refreshMembers = useCallback(() => {
    api('documents/' + doc.id + '/share').then(members).catch(() => {})
  }, [doc.id])
  useEffect(refreshMembers,[refreshMembers, serial, panel === 'share'])
  const [editor, setEditor] = useState<Editor>()
  const [peers, setPeers] = useState<Peer[]>([])
  const [status, setStatus] = useState('连接中…')
  const [count, setCount] = useState(0)
  const [, refresh] = useState(0)
  const [unread, setUnread] = useState(false)
  const [copies, setCopies] = useState<RecoveryCopy[]>([])
  const [notice, notify] = useState('')
  const [pane, show] = useState<Pane>(null)
  const [menu, setMenu] = useState<Menu>()
  const [wide, expand] = useState(() => saved('wide', false))
  const widthKey = 'owl-embed-page-width:' + doc.id
  const [pageWidth, setPageWidth] = useState<PageWidth>(() => {
    const stored = embedded ? localStorage.getItem(widthKey) : null
    return stored === 'wide' || stored === 'full' ? stored : 'standard'
  })
  const [cover, showCover] = useState(() => !embedded && saved('cover-' + doc.id, doc.kind === 'weekly'))
  const root = useRef<HTMLDivElement>(null)
  const titleEdited = useRef(false)
  const startingTitle = useRef(doc.title)
  const [renameError, warn] = useState('')
  const title = useRef<HTMLInputElement>(null)
  const session = useRef<ReturnType<typeof mountEditor> | null>(null)
  useEffect(() => {
    let previous: Editor['state']['doc'] | undefined
    const update = (e: Editor) => {
      if (previous !== e.state.doc) {
        previous = e.state.doc
        setCount(previous.textContent.replace(/\s/g, '').length)
      }
      refresh(n => n + 1)
    }
    const mounted = mountEditor({
      element: root.current!, id: doc.id, user, role: doc.role, grant: doc.grant_id,
      onRecovery: (items, message) => { setCopies(items); if (message) notify(message) },
      onStatus: setStatus, onPeers: setPeers, onMetadata: patch,
      onReady: e => {
        setEditor(e)
        embedded?.onReady(e)
        update(e)
        e.on('update', ({ editor }) => {
          setMenu(undefined)
          const { $from, empty } = editor.state.selection
          if (editor.view.hasFocus() && empty && $from.parent.textContent === '/' && !editor.view.composing && !editor.isActive('codeBlock')) {
            const pos = editor.view.coordsAtPos($from.pos)
            setMenu({ x: pos.left, y: pos.bottom + 5, slash: $from.pos })
          }
        })
      },
      onChange: update,
    })
    session.current = mounted
    return () => mounted.destroy()
  }, [doc.id, patch])
  useEffect(() => {
    if (editable && editor && doc.kind === 'blank' && doc.title === '未命名文档' && !editor.state.doc.textContent) {
      title.current?.select()
    }
  }, [editor])
  useEffect(() => { editor?.commands.updateUser(user) }, [user, editor])
  useEffect(() => {
    document.title = doc.title + ' · OwlOffice'
    if (title.current && !titleEdited.current) title.current.value = doc.title
  }, [doc.title])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (!e.isComposing && !panel && e.key === 'Escape') show(null) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [panel])
  const binding = editor && bindingFor(editor)
  const comments = binding && [...binding.threads.keys()].filter(id => !binding.resolved.get(id)).length
  const offline = status.includes('离线') || status.includes('失败') || status.includes('异常')
  const Status = offline ? CloudOff : status.includes('中') ? RefreshCw : CloudCheck
  const close = () => open(null)
  const exportText = () => {
    const blob = new Blob([doc.title + '\n\n' + editor!.getText()], { type: 'text/plain;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = doc.title + '.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
    close()
  }
  return <main data-embedded={embedded ? '' : undefined}>
    <header className="editor-toolbar">
      <div className="editor-toolbar-row">
        {!embedded && <div className="editor-nav">
          {cloudFile ? <button title="返回云工作台" onClick={toggleSidebar}><ArrowLeft/></button> :
            <button title="切换侧栏" onClick={toggleSidebar}><PanelLeft /></button>}
          <b className="editor-document-title" title={doc.title}>{doc.title}</b>
        </div>}
        <div className="editor-formatting">
          {editable && editor && <Toolbar editor={editor} open={box => setMenu({ x: box.left, y: box.bottom + 5 })}/>}
          {!editable && <span className="editor-role" title="协作者的修改会实时更新">{roles[doc.role]}</span>}
        </div>
        <div className="actions editor-actions">
          <span className={'status' + (offline ? ' offline' : '')} role="status" aria-label={status} title={status}>
            <Status size={16} /><span>{embedded && status === '已存本机' ? '同浏览器合编' : status}</span>
          </span>
          <button className="peers" onClick={() => open('peers')} title="在线协作者">
            {peers.slice(0, 3).map(p => <Avatar key={p.clientId} user={p} />)}<Avatar user={user} />
            {peers.length > 3 && <small>+{peers.length - 3}</small>}
          </button>
          {cloudFile && <button className="editor-inbox" title="消息通知" onClick={() => open('inbox')}><Bell/></button>}
          {demo ? <button className="primary editor-share" title="在另一个标签页同步编辑"
            aria-label={embedded ? '在新页签合编' : '双窗协作'} onClick={() => demo?.openPeer(doc.id)}>
            <UsersRound size={16}/><span>{embedded ? '在新页签合编' : '双窗协作'}</span></button> :
            <button className="primary editor-share" aria-label="分享" title="分享文档" onClick={() => open('share')}>
              <UsersRound size={16}/><span>分享</span></button>}
          <button className="outline-toggle" disabled={!editor} title="文档目录" aria-pressed={pane === 'outline'} onClick={() => show(pane === 'outline' ? null : 'outline')}><ListTree/></button>
          <button className={'comment-toggle' + (unread ? ' unread' : '')} disabled={!editor} title={unread ? '有新的 @ 提及' : '评论'} aria-label="评论" aria-pressed={pane === 'comments'} onClick={() => show(pane === 'comments' ? null : 'comments')}>
            <MessageSquare/>{!!comments && <small>{comments}</small>}
          </button>
          <button title="更多操作" onClick={() => open('more')}><Ellipsis size={21} /></button>
        </div>
      </div>
    </header>
    {editable && editor && <MediaTools editor={editor} />}
    {renameError && <div className="account-error" role="alert">{renameError}</div>}
    {notice && <div className="recovery row">{notice}<button onClick={() => { show('history'); notify('') }}>查看副本</button><button title="忽略提示" onClick={() => notify('')}><X size={16}/></button></div>}
    <div className="stage">
    <div className="scroll" onScroll={() => setMenu(undefined)}>
      <article className={!embedded && wide ? 'wide' : ''} data-page-width={embedded ? pageWidth : undefined}>
        {cover && <div className="cover" role="img" aria-label="晨光下的群山与帆船" />}
        <input className="title" readOnly={!editable} aria-label="文档标题" defaultValue={doc.title} disabled={!editor} maxLength={cloudFile ? 143 : 100}
          ref={title} onFocus={() => { startingTitle.current = doc.title }} placeholder="未命名文档" onInput={() => { titleEdited.current = true }} onBlur={e => {
            if (!titleEdited.current) return
            titleEdited.current = false
            const name = e.target.value.trim() || '未命名文档'
            e.target.value = name
            warn('')
            if (name === doc.title) return
            if (renameCloud && startingTitle.current !== doc.title) {
              e.target.value = doc.title
              return warn('其他人已重命名文档，请核对新名称后再修改。')
            }
            if (renameCloud) void renameCloud(name).catch(err => {
              if (title.current) title.current.value = doc.title
              warn(err.message || '云文档重命名失败')
            })
            else session.current?.rename(name)
          }} onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') { e.currentTarget.value = doc.title; e.currentTarget.blur() }
            if (e.key === 'Enter') { e.preventDefault(); editor?.commands.setTextSelection(0); editor?.view.focus() }
          }} />
        <div className="meta"><CalendarDays size={15} />{new Date(doc.updated).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })} 更新
          <span>·</span>{count} 字</div>
        <div className="body">
          <div ref={root} />
          {!editor && <div className="waiting">{status}</div>}
          {editable && editor && <BlockHandles editor={editor} open={setMenu} />}
        </div>
      </article>
    </div>
    {editor && <Review role={doc.role} target={target} documentId={doc.id} onUnread={setUnread} editor={editor} user={user} peers={sharing.members} pane={pane} show={show}/>}
    </div>
    {editable && editor && pane === 'history' && <Versions copies={copies} editor={editor} id={doc.id} synced={status === '已存本机' || status === '已保存' || status === '已同步'} close={() => show(null)}/>}
    {menu && editor && <BlockMenu editor={editor} menu={menu} close={() => setMenu(undefined)} />}
    {panel === 'more' && <div className="screen transparent" onMouseDown={ev => { if (ev.target === ev.currentTarget) close() }}>
      <div className="popup more">
        <button className="narrow-action" onClick={() => open('peers')}><UsersRound/>在线协作者</button>
        {cloudFile && <button className="narrow-action" onClick={() => open('inbox')}><Bell/>消息通知</button>}
        {!embedded && <button onClick={() => { star(); close() }}><Star className={starred ? 'gold' : ''}/>{starred ? '取消收藏' : '收藏'}</button>}
        <button disabled={!editor} onClick={() => { close(); show('outline') }}><ListTree />文档目录</button>
        {editable && <button disabled={!editor} onClick={() => { close(); show('history') }}><History />历史版本</button>}
        {embedded ? <fieldset className="page-width-setting">
          <legend>页宽设置</legend>
          <div className="page-width-options">
            {(Object.keys(pageWidths) as PageWidth[]).map(value => <button key={value} type="button"
              aria-pressed={pageWidth === value} onClick={() => {
                setPageWidth(value)
                localStorage.setItem(widthKey, value)
                close()
              }}>{pageWidths[value]}</button>)}
          </div>
        </fieldset> : <button onClick={() => { expand(!wide); localStorage.setItem('wide', String(!wide)); close() }}><Maximize2 />{wide ? '标准宽度' : '加宽正文'}</button>}
        {!embedded && <button onClick={() => { showCover(!cover); localStorage.setItem('cover-' + doc.id, String(!cover)); close() }}><Image />{cover ? '隐藏封面' : '显示封面'}</button>}
        <button disabled={!editor} onClick={exportText}><Download />导出纯文本</button>
      </div>
    </div>}
    {panel === 'share' && <Modal title="分享文档" close={close}>
      <Share doc={doc} sharing={sharing} reload={refreshMembers}/>
    </Modal>}
    {panel === 'peers' && <Modal title={'在线协作者 · ' + (peers.length + 1)} close={close}>
      {demo ? <div className="doc-row"><Avatar user={user} />{user.name}（本窗口）</div> :
        <button className="doc-row" onClick={() => open('profile')}><Avatar user={user} />{user.name}（我）<Pencil className="end" /></button>}
      {peers.map(p => <div className="doc-row" key={p.clientId}><Avatar user={p} />{p.name}</div>)}
    </Modal>}
  </main>
}
export function standalone() {
  createRoot(document.getElementById('root')!).render(<SessionGate>{session => <App key={session.user.id} {...session}/>}</SessionGate>)
}
