import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { chromium } from 'playwright-core'

const exec = promisify(execFile)
const npm = (...args) => exec(process.execPath, [process.env.npm_execpath, ...args], { timeout: 120000 })

test(
  'published CLI serves packaged assets from another directory and persists Yjs edits',
  { timeout: 180000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'owl-package-'))
    const cwd = join(dir, 'working directory')
    await mkdir(join(cwd, 'dist'), { recursive: true })
    await writeFile(join(cwd, 'dist/index.html'), 'unrelated application')
    let child, browser
    const stop = async () => {
      if (!child || child.exitCode !== null) return
      const done = once(child, 'exit')
      child.kill('SIGTERM')
      await done
    }
    t.after(async () => {
      await browser?.close()
      await stop()
      await rm(dir, { recursive: true, force: true })
    })
    const tgz = process.env.OWL_TEST_PACKAGE
      ? resolve(process.env.OWL_TEST_PACKAGE)
      : join(dir, (await npm('pack', '--pack-destination', dir, '--silent')).stdout.trim().split('\n').at(-1))
    await npm('install', '--prefix', dir, '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit', tgz)
    const bin = join(dir, 'node_modules/.bin/owloffice-notion')
    const { version } = JSON.parse(await readFile('package.json', 'utf8'))
    assert.equal((await exec(bin, ['--version'], { cwd })).stdout.trim(), version)
    assert.match((await exec(bin, ['--help'], { cwd })).stdout, /--data-dir/)
    await assert.rejects(exec(bin, ['--port', '65536'], { cwd }))
    const start = async () => {
      child = spawn(bin, ['--port', '0', '--data-dir', './local data'], {
        cwd,
        env: {
          ...process.env,
          DATABASE_URL: 'postgres://not-configured.invalid',
          OWLOFFICE_DATABASE_URL: '',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      return new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) => reject(Error('提前退出 ' + code)))
        child.stdout.on('data', (data) => {
          const address = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)
          if (address) resolve(address[0])
        })
      })
    }
    browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const url = await start()
    await page.goto(url)
    await page.getByText('还没有账号？立即注册').click()
    await page.locator('[name=name]').fill('包测试')
    await page.locator('[name=login]').fill('test-' + randomUUID().slice(0, 8))
    await page.locator('[name=password]').fill(randomUUID())
    await page.getByRole('button', { name: '注册并登录' }).click()
    await page.locator('.tiptap h2').first().click()
    await page.keyboard.insertText('协同包测试')
    await page.getByRole('status').filter({ hasText: '已保存' }).waitFor()
    const doc = new URL(page.url()).hash
    assert.ok(doc)
    await page.goto('about:blank')
    await stop()
    assert.ok((await stat(join(cwd, 'local data/documents.sqlite'))).size)
    await page.goto((await start()) + doc)
    await page.locator('.tiptap').filter({ hasText: '协同包测试' }).waitFor()
    assert.deepEqual(errors, [])
  },
)
