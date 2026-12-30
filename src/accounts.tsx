import { useEffect, useState, type ReactNode } from 'react'
import { Cloud, ArrowRight, BookOpen, Check, Copy, Link2, LogOut, UserPlus, X } from 'lucide-react'
import { api, colors, message, roles, setIdentity, type Account, type Member, type Notice, type Role } from './api'
import type { DocumentInfo } from './editor'

type Session = { user?: Account; legacy: boolean }
type SignedIn = { user: Account; legacy: boolean; update: (user: Account, imported?: boolean) => void }
const inviteToken = () => location.hash.match(/^#join\/([a-f0-9]{64})$/)?.[1]
const accountPath = (action: string) => 'account/' + action
const current = () => api<Session>('account/me')

export function CloudLink() {
  if (!['127.0.0.1','localhost'].includes(location.hostname)) return null
  return <a className="open-cloud" href={location.protocol + '//' + location.hostname + ':5180/'} target="_blank" rel="noopener">
    <Cloud size={16}/>打开 OwlOffice Cloud
  </a>
}

function Login({ done }: { done: (data: Session) => void }) {
  const [register, mode] = useState(false)
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  return <div className="signin">
    <div className="welcome">
      <div className="brand"><img src="/owl.svg" width="34" alt=""/>OwlOffice</div>
      <div className="landscape" />
      <form key={String(register)} onSubmit={async e => {
        e.preventDefault()
        wait(true)
        warn('')
        try {
          const data = Object.fromEntries(new FormData(e.currentTarget))
          const session = await api<Session>(accountPath(register ? 'register' : 'login'), { ...data, color: colors[Math.floor(Math.random()*colors.length)] })
          done(session)
          localStorage.setItem('owl-session-change',crypto.randomUUID())
        } catch (e) { warn(message(e)) } finally { wait(false) }
      }}>
        <h1>{register ? '创建账号' : '登录工作区'}</h1>
        <p>{inviteToken() ? '登录后即可查看文档邀请。' : register ? '创建你的个人文档空间，邀请伙伴一起编辑。' : '此处是独立工作区。使用云端账号请打开 Cloud。'}</p>
        {register && <label>昵称<input required name="name" maxLength={20} autoComplete="nickname" placeholder="协作者将看到这个名字"/></label>}
        <label>账号<input required name="login" autoComplete="username" placeholder={register ? '3–32 位字母、数字或 . _ -' : '输入账号'} maxLength={32}/></label>
        <label>密码<input name="password" required type="password" minLength={8} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? '至少 8 个字符' : '输入密码'}/></label>
        {error && <div className="account-error" role="alert">{error}</div>}
        <button className="primary" disabled={busy}>{busy ? '请稍候…' : register ? '注册并登录' : '登录'}<ArrowRight size={16}/></button>
        <button type="button" className="text-link" onClick={() => { mode(!register); warn('') }}>{register ? '已有账号？去登录' : '还没有账号？立即注册'}</button>
        {!inviteToken() && <CloudLink/>}
      </form>
    </div>
  </div>
}

function Invitation({ token, user, close }: { token: string; user: Account; close: (id?: string) => void }) {
  const [info, set] = useState<{ title: string; role: Role }>()
  const [error, warn] = useState('')
  useEffect(() => { api('join', { token }).then(set).catch(e => warn(message(e))) }, [token])
  return <div className="signin"><div className="invitation">
    <BookOpen/><h2>文档邀请</h2>
    {info && <><h3>{info.title}</h3><p>以 {user.name}（{user.login}）加入 · {roles[info.role]}</p>
      <button className="primary" onClick={async () => {
        try { close((await api('join',{ token, accept: true })).doc) } catch (e) { warn(message(e)) }
      }}>加入并打开</button></>}
    {error && <p className="account-error">{error}</p>}
    <button onClick={() => close()}>返回工作区</button>
  </div></div>
}

export function SessionGate({ children }: { children: (session: SignedIn) => ReactNode }) {
  const [session, set] = useState<Session>()
  const [token, invite] = useState(inviteToken)
  const [failed, fail] = useState(false)
  function apply(data: Session) {
    setIdentity(data.user?.id ?? '')
    set(data)
    fail(false)
  }
  useEffect(() => {
    const refresh = () => current().then(apply).catch(() => fail(true))
    const storage = (e: StorageEvent) => { if (e.key === 'owl-session-change') location.reload() }
    const signOut = () => {
      apply({ legacy: false })
      document.title = '登录 · OwlOffice'
    }
    const hash = () => invite(inviteToken())
    refresh()
    window.addEventListener('storage',storage)
    window.addEventListener('signed-out',signOut)
    window.addEventListener('hashchange',hash)
    return () => {
      window.removeEventListener('storage',storage)
      window.removeEventListener('signed-out',signOut)
      window.removeEventListener('hashchange',hash)
    }
  }, [])
  if (!session) return <div className="signin">{failed ? <button onClick={() => location.reload()}>连接失败，重新加载</button> : '正在打开工作区…'}</div>
  if (!session.user) return <Login done={apply}/>
  if (token) return <Invitation token={token} user={session.user} close={id => { location.hash = id || ''; invite(undefined) }}/>
  return children({ user: session.user, legacy: session.legacy, update: (user, imported) => apply({ ...session, user, legacy: imported ? false : session.legacy }) })
}

export function Profile({ user, legacy, update, close, claim }: SignedIn & { close: () => void; claim: boolean }) {
  const [tab, select] = useState(claim ? 'import' : 'profile')
  const [info, status] = useState('')
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  return <div className="settings">
    <p>当前账号　{user.login}</p>
    <div className="row tabs">{[['profile','个人资料'],['password','修改密码'],...(legacy ? [['import','认领旧文档']] : [])].map(([id,label]) =>
      <button key={id} aria-pressed={tab === id} onClick={() => { select(id); warn(''); status('') }}>{label}</button>)}</div>
    <form key={tab} onSubmit={async e => {
      e.preventDefault()
      wait(true)
      warn('')
      const form = e.currentTarget
      try {
        const response = await api(accountPath(tab),Object.fromEntries(new FormData(form)))
        if (tab === 'profile') { update(response.user); close() }
        else if (tab === 'import') {
          update(user,true)
          select('profile')
          status('已认领 ' + response.count + ' 篇文档')
        } else { form.reset(); status('已修改密码，其他设备已退出。') }
      } catch (e) { warn(message(e)) } finally { wait(false) }
    }}>
      {tab === 'profile' ? <>
        <label>昵称<input name="name" maxLength={20} required defaultValue={user.name}/></label>
        <div className="colors">{colors.map(c => <input key={c} style={{ background: c }} type="radio" aria-label={c} name="color" value={c} defaultChecked={c === user.color}/>)}</div>
      </> : tab === 'password' ? <>
        <label>当前密码<input required name="prior" type="password" autoComplete="current-password"/></label>
        <label>新密码<input required minLength={8} maxLength={128} name="password" type="password" autoComplete="new-password"/></label>
      </> : <>
        <p>将升级前的文档全部归入当前账号。请从服务器数据目录的 legacy-import.txt 复制一次性认领码。</p>
        <input required type="password" autoComplete="off" name="code" placeholder="本机认领码"/>
      </>}
      <button disabled={busy} className="primary">{tab === 'import' ? '确认认领' : '保存'}</button>
    </form>
    {info && <p>{info}</p>}
    {error && <p className="account-error" role="alert">{error}</p>}
    <button className="logout" onClick={async () => {
      try {
        await api('account/logout',{})
        history.replaceState(null,'',location.pathname)
        localStorage.setItem('owl-session-change',crypto.randomUUID())
        window.dispatchEvent(new Event('signed-out'))
      } catch (e) { warn(message(e)) }
    }}><LogOut size={16}/>退出登录</button>
  </div>
}

function Choose({ role, change, label }: { role: Role; change: (v: Role) => void; label: string }) {
  return <select aria-label={label} value={role} onChange={e => change(e.target.value as Role)}>
    <option value="viewer">仅查看</option><option value="commenter">可评论</option><option value="editor">可编辑</option>
  </select>
}
export type Sharing = { members: Member[]; link?: { expires: string; role: Role } }
export function Share({ doc, sharing, reload }: { doc: DocumentInfo; sharing: Sharing; reload: () => void }) {
  const owner = doc.role === 'owner'
  const [login, set] = useState('')
  const [role, select] = useState<Role>('editor')
  const [linkRole, choose] = useState<Role>('viewer')
  const [days, duration] = useState(7)
  const [url, result] = useState('')
  const [info, status] = useState('')
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const { members, link } = sharing
  async function change(data: object, label: string) {
    if (busy) return
    wait(true)
    warn('')
    status('')
    try {
      const response = await api('documents/' + doc.id + '/share',data)
      if ('action' in data) result(response.token ? location.origin + '/#join/' + response.token : '')
      else set('')
      status(label)
      reload()
    } catch (e) { warn(message(e)) } finally { wait(false) }
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); status('链接已复制') }
    catch { result(value); status('请选中下方链接复制') }
  }
  return <div className="sharing">
    {owner && <form className="row" onSubmit={e => { e.preventDefault(); void change({ login,role },'成员权限已更新') }}>
      <input required aria-label="协作者账号" placeholder="输入对方的账号" value={login} onChange={e => set(e.target.value)}/>
      <Choose role={role} change={select} label="邀请权限"/>
      <button className="primary" disabled={busy || !login.trim()}><UserPlus size={15}/>邀请</button>
    </form>}
    <div className="row share-heading">协作者 · {members.length}<button className="end" onClick={() => copy(location.origin + '/#' + doc.id)}><Copy size={14}/>复制成员链接</button></div>
    <div className="member-list">{members.map(m => <div className="row member" key={m.id}>
      <span className="avatar" style={{ backgroundColor: m.color }}>{m.name[0]}</span>
      <div><b>{m.name}</b><small>{m.login}{!!m.linked && ' · 链接加入'}</small></div>
      {owner && m.role !== 'owner' ? <>
        <Choose label={m.login + ' 的权限'} role={m.role} change={role => change({ login: m.login, role },'已修改权限')}/>
        <button title={'移除 ' + m.login} disabled={busy} onClick={() => { if (confirm('移除 ' + m.name + ' 的文档访问权限？')) void change({ login: m.login, role: 'remove' },'已移除成员') }}><X size={14}/></button>
      </> : <small>{roles[m.role]}</small>}
    </div>)}</div>
    {owner ? <div className="link-box">
      <div className="row"><Link2 size={16}/>链接分享{link && <button className="end" onClick={() => {
        if (confirm('关闭后，仅通过此链接加入的成员将失去访问权限。')) void change({ action:'link',role:'remove' },'分享链接已关闭')
      }}>关闭分享</button>}</div>
      <p>{link ? roles[link.role] + ' · ' + new Date(link.expires).toLocaleString('zh-CN') + ' 到期' : '持链接者登录并确认后可加入，过期后失去链接权限。'}</p>
      <div className="row">
        <Choose role={linkRole} change={choose} label="链接权限"/>
        <select value={days} aria-label="有效期" onChange={e => duration(Number(e.target.value))}>{[1,7,30].map(n => <option key={n} value={n}>{n} 天</option>)}</select>
        <button className="primary end" disabled={busy} onClick={() => {
          if (!link || confirm('重新生成后，旧链接和仅通过旧链接获得的权限将失效。')) void change({ action:'link',role:linkRole,days },'已生成，请在关闭窗口前复制链接')
        }}>{link ? '重新生成' : '生成链接'}</button>
      </div>
    </div> : <p>成员链接仅供已有权限的协作者使用。请联系所有者调整权限。</p>}
    {url && <div className="row link-result"><input aria-label="分享链接" readOnly value={url} onFocus={e => e.target.select()}/><button title="复制分享链接" onClick={() => copy(url)}><Copy/></button></div>}
    {info && <div className="row success"><Check size={14}/>{info}</div>}
    {error && <div className="account-error" role="alert">{error}</div>}
  </div>
}

const verbs: Record<string,string> = { invite:'邀请你协作文档', joined:'通过链接加入', permission:'调整了你的权限', comment:'留下了评论', reply:'回复了讨论', mention:'在评论中提及你', body:'在正文中提及你' }
export function Inbox({ items, open }: { items: Notice[]; open: (n?: Notice) => void }) {
  const [only, filter] = useState(false)
  const visible = items.filter(n => !only || !n.seen)
  return <div className="inbox">
    <div className="row tabs"><button aria-pressed={!only} onClick={() => filter(false)}>全部</button><button aria-pressed={only} onClick={() => filter(true)}>未读</button>
      <button className="end" disabled={!items.some(n => !n.seen)} onClick={() => open()}><Check size={15}/>全部已读</button></div>
    {visible.map(n => <button key={n.id} className={'row notice' + (!n.seen ? ' fresh' : '')} onClick={() => open(n)}>
      <span className="avatar" style={{ backgroundColor:n.color }}>{n.name[0]}</span>
      <span><b>{n.name}</b> {verbs[n.kind]}<small>{n.title} · {new Date(n.created).toLocaleString('zh-CN')}</small></span>
    </button>)}
    {!visible.length && <p className="hint">暂无{only && '未读'}消息</p>}
  </div>
}
