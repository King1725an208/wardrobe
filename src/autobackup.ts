import { useSyncExternalStore } from 'react'
import { useStore } from './store'
import { cloudBackup, getBackupCode } from './cloud'
import { currentMemberId, ownerOf } from './members'

/** 改动后等一会儿再备份，连续录多件只传一次 */
const DELAY_MS = 15_000
const AT_KEY = 'autoBackupAt'
const ERR_KEY = 'autoBackupErr'
const DIRTY_KEY = 'autoBackupDirty' // 有改动还没备份（App 被关掉，下次打开补上）
const CLEARED_KEY = 'wardrobeCleared' // 清空本机后待恢复：期间自动备份一律不跑，免得把云端当删除同步

/** 清空本机衣柜后调用：暂停自动备份直到一次成功的云备份/云恢复 */
export function markCleared(): void {
  localStorage.setItem(CLEARED_KEY, '1')
}

/** 云恢复成功后调用：恢复自动备份 */
export function clearCleared(): void {
  localStorage.removeItem(CLEARED_KEY)
}

type Status = { at: number; error: string }
const listeners = new Set<() => void>()
const read = (): Status => ({ at: Number(localStorage.getItem(AT_KEY)) || 0, error: localStorage.getItem(ERR_KEY) ?? '' })
let status = read()

/** 记一次云备份结果（自动/手动都算），error 为空 = 成功；
 *  keepPause=true 用于清空前已起飞的自动备份：它落地时不得解除清空后的暂停 */
export function markBackup(error = '', keepPause = false): void {
  if (error) localStorage.setItem(ERR_KEY, error)
  else {
    localStorage.setItem(AT_KEY, String(Date.now()))
    localStorage.removeItem(ERR_KEY)
    localStorage.removeItem(DIRTY_KEY)
    if (!keepPause) localStorage.removeItem(CLEARED_KEY) // 一次成功备份说明云端已和本机对齐
  }
  status = read()
  listeners.forEach((l) => l())
}

export function useBackupStatus(): Status {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => status,
  )
}

let timer: ReturnType<typeof setTimeout> | undefined
let running = false
let again = false

async function run(): Promise<void> {
  timer = undefined
  if (running) {
    again = true
    return
  }
  const { items, outfits, settings } = useStore.getState()
  if (settings.autoBackup === false || !settings.doubaoApiKey) return // 没开或没口令：只在本机，不打扰
  if (!items.length && !outfits.length) return // 本机是空的不自动备份，免得把云端清空
  if (localStorage.getItem(CLEARED_KEY)) return // 清空后还没恢复：任何保存都不是「删除云端」的意思
  running = true
  try {
    // 只自动备份当前成员的衣柜（成员分桶，互不干扰）
    const mid = currentMemberId(settings)
    const mItems = items.filter((i) => ownerOf(i) === mid)
    const mOutfits = outfits.filter((o) => ownerOf(o) === mid)
    if (!mItems.length && !mOutfits.length) return
    const r = await cloudBackup(mItems, mOutfits, settings, getBackupCode(), mid, () => {}, { safeRemove: true })
    // 备份飞行中可能发生了「清空本机」：此时即使成功也不能解除暂停
    markBackup(r.failed ? `${r.failed} 件没传上去（${r.error}）` : '', localStorage.getItem(CLEARED_KEY) === '1')
  } catch (e) {
    markBackup(e instanceof Error ? e.message : '自动备份失败')
  } finally {
    running = false
    if (again) {
      again = false
      schedule()
    }
  }
}

function schedule(): void {
  localStorage.setItem(DIRTY_KEY, '1')
  clearTimeout(timer)
  timer = setTimeout(() => void run(), DELAY_MS)
}

/** 启动时调用一次：衣服/穿搭有改动就排一次增量云备份；切到后台时立刻传（手机切走后 App 可能被杀） */
export function startAutoBackup(): void {
  useStore.subscribe((s, prev) => {
    if (!s.loaded) return
    if (!prev.loaded) {
      if (localStorage.getItem(DIRTY_KEY)) schedule()
      return
    }
    if (s.items !== prev.items || s.outfits !== prev.outfits || s.settings.members !== prev.settings.members) schedule()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) {
      clearTimeout(timer)
      void run()
    }
  })
}

/** 向浏览器申请「持久存储」：不会因空间紧张/久不打开被自动清理（降低风险，不是绝对保证） */
export async function ensurePersisted(ask = true): Promise<boolean | undefined> {
  const st = navigator.storage
  if (!st?.persisted) return undefined
  try {
    if (await st.persisted()) return true
    return ask && st.persist ? await st.persist() : false
  } catch {
    return undefined
  }
}
