import * as Y from 'yjs'
import { randomUUID } from 'node:crypto'

function block(type, children = [], attributes = {}) {
  const node = new Y.XmlElement(type)
  node.setAttribute('blockId', randomUUID())
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  node.insert(0, children)
  return node
}

function paragraph(text = '', bold = '') {
  if (!text && !bold) return block('paragraph')
  const value = new Y.XmlText()
  if (bold) value.insert(0, bold, { bold: {} })
  if (text) value.insert(bold.length, text, {})
  return block('paragraph', [value])
}

const heading = text => block('heading', [new Y.XmlText(text)], { level: 2 })
const bullet = (label, text) => block('listItem', [paragraph(text, label)])
const task = (text, checked = false) => block('taskItem', [paragraph(text)], { checked })

export const examples = [
  ['weekly', '产品设计周报', () => [
    block('blockquote', [paragraph('优化新用户的第一次使用体验，完成设计系统 2.0 的核心组件。', '💡  本周重点　')]),
    heading('本周进展'),
    block('bulletList', [
      bullet('新手引导', '　将注册流程从 5 步精简到 3 步，增加可跳过的功能引导。'),
      bullet('设计系统', '　完成按钮、输入框和弹窗组件的规范，补充深色模式示例。'),
      bullet('用户访谈', '　访谈了 6 位新用户，整理出 3 个影响首次创作的关键问题。'),
    ]),
    heading('下周计划'),
    block('taskList', [
      task('与研发对齐新版引导流程的交互细节', true),
      task('邀请 5 位新用户进行可用性测试'),
      task('发布设计系统 2.0 试用版，收集团队反馈'),
    ]),
    heading('待讨论'),
    paragraph('首次进入工作台时，用户更希望看到一篇示例文档，还是直接从空白页开始？'),
  ]],
  ['guide', '设计系统 2.0', () => [
    heading('组件规范'), paragraph('为每个组件补齐默认、悬停、聚焦、禁用四种状态。'),
    heading('交付清单'), block('taskList', [task('按钮与输入框', true), task('对话框与浮层'), task('导航与菜单')]),
  ]],
  ['meeting', '团队会议纪要', () => [
    heading('本次议题'), paragraph('新手引导可用性测试与下一轮迭代安排。'),
    heading('行动项'), block('taskList', [task('确认测试时间与参与者名单'), task('同步原型链接')]),
  ]],
  ['notes', '用户访谈记录', () => [
    heading('访谈目标'), paragraph('了解用户如何从创建文档走到第一次分享。'),
    heading('问题清单'), block('bulletList', [bullet('', '你上次与同事协作编辑文档是什么时候？'), bullet('', '从哪里开始使用让你感到困惑？')]),
  ]],
  ['ideas', '灵感收集箱', () => [heading('值得尝试'), paragraph('在空行输入 /，可以插入不同类型的内容块。')]],
]

export function initialState(title, content = () => [paragraph()]) {
  const doc = new Y.Doc()
  doc.getMap('meta').set('title', title)
  doc.getXmlFragment('body').insert(0, content())
  const state = Buffer.from(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  return state
}
