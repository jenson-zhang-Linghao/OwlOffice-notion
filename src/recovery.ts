import * as Y from 'yjs'
import type { IndexeddbPersistence } from 'y-indexeddb'

// A reload can abort the last IndexedDB transaction. Keep the uncommitted
// tail in this tab on pagehide, then replay it once the cache has loaded.
// Reapplying an already committed Yjs update is idempotent.
export function protectPendingWrites(doc: Y.Doc, cache: IndexeddbPersistence) {
  const key = cache.name + ':pending'
  let pending: Uint8Array[] = []
  let checkpoint = 0
  let closed = false
  function confirm() {
    if (!cache.db || closed) return
    const count = pending.length
    // This read-only transaction waits for all preceding writes on the stores.
    const barrier = cache.db.transaction(cache.db.objectStoreNames, 'readonly')
    barrier.oncomplete = () => {
      if (closed) return
      pending.splice(0, count)
      sessionStorage.removeItem(key)
      if (pending.length) confirm()
      else checkpoint = 0
    }
  }
  function track(update: Uint8Array, origin: unknown) {
    if (origin === cache) return
    pending.push(update)
    if (!checkpoint) checkpoint = window.setTimeout(confirm, 120)
  }
  function backup() {
    if (!pending.length) return
    const bytes = Y.mergeUpdates(pending)
    let str = ''
    for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192))
    try { sessionStorage.setItem(key, btoa(str)) }
    catch (err) { console.warn('无法创建刷新恢复副本', err) }
  }
  doc.on('update', track)
  window.addEventListener('pagehide', backup)
  return {
    restore() {
      const stored = sessionStorage.getItem(key)
      if (!stored) return
      const update = Uint8Array.from(atob(stored), char => char.charCodeAt(0))
      Y.applyUpdate(doc, update, 'recovery')
      if (!pending.length) sessionStorage.removeItem(key)
    },
    close() {
      backup()
      closed = true
      clearTimeout(checkpoint)
      doc.off('update', track)
      window.removeEventListener('pagehide', backup)
    },
  }
}

// A server restore can supersede a block before a disconnected edit reaches
// it. Capture the local replica before applying that update. Never apply the
// stale replica back into the shared room as a second restore.
export type RecoveryCopy = { id: string; created: string; state: Uint8Array }
export function protectVersionChanges(doc: Y.Doc, cache: IndexeddbPersistence,
  pending: () => boolean, report: (copies: RecoveryCopy[], notice?: string) => void) {
  const copies: RecoveryCopy[] = []
  const meta = doc.getMap('meta')
  const body = doc.getXmlFragment('body')
  const key = Symbol('beforeRestore')
  const prefix = 'restore-copy:'
  const before = (tx: Y.Transaction) => {
    if (!tx.local && body.length && (pending() || tx.origin === cache)) tx.meta.set(key, Y.encodeStateAsUpdate(doc))
  }
  const observe = (event: Y.YMapEvent<unknown>, tx: Y.Transaction) => {
    const state = tx.meta.get(key)
    if (!event.keysChanged.has('restoration') || !state) return
    const created = new Date().toISOString()
    const id = prefix + created + ':' + crypto.randomUUID()
    copies.unshift({ id, created, state })
    report([...copies], '协作者恢复了历史版本，已保留同步前的本机副本。')
    cache.set(id, state).catch(() => report([...copies], '本机副本保存失败，请在关闭页面前复制需要的内容。'))
  }
  // y-indexeddb stores its custom keys separately from the update log.
  const keys = cache.db!.transaction('custom').objectStore('custom').getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'))
  keys.onsuccess = async () => {
    const saved = await Promise.all(keys.result.map(async key => {
      const id = String(key)
      return { id, created: id.slice(prefix.length, prefix.length + 24), state: await cache.get(id) }
    }))
    if (saved.length) {
      copies.push(...saved.reverse())
      report([...copies])
    }
  }
  doc.on('beforeTransaction', before)
  meta.observe(observe)
  return () => {
    doc.off('beforeTransaction', before)
    meta.unobserve(observe)
  }
}
