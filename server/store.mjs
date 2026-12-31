import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { initialState } from './seed.mjs'

export async function openStore(env = process.env) {
  let run, close
  if (env.DATABASE_URL) {
    const { Pool } = await import('pg')
    const pool = new Pool({ connectionString: env.DATABASE_URL })
    run = async (sql, args) => (await pool.query(sql, args)).rows
    close = () => pool.end()
  } else {
    const { DatabaseSync } = await import('node:sqlite')
    const directory = resolve(env.DATA_DIR || '.data')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(resolve(directory, 'documents.sqlite'))
    db.exec('PRAGMA journal_mode = WAL')
    run = async (sql, args = []) => db.prepare(sql.replace(/\$\d+/g, '?')).all(...args)
    close = () => db.close()
  }
  await run(`CREATE TABLE IF NOT EXISTS owl_block_docs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, state BYTEA NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0, schema_version INTEGER NOT NULL DEFAULT 1,
    created TEXT NOT NULL, updated TEXT NOT NULL
  )`)
  await run(`CREATE TABLE IF NOT EXISTS owl_block_images (
    id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BYTEA NOT NULL
  )`)
  await run(`CREATE TABLE IF NOT EXISTS owl_block_versions (
    id TEXT PRIMARY KEY, doc TEXT NOT NULL, revision INTEGER NOT NULL,
    state BYTEA NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL
  )`)
  await run('CREATE INDEX IF NOT EXISTS owl_versions_doc ON owl_block_versions(doc,revision)')
  await run(`INSERT INTO owl_block_versions (id,doc,revision,state,kind,name,created)
    SELECT id,id,revision,state,'initial','初始版本',updated FROM owl_block_docs
    WHERE NOT EXISTS (SELECT 1 FROM owl_block_versions v WHERE v.doc=owl_block_docs.id)
    ON CONFLICT (id) DO NOTHING`)
  async function snapshot(id, revision, state, kind, name) {
    await run(`INSERT INTO owl_block_versions (id,doc,revision,state,kind,name,created)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [kind === 'initial' ? id : randomUUID(), id, revision, state, kind, name, new Date().toISOString()])
  }
  async function create(kind = 'blank', title = '未命名文档', content) {
    const date = new Date().toISOString()
    const id = randomUUID()
    const state = initialState(title, content)
    await run(`INSERT INTO owl_block_docs (id,kind,title,state,created,updated)
      VALUES ($1,$2,$3,$4,$5,$6)`, [id, kind, title, state, date, date])
    await snapshot(id, 0, state, 'initial', '初始版本')
    return { id, kind, title, updated: date }
  }
  return {
    run, create, close, snapshot,
    revision: async id => (await run('SELECT revision FROM owl_block_docs WHERE id=$1', [id]))[0]?.revision,
    version: async (id, version) => (await run('SELECT state FROM owl_block_versions WHERE doc=$1 AND id=$2', [id, version]))[0],
    versions: id => run(`SELECT id,revision,kind,name,created FROM owl_block_versions WHERE doc=$1
      ORDER BY revision DESC, created DESC, id DESC`, [id]),
    putImage: (id, mime, bytes) => run('INSERT INTO owl_block_images (id,mime,bytes) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING', [id, mime, bytes]),
    image: async id => (await run('SELECT mime,bytes FROM owl_block_images WHERE id=$1', [id]))[0],
    load: async id => (await run('SELECT state,revision,schema_version FROM owl_block_docs WHERE id=$1', [id]))[0],
    save: async (id, title, state) => {
      const updated = new Date().toISOString()
      const [row] = await run(`UPDATE owl_block_docs SET title=$1,state=$2,updated=$3,revision=revision+1
        WHERE id=$4 RETURNING revision,updated`, [title, state, updated, id])
      await snapshot(id, row.revision, state, 'auto', '自动保存')
      await run(`DELETE FROM owl_block_versions WHERE doc=$1 AND kind='auto' AND revision <= $2`, [id, row.revision - 50])
      return row
    },
  }
}
