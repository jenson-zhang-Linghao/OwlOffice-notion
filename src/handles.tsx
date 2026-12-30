import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { ArrowDown, ArrowUp, GripVertical, IndentDecrease, IndentIncrease, Plus } from 'lucide-react'
import { bindingFor } from './binding'
import { actionDrop, subtree, type Action, type Drop } from './tree'
import type { Menu } from './blocks'

const actions = [
  ['up', '上移', ArrowUp, '⌥ ⇧ ↑'],
  ['down', '下移', ArrowDown, '⌥ ⇧ ↓'],
  ['indent', '嵌套到上一块', IndentIncrease, 'Tab'],
  ['outdent', '减少嵌套', IndentDecrease, '⇧ Tab'],
] as const
type Drag = { id: string; x: number; y: number; pointer: number; active: boolean }
type Indicator = Drop & { left: number; top: number; width: number; height: number }
type Popup = { id: string; left: number; top: number }

function blocks(root: HTMLElement) {
  return Array.from(root.children).filter((el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.blockid)
}

function hit(root: HTMLElement, y: number) {
  const items = blocks(root)
  let lo = 0, hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].getBoundingClientRect().bottom < y) lo = mid + 1
    else hi = mid
  }
  const below = items[lo], above = items[lo - 1]
  if (!above) return below
  if (!below) return above
  return y - above.getBoundingClientRect().bottom < below.getBoundingClientRect().top - y ? above : below
}

function destination(editor: Editor, id: string, x: number, y: number): Indicator | undefined {
  const root = editor.view.dom
  const bounds = root.getBoundingClientRect()
  const viewport = root.closest('.scroll')!.getBoundingClientRect()
  if (x < bounds.left - 68 || x > bounds.right + 30 || y < Math.max(viewport.top, bounds.top - 36) || y > viewport.bottom) return
  const el = hit(root, y)
  const target = el?.dataset.blockid
  if (!target) return
  const rows = bindingFor(editor).tree.rows()
  if (subtree(rows, id).some(r => r.id === target)) return
  const box = el.getBoundingClientRect()
  const edge = Math.max(6, box.height * .28)
  const side = y < box.top + edge ? 'before' : y >= box.bottom - edge ? 'after' : 'inside'
  const last = subtree(rows, target).at(-1)
  const end = last && blocks(root).find(n => n.dataset.blockid === last.id)
  const bottom = end?.getBoundingClientRect().bottom ?? box.bottom
  return {
    target, side, left: box.left - 3, width: box.width + 6,
    top: side === 'after' ? bottom + 3 : box.top - 4, height: side === 'inside' ? box.height + 8 : 3,
  }
}

export function BlockHandles({ editor, open }: { editor: Editor; open: (menu: Menu) => void }) {
  const root = editor.view.dom
  const [hover, setHover] = useState<string>()
  const [popup, setPopup] = useState<Popup>()
  const [dragging, setDragging] = useState(false)
  const [indicator, setIndicator] = useState<Indicator>()
  const [announcement, announce] = useState('')
  const drag = useRef<Drag | undefined>(undefined)
  const binding = bindingFor(editor)
  const [small, setSmall] = useState(innerWidth <= 620)
  const current = editor.state.selection.$from.node(1)?.attrs.blockId
  const id = popup?.id ?? drag.current?.id ?? (small ? current : hover)
  const el = id && blocks(root).find(b => b.dataset.blockid === id)
  const show = (id: string, rect: DOMRect) => setPopup({
    id, top: Math.max(8, Math.min(rect.bottom + 4, innerHeight - 186)),
    left: Math.max(8, Math.min(rect.left, innerWidth - 230)),
  })

  useEffect(() => {
    const scroll = root.closest('.scroll')!
    let frame = 0
    function cancel() {
      cancelAnimationFrame(frame)
      drag.current = undefined
      setIndicator(undefined)
      setDragging(false)
      setPopup(undefined)
      document.body.classList.remove('moving-block')
    }
    function tick() {
      const state = drag.current
      if (!state?.active) return
      const box = scroll.getBoundingClientRect()
      const delta = state.y < box.top + 42 ? -12 : state.y > box.bottom - 42 ? 12 : 0
      if (delta) {
        scroll.scrollTop += delta
        setIndicator(destination(editor, state.id, state.x, state.y))
        frame = requestAnimationFrame(tick)
      }
    }
    function move(event: PointerEvent) {
      const state = drag.current
      const x = event.clientX, y = event.clientY
      if (state) {
        if (state.pointer !== event.pointerId) return
        if (!state.active && Math.hypot(x - state.x, y - state.y) < 5) return
        event.preventDefault()
        state.active = true
        state.x = x
        state.y = y
        setDragging(true)
        document.body.classList.add('moving-block')
        setIndicator(destination(editor, state.id, x, y))
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(tick)
        return
      }
      if (event.pointerType === 'touch' || (event.target as HTMLElement).closest('.block-handles, .popup')) return
      const r = root.getBoundingClientRect()
      if (x >= r.left - 64 && x <= r.right && y >= r.top && y >= scroll.getBoundingClientRect().top) {
        const el = hit(root, y)
        if (el && y <= el.getBoundingClientRect().bottom + 14) return setHover(el.dataset.blockid)
      }
      setHover(undefined)
    }
    function release(event: PointerEvent) {
      const state = drag.current
      if (!state || state.pointer !== event.pointerId) return
      cancel()
      if (!state.active) {
        const handle = root.closest('.body')!.querySelector('.grip')
        if (handle) show(state.id, handle.getBoundingClientRect())
        return
      }
      const drop = destination(editor, state.id, event.clientX, event.clientY)
      const moved = drop && binding.move(state.id, drop)
      announce(moved ? '已移动内容块' : '位置未改变')
      setHover(undefined)
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel() }
    const outside = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.move-menu')) setPopup(undefined) }
    const resize = () => { setSmall(innerWidth <= 620); cancel() }
    const onScroll = () => { if (!drag.current) { setPopup(undefined); setHover(undefined) } }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', resize)
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', outside, true)
    scroll.addEventListener('scroll', onScroll)
    return () => {
      cancelAnimationFrame(frame)
      document.body.classList.remove('moving-block')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', resize)
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', outside, true)
      scroll.removeEventListener('scroll', onScroll)
    }
  }, [editor, root, binding])

  function act(action: Action) {
    setPopup(undefined)
    if (id && binding.action(id, action)) announce('已调整内容块')
    setHover(undefined)
  }
  if (!el) return null
  const rows = binding.tree.rows()
  return <>
    <div className={'block-handles' + (dragging ? ' dragging' : '')}
      style={{ top: el.offsetTop + (el.offsetHeight < 20 ? -12 : 1), left: el.offsetLeft }}
      onMouseDown={ev => ev.preventDefault()}>
      <button className="add-block" title="在下方插入块" onClick={ev => {
        const box = ev.currentTarget.getBoundingClientRect()
        const pos = editor.view.posAtDOM(root, [...root.children].indexOf(el) + 1)
        open({ x: box.left, y: box.bottom, insert: pos })
      }}><Plus /></button>
      <button className="grip" title="拖动排序，点击调整层级" aria-label="移动内容块" aria-haspopup="menu"
        onPointerDown={ev => {
          if (ev.button !== 0 || !ev.isPrimary || editor.view.composing) return
          ev.preventDefault()
          ev.currentTarget.setPointerCapture(ev.pointerId)
          drag.current = { id, x: ev.clientX, y: ev.clientY, pointer: ev.pointerId, active: false }
        }} onClick={ev => { if (ev.detail === 0) show(id, ev.currentTarget.getBoundingClientRect()) }}>
        <GripVertical />
      </button>
    </div>
    {popup && <div className="popup move-menu" role="menu" style={{ left: popup.left, top: popup.top }} onMouseDown={ev => ev.preventDefault()}>
      {actions.map(([action, label, Icon, shortcut]) => <button role="menuitem" key={action}
        disabled={!actionDrop(rows, popup.id, action)} onClick={() => act(action)}>
        <Icon />{label}<small className="end">{shortcut}</small>
      </button>)}
    </div>}
    {dragging && <div className="move-source" style={{ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }}/>}
    {indicator && <div className={'move-indicator ' + indicator.side}
      style={{ top: indicator.top, left: indicator.left, width: indicator.width, height: indicator.height }}>
      <span>{indicator.side === 'inside' ? '嵌套为子块' : indicator.side === 'before' ? '移到前面' : '移到后面'}</span>
    </div>}
    <span className="sr-only" aria-live="polite">{announcement}</span>
  </>
}
