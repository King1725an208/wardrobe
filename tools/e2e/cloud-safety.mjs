import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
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
  try {
    let file = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/wardrobe(?=\/|$)/, '')
    if (!file || file === '/') file = '/index.html'
    const resolved = path.resolve(DIST, `.${file}`)
    if (resolved !== DIST && !resolved.startsWith(`${DIST}${path.sep}`)) {
      res.writeHead(404).end()
      return
    }
    const body = await readFile(resolved)
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE_URL = `http://127.0.0.1:${server.address().port}/wardrobe/`

const cloud = new Map()
const putKeys = []
const deleteIds = []
const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII='
const members = [{ id: 'me', name: '我' }, { id: 'memberB', name: '测试B' }]
let failures = 0
let browser
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) failures++
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (predicate, timeout = 8000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await predicate()) return true
    await wait(50)
  }
  return false
}

const mockCloud = (page) => {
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
    const parsed = new URL(url)
    if (!parsed.pathname.includes('/api/backup/')) {
      if (parsed.hostname.endsWith('.volces.com')) return request.abort()
      return request.continue()
    }
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PUT,DELETE,OPTIONS',
      'access-control-allow-headers': 'Authorization,Content-Type',
      'content-type': 'application/json',
    }
    if (request.method() === 'OPTIONS') {
      return request.respond({ status: 200, headers, body: '{}' })
    }
    const marker = '/items/'
    if (!parsed.pathname.includes(marker)) {
      const items = [...cloud].map(([id, entry]) => ({ id, hash: entry.hash }))
      return request.respond({ status: 200, headers, body: JSON.stringify({ items }) })
    }
    const segment = decodeURIComponent(parsed.pathname.slice(parsed.pathname.lastIndexOf(marker) + marker.length))
    const [id, hash] = segment.split('__')
    if (request.method() === 'PUT') {
      cloud.set(id, { hash, body: JSON.parse(request.postData() ?? 'null') })
      putKeys.push(segment)
      return request.respond({ status: 200, headers, body: '{}' })
    }
    if (request.method() === 'DELETE') {
      cloud.delete(id)
      deleteIds.push(id)
      return request.respond({ status: 200, headers, body: '{}' })
    }
    const entry = cloud.get(id)
    if (entry && (!hash || entry.hash === hash)) {
      return request.respond({ status: 200, headers, body: JSON.stringify(entry.body) })
    }
    return request.respond({ status: 404, headers, body: JSON.stringify({ error: { message: 'missing' } }) })
  })
}

const makeItem = (id, ownerId = 'me', extra = {}) => ({
  id,
  ownerId,
  category: 'top',
  season: '春秋',
  colors: ['藏青'],
  styles: ['通勤'],
  brand: id,
  note: '',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  wearCount: 0,
  ...extra,
})

const seedDb = async (page, specs, settings) => page.evaluate(async ({ items, settingsValue }) => {
  const makePhoto = () => new Promise((resolve) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 32
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, 32, 32)
    context.fillStyle = '#456'
    context.fillRect(6, 6, 20, 20)
    canvas.toBlob(resolve, 'image/png')
  })
  const rows = await Promise.all(items.map(async (item) => ({ ...item, photo: await makePhoto() })))
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wardrobe')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const tx = db.transaction(['items', 'settings'], 'readwrite')
  rows.forEach((item) => tx.objectStore('items').put(item))
  tx.objectStore('settings').put({ key: 'main', value: settingsValue })
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}, { items: specs, settingsValue: settings })

const readItem = (page, id) => page.evaluate(async (itemId) => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wardrobe')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const row = await new Promise((resolve, reject) => {
    const request = db.transaction('items').objectStore('items').get(itemId)
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error)
  })
  db.close()
  return row && {
    id: row.id,
    ownerId: row.ownerId,
    subtype: row.subtype,
    note: row.note,
    stored: row.stored,
    updatedAt: row.updatedAt,
  }
}, id)

const readOutfit = (page, id) => page.evaluate(async (outfitId) => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wardrobe')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const row = await new Promise((resolve, reject) => {
    const request = db.transaction('outfits').objectStore('outfits').get(outfitId)
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error)
  })
  db.close()
  return row && { id: row.id, date: row.date, note: row.note, updatedAt: row.updatedAt }
}, id)

const readSettings = (page) => page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wardrobe')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const row = await new Promise((resolve, reject) => {
    const request = db.transaction('settings').objectStore('settings').get('main')
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => reject(request.error)
  })
  db.close()
  return row?.value ?? {}
})

const clickText = async (page, text) => {
  const button = await page.waitForSelector(`xpath/.//button[contains(normalize-space(.), ${JSON.stringify(text)})]`)
  await button.click()
}

const openSettings = async (page) => {
  await page.click('.tabbar button:nth-child(4)')
  await page.waitForSelector('.member-settings-list')
}

const switchMember = async (page, id, title) => {
  await page.click('.member-switch')
  await page.waitForSelector('.member-sheet')
  await page.click(`.member-sheet [data-member-id="${id}"]`)
  await page.waitForFunction((label) => document.querySelector('.member-heading h1')?.innerText.includes(label), {}, title)
}

const newPage = async (items, { autoBackup = false, currentMember = 'me' } = {}) => {
  cloud.clear()
  putKeys.length = 0
  deleteIds.length = 0
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  page.on('pageerror', (error) => {
    console.log('页面异常:', error.message)
    failures++
  })
  page.on('dialog', async (dialog) => {
    await dialog.accept()
  })
  await page.setRequestInterception(true)
  mockCloud(page)
  await page.goto(BASE_URL, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await seedDb(page, items, {
    autoBackup,
    removeBg: false,
    doubaoApiKey: 'stub-key',
    currentMember,
    members,
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  return { context, page }
}

const backupFromSettings = async (page) => {
  await openSettings(page)
  await clickText(page, '云备份')
  await page.waitForFunction(() => document.body.innerText.includes('云备份完成') || document.body.innerText.includes('没传上去'))
  return page.$eval('.page', (node) => node.innerText)
}

const restoreFromSettings = async (page) => {
  await openSettings(page)
  await clickText(page, '云恢复')
  await page.waitForFunction(() => document.body.innerText.includes('云恢复完成') || document.body.innerText.includes('没拿下来'))
  return page.$eval('.page', (node) => node.innerText)
}

const remoteItem = (id, ownerId, updatedAt, extra = {}) => ({
  id,
  ownerId,
  category: 'top',
  subtype: 'knit',
  season: '春秋',
  colors: ['藏青'],
  styles: ['通勤'],
  brand: id,
  note: 'cloud copy',
  createdAt: updatedAt - 1,
  updatedAt,
  wearCount: 0,
  photo: DATA_URL,
  ...extra,
})

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })

  {
    const { context, page } = await newPage([makeItem('b-item', 'memberB')], { autoBackup: true })
    await switchMember(page, 'memberB', '测试B的衣柜')
    await page.click('.card[data-item-id="b-item"] .card-img')
    await page.waitForSelector('.link.muted')
    await clickText(page, '收纳（换季收起）')
    await page.waitForFunction(async () => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open('wardrobe')
        request.onsuccess = () => resolve(request.result)
      })
      const row = await new Promise((resolve) => {
        const request = db.transaction('items').objectStore('items').get('b-item')
        request.onsuccess = () => resolve(request.result)
      })
      db.close()
      return row?.stored === true
    })
    await page.click('.back')
    await switchMember(page, 'me', '我的衣柜')
    ok((await readSettings(page)).currentMember === 'me', '自动备份触发前当前成员保持为 me')
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const autoKey = 'm_memberB_b-item'
    const autoUploaded = await until(() => cloud.get(autoKey)?.body?.stored === true)
    ok(autoUploaded && putKeys.some((key) => key.startsWith(`${autoKey}__`)), '当前成员为 me 时自动备份仍上传其他成员的修改', autoKey)

    await openSettings(page)
    const checkboxes = await page.$$('input[type="checkbox"]')
    await checkboxes[1].click()
    await page.waitForFunction(async () => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open('wardrobe')
        request.onsuccess = () => resolve(request.result)
      })
      const row = await new Promise((resolve) => {
        const request = db.transaction('settings').objectStore('settings').get('main')
        request.onsuccess = () => resolve(request.result)
      })
      db.close()
      return row?.value?.autoBackup === false
    })
    await page.click('.tabbar button:nth-child(1)')
    await switchMember(page, 'memberB', '测试B的衣柜')
    await clickText(page, '含收纳')
    await page.click('.card[data-item-id="b-item"] .card-img')
    await page.waitForSelector('.link.muted')
    await clickText(page, '已收纳 · 取出放回衣柜')
    await page.waitForFunction(async () => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open('wardrobe')
        request.onsuccess = () => resolve(request.result)
      })
      const row = await new Promise((resolve) => {
        const request = db.transaction('items').objectStore('items').get('b-item')
        request.onsuccess = () => resolve(request.result)
      })
      db.close()
      return !row?.stored
    })
    await page.click('.back')
    await switchMember(page, 'me', '我的衣柜')
    const manualText = await backupFromSettings(page)
    ok(
      cloud.get(autoKey)?.body?.stored !== true &&
        putKeys.some((key) => key.startsWith(`${autoKey}__`)) &&
        manualText.includes('全家衣服 1 件'),
      '手动云备份也上传其他成员的修改并按全家统计',
      manualText.slice(-100),
    )
    await context.close()
  }

  {
    const local = makeItem('conflict-item', 'me', { updatedAt: 1000, createdAt: 900 })
    const { context, page } = await newPage([local])
    const remote = remoteItem('conflict-item', 'me', 9000)
    cloud.set('conflict-item', { hash: 'deadbeef', body: remote })
    const text = await backupFromSettings(page)
    ok(
      !putKeys.some((key) => key.startsWith('conflict-item__')) &&
        cloud.get('conflict-item')?.body?.updatedAt === 9000 &&
        text.includes('云端有 1 件比本机新'),
      '较新的云端版本不被旧本机覆盖，摘要提示云端较新',
      text.slice(-120),
    )
    await context.close()
  }

  {
    const local = makeItem('stale-move', 'me', { updatedAt: 1000, createdAt: 900 })
    const { context, page } = await newPage([local])
    cloud.set('stale-move', {
      hash: 'aaaaaaaa',
      body: remoteItem('stale-move', 'me', 500),
    })
    cloud.set('m_memberB_stale-move', {
      hash: 'bbbbbbbb',
      body: remoteItem('stale-move', 'memberB', 3000),
    })
    const text = await backupFromSettings(page)
    ok(
      putKeys.some((key) => key.startsWith('stale-move__')) &&
        cloud.has('m_memberB_stale-move') &&
        !deleteIds.includes('m_memberB_stale-move') &&
        text.includes('云端有 1 件比本机新'),
      '旧设备重新上传后仍保留修订号较新的成员桶副本',
      text.slice(-110),
    )
    await context.close()
  }

  {
    const local = makeItem('old-import', 'me', { updatedAt: 100, createdAt: 90 })
    const { context, page } = await newPage([local])
    cloud.set('old-import', {
      hash: 'cccccccc',
      body: remoteItem('old-import', 'me', 200, { note: 'newer synced version' }),
    })
    await page.evaluate(() => {
      localStorage.setItem('cloudHash_me', JSON.stringify({ 'old-import': { h: 'cccccccc', r: 200 } }))
    })
    const text = await backupFromSettings(page)
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem('cloudHash_me') ?? '{}')['old-import'])
    ok(
      !putKeys.some((key) => key.startsWith('old-import__')) &&
        cloud.get('old-import')?.body?.note === 'newer synced version' &&
        text.includes('云端有 1 件比本机新') &&
        cached?.h === 'cccccccc' &&
        cached?.r === 200,
      '旧 JSON 导入的修订号不会覆盖缓存确认的较新云端版本',
      text.slice(-110),
    )
    await context.close()
  }

  {
    const { context, page } = await newPage([])
    const stale = remoteItem('stale-item', 'memberB', 2000, { subtype: 'old-copy' })
    const actual = remoteItem('stale-item', 'memberB', 3000, { subtype: 'knit' })
    cloud.set('stale-item', { hash: '11111111', body: stale })
    cloud.set('m_memberB_stale-item', { hash: '22222222', body: actual })
    const meText = await restoreFromSettings(page)
    ok(meText.includes('跳过其他成员的旧副本 1 件') && !(await readItem(page, 'stale-item')), '恢复 me 时跳过指向其他成员桶的旧副本', meText.slice(-110))

    await page.click('.tabbar button:nth-child(1)')
    await switchMember(page, 'memberB', '测试B的衣柜')
    const otherText = await restoreFromSettings(page)
    const restored = await readItem(page, 'stale-item')
    ok(
      otherText.includes('衣服 1 件') && restored?.ownerId === 'memberB' && restored?.subtype === 'knit',
      '切换到真实所属成员后恢复正确桶和 subtype',
      JSON.stringify(restored),
    )
    await context.close()
  }

  {
    const local = makeItem('newer-local', 'me', { note: '本机新内容', updatedAt: 9000, createdAt: 8000 })
    const { context, page } = await newPage([local])
    cloud.set('newer-local', {
      hash: '33333333',
      body: remoteItem('newer-local', 'me', 2000, { note: 'cloud copy' }),
    })
    const text = await restoreFromSettings(page)
    const kept = await readItem(page, 'newer-local')
    ok(text.includes('保留本机较新的 1 件') && kept?.note === '本机新内容', '恢复时保留 updatedAt 更大的本机记录', text.slice(-100))
    await context.close()
  }

  {
    const { context, page } = await newPage([])
    const outfit = {
      id: 'restored-outfit',
      date: '2024-03-15',
      itemIds: [],
      note: 'cloud outfit',
      createdAt: 1000,
      updatedAt: 2000,
      ownerId: 'me',
    }
    cloud.set('outfit_restored-outfit', { hash: 'dddddddd', body: outfit })
    const text = await restoreFromSettings(page)
    const restored = await readOutfit(page, outfit.id)
    await page.click('.tabbar button:nth-child(2)')
    await page.waitForSelector('.outfit')
    const visibleOutfits = await page.$$eval('.outfit', (nodes) => nodes.length)
    ok(
      text.includes('穿搭 1 条') &&
        restored?.updatedAt === 2000 &&
        restored?.note === 'cloud outfit' &&
        visibleOutfits === 1,
      '恢复穿搭保留云端修订号且刷新后进入历史记录',
      JSON.stringify({ restored, visibleOutfits }),
    )
    await context.close()
  }

  {
    const { context, page } = await newPage([makeItem('other-me'), makeItem('move-item')])
    await backupFromSettings(page)
    ok(cloud.has('move-item'), '移动前 me 桶已有裸 key 备份')
    await page.click('.tabbar button:nth-child(1)')
    await page.click('.tool-wrap > button')
    await page.waitForSelector('.tool-menu')
    await clickText(page, '移动')
    await page.click('.card[data-item-id="move-item"] .card-select-overlay')
    await clickText(page, '移到 测试B')
    await page.waitForFunction(() => !document.querySelector('.card[data-item-id="move-item"]'))
    const text = await backupFromSettings(page)
    ok(
      cloud.has('m_memberB_move-item') &&
        !cloud.has('move-item') &&
        deleteIds.includes('move-item') &&
        text.includes('清理旧副本 1 件'),
      '经移动 UI 后备份到成员桶并删除 me 桶旧副本',
      text.slice(-110),
    )
    await context.close()
  }
} catch (error) {
  console.error(error)
  failures++
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}

if (failures) process.exitCode = 1
else console.log('cloud-safety: 全部检查通过')
