// 连衣裙与上衣共用叠穿行：子类隔离、互相叠穿与四件上限
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }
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
}).listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
const URL = `http://127.0.0.1:${server.address().port}/wardrobe/`

let fail = 0
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) fail++
}
let browser

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  page.on('pageerror', (error) => {
    console.log('页面异常:', error.message)
    fail++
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
          daily: { weather_code: [61], temperature_2m_max: [19], temperature_2m_min: [14], precipitation_probability_max: [85] },
        }),
      })
    }
    if (url.includes('jsdelivr')) {
      return request.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"days":[]}' })
    }
    return request.continue()
  })
  await page.goto(URL, { waitUntil: 'networkidle0' })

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
      { id: 'top-knit', category: 'top', subtype: 'knit', color: '#345' },
      { id: 'top-tee', category: 'top', subtype: 'tee_polo', color: '#567' },
      { id: 'top-shirt', category: 'top', subtype: 'shirt', color: '#789' },
      { id: 'dress-knit', category: 'dress', subtype: 'knit', color: '#a56' },
      { id: 'dress-short', category: 'dress', subtype: 'short', color: '#8a5' },
      { id: 'bottom-a', category: 'bottom', subtype: 'long_thin', color: '#357' },
      { id: 'b-top', category: 'top', subtype: 'shirt', color: '#a85', ownerId: 'test-b' },
    ]
    const now = Date.now()
    const items = await Promise.all(specs.map(async (spec, index) => ({
      ...spec,
      photo: await makePhoto(spec.color),
      ownerId: spec.ownerId ?? 'me',
      season: '春秋',
      colors: ['蓝'],
      styles: ['通勤'],
      createdAt: now - index,
      wearCount: 0,
    })))
    const today = new Date()
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['items', 'outfits', 'settings'], 'readwrite')
      items.forEach((item) => tx.objectStore('items').put(item))
      tx.objectStore('outfits').put({
        id: 'dress-layer-today',
        date,
        itemIds: ['top-knit', 'dress-knit', 'bottom-a'],
        note: '',
        createdAt: now,
        ownerId: 'me',
      })
      tx.objectStore('settings').put({
        key: 'main',
        value: {
          members: [{ id: 'me', name: '我' }, { id: 'test-b', name: '测试B' }],
          currentMember: 'me',
          removeBg: false,
        },
      })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('xpath/.//button[contains(., "今日穿搭")]')
  await page.click('xpath/.//button[contains(., "今日穿搭")]')
  await page.waitForSelector('.top-slots[data-cat="top"]')

  const rows = await page.$$eval('.outfit-card[data-ids]', (cards) => cards.map((card) => card.dataset.cat))
  const topLabel = await page.$eval('.top-slots[data-cat="top"] .top-slot.add .ts-empty', (element) => element.innerText)
  const initialLayers = await page.$eval('.top-slots[data-cat="top"]', (element) => element.dataset.ids.split(' '))
  ok(!rows.includes('dress') && !(await page.$('.outfit-card[data-cat="dress"]')), '连衣裙没有独立分类卡', rows.join(','))
  ok(topLabel.includes('上衣/连衣裙'), '含裙成员的上衣卡加层标签合并显示', topLabel)
  ok(initialLayers.includes('top-knit') && initialLayers.includes('dress-knit'), '旧记录的连衣裙显示在上衣叠穿行', initialLayers.join(','))

  await page.click('.top-slots[data-cat="top"] .top-slot:not(.add)')
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .sub-tile[data-sub="__dress"]')
  const dressTile = await page.$eval('.sub-tile[data-sub="__dress"]', (element) => element.innerText.replace(/\n/g, ' '))
  ok(dressTile.includes('连衣裙') && dressTile.includes('2 件'), '连衣裙子类显示全部两条裙子', dressTile)
  await page.click('.sub-tile[data-sub="__dress"]')
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .pick-option')
  const dressOptions = await page.$$eval('.outfit-card.open[data-cat="top"] .pick-option', (options) => options.map((option) => option.dataset.id))
  ok(dressOptions.includes('dress-knit') && dressOptions.includes('dress-short') && !dressOptions.some((id) => id.startsWith('top-')), '连衣裙子类只列出连衣裙', dressOptions.join(','))

  await page.click('.sub-back')
  await page.click('.sub-tile[data-sub="knit"]')
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .pick-option')
  const knitOptions = await page.$$eval('.outfit-card.open[data-cat="top"] .pick-option', (options) => options.map((option) => option.dataset.id))
  ok(knitOptions.includes('top-knit') && !knitOptions.includes('dress-knit'), '上衣针织子类不混入针织连衣裙', knitOptions.join(','))
  await page.click('.oc-close')

  await page.click('.top-slots[data-cat="top"] .top-slot.add')
  await page.waitForSelector('.outfit-card.open[data-cat="top"] .sub-tile[data-sub="__dress"]')
  await page.click('.sub-tile[data-sub="__dress"]')
  await page.click('.outfit-card.open[data-cat="top"] .pick-option[data-id="dress-short"]')
  await page.waitForSelector('.top-slots[data-cat="top"]')
  let layerIds = await page.$eval('.top-slots[data-cat="top"]', (element) => element.dataset.ids.split(' '))
  const hasTopAndDress = layerIds.includes('top-knit') && layerIds.includes('dress-short')
  const bottomPicked = await page.$eval('.outfit-card[data-cat="bottom"]', (element) => element.dataset.ids)
  ok(hasTopAndDress && !bottomPicked, '加连衣裙保留已选上衣并移除下装', `${layerIds.join(',')} / bottom=${bottomPicked}`)

  await page.$eval('.top-slots[data-cat="top"] .top-slot:not(.add):nth-child(3) .ts-rm', (button) => button.click())
  await page.waitForFunction(() => document.querySelector('.top-slots[data-cat="top"]')?.dataset.ids.split(' ').length === 2)
  layerIds = await page.$eval('.top-slots[data-cat="top"]', (element) => element.dataset.ids.split(' '))
  ok(layerIds.length === 2 && layerIds.includes('top-knit') && layerIds.includes('dress-knit'), '减一层后保留原有上衣与连衣裙', layerIds.join(','))

  const addLayer = async (sub, id) => {
    const addButton = await page.$('.top-slots[data-cat="top"] .top-slot.add') ??
      await page.$('.outfit-card[data-cat="top"] .oc-step[data-act="add"]')
    await addButton.click()
    await page.waitForSelector(`.outfit-card.open[data-cat="top"] .sub-tile[data-sub="${sub}"]`)
    await page.click(`.outfit-card.open[data-cat="top"] .sub-tile[data-sub="${sub}"]`)
    await page.waitForSelector(`.outfit-card.open[data-cat="top"] .pick-option[data-id="${id}"]`)
    await page.click(`.outfit-card.open[data-cat="top"] .pick-option[data-id="${id}"]`)
    await page.waitForSelector('.top-slots[data-cat="top"]')
  }
  await addLayer('__dress', 'dress-short')
  await addLayer('tee_polo', 'top-tee')
  layerIds = await page.$eval('.top-slots[data-cat="top"]', (element) => element.dataset.ids.split(' '))
  const layerCount = await page.$$eval('.top-slots[data-cat="top"] .top-slot:not(.add)', (slots) => slots.length)
  const maxDisabled = await page.$eval('.top-slots[data-cat="top"] .top-slot.add', (button) => button.disabled)
  ok(layerCount === 4 && layerIds.includes('dress-short') && layerIds.includes('dress-knit') && maxDisabled, '连衣裙计入共享四层上限', layerIds.join(','))

  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite')
      const store = tx.objectStore('settings')
      const request = store.get('main')
      request.onsuccess = () => store.put({ ...request.result, value: { ...request.result.value, currentMember: 'test-b' } })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.click('xpath/.//button[contains(., "今日穿搭")]')
  await page.waitForSelector('.outfit-card[data-cat="top"] .oc-empty')
  const noDressLabel = await page.$eval('.outfit-card[data-cat="top"] .oc-empty', (element) => element.innerText)
  ok(noDressLabel.includes('选上衣') && !noDressLabel.includes('连衣裙'), '没有连衣裙的成员仍显示「上衣」', noDressLabel)
  ok(!(await page.$('.outfit-card[data-cat="dress"]')), '无连衣裙成员也没有独立连衣裙卡')
} catch (error) {
  console.error('❌ 异常:', error instanceof Error ? error.message : error)
  fail++
} finally {
  if (browser) await browser.close()
  server.close()
}

if (fail) process.exitCode = 1
else console.log('\n✅ 连衣裙与上衣分组 E2E 全部通过')
