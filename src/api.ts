import type { Demo } from './demo-store'
import type { User } from './editor'

export type Account = User & { login: string }
export type Role = 'owner' | 'editor' | 'commenter' | 'viewer'
export type Member = Account & { role: Role; linked: number }
export type Notice = { id: string; seen: number; name: string; color: string; doc: string; title: string; target: string; kind: string; created: string }
export const roles = { owner: '所有者', editor: '可编辑', commenter: '可评论', viewer: '仅查看' }
export const canWrite = (role: Role) => role === 'owner' || role === 'editor'
export const colors = ['#5266df', '#12877e', '#a056cd', '#d76c37', '#b64d81', '#387fbb']

export let demo: Demo | undefined
export function useDemo(adapter: Demo) { demo = adapter }

export let cloudFile = ''
export function useCloudFile(id: string) { cloudFile = id }
export function endpoint(url: string) {
  if (demo) return demo.imageURL(url)
  if (!cloudFile) return url
  if (url.startsWith('/api/images')) return '/api/blocks/documents/' + cloudFile + url.slice(4)
  return url.replace('/api/documents/', '/api/blocks/documents/')
}
let identity = ''
export function setIdentity(id: string) { identity = id }
export async function request(url: string, init: RequestInit = {}) {
  if (demo) return demo.request(url, init)
  const headers = new Headers(init.headers)
  if (identity) headers.set(cloudFile ? 'X-Owl-User' : 'X-Owl-Account', identity)
  const response = await fetch(endpoint(url), { ...init, headers })
  if (identity && response.status === 401) window.dispatchEvent(new Event('signed-out'))
  return response
}
export async function api<T = any>(url: string, data?: unknown): Promise<T> {
  const res = await request('/api/' + url, data === undefined ? {} :
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const result = await res.json()
  if (!res.ok) throw Error(result.error || '操作失败，请重试')
  return result
}
export const message = (e: unknown) => e instanceof Error && !(e instanceof TypeError) ? e.message : '连接失败，请稍后重试'
