#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const usage = `OwlOffice 协同文档

  npx @owloffice/notion [--port 5182] [--data-dir <目录>]

  -p, --port       本机端口，0 表示自动选择
  -d, --data-dir   数据目录，默认为 ~/.owloffice/notion
  -v, --version    显示版本号
  -h, --help       显示帮助

默认使用 SQLite。设置 OWLOFFICE_DATABASE_URL 可连接专用 PostgreSQL 数据库。
仅监听 127.0.0.1，按 Ctrl+C 停止服务。`

function options() {
  try {
    return parseArgs({
      options: {
        port: { type: 'string', short: 'p' },
        'data-dir': { type: 'string', short: 'd' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values
  } catch (error) {
    console.error(error.message, '\n' + usage)
    process.exit(1)
  }
}

const args = options()
if (args.help) {
  console.log(usage)
} else if (args.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
} else {
  const port = args.port ?? process.env.PORT ?? '5182'
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || args['data-dir'] === '') {
    console.error('请指定 0 至 65535 的端口号和有效的数据目录。')
    process.exit(1)
  }
  process.env.PORT = port
  process.env.DATA_DIR = resolve(args['data-dir'] ?? join(homedir(), '.owloffice', 'notion'))
  // npx can run inside another project's working directory. Never implicitly
  // initialize its DATABASE_URL or use its static files.
  process.env.DATABASE_URL = process.env.OWLOFFICE_DATABASE_URL || ''
  await import('../server/index.mjs')
}
