import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Workspace, type Panel } from './main'
import { api, message, setIdentity, useCloudFile, type Notice } from './api'
import type { DocumentInfo, User } from './editor'

const params = new URLSearchParams(location.search)
const id = params.get('file') || ''
const actor = params.get('actor') || ''
setIdentity(actor)
useCloudFile(id)
type Context = { filename: string; user: User; doc: DocumentInfo; starred: boolean }
const host = (event: string, title?: string) => window.parent.postMessage({ type: 'owl-block', event, title }, location.origin)

function CloudEditor() {
  const [context, set] = useState<Context>()
  const [error, fail] = useState('')
  const [panel, open] = useState<Panel>(null)
  const [serial, update] = useState(0)
  const [target] = useState(() => {
    const target = params.get('target')
    return target ? { target, kind: params.get('kind') } as Notice : undefined
  })
  const tick = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++tick.current
    try {
      const data = await api<Context>('documents/' + id)
      if (current !== tick.current) return
      if (data.user.id !== actor) throw Error('登录账号已切换')
      set(data)
      update(n => n+1)
      fail('')
      host('title',data.doc.title)
    } catch (e) {
      if (current !== tick.current) return
      if (!(e instanceof TypeError)) set(undefined)
      fail(message(e))
    }
  }, [])
  const patch = useCallback((data: Partial<DocumentInfo>) => {
    set(old => old && { ...old, doc: { ...old.doc, ...data } })
  }, [])
  useEffect(() => {
    const changed = (e: StorageEvent) => { if (e.key === 'owl-session') void refresh() }
    const expired = () => { set(undefined); fail('会话已变化，请重新登录原账号') }
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') e.preventDefault()
    }
    void refresh()
    window.addEventListener('reload-access',refresh)
    window.addEventListener('signed-out',expired)
    window.addEventListener('storage',changed)
    window.addEventListener('focus',refresh)
    window.addEventListener('keydown',key)
    return () => {
      window.removeEventListener('reload-access',refresh)
      window.removeEventListener('signed-out',expired)
      window.removeEventListener('storage',changed)
      window.removeEventListener('focus',refresh)
      window.removeEventListener('keydown',key)
    }
  }, [refresh])
  if (!context) return <div className="empty">{error || '正在打开云文档…'}
    {error && <div className="row" style={{ justifyContent:'center' }}>
      <button onClick={refresh}>重试</button><button onClick={() => host('back')}>返回云工作台</button>
    </div>}
  </div>
  const { doc, user, starred } = context
  const act = async (data: object) => {
    await api('action',{ ...data,id })
    await refresh()
  }
  return <div className="app">
    <Workspace key={doc.grant_id} doc={doc} user={user} serial={serial} target={target} panel={panel}
      toggleSidebar={() => host('back')} starred={starred} patch={patch}
      star={() => act({ op:'star', star:!starred }).catch(e => alert(message(e)))}
      renameCloud={name => act({ op:'rename', name:name + '.owd', previousName:context.filename })}
      open={value => {
        if (value === 'share' || value === 'inbox' || value === 'profile') { open(null); host(value) }
        else open(value)
      }}/>
  </div>
}
createRoot(document.getElementById('root')!).render(<CloudEditor/>)
