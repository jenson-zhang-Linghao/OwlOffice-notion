import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import sirv from 'sirv'
import { chromium } from 'playwright-core'

const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const content = (page) => page.locator('.tiptap[role=textbox]')
const text = (page, hasText) => content(page).filter({ hasText }).waitFor()
const saved = (page) => page.getByRole('status').filter({ hasText: '已存本机' }).waitFor()
const history = async (page) => {
  await click(page, '更多操作')
  await click(page, '历史版本')
  await page.locator('.version-list button').filter({ hasText: '初始版本' }).waitFor()
}

test('Pages 子路径、免登录体验、双窗口 Yjs、历史版本和本机持久化', { timeout: 100000 }, async (t) => {
  let url = process.env.DEMO_URL
  if (!url) {
    const files = sirv('dist-demo')
    const server = createServer((req, res) => {
      if (!req.url.startsWith('/OwlOffice-notion/')) return res.writeHead(404).end()
      req.url = req.url.slice('/OwlOffice-notion'.length)
      files(req, res)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    url = 'http://127.0.0.1:' + server.address().port + '/OwlOffice-notion/'
  }
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1380, height: 890 } })
  context.setDefaultTimeout(process.env.DEMO_URL ? 20000 : 6500)
  const errors = []
  context.on('page', (p) => {
    p.on('pageerror', (e) => {
      errors.push(e.message)
      console.error(e.message)
    })
    p.on('websocket', (s) => errors.push(s.url()))
  })
  context.on('request', (r) => {
    if (
      r.method() !== 'GET' ||
      (/^https?:/.test(r.url()) && !r.url().startsWith(url)) ||
      r.url().includes('/api/')
    )
      errors.push(r.url())
  })
  context.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url())
  })
  const a = await context.newPage()
  await a.goto(url)
  await text(a, '新手引导')
  await saved(a)
  assert.equal(await a.locator('nav .doc-row').count(), 5)
  if (process.env.DEMO_CAPTURE) await a.screenshot({ path: '/tmp/owl-demo-preview.png' })
  const [b] = await Promise.all([context.waitForEvent('page'), click(a, '双窗协作')])
  await text(b, '新手引导')
  await a.locator('.peers .avatar').nth(1).waitFor()
  await Promise.all(
    [a, b].map(async (p, i) => {
      await p.locator('.tiptap h2').first().click()
      await p.keyboard.press('End')
      await p.keyboard.insertText(i ? '甲' : '乙')
    }),
  )
  for (const p of [a, b]) for (const w of ['甲', '乙']) await text(p, w)
  await click(a, '评论')
  await click(a, '新建评论')
  await a.getByLabel('评论内容').fill('一起检查')
  await click(a, '发布评论')
  await click(b, '评论')
  await b.locator('.thread').filter({ hasText: '一起检查' }).waitFor()
  for (const p of [a, b]) await click(p, '关闭面板')
  await a.locator('.tiptap h2').first().click()
  await click(a, '插入图片')
  await a
    .locator('input[type=file]')
    .setInputFiles({
      name: '点.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    })
  await b.locator('.photo img').evaluate((el) => el.decode())
  await saved(a)
  await b.close()
  await a.reload()
  await text(a, '甲')
  await text(a, '乙')
  await a.locator('.photo img').evaluate((el) => el.decode())
  await history(a)
  await a.getByLabel('版本名称').fill('试用快照')
  await click(a, '保存版本')
  await a.locator('.version-list button').filter({ hasText: '试用快照' }).waitFor()
  await a.locator('.version-list button').filter({ hasText: '初始版本' }).click()
  await click(a, '恢复此版本')
  await click(a, '确认恢复')
  await a.locator('.version-screen').waitFor({ state: 'detached' })
  await saved(a)
  assert.doesNotMatch(await content(a).innerText(), /甲|乙/)
  await click(a, '新建文档')
  await a.waitForFunction(() => document.querySelector('.title')?.value === '未命名文档')
  await a.getByLabel('文档标题').fill('本地草稿')
  await a.keyboard.press('Enter')
  await content(a).click()
  await a.keyboard.type('$$x^2$$')
  await a.locator('.blockMath .katex').waitFor()
  await click(a, '插入表格')
  await a.getByTitle('3 行 × 3 列', { exact: true }).click()
  await a.locator('.tiptap table').waitFor()
  await saved(a)
  await a.reload()
  await a.locator('.blockMath .katex').waitFor()
  await a.locator('.tiptap table').waitFor()
  assert.equal(await a.getByLabel('文档标题').inputValue(), '本地草稿')
  await a.setViewportSize({ width: 375, height: 780 })
  await a.goto(url + '#weekly')
  await text(a, '新手引导')
  assert.ok(await a.evaluate(() => document.querySelector('header').scrollWidth <= innerWidth))
  if (process.env.DEMO_CAPTURE) await a.screenshot({ path: '/tmp/owl-demo-mobile.png' })
  assert.deepEqual(errors, [])
})
