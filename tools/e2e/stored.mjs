// 收纳/取出、换季批量收纳与选衣候选 E2E；先 npm run build，再运行本脚本。
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const SHOT_DIR = process.env.SHOT_DIR
const CARD_NOTE_SHOT = process.env.CARD_NOTE_SHOT
const cloud = new Map()
if (SHOT_DIR) await mkdir(SHOT_DIR, { recursive: true })
if (CARD_NOTE_SHOT) await mkdir(path.dirname(CARD_NOTE_SHOT), { recursive: true })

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
server.listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
const URL = `http://127.0.0.1:${server.address().port}/wardrobe/`

let failures = 0
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) failures++
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let browser

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  const dialogs = []
  page.on('pageerror', (error) => {
    console.log('页面异常:', error.message)
    failures++
  })
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.accept()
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
    if (url.includes('/api/backup/')) {
      const parsed = new globalThis.URL(url)
      const corsHeaders = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,PUT,DELETE,OPTIONS',
        'access-control-allow-headers': 'Authorization,Content-Type',
        'content-type': 'application/json',
      }
      if (request.method() === 'OPTIONS') {
        return request.respond({ status: 200, headers: corsHeaders, body: '{}' })
      }
      const marker = '/items/'
      if (!parsed.pathname.includes(marker)) {
        const items = [...cloud].map(([id, value]) => ({ id, hash: value.hash }))
        return request.respond({ status: 200, headers: corsHeaders, body: JSON.stringify({ items }) })
      }
      const segment = decodeURIComponent(parsed.pathname.slice(parsed.pathname.lastIndexOf(marker) + marker.length))
      const [id, hash] = segment.split('__')
      if (request.method() === 'PUT') {
        cloud.set(id, { hash, body: JSON.parse(request.postData() ?? 'null') })
        return request.respond({ status: 200, headers: corsHeaders, body: '{}' })
      }
      if (request.method() === 'DELETE') {
        cloud.delete(id)
        return request.respond({ status: 200, headers: corsHeaders, body: '{}' })
      }
      const entry = cloud.get(id)
      return request.respond({
        status: entry ? 200 : 404,
        headers: corsHeaders,
        body: JSON.stringify(entry?.body ?? { error: 'missing' }),
      })
    }
    return request.continue()
  })

  await page.goto(URL, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.evaluate(async () => {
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
    const specs = [
      { id: 'detail-item', category: 'top', season: '春秋', color: '#345', note: '这是一条比较长的衣物备注，用于在手机衣柜卡片中检查文字显示和两行截断效果。请记得搭配深色外套，洗涤时使用冷水并单独晾晒，避免和浅色衣物一起清洗。' },
      { id: 'multi-a', category: 'shoes', season: '春秋', color: '#567', note: '常穿搭配' },
      { id: 'multi-b', category: 'bag', season: '冬', color: '#789' },
      { id: 'summer-a', category: 'outerwear', season: '夏', color: '#a56' },
      { id: 'summer-b', category: 'top', season: '夏', color: '#8a5' },
      { id: 'summer-other', category: 'bottom', season: '夏', color: '#357', ownerId: 'test-b' },
      { id: 'bottom-stored', category: 'bottom', season: '春秋', color: '#975' },
      { id: 'active-top', category: 'top', season: '春秋', color: '#555' },
      { id: 'stored-dress', category: 'dress', subtype: 'knit', season: '春秋', color: '#754' },
    ]
    const now = Date.now()
    const items = await Promise.all(specs.map(async (spec, index) => ({
      ...spec,
      photo: await makePhoto(spec.color),
      ownerId: spec.ownerId ?? 'me',
      colors: ['蓝'],
      styles: ['通勤'],
      brand: `合成衣物${index + 1}`,
      createdAt: now - index,
      updatedAt: now - index - 1000,
      wearCount: 0,
    })))
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const today = new Date()
      const todayDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      const tx = db.transaction(['items', 'outfits', 'settings'], 'readwrite')
      items.forEach((item) => tx.objectStore('items').put(item))
      tx.objectStore('outfits').put({
        id: 'stored-layer-today',
        date: todayDate,
        itemIds: ['detail-item'],
        createdAt: now - 100,
        updatedAt: now - 50,
        ownerId: 'me',
      })
      tx.objectStore('settings').put({
        key: 'main',
        value: {
          members: [{ id: 'me', name: '我' }, { id: 'test-b', name: '成员B' }],
          currentMember: 'me',
          doubaoApiKey: 'synthetic-e2e-key',
          autoBackup: false,
          removeBg: false,
        },
      })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })

  const longNote = '这是一条比较长的衣物备注，用于在手机衣柜卡片中检查文字显示和两行截断效果。请记得搭配深色外套，洗涤时使用冷水并单独晾晒，避免和浅色衣物一起清洗。'
  const longNoteCard = await page.$eval('.card[data-item-id="detail-item"] .card-note', (note) => note.innerText)
  const shortNoteCard = await page.$eval('.card[data-item-id="multi-a"] .card-note', (note) => note.innerText)
  ok(longNoteCard === longNote, '衣柜卡片显示完整的长备注')
  ok(shortNoteCard === '常穿搭配', '衣柜卡片显示短备注')
  ok(!await page.$('.card[data-item-id="multi-b"] .card-note'), '没有备注的衣物不显示备注占位')
  if (CARD_NOTE_SHOT) {
    await page.setViewport({ width: 390, height: 950, deviceScaleFactor: 1 })
    await page.screenshot({ path: CARD_NOTE_SHOT })
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  }

  const clickText = async (text) => {
    const button = await page.waitForSelector(`xpath/.//button[contains(., "${text}")]`)
    await button.evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await button.click()
  }
  const readItem = (id) => page.evaluate(async (itemId) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const item = await new Promise((resolve, reject) => {
      const request = db.transaction('items').objectStore('items').get(itemId)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    db.close()
    return item
  }, id)
  const screenshot = async (name) => {
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
  }

  await page.click('.tabbar button:nth-child(4)')
  await clickText('☁️ 云备份')
  await page.waitForFunction(() => document.querySelector('.page')?.innerText.includes('云备份完成'))
  ok(!cloud.get('detail-item')?.body?.stored, '云备份基线已上传未收纳衣物')
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')

  await page.click('.card[data-item-id="detail-item"] .card-img')
  await page.waitForSelector('.page button.link')
  await clickText('📦 收纳（换季收起）')
  await page.waitForFunction(() => [...document.querySelectorAll('.page button.link')].some((button) => button.innerText.includes('已收纳 · 取出放回衣柜')))
  await page.evaluate(() => {
    const label = [...document.querySelectorAll('.page label')].find((element) => element.innerText.trim() === '备注')
    const input = label?.nextElementSibling
    if (!(input instanceof HTMLInputElement)) throw new Error('备注输入框未找到')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '收纳后修改的备注')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await clickText('保存修改')
  await page.waitForSelector('.member-heading h1')
  await page.waitForFunction(() => !document.querySelector('.card[data-item-id="detail-item"]'))
  const detailItem = await readItem('detail-item')
  const headerDetail = await page.$eval('.member-heading h1 .muted', (element) => element.innerText)
  ok(!!detailItem.stored && detailItem.note === '收纳后修改的备注', '详情页收纳后保存备注仍保留收纳状态')
  await page.click('.tabbar button:nth-child(4)')
  await clickText('☁️ 云备份')
  await page.waitForFunction(() => document.querySelector('.page')?.innerText.includes('云备份完成'))
  const backedUpDetail = cloud.get('detail-item')?.body
  ok(backedUpDetail?.stored && backedUpDetail?.note === '收纳后修改的备注', '更新收纳状态后云备份上传了新版本')
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  ok(!await page.$('.card[data-item-id="detail-item"]') && headerDetail.includes('收纳 1 件'), '收纳衣物默认隐藏且衣柜显示收纳数量', headerDetail)
  const storedToggleText = await page.$eval('.filters button', (button) => button.innerText)
  ok(storedToggleText === '含收纳（1）', '出现含收纳筛选开关', storedToggleText)
  await page.click('.filters button')
  await page.waitForSelector('.card[data-item-id="detail-item"] .stored-badge')
  const badgeText = await page.$eval('.card[data-item-id="detail-item"] .stored-badge', (badge) => badge.innerText)
  ok(badgeText === '已收纳', '开启含收纳后显示已收纳角标')
  await screenshot('wardrobe-stored.png')
  await page.click('.card[data-item-id="detail-item"] .card-img')
  await clickText('已收纳 · 取出放回衣柜')
  await page.waitForFunction(() => [...document.querySelectorAll('.page button.link')].some((button) => button.innerText.includes('📦 收纳（换季收起）')))
  await page.click('.page button.back')
  await page.waitForSelector('.member-heading h1')
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('detail-item')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return !item?.stored
  })
  ok(!!await page.$('.card[data-item-id="detail-item"]'), '详情页取出后衣物恢复显示')

  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.click('.tool-wrap > button')
  await clickText('📦 收纳')
  await page.click('.card[data-item-id="multi-a"] .card-select-overlay')
  await page.click('.card[data-item-id="multi-b"] .card-select-overlay')
  await page.click('.bg-banner.move-banner button:nth-child(1)')
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const rows = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').getAll()
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return ['multi-a', 'multi-b'].every((id) => rows.find((item) => item.id === id)?.stored)
  })
  ok(!await page.$('.card[data-item-id="multi-a"]') && !await page.$('.card[data-item-id="multi-b"]'), '多选收纳后两件衣物从默认衣柜隐藏')
  const multiHeader = await page.$eval('.member-heading h1 .muted', (element) => element.innerText)
  ok(multiHeader.includes('收纳 2 件'), '多选收纳后衣柜数量包含收纳件', multiHeader)
  await page.click('.filters button')
  await page.waitForSelector('.card[data-item-id="multi-a"]')
  await page.click('.tool-wrap > button')
  await clickText('📦 收纳')
  await page.click('.card[data-item-id="multi-a"] .card-select-overlay')
  await page.click('.card[data-item-id="multi-b"] .card-select-overlay')
  await page.click('.bg-banner.move-banner button:nth-child(2)')
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const rows = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').getAll()
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return ['multi-a', 'multi-b'].every((id) => !rows.find((item) => item.id === id)?.stored)
  })
  ok(!!await page.$('.card[data-item-id="multi-a"]') && !!await page.$('.card[data-item-id="multi-b"]'), '多选取出后两件衣物恢复在柜')

  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.click('.tool-wrap > button')
  await clickText('🧳 换季收纳')
  await page.waitForSelector('.season-store-row')
  const summerRow = await page.$$eval('.season-store-row', (rows) => rows.find((row) => row.innerText.startsWith('夏：'))?.innerText ?? '')
  ok(summerRow.includes('在柜 2 件 · 收纳 0 件'), '换季面板统计当前成员的夏季衣物', summerRow)
  await screenshot('season-store-panel.png')
  const summerConfirmStart = dialogs.length
  await page.$eval('.season-store-row', (row) => row.querySelector('button')?.click())
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const rows = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').getAll()
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return ['summer-a', 'summer-b'].every((id) => rows.find((item) => item.id === id)?.stored)
  })
  const summerOther = await readItem('summer-other')
  const summerConfirm = dialogs.slice(summerConfirmStart).find((dialog) => dialog.type === 'confirm')?.message ?? ''
  ok(summerConfirm.includes('夏') && summerConfirm.includes('2 件衣服全部收纳'), '换季收纳前确认受影响数量', summerConfirm)
  ok(!summerOther.stored, '批量换季收纳不影响另一成员的同季衣物')
  await clickText('关闭')

  for (const id of ['active-top', 'stored-dress']) {
    await page.click(`.card[data-item-id="${id}"] .card-img`)
    await clickText('📦 收纳（换季收起）')
    await page.click('.page button.back')
    await page.waitForFunction((itemId) => !document.querySelector(`.card[data-item-id="${itemId}"]`), {}, id)
  }

  await page.click('.card[data-item-id="bottom-stored"] .card-img')
  await clickText('📦 收纳（换季收起）')
  await page.click('.page button.back')
  await page.waitForFunction(() => !document.querySelector('.card[data-item-id="bottom-stored"]'))
  const bottomStored = await readItem('bottom-stored')
  ok(!!bottomStored.stored, '底装测试衣物已收纳')

  await page.click('.tabbar button:nth-child(2)')
  await page.waitForSelector('.page .rec')
  await page.waitForSelector('.outfit-card[data-cat="top"]')
  const topAdd = await page.$('.outfit-card[data-cat="top"] .oc-step[data-act="add"]')
  ok(!!topAdd && !(await topAdd.evaluate((button) => button.disabled)), '仅有收纳上衣/连衣裙候选时仍可加层')
  await topAdd.click()
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .stored-picker-toggle')
  await page.click('.stored-picker-toggle')
  await page.click('.outfit-card.open[data-cat="top"] [data-sub="__dress"]')
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .pick-option[data-id="stored-dress"]')
  await page.click('.outfit-card.open[data-cat="top"] .stored-picker-toggle')
  await page.waitForFunction(() => (
    !document.querySelector('.outfit-card.open[data-cat="top"] .sub-back') &&
    !document.querySelector('.outfit-card.open[data-cat="top"] .pick-option[data-id="stored-dress"]')
  ))
  ok(true, '隐藏收纳时退出已空的连衣裙子类')
  await page.click('.outfit-card.open[data-cat="top"] .stored-picker-toggle')
  await page.click('.outfit-card.open[data-cat="top"] [data-sub="__dress"]')
  await page.click('.outfit-card.open[data-cat="top"] .pick-option[data-id="stored-dress"]')
  await page.waitForFunction(() => {
    const ids = document.querySelector('.top-slots[data-cat="top"]')?.dataset.ids.split(' ') ?? []
    return ids.includes('detail-item') && ids.includes('stored-dress')
  })
  ok(true, '加一层时可选收纳连衣裙并保留原上衣')
  await page.$$eval('.top-slots[data-cat="top"] .top-slot:not(.add) .ts-rm', (buttons) => buttons.at(-1)?.click())
  await page.waitForFunction(() => document.querySelector('.outfit-card[data-cat="top"]')?.dataset.ids === 'detail-item')
  await page.waitForSelector('.outfit-card[data-cat="bottom"]')
  const bottomCardBefore = await page.$eval('.outfit-card[data-cat="bottom"]', (card) => card.dataset.ids)
  ok(!bottomCardBefore.includes('bottom-stored'), '收纳中的下装不会进入今日推荐')
  await page.click('.outfit-card[data-cat="bottom"]')
  await page.waitForSelector('.outfit-card.open[data-cat="bottom"] .stored-picker-toggle')
  const storedLink = await page.$eval('.stored-picker-toggle', (button) => button.innerText)
  ok(storedLink === '显示收纳的 1 件' && !await page.$('.pick-option[data-id="bottom-stored"]'), '普通候选隐藏收纳下装并提供显示入口', storedLink)
  await screenshot('today-stored-link.png')
  await page.click('.stored-picker-toggle')
  await page.waitForSelector('.pick-option[data-id="bottom-stored"]')
  const optionBadge = await page.$eval('.pick-option[data-id="bottom-stored"] .stored-badge', (badge) => badge.innerText)
  await page.click('.pick-option[data-id="bottom-stored"]')
  await page.waitForFunction(() => document.querySelector('.outfit-card[data-cat="bottom"]')?.dataset.ids === 'bottom-stored')
  const selectedBottom = await readItem('bottom-stored')
  ok(optionBadge === '已收纳', '显示收纳候选后带有已收纳角标')
  ok(!!selectedBottom.stored, '收纳下装可选入穿搭且不会自动取出')

  await wait(100)
  console.log(`截图目录：${SHOT_DIR ?? '未指定'}`)
  console.log('✅ 收纳功能 E2E 全部通过')
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}

if (failures) process.exitCode = 1
