# OwlOffice Cloud 接入与迁移

[项目首页](../README.md) · [独立版使用指南](guide.md)

本仓库包含编辑器和 Cloud 适配代码。以下操作还需要配套的 OwlOffice Cloud 工程、PostgreSQL 和 Cloud 文件目录。独立版可直接启动。

默认目录结构如下。

```text
OwlOffice/
├── notion/     本仓库
└── cloud/      配套工作台
```

## 在 OwlOffice Cloud 中使用

打开 [云工作台](http://127.0.0.1:5180/)，进入个人目录或可编辑的团队目录，选择「新建 → 协同文档」。文件扩展名是 `.owd`。编辑页使用 Cloud 登录会话、工作台文件名、星标、团队角色、文件夹授权、归档状态和外链策略。打开「消息通知」可以查看团队邀请与文档评论、回复、提及。文档消息支持跨窗口已读和定位。Cloud 的只读者与外链访问者没有编辑或评论权限。

在本项目和相邻的 `cloud` 工程安装依赖后，按 Cloud 工程的 `README.md` 准备其余编辑器。进入 Cloud 目录，运行 `npm run build` 和 `npm start`。开发模式运行 `npm run dev`。修改本项目后，在 Cloud 重新运行 `npm run blocks` 并重启开发服务。生产版还需重建 Cloud 的 dist。验证使用 `npm run test:blocks`。单独运行本项目时使用[独立版账号与数据库](guide.md)。

- Cloud 通过 `scripts/blocks.mjs` 打包 `cloud.html`、`src/cloud.tsx` 和 `server/cloud.mjs`。运行时无需启动 5182 或单独的协同服务器。部署反向代理时需要支持 `/api/blocks/collab` 的 WebSocket 和 `/api/blocks/events` 事件流。
- 文件数据为 Yjs 更新。正文沿用块 ID 和树顺序模型，保存时在 Cloud 事务中更新文件、正文索引、配额、版本与通知。Cloud 重命名由工作台处理，恢复历史版本保留当前文件名。此类型禁用普通二进制覆盖保存和直接上传。下载文件只含 Yjs 内容，图片另存于数据库，完整备份须同时保留 Cloud 数据库与文件目录。
- 本地编辑缓存按 Cloud 账号和文件隔离。只读连接不写入 IndexedDB，服务器按当前会话和有效权限校验同步。Cloud 部署使用一个协同写入实例。独立服务的账号和旧文档不会自动导入 Cloud。

## 迁移到 Cloud

本机管理员可在此项目运行一次性迁移。先构建并启动新版 Cloud。让正在使用独立版的浏览器联网同步并等待「已保存」，再停止独立版编辑。迁移只读取服务端已落库数据，离线设备尚未上传的编辑、本机恢复副本与撤销栈留在原浏览器。保留独立版数据库和浏览器缓存。迁移完成后请在 Cloud 继续编辑，两套服务之间没有持续同步。

```sh
npm run migrate:cloud
npm run migrate:cloud -- --apply
npm run migrate:cloud -- --verify
```

第一条命令只读预检。若有尚未认领的旧文档，需要将第二条改为 `npm run migrate:cloud -- --apply --new-owner`。这会额外创建一个专属 Cloud 账号，将这些文档放入其个人空间。迁移清单 `manifest.json` 和源数据快照 `source.json.gz` 保存在命令输出的本机备份目录。创建专属账号时，该目录还会生成仅当前系统用户可读写的 `login.json`。登录后可修改初始密码。快照包含敏感的账号校验数据与文档，请妥善保管。

- 默认从 `.data/documents.sqlite` 导入相邻 Cloud 的数据库和文件目录。可用 `DATA_DIR` 或 `STANDALONE_DATABASE_URL` 指定独立版 SQLite 目录或 PostgreSQL 源。目标使用 `CLOUD_ROOT` 下的 Cloud 配置，可用 `CLOUD_DATABASE_URL` 与 `CLOUD_FILES_DIR` 显式指定。迁移进程不接受含义不明确的 `DATABASE_URL`。
- 独立版注册账号保留 ID、账号名、密码校验、昵称与协同颜色。私有文档进入个人空间，多人文档各自进入单独的内部团队，沿用直接成员关系。仅评论者按只读者导入。被移除成员、旧会话、限时外链及其派生授权不再生效。原通知保留已读状态，按 Cloud 当前权限展示。
- 原样保存 Yjs 二进制状态、块和文档 ID、相对位置、评论、回复、已解决标记和每条历史快照。汇总正文、历史版本与图片引用表中的图片，逐一校验摘要。导入的自动版本不参与 Cloud 后续滚动清理。Cloud 将无同名冲突的旧版 `.owldoc` 改为 `.owd`，保留文件 ID 与版本。
- 提交前回读验证，失败回滚。相同快照重复执行会跳过。出现同名账号、ID 冲突、缺图、无归属图片或配额不足时中止，请先核对源数据。请在用户开始云端编辑前运行 `--verify`，后续编辑、已读状态或权限变化会使原始快照校验出现差异。此工具一次性载入全部记录，处理大库前请预留足够内存与磁盘空间。
- 运行 `npm run test:migration` 可用隔离的测试 schema 和 Chrome 验证迁移，需要相邻 Cloud 的构建产物、可创建 schema 的 PostgreSQL 测试库和本机 Chrome。
