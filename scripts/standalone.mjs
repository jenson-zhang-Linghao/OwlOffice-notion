import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import * as Y from 'yjs'

const tables = [
  'users',
  'block_docs',
  'block_versions',
  'block_images',
  'image_refs',
  'members',
  'legacy',
  'notices',
  'links',
]
export const hash = (value) => createHash('sha256').update(value).digest('hex')
export function ensure(ok, error) {
  if (!ok) throw Error(error)
}

// Hold writers until the destination transaction completes. No source data is modified.
export async function withSource({ sqlite, sourceUrl, apply }, run) {
  let read, close
  if (sourceUrl) {
    const client = new pg.Client({ connectionString: sourceUrl })
    await client.connect()
    close = async () => {
      try {
        await client.query('ROLLBACK')
      } finally {
        await client.end()
      }
    }
    read = async (sql) => (await client.query(sql)).rows
  } else {
    ensure((await stat(sqlite)).isFile(), '找不到独立版数据库')
    const db = new DatabaseSync(sqlite, { readOnly: !apply })
    close = () => db.close()
    read = (sql) => db.prepare(sql).all()
  }
  try {
    if (sourceUrl) {
      await read(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      if (apply) await read('LOCK TABLE ' + tables.map((t) => 'owl_' + t).join(',') + ' IN SHARE MODE NOWAIT')
    } else {
      await read(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
      ensure((await read('PRAGMA integrity_check'))[0].integrity_check === 'ok', 'SQLite 完整性检查失败')
    }
    const rows = {}
    for (const name of tables) {
      // Do not carry session credentials or reusable link tokens into the migration.
      const columns =
        name === 'links'
          ? 'doc,role,expires'
          : name === 'members'
            ? "doc,uid,role,CASE WHEN source='' THEN 0 ELSE 1 END AS linked"
            : '*'
      const order = ['members', 'image_refs'].includes(name) ? '1,2' : '1'
      rows[name] = await read('SELECT ' + columns + ' FROM owl_' + name + ' ORDER BY ' + order)
      for (const row of rows[name]) {
        for (const key of ['state', 'bytes']) if (row[key]) row[key] = Buffer.from(row[key])
      }
    }
    return await run(rows)
  } finally {
    await close()
  }
}

function inspect(state, assets) {
  const doc = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(doc, state)
    const body = doc.getXmlFragment('body')
    ensure(body.length && !doc.store.pendingStructs && !doc.store.pendingDs, 'Yjs 状态为空或缺少依赖更新')
    const text = []
    for (const node of body.createTreeWalker(() => true)) {
      if (node.nodeName === 'image') assets.add(node.getAttribute('asset'))
      if (node.nodeName === 'mention') text.push('@' + node.getAttribute('label'))
      if (node instanceof Y.XmlText)
        text.push(
          node
            .toDelta()
            .map((part) => part.insert)
            .join(''),
        )
    }
    return {
      body: text.join(' ').replaceAll('\0', '').slice(0, 120000),
      threads: doc.getMap('threads').size,
      replies: doc.getMap('replies').size,
      vector: Buffer.from(Y.encodeStateVector(doc)).toString('base64'),
    }
  } finally {
    doc.destroy()
  }
}

export function plan(rows) {
  const users = new Map(rows.users.map((u) => [u.id, u]))
  const images = new Map(rows.block_images.map((i) => [i.id, i]))
  const documents = new Map(
    rows.block_docs.map((d) => [
      d.id,
      {
        ...d,
        assets: new Set(),
        members: [],
        versions: [],
        legacy: false,
      },
    ]),
  )
  const getDoc = (id) => {
    ensure(documents.has(id), '存在无对应文档的关联数据')
    return documents.get(id)
  }
  for (const u of users.values()) {
    ensure(
      /^[a-z0-9][a-z0-9._-]{2,31}$/.test(u.login) &&
        /^[a-f0-9]{64}$/.test(u.salt) &&
        /^[a-f0-9]{128}$/.test(u.password),
      '独立版账号格式异常',
    )
  }
  for (const a of images.values()) {
    ensure(hash(a.bytes) === a.id && /^image\/(png|jpeg|gif|webp)$/.test(a.mime), '图片摘要或类型异常')
  }
  for (const r of rows.legacy) getDoc(r.doc).legacy = true
  for (const r of rows.image_refs) getDoc(r.doc).assets.add(r.asset)
  for (const r of rows.members) {
    ensure(
      users.has(r.uid) && ['owner', 'editor', 'commenter', 'viewer', 'blocked'].includes(r.role),
      '成员记录异常',
    )
    if (!r.linked && r.role !== 'blocked') getDoc(r.doc).members.push(r)
  }
  for (const n of rows.notices) {
    getDoc(n.doc)
    ensure(users.has(n.actor) && users.has(n.recipient), '通知缺少用户')
  }
  for (const v of rows.block_versions) {
    const d = getDoc(v.doc)
    ensure(v.revision <= d.revision, '历史版本超出当前修订号')
    inspect(v.state, d.assets)
    d.versions.push(v)
  }
  const docs = [...documents.values()]
  const used = new Set()
  for (const d of docs) {
    ensure(d.schema_version === 1 && /^[a-f0-9-]+$/.test(d.id), '文档格式不兼容')
    const owners = d.members.filter((m) => m.role === 'owner')
    ensure(d.legacy ? !d.members.length : owners.length === 1, '文档所有者记录异常')
    d.owner = owners[0]?.uid
    d.current = inspect(d.state, d.assets)
    d.size = d.state.length
    for (const asset of d.assets) {
      ensure(images.has(asset), '文档或历史版本引用的图片缺失 ' + d.id)
      used.add(asset)
      d.size += images.get(asset).bytes.length
    }
    d.name = (d.title.replace(/[\x00-\x1f/\\]/g, '_').trim() || '未命名文档') + '.owd'
    ensure(d.name.length <= 150, '文档名过长')
    // An interrupted standalone save can leave the newest revision without a snapshot.
    d.needsSnapshot = !d.versions.some((v) => v.revision === d.revision && v.state.equals(d.state))
  }
  ensure(used.size === images.size, '发现没有文档归属的图片，需先核对归属')
  const totals = {
    users: users.size,
    documents: docs.length,
    unclaimed: rows.legacy.length,
    images: images.size,
    imageCopies: docs.reduce((n, d) => n + d.assets.size, 0),
    threads: docs.reduce((n, d) => n + d.current.threads, 0),
    replies: docs.reduce((n, d) => n + d.current.replies, 0),
    versions: rows.block_versions.length,
    extraSnapshots: docs.filter((d) => d.needsSnapshot).length,
    notifications: rows.notices.length,
    excludedLinks: rows.links.length,
    commentersAsViewers: rows.members.filter((m) => !m.linked && m.role === 'commenter').length,
  }
  return { users, docs, images, totals }
}
