import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, scryptSync } from 'node:crypto'
import { mkdtemp, rm, readFile, stat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import * as Y from 'yjs'
import pg from 'pg'
import { blockSchema } from '../../cloud/server/generated/blocks.mjs'
import { chromium } from 'playwright-core'
import { temporaryStore } from '../../cloud/tests/fixture.mjs'
import { createCloudServer } from '../../cloud/server/http.mjs'
import { connection } from '../../cloud/server/config.mjs'
import { openStore } from '../server/store.mjs'
import { access, comment } from '../server/access.mjs'
import { migrate } from '../scripts/migrate.mjs'
import { hash } from '../scripts/standalone.mjs'

async function setup(t) {
  const { db, directory, schema } = await temporaryStore(t)
  const tmp = await mkdtemp(join(tmpdir(), 'owl-standalone-'))
  const source = await openStore({ DATA_DIR: tmp })
  const acl = await access(source, { documents: new Map() })
  t.after(async () => {
    acl.stop()
    await source.close()
    await rm(tmp, { recursive: true, force: true })
  })
  const opts = {
    directory,
    connection,
    schema,
    sqlite: join(tmp, 'documents.sqlite'),
    backups: join(tmp, 'copies'),
  }
  return { db, source, opts, acl }
}

test('preserve identity, discussions, offline Yjs updates and historical images across Cloud migration', async (t) => {
  const { db, source, opts, acl } = await setup(t)
  const password = 'test-password'
  const salt = randomBytes(32).toString('hex')
  const key = scryptSync(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }).toString(
    'hex',
  )
  const owner = randomUUID(),
    peer = randomUUID(),
    reader = randomUUID()
  for (const [id, name] of [
    [owner, 'alice'],
    [peer, 'bob'],
    [reader, 'charlie'],
  ]) {
    await source.run('INSERT INTO owl_users VALUES ($1,$2,$3,$4,$5,$6)', [
      id,
      name,
      name,
      '#ab1122',
      salt,
      key,
    ])
  }
  const { id } = await acl.create(owner)
  for (const [uid, role] of [
    [peer, 'editor'],
    [reader, 'commenter'],
  ]) {
    await source.run("INSERT INTO owl_members VALUES ($1,$2,$3,'',$4)", [id, uid, role, randomUUID()])
  }
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const asset = hash(png)
  await source.putImage(asset, 'image/png', png)
  const y = new Y.Doc()
  Y.applyUpdate(y, (await source.load(id)).state)
  const body = y.getXmlFragment('body')
  const text = new Y.XmlText('原文')
  body.get(0).insert(0, [text])
  const pic = new Y.XmlElement('image')
  pic.setAttribute('blockId', randomUUID())
  pic.setAttribute('asset', asset)
  body.insert(1, [pic])
  const encode = () => Buffer.from(Y.encodeStateAsUpdate(y))
  const old = encode()
  await source.snapshot(id, 0, old, 'named', '仅历史中有图')
  body.delete(1, 1)
  const author = { id: owner, name: 'alice', color: '#ab1122' }
  const thread = randomUUID()
  const point = (offset) => ({
    id: body.get(0).getAttribute('blockId'),
    offset,
    relative: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, offset)),
  })
  comment(
    y,
    {
      id: thread,
      text: '@bob',
      tags: [{ name: 'bob', id: peer, start: 0 }],
      anchors: [{ quote: '原文', from: point(0), to: point(2) }],
    },
    author,
  )
  comment(
    y,
    { id: randomUUID(), thread, text: '收到', anchors: [], tags: [] },
    { ...author, id: peer, name: 'bob' },
  )
  comment(y, { thread, resolved: true }, author)
  await acl.notify(id, owner, peer, 'mention', thread)
  await source.save(id, '未命名文档', encode())
  assert.equal((await migrate(opts)).status, 'ready')
  assert.deepEqual(await readdir(opts.directory), [])
  const result = await migrate({ ...opts, apply: true })
  assert.equal(result.status, 'imported')
  assert.equal(result.replies, 1)
  assert.equal(result.threads, 1)
  assert.equal((await migrate({ ...opts, audit: true })).status, 'verified')
  const auth = (account, pw = password) => db.authenticate('', { op: 'login', account, password: pw })
  await assert.rejects(auth('alice', 'wrong-password'))
  const token = await auth('alice')
  assert.equal(await db.userFor(token), owner)
  const bob = await auth('bob')
  assert.equal((await db.blocks.profile(owner)).color, author.color)
  assert.equal((await db.blocks.inspect(reader, id)).role, 'viewer')
  await assert.rejects(db.blocks.inspect(reader, id, true))
  assert.equal((await db.blocks.notifications(peer))[0].target, thread)
  assert.deepEqual((await db.blocks.image(id, asset)).bytes, png)
  const versions = await db.blocks.versions(id)
  assert.equal(versions.length, 3)
  assert.deepEqual((await db.blocks.version(id, versions.find((r) => r.kind === 'named').id)).state, old)
  const migrated = await db.blocks.load(id)
  assert.deepEqual(migrated.state, encode())
  const live = new Y.Doc()
  Y.applyUpdate(live, migrated.state)
  assert.equal(live.getMap('resolved').get(thread), true)
  const pos = live.getMap('threads').get(thread).anchors[0].to.relative
  assert.equal(
    Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(pos), live).index,
    2,
  )
  text.insert(2, '离线')
  live.getXmlFragment('body').get(0).get(0).insert(0, '在线')
  Y.applyUpdate(live, Y.encodeStateAsUpdate(y, Y.encodeStateVector(live)))
  assert.equal(live.getXmlFragment('body').get(0).get(0).toString(), '在线原文离线')
  await db.blocks.save(id, live, migrated.revision, [])
  assert.equal((await migrate({ ...opts, apply: true })).status, 'already-imported')
  assert.equal((await db.blocks.load(id)).revision, 2)
  await assert.rejects(migrate({ ...opts, audit: true }))
  const cwd = process.cwd()
  process.chdir(fileURLToPath(new URL('../../cloud/', import.meta.url)))
  const server = await createCloudServer(db, { publicOrigin: '' })
  process.chdir(cwd)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const pages = await Promise.all(
      [token, bob].map(async (value) => {
        const ctx = await browser.newContext()
        ctx.setDefaultTimeout(6000)
        await ctx.addCookies([{ name: 'owl_cloud', value, url }])
        const p = await ctx.newPage()
        await p.goto(url + '/?file=' + id)
        const frame = p.frameLocator('iframe[title="协同文档"]')
        const content = frame.locator('.tiptap[role=textbox]')
        await content.filter({ hasText: '在线原文离线' }).waitFor()
        return { p, content, frame }
      }),
    )
    await Promise.all(
      pages.map(async ({ p, content }, i) => {
        await content.click()
        await p.keyboard.insertText(i ? '甲' : '乙')
      }),
    )
    for (const { content } of pages)
      for (const word of ['甲', '乙']) await content.filter({ hasText: word }).waitFor()
    const { frame } = pages[0]
    await frame.getByRole('status').filter({ hasText: '已保存' }).waitFor()
    await frame.getByRole('button', { name: '更多操作' }).click()
    await frame.getByRole('button', { name: '历史版本' }).click()
    await frame.locator('.version-list button').filter({ hasText: '仅历史中有图' }).click()
    const img = frame.locator('.preview img')
    await img.waitFor()
    assert.equal(await img.evaluate((el) => el.decode().then(() => el.naturalWidth)), 1)
  } finally {
    await browser.close()
    await server.closeBlocks()
    await new Promise((r) => server.close(r))
  }
  await db.authenticate(token, { op: 'password', current: password, password: 'new-password' })
  await assert.rejects(auth('alice'))
  assert.equal(await db.userFor(await auth('alice', 'new-password')), owner)
})

test('unclaimed documents, explicit private credentials, damaged images and rollback', async (t) => {
  const { db, source, opts } = await setup(t)
  const { id } = await source.create()
  await source.run('INSERT INTO owl_legacy VALUES ($1)', [id])
  const apply = { ...opts, apply: true, newOwner: true }
  await assert.rejects(migrate({ ...opts, apply: true }), /未认领/)
  await source.run('INSERT INTO owl_image_refs VALUES ($1,$2)', ['missing', id])
  await assert.rejects(migrate(apply), /图片缺失/)
  await source.run('DELETE FROM owl_image_refs')
  await source.run("UPDATE owl_block_docs SET updated='invalid'")
  await assert.rejects(migrate(apply))
  assert.deepEqual(await readdir(opts.directory), [])
  await source.run('UPDATE owl_block_docs SET updated=created')
  await source.run("UPDATE owl_block_versions SET name='初始版本'")
  const { backup } = await migrate(apply)
  const path = join(backup, 'login.json')
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const login = JSON.parse(await readFile(path, 'utf8'))
  const user = await db.userFor(await db.authenticate('', { op: 'login', ...login }))
  assert.equal((await db.blocks.load(id)).owner, user)
  assert.equal((await db.state(user)).docs.length, 1)
  assert.equal((await migrate({ ...opts, audit: true })).status, 'verified')
  await source.run("UPDATE owl_block_docs SET title='不同的标题'")
  await assert.rejects(migrate(apply), /禁止覆盖/)
})

test('old Cloud extension changes only the file name and keeps conflicting siblings', async (t) => {
  const { db, opts } = await setup(t)
  const token = await db.authenticate('', {
    op: 'register',
    account: 'cloud',
    name: 'cloud',
    password: 'test-password',
  })
  const user = await db.userFor(token)
  const space = (await db.state(user)).spaces[0].id
  const create = (name) => db.action(user, { op: 'create', name, template: 'blank.owd', space })
  const id = await create('甲.owd')
  const other = await create('乙.owd')
  const initial = await db.blocks.load(id)
  const client = new pg.Client({ ...connection, options: '-c search_path=' + opts.schema })
  await client.connect()
  try {
    await client.query("UPDATE docs SET name=left(name,-4)||'.owldoc'")
    await create('乙.owd')
    await client.query(blockSchema)
    await client.query(blockSchema)
    const docs = (await db.state(user)).docs
    assert.equal(docs.find((d) => d.id === id).name, '甲.owd')
    assert.equal(docs.find((d) => d.id === other).name, '乙.owldoc')
    assert.deepEqual(await db.blocks.load(id), initial)
  } finally {
    await client.end()
  }
})
