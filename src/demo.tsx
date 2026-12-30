import { createRoot } from 'react-dom/client'
import { App } from './main'
import { useDemo } from './api'
import { Demo } from './demo-store'
import './demo.css'

const root = createRoot(document.getElementById('root')!)
async function start() {
  const demo = await Demo.open()
  useDemo(demo)
  root.render(<App user={demo.user} legacy={false} update={() => {}} />)
}
start().catch(() =>
  root.render(
    <main className="empty">
      <h2>无法打开本地体验</h2>
      <p>请允许浏览器使用本地存储和 IndexedDB，然后刷新页面。</p>
      <button onClick={() => location.reload()}>重新加载</button>
    </main>,
  ),
)
