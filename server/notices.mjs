import * as Y from 'yjs'

export function watch(doc, room) {
  const threads = doc.getMap('threads'), replies = doc.getMap('replies')
  const actor = tx => tx.origin?.context?.user?.id
  const send = (tx, recipient, kind, target, key) => {
    if (actor(tx) && typeof recipient === 'string') room.queue.push([doc.name, actor(tx), recipient, kind, target, key])
  }
  for (const map of [threads,replies]) map.observe((event,tx) => {
    for (const [id, change] of event.changes.keys) {
      if (change.action !== 'add') continue
      const msg = map.get(id)
      const thread = map === threads ? id : msg?.thread
      if (typeof thread !== 'string') continue
      if (Array.isArray(msg?.tags)) for (const tag of msg.tags) send(tx,tag?.id,'mention',thread,id)
      if (map === replies) {
        send(tx,threads.get(thread)?.author?.id,'reply',thread,id)
        for (const item of replies.values()) if (item?.thread === thread) send(tx,item.author?.id,'reply',thread,id)
      } else send(tx,room.owner,'comment',thread,id)
    }
  })
  const body = doc.getXmlFragment('body')
  const scan = () => {
    const found = new Map()
    for (const el of body.createTreeWalker(node => node instanceof Y.XmlElement && node.nodeName === 'mention')) {
      const id = el.getAttribute('blockId')
      if (id) found.set(id,el.getAttribute('userId'))
    }
    return found
  }
  let previous = scan()
  body.observeDeep((_,tx) => {
    const next = scan()
    for (const [id,uid] of next) if (previous.get(id) !== uid) send(tx,uid,'body',id,'mention-' + id)
    previous = next
  })
}
