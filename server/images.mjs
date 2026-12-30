import { createHash } from 'node:crypto'
import { imageSize } from 'image-size'

const maxBytes = 10 * 1024 * 1024
const types = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp']])

export async function images(req, res, store, permit) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const reject = (code, error) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }))
  try {
    const asset = req.url.match(/^\/api\/images\/([a-f0-9]{64})$/)
    if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!await permit(asset[1])) return reject(403, '无权访问此图片')
      const record = await store.image(asset[1])
      if (!record) return reject(404, '图片不存在')
      return res.writeHead(200, {
        'Content-Type': record.mime, 'Content-Length': record.bytes.length,
        'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
      }).end(req.method === 'HEAD' ? undefined : record.bytes)
    }
    if (req.url !== '/api/images' || req.method !== 'POST') return reject(405, '请求不支持')
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > maxBytes) return reject(413, '图片大小不能超过 10 MB')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    let info
    try { info = imageSize(bytes) } catch { return reject(415, '无法识别图片') }
    const mime = types.get(info.type)
    if (!mime || !info.width || !info.height) return reject(415, '支持 PNG、JPEG、GIF 和 WebP 图片')
    if (info.width * info.height > 40000000) return reject(413, '图片不能超过 4000 万像素')
    const id = createHash('sha256').update(bytes).digest('hex')
    await store.putImage(id, mime, bytes)
    await permit(id)
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id, width: info.width, height: info.height }))
  } catch (error) {
    console.error('Image storage failed', error)
    reject(500, '图片存储失败，请重试')
  }
}
