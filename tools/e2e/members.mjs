// 家庭成员衣柜隔离、迁移和云备份 E2E。先 npm run build，再运行本脚本。
import { createServer, request as httpRequest } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = path.resolve(ROOT, 'dist')
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const SHOT_DIR = process.env.SHOT_DIR || '/tmp/shots'
await mkdir(SHOT_DIR, { recursive: true })

const cloud = new Map()
const putKeys = []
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
    if (file === '/' || file === '') file = '/index.html'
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

let failures = 0
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) failures++
}

const traversalStatus = await new Promise((resolve, reject) => {
  const request = httpRequest({
    hostname: '127.0.0.1',
    port: server.address().port,
    path: '/wardrobe/%2e%2e/%2e%2e/package.json',
  }, (response) => {
    response.resume()
    response.on('end', () => resolve(response.statusCode))
  })
  request.on('error', reject)
  request.end()
})
ok(traversalStatus === 404, '成员 E2E 静态服务拒绝 dist 外的路径')

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
  const promptAnswers = []
  const dialogs = []
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() })
    if (dialog.type() === 'prompt') await dialog.accept(promptAnswers.shift() ?? '')
    else await dialog.accept()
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

    const parsed = new URL(url)
    if (parsed.pathname.includes('/api/backup/')) {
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
        const entries = [...cloud].map(([id, value]) => ({ id, hash: value.hash }))
        return request.respond({ status: 200, headers: corsHeaders, body: JSON.stringify({ items: entries }) })
      }
      const segment = decodeURIComponent(parsed.pathname.slice(parsed.pathname.lastIndexOf(marker) + marker.length))
      // 与真实服务端一致：按 '__' 切分，取第一段为条目 id、第二段为内容 hash，并校验格式。
      // 旧实现用 lastIndexOf 会掩盖「成员前缀里的 __ 把 hash 切错」这类 bug，这里故意对齐真实行为。
      const parts = segment.split('__')
      const id = parts[0]
      const hash = parts[1]
      const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
      const HASH_RE = /^[a-f0-9]{8,64}$/
      if (!ID_RE.test(id)) {
        return request.respond({ status: 400, headers: corsHeaders, body: JSON.stringify({ error: { message: '衣服 id 格式不对' } }) })
      }
      if (request.method() === 'PUT') {
        if (!HASH_RE.test(hash ?? '')) {
          return request.respond({ status: 400, headers: corsHeaders, body: JSON.stringify({ error: { message: '缺少内容 hash' } }) })
        }
        cloud.set(id, { hash, body: JSON.parse(request.postData() ?? 'null') })
        putKeys.push(segment)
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

  await page.goto(BASE_URL, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.evaluate(async () => {
    const mk = (color) =>
      new Promise((resolve) => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 200
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, 200, 200)
        ctx.fillStyle = color
        ctx.fillRect(40, 30, 120, 140)
        canvas.toBlob(resolve, 'image/png')
      })
    const spec = [
      ['top-a', 'top', '#243859', ['藏青'], ['通勤']],
      ['top-b', 'top', '#b43f52', ['红'], ['休闲']],
      ['top-c', 'top', '#527c4a', ['浅绿'], ['甜美']],
      ['bottom-a', 'bottom', '#90724e', ['卡其'], ['通勤']],
      ['bottom-b', 'bottom', '#3f536a', ['藏青'], ['休闲']],
      ['bottom-c', 'bottom', '#7b493a', ['咖啡'], ['甜美']],
      ['shoes-a', 'shoes', '#191919', ['黑'], []],
      ['outerwear-a', 'outerwear', '#6c6456', ['灰'], ['通勤']],
    ]
    const rows = []
    for (const [i, [id, category, color, colors, styles]] of spec.entries()) {
      rows.push({
        id,
        photo: await mk(color),
        category,
        season: '春秋',
        colors,
        styles,
        brand: `测试衣物${i + 1}`,
        createdAt: Date.now() - i,
        wearCount: 0,
      })
    }
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'settings'], 'readwrite')
    rows.forEach((row) => tx.objectStore('items').put(row))
    tx.objectStore('settings').put({ key: 'main', value: { autoBackup: false, removeBg: false } })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })

  const readStore = (store) =>
    page.evaluate(async (name) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('wardrobe')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const rows = await new Promise((resolve, reject) => {
        const request = db.transaction(name).objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      db.close()
      return rows
    }, store)
  const readSettings = async () => {
    const row = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('wardrobe')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const value = await new Promise((resolve, reject) => {
        const request = db.transaction('settings').objectStore('settings').get('main')
        request.onsuccess = () => resolve(request.result ?? null)
        request.onerror = () => reject(request.error)
      })
      db.close()
      return value
    })
    return row?.value ?? {}
  }
  const clickText = async (text) => {
    const button = await page.waitForSelector(`xpath/.//button[contains(normalize-space(.), ${JSON.stringify(text)})]`)
    await button.click()
  }
  const screenshot = async (name) => page.screenshot({ path: path.join(SHOT_DIR, name) })
  const openMemberSheet = async () => {
    await page.click('.member-switch')
    await page.waitForSelector('.member-sheet')
  }
  const switchMember = async (id, name) => {
    await openMemberSheet()
    const button = await page.waitForSelector(`.member-sheet [data-member-id="${id}"]`)
    await button.click()
    await page.waitForFunction((label) => document.querySelector('.member-heading h1')?.innerText.includes(label), {}, name)
  }
  const openSettings = async () => {
    await page.click('.tabbar button:nth-child(4)')
    await page.waitForSelector('.member-settings-list')
  }

  const initial = await page.$eval('.member-heading h1', (node) => node.innerText)
  ok(initial.includes('我的衣柜') && initial.includes('8 件'), '旧数据（缺少 ownerId）归属默认成员并正确计数', initial.replace(/\n/g, ' '))
  ok((await readStore('items')).every((item) => item.ownerId === undefined), 'seed 衣物均没有 ownerId')
  await screenshot('members-wardrobe.png')

  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'settings'], 'readwrite')
    tx.objectStore('items').put({
      id: 'orphan-owner',
      category: 'top',
      season: '春秋',
      colors: ['黑'],
      styles: ['通勤'],
      brand: '孤儿衣物',
      createdAt: Date.now() + 1,
      wearCount: 0,
      ownerId: 'zzz',
    })
    tx.objectStore('settings').put({ key: 'main', value: { autoBackup: false, removeBg: false } })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await openMemberSheet()
  const orphanMember = await page.$('.member-sheet [data-member-id="zzz"]')
  const orphanMemberText = orphanMember ? await orphanMember.evaluate((button) => button.innerText) : ''
  ok(orphanMemberText.includes('成员2') && orphanMemberText.includes('1 件'), '加载时为未知 ownerId 自动建立成员条目')
  if (orphanMember) await orphanMember.click()
  await page.waitForFunction(() => document.querySelector('.member-heading h1')?.innerText.includes('成员2的衣柜'))
  ok(!!(await page.$('.card[data-item-id="orphan-owner"]')), '切换到自动建立的成员后可见孤儿衣物')
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'settings'], 'readwrite')
    tx.objectStore('items').delete('orphan-owner')
    const settingsStore = tx.objectStore('settings')
    const request = settingsStore.get('main')
    request.onsuccess = () => {
      const value = { ...request.result.value }
      delete value.members
      delete value.currentMember
      settingsStore.put({ key: 'main', value })
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForFunction(() => document.querySelector('.member-heading h1')?.innerText.includes('我的衣柜'))

  await openMemberSheet()
  promptAnswers.push('测试B')
  await clickText('加一个成员')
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
    return row?.value?.members?.some((member) => member.name === '测试B')
  })
  const memberB = (await readSettings()).members.find((member) => member.name === '测试B')
  ok(!!memberB && !!(await page.$(`.member-sheet [data-member-id="${memberB.id}"]`)), '切换面板可添加合成成员 测试B')
  promptAnswers.push('测试长名字成员')
  await clickText('加一个成员')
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
    return row?.value?.members?.some((member) => member.name === '测试长名字成员')
  })
  const longMember = (await readSettings()).members.find((member) => member.name === '测试长名字成员')
  ok(!!longMember && (await readSettings()).members.length === 3, '可添加第三位合成成员用于窄屏标题布局验证')
  await (await page.$(`.member-sheet [data-member-id="${longMember.id}"]`)).click()
  await page.waitForFunction(() => document.querySelector('.member-heading h1')?.innerText.includes('测试长名字成员的衣柜'))
  await openMemberSheet()
  const headerLayout = await page.evaluate(() => {
    const rect = (selector) => {
      const { top, bottom } = document.querySelector(selector).getBoundingClientRect()
      return { top, bottom }
    }
    return {
      title: rect('.member-heading h1'),
      switch: rect('.member-switch'),
      actions: rect('.member-bar-right'),
      text: document.querySelector('.member-heading h1').innerText,
    }
  })
  ok(
    headerLayout.text.includes('测试长名字成员的衣柜') &&
      Math.abs(headerLayout.title.top - headerLayout.switch.top) <= 4 &&
      headerLayout.actions.top > headerLayout.switch.top,
    '390px 下长标题与切换按钮同排，操作按钮折至下一行',
    JSON.stringify(headerLayout),
  )
  await screenshot('members-switch.png')
  await (await page.$(`.member-sheet [data-member-id="${longMember.id}"]`)).click()
  await page.waitForSelector('.member-sheet', { hidden: true })
  const empty = await page.$eval('.page', (node) => node.innerText)
  ok(empty.includes('测试长名字成员的衣柜') && empty.includes('还没有衣服'), '切换到长名称成员后显示独立空衣柜')

  await switchMember('me', '我的衣柜')
  await page.click('.tool-wrap > button')
  await page.waitForSelector('.tool-menu')
  await clickText('移动')
  await page.waitForSelector('.move-banner')
  await page.click('.card[data-item-id="top-a"] .card-select-overlay')
  await page.click('.card[data-item-id="bottom-a"] .card-select-overlay')
  const selectedCount = await page.$eval('.move-banner', (node) => node.innerText)
  ok(selectedCount.includes('已选 2 件'), '批量移动模式可选择两件衣物')
  await screenshot('members-move.png')
  await clickText('移到 测试B')
  await page.waitForFunction(() => document.querySelector('.member-heading h1 .muted')?.innerText.includes('6 件'))
  const moved = await readStore('items')
  ok(moved.find((item) => item.id === 'top-a')?.ownerId === memberB.id && moved.find((item) => item.id === 'bottom-a')?.ownerId === memberB.id, '移动时更新两件衣物的 ownerId')
  ok((await page.$eval('.member-heading h1 .muted', (node) => node.innerText)).includes('6 件'), '移出两件后默认成员计数减二')

  await switchMember(memberB.id, '测试B的衣柜')
  ok((await page.$eval('.member-heading h1 .muted', (node) => node.innerText)).includes('2 件'), '测试B衣柜显示移入的两件衣物')
  await page.click('.tabbar button:nth-child(2)')
  await page.waitForSelector('.rec')
  await page.waitForSelector('.rec-btns button.primary')
  await page.waitForFunction(() => document.querySelector('.wx')?.innerText.includes('小雨'))
  await screenshot('members-today.png')
  const saveToday = await page.$('.rec-btns button.primary')
  await saveToday.evaluate((button) => button.scrollIntoView({ block: 'center' }))
  await saveToday.click()
  await page.waitForFunction(async (ownerId) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const rows = await new Promise((resolve) => {
      const request = db.transaction('outfits').objectStore('outfits').getAll()
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return rows.some((outfit) => outfit.ownerId === ownerId)
  }, {}, memberB.id)
  const outfits = await readStore('outfits')
  ok(
    outfits.length === 1 &&
      outfits[0].ownerId === memberB.id &&
      outfits[0].itemIds.includes('top-a') &&
      outfits[0].itemIds.includes('bottom-a'),
    '今日穿搭记录保存当前成员 ownerId 和所选衣物',
  )

  await switchMember('me', '我 · 今日穿搭')
  const todayButton = await page.$eval('.rec-btns button.primary', (button) => button.innerText)
  const visibleHistory = await page.$$eval('.outfit', (nodes) => nodes.length)
  ok(todayButton.includes('就穿这套') && visibleHistory === 0, '切回默认成员后不预填其他成员穿搭且历史为空', `${todayButton}；历史 ${visibleHistory} 条`)

  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  await page.click('.card[data-item-id="top-b"] .card-img')
  await page.waitForSelector('.page label')
  const belongs = await page.$eval('.page', (node) => node.innerText.includes('属于'))
  ok(belongs, '成员数大于一时衣物详情显示归属选择')
  await page.$$eval('.chips button', (buttons) => {
    buttons.find((button) => button.innerText.includes('测试B'))?.click()
  })
  await page.waitForFunction(async (id, ownerId) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get(id)
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return item?.ownerId === ownerId
  }, {}, 'top-b', memberB.id)
  ok((await readStore('items')).find((item) => item.id === 'top-b')?.ownerId === memberB.id, 'ItemDetail 归属 chip 即时转移衣物')
  await page.click('.page button.back')
  await page.waitForSelector('.member-heading h1')
  await switchMember(memberB.id, '测试B的衣柜')

  await page.click('.tabbar button:nth-child(3)')
  await page.waitForFunction(() => document.querySelector('.page h1')?.innerText.includes('录入衣服'))
  const photoPath = path.join(os.tmpdir(), 'members-e2e.jpg')
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 400
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f4d220'
    ctx.fillRect(0, 0, 160, 400)
    ctx.fillStyle = '#245ec4'
    ctx.fillRect(160, 0, 160, 400)
    ctx.fillStyle = '#d62282'
    ctx.fillRect(80, 120, 160, 160)
    return canvas.toDataURL('image/jpeg', 0.86)
  })
  await writeFile(photoPath, Buffer.from(dataUrl.split(',')[1], 'base64'))
  const gallery = await page.$('.page input[type="file"][multiple]')
  await gallery.uploadFile(photoPath)
  await page.waitForSelector('.preview')
  await new Promise((resolve) => setTimeout(resolve, 400))
  if (await page.$('.dup-hint')) await clickText('不是重复，继续识别')
  await clickText('保存到衣柜')
  await page.waitForSelector('.member-heading h1')
  await page.waitForFunction(() => document.querySelector('.member-heading h1 .muted')?.innerText.includes('4 件'))
  const newItem = (await readStore('items')).sort((a, b) => b.createdAt - a.createdAt)[0]
  ok(newItem.ownerId === memberB.id, '在当前成员下新录入衣物自动继承 ownerId')

  await openSettings()
  promptAnswers.push('测试空')
  await clickText('加成员')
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
    return row?.value?.members?.some((member) => member.name === '测试空')
  })
  const emptyMember = (await readSettings()).members.find((member) => member.name === '测试空')
  await page.evaluate(() => window.scrollTo(0, 0))
  await screenshot('members-settings.png')
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  await switchMember(emptyMember.id, '测试空的衣柜')
  await openSettings()

  const dialogStart = dialogs.length
  await page.click(`.member-settings-row[data-member-id="${memberB.id}"] button:last-child`)
  ok(dialogs.slice(dialogStart).some((dialog) => dialog.type === 'alert' && dialog.message === '先把 TA 的衣服移到别人那里再删除'), '有衣物或穿搭的成员不能删除')
  await page.click(`.member-settings-row[data-member-id="${emptyMember.id}"] button:last-child`)
  await page.waitForFunction(async (id) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const row = await new Promise((resolve) => {
      const request = db.transaction('settings').objectStore('settings').get('main')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return !row?.value?.members?.some((member) => member.id === id)
  }, {}, emptyMember.id)
  ok(!(await readSettings()).members.some((member) => member.id === emptyMember.id), '空成员确认后可以删除')
  ok((await readSettings()).currentMember === 'me', '删除当前空成员后切回默认成员')

  await clickText('云备份')
  await page.waitForFunction(() => document.body.innerText.includes('云备份完成'))
  const remoteMembers = cloud.get('meta_members')?.body?.members
  const backupText = await page.$eval('.page', (node) => node.innerText)
  const allLocalItems = await readStore('items')
  const allLocalOutfits = await readStore('outfits')
  ok(putKeys.some((key) => /^meta_members__[a-f0-9]+$/.test(key)), '云备份使用 meta_members__<hash> 上传成员元数据')
  ok(remoteMembers?.some((member) => member.id === memberB.id && member.name === '测试B'), 'meta_members 保存成员 id/name')
  ok(
    backupText.includes(`全家衣服 ${allLocalItems.length} 件、穿搭 ${allLocalOutfits.length} 条`),
    '云备份统计全家衣物/穿搭，不把成员元数据计入件数',
    backupText,
  )

  // 非默认成员（带 m_<id>_ 前缀）的云备份：服务端按 '__' 切分，前缀只能用单下划线，
  // 否则 hash 会被切错报「缺少内容 hash」。这里验证带前缀成员能备份成功且 key 格式正确。
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  await switchMember(memberB.id, '测试B的衣柜')
  await openSettings()
  await clickText('云备份')
  await page.waitForFunction(() => document.body.innerText.includes('云备份完成'))
  const memberBBackupText = await page.$eval('.page', (node) => node.innerText)
  ok(memberBBackupText.includes('云备份完成'), '非默认成员云备份完成', memberBBackupText)
  const memberBEntries = [...cloud.entries()].filter(([id]) => id.startsWith(`m_${memberB.id}_`))
  ok(memberBEntries.length > 0, '非默认成员云端存在带 m_<id>_ 前缀的条目', memberBEntries.slice(0, 3).map(([id]) => id).join(', '))
  ok(
    memberBEntries.every(([id, entry]) =>
      /^[A-Za-z0-9_-]{1,64}$/.test(id) && /^[a-f0-9]{8,64}$/.test(entry.hash),
    ),
    '非默认成员条目 key/hash 合法且前缀没有 __ 分隔符',
    memberBEntries.slice(0, 3).map(([id, entry]) => `${id}__${entry.hash}`).join(', '),
  )
  ok(![...cloud.keys()].some((key) => key.startsWith(`m_${memberB.id}__`)), '非默认成员不再使用旧的 m_<id>__ 前缀')
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  await switchMember('me', '我的衣柜')
  await openSettings()

  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction('settings', 'readwrite')
    const store = tx.objectStore('settings')
    const row = await new Promise((resolve, reject) => {
      const request = store.get('main')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    store.put({
      ...row,
      value: {
        ...row.value,
        members: [{ id: 'me', name: '我' }, { id: 'local-only', name: '测试本地' }],
        currentMember: 'me',
      },
    })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await openSettings()
  const restoreButton = await page.waitForSelector('xpath/.//button[contains(normalize-space(.), "云恢复")]')
  await restoreButton.evaluate((button) => button.scrollIntoView({ block: 'center' }))
  await restoreButton.click()
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('.photo-btn')].find((node) => node.innerText.includes('云恢复'))
    return button && !button.disabled
  })
  const restored = await readSettings()
  const restoreText = await page.$eval('.page', (node) => node.innerText)
  ok(restoreText.includes('云恢复完成'), '云恢复成功', restoreText)
  ok(restored.members.some((member) => member.id === memberB.id && member.name === '测试B'), '云恢复合并找回远端成员')
  ok(restored.members.some((member) => member.id === 'local-only' && member.name === '测试本地'), '云恢复保留本地独有成员')
  ok(restoreText.includes('衣服 0 件') && restoreText.includes('穿搭 0 条'), '云恢复跳过本机已同步的记录且不计成员元数据', restoreText)
  const restoredItems = await readStore('items')
  const restoredOutfits = await readStore('outfits')
  ok(restoredItems.find((item) => item.id === 'top-a')?.ownerId === memberB.id && restoredOutfits[0]?.ownerId === memberB.id, '云恢复保留衣物与穿搭的 ownerId')

  const past = await page.evaluate(() => {
    const date = new Date()
    date.setDate(date.getDate() - 3)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    return { date: key, timestamp: new Date(`${key}T12:00:00`).getTime() }
  })
  await page.evaluate(async ({ past }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'outfits'], 'readwrite')
    const items = tx.objectStore('items')
    for (const id of ['top-c', 'shoes-a']) {
      const request = items.get(id)
      request.onsuccess = () => {
        const item = request.result
        item.wearCount = 1
        item.lastWornAt = past.timestamp
        items.put(item)
      }
    }
    tx.objectStore('outfits').put({
      id: 'moved-record',
      date: past.date,
      itemIds: ['top-c', 'shoes-a'],
      note: '旧感想',
      createdAt: 1700000000000,
      ownerId: 'me',
    })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, { past })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.member-heading h1')
  await page.click('.tabbar button:nth-child(1)')
  await page.waitForSelector('.member-heading h1')
  await page.click('.card[data-item-id="top-c"] .card-img')
  await page.waitForSelector('.page label')
  await page.$$eval('.chips button', (buttons) => buttons.find((button) => button.innerText.includes('测试B'))?.click())
  await page.waitForFunction(async (ownerId) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('top-c')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return item?.ownerId === ownerId
  }, {}, memberB.id)
  await page.click('.page button.back')
  await page.waitForSelector('.member-heading h1')
  await page.click('.card[data-item-id="shoes-a"] .card-img')
  await page.waitForSelector('.page label')
  await page.$$eval('.chips button', (buttons) => buttons.find((button) => button.innerText.includes('测试B'))?.click())
  await page.waitForFunction(async (ownerId) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('shoes-a')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return item?.ownerId === ownerId
  }, {}, memberB.id)
  await page.click('.page button.back')
  await page.waitForSelector('.member-heading h1')
  await page.click('.tabbar button:nth-child(2)')
  await page.waitForSelector('.outfit')
  await page.waitForFunction(() => document.querySelector('.outfit')?.innerText.includes('旧感想'))
  const movedHistory = await page.$eval('.outfit', (card) => card.innerText)
  ok(movedHistory.includes('测试衣物3'), '历史卡仍展示已移至其他成员的衣物')
  await page.click('.outfit .outfit-edit')
  await page.waitForSelector('.outfit .rec')
  const selectedPastItem = await page.$eval('.outfit .rec .outfit-card[data-cat="top"]', (card) => card.dataset.ids)
  ok(selectedPastItem === 'top-c', '编辑历史穿搭时仍选中已移动的衣物')
  await page.$eval('.outfit .rec .outfit-card[data-cat="top"]', (card) => card.click())
  await page.waitForSelector('.outfit .rec .outfit-card.open[data-cat="top"]')
  await page.$eval('.outfit .rec .outfit-card.open[data-cat="top"] .oc-close', (button) => button.click())
  await page.$eval('.outfit .rec .outfit-card[data-cat="shoes"]', (card) => card.click())
  await page.waitForSelector('.outfit .rec .outfit-card.open[data-cat="shoes"]')
  ok(
    !!(await page.$('.outfit .rec .outfit-card.open[data-cat="shoes"] .pick-option[data-id="shoes-a"]')),
    '历史记录中移动后的鞋仍可作为选中项取消',
  )
  await page.$eval('.outfit .rec .outfit-card.open[data-cat="shoes"] .pick-option[data-id="shoes-a"]', (option) => option.click())
  await page.waitForFunction(() => !document.querySelector('.outfit .rec .outfit-card[data-cat="shoes"]'))
  ok(!(await page.$('.outfit .rec .pick-option[data-id="shoes-a"]')), '取消选择后移动的鞋不再作为候选')
  const noteInput = '.outfit .rec textarea.rec-note'
  await page.click(noteInput)
  await page.keyboard.down('Control')
  await page.keyboard.press('A')
  await page.keyboard.up('Control')
  await page.keyboard.type('移动后仍保留')
  await page.$eval('.outfit .rec button.primary', (button) => button.click())
  await page.waitForFunction(() => !document.querySelector('.outfit .rec'))
  const movedRecord = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const outfit = await new Promise((resolve) => {
      const request = db.transaction('outfits').objectStore('outfits').get('moved-record')
      request.onsuccess = () => resolve(request.result)
    })
    const topItem = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('top-c')
      request.onsuccess = () => resolve(request.result)
    })
    const shoeItem = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('shoes-a')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return { outfit, topItem, shoeItem }
  })
  ok(
    movedRecord.outfit.note === '移动后仍保留' &&
      movedRecord.outfit.itemIds.includes('top-c') &&
      !movedRecord.outfit.itemIds.includes('shoes-a'),
    '修改历史感想时保留上衣并移除已取消选择的鞋',
  )
  ok(
    movedRecord.topItem.ownerId === memberB.id &&
      movedRecord.topItem.wearCount === 1 &&
      movedRecord.topItem.lastWornAt === past.timestamp,
    '仅修改感想不会撤销已移动衣物的穿着次数',
  )
  ok(
    movedRecord.shoeItem.ownerId === memberB.id &&
      movedRecord.shoeItem.wearCount === 0 &&
      movedRecord.shoeItem.lastWornAt === undefined,
    '取消选择移到其他成员的鞋后会撤回其穿着次数',
  )

  const today = await page.evaluate(() => {
    const date = new Date()
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    return { date: key, timestamp: new Date(`${key}T12:00:00`).getTime() }
  })
  await page.evaluate(async ({ today }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction(['items', 'outfits', 'settings'], 'readwrite')
    tx.objectStore('items').put({
      id: 'today-only',
      category: 'top',
      season: '春秋',
      colors: ['灰'],
      styles: ['通勤'],
      brand: '测试今日衣物',
      createdAt: Date.now() + 1,
      wearCount: 1,
      lastWornAt: today.timestamp,
      ownerId: 'local-only',
    })
    tx.objectStore('outfits').put({
      id: 'today-moved',
      date: today.date,
      itemIds: ['today-only'],
      note: '今日原始感想',
      createdAt: Date.now(),
      ownerId: 'local-only',
    })
    const settingsStore = tx.objectStore('settings')
    const request = settingsStore.get('main')
    request.onsuccess = () => settingsStore.put({
      ...request.result,
      value: { ...request.result.value, currentMember: 'local-only' },
    })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, { today })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForFunction(() => document.querySelector('.member-heading h1')?.innerText.includes('测试本地的衣柜'))
  await page.click('.card[data-item-id="today-only"] .card-img')
  await page.waitForSelector('.page label')
  await page.$$eval('.chips button', (buttons) => buttons.find((button) => button.innerText.includes('测试B'))?.click())
  await page.waitForFunction(async (ownerId) => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('today-only')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return item?.ownerId === ownerId
  }, {}, memberB.id)
  await page.click('.page button.back')
  await page.waitForSelector('.member-heading h1')
  await page.click('.tabbar button:nth-child(2)')
  await page.waitForSelector('.page .rec textarea.rec-note')
  const todaySelection = await page.$eval('.page .rec .outfit-card[data-cat="top"]', (card) => card.dataset.ids)
  const todayNote = await page.$eval('.page .rec textarea.rec-note', (textarea) => textarea.value)
  ok(todaySelection === 'today-only', '成员衣物移空后今日编辑器仍显示已记录衣物')
  ok(todayNote === '今日原始感想', '成员衣物移空后今日编辑器仍显示感想框')
  await page.click('.page .rec textarea.rec-note')
  await page.keyboard.down('Control')
  await page.keyboard.press('A')
  await page.keyboard.up('Control')
  await page.keyboard.type('移动后更新感想')
  await page.$eval('.page .rec button.primary', (button) => button.scrollIntoView({ block: 'center' }))
  await page.click('.page .rec button.primary')
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
    })
    const outfit = await new Promise((resolve) => {
      const request = db.transaction('outfits').objectStore('outfits').get('today-moved')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return outfit?.note === '移动后更新感想'
  })
  const todayRecord = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('wardrobe')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const outfit = await new Promise((resolve) => {
      const request = db.transaction('outfits').objectStore('outfits').get('today-moved')
      request.onsuccess = () => resolve(request.result)
    })
    const item = await new Promise((resolve) => {
      const request = db.transaction('items').objectStore('items').get('today-only')
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return { outfit, item }
  })
  ok(
    todayRecord.outfit.itemIds.includes('today-only') &&
      todayRecord.outfit.note === '移动后更新感想' &&
      todayRecord.item.ownerId === memberB.id,
    '成员衣物移空后仍可保存今日感想且保留已移动衣物',
  )
  console.log(`截图已保存到 ${SHOT_DIR}/members-{wardrobe,switch,today,settings,move}.png`)
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}

if (failures) process.exitCode = 1
else console.log('✅ 家庭成员 E2E 全部通过')
