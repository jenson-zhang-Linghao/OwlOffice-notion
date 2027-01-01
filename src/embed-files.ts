import * as Y from 'yjs'

const maxSize = 45_000_000
type Asset = { type: string; bytes: Uint8Array }

function imageKeys(doc: Y.Doc) {
  return new Set([...doc.getXmlFragment('body').createTreeWalker(node => node instanceof Y.XmlElement)]
    .flatMap(node => {
      const id = (node as Y.XmlElement).getAttribute('asset')
      return id && /^[a-f0-9]{64}$/.test(id) ? [id] : []
    }))
}

export async function unpack(file: File, validate: (doc: Y.Doc) => void) {
  if (file.size > maxSize) throw Error('协同文档不能超过 45 MB。')
  const seed = new Uint8Array(await file.arrayBuffer())
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, seed)
    if (!doc.getXmlFragment('body').length) throw Error('此文件没有可编辑的文档内容。')
    validate(doc)
    const embedded = doc.getMap<Asset>('embeddedImages')
    const images = [...imageKeys(doc)].map(id => {
      const asset = embedded.get(id)
      if (asset && !/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(asset.type)) throw Error('协同文档包含不受支持的图片。')
      if (asset && !(asset.bytes instanceof Uint8Array)) throw Error('协同文档中的图片已损坏。')
      return asset ? { id, blob: new Blob([new Uint8Array(asset.bytes)], { type: asset.type }) } : undefined
    }).filter(image => image !== undefined)
    const title = file.name.replace(/\.owd$/i, '') || '未命名文档'
    doc.getMap('meta').set('title', title)
    return { seed: Y.encodeStateAsUpdate(doc), images, title, missingImages: imageKeys(doc).size - images.length }
  } finally {
    doc.destroy()
  }
}

export async function pack(state: Uint8Array, image: (id: string) => Blob | undefined) {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, state)
    const keys = imageKeys(doc)
    const embedded = doc.getMap<Asset>('embeddedImages')
    for (const key of embedded.keys()) if (!keys.has(key)) embedded.delete(key)
    for (const key of keys) {
      const blob = image(key)
      if (blob && !embedded.has(key)) {
        embedded.set(key, { type: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) })
      }
    }
    const bytes = new Uint8Array(Y.encodeStateAsUpdate(doc))
    if (bytes.length > maxSize) throw Error('协同文档不能超过 45 MB，请缩减图片后重试。')
    const title = String(doc.getMap('meta').get('title') || '未命名文档')
    return new File([bytes], title + '.owd', { type: 'application/octet-stream' })
  } finally {
    doc.destroy()
  }
}
