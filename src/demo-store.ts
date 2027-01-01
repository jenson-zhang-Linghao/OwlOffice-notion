import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import type { IndexeddbPersistence } from 'y-indexeddb'
import { restoreUpdate } from '../server/restore.mjs'
import type { Account } from './api'
import type { Connection, DocumentInfo, Options, Peer } from './editor'

declare const __OWL_SAMPLES__: { kind: string; title: string; seed: string }[]
const now = () => new Date().toISOString()
const people: Account[] = [
  { id: 'demo-lin', name: '林知', color: '#5266df', login: 'lin' },
  { id: 'demo-ye', name: '小叶', color: '#12877e', login: 'ye' },
]
type FileRow = DocumentInfo & { seed: Uint8Array; created: string }
type Version = { id: string; doc: string; state: Uint8Array; name: string; created: string; kind: string }
type Room = { id: string; doc: Y.Doc; revision: number; element: HTMLElement }
type ImageRow = { id: string; blob: Blob }
type EmbeddedOptions = { scope: string; user: Account; openPeer: (id: string) => void; change: () => void }
const defaultStore = 'owl-notion-demo-v1'
type Packet =
  | { type: 'files' }
  | { type: 'image'; image: ImageRow }
  | { type: 'hello' | 'update' | 'presence' | 'versions'; id: string; bytes: Uint8Array }

function transaction<T>(
  db: IDBDatabase,
  name: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode)
    tx.onabort = () => reject(tx.error)
    const req = run(tx.objectStore(name))
    tx.oncomplete = () => resolve(req.result)
  })
}

function file(kind: string, title: string, seed: Uint8Array): FileRow {
  return {
    kind,
    title,
    seed,
    id: kind === 'blank' ? crypto.randomUUID() : kind,
    created: now(),
    updated: now(),
    role: 'owner',
    grant_id: 'local',
  }
}
function blank() {
  const doc = new Y.Doc()
  const p = new Y.XmlElement('paragraph')
  p.setAttribute('blockId', crypto.randomUUID())
  doc.getXmlFragment('body').insert(0, [p])
  doc.getMap('meta').set('title', '未命名文档')
  const row = file('blank', '未命名文档', Y.encodeStateAsUpdate(doc))
  doc.destroy()
  return row
}

// Files store immutable seed updates. All tabs therefore start with the same
// Yjs identities, even across a redeploy. Edits live in y-indexeddb per file.
export class Demo {
  readonly user: Account
  private channel: BroadcastChannel
  private blobs = new Map<string, Blob>()
  private files = new Map<string, FileRow>()
  private images = new Map<string, string>()
  private room?: Room

  private constructor(private db: IDBDatabase, private embedded?: EmbeddedOptions) {
    this.user = embedded?.user ?? people[Number(new URLSearchParams(location.search).get('peer') === '1')]
    this.channel = new BroadcastChannel(db.name)
    this.channel.onmessage = ({ data }: MessageEvent<Packet>) => {
      if (data.type === 'image') this.cacheImage(data.image)
      if (data.type === 'files') window.dispatchEvent(new Event('demo-files'))
    }
  }

  static async open(embedded?: EmbeddedOptions) {
    const name = embedded ? 'owl-notion-embed-v1:' + embedded.scope : defaultStore
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => {
        for (const s of ['files', 'images', 'versions']) {
          const store = req.result.createObjectStore(s, { keyPath: 'id' })
          if (s === 'versions') store.createIndex('doc', 'doc')
        }
        for (const { kind, title, seed } of embedded ? [] : __OWL_SAMPLES__) {
          req.transaction!.objectStore('files').add(
            file(
              kind,
              title,
              Uint8Array.from(atob(seed), (c) => c.charCodeAt(0)),
            ),
          )
        }
      }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => resolve(req.result)
    })
    const demo = new Demo(db, embedded)
    const images = await transaction(db, 'images', 'readonly', (s) => s.getAll())
    for (const image of images) demo.cacheImage(image)
    return demo
  }

  cacheName(id: string) {
    return this.embedded ? this.db.name + ':doc:' + id : 'owl-demo-v1:' + id
  }

  async getFile(id: string) {
    const row = await transaction<FileRow | undefined>(this.db, 'files', 'readonly', s => s.get(id))
    if (!row) throw Error('本机合编文档已失效，请从灵昊文档重新打开。')
    this.files.set(id, row)
    return row
  }

  async createFile(loaded?: { title: string; seed: Uint8Array; images: ImageRow[] }) {
    const row = loaded ? file('blank', loaded.title, loaded.seed) : blank()
    if (loaded) for (const image of loaded.images) {
      await transaction(this.db, 'images', 'readwrite', s => s.put(image))
      this.cacheImage(image)
      this.channel.postMessage({ type: 'image', image })
    }
    await transaction(this.db, 'files', 'readwrite', s => s.add(row))
    this.files.set(row.id, row)
    return row
  }

  snapshot() {
    if (!this.room) throw Error('文档尚未打开。')
    return { state: Y.encodeStateAsUpdate(this.room.doc), image: (id: string) => this.blobs.get(id) }
  }

  openPeer(id: string) {
    if (this.embedded) return this.embedded.openPeer(id)
    const url = new URL(location.href)
    url.search = this.user === people[0] ? '?peer=1' : ''
    url.hash = id
    window.open(url, '_blank', 'noopener')
  }

  private cacheImage({ id, blob }: ImageRow) {
    if (!this.images.has(id)) this.images.set(id, URL.createObjectURL(blob))
    if (this.embedded) this.blobs.set(id, blob)
  }
  imageURL(url: string) {
    return this.images.get(url.slice('/api/images/'.length)) || ''
  }
  private async upload(blob: Blob) {
    const image = await createImageBitmap(blob)
    const { width, height } = image
    image.close()
    if (width * height > 40000000)
      return Response.json({ error: '图片不能超过 4000 万像素' }, { status: 413 })
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    await transaction(this.db, 'images', 'readwrite', (s) => s.put({ id, blob }))
    this.cacheImage({ id, blob })
    this.channel.postMessage({ type: 'image', image: { id, blob } })
    return Response.json({ id, width, height })
  }

  async request(url: string, init: RequestInit) {
    if (url === '/api/documents') {
      if (init.method === 'POST') {
        const row = blank()
        await transaction(this.db, 'files', 'readwrite', (s) => s.add(row))
        this.files.set(row.id, row)
        this.channel.postMessage({ type: 'files' })
        const { seed, ...info } = row
        return Response.json(info)
      }
      const rows: FileRow[] = await transaction(this.db, 'files', 'readonly', (s) => s.getAll())
      const order = [...__OWL_SAMPLES__.map((s) => s.kind), 'blank']
      rows.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      return Response.json(
        rows.map((row) => {
          this.files.set(row.id, row)
          const { seed, ...info } = row
          return info
        }),
      )
    }
    if (url.endsWith('/share')) return Response.json({ members: this.embedded ? [this.user] : people })
    if (url === '/api/images' && init.body instanceof Blob) {
      try {
        return await this.upload(init.body)
      } catch {
        return Response.json({ error: '图片未能保存，请检查浏览器存储空间' }, { status: 507 })
      }
    }
    const match = url.match(/^\/api\/documents\/([^/]+)\/versions(?:\/([^/]+))?$/)
    if (match && this.room?.id === match[1]) return this.versions(this.room, match[2], init)
    return Response.json({ error: '在线体验仅支持本地操作' }, { status: 404 })
  }

  private async versions(room: Room, key: string | undefined, init: RequestInit) {
    const { id, doc, element } = room
    const file = this.files.get(id)!
    const list: Version[] = await transaction(this.db, 'versions', 'readonly', (s) =>
      s.index('doc').getAll(id),
    )
    list.sort((a, b) => b.created.localeCompare(a.created))
    list.push({
      doc: id,
      id: 'initial',
      name: '初始版本',
      kind: 'initial',
      state: file.seed,
      created: file.created,
    })
    const items = list.map(({ state, ...v }, i) => ({ ...v, revision: list.length - i }))
    const conflict = () => Response.json({}, { status: 409 })
    if (key) {
      const source = list.find((v) => v.id === key)
      return source ? new Response(new Uint8Array(source.state)) : conflict()
    }
    if (init.method !== 'POST') return Response.json({ revision: room.revision, items })
    const command = JSON.parse(String(init.body))
    const stale = () => this.room !== room || command.revision !== room.revision
    if (stale()) return conflict()
    const source = list.find((v) => v.id === command.restore)
    if (!source && !command.name) return conflict()
    const state = Y.encodeStateAsUpdate(doc)
    const update = source && restoreUpdate(state, source.state)
    const version: Version = {
      id: crypto.randomUUID(),
      doc: id,
      state,
      created: now(),
      name: source ? '恢复前自动备份' : command.name,
      kind: source ? 'backup' : 'named',
    }
    await transaction(this.db, 'versions', 'readwrite', (s) => s.add(version))
    if (stale()) return conflict()
    if (update) Y.applyUpdate(doc, update, 'restore')
    element.dispatchEvent(new Event('versions'))
    this.channel.postMessage({ type: 'versions', id })
    return Response.json({})
  }

  connect(doc: Y.Doc, cache: IndexeddbPersistence, options: Options): Connection {
    const { id, element, onPeers, onStatus, onMetadata } = options
    const room: Room = { id, doc, element, revision: 0 }
    this.room = room
    const channel = this.channel
    const awareness = new Awareness(doc)
    const send = (type: 'hello' | 'update' | 'presence', bytes: Uint8Array) =>
      channel.postMessage({ type, id, bytes })
    const presence = () => send('presence', encodeAwarenessUpdate(awareness, [doc.clientID]))
    awareness.on('update', (_: unknown, origin: unknown) => {
      if (origin !== channel) presence()
    })
    awareness.on('change', () => {
      const peers: Peer[] = []
      for (const [clientId, state] of awareness.getStates()) {
        if (clientId !== doc.clientID && state.user) peers.push({ ...state.user, clientId })
      }
      onPeers(peers)
    })
    let storageFailed = false
    const fail = () => {
      storageFailed = true
      if (this.room === room) onStatus('本机保存失败')
    }
    cache.db!.addEventListener('error', fail)
    let seeded = false
    const changed = (bytes: Uint8Array, origin: unknown) => {
      if (origin !== channel) send('update', bytes)
      if (seeded) this.embedded?.change()
      const revision = ++room.revision
      if (storageFailed) return
      onStatus('保存中…')
      // The read barrier waits for the preceding y-indexeddb append.
      const barrier = cache.db!.transaction('updates', 'readonly')
      barrier.oncomplete = () => {
        if (!storageFailed && this.room === room && revision === room.revision) {
          onStatus('已存本机')
          refreshFile()
          element.dispatchEvent(new Event('versions'))
        }
      }
      barrier.onabort = fail
    }
    const meta = doc.getMap('meta')
    const refreshFile = () => {
      const title = String(meta.get('title') || '未命名文档')
      const current = this.files.get(id)!
      if (current.title === title && current.updated.slice(0, 10) === now().slice(0, 10)) return
      const updated = now()
      const row = { ...current, title, updated }
      this.files.set(id, row)
      onMetadata({ title, updated })
      transaction(this.db, 'files', 'readwrite', (s) => s.put(row))
        .then(() => channel.postMessage({ type: 'files' }))
        .catch(fail)
    }
    const receive = ({ data }: MessageEvent<Packet>) => {
      if (!('id' in data) || data.id !== id) return
      if (data.type === 'hello') {
        send('update', Y.encodeStateAsUpdate(doc, data.bytes))
        presence()
      }
      if (data.type === 'presence') applyAwarenessUpdate(awareness, data.bytes, channel)
      if (data.type === 'update') Y.applyUpdate(doc, data.bytes, channel)
      if (data.type === 'versions') element.dispatchEvent(new Event('versions'))
    }
    const sync = () => {
      send('hello', Y.encodeStateVector(doc))
      presence()
    }
    const leave = () => awareness.setLocalState(null)
    const resume = () => {
      awareness.setLocalStateField('user', options.user)
      sync()
    }
    onStatus('已存本机')
    doc.on('update', changed)
    if (!meta.has('title')) Y.applyUpdate(doc, this.files.get(id)!.seed)
    seeded = true
    if (meta.get('title') !== this.files.get(id)?.title) refreshFile()
    channel.addEventListener('message', receive)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', resume)
    sync()
    return {
      awareness,
      synced: true,
      hasUnsyncedChanges: false,
      setAwarenessField: (key, value) => awareness.setLocalStateField(key, value),
      destroy: () => {
        this.room = undefined
        leave()
        channel.removeEventListener('message', receive)
        window.removeEventListener('pagehide', leave)
        window.removeEventListener('pageshow', resume)
        cache.db!.removeEventListener('error', fail)
        doc.off('update', changed)
        awareness.destroy()
      },
    }
  }
}
