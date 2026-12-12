import { useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { useBlobUrl } from '../useBlobUrl'
import { wearLevel } from '../frequency'
import { normalizePhotoFile } from '../photoFile'
import { CATEGORIES, SUBTYPES, subtypeLabel, WEAR_LEVELS } from '../types'
import { isStored, useMemberItems } from '../members'
import type { Category, OutfitRecord, WardrobeItem } from '../types'
import { compose, missingHint, rank, reasonsFor, recIds, SLOT_ORDER, type Rec, type RecCtx, type Slot } from '../recommend'

const ROWS: Category[] = ['outerwear', 'top', 'bottom', 'shoes', 'bag', 'accessory']
const label = (c: Category) => CATEGORIES.find((x) => x.key === c)?.label ?? c
const groupOf = (c: Category): Category => (c === 'dress' ? 'top' : c)
const rowLabel = (c: Category, hasDress: boolean) => (c === 'top' && hasDress ? '上衣/连衣裙' : label(c))
const LAYER_MAX: Partial<Record<Category, number>> = { top: 4, outerwear: 2 } // 上衣最多叠 4 件，外套最多 2 件
const isLayer = (cat: Category) => LAYER_MAX[cat] !== undefined

/** 品牌 + 子类 + 备注 的一行小字，卡片和选项里共用 */
function metaOf(item: WardrobeItem): string {
  const sub = subtypeLabel(item.category, item.subtype)
  const parts = [item.brand, sub].filter(Boolean)
  return parts.join(' · ')
}

function OcThumb({ item }: { item: WardrobeItem }) {
  const url = useBlobUrl(item.photo)
  return url ? <img src={url} alt="" /> : null
}

/** 收起态的分类卡：当前穿的那几件（叠穿分类带 ＋/－ 控件） */
function PickCard({
  cat,
  items,
  on,
  onOpen,
  count,
  selIds,
  onAdd,
  onRemove,
  rowLabelText,
  canAdd = true,
  canRemove = true,
}: {
  cat: Category
  items: WardrobeItem[]
  on: boolean
  onOpen: () => void
  count?: number
  selIds: string[]
  onAdd?: () => void
  onRemove?: () => void
  rowLabelText: string
  canAdd?: boolean
  canRemove?: boolean
}) {
  const first = items[0]
  const url = useBlobUrl(items.length === 1 ? first?.photo : undefined)
  const multi = items.length > 1
  return (
    <div
      className={`outfit-card ${on ? 'on' : ''}`}
      data-cat={cat}
      data-ids={selIds.join(' ')}
      aria-label={first ? `${rowLabelText} · ${multi ? `${items.length} 件叠穿` : metaOf(first) || '未命名'}` : `选${rowLabelText}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      {first ? (
        <>
          {multi ? (
            <span className="oc-stack">
              {items.slice(0, 3).map((it) => (
                <OcThumb key={it.id} item={it} />
              ))}
            </span>
          ) : (
            <span className="oc-img">{url && <img src={url} alt="" />}</span>
          )}
          <span className="oc-info">
            <span className="oc-title">{rowLabelText} · {multi ? `${items.length} 件叠穿` : metaOf(first) || '未命名'}</span>
            {!multi && first.note && <span className="oc-note">备注：{first.note}</span>}
            <span className="oc-sub">点我换一件 ›</span>
          </span>
          {isLayer(groupOf(cat)) && onAdd && onRemove && (
            <span className="oc-ctl">
              <button
                type="button"
                className="oc-step"
                data-act="add"
                disabled={!canAdd}
                title={`加一件${rowLabelText}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onAdd()
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                ＋
              </button>
              <button
                type="button"
                className="oc-step"
                data-act="remove"
                disabled={!canRemove}
                title={`减一件${rowLabelText}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onRemove()
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                －
              </button>
            </span>
          )}
        </>
      ) : (
        <span className="oc-empty">＋ 选{rowLabelText}{count ? `（已选 ${count} 件）` : ''}</span>
      )}
    </div>
  )
}

/** 展开态里的一件候选：图 + 品牌子类 + 备注，点了就换；disabled=已穿不能重复选 */
function PickOption({ item, on, disabled, onTap }: { item: WardrobeItem; on: boolean; disabled?: boolean; onTap: (it: WardrobeItem) => void }) {
  const url = useBlobUrl(item.photo)
  const { settings } = useStore()
  const lv = wearLevel(item, settings)
  return (
    <button className={`pick-option ${on ? 'on' : ''}`} data-id={item.id} disabled={disabled} onClick={() => onTap(item)}>
      <span className="po-img">
        {url && <img src={url} alt="" />}
        {isStored(item) && <span className="stored-badge">已收纳</span>}
        {on && <span className="tick">✓</span>}
        {lv && lv !== 'often' && <span className={`badge lv-${lv}`}>{WEAR_LEVELS.find((w) => w.key === lv)?.label}</span>}
      </span>
      <span className="po-meta">
        <b>{metaOf(item) || '未命名'}</b>
        {item.note && <span className="po-note">{item.note}</span>}
      </span>
    </button>
  )
}

function SubThumb({ item }: { item: WardrobeItem }) {
  const url = useBlobUrl(item.photo)
  return (
    <span className="sub-thumb">
      {url && <img src={url} alt="" />}
      {isStored(item) && <span className="stored-badge">已收纳</span>}
    </span>
  )
}

/** 叠穿：一层一张小卡，可单独换/减，末尾一张 ＋ 空卡 */
function LayerSlotCard({ item, cat, rowLabelText, onOpen, onRemove }: { item: WardrobeItem; cat: Category; rowLabelText: string; onOpen: () => void; onRemove: () => void }) {
  const url = useBlobUrl(item.photo)
  return (
    <div
      className="top-slot"
      data-cat={cat}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
    >
      <span className="ts-img">{url && <img src={url} alt="" />}</span>
      <span className="ts-meta">
        <b>{metaOf(item) || '未命名'}</b>
        {item.note && <span className="ts-note">{item.note}</span>}
      </span>
      <button type="button" className="ts-rm" aria-label={`减一件${rowLabelText}`} onClick={(e) => { e.stopPropagation(); onRemove() }} onKeyDown={(e) => e.stopPropagation()}>
        －
      </button>
    </div>
  )
}

function LayerSlots({
  cat,
  layers,
  rowLabelText,
  canAdd,
  onOpenSlot,
  onRemoveSlot,
  onAdd,
}: {
  cat: Category
  layers: WardrobeItem[]
  rowLabelText: string
  canAdd: boolean
  onOpenSlot: (i: number) => void
  onRemoveSlot: (i: number) => void
  onAdd: () => void
}) {
  return (
    <div className="top-slots" data-cat={cat} data-ids={layers.map((t) => t.id).join(' ')}>
      {layers.map((it, i) => (
        <LayerSlotCard key={it.id} item={it} cat={cat} rowLabelText={rowLabelText} onOpen={() => onOpenSlot(i)} onRemove={() => onRemoveSlot(i)} />
      ))}
      <button type="button" className="top-slot add" disabled={!canAdd} onClick={onAdd}>
        <span className="ts-img"><span className="ts-plus">＋</span></span>
        <span className="ts-meta"><span className="ts-empty">选{rowLabelText}</span></span>
      </button>
    </div>
  )
}

/** 选一件：上衣/配饰可多选（上衣叠穿），其余同类只留一件；连衣裙和上衣/下装互斥 */
function toggle(ids: string[], it: WardrobeItem, items: WardrobeItem[]): string[] {
  if (ids.includes(it.id)) return ids.filter((x) => x !== it.id)
  if (it.category === 'accessory') return [...ids, it.id]
  if (it.category === 'top') return [...ids, it.id]
  if (it.category === 'dress') return [...ids.filter((x) => items.find((i) => i.id === x)?.category !== 'bottom'), it.id]
  return [...ids.filter((x) => items.find((i) => i.id === x)?.category !== it.category), it.id]
}

export default function TodayPick({
  ctx,
  existing,
  onSave,
  mode = 'today',
  onClose,
}: {
  ctx: RecCtx
  existing: OutfitRecord | undefined
  onSave: (ids: string[], photo: Blob | undefined, note: string) => Promise<void>
  mode?: 'today' | 'edit'
  onClose?: () => void
}) {
  const memberItems = useMemberItems()
  const activeItems = useMemo(() => memberItems.filter((item) => !isStored(item)), [memberItems])
  const allItems = useStore((s) => s.items)
  const items = useMemo(() => {
    const memberItemIds = new Set(memberItems.map((item) => item.id))
    const existingItemIds = new Set(existing?.itemIds ?? [])
    return [
      ...memberItems,
      ...allItems.filter((item) => existingItemIds.has(item.id) && !memberItemIds.has(item.id)),
    ]
  }, [memberItems, allItems, existing?.itemIds])
  const [seed, setSeed] = useState(0)
  const [avoid, setAvoid] = useState<Set<string>>(new Set())
  const [sel, setSel] = useState<string[] | null>(null) // null = 跟着推荐/今天的记录
  const [openCat, setOpenCat] = useState<Category | null>(null) // 方案C：当前展开换衣的分类
  const [openSub, setOpenSub] = useState<string | undefined>(undefined) // 展开态里点进的子类
  const [showStoredIn, setShowStoredIn] = useState(false)
  const [editSlot, setEditSlot] = useState<number | 'add' | null>(null) // 上衣叠穿：正在选哪一层（'add' = 加一层）
  const [note, setNote] = useState(existing?.note ?? '')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const photoUrl = useBlobUrl(existing?.photo)
  const rk = useMemo(() => rank(activeItems, ctx, seed), [activeItems, ctx, seed])
  const base = useMemo(() => compose(rk, ctx, seed, avoid), [rk, ctx, seed, avoid])
  const worn = existing?.itemIds
  // 推荐（或今天记下的）那几件，排在候选最前面
  const anchor = useMemo(
    () => mode === 'edit' ? (existing?.itemIds ?? []) : seed === 0 && worn?.length ? worn : base ? recIds(base) : [],
    [mode, existing?.itemIds, seed, worn, base],
  )
  const ids = (sel ?? anchor).filter((id) => items.some((i) => i.id === id))

  // 每个分类：候选列表（推荐的在前）+ 当前选中的
  const rows = useMemo(
    () =>
      ROWS.map((cat) => {
        const ranked =
          cat === 'top'
            ? [...rk.bySlot.top, ...rk.bySlot.dress]
            : (SLOT_ORDER as string[]).includes(cat)
              ? rk.bySlot[cat as Slot]
              : []
        const list = [...ranked, ...activeItems.filter((i) => groupOf(i.category) === cat && !ranked.includes(i))]
        const ordered = [...list.filter((i) => anchor.includes(i.id)), ...list.filter((i) => !anchor.includes(i.id))]
        const picked = ids
          .map((id) => items.find((item) => item.id === id))
          .filter((item): item is WardrobeItem => !!item && groupOf(item.category) === cat)
        return {
          cat,
          list: [...picked.filter((item) => !ordered.some((candidate) => candidate.id === item.id)), ...ordered],
          picked,
        }
      }).filter((r) =>
        r.list.length > 0 ||
        r.picked.length > 0 ||
        memberItems.some((item) => isStored(item) && groupOf(item.category) === r.cat)
      ),
    [activeItems, memberItems, items, rk, anchor, ids],
  )

  if (!memberItems.length && !existing && mode === 'today') return <div className="rec rec-empty">👗 {missingHint(activeItems, ctx)}</div>

  const slots: Rec['slots'] = {}
  for (const id of ids) {
    const it = items.find((i) => i.id === id)
    if (it && (SLOT_ORDER as string[]).includes(it.category)) slots[it.category as Slot] ??= it
  }
  const reasons = ids.length ? reasonsFor(slots, ctx) : []
  const sameIds = !!worn?.length && worn.length === ids.length && ids.every((id) => worn.includes(id))
  const done = sameIds && note.trim() === (existing?.note ?? '')

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  const another = () => {
    setAvoid(new Set(ids))
    setSeed(seed + 1)
    setSel(null)
    setOpenCat(null)
    setOpenSub(undefined)
    setShowStoredIn(false)
    setEditSlot(null)
  }
  const wear = () => run(async () => {
    await onSave(ids, existing?.photo, note.trim())
    if (mode === 'edit') onClose?.()
  })
  // 照片选好就存进这条记录（还没选衣服也先存上）
  const pickPhoto = async (f: File | undefined) => {
    if (!f) return
    try {
      const blob = await normalizePhotoFile(f)
      await run(() => onSave(existing?.itemIds ?? [], blob, existing?.note ?? ''))
    } catch (err) {
      console.error('[照片] 读取失败:', f.name, err)
      alert(`这张照片读不出来（${err instanceof Error ? err.message : String(err)}），请换一张`)
    }
  }
  const delPhoto = () => {
    if (confirm(mode === 'edit' ? '删掉这天的照片？' : '删掉今天这张照片？')) void run(() => onSave(existing?.itemIds ?? [], undefined, existing?.note ?? ''))
  }

  const layerIds = (cat: Category) => ids.filter((id) => {
    const item = items.find((i) => i.id === id)
    return !!item && groupOf(item.category) === cat
  })
  const layerItems = (cat: Category) => layerIds(cat).map((id) => items.find((i) => i.id === id)).filter((i): i is WardrobeItem => !!i)
  const canAddLayer = (cat: Category) => {
    const group = groupOf(cat)
    if (layerIds(group).length >= (LAYER_MAX[group] ?? 0)) return false
    const hasActiveCandidate = rows.find((r) => r.cat === group)?.list.some((item) => !ids.includes(item.id))
    const hasStoredCandidate = memberItems.some(
      (item) => isStored(item) && groupOf(item.category) === group && !ids.includes(item.id),
    )
    return !!hasActiveCandidate || hasStoredCandidate
  }
  // －：减一件，去掉最后加的那件（单卡模式）
  const removeLast = (cat: Category) => {
    const layer = layerIds(cat)
    const last = layer[layer.length - 1]
    if (last) setSel(ids.filter((x) => x !== last))
  }
  const closePick = () => {
    setOpenCat(null)
    setOpenSub(undefined)
    setShowStoredIn(false)
    setEditSlot(null)
  }
  const openRow = (cat: Category, slot: number | 'add' | null = null) => {
    setEditSlot(isLayer(groupOf(cat)) ? slot : null)
    setOpenCat(cat)
    setOpenSub(undefined)
    setShowStoredIn(false)
  }
  // 按「层」选：替换第 slot 层，或 add 加一层；选完收起
  const assignLayer = (cat: Category, slot: number | 'add', it: WardrobeItem) => {
    if (!isLayer(groupOf(cat)) || groupOf(it.category) !== cat) return
    const layer = layerIds(cat)
    const max = LAYER_MAX[cat] ?? 0
    if (slot === 'add') {
      if (ids.includes(it.id) || layer.length >= max) return
      const next = it.category === 'dress' ? ids.filter((x) => items.find((i) => i.id === x)?.category !== 'bottom') : ids
      setSel([...next, it.id])
    } else {
      const oldId = layer[slot]
      if (!oldId || oldId === it.id) {
        closePick()
        return
      }
      // 已穿在别的层：同一件不能穿两层，直接忽略（避免丢一层）
      if (layer.some((x, i) => x === it.id && i !== slot)) {
        closePick()
        return
      }
      const next: string[] = []
      for (const x of ids) {
        if (x === oldId) next.push(it.id)
        else if (x !== it.id) next.push(x)
      }
      setSel(it.category === 'dress' ? next.filter((x) => items.find((i) => i.id === x)?.category !== 'bottom') : next)
    }
    closePick()
  }

  // 点候选：上衣/配饰可多选留在展开态；其余选完收起卡片
  const pick = (it: WardrobeItem) => {
    const group = groupOf(it.category)
    if (isLayer(group) && !ids.includes(it.id) && layerIds(group).length >= (LAYER_MAX[group] ?? 0)) return
    setSel(toggle(ids, it, items))
    if (group !== 'accessory' && group !== 'top') {
      setOpenCat(null)
      setOpenSub(undefined)
      setShowStoredIn(false)
    }
  }

  const slotOnId = typeof editSlot === 'number' && openCat && isLayer(groupOf(openCat)) ? (layerIds(openCat)[editSlot] ?? null) : null
  const open = rows.find((r) => r.cat === openCat)
  const storedCandidates = open
    ? memberItems.filter((item) => isStored(item) && groupOf(item.category) === open.cat)
    : []
  const openList = open
    ? [
        ...open.list,
        ...(showStoredIn
          ? storedCandidates.filter((item) => !open.list.some((candidate) => candidate.id === item.id))
          : []),
      ]
    : []
  const memberIds = new Set(memberItems.map((item) => item.id))
  // 子类格子只按当前成员的衣服分组；已选但移走的衣服不进子类、直接在下面候选里可取消
  const subs: { key: string; label: string; list: WardrobeItem[] }[] = open
    ? [
        ...(SUBTYPES[open.cat === 'top' ? 'top' : open.cat] ?? []).map((x) => ({
          key: x.key,
          label: x.label,
          list: openList.filter((i) => i.category === open.cat && i.subtype === x.key && memberIds.has(i.id)),
        })),
        ...(open.cat === 'top'
          ? [{
              key: '__dress',
              label: '连衣裙',
              list: openList.filter((i) => i.category === 'dress' && memberIds.has(i.id)),
            }]
          : []),
      ].filter((x) => x.list.length > 0)
    : []
  const subIds = new Set(subs.flatMap((x) => x.list.map((i) => i.id)))
  const options = open
    ? openSub
      ? openList.filter((i) => (
          open.cat === 'top' && openSub === '__dress'
            ? i.category === 'dress'
            : i.category === open.cat && i.subtype === openSub
        ) && memberIds.has(i.id))
      : subs.length
        ? openList.filter((i) => !subIds.has(i.id))
        : openList
    : []
  // 叠穿选衣卡里「已穿、不能重复选」的候选：加一层=已穿的都不行；换某层=别的层已穿的不能再选
  const layerTaken = (it: WardrobeItem) => {
    if (!openCat || !isLayer(groupOf(openCat)) || editSlot === null) return false
    const layer = layerIds(openCat)
    if (editSlot === 'add') return ids.includes(it.id)
    return layer.includes(it.id) && it.id !== slotOnId
  }

  return (
    <div className="rec">
      <div className="rec-head">
        <b>{mode === 'edit' ? '修改这天的穿搭' : '今天穿这套'}</b>
        <span className="muted">点卡片换衣服，品牌备注都写在图下面</span>
      </div>
      {!base && mode === 'today' && <div className="muted">👗 {missingHint(activeItems, ctx)}</div>}

      {rows.map((r) => {
        const displayLabel = rowLabel(
          r.cat,
          r.list.some((item) => item.category === 'dress') ||
            r.picked.some((item) => item.category === 'dress') ||
            (r.cat === 'top' && openCat === 'top' && showStoredIn && storedCandidates.some((item) => item.category === 'dress')),
        )
        if (openCat === r.cat) {
          return (
            <div className="outfit-card open" key={r.cat} data-cat={r.cat}>
              <div className="oc-bar">
                <b>{displayLabel}{isLayer(groupOf(r.cat)) && r.picked.length > 1 ? ` · 已穿 ${r.picked.length} 件` : ''}</b>
                <button className="oc-close" onClick={closePick}>‹ 收起</button>
              </div>
              {isLayer(groupOf(r.cat)) && r.picked.length >= (LAYER_MAX[groupOf(r.cat)] ?? Infinity) && <div className="oc-hint">最多叠穿 {LAYER_MAX[groupOf(r.cat)]} 件，{displayLabel}小卡上的 － 可以减一件</div>}
              {subs.length > 0 && !openSub && (
                <div className="sub-grid">
                  {subs.map((x) => (
                    <button key={x.key} className="sub-tile" data-sub={x.key} onClick={() => setOpenSub(x.key)}>
                      <span className="sub-stack">{x.list.slice(0, 4).map((it) => <SubThumb key={it.id} item={it} />)}</span>
                      <span className="sub-name">{x.label}</span>
                      <span className="sub-count">{x.list.length} 件</span>
                    </button>
                  ))}
                </div>
              )}
              {(options.length > 0 || subs.length === 0) && (
                <div className="pick-options">
                  {openSub && <button className="sub-back" onClick={() => setOpenSub(undefined)}>‹ {displayLabel}</button>}
                  {options.map((it) => (
                    <PickOption
                      key={it.id}
                      item={it}
                      on={isLayer(groupOf(openCat)) && editSlot !== null ? it.id === slotOnId : ids.includes(it.id)}
                      disabled={layerTaken(it)}
                      onTap={(x) => (isLayer(groupOf(openCat)) && editSlot !== null ? assignLayer(openCat, editSlot, x) : pick(x))}
                    />
                  ))}
                </div>
              )}
              {storedCandidates.length > 0 && (
                <button
                  className="link muted stored-picker-toggle"
                  onClick={() => {
                    if (showStoredIn) setOpenSub(undefined)
                    setShowStoredIn(!showStoredIn)
                  }}
                >
                  {showStoredIn ? '隐藏收纳的' : `显示收纳的 ${storedCandidates.length} 件`}
                </button>
              )}
            </div>
          )
        }
        if (isLayer(groupOf(r.cat)) && layerIds(r.cat).length >= 2) {
          const layer = layerIds(r.cat)
          return (
            <LayerSlots
              key={r.cat}
              cat={r.cat}
              layers={layerItems(r.cat)}
              rowLabelText={displayLabel}
              canAdd={canAddLayer(r.cat)}
              onOpenSlot={(i) => openRow(r.cat, i)}
              onRemoveSlot={(i) => setSel(ids.filter((x) => x !== layer[i]))}
              onAdd={() => openRow(r.cat, 'add')}
            />
          )
        }
        return (
          <PickCard
            key={r.cat}
            cat={r.cat}
            rowLabelText={displayLabel}
            items={r.picked}
            on={r.picked.length > 0}
            count={r.picked.length}
            selIds={r.picked.map((i) => i.id)}
            onOpen={() => openRow(r.cat, isLayer(groupOf(r.cat)) ? (r.picked.length ? 0 : 'add') : null)}
            onAdd={isLayer(groupOf(r.cat)) ? () => openRow(r.cat, 'add') : undefined}
            onRemove={isLayer(groupOf(r.cat)) ? () => removeLast(r.cat) : undefined}
            canAdd={isLayer(groupOf(r.cat)) ? canAddLayer(r.cat) : true}
            canRemove={isLayer(groupOf(r.cat)) ? layerIds(r.cat).length > 0 : true}
          />
        )
      })}

      {mode === 'today' && reasons.length > 0 && (
        <div className="chips rec-why">
          {reasons.map((r) => (
            <span key={r} className="badge">{r}</span>
          ))}
        </div>
      )}

      <input ref={fileRef} type="file" accept="image/*,.heic,.heif,.livp" hidden onChange={(e) => { void pickPhoto(e.target.files?.[0]); e.target.value = '' }} />
      {photoUrl ? (
        <div className="rec-photo">
          <img src={photoUrl} alt="" />
          <div className="rec-btns">
            <button className="photo-btn" disabled={busy} onClick={() => fileRef.current?.click()}>📸 重拍</button>
            <button className="photo-btn" disabled={busy} onClick={delPhoto}>🗑 删除照片</button>
          </div>
        </div>
      ) : (
        <button className="photo-btn rec-add-photo" disabled={busy} onClick={() => fileRef.current?.click()}>
          📸 {mode === 'edit' ? '加一张这天的照片' : '加一张今天的照片（拍照或相册）'}
        </button>
      )}
      <textarea className="rec-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="感想（可不填）：今天穿着感觉、去了哪、天气如何…" />

      <div className="rec-btns">
        {mode === 'edit' ? (
          <button className="photo-btn" onClick={onClose}>取消</button>
        ) : (
          <button className="photo-btn" onClick={another}>🔄 换一套</button>
        )}
        <button className="primary" disabled={busy || done || (mode === 'today' && ids.length === 0)} onClick={wear}>
          {done ? mode === 'edit' ? '✓ 已保存' : '✓ 今天已记录' : mode === 'edit' || worn?.length ? '保存修改' : '就穿这套'}
        </button>
      </div>
    </div>
  )
}
