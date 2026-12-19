import { DEFAULT_MEMBER_ID, type Member, type OutfitRecord, type Settings, type WardrobeItem } from './types'
import { DEFAULT_AI_PROXY } from './ai'
import { itemToJson, jsonToItem, jsonToOutfit, outfitToJson } from './backup'
import { ownerOf } from './members'

/** 云备份走和 AI 同一个火山函数：把中转地址的 /api/plan/v3 换成 /api/backup */
export function cloudBase(s: Settings): string {
  const base = (s.aiProxyUrl || DEFAULT_AI_PROXY).trim().replace(/\/$/, '')
  if (!base.endsWith('/api/plan/v3')) throw new Error('当前中转地址不支持云备份（需为火山函数网关地址）')
  return base.slice(0, -'/api/plan/v3'.length) + '/api/backup'
}

const CODE_KEY = 'backupCode'
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 去掉易混的 I O 0 1

/** 取件码：本机生成一次后固定；换手机时在新机输入旧机的码即可恢复 */
export function getBackupCode(): string {
  let c = localStorage.getItem(CODE_KEY) ?? ''
  if (!/^[A-Za-z0-9]{4,32}$/.test(c)) {
    const buf = new Uint8Array(8)
    crypto.getRandomValues(buf)
    c = Array.from(buf, (b) => ALPHABET[b % ALPHABET.length]).join('')
    localStorage.setItem(CODE_KEY, c)
  }
  return c
}

export function setBackupCode(code: string): string {
  const c = code.trim().toUpperCase()
  if (!/^[A-Za-z0-9]{4,32}$/.test(c)) throw new Error('取件码只能是 4～32 位字母数字')
  localStorage.setItem(CODE_KEY, c)
  return c
}

async function sha16(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
}

const TIMEOUT_MS = 120_000
const RETRIES = 2

class CloudError extends Error {
  retry: boolean
  constructor(message: string, retry: boolean) {
    super(message)
    this.retry = retry
  }
}

/** 单次请求（含读完响应体）超时即中止，不再无限转圈 */
async function callOnce(s: Settings, url: string, init: RequestInit): Promise<unknown> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    let resp: Response
    try {
      resp = await fetch(url, {
        ...init,
        signal: ac.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.doubaoApiKey ?? ''}`, ...(init.headers ?? {}) },
      })
    } catch {
      throw new CloudError(ac.signal.aborted ? '网络太慢，请求超时' : '无法连接中转服务，请检查网络', true)
    }
    let body: unknown = null
    try {
      body = await resp.json()
    } catch {
      if (ac.signal.aborted) throw new CloudError('网络太慢，请求超时', true)
    }
    if (!resp.ok) {
      const e = (body as { error?: { message?: string } | string } | null)?.error
      const msg = (typeof e === 'string' ? e : e?.message) || ''
      if (resp.status === 401) throw new CloudError(msg || '口令不对，请检查设置页「口令 / API Key」', false)
      if (resp.status === 404 && !msg) throw new CloudError('中转服务还没更新到支持云备份的版本', false)
      throw new CloudError(msg || `云端返回 ${resp.status}`, resp.status >= 500)
    }
    return body
  } finally {
    clearTimeout(timer)
  }
}

/** 网络错误/超时/5xx 自动重试 2 次 */
async function call(s: Settings, url: string, init: RequestInit = {}): Promise<unknown> {
  for (let i = 0; ; i++) {
    try {
      return await callOnce(s, url, init)
    } catch (e) {
      if (!(e instanceof CloudError && e.retry) || i >= RETRIES) throw e
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)))
    }
  }
}

export type Progress = (done: number, total: number, label: string) => void

async function pool<T>(list: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0
  const workers = Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) {
      const x = list[i++]
      await fn(x)
    }
  })
  await Promise.all(workers)
}

/** 穿搭记录和衣服存在同一目录，用前缀区分（id 是 UUID，不含下划线，不会和衣服撞） */
const OUTFIT_PREFIX = 'outfit_'

type Entry = { key: string; toJson: () => Promise<unknown> }

export type BackupResult = {
  uploaded: number
  skipped: number
  removed: number
  failed: number
  cloudNewer: number
  error: string
  items: number
  outfits: number
}

type BackupOptions = { safeRemove?: boolean; skipMeta?: boolean; preserveKeys?: Set<string> }

const MEMBER_PREFIX = 'm_'
// 成员分桶：都在同一个取件码目录里，非默认成员的条目 key 加前缀。
// 分隔符只能用单个下划线：云端按 '__' 切分「条目id__hash」，前缀里再出现 '__' 会把 hash 切错导致备份失败；
// id 部分（m_+成员id+_+条目id）最长约 54 字符，仍在服务端 64 字符上限内。
const keyOf = (memberId: string, key: string): string => (memberId === DEFAULT_MEMBER_ID ? key : `${MEMBER_PREFIX}${memberId}_${key}`)
/** 远端条目是否属于这个成员的桶：默认成员=无前缀条目（旧备份都在这），其他成员=带自己前缀的。
 *  新前缀是 `m_<id>_`，旧版（未上线过数据）是 `m_<id>__`，两者都以 `m_<id>_` 开头，天然兼容。 */
const inScope = (memberId: string, key: string): boolean =>
  memberId === DEFAULT_MEMBER_ID ? !key.startsWith(MEMBER_PREFIX) : key.startsWith(`${MEMBER_PREFIX}${memberId}_`)
/** 从远端 key 还原本机条目 id（衣服=UUID、穿搭=outfit_<id>）：去掉成员前缀及其后的下划线分隔符 */
const bareIdOf = (memberId: string, remoteId: string): string =>
  memberId === DEFAULT_MEMBER_ID || !remoteId.startsWith(`${MEMBER_PREFIX}${memberId}`)
    ? remoteId
    : remoteId.slice(`${MEMBER_PREFIX}${memberId}`.length).replace(/^_+/, '')

/** 本机记住每件「上次备份的 hash + 修订号」，内容没变的整件跳过序列化和上传 */
type HashMap = Record<string, { h: string; r: number }>
const hashKey = (space: string) => `cloudHash_${space}`
function loadHashes(space: string): HashMap {
  try {
    return JSON.parse(localStorage.getItem(hashKey(space)) ?? '{}') as HashMap
  } catch {
    return {}
  }
}
function saveHashes(space: string, m: HashMap): void {
  try {
    localStorage.setItem(hashKey(space), JSON.stringify(m))
  } catch {
    /* 满了就放弃缓存，下次全量比对 */
  }
}
/** 清空本机数据时把增量缓存也清掉（衣服重新恢复后要重新比对） */
export function dropHashCache(): void {
  for (const k of Object.keys(localStorage)) if (k.startsWith('cloudHash_')) localStorage.removeItem(k)
}

type JsonEntry = Entry & { rev: number }

/** 一键云备份（衣服 + 穿搭记录，备份指定成员）：逐件「转文本 → 算 hash → 上传 → 释放」，内存只占一件 */
export async function cloudBackup(
  items: WardrobeItem[],
  outfits: OutfitRecord[],
  s: Settings,
  code: string,
  memberId: string,
  onProgress: Progress,
  opts: BackupOptions = {},
): Promise<BackupResult> {
  const base = `${cloudBase(s)}/${code}`
  const remote = (await call(s, base)) as { items: { id: string; hash: string }[] }
  const remoteHash = new Map(remote.items.map((r) => [r.id, r.hash]))
  const cached = loadHashes(memberId)
  const entries: JsonEntry[] = [
    ...items.map((it) => ({ key: keyOf(memberId, it.id), rev: it.updatedAt ?? it.createdAt, toJson: () => itemToJson(it) })),
    ...outfits.map((o) => ({ key: keyOf(memberId, OUTFIT_PREFIX + o.id), rev: o.updatedAt ?? o.createdAt, toJson: () => outfitToJson(o) })),
  ]

  let done = 0
  let uploaded = 0
  let skipped = 0
  let failed = 0
  let cloudNewer = 0
  let error = ''
  onProgress(0, entries.length, '正在备份…')
  // 单件失败（重试后仍不行）跳过继续传其他件，最后汇报；下次备份会自动补传
  await pool(entries, 2, async (en) => {
    try {
      const c = cached[en.key]
      // 修订号没变且云端就是上次那份：直接跳过，连 JSON 都不用生成
      if (c && c.r === en.rev && remoteHash.get(en.key) === c.h) {
        skipped++
      } else {
        const body = JSON.stringify(await en.toJson())
        const hash = await sha16(body)
        const remoteVersion = remoteHash.get(en.key)
        let newerOnCloud = !!(c && c.h === remoteVersion && en.rev < c.r)
        if (newerOnCloud) cloudNewer++
        if (remoteVersion !== hash) {
          if (!newerOnCloud && remoteHash.has(en.key) && (!c || c.h !== remoteVersion)) {
            const raw = await call(s, `${base}/items/${en.key}__${remoteVersion}`) as {
              updatedAt?: number
              createdAt?: number
            }
            const remoteRev = raw.updatedAt ?? raw.createdAt ?? 0
            if (remoteRev > en.rev) {
              newerOnCloud = true
              cloudNewer++
            }
          }
          if (!newerOnCloud) {
            await call(s, `${base}/items/${en.key}__${hash}`, { method: 'PUT', body })
            uploaded++
          }
        } else if (!newerOnCloud) {
          skipped++
        }
        if (!newerOnCloud) {
          cached[en.key] = { h: hash, r: en.rev }
        }
      }
    } catch (e) {
      failed++
      error = e instanceof Error ? e.message : String(e)
    }
    done++
    onProgress(done, entries.length, '正在备份…')
  })
  saveHashes(memberId, cached)

  // 成员名单放取件码根目录，全家共享一份
  if (!opts.skipMeta && s.members?.length) {
    try {
      const body = JSON.stringify({ members: s.members })
      const hash = await sha16(body)
      await call(s, `${base}/items/meta_members__${hash}`, { method: 'PUT', body })
    } catch {
      /* 名单传失败不阻塞衣服备份 */
    }
  }

  const localKeys = new Set(entries.map((en) => en.key))
  let stale = remote.items.filter(
    (r) =>
      !r.id.startsWith('meta_') && // 成员名单永不当多余删
      inScope(memberId, r.id) &&
      !localKeys.has(r.id) &&
      !opts.preserveKeys?.has(bareIdOf(memberId, r.id)) &&
      // 只有缓存里确认是本机传过/恢复过的才删，防止把别人（或同一成员的另一台没恢复过的设备）
      // 云端的记录当成"本机已删"误删；代价是缓存丢失后云端可能残留，恢复回来再删一遍就会清掉
      r.id in cached,
  )
  // 自动备份不做大批量删除：万一本机数据被系统清掉了，不能顺手把云端也清空
  if (opts.safeRemove && stale.length > 3 && stale.length > remote.items.length / 5) stale = []
  let removed = 0
  await pool(stale, 2, async (r) => {
    try {
      await call(s, `${base}/items/${r.id}`, { method: 'DELETE' })
      delete cached[r.id]
      removed++
    } catch (e) {
      failed++
      error = e instanceof Error ? e.message : String(e)
    }
  })
  saveHashes(memberId, cached)
  return {
    uploaded,
    skipped,
    removed,
    failed,
    cloudNewer,
    error,
    items: items.length,
    outfits: outfits.length,
  }
}

export async function cloudBackupFamily(
  items: WardrobeItem[],
  outfits: OutfitRecord[],
  s: Settings,
  code: string,
  onProgress: Progress,
  opts: { safeRemove?: boolean } = {},
): Promise<BackupResult & { movedRemoved: number }> {
  const owners = [...new Set([...items, ...outfits].map(ownerOf))]
  const result: BackupResult & { movedRemoved: number } = {
    uploaded: 0,
    skipped: 0,
    removed: 0,
    failed: 0,
    cloudNewer: 0,
    error: '',
    items: 0,
    outfits: 0,
    movedRemoved: 0,
  }
  const localOwner = new Map<string, string>()
  const localRevs = new Map<string, number>()
  items.forEach((item) => {
    localOwner.set(item.id, ownerOf(item))
    localRevs.set(item.id, item.updatedAt ?? item.createdAt)
  })
  outfits.forEach((outfit) => {
    const key = `${OUTFIT_PREFIX}${outfit.id}`
    localOwner.set(key, ownerOf(outfit))
    localRevs.set(key, outfit.updatedAt ?? outfit.createdAt)
  })
  let done = 0
  const total = items.length + outfits.length
  for (const [index, owner] of owners.entries()) {
    const ownerItems = items.filter((item) => ownerOf(item) === owner)
    const ownerOutfits = outfits.filter((outfit) => ownerOf(outfit) === owner)
    let r: BackupResult
    try {
      r = await cloudBackup(
        ownerItems,
        ownerOutfits,
        s,
        code,
        owner,
        (current, _ownerTotal, label) => onProgress(done + current, total, label),
        {
          ...opts,
          skipMeta: index > 0,
          preserveKeys: new Set([...localOwner.entries()].filter(([, localOwnerId]) => localOwnerId !== owner).map(([key]) => key)),
        },
      )
    } catch (e) {
      result.items += ownerItems.length
      result.outfits += ownerOutfits.length
      result.failed += ownerItems.length + ownerOutfits.length
      result.error = e instanceof Error ? e.message : String(e)
      done += ownerItems.length + ownerOutfits.length
      onProgress(done, total, '正在备份…')
      continue
    }
    done += ownerItems.length + ownerOutfits.length
    result.uploaded += r.uploaded
    result.skipped += r.skipped
    result.removed += r.removed
    result.failed += r.failed
    result.cloudNewer += r.cloudNewer
    result.items += r.items
    result.outfits += r.outfits
    if (r.error) result.error = r.error
  }

  const base = `${cloudBase(s)}/${code}`
  let remote: { items: { id: string; hash: string }[] }
  try {
    remote = await call(s, base) as { items: { id: string; hash: string }[] }
  } catch (e) {
    result.failed++
    result.error = e instanceof Error ? e.message : String(e)
    return result
  }

  const remoteIds = new Set(remote.items.map((item) => item.id))
  for (const entry of remote.items) {
    if (entry.id.startsWith('meta_')) continue
    const match = /^m_([^_]+)_+(.+)$/.exec(entry.id)
    const bucket = match?.[1] ?? DEFAULT_MEMBER_ID
    const bare = match?.[2] ?? entry.id
    const owner = localOwner.get(bare)
    if (owner === undefined || owner === bucket || !remoteIds.has(keyOf(owner, bare))) continue
    try {
      const raw = await call(s, `${base}/items/${entry.id}__${entry.hash}`) as {
        updatedAt?: number
        createdAt?: number
      }
      const remoteRev = raw.updatedAt ?? raw.createdAt ?? 0
      if ((localRevs.get(bare) ?? 0) < remoteRev) {
        result.cloudNewer++
        continue
      }
      await call(s, `${base}/items/${entry.id}`, { method: 'DELETE' })
      const cached = loadHashes(bucket)
      delete cached[entry.id]
      saveHashes(bucket, cached)
      result.movedRemoved++
    } catch (e) {
      result.failed++
      result.error = e instanceof Error ? e.message : String(e)
    }
  }
  return result
}

/** 恢复前先摸个底：云端这个成员有多少条、本机有多少条已同步 */
export async function cloudPeek(s: Settings, code: string, memberId: string, localKeys: Set<string>): Promise<{ remote: number; synced: number }> {
  const remote = (await call(s, `${cloudBase(s)}/${code}`)) as { items: { id: string; hash: string }[] }
  const cached = loadHashes(memberId)
  const entries = remote.items.filter((r) => !r.id.startsWith('meta_') && inScope(memberId, r.id))
  let synced = 0
  for (const r of entries) {
    const bareId = bareIdOf(memberId, r.id)
    if (localKeys.has(bareId) && cached[r.id]?.h === r.hash) synced++
  }
  return { remote: entries.length, synced }
}

/** 云恢复：按取件码逐件拉回，每件到手立刻交给回调写库（不在内存里攒）；老备份只有衣服也能恢复 */
export async function cloudRestore(
  s: Settings,
  code: string,
  memberId: string,
  localRevs: Map<string, number>,
  onItem: (item: WardrobeItem) => Promise<void>,
  onOutfit: (outfit: OutfitRecord) => Promise<void>,
  onProgress: Progress,
  onMembers?: (members: Member[]) => Promise<void>,
): Promise<{ total: number; items: number; outfits: number; failed: number; staleCopies: number; keptLocal: number; error: string }> {
  const base = `${cloudBase(s)}/${code}`
  const remote = (await call(s, base)) as { items: { id: string; hash: string }[] }
  const remoteIds = new Set(remote.items.map((item) => item.id))
  const meta = remote.items.filter((r) => r.id.startsWith('meta_'))
  const entries = remote.items.filter((r) => !r.id.startsWith('meta_') && inScope(memberId, r.id))
  if (!entries.length && !meta.length) throw new Error('这个取件码下还没有备份')
  const cached = loadHashes(memberId)
  const total = entries.length + meta.length
  let done = 0
  let items = 0
  let outfits = 0
  let failed = 0
  let staleCopies = 0
  let keptLocal = 0
  let error = ''
  onProgress(0, total, '正在恢复…')
  const handle = async (r: { id: string; hash: string }, isMeta = false) => {
    try {
      // 本机已有同 hash 的记录：跳过下载（衣服被本机删过的不跳，让它完整回来）
      const bareId = bareIdOf(memberId, r.id)
      if (!isMeta && localRevs.has(bareId) && cached[r.id]?.h === r.hash) {
        done++
        onProgress(done, total, '正在恢复…')
        return
      }
      const raw = await call(s, `${base}/items/${r.id}__${r.hash}`)
      let cacheEntry = !isMeta
      if (r.id.startsWith('meta_')) {
        const members = (raw as { members?: unknown } | null)?.members
        if (
          !Array.isArray(members) ||
          members.some((member) =>
            !member ||
            typeof member.id !== 'string' ||
            !member.id ||
            typeof member.name !== 'string' ||
            !member.name.trim(),
          )
        ) {
          throw new Error('成员备份数据不完整或已损坏')
        }
        if (onMembers) await onMembers(members as Member[])
      } else if (bareId.startsWith(OUTFIT_PREFIX)) {
        const outfit = await jsonToOutfit(raw)
        const owner = ownerOf(outfit)
        if (owner !== memberId && remoteIds.has(keyOf(owner, bareId))) {
          staleCopies++
          cacheEntry = false
        } else if ((localRevs.get(bareId) ?? 0) > (outfit.updatedAt ?? outfit.createdAt)) {
          keptLocal++
          cacheEntry = false
        } else {
          await onOutfit(outfit)
          outfits++
        }
      } else {
        const item = await jsonToItem(raw)
        const owner = ownerOf(item)
        if (owner !== memberId && remoteIds.has(keyOf(owner, bareId))) {
          staleCopies++
          cacheEntry = false
        } else if ((localRevs.get(bareId) ?? 0) > (item.updatedAt ?? item.createdAt)) {
          keptLocal++
          cacheEntry = false
        } else {
          await onItem(item)
          items++
        }
      }
      if (cacheEntry) cached[r.id] = { h: r.hash, r: 0 }
    } catch (e) {
      failed++
      error = e instanceof Error ? e.message : String(e)
    }
    done++
    onProgress(done, total, '正在恢复…')
  }
  await pool(meta, 2, (r) => handle(r, true))
  await pool(entries, 2, (r) => handle(r))
  saveHashes(memberId, cached)
  return { total, items, outfits, failed, staleCopies, keptLocal, error }
}
