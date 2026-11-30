// 衣柜多选重新抠图 E2E：确认从 originalPhoto 入队、完成后换主图且保留原图。
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

let genCalls = 0
let genDelay = 600
const TINY_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const stub = createServer((req, res) => {
  res.on('error', () => {})
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    res.end()
    return
  }
  req.resume()
  req.on('end', () => {
    const headers = { ...CORS, 'Content-Type': 'application/json' }
    if (req.url?.endsWith('/images/generations')) {
      genCalls++
      setTimeout(() => {
        try {
          res.writeHead(200, headers)
          res.end(JSON.stringify({ data: [{ b64_json: TINY_B64 }] }))
        } catch { /* 页面已关闭 */ }
      }, genDelay).unref()
      return
    }
    res.writeHead(404, headers)
    res.end('{}')
  })
})

const staticServer = createServer(async (req, res) => {
  try {
    let pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (pathname === '/') pathname = '/wardrobe/'
    if (pathname.endsWith('/')) pathname += 'index.html'
    const rel = pathname.replace(/^\/wardrobe\//, '')
    const file = path.resolve(DIST, `./${rel}`)
    if (file !== DIST && !file.startsWith(`${DIST}${path.sep}`)) {
      res.writeHead(404).end()
      return
    }
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})

await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve))
await new Promise((resolve) => staticServer.listen(0, '127.0.0.1', resolve))
const stubBase = `http://127.0.0.1:${stub.address().port}/api/plan/v3`
const appUrl = `http://127.0.0.1:${staticServer.address().port}/wardrobe/`

const waitFor = async (fn, what, timeout = 15000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`超时等待：${what}`)
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  const dialogs = []
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() })
    if (dialog.type() === 'confirm') await dialog.accept()
    else await dialog.dismiss()
  })
  page.on('pageerror', (error) => console.log('[pageerror]', error.message))

  await page.goto(appUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('xpath/.//button[contains(., "衣柜")]')
  await page.evaluate(async (proxy) => {
    const makePhoto = (background, garment) => new Promise((resolve) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 200
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = background
      ctx.fillRect(0, 0, 200, 200)
      ctx.fillStyle = garment
      ctx.fillRect(48, 24, 104, 152)
      canvas.toBlob(resolve, 'image/png')
    })
    const [damagedA, damagedB, damagedNoOriginal, originalA, originalB, originalPlain, damagedEdit, originalEdit] = await Promise.all([
      makePhoto('#f4f0f1', '#efcbd2'),
      makePhoto('#f3f1ef', '#d9d9df'),
      makePhoto('#f4f0f1', '#e5d7cf'),
      makePhoto('#485f78', '#d85c79'),
      makePhoto('#425f52', '#4772bd'),
      makePhoto('#ffffff', '#333333'),
      makePhoto('#f2ede8', '#cbc2b4'),
      makePhoto('#514c69', '#e1a64e'),
    ])
    const now = Date.now()
    const base = {
      category: 'top',
      season: '春秋',
      colors: ['粉'],
      styles: ['休闲'],
      createdAt: now,
      wearCount: 0,
    }
    const rows = [
      { ...base, id: 'recut-a', photo: damagedA, originalPhoto: originalA },
      { ...base, id: 'recut-b', photo: damagedB, originalPhoto: originalB, createdAt: now + 1 },
      { ...base, id: 'recut-no-original', photo: damagedNoOriginal, createdAt: now + 2 },
      { ...base, id: 'recut-plain', photo: damagedA, originalPhoto: originalPlain, createdAt: now + 3 },
      { ...base, id: 'recut-edit', photo: damagedEdit, originalPhoto: originalEdit, createdAt: now + 4 },
    ]
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['items', 'settings'], 'readwrite')
      rows.forEach((item) => tx.objectStore('items').put(item))
      tx.objectStore('settings').put({
        key: 'main',
        value: { doubaoApiKey: 'recut-test-key', aiProxyUrl: proxy, removeBg: false },
      })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, stubBase)

  await page.reload({ waitUntil: 'networkidle0' })
  await page.click('xpath/.//button[contains(., "衣柜")]')
  await page.waitForSelector('.card[data-item-id="recut-a"]')

  const readState = () => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'bgTasks', 'settings'], 'readonly')
    const read = (request) => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const [items, tasks, settingsRow] = await Promise.all([
      read(tx.objectStore('items').getAll()),
      read(tx.objectStore('bgTasks').getAll()),
      read(tx.objectStore('settings').get('main')),
    ])
    db.close()
    const hash = async (blob) => {
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    }
    const mapped = await Promise.all(items.map(async (item) => ({
      id: item.id,
      photoHash: await hash(item.photo),
      originalHash: item.originalPhoto ? await hash(item.originalPhoto) : null,
      hasOriginal: !!item.originalPhoto,
      note: item.note,
    })))
    return {
      items: mapped,
      tasks: tasks.length,
      taskIds: tasks.map((task) => task.itemId),
      removeBg: settingsRow?.value?.removeBg,
    }
  })

  const before = await readState()
  const beforeItems = new Map(before.items.map((item) => [item.id, item]))
  check('测试设置关闭了自动去背景', before.removeBg === false)
  check('测试衣物包含目标原图与一件无原图衣物', ['recut-a', 'recut-b', 'recut-plain'].every((id) => beforeItems.get(id)?.hasOriginal) && !beforeItems.get('recut-no-original')?.hasOriginal)

  await page.click('.tool-wrap > button')
  await page.waitForSelector('.tool-menu')
  await page.click('xpath/.//div[contains(@class, "tool-menu")]//button[contains(., "重新抠图")]')
  const disabledOverlay = await page.$eval('.card[data-item-id="recut-no-original"] .card-select-overlay', (button) => ({
    disabled: button.disabled,
    classDisabled: button.classList.contains('card-select-disabled'),
    label: button.getAttribute('aria-label'),
  }))
  check(
    '没有原图的衣物在重新抠图模式下不可选',
    disabledOverlay.disabled && disabledOverlay.classDisabled && disabledOverlay.label === '没有原图，不能重新抠图',
  )

  await page.click('.card[data-item-id="recut-a"] .card-select-overlay')
  await page.click('.card[data-item-id="recut-b"] .card-select-overlay')
  await page.waitForFunction(() => document.querySelector('.recut-banner')?.innerText.includes('已选 2 件（约 0.2 元）'))
  check('重新抠图模式可选中两件且费用估算正确', true)

  await page.click('.recut-banner button:first-child')
  await waitFor(() => genCalls === 2, '两次 Seedream 生成调用')
  await page.waitForFunction(() => document.body.innerText.includes('抠图中 2 件…'))
  check('显式重新抠图绕过 removeBg=false，并显示抠图中件数', genCalls === 2, `genCalls=${genCalls}`)

  await waitFor(async () => {
    const state = await readState()
    const byId = new Map(state.items.map((item) => [item.id, item]))
    return state.tasks === 0 && ['recut-a', 'recut-b'].every((id) => byId.get(id)?.photoHash !== beforeItems.get(id)?.photoHash)
  }, '两件换图且队列清空')
  const after = await readState()
  const afterItems = new Map(after.items.map((item) => [item.id, item]))
  check('两件衣物的主图均已替换', ['recut-a', 'recut-b'].every((id) => afterItems.get(id)?.photoHash !== beforeItems.get(id)?.photoHash))
  check('重新抠图保留两件衣物的原照片字节', ['recut-a', 'recut-b'].every((id) => afterItems.get(id)?.originalHash === beforeItems.get(id)?.originalHash))
  check('后台 bgTasks 队列已清空', after.tasks === 0)
  await waitFor(
    () => page.evaluate(() => !document.querySelector('.bg-pending') && !document.body.innerText.includes('抠图中')),
    '抠图中角标消失',
  )
  check('抠图完成后卡片角标和抠图中提示消失', true)
  check('确认提示按两件和估算费用显示', dialogs.length === 1 && dialogs[0].type === 'confirm' && dialogs[0].message.includes('重新抠 2 件（约 0.2 元）'))
  check('入队提示说明完成后自动换图', await page.evaluate(() => document.body.innerText.includes('已加入抠图队列 2 件，完成后自动换图')))

  const plainCorner = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const item = await new Promise((resolve, reject) => {
      const request = db.transaction('items').objectStore('items').get('recut-plain')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    db.close()
    const bitmap = await createImageBitmap(item.originalPhoto)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    const pixel = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3))
    bitmap.close()
    return pixel
  })
  check('重新抠图原照片确为白底', plainCorner.every((channel) => channel === 255), plainCorner.join(','))
  await page.click('.tool-wrap > button')
  await page.waitForSelector('.tool-menu')
  await page.click('xpath/.//div[contains(@class, "tool-menu")]//button[contains(., "重新抠图")]')
  await page.click('.card[data-item-id="recut-plain"] .card-select-overlay')
  await page.waitForFunction(() => document.querySelector('.recut-banner')?.innerText.includes('已选 1 件（约 0.1 元）'))
  await page.click('.recut-banner button:first-child')
  await waitFor(() => genCalls === 3, '白底原照片也调用 Seedream')
  await waitFor(async () => {
    const state = await readState()
    const item = state.items.find((row) => row.id === 'recut-plain')
    return state.tasks === 0 && item?.photoHash !== beforeItems.get('recut-plain')?.photoHash
  }, '白底原照片重新生成并替换主图')
  const afterPlain = await readState()
  check('白底原照片在手动重新抠图时仍发送生成请求', genCalls === 3)
  check(
    '白底原照片重抠后字节保持不变',
    afterPlain.items.find((item) => item.id === 'recut-plain')?.originalHash === beforeItems.get('recut-plain')?.originalHash,
  )
  await waitFor(
    () => page.evaluate(() => !document.querySelector('.bg-pending') && !document.body.innerText.includes('抠图中')),
    '白底原照片重抠完成',
  )

  const generationBeforeDelete = genCalls
  const deleteIds = ['recut-a', 'recut-b', 'recut-plain']
  genDelay = 5000
  await page.click('.tool-wrap > button')
  await page.waitForSelector('.tool-menu')
  await page.click('xpath/.//div[contains(@class, "tool-menu")]//button[contains(., "重新抠图")]')
  for (const id of deleteIds) await page.click(`.card[data-item-id="${id}"] .card-select-overlay`)
  await page.waitForFunction(() => document.querySelector('.recut-banner')?.innerText.includes('已选 3 件'))
  await page.click('.recut-banner button:first-child')
  await waitFor(() => genCalls === generationBeforeDelete + 2, '前两件进入并发生成')
  await waitFor(async () => {
    const state = await readState()
    return deleteIds.every((id) => state.taskIds.includes(id))
  }, '三件抠图任务均已入队')
  check('并发池已启动前两件，第三件仍在等待队列', genCalls === generationBeforeDelete + 2)
  await page.click('.card[data-item-id="recut-plain"] .card-img')
  await page.waitForSelector('button.danger')
  await page.click('button.danger')
  await waitFor(async () => !(await readState()).items.some((item) => item.id === 'recut-plain'), '通过衣物详情删除第三件')
  check('第三件任务开始前已从衣柜删除', !(await readState()).items.some((item) => item.id === 'recut-plain'))
  await waitFor(async () => {
    const state = await readState()
    return state.tasks === 0 && genCalls === generationBeforeDelete + 2
  }, '已删除衣物的排队任务清除且未调用生成', 20000)
  const afterDelete = await readState()
  check('已删除衣物的任务被清除且未产生第三次生成', afterDelete.tasks === 0 && genCalls === generationBeforeDelete + 2)
  await waitFor(
    () => page.evaluate(() => !document.querySelector('.bg-pending') && !document.body.innerText.includes('抠图中')),
    '三件批量任务结束',
  )

  const generationBeforeEdit = genCalls
  const beforeEdit = await readState()
  const oldEditPhoto = beforeEdit.items.find((item) => item.id === 'recut-edit')?.photoHash
  genDelay = 2500
  await page.click('.tool-wrap > button')
  await page.waitForSelector('.tool-menu')
  await page.click('xpath/.//div[contains(@class, "tool-menu")]//button[contains(., "重新抠图")]')
  await page.click('.card[data-item-id="recut-edit"] .card-select-overlay')
  await page.waitForFunction(() => document.querySelector('.recut-banner')?.innerText.includes('已选 1 件'))
  await page.click('.recut-banner button:first-child')
  await waitFor(() => genCalls === generationBeforeEdit + 1, '编辑测试的抠图请求开始')
  await page.click('.card[data-item-id="recut-edit"] .card-img')
  await page.waitForSelector('xpath/.//button[contains(., "保存修改")]')
  await waitFor(async () => {
    const state = await readState()
    return state.items.find((item) => item.id === 'recut-edit')?.photoHash !== oldEditPhoto
  }, '详情页打开期间抠图完成')
  const editCutout = (await readState()).items.find((item) => item.id === 'recut-edit')?.photoHash
  check('详情编辑页打开期间后台完成并替换主图', !!editCutout && editCutout !== oldEditPhoto)

  const noteInput = 'xpath/.//label[contains(., "备注")]/following-sibling::input[1]'
  await page.click(noteInput)
  await page.type(noteInput, '重抠后补充备注')
  await page.click('xpath/.//button[contains(., "保存修改")]')
  await page.waitForSelector('.card[data-item-id="recut-edit"]')
  const afterEdit = await readState()
  const editedItem = afterEdit.items.find((item) => item.id === 'recut-edit')
  check('保存备注后保留后台生成的新主图', editedItem?.photoHash === editCutout)
  check('详情编辑保存备注成功', editedItem?.note === '重抠后补充备注')
  check('详情编辑期间的后台任务已清空', afterEdit.tasks === 0)
} catch (error) {
  console.error('❌ 异常:', error instanceof Error ? error.message : error)
  checks.push({ name: '测试执行异常', ok: false })
} finally {
  await browser.close()
  stub.close()
  staticServer.close()
}

const failed = checks.filter((entry) => !entry.ok)
if (failed.length) {
  console.error(`\n❌ ${failed.length} 项未过`)
  process.exit(1)
}
console.log(`\n✅ 多选重新抠图 E2E 全部通过（${checks.length} 项）`)
