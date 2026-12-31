# OwlOffice 协同文档

**[npm 安装](https://www.npmjs.com/package/@owloffice/notion)** · **[在线体验 Demo](https://jenson-zhang-linghao.github.io/OwlOffice-notion/)** · [快速开始](#快速开始) · [独立版使用指南](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/docs/guide.md) · [Cloud 接入与迁移](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/docs/cloud.md) · [编辑器设计](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/PLAN.md)

OwlOffice 协同文档是一款基于 **Tiptap、ProseMirror 和 Yjs** 的多人块编辑器。你可以在同一篇文档里编写周报、整理会议纪要、插入表格和公式，也可以选中文字发起讨论。移动段落时，评论跟随原文，其他人仍能继续修改这段文字。

![两位协作者编辑产品设计周报，左侧是文档列表，正文显示远端光标，右侧是选中文字的评论和回复](https://raw.githubusercontent.com/jenson-zhang-Linghao/OwlOffice-notion/main/docs/screenshots/editor.png)

## 在线体验

[打开产品设计周报](https://jenson-zhang-linghao.github.io/OwlOffice-notion/#weekly)，无需注册。点击右上角的「双窗协作」，把两个标签页并排放好。试试在一边拖动段落，在另一边修改同一段文字，或者选中文字发起讨论。

Demo 使用 Yjs 和 BroadcastChannel 在同一浏览器的标签页之间同步。文档、图片、评论和命名版本保存在当前浏览器中，刷新后仍可打开。清除站点数据会删除这些内容。其他人打开链接时会看到自己的文档。账号、分享权限和跨设备协作需要配套服务。

要重新体验示例，从「更多操作 → 历史版本」选择「初始版本」并恢复。恢复会保留讨论并备份当前正文。

## 快速开始

### 使用 npm 直接运行

安装 Node.js 22.13 或更高版本，然后在终端运行以下命令。

```sh
npx @owloffice/notion
```

打开 [http://127.0.0.1:5182/](http://127.0.0.1:5182/) 注册账号。npm 包已包含编辑器和 Yjs 协同服务。按 Ctrl+C 停止，重新运行可继续编辑。

默认数据目录为 `~/.owloffice/notion`。可用 `--port` 指定端口，`--data-dir` 指定 SQLite 目录。使用 PostgreSQL 时，请给命令行版单独设置 `OWLOFFICE_DATABASE_URL`。它不会自动连接当前项目的 `DATABASE_URL`。

```sh
npx @owloffice/notion --port 5200 --data-dir ./my-documents
```

也可运行 `npm install -g @owloffice/notion`，安装后用 `owloffice-notion` 启动。运行 `owloffice-notion --help` 查看参数。

### 从源码运行

源码版默认把 SQLite 数据保存在项目内的 `.data/`。如需使用现有数据，请先停止原服务并备份，再指定同一数据目录。

```sh
git clone https://github.com/jenson-zhang-Linghao/OwlOffice-notion.git notion
cd notion
npm ci
npm run dev
```

打开 [http://127.0.0.1:5182/](http://127.0.0.1:5182/)，选择「立即注册」。每个新账号都有五篇示例文档。打开「产品设计周报」，把鼠标移到段落左侧试试拖动，或在空行输入 `/` 插入内容块。

### 在一台电脑上试用双人协作

1. 在普通窗口和无痕窗口分别注册一个账号。普通标签页共享登录状态。
2. 用第一个账号打开文档，点击「分享」，输入第二个账号，选择「可编辑」并邀请。
3. 第二个账号从「与我共享」打开文档。在一个窗口中编辑段落，在另一个窗口中移动它，观察两边的文字和光标。
4. 选中文字添加评论，输入 `@` 提及对方。对方可以从「消息通知」跳回原文并回复。

## 编辑与协作

| 操作 | 使用方式 |
| --- | --- |
| 排序和嵌套 | 拖动六点手柄到目标块上沿或下沿调整顺序，拖到中间成为子块。父块移动时会带上后代。 |
| 图片、表格和公式 | 粘贴、拖入或上传图片，调整图注与宽度。表格可合并、拆分单元格。键入 `$x^2$` 或在空行键入 `$$x^2$$` 插入公式。 |
| 评审和导航 | 选中文字按 `Ctrl / ⌘ + Alt / Option + M` 添加评论。文档目录随标题和块顺序更新。 |
| 历史版本 | 从「更多操作 → 历史版本」预览、命名或恢复版本。恢复前会自动备份，当前讨论会保留。 |
| 分享和权限 | 独立版支持所有者、可编辑、可评论和仅查看四种角色，也可以创建限时邀请链接。 |
| 断线与重连 | 已打开的文档可继续编辑，重连后合并 Yjs 更新。`Ctrl / ⌘ + Z` 撤销自己的操作。 |

## 源码运行与测试

| 命令 | 用途 |
| --- | --- |
| `npm run test:package` | 在临时目录安装打包产物并验证命令行服务 |
| `npm run build:demo` | 将静态 Demo 构建到 `dist-demo/`，可部署到子目录 |
| `npm run test:demo` | 构建 Demo，验证免登录编辑、双窗同步、版本恢复和刷新持久化 |
| `npm run dev` | 启动带 Vite 中间件的本地服务 |
| `npm run build` | 检查 TypeScript 类型并生成 `dist/` |
| `npm start` | 用 Node.js 提供构建产物、HTTP 接口和 WebSocket 协同服务 |
| `npm test` | 重新构建并运行块结构、并发编辑、重连、权限和版本恢复测试 |

浏览器测试默认需要本机安装 Chrome。可用 `CHROME_CHANNEL` 选择其他已安装的 Playwright 浏览器通道。测试默认使用临时 SQLite 数据库和随机端口。

独立版只监听 `127.0.0.1`，默认端口为 `5182`。可通过 `PORT` 修改端口，通过 `DATA_DIR` 修改数据目录。默认数据库位于 `.data/documents.sqlite`。设置 `DATABASE_URL` 可连接已有的 PostgreSQL 数据库，启动时会创建所需的表。

> 看到「已保存」后，服务端已确认写入。还没有上传的离线修改可能只存在于原浏览器里。清理浏览器数据或迁移前，先让各端联网完成同步。请勿将开发服务直接暴露到公网。

## 迁移到 Cloud

在配套的 OwlOffice Cloud 工作台中，选择「新建 → 协同文档」创建 `.owd` 文件。编辑器复用 Cloud 的账号、个人与团队目录、权限和消息。Cloud 工程单独维护，独立运行本仓库无需安装它。

已有独立版数据时，先阅读 [Cloud 接入与迁移指南](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/docs/cloud.md)，再运行 `npm run migrate:cloud` 做只读预检。迁移工具会核对 Yjs 原始状态、历史快照、评论和图片引用。迁移后两套服务各自保存修改。

**备份提示**　下载的 `.owd` 只包含 Yjs 文档状态。图片和历史版本另存于数据库。完整备份需要同时保留 Cloud 数据库和文件目录。

## 代码导览

正文由单个可编辑 DOM 渲染。每个块有稳定的 ID，正文与层级位置分别保存。拖动块只更新位置记录，保留原有 XML 节点和协同编辑的相对位置。

| 入口 | 职责 |
| --- | --- |
| [src/binding.ts](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/src/binding.ts) · [src/tree.ts](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/src/tree.ts) | 在 ProseMirror 和 Yjs 间同步块内容，计算嵌套、排序与冲突后的显示顺序 |
| [src/editor.ts](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/src/editor.ts) · [src/recovery.ts](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/src/recovery.ts) | 协同连接、在线光标、IndexedDB 缓存和恢复副本 |
| [server/index.mjs](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/server/index.mjs) · [server/store.mjs](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/server/store.mjs) | 独立版服务、协同房间、SQLite 与 PostgreSQL 持久化 |
| [src/cloud.tsx](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/src/cloud.tsx) · [server/cloud.mjs](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/server/cloud.mjs) | Cloud 编辑页和服务端适配 |
| [scripts/migrate.mjs](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/main/scripts/migrate.mjs) | 迁移预检、写入、回读校验与重复执行保护 |
