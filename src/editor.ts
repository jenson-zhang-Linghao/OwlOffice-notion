import { demo, cloudFile, canWrite, type Role } from './api'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import type {} from '@tiptap/extension-collaboration-caret'
import UniqueID from '@tiptap/extension-unique-id'
import Placeholder from '@tiptap/extension-placeholder'
import Highlight from '@tiptap/extension-highlight'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { protectPendingWrites, protectVersionChanges, type RecoveryCopy } from './recovery'
import { mention } from './discussion'
import { tables } from './tables'
import { picture, mathNode, receiveFiles } from './media'
import { BlockBinding } from './binding'

export type User = { id: string; name: string; color: string }
export type Peer = User & { clientId: number }
export type DocumentInfo = { id: string; title: string; kind: string; updated: string; role: Role; grant_id: string }

export type Connection = Pick<HocuspocusProvider, 'awareness' | 'setAwarenessField' | 'synced' | 'hasUnsyncedChanges' | 'destroy'>

export interface Options {
  element: HTMLElement
  id: string
  user: User
  grant: string
  role: Role
  onReady: (editor: Editor) => void
  onChange: (editor: Editor) => void
  onStatus: (text: string) => void
  onRecovery: (copies: RecoveryCopy[], notice?: string) => void
  onPeers: (peers: Peer[]) => void
  onMetadata: (data: Partial<DocumentInfo>) => void
}

export function mountEditor(options: Options) {
  const { id, element, user } = options
  const doc = new Y.Doc()
  const meta = doc.getMap('meta')
  const write = canWrite(options.role)
  const key = demo ? 'owl-demo-v1:' + id : [cloudFile ? 'owl-cloud-v1' : 'owl-v2', user.id, id, options.grant].join(':')
  const cache = write ? new IndexeddbPersistence(key, doc) : null
  const recovery = cache && protectPendingWrites(doc, cache)
  let release: (() => void) | undefined
  let paused = false
  let editor: Editor | undefined
  let provider: Connection | undefined
  let disposed = false
  let status = '已同步'

  const refreshTitle = () => {
    if (cloudFile) return
    const title = meta.get('title')
    if (typeof title === 'string') options.onMetadata({ title })
  }
  meta.observe(refreshTitle)
  const updateStatus = () => {
    if (disposed) return
    if (paused) return options.onStatus('同步异常 · 已暂停编辑')
    options.onStatus(!provider?.synced ? '离线 · 等待同步' :
      write && provider.hasUnsyncedChanges ? '同步中…' : status)
  }

  function ready() {
    if (disposed || !provider || editor || !doc.getXmlFragment('body').length) return
    const binding = new BlockBinding(doc, provider, user, () => {
      paused = true
      queueMicrotask(() => editor?.setEditable(false))
      updateStatus()
    }, write)
    editor = new Editor({
      editable: write,
      element,
      // Start the selection inside the actual first text block, including nested quotes.
      content: binding.initial(),
      extensions: [
        StarterKit.configure({
          undoRedo: false, trailingNode: false, heading: { levels: [1, 2, 3] },
          link: { openOnClick: false, defaultProtocol: 'https' },
        }),
        mention, tables, picture, mathNode(false), mathNode(true),
        TaskList, TaskItem.configure({ nested: true, a11y: { checkboxLabel: n => "待办：" + n.textContent } }), Highlight,
        Placeholder.configure({ placeholder: ({ node }) => node.type.name === 'paragraph' ? '输入 / 插入内容块' : '', showOnlyCurrent: true }),
        UniqueID.configure({
          updateDocument: write, attributeName: 'blockId', types: 'all',
          filterTransaction: tr => !isChangeOrigin(tr),
        }),
        binding.extension(),
      ],
      editorProps: {
        attributes: { role: 'textbox', 'aria-label': '文档正文', 'aria-multiline': 'true' },
        handlePaste: (_view, event) => write && !!editor && receiveFiles(editor, event.clipboardData?.files),
        handleDrop: (view, event, _slice, moved) => {
          if (!write) return true
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
          if (editor && receiveFiles(editor, event.dataTransfer?.files, pos)) return true
          if (!moved) return false
          event.preventDefault()
          return true
        },
      },
      onTransaction: ({ editor }) => options.onChange(editor),
    })
    options.onReady(editor)
    refreshTitle()
  }
  function connect() {
    if (disposed) return
    recovery?.restore()
    const denied = () => {
      if (disposed) return
      paused = true
      editor?.setEditable(false)
      options.onStatus('权限已变化')
      window.dispatchEvent(new Event('reload-access'))
    }
    if (cache) release = protectVersionChanges(doc, cache, () => !provider?.synced || provider.hasUnsyncedChanges, options.onRecovery)
    if (demo && cache) {
      provider = demo.connect(doc, cache, options)
      ready()
      return
    }
    provider = new HocuspocusProvider({
      url: location.origin.replace(/^http/, 'ws') + (cloudFile ? '/api/blocks/collab' : '/collab'),
      name: id, document: doc, token: user.id + ':' + options.grant,
      onAuthenticationFailed: denied,
      onSynced: () => { ready(); updateStatus() },
      onDisconnect: () => {
        if (!disposed && !paused) options.onStatus('离线 · 等待同步')
      },
      onUnsyncedChanges: updateStatus,
      onStateless: ({ payload }) => {
        if (payload === 'cloud') return window.dispatchEvent(new Event('reload-access'))
        if (payload === 'access') return denied()
        if (payload === 'versions' || payload.startsWith('{')) element.dispatchEvent(new Event('versions'))
        if (payload === 'saving') status = '保存中…'
        else if (payload === 'error') status = '保存失败 · 重试中'
        else {
          try {
            const saved = JSON.parse(payload)
            if (!saved.revision || !saved.updated) return
            options.onMetadata({ updated: saved.updated })
            status = '已保存'
          } catch { return }
        }
        updateStatus()
      },
      onAwarenessChange: ({ states }) => {
        const peers: Peer[] = []
        for (const { clientId, user } of states) {
          if (clientId !== doc.clientID && typeof user?.name === 'string') {
            peers.push({ clientId, id: user.id, name: user.name, color: user.color })
          }
        }
        if (!disposed) options.onPeers(peers)
      },
    })
    if (meta.has('title')) {
      ready()
      updateStatus()
    }
  }
  if (cache) cache.whenSynced.then(connect)
  else connect()
  return {
    rename(title: string) {
      if (write && !paused && title !== meta.get('title')) meta.set('title', title)
    },
    destroy() {
      disposed = true
      editor?.destroy()
      provider?.destroy()
      release?.()
      recovery?.close()
      doc.destroy()
    },
  }
}
