import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor } from '@tiptap/core'
import { useDemo, type Account } from './api'
import { Workspace, type Panel } from './main'
import { Demo } from './demo-store'
import { BlockTree } from './tree'
import { readContent } from './binding'
import { pack, unpack } from './embed-files'
import type { DocumentInfo } from './editor'

type HostOptions = { scope: string; name: string; room?: string }

const root = createRoot(document.getElementById('root')!)
let composing = false
window.addEventListener('compositionstart', () => { composing = true })
window.addEventListener('compositionend', () => { composing = false })
window.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's' || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) window.dispatchEvent(new Event('notion:save'))
}, true)

function View({ initial, user, onReady }: { initial: DocumentInfo; user: Account; onReady: (editor: Editor) => void }) {
  const [doc, setDoc] = useState(initial)
  const [panel, open] = useState<Panel>(null)
  const [patch] = useState(() => (data: Partial<DocumentInfo>) => setDoc(old => ({ ...old, ...data })))
  return <div className="app">
    <Workspace doc={doc} user={user} serial={0} starred={false} star={() => {}} toggleSidebar={() => {}}
      panel={panel} open={open} patch={patch} embedded={{ onReady }}/>
  </div>
}

const bridge = {
  async start({ scope, name, room }: HostOptions) {
    const personKey = 'owl-embed-person:' + scope
    const id = localStorage.getItem(personKey) || crypto.randomUUID()
    localStorage.setItem(personKey, id)
    const user: Account = { id, name, login: '', color: '#5266df' }
    const demo = await Demo.open({
      scope, user,
      openPeer: id => window.dispatchEvent(new CustomEvent('notion:peer', { detail: id })),
      change: () => window.dispatchEvent(new Event('notion:change')),
    })
    useDemo(demo)
    let editor: Editor
    const show = (doc: DocumentInfo) => new Promise<void>(resolve => {
      root.render(<View key={doc.id} initial={doc} user={user} onReady={current => {
        editor = current
        window.dispatchEvent(new CustomEvent('notion:room', { detail: doc.id }))
        resolve()
      }}/>)
    })
    const existing = room ? await demo.getFile(room).catch(() => {
      window.dispatchEvent(new CustomEvent('notion:warning', { detail: '此合编链接只在原浏览器和登录会话可用，已打开空白文档。' }))
      return undefined
    }) : undefined
    await show(existing ?? await demo.createFile())
    return {
      async open(file: File) {
        const loaded = await unpack(file, doc => {
          editor.schema.nodeFromJSON(readContent(new BlockTree(doc, false))).check()
        })
        await show(await demo.createFile(loaded))
        if (loaded.missingImages) {
          window.dispatchEvent(new CustomEvent('notion:warning', { detail: '部分图片未包含在此文件中，可在原文档系统中查看。' }))
        }
      },
      exportFile() {
        if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
        const snapshot = demo.snapshot()
        return pack(snapshot.state, snapshot.image)
      },
      isEditing() {
        return composing || document.activeElement?.matches('input.title') === true
      },
    }
  },
}

Object.assign(window, { owlOfficeNotion: bridge })
