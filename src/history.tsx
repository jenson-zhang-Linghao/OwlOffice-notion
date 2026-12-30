import { demo, cloudFile, request } from './api'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bookmark, Clock3, History, RotateCcw, X } from 'lucide-react'
import { DOMSerializer } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/core'
import * as Y from 'yjs'
import { readContent } from './binding'
import type { RecoveryCopy } from './recovery'
import { BlockTree } from './tree'
import { drawMath } from './media'

type Version = { state?: Uint8Array; id: string; name: string; revision: number; kind: string; created: string }
type List = { revision: number; items: Version[] }

function Preview({ editor, url, state, ready }: { state?: Uint8Array; editor: Editor; url: string; ready: (v: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [title, set] = useState('加载中…')
  useEffect(() => {
    const abort = new AbortController()
    const element = root.current!
    async function load() {
      const doc = new Y.Doc()
      try {
        if (state) Y.applyUpdate(doc, state)
        else {
          const response = await request(url, { signal: abort.signal })
          if (!response.ok) throw Error()
          Y.applyUpdate(doc, new Uint8Array(await response.arrayBuffer()))
        }
        if (abort.signal.aborted) return
        const tree = new BlockTree(doc)
        const rows = tree.rows()
        const body = editor.schema.nodeFromJSON(readContent(tree, rows))
        body.check()
        const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(body.content) as DocumentFragment
        Array.from(fragment.children).forEach((el, i) => {
          el.setAttribute('data-depth', String(rows[i].depth))
          ;(el as HTMLElement).style.setProperty('--depth', String(rows[i].depth))
        })
        fragment.querySelectorAll<HTMLElement>('[data-math]').forEach(el => {
          el.className = 'formula ' + el.dataset.math
          void drawMath(el, el.textContent ?? '', el.dataset.math === 'blockMath')
        })
        fragment.querySelectorAll<HTMLInputElement>('input').forEach(el => el.disabled = true)
        fragment.querySelectorAll('a').forEach(el => el.removeAttribute('href'))
        fragment.querySelectorAll<HTMLElement>('figure').forEach(el => {
          el.querySelector('img')!.style.width = Math.max(10, Math.min(100, Number(el.dataset.width))) + '%'
        })
        element.replaceChildren(fragment)
        set(String(doc.getMap('meta').get('title')))
        ready(true)
      } catch {
        if (!abort.signal.aborted) set('无法读取该版本，请重新选择')
      } finally { doc.destroy() }
    }
    void load()
    return () => abort.abort()
  }, [editor, url, ready, state])
  return <div className="preview"><h1>{title}</h1><div className="tiptap" ref={root}/></div>
}

export function Versions({ editor, id, synced, close, copies }: {
  copies: RecoveryCopy[];
  editor: Editor; id: string; synced: boolean; close: () => void
}) {
  const url = '/api/documents/' + id + '/versions'
  const [list, set] = useState<List>()
  const [selection, select] = useState<{ item: Version; revision: number }>()
  const [error, warn] = useState('')
  const [name, rename] = useState('')
  const [confirm, ask] = useState(false)
  const [busy, wait] = useState(false)
  const [ready, loaded] = useState(false)
  const counter = useRef(0)
  const refresh = useCallback(async () => {
    const tick = ++counter.current
    try {
      const response = await request(url)
      if (!response.ok) throw Error()
      const data = await response.json()
      if (tick === counter.current) set(data)
    } catch { warn('无法获取历史版本，请检查连接后重试。') }
  }, [url])
  useEffect(() => {
    const root = editor.view.dom.parentElement!
    root.addEventListener('versions', refresh)
    void refresh()
    return () => root.removeEventListener('versions', refresh)
  }, [editor, refresh, synced])
  const items: Version[] = [
    ...copies.map(c => ({ ...c, name: '同步前本机副本', revision: -1, kind: 'local' })),
    ...list?.items ?? [],
  ]
  const local = selection?.item.kind === 'local'
  const stale = selection && selection.revision !== list?.revision
  const command = async (restore: boolean) => {
    if (busy || !synced || !list || (restore && (!selection || stale))) return
    wait(true)
    warn('')
    try {
      const result = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restore ? { restore: selection!.item.id, revision: selection!.revision } : { name, revision: list.revision }) })
      if (!result.ok) throw Error(result.status === 409 ? '文档有新改动，请核对后重试。' :
        result.status === 413 ? '版本过大，暂时无法恢复。' : '版本操作失败，请重试。')
      if (restore) close()
      else rename('')
    } catch (e) { warn(e instanceof Error ? e.message : '操作失败，请检查连接。') }
    finally { wait(false); ask(false); void refresh() }
  }
  return <div className="screen version-screen" role="dialog" aria-label="历史版本" aria-modal="true">
    <div className="versions">
      <div className="row panel-head"><History/>历史版本
        <button className="end" title="关闭历史版本" onClick={close}><X/></button>
      </div>
      <div className="version-columns">
        <div className="version-list">
          <form className="row" onSubmit={e => { e.preventDefault(); void command(false) }}>
            <input value={name} maxLength={48} onChange={e => rename(e.target.value)} placeholder="输入当前版本名称" aria-label="版本名称"/>
            <button className="primary" disabled={!name.trim() || !list || busy || !synced}>保存版本</button>
          </form>
          <div className="panel-body">{items.map(item =>
            <button key={item.id} aria-pressed={selection?.item.id === item.id} onClick={() => {
              if (item.id !== selection?.item.id) loaded(false)
              select({ item, revision: list?.revision ?? -1 })
              ask(false)
              warn('')
            }}>
              {item.kind === 'auto' ? <Clock3 size={16}/> : <Bookmark size={16}/>}
              <span>{item.name}<small>{new Date(item.created).toLocaleString('zh-CN')} · {item.state ? '仅本机可见' : 'v' + item.revision}</small></span>
            </button>)}</div>
        </div>
        {selection ? <Preview state={selection.item.state} key={selection.item.id} url={url + '/' + selection.item.id} editor={editor} ready={loaded}/> :
          <div className="hint"><History/>选择版本，预览当时的标题和正文</div>}
      </div>
      <div className="row version-footer">
        <span>{local ? '本机副本仅供查看。选中需要的内容，复制到当前文档即可。' : error || (!synced ? '等待协同保存完成…' : stale ? '文档有新改动，请关闭并核对最新正文后重新选择。' :
          confirm ? (cloudFile ? '将恢复所有人的正文，云端文件名和讨论保持不变。' : '将覆盖所有人的标题和正文，保留评论并自动备份当前版本。请确认其他成员已同步离线修改。') : demo ? '初始版本、命名版本和恢复前备份仅保存在此浏览器。' : cloudFile ? '保留迁入版本、最近 50 个自动版本、命名版本和恢复前备份。' : '保留最近 50 个自动版本、命名版本和恢复前备份。')}</span>
        {confirm && <button onClick={() => ask(false)}>取消</button>}
        <button className="primary" disabled={local || !selection || !ready || !synced || busy || stale}
          onClick={() => confirm ? void command(true) : ask(true)}><RotateCcw size={16}/>{confirm ? '确认恢复' : '恢复此版本'}</button>
      </div>
    </div>
  </div>
}
