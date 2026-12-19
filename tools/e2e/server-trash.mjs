import { spawn } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DAY = 24 * 60 * 60 * 1000
const CODE = 'TEST1234'
const BLOCKED_CODE = 'FAIL1234'
const root = await mkdtemp(path.join(os.tmpdir(), 'wardrobe-trash-'))
const backupDir = path.join(root, 'backup')
const trashDir = path.join(backupDir, CODE, 'trash')
const serverScript = path.join(root, 'vefaas-index.cjs')
await mkdir(trashDir, { recursive: true })
await copyFile(path.join(ROOT, 'server/vefaas-index.js'), serverScript)
const oldTrashName = `${Date.now() - 31 * DAY}-old__cccccccc.json`
await writeFile(path.join(trashDir, oldTrashName), '{"old":true}')

const portServer = net.createServer()
await new Promise((resolve, reject) => {
  portServer.once('error', reject)
  portServer.listen(0, '127.0.0.1', resolve)
})
const port = portServer.address().port
await new Promise((resolve) => portServer.close(resolve))

const child = spawn(process.execPath, [serverScript], {
  env: {
    ...process.env,
    _FAAS_RUNTIME_PORT: String(port),
    APP_TOKEN: 't',
    BACKUP_DIR: backupDir,
    BACKUP_SKIP_MOUNT_CHECK: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
child.stdout.on('data', (chunk) => process.stdout.write(chunk))
child.stderr.on('data', (chunk) => process.stderr.write(chunk))

const base = `http://127.0.0.1:${port}/api/backup/${CODE}`
const headers = { Authorization: 'Bearer t', 'Content-Type': 'application/json' }
let failures = 0
const ok = (condition, name, extra = '') => {
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!condition) failures++
}
const request = (url, init = {}) => fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) } })
const waitReady = async () => {
  const until = Date.now() + 8000
  while (Date.now() < until && child.exitCode === null) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  return false
}

try {
  ok(await waitReady(), '本地云备份服务启动')
  await request(`${base}/items/thing__aaaaaaaa`, { method: 'PUT', body: JSON.stringify({ version: 1 }) })
  await request(`${base}/items/thing__bbbbbbbb`, { method: 'PUT', body: JSON.stringify({ version: 2 }) })

  const listing = await (await request(base)).json()
  ok(listing.items.length === 1 && listing.items[0].hash === 'bbbbbbbb', 'PUT 新版本后活动列表只保留 v2', JSON.stringify(listing.items))
  const trash = await (await request(`${base}/trash`)).json()
  const v1 = trash.items.find((item) => item.id === 'thing' && item.hash === 'aaaaaaaa')
  ok(!!v1, 'PUT 新版本后 v1 进入回收站')
  if (v1) {
    const content = await (await request(`${base}/trash/${v1.name}`)).text()
    ok(content === '{"version":1}', '回收站 GET 返回旧版本原始内容', content)
  }
  ok(!(await readFile(path.join(trashDir, oldTrashName)).then(() => true).catch(() => false)), '列表 GET 自动清理 31 天前的回收站文件')

  const deleted = await (await request(`${base}/items/thing`, { method: 'DELETE' })).json()
  ok(deleted.ok && deleted.removed === 1, 'DELETE 保留 removed 响应并移入回收站', JSON.stringify(deleted))
  const afterDelete = await (await request(base)).json()
  ok(afterDelete.items.length === 0, 'DELETE 后活动列表为空')
  const trashAfterDelete = await (await request(`${base}/trash`)).json()
  ok(trashAfterDelete.items.some((item) => item.hash === 'bbbbbbbb'), 'DELETE 后 v2 进入回收站')

  const invalid = await request(`${base}/trash/not%20valid__deadbeef.json`)
  ok(invalid.status === 404, '非法回收站文件名返回 404', String(invalid.status))

  const blockedBase = `http://127.0.0.1:${port}/api/backup/${BLOCKED_CODE}`
  await request(`${blockedBase}/items/preserved__eeeeeeee`, { method: 'PUT', body: JSON.stringify({ version: 1 }) })
  await writeFile(path.join(backupDir, BLOCKED_CODE, 'trash'), 'not a directory')
  const failedPut = await request(`${blockedBase}/items/preserved__ffffffff`, { method: 'PUT', body: JSON.stringify({ version: 2 }) })
  const afterFailedPut = await (await request(blockedBase)).json()
  const filesAfterFailedPut = await readdir(path.join(backupDir, BLOCKED_CODE, 'items'))
  ok(
    failedPut.status === 500 &&
      afterFailedPut.items.length === 1 &&
      afterFailedPut.items[0].hash === 'eeeeeeee' &&
      filesAfterFailedPut.length === 1 &&
      filesAfterFailedPut[0] === 'preserved__eeeeeeee.json',
    '无法移入回收站时 PUT 返回 500 且保留旧活动版本',
    JSON.stringify(afterFailedPut.items),
  )
  const failedDelete = await request(`${blockedBase}/items/preserved`, { method: 'DELETE' })
  const afterFailedDelete = await (await request(blockedBase)).json()
  ok(
    failedDelete.status === 500 &&
      afterFailedDelete.items.length === 1 &&
      afterFailedDelete.items[0].hash === 'eeeeeeee',
    '无法移入回收站时 DELETE 返回 500 且保留活动版本',
    JSON.stringify(afterFailedDelete.items),
  )
} finally {
  child.kill('SIGTERM')
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve()
    else {
      child.once('exit', resolve)
      setTimeout(resolve, 2000)
    }
  })
  await rm(root, { recursive: true, force: true })
}

if (failures) process.exitCode = 1
else console.log('server-trash: 全部检查通过')
