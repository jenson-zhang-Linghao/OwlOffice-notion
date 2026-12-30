import { randomUUID, randomBytes, scryptSync } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile, writeFile, mkdir, mkdtemp, unlink, stat } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { parseEnv } from 'node:util'
import pg from 'pg'
import { ensure, hash, plan, withSource } from './standalone.mjs'

const privateFile = { flag: 'wx', mode: 0o600, flush: true }
const root = fileURLToPath(new URL('..', import.meta.url))
const uuid = randomUUID
const safe = (key, value) =>
  value?.type === 'Buffer' ? { base64: Buffer.from(value.data).toString('base64') } : value
const snapshot = (rows) => Buffer.from(JSON.stringify(rows, safe))
const quota = 1024 ** 3

async function verify(query, directory, data, source, manifest) {
  for (const user of manifest.users) {
    const [entry] = await query(
      `SELECT account FROM users u JOIN members m ON m.user_id=u.id
      JOIN spaces s ON s.id=m.space WHERE u.id=$1 AND s.id=$2 AND s.personal=1 AND m.role='owner'`,
      user.id,
      user.home,
    )
    ensure(entry?.account === user.account, '账号或个人空间校验失败')
  }
  for (const d of data.docs) {
    const info = manifest.documents.find((row) => row.id === d.id)
    const [file] = await query('SELECT * FROM docs WHERE id=$1', d.id)
    ensure(
      file &&
        file.creator === info.owner &&
        file.space === info.space &&
        file.size === d.size &&
        file.name === info.name &&
        file.path === info.path &&
        !file.deleted,
      'Cloud 文件与迁移时不同 ' + d.id,
    )
    ensure((await readFile(join(directory, info.path))).equals(d.state), 'Yjs 文件字节不一致 ' + d.id)
    const versions = await query('SELECT * FROM cloud_block_versions WHERE doc=$1 AND imported', d.id)
    ensure(versions.length === d.versions.length + Number(d.needsSnapshot), '版本总数不一致')
    for (const v of d.versions) {
      const dest = versions.find((x) => x.id === v.id)
      ensure(
        dest?.state.equals(v.state) && ['kind', 'name', 'created', 'revision'].every((k) => dest[k] === v[k]),
        '版本校验失败 ' + v.id,
      )
    }
    if (d.needsSnapshot)
      ensure(
        versions.some((x) => x.revision === d.revision && x.state.equals(d.state)),
        '补充快照不一致',
      )
    const assets = await query('SELECT * FROM cloud_block_assets WHERE doc=$1', d.id)
    ensure(assets.length === d.assets.size, '图片总数不一致')
    for (const asset of assets) {
      const original = data.images.get(asset.id)
      ensure(
        d.assets.has(asset.id) && original.mime === asset.mime && original.bytes.equals(asset.bytes),
        '图片字节不一致',
      )
    }
    const members = await query('SELECT user_id,role FROM members WHERE space=$1', info.space)
    ensure(
      members.length === info.roles.length &&
        info.roles.every(([uid, role]) => members.some((m) => m.user_id === uid && m.role === role)),
      '权限校验失败',
    )
  }
  for (const n of source.notices) {
    const [row] = await query('SELECT * FROM cloud_notices WHERE id=$1', n.id)
    ensure(row && Object.keys(n).every((k) => row[k] === (k === 'seen' ? !!n[k] : n[k])), '消息校验失败')
  }
}

async function transfer(opts, source) {
  const { connection, directory, apply, audit, backups, schema = 'public' } = opts
  ensure(/^[a-z_]+$/.test(schema), '目标 schema 无效')
  const data = plan(source)
  const raw = snapshot(source)
  const digest = hash(raw)
  const summary = { digest, ...data.totals }
  const client = new pg.Client({ ...connection, options: '-c search_path=' + schema })
  await client.connect()
  const query = async (sql, ...params) => (await client.query(sql, params)).rows
  const created = []
  let committing = false
  try {
    await query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (apply) await query('SELECT pg_advisory_xact_lock(832195)')
    const [schemaInfo] = await query("SELECT to_regclass('cloud_block_imports') AS imports")
    ensure(schemaInfo.imports, '请先构建并启动新版 Cloud')
    const [prior] = await query('SELECT manifest FROM cloud_block_imports WHERE digest=$1', digest)
    if (prior) {
      // Never reapply ACLs, passwords or source bytes over newer Cloud edits.
      if (audit) await verify(query, directory, data, source, prior.manifest)
      return { ...summary, status: audit ? 'verified' : 'already-imported' }
    }
    ensure(!audit, '找不到完全匹配的迁移记录，请检查源库是否发生变化')
    ensure(data.docs.length || data.users.size, '没有待迁移数据')
    const checkFree = async (sql, ids, error) => {
      if (ids.length) ensure(!(await query(sql, ids)).length, error)
    }
    await checkFree(
      'SELECT 1 FROM users WHERE id=ANY($1) OR account=ANY($1)',
      [...data.users.values()].flatMap((u) => [u.id, u.login]),
      'Cloud 已有同名账号或用户 ID，请先人工核对，禁止自动合并',
    )
    await checkFree(
      'SELECT 1 FROM docs WHERE id=ANY($1)',
      data.docs.map((d) => d.id),
      '文档 ID 已存在，禁止覆盖',
    )
    await checkFree(
      'SELECT 1 FROM cloud_block_versions WHERE id=ANY($1)',
      source.block_versions.map((v) => v.id),
      '版本 ID 已存在',
    )
    await checkFree(
      'SELECT 1 FROM cloud_notices WHERE id=ANY($1)',
      source.notices.map((n) => n.id),
      '通知 ID 已存在',
    )
    const users = [...data.users.values()].map((u) => ({
      id: u.id,
      account: u.login,
      name: u.name,
      color: u.color,
      salt: 'notion-v1:' + u.salt,
      password: Buffer.from(u.password, 'hex'),
    }))
    let login
    if (data.totals.unclaimed) {
      ensure(opts.newOwner || !apply, '有未认领文档，需要指定 --new-owner 创建专属账号')
      const salt = randomBytes(24).toString('hex')
      login = {
        account: 'owl-' + randomBytes(6).toString('hex'),
        password: randomBytes(24).toString('base64url'),
      }
      users.push({
        id: uuid(),
        name: '独立版文档',
        account: login.account,
        salt,
        password: scryptSync(login.password, salt, 64),
      })
    }
    const manifest = {
      users: users.map(({ id, account }) => ({ id, account, home: uuid() })),
      documents: [],
      summary,
    }
    const spaces = manifest.users.map((u) => ({
      id: u.home,
      name: '我的云文档',
      personal: 1,
      roles: [[u.id, 'owner']],
    }))
    for (const d of data.docs) {
      const owner = d.legacy ? users.at(-1).id : d.owner
      let space = spaces.find((s) => s.personal && s.roles[0][0] === owner)
      // A separate internal team keeps each document's direct ACL isolated.
      if (d.members.length > 1) {
        space = {
          id: uuid(),
          name: '协作 · ' + d.name.slice(0, -4),
          personal: 0,
          roles: d.members.map((m) => [m.uid, m.role === 'commenter' ? 'viewer' : m.role]),
        }
        spaces.push(space)
      }
      space.used = (space.used || 0) + d.size
      ensure(space.used <= quota, '文档和图片超过 Cloud 空间配额')
      let name = d.name,
        i = 1
      space.files ??= new Set()
      while (space.files.has(name)) name = d.name.slice(0, -4) + ' (' + ++i + ').owd'
      space.files.add(name)
      manifest.documents.push({
        id: d.id,
        name,
        owner,
        space: space.id,
        path: uuid(),
        roles: space.roles,
        sha256: hash(d.state),
        vector: d.current.vector,
        revision: d.revision,
        originalKind: d.kind,
        created: d.created,
      })
    }
    ensure((await stat(directory)).isDirectory(), 'Cloud 文件目录不存在')
    if (!apply) return { ...summary, status: 'ready', newOwner: !!login }
    await mkdir(backups, { recursive: true, mode: 0o700 })
    const backup = await mkdtemp(join(backups, 'import-'))
    await writeFile(join(backup, 'source.json.gz'), gzipSync(raw), privateFile)
    if (login) await writeFile(join(backup, 'login.json'), JSON.stringify(login, null, 2) + '\n', privateFile)
    await writeFile(join(backup, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', privateFile)
    for (const u of users) {
      await query(
        'INSERT INTO users(id,account,name,salt,password,block_color) VALUES ($1,$2,$3,$4,$5,$6)',
        u.id,
        u.account,
        u.name,
        u.salt,
        u.password,
        u.color ?? null,
      )
    }
    for (const s of spaces) {
      await query(
        'INSERT INTO spaces(id,name,icon,personal,policy) VALUES ($1,$2,$3,$4,$5)',
        s.id,
        s.name,
        s.personal ? 0 : 1,
        s.personal,
        s.personal ? 'editors' : 'internal',
      )
      for (const [uid, role] of s.roles)
        await query('INSERT INTO members(space,user_id,role) VALUES ($1,$2,$3)', s.id, uid, role)
    }
    for (const [idx, d] of data.docs.entries()) {
      const f = manifest.documents[idx]
      const path = join(directory, f.path)
      await writeFile(path, d.state, privateFile)
      created.push(path)
      await query(
        `INSERT INTO docs(id,space,name,creator,changed,path,size,body)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        d.id,
        f.space,
        f.name,
        f.owner,
        Date.parse(d.updated),
        f.path,
        d.size,
        d.current.body,
      )
      const versions = [...d.versions]
      if (d.needsSnapshot)
        versions.push({
          id: uuid(),
          revision: d.revision,
          state: d.state,
          kind: 'backup',
          name: '迁移时的文档',
          created: d.updated,
        })
      for (const v of versions) {
        await query(
          `INSERT INTO cloud_block_versions(id,doc,revision,state,kind,name,created,imported)
          VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          v.id,
          d.id,
          v.revision,
          v.state,
          v.kind,
          v.name,
          v.created,
        )
      }
      for (const id of d.assets) {
        const asset = data.images.get(id)
        await query(
          'INSERT INTO cloud_block_assets(doc,id,mime,bytes) VALUES ($1,$2,$3,$4)',
          d.id,
          id,
          asset.mime,
          asset.bytes,
        )
      }
    }
    for (const n of source.notices) {
      await query(
        `INSERT INTO cloud_notices(id,doc,actor,recipient,kind,target,created,seen)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        n.id,
        n.doc,
        n.actor,
        n.recipient,
        n.kind,
        n.target,
        n.created,
        !!n.seen,
      )
    }
    await verify(query, directory, data, source, manifest)
    await query('INSERT INTO cloud_block_imports(digest,manifest) VALUES ($1,$2)', digest, manifest)
    committing = true
    await query('COMMIT')
    return { ...summary, status: 'imported', backup }
  } finally {
    try {
      if (!committing) {
        await query('ROLLBACK')
        await Promise.all(created.map((p) => unlink(p)))
      }
    } finally {
      await client.end()
    }
  }
}

export const migrate = (opts) => withSource(opts, (rows) => transfer(opts, rows))

async function main() {
  const args = process.argv.slice(2)
  ensure(
    args.every((a) => ['--apply', '--verify', '--new-owner'].includes(a)) &&
      !(args.includes('--apply') && args.includes('--verify')),
    '参数无效，请使用 --apply 或 --verify',
  )
  const cloud = resolve(process.env.CLOUD_ROOT || join(root, '../cloud'))
  const env = await readFile(join(cloud, '.env'), 'utf8')
    .then(parseEnv)
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return {}
    })
  const data = resolve(process.env.DATA_DIR || join(root, '.data'))
  const url = process.env.CLOUD_DATABASE_URL || env.DATABASE_URL
  ensure(
    !process.env.DATABASE_URL,
    '请显式使用 STANDALONE_DATABASE_URL 和 CLOUD_DATABASE_URL，避免连接错误的数据库',
  )
  const result = await migrate({
    sqlite: join(data, 'documents.sqlite'),
    sourceUrl: process.env.STANDALONE_DATABASE_URL,
    backups: join(data, 'cloud-migration'),
    directory: resolve(cloud, process.env.CLOUD_FILES_DIR || env.FILES_DIR || '.data/files'),
    connection: url
      ? { connectionString: url }
      : {
          host: env.PGHOST || '/tmp',
          database: env.PGDATABASE || 'owloffice_cloud',
          user: env.PGUSER,
          password: env.PGPASSWORD,
          port: env.PGPORT,
        },
    apply: args.includes('--apply'),
    audit: args.includes('--verify'),
    newOwner: args.includes('--new-owner'),
  })
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('迁移未完成', e.code || e.message)
    process.exitCode = 1
  })
}
