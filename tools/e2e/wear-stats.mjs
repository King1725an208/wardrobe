// 穿着统计 E2E；先 npm run build，再运行本脚本。
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const MOST_SHOT = process.env.WEAR_STATS_MOST_SHOT
const LEAST_SHOT = process.env.WEAR_STATS_LEAST_SHOT
for (const shot of [MOST_SHOT, LEAST_SHOT]) {
  if (shot) await mkdir(path.dirname(shot), { recursive: true })
}

const localDate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const now = new Date()
const dateAgo = (days) => {
  const date = new Date(now)
  date.setDate(date.getDate() - days)
  return localDate(date)
}
const itemSpecs = [
  { id: 'stats-top', category: 'top', subtype: 'knit', season: '春秋', brand: '晨雾针织衫', color: '#587e8c', ownerId: 'me' },
  { id: 'stats-bottom', category: 'bottom', subtype: 'long_thin', season: '春秋', brand: '卡其直筒裤', color: '#b39a71', ownerId: 'me' },
  { id: 'stats-coat', category: 'outerwear', subtype: 'thick', season: '冬', brand: '深蓝呢大衣', color: '#31445a', ownerId: 'me' },
  { id: 'stats-never', category: 'dress', subtype: 'knit', season: '冬', brand: '米杏针织裙', color: '#d4bfa3', stored: true, ownerId: 'me' },
  { id: 'stats-other', category: 'shoes', subtype: 'sport', season: '春秋', brand: '成员B运动鞋', color: '#59666e', ownerId: 'test-b' },
]
const outfitSpecs = [
  { id: 'stats-today', date: dateAgo(0), itemIds: ['stats-top', 'stats-bottom'], ownerId: 'me' },
  { id: 'stats-repeat-a', date: dateAgo(5), itemIds: ['stats-bottom'], ownerId: 'me' },
  { id: 'stats-repeat-b', date: dateAgo(5), itemIds: ['stats-bottom'], ownerId: 'me' },
  { id: 'stats-top-10', date: dateAgo(10), itemIds: ['stats-top', 'stats-coat'], ownerId: 'me' },
  { id: 'stats-top-60', date: dateAgo(60), itemIds: ['stats-top'], ownerId: 'me' },
  { id: 'stats-other-member', date: dateAgo(2), itemIds: ['stats-top', 'stats-other'], ownerId: 'test-b' },
]

function expectedFor(from = '') {
  const outfits = outfitSpecs.filter((outfit) => outfit.ownerId === 'me' && (!from || outfit.date >= from))
  const dates = new Set(outfits.map((outfit) => outfit.date))
  const datesByItem = new Map(itemSpecs.filter((item) => item.ownerId === 'me').map((item) => [item.id, new Set()]))
  for (const outfit of outfits) {
    for (const id of outfit.itemIds) {
      datesByItem.get(id)?.add(outfit.date)
    }
  }
  const counts = Object.fromEntries([...datesByItem].map(([id, itemDates]) => [id, itemDates.size]))
  return { days: dates.size, counts }
}

const rangeStart = (days) => dateAgo(days - 1)
const expected = {
  all: expectedFor(),
  30: expectedFor(rangeStart(30)),
  90: expectedFor(rangeStart(90)),
  year: expectedFor(`${now.getFullYear()}-01-01`),
}

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}
const server = createServer(async (req, res) => {
  let requestPath
  try {
    requestPath = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/wardrobe\/?/, '')
  } catch {
    res.writeHead(400).end()
    return
  }
  const file = path.resolve(DIST, requestPath || 'index.html')
  if (file !== DIST && !file.startsWith(`${DIST}${path.sep}`)) {
    res.writeHead(404).end()
    return
  }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const URL = `http://127.0.0.1:${server.address().port}/wardrobe/`

let failures = 0
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) failures++
}
const clickText = async (text) => {
  const button = await page.waitForSelector(`xpath/.//button[contains(., "${text}")]`)
  await button.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await button.click()
}
let browser
let page

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 })
  page.on('pageerror', (error) => {
    console.log('页面异常:', error.message)
    failures++
  })
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = request.url()
    if (url.includes('open-meteo')) {
      return request.respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          current: { temperature_2m: 17.6, weather_code: 61 },
          daily: {
            weather_code: [61],
            temperature_2m_max: [19],
            temperature_2m_min: [14],
            precipitation_probability_max: [85],
            wind_speed_10m_max: [10],
            wind_gusts_10m_max: [18],
          },
        }),
      })
    }
    if (url.includes('jsdelivr')) {
      return request.respond({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: '{"days":[]}',
      })
    }
    return request.continue()
  })

  await page.goto(URL, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.evaluate(async ({ items, outfits }) => {
    const makePhoto = (color) => new Promise((resolve) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 200
      const context = canvas.getContext('2d')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, 200, 200)
      context.fillStyle = color
      context.fillRect(40, 30, 120, 140)
      canvas.toBlob(resolve, 'image/png')
    })
    const timestamp = Date.now()
    const seededItems = await Promise.all(items.map(async (item, index) => ({
      ...item,
      photo: await makePhoto(item.color),
      colors: ['藏青'],
      styles: ['通勤'],
      createdAt: timestamp - index * 1000,
      updatedAt: timestamp - index * 1000,
      wearCount: 0,
    })))
    const seededOutfits = outfits.map((outfit, index) => ({
      ...outfit,
      createdAt: timestamp - index * 1000,
      updatedAt: timestamp - index * 1000,
    }))
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['items', 'outfits', 'settings'], 'readwrite')
      tx.objectStore('items').clear()
      tx.objectStore('outfits').clear()
      tx.objectStore('settings').clear()
      seededItems.forEach((item) => tx.objectStore('items').put(item))
      seededOutfits.forEach((outfit) => tx.objectStore('outfits').put(outfit))
      tx.objectStore('settings').put({
        key: 'main',
        value: {
          members: [{ id: 'me', name: '我' }, { id: 'test-b', name: '成员B' }],
          currentMember: 'me',
          theme: 'forest',
          autoBackup: false,
          removeBg: false,
        },
      })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, { items: itemSpecs, outfits: outfitSpecs })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')

  await page.click('.tool-wrap > button')
  await clickText('穿着统计')
  await page.waitForSelector('.wear-stats')
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.stat-row img')]
    return images.length === 4 && images.every((image) => image.complete && image.naturalWidth > 0)
  })
  ok(!await page.$('.search') && !await page.$('.filters') && !await page.$('.grid'), '工具菜单打开穿着统计并替换搜索、筛选和衣物网格')
  ok(await page.$$eval('.stat-row', (rows) => rows.length) === 4, '统计列表只显示当前成员的四件衣物')
  ok(!await page.$('.stat-row[data-item-id="stats-other"]'), '另一成员的衣物不进入统计')

  const readRows = () => page.$$eval('.stat-row', (rows) => rows.map((row) => ({
    id: row.dataset.itemId,
    count: Number(row.querySelector('.stat-count')?.innerText.replace(/\D/g, '') ?? 0),
  })))
  const readSummary = () => page.$eval('.stats-summary > span', (summary) => summary.innerText.replace(/\s+/g, ' ').trim())
  const clickChip = async (groupIndex, text) => page.evaluate(({ groupIndex: index, label }) => {
    const group = document.querySelectorAll('.wear-stats .cats')[index]
    const button = [...(group?.querySelectorAll('button') ?? [])].find((candidate) => candidate.innerText.trim() === label)
    if (!button) throw new Error(`未找到统计筛选：${label}`)
    button.click()
  }, { groupIndex, label: text })
  const waitForChip = (groupIndex, text) => page.waitForFunction(({ groupIndex: index, label }) => {
    const group = document.querySelectorAll('.wear-stats .cats')[index]
    return [...(group?.querySelectorAll('button') ?? [])].some(
      (button) => button.classList.contains('on') && button.innerText.trim() === label,
    )
  }, {}, { groupIndex, label: text })
  const assertRange = async (key, label) => {
    await clickChip(0, label)
    await waitForChip(0, label)
    const rows = await readRows()
    const summary = await readSummary()
    const expectedRange = expected[key]
    const correctCounts = rows.every((row) => row.count === expectedRange.counts[row.id])
    ok(correctCounts && rows.length === 4, `${label}范围的每件衣服次数正确`, JSON.stringify(rows))
    ok(summary.includes(`记录了 ${expectedRange.days} 天`), `${label}范围按当前成员的不同日期统计`, summary)
  }

  const initialRows = await readRows()
  ok(initialRows.map((row) => row.id).join(',') === 'stats-top,stats-bottom,stats-coat,stats-never', '默认按穿着次数从多到少排序', initialRows.map((row) => row.id).join(' → '))
  ok(initialRows.map((row) => row.count).join(',') === '3,2,1,0', '同一日期重复记录只计一天，且包含60天前的穿着')
  const summary = await readSummary()
  ok(summary.includes('记录了 4 天') && summary.includes('最常穿「晨雾针织衫」3 次') && summary.includes('1 件没穿过'), '默认汇总显示当前成员的穿着天数、最高次数和未穿件数', summary)
  const neverText = await page.$eval('.stat-row[data-item-id="stats-never"] .stat-main > .muted', (element) => element.innerText)
  ok(initialRows.at(-1)?.count === 0 && neverText === '这段时间没穿过', '未穿衣物显示 0 次和未穿提示')
  const storedLabel = await page.$eval('.stat-row[data-item-id="stats-never"] .stat-name', (element) => element.innerText)
  ok(storedLabel.includes('已收纳'), '统计中显示已收纳衣物')
  if (MOST_SHOT) await page.screenshot({ path: MOST_SHOT })

  await assertRange('30', '近30天')
  ok((await readRows()).find((row) => row.id === 'stats-top')?.count === 2, '近30天排除60天前的那次穿着')
  await assertRange('90', '近90天')
  await assertRange('year', '今年')
  await assertRange('all', '全部')

  await clickChip(1, '上衣')
  await waitForChip(1, '上衣')
  const categoryRows = await readRows()
  ok(categoryRows.length === 1 && categoryRows[0].id === 'stats-top', '类别筛选只保留上衣')
  await clickChip(1, '全部')
  await waitForChip(1, '全部')

  await page.click('.stats-summary button')
  await page.waitForFunction(() => document.querySelector('.stats-summary button')?.innerText === '穿得最少 ↑')
  const leastRows = await readRows()
  ok(leastRows.map((row) => row.id).join(',') === 'stats-never,stats-coat,stats-bottom,stats-top', '切换后按穿着次数从少到多排序', leastRows.map((row) => row.id).join(' → '))
  const leastSummary = await readSummary()
  ok(leastSummary.includes('最常穿「晨雾针织衫」3 次'), '最少排序时汇总仍显示最常穿衣物')
  if (LEAST_SHOT) await page.screenshot({ path: LEAST_SHOT })

  await page.click('.stat-row[data-item-id="stats-top"]')
  await page.waitForSelector('.page button.back')
  const detailHasItem = await page.$eval('.page', (element) =>
    [...element.querySelectorAll('input')].some((input) => input.value === '晨雾针织衫'))
  ok(detailHasItem, '点击统计行打开对应衣物详情')
  await page.click('.page button.back')
  await page.waitForSelector('.search')
  ok(!!await page.$('.grid'), '从详情返回后恢复衣柜列表')

  await page.click('.tool-wrap > button')
  await clickText('穿着统计')
  await page.waitForSelector('.wear-stats')
  await page.click('.stats-head button')
  await page.waitForSelector('.search')
  ok(!!await page.$('.grid') && !await page.$('.wear-stats'), '关闭穿着统计返回衣柜网格')

  await page.click('.tool-wrap > button')
  await clickText('穿着统计')
  await page.waitForSelector('.wear-stats')
  await page.click('.tool-wrap > button')
  await clickText('📦 收纳')
  await page.waitForSelector('.grid')
  ok(!await page.$('.wear-stats'), '统计打开时选其他工具会关闭统计并显示衣柜网格')
} catch (error) {
  console.error(error)
  failures++
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}

if (failures) process.exitCode = 1
else console.log('✅ 穿着统计 E2E 全部通过')
