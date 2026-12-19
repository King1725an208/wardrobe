import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useStore } from '../store'
import { importDemoData } from '../demo'
import { DEFAULT_MEMBER_ID, KEY_MASK, THEMES } from '../types'
import type { Member } from '../types'
import { DEFAULT_AI_PROXY } from '../ai'
import { exportItemsJson, parseItemsJson } from '../backup'
import { bulkPutItems, clearWardrobe, putOutfitRaw, saveOutfit } from '../db'
import { cloudBackupFamily, cloudPeek, cloudRestore, dropHashCache, getBackupCode, setBackupCode } from '../cloud'
import { clearCleared, ensurePersisted, markBackup, markCleared, useBackupStatus } from '../autobackup'
import { localDate } from '../date'
import { avatarOf, currentMemberId, memberColor, membersOf, ownerOf } from '../members'

// File System Access API（Chromium 桌面/新版 Edge 支持）：系统「另存为」对话框，可自选保存位置
interface SaveFileHandle {
  createWritable: () => Promise<{ write: (d: Blob) => Promise<void>; close: () => Promise<void> }>
}
type SaveFilePicker = (opts: {
  suggestedName?: string
  types?: { description?: string; accept: Record<string, string[]> }[]
}) => Promise<SaveFileHandle>

const clean = (v: string) => v.normalize('NFKC').trim()

const SWATCHES: Record<string, string[]> = {
  forest: ['#f4f6f0', '#7a9a7e', '#dfeadb', '#2f3a30'],
  cream: ['#f7f4ee', '#9db89a', '#fbe9e3', '#4a4238'],
  mint: ['#eef3f1', '#5f8f86', '#d6ebe3', '#2e3d3a'],
}

export default function SettingsPage() {
  const { settings, saveSettings, items, outfits, load } = useStore()
  const [demoMsg, setDemoMsg] = useState('')
  const [key, setKey] = useState(settings.doubaoApiKey ? KEY_MASK : '')
  const [cleared, setCleared] = useState(false)
  const [proxy, setProxy] = useState(settings.aiProxyUrl ?? DEFAULT_AI_PROXY)
  const [savedOpen, setSavedOpen] = useState(false)
  const [removeBg, setRemoveBg] = useState(settings.removeBg !== false)
  const [oftenDays, setOftenDays] = useState(settings.oftenDays ?? 90)
  const [oftenCount, setOftenCount] = useState(settings.oftenCount ?? 3)
  const [neverDays, setNeverDays] = useState(settings.neverDays ?? 365)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupMsg, setBackupMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState(getBackupCode)
  const [cloudMsg, setCloudMsg] = useState('')
  const [cloudBusy, setCloudBusy] = useState(false)
  const backup = useBackupStatus()
  const [clearArmed, setClearArmed] = useState(false)
  const [persisted, setPersisted] = useState<boolean | undefined>()
  const members = membersOf(settings)
  useEffect(() => {
    void ensurePersisted(false).then(setPersisted)
  }, [])

  const doCloudBackup = async () => {
    if (!items.length && !outfits.length) {
      setCloudMsg('⚠️ 本机是空的，没有可备份的内容')
      return
    }
    setCloudBusy(true)
    try {
      const c = setBackupCode(code)
      setCode(c)
      const r = await cloudBackupFamily(items, outfits, settings, c, (d, t, label) => setCloudMsg(`${label} ${d}/${t}`))
      let summary = `全家衣服 ${r.items} 件、穿搭 ${r.outfits} 条；上传 ${r.uploaded} 件，未改动跳过 ${r.skipped} 件`
      if (r.removed) summary += `，云端删除 ${r.removed} 件`
      if (r.movedRemoved) summary += `，清理旧副本 ${r.movedRemoved} 件`
      if (r.cloudNewer) summary += `；云端有 ${r.cloudNewer} 件比本机新，没有覆盖（点云恢复可拿回）`
      markBackup(r.failed ? `${r.failed} 件没传上去（${r.error}）` : '')
      setCloudMsg(
        r.failed
          ? `⚠️ 有 ${r.failed} 件没传上去（${r.error}），再点一次云备份会补传。${summary}`
          : `✅ 云备份完成：${summary}`,
      )
    } catch (err) {
      setCloudMsg(`⚠️ ${err instanceof Error ? err.message : '云备份失败'}`)
    } finally {
      setCloudBusy(false)
    }
  }

  const doCloudRestore = async () => {
    setCloudBusy(true)
    try {
      const c = setBackupCode(code)
      setCode(c)
      const mid = currentMemberId(settings)
      const localRevs = new Map<string, number>()
      items.forEach((item) => localRevs.set(item.id, item.updatedAt ?? item.createdAt))
      outfits.forEach((outfit) => localRevs.set(`outfit_${outfit.id}`, outfit.updatedAt ?? outfit.createdAt))
      const localKeys = new Set(localRevs.keys())
      const mName = members.find((m) => m.id === mid)?.name ?? '我'
      // 先告诉用户会动多少件再确认，防止误触
      let remoteCount = '?'
      let syncedCount = '?'
      try {
        const peek = await cloudPeek(settings, c, mid, localKeys)
        remoteCount = String(peek.remote)
        syncedCount = String(peek.synced)
      } catch {
        /* 摸底失败也能恢复，确认文案里不写件数 */
      }
      const counts = remoteCount === '?' ? '' : `云端「${mName}」共 ${remoteCount} 条（其中 ${syncedCount} 条本机已同步会跳过）。`
      if (!window.confirm(`用取件码「${c}」恢复？${counts}只动当前成员的衣服和穿搭，其他成员不受影响；同 id 且云端更新的版本会覆盖本机。`)) return
      const existing = new Set(items.map((i) => i.id))
      let added = 0
      let membersFromBackup: Member[] | undefined
      const r = await cloudRestore(
        settings,
        c,
        mid,
        localRevs,
        async (it) => {
          if (!existing.has(it.id)) added++
          await bulkPutItems([it])
        },
        async (outfit) => {
          await putOutfitRaw(outfit)
        },
        (d, t, label) => setCloudMsg(`${label} ${d}/${t}`),
        async (remoteMembers) => {
          membersFromBackup = remoteMembers
        },
      )
      await load()
      clearCleared() // 恢复成功：解除清空后的自动备份暂停
      if (membersFromBackup) {
        const merged = new Map(membersOf(useStore.getState().settings).map((member) => [member.id, member]))
        membersFromBackup.forEach((member) => merged.set(member.id, member))
        await saveSettings({ members: [...merged.values()] })
      }
      const got = `衣服 ${r.items} 件（新增 ${added} · 覆盖更新 ${r.items - added}）、穿搭 ${r.outfits} 条`
      const protectedSummary =
        `${r.keptLocal ? `，保留本机较新的 ${r.keptLocal} 件` : ''}` +
        `${r.staleCopies ? `，跳过其他成员的旧副本 ${r.staleCopies} 件` : ''}`
      setCloudMsg(
        r.failed
          ? `⚠️ 恢复了${got}${protectedSummary}，有 ${r.failed} 件没拿下来（${r.error}），再点一次云恢复即可补上`
          : `✅ 云恢复完成：${got}${protectedSummary}`,
      )
    } catch (err) {
      setCloudMsg(`⚠️ ${err instanceof Error ? err.message : '云恢复失败'}`)
    } finally {
      setCloudBusy(false)
    }
  }

  const doExport = async () => {
    const name = `电子衣柜备份-${localDate()}.json`
    // 先弹「另存为」对话框（趁点击手势还有效），选好位置再生成数据；不支持时退回普通下载
    let handle: SaveFileHandle | undefined
    const picker = (window as Window & { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
    if (picker) {
      try {
        handle = await picker.call(window, {
          suggestedName: name,
          types: [{ description: 'JSON 备份', accept: { 'application/json': ['.json'] } }],
        })
      } catch (err) {
        if ((err as Error).name === 'AbortError') return // 用户在对话框里点了取消
        // 其他异常（受限环境等）：退回普通下载
      }
    }
    setBackupBusy(true)
    try {
      const blob = new Blob([await exportItemsJson(items)], { type: 'application/json' })
      if (handle) {
        const w = await handle.createWritable()
        await w.write(blob)
        await w.close()
        setBackupMsg(`✅ 已导出 ${items.length} 件衣服`)
        return
      }
      // ② iOS 微信/手机浏览器：系统分享面板（可选「存储到文件」或发文件传输助手）
      const file = new File([blob], name, { type: 'application/json' })
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: '电子衣柜备份' })
          setBackupMsg(`✅ 已导出 ${items.length} 件衣服（分享菜单里选「存储到文件」即可保存）`)
        } catch (err) {
          if ((err as Error).name === 'AbortError') return // 用户取消了分享
          setBackupMsg('⚠️ 分享失败，请重试')
        }
        return
      }
      // ③ 普通下载（安卓浏览器）
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      a.click()
      URL.revokeObjectURL(url)
      setBackupMsg(`✅ 已导出 ${items.length} 件衣服（浏览器不支持选择位置，已存到默认下载目录）`)
    } catch {
      setBackupMsg('⚠️ 导出失败，请重试')
    } finally {
      setBackupBusy(false)
    }
  }

  const doImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = '' // 允许重复选择同一文件
    if (!f) return
    setBackupBusy(true)
    try {
      const list = await parseItemsJson(await f.text())
      const existing = new Set(items.map((i) => i.id))
      const added = list.filter((i) => !existing.has(i.id)).length
      await bulkPutItems(list)
      await load()
      setBackupMsg(`✅ 导入完成：共 ${list.length} 件（新增 ${added} · 覆盖更新 ${list.length - added}）`)
    } catch (err) {
      setBackupMsg(`⚠️ ${err instanceof Error ? err.message : '导入失败'}`)
    } finally {
      setBackupBusy(false)
    }
  }

  const save = () => {
    saveSettings({
      doubaoApiKey: key === KEY_MASK ? settings.doubaoApiKey : clean(key) || undefined,
      aiProxyUrl: proxy.trim() || undefined,
      removeBg,
      oftenDays,
      oftenCount,
      neverDays,
    })
    setSavedOpen(true)
  }

  const total = items.reduce((s, i) => s + (i.price ?? 0), 0)
  const addMember = () => {
    const name = window.prompt('成员名字')?.trim()
    if (!name) return
    void saveSettings({ members: [...members, { id: crypto.randomUUID().slice(0, 8), name }] })
  }
  const renameMember = (id: string, oldName: string) => {
    const name = window.prompt('成员名字', oldName)?.trim()
    if (!name) return
    void saveSettings({ members: members.map((member) => member.id === id ? { ...member, name } : member) })
  }
  const deleteMember = (id: string, name: string) => {
    if (items.some((item) => ownerOf(item) === id) || outfits.some((outfit) => ownerOf(outfit) === id)) {
      window.alert('先把 TA 的衣服移到别人那里再删除')
      return
    }
    if (!window.confirm(`确定删除成员「${name}」吗？`)) return
    const next = members.filter((member) => member.id !== id)
    void saveSettings({
      members: next,
      ...(currentMemberId(settings) === id ? { currentMember: DEFAULT_MEMBER_ID } : {}),
    })
  }

  return (
    <div className="page">
      <h1>设置</h1>
      <p className="muted">衣柜共 {items.length} 件{total > 0 ? `，总价值 ¥${total}` : ''}</p>

      <h2>外观风格</h2>
      <div className="theme-row">
        {THEMES.map((t) => (
          <button
            key={t.key}
            className={`theme-opt ${(settings.theme ?? 'forest') === t.key ? 'on' : ''}`}
            onClick={() => saveSettings({ theme: t.key })}
          >
            <span className="sw">
              {SWATCHES[t.key].map((c) => (
                <i key={c} style={{ background: c }} />
              ))}
            </span>
            {t.label}
          </button>
        ))}
      </div>
      <p className="muted">点一下立即生效</p>

      <h2>家庭成员</h2>
      <div className="member-settings-list">
        {members.map((member, index) => (
          <div className="member-settings-row" key={member.id} data-member-id={member.id}>
            <span className="member-avatar small" style={{ backgroundColor: memberColor(index) }}>
              {avatarOf(member)}
            </span>
            <b>{member.name}</b>
            <span className="muted">{items.filter((item) => ownerOf(item) === member.id).length} 件</span>
            <button className="muted member-text-button" onClick={() => renameMember(member.id, member.name)}>改名</button>
            {member.id !== DEFAULT_MEMBER_ID && (
              <button className="muted member-text-button" onClick={() => deleteMember(member.id, member.name)}>删除</button>
            )}
          </div>
        ))}
        <button className="muted member-text-button member-add-inline" onClick={addMember}>＋ 加成员</button>
      </div>

      <h2>AI 识别（豆包视觉）</h2>
      <label>口令 / API Key</label>
      <input
        type="password"
        value={key}
        onFocus={() => { if (key === KEY_MASK) setKey('') }}
        onBlur={() => { if (!cleared && key === '' && settings.doubaoApiKey) setKey(KEY_MASK) }}
        onChange={(e) => {
          setKey(e.target.value)
          if (e.target.value) setCleared(false)
        }}
        placeholder="留空则关闭 AI 预填和云备份"
      />
      {key === KEY_MASK && <p className="muted">已保存（脱敏显示），点进去直接输入新口令即可替换</p>}
      {settings.doubaoApiKey && (
        <button
          type="button"
          className="muted"
          style={{ fontSize: '0.8rem', padding: 0 }}
          onClick={() => {
            if (!window.confirm('清除已保存的口令？AI 识别和云备份会停用')) return
            setKey('')
            setCleared(true)
          }}
        >
          清除口令
        </button>
      )}
      <p className="muted">走内置火山网关时填函数里设的口令（APP_TOKEN），AI 和云备份共用；自建直连中转时填方舟 API Key。</p>
      <p className="muted">识图模型：seed-2.1-lite（结果不合格时用 deepseek-v4.1-flash 重试一次）；去背景：seedream-5.0-flash。</p>
      <label className="row">
        <input type="checkbox" checked={removeBg} onChange={(e) => setRemoveBg(e.target.checked)} />
        录入时自动去背景（Seedream，每张约 1 分钟；失败用原图）
      </label>
      <label>AI 中转地址（已内置火山 API 网关，一般无需修改）</label>
      <input
        type="password"
        value={proxy}
        onChange={(e) => setProxy(e.target.value)}
        placeholder="内置默认：火山 API 网关"
      />
      <p className="muted">密码式隐藏显示。默认走内置火山 API 网关（国内手机/电脑直连，无需部署）；清空后保存也会回到内置默认。自建过 FastAPI/Worker 中转可换成 http://电脑IP:8787 等地址。</p>

      <h2>常穿度规则</h2>
      <label>近 N 天穿够次数算「经常」</label>
      <div className="row">
        <input type="number" value={oftenDays} onChange={(e) => setOftenDays(Number(e.target.value))} />
        <span>天内 ≥</span>
        <input type="number" value={oftenCount} onChange={(e) => setOftenCount(Number(e.target.value))} />
        <span>次</span>
      </div>
      <label>超过 N 天没穿算「从不」</label>
      <div className="row">
        <input type="number" value={neverDays} onChange={(e) => setNeverDays(Number(e.target.value))} />
        <span>天</span>
      </div>

      <button className="primary" onClick={save}>保存设置</button>

      <h2>数据备份</h2>
      <label>取件码（换手机时在新手机输入这个码即可恢复）</label>
      <input
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        placeholder="4～32 位字母数字"
        autoCapitalize="characters"
        style={{ letterSpacing: 2, fontWeight: 600 }}
      />
      <div className="row">
        <button className="photo-btn" style={{ aspectRatio: 'auto', padding: 12, flex: 1 }} onClick={doCloudBackup} disabled={cloudBusy}>
          ☁️ 云备份
        </button>
        <button className="photo-btn" style={{ aspectRatio: 'auto', padding: 12, flex: 1 }} onClick={doCloudRestore} disabled={cloudBusy}>
          ☁️ 云恢复
        </button>
      </div>
      {cloudMsg && <p className={cloudMsg.startsWith('⚠️') ? 'muted' : 'ok'}>{cloudMsg}</p>}
      <button
        type="button"
        className={clearArmed ? 'member-switch danger-armed' : 'member-switch muted'}
        onClick={async () => {
          // 两步确认防误触：第一次点只是把按钮变红，3 秒内再点才真正清空（口令、成员、设置保留）
          if (!clearArmed) {
            setClearArmed(true)
            setTimeout(() => setClearArmed(false), 3000)
            return
          }
          setClearArmed(false)
          await clearWardrobe()
          dropHashCache() // 增量缓存一并清掉，恢复后要重新比对
          markCleared() // 恢复前暂停自动备份，免得把云端当删除同步
          await load()
          setCloudMsg('已清空本机衣柜，点「云恢复」重新下载')
        }}
        disabled={cloudBusy}
      >
        {clearArmed ? '⚠️ 再点一次确认清空全部衣服和穿搭' : '清空本机衣服和穿搭'}
      </button>
      <label className="row">
        <input
          type="checkbox"
          checked={settings.autoBackup !== false}
          onChange={(e) => void saveSettings({ autoBackup: e.target.checked })}
        />
        自动云备份（录完衣服、记完穿搭后自动传改动的部分）
      </label>
      <p className={backup.error ? 'muted' : 'ok'}>
        {!settings.doubaoApiKey
          ? '自动备份需要先在上面填写口令'
          : backup.error
            ? `⚠️ 上次自动备份失败：${backup.error}（有网时会再试，也可手动点「云备份」）`
            : backup.at
              ? `上次云备份：${new Date(backup.at).toLocaleString('zh-CN', { hour12: false })}`
              : '还没有云备份过'}
      </p>
      <p className="muted">
        {persisted === true
          ? '🔒 浏览器已同意长期保存本机数据，不会被自动清理'
          : persisted === false
            ? '⚠️ 浏览器没同意长期保存，久不打开可能被系统清理。建议「添加到主屏幕」打开，并保持自动云备份'
            : '这个浏览器不支持查询存储保护，建议保持自动云备份'}
      </p>
      <p className="muted">
        云备份把每件衣服和每条穿搭记录（含照片）存到你自己火山账号的 TOS 里，微信/手机浏览器都能用，不用下载文件；重复备份只传改动过的，本地删掉的云端也会删。恢复时同 id 覆盖、不同 id 新增。需要口令。
      </p>
      <label>本地文件（电脑用）</label>
      <div className="row">
        <button className="photo-btn" style={{ aspectRatio: 'auto', padding: 12, flex: 1 }} onClick={doExport} disabled={backupBusy}>
          导出 JSON
        </button>
        <button className="photo-btn" style={{ aspectRatio: 'auto', padding: 12, flex: 1 }} onClick={() => fileRef.current?.click()} disabled={backupBusy}>
          导入 JSON
        </button>
      </div>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={doImport} />
      <p className="muted">
        JSON 包含每件衣服的全部信息和照片（base64，文件较大），可用于换机迁移；导入时同 id 覆盖、不同 id 新增，不会重复。不含穿搭记录和设置（API Key 不会导出）。
      </p>

      <h2>调试</h2>
      <button
        className="photo-btn"
        style={{ aspectRatio: 'auto', padding: 12 }}
        onClick={async () => {
          const n = await importDemoData()
          await load()
          setDemoMsg(n ? `已导入 ${n} 件示例衣服和 3 条穿搭记录` : '示例数据已导入过了')
        }}
      >
        导入示例数据（5 件测试衣服）
      </button>
      {demoMsg && <p className="ok">{demoMsg}</p>}

      <p className="muted">衣服和穿搭默认存在本手机；云备份只会传到你自己火山账号的 TOS。口令 / API Key 不会进任何备份。</p>
      <p className="muted">版本 {__BUILD_TIME__}</p>

      {savedOpen && (
        <div className="modal-mask" onClick={() => setSavedOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <p className="modal-title">✅ 设置已保存</p>
            <button className="primary" onClick={() => setSavedOpen(false)}>知道了</button>
          </div>
        </div>
      )}
      {backupMsg && (
        <div className="modal-mask" onClick={() => setBackupMsg('')}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <p className="modal-title">{backupMsg}</p>
            <button className="primary" onClick={() => setBackupMsg('')}>知道了</button>
          </div>
        </div>
      )}
    </div>
  )
}
