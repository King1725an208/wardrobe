import { useMemo, useState } from 'react'
import { CATEGORIES, SUBTYPES, type Category, type OutfitRecord, type WardrobeItem } from '../types'
import { isStored } from '../members'
import { localDate } from '../date'
import { useBlobUrl } from '../useBlobUrl'

type Range = '30' | '90' | 'year' | 'all'

const RANGES: { key: Range; label: string }[] = [
  { key: '30', label: '近30天' },
  { key: '90', label: '近90天' },
  { key: 'year', label: '今年' },
  { key: 'all', label: '全部' },
]

function rangeStart(range: Range, now = new Date()): string {
  if (range === 'all') return ''
  if (range === 'year') return `${now.getFullYear()}-01-01`
  const d = new Date(now)
  d.setDate(d.getDate() - Number(range) + 1)
  return localDate(d)
}

type Row = { item: WardrobeItem; count: number; last?: string }

/** 按穿搭记录统计每件衣服穿了几天（同一天只算一次） */
function wearStats(items: WardrobeItem[], outfits: OutfitRecord[], from: string): { rows: Row[]; days: number } {
  const dates = new Map<string, Set<string>>()
  const days = new Set<string>()
  for (const o of outfits) {
    if (from && o.date < from) continue
    days.add(o.date)
    for (const id of o.itemIds) {
      let s = dates.get(id)
      if (!s) dates.set(id, (s = new Set()))
      s.add(o.date)
    }
  }
  const rows = items.map((item) => {
    const s = dates.get(item.id)
    return { item, count: s?.size ?? 0, last: s ? [...s].sort().at(-1) : undefined }
  })
  return { rows, days: days.size }
}

function StatRow({ row, max, onOpen }: { row: Row; max: number; onOpen: (id: string) => void }) {
  const url = useBlobUrl(row.item.photo)
  const catLabel = CATEGORIES.find((c) => c.key === row.item.category)?.label ?? row.item.category
  const subLabel = row.item.subtype
    ? SUBTYPES[row.item.category]?.find((x) => x.key === row.item.subtype)?.label
    : undefined
  return (
    <button className="stat-row" data-item-id={row.item.id} onClick={() => onOpen(row.item.id)}>
      {url ? <img src={url} alt="" className={isStored(row.item) ? 'stored-photo' : ''} /> : <div className="ph" />}
      <div className="stat-main">
        <div className="stat-name">
          {row.item.brand || catLabel}
          <span className="muted"> · {subLabel ?? catLabel}{isStored(row.item) ? ' · 已收纳' : ''}</span>
        </div>
        <div className="stat-bar">
          <span style={{ width: `${max ? (row.count / max) * 100 : 0}%` }} />
        </div>
        <div className="muted">{row.last ? `最近 ${row.last.slice(5).replace('-', '/')}` : '这段时间没穿过'}</div>
      </div>
      <div className="stat-count">{row.count}<small>次</small></div>
    </button>
  )
}

export default function WearStats({
  items,
  outfits,
  onOpen,
  onClose,
}: {
  items: WardrobeItem[]
  outfits: OutfitRecord[]
  onOpen: (id: string) => void
  onClose: () => void
}) {
  const [range, setRange] = useState<Range>('all')
  const [cat, setCat] = useState<Category | 'all'>('all')
  const [order, setOrder] = useState<'most' | 'least'>('most')

  const { rows, days } = useMemo(() => wearStats(items, outfits, rangeStart(range)), [items, outfits, range])
  const list = useMemo(() => {
    const r = cat === 'all' ? rows : rows.filter((x) => x.item.category === cat)
    return [...r].sort((a, b) =>
      order === 'most'
        ? b.count - a.count || (b.last ?? '').localeCompare(a.last ?? '')
        : a.count - b.count || (a.last ?? '').localeCompare(b.last ?? '') || a.item.createdAt - b.item.createdAt,
    )
  }, [rows, cat, order])
  const max = Math.max(0, ...list.map((x) => x.count))
  const never = list.filter((x) => x.count === 0).length
  const top = order === 'most' ? list[0] : [...list].sort((a, b) => b.count - a.count)[0]

  return (
    <div className="wear-stats">
      <div className="stats-head">
        <b>📊 穿着统计</b>
        <button className="muted text-action" onClick={onClose}>关闭</button>
      </div>
      <div className="cats">
        {RANGES.map((r) => (
          <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>{r.label}</button>
        ))}
      </div>
      <div className="cats">
        <button className={cat === 'all' ? 'on' : ''} onClick={() => setCat('all')}>全部</button>
        {CATEGORIES.map((c) => (
          <button key={c.key} className={cat === c.key ? 'on' : ''} onClick={() => setCat(c.key)}>{c.label}</button>
        ))}
      </div>
      <div className="stats-summary">
        <span className="muted">
          记录了 {days} 天
          {top && top.count > 0 ? `，最常穿「${top.item.brand || CATEGORIES.find((c) => c.key === top.item.category)?.label}」${top.count} 次` : ''}
          ，{never} 件没穿过
        </span>
        <button className="muted text-action" onClick={() => setOrder((o) => (o === 'most' ? 'least' : 'most'))}>
          {order === 'most' ? '穿得最多 ↓' : '穿得最少 ↑'}
        </button>
      </div>
      {list.length === 0 ? (
        <p className="muted center-pad">这个分类还没有衣服</p>
      ) : (
        <div className="stat-list">
          {list.map((row) => (
            <StatRow key={row.item.id} row={row} max={max} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  )
}
