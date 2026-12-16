#!/usr/bin/env node
/**
 * 本地自测：临时端口 + 临时数据文件起服务，跑完整流程后自动退出。
 * 用法：node scripts/selftest.mjs
 * 覆盖：health、登录（错/对）、建房间、3 人加入（扫码链接+房间码）、重名拦截、
 * 倒计时抢跑拦截、抢答先后与用时、重复抢答、判定加分、手动加减分、改判第一名、
 * 下一轮判错扣分、锁定、清空本轮、排行榜、记录、CSV 导出、大屏状态、
 * 静态 JS/CSS 200、短链跳转、BASE_PATH 前缀兼容。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 18106
const BASE = `http://127.0.0.1:${PORT}`
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buzzer-selftest-'))
const dataFile = path.join(tmpDir, 'db.json')

let passed = 0
function assert(cond, label, extra = '') {
  if (!cond) throw new Error(`断言失败：${label} ${extra}`)
  passed += 1
  console.log(`  ✓ ${label}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function req(method, urlPath, { body, token, playerToken } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  if (playerToken) headers['X-Player-Token'] = playerToken
  const res = await fetch(`${BASE}${urlPath}`, {
    method, headers, redirect: 'manual',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data = {}
  try { data = JSON.parse(text) } catch { /* csv/html */ }
  return { status: res.status, data, text, headers: res.headers }
}

const server = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    ACCESS_KEY: 'selftest-only-key', // 仅自测临时密钥，非正式密钥
    DATA_FILE: dataFile,
    BASE_PATH: '/buzzer',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
server.stdout.on('data', (d) => { serverLog += d })
server.stderr.on('data', (d) => { serverLog += d })

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await req('GET', '/api/health')
      if (r.status === 200) return r
    } catch { /* 还没起来 */ }
    await sleep(200)
  }
  throw new Error(`服务未启动，日志：\n${serverLog}`)
}

try {
  console.log('[selftest] 启动服务…')
  const health = await waitHealth()
  assert(health.data.service === 'studio-buzzer', 'GET /api/health 正常')
  const healthPrefixed = await req('GET', '/buzzer/api/health')
  assert(healthPrefixed.status === 200, 'BASE_PATH=/buzzer 前缀兼容')

  const wrong = await req('POST', '/api/admin/login', { body: { key: 'wrong' } })
  assert(wrong.status === 401, '错误密钥登录被拒（401）')
  const noAuth = await req('GET', '/api/admin/rooms')
  assert(noAuth.status === 401, '未登录访问管理接口被拒（401）')
  const login = await req('POST', '/api/admin/login', { body: { key: 'selftest-only-key' } })
  assert(login.status === 200 && login.data.token, '正确密钥登录成功')
  const token = login.data.token

  const created = await req('POST', '/api/admin/rooms', {
    token, body: { title: '自测知识竞赛', mode: 'team', correctScore: 10, wrongScore: -5 },
  })
  assert(created.status === 201, '创建抢答房间')
  const room = created.data.room
  assert(/^[A-Z2-9]{6}$/.test(room.code), `房间码为 6 位（${room.code}）`)
  assert(room.joinToken && room.screenToken && room.joinToken !== room.screenToken, '加入/大屏 token 分离')

  const byCode = await req('GET', `/api/public/rooms/by-code/${room.code}`)
  assert(byCode.status === 200 && byCode.data.room.title === '自测知识竞赛', '房间码查询活动信息')

  const joinA = await req('POST', `/api/public/join/${room.joinToken}/join`, { body: { name: '红队' } })
  const joinB = await req('POST', `/api/public/join/${room.joinToken}/join`, { body: { name: '蓝队' } })
  const joinC = await req('POST', '/api/public/join-by-code', { body: { code: room.code, name: '绿队' } })
  assert(joinA.status === 201 && joinB.status === 201 && joinC.status === 201, '3 人加入（2 扫码链接 + 1 房间码）')
  const dup = await req('POST', `/api/public/join/${room.joinToken}/join`, { body: { name: '红队' } })
  assert(dup.status === 409, '重名加入被拦截（409）')
  const players = [
    { name: '红队', token: joinA.data.playerToken, id: joinA.data.me.id },
    { name: '蓝队', token: joinB.data.playerToken, id: joinB.data.me.id },
    { name: '绿队', token: joinC.data.playerToken, id: joinC.data.me.id },
  ]

  // 第一轮：倒计时 3 秒
  const started = await req('POST', `/api/admin/rooms/${room.id}/start`, {
    token, body: { question: '安全生产月是几月？', countdownSec: 3, windowSec: 20 },
  })
  assert(started.data.room.phase === 'countdown', '开始抢答进入倒计时')
  const early = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[2].token })
  assert(early.status === 409 && early.data.code === 'TOO_EARLY', '倒计时期间抢跑被拦截')

  await sleep(3300)
  const openState = await req('GET', `/api/public/join/${room.joinToken}/state`, { playerToken: players[0].token })
  assert(openState.data.state.phase === 'open', '倒计时结束自动开放抢答')

  // 先后：红队 → 蓝队 → 绿队，间隔约 180ms
  const buzzA = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[0].token })
  await sleep(180)
  const buzzB = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[1].token })
  await sleep(180)
  const buzzC = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[2].token })
  assert(buzzA.data.rank === 1 && buzzB.data.rank === 2 && buzzC.data.rank === 3, '抢答顺序按服务端收到时间判定（1/2/3）')
  assert(buzzA.data.elapsedMs < buzzB.data.elapsedMs && buzzB.data.elapsedMs < buzzC.data.elapsedMs, '用时递增记录')
  const buzzAgain = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[0].token })
  assert(buzzAgain.data.already === true && buzzAgain.data.rank === 1, '重复抢答返回原名次')

  const judged = await req('POST', `/api/admin/rooms/${room.id}/judge`, { token, body: { result: 'correct' } })
  const board1 = judged.data.room.leaderboard
  assert(board1[0].name === '红队' && board1[0].score === 10, '判定答对第一名 +10 分')

  const adjusted = await req('POST', `/api/admin/rooms/${room.id}/players/${players[1].id}/adjust`, {
    token, body: { delta: 5, reason: '自测手动加分' },
  })
  assert(adjusted.data.room.leaderboard.find((p) => p.name === '蓝队').score === 5, '手动加减分生效')

  // 改判第一名为蓝队并判对：红队 10 分撤销，蓝队 5+10=15
  await req('POST', `/api/admin/rooms/${room.id}/set-winner`, { token, body: { playerId: players[1].id } })
  const rejudged = await req('POST', `/api/admin/rooms/${room.id}/judge`, { token, body: { result: 'correct' } })
  const board2 = rejudged.data.room.leaderboard
  assert(board2.find((p) => p.name === '红队').score === 0, '改判后原第一名分数撤销')
  assert(board2[0].name === '蓝队' && board2[0].score === 15, '改判第一名计分正确，排行榜更新')

  const locked = await req('POST', `/api/admin/rooms/${room.id}/lock`, { token, body: {} })
  assert(locked.data.room.phase === 'closed', '主持人锁定本轮')
  const lateBuzz = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[2].token })
  assert(lateBuzz.status === 409, '锁定后抢答被拒')

  // 第二轮：绿队抢到，判错 -5
  const next = await req('POST', `/api/admin/rooms/${room.id}/next-round`, { token, body: {} })
  assert(next.data.room.roundNo === 2 && next.data.room.phase === 'idle', '进入下一轮（第 2 轮待开始）')
  await req('POST', `/api/admin/rooms/${room.id}/start`, {
    token, body: { question: '第二题', countdownSec: 3, windowSec: 20 },
  })
  await sleep(3300)
  const buzzC2 = await req('POST', `/api/public/join/${room.joinToken}/buzz`, { body: {}, playerToken: players[2].token })
  assert(buzzC2.data.rank === 1, '第二轮绿队抢到第一')
  const judgedWrong = await req('POST', `/api/admin/rooms/${room.id}/judge`, { token, body: { result: 'wrong' } })
  assert(judgedWrong.data.room.leaderboard.find((p) => p.name === '绿队').score === -5, '判定答错扣 5 分')
  await req('POST', `/api/admin/rooms/${room.id}/lock`, { token, body: {} })

  // 清空本轮（撤销判错分）
  const cleared = await req('POST', `/api/admin/rooms/${room.id}/clear-round`, { token, body: {} })
  assert(cleared.data.room.phase === 'idle' && cleared.data.room.buzzes.length === 0, '清空本轮回到待开始')
  assert(cleared.data.room.leaderboard.find((p) => p.name === '绿队').score === 0, '清空本轮撤销判定分')

  // 大屏状态（免登录）
  const screen = await req('GET', `/api/public/screen/${room.screenToken}`)
  assert(screen.status === 200 && screen.data.state.code === room.code, '大屏 token 免登录读取状态')
  assert(!('joinToken' in screen.data.state) && !('screenToken' in screen.data.state), '大屏状态不泄露 token')
  assert(screen.data.state.leaderboard[0].name === '蓝队', '大屏排行榜正确')

  // 记录与 CSV
  const records = await req('GET', `/api/admin/rooms/${room.id}/records`, { token })
  assert(records.data.rounds.length >= 1 && records.data.adjustments.length >= 3, '抢答记录与计分记录可查')
  const csvBoard = await req('GET', `/api/admin/rooms/${room.id}/export-leaderboard.csv`, { token })
  assert(csvBoard.status === 200 && csvBoard.text.includes('蓝队') && csvBoard.text.includes('15'), '排行榜 CSV 导出')
  const csvRecords = await req('GET', `/api/admin/rooms/${room.id}/export-records.csv`, { token })
  assert(csvRecords.status === 200 && csvRecords.text.includes('安全生产月是几月') && csvRecords.text.includes('计分记录'), '抢答记录 CSV 导出')

  // 静态文件与短链
  const index = await req('GET', '/')
  assert(index.status === 200 && index.text.includes('<div id="app">'), '首页 index.html 200')
  const assetPaths = [...index.text.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map((m) => m[1])
  assert(assetPaths.length >= 2, `index 引用 JS/CSS 资源（${assetPaths.join(', ')}）`)
  for (const asset of assetPaths) {
    const r = await req('GET', `/${asset}`)
    assert(r.status === 200 && r.text.length > 1000, `静态资源 200：${asset}`)
  }
  const shortJoin = await req('GET', `/j/${room.joinToken}`)
  assert(shortJoin.status === 302 && shortJoin.headers.get('location')?.includes('#/j/'), '选手短链 /j/:token 跳转')
  const shortScreen = await req('GET', `/screen/${room.screenToken}`)
  assert(shortScreen.status === 302 && shortScreen.headers.get('location')?.includes('#/screen/'), '大屏短链 /screen/:token 跳转')
  const spa = await req('GET', '/some/deep/path')
  assert(spa.status === 200 && spa.text.includes('<div id="app">'), 'SPA fallback 回 index.html')
  assert(fs.existsSync(dataFile), '数据文件已落盘（原子写）')

  console.log(`\n[selftest] 全部通过：${passed} 项断言`)
} catch (err) {
  console.error(`\n[selftest] 失败：${err.message}`)
  console.error(serverLog)
  process.exitCode = 1
} finally {
  server.kill('SIGTERM')
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
