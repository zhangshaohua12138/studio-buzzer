#!/usr/bin/env node
/**
 * 现场抢答后端 —— Node 原生 http，零第三方依赖。
 *
 * 环境变量：
 *   PORT        监听端口，默认 8106
 *   HOST        监听地址，默认 127.0.0.1（只给本机反代；直连测试可设 0.0.0.0）
 *   ACCESS_KEY  管理密钥（服务端校验，前端包里没有）。未设置时随机生成并打印到日志，
 *               正式部署必须注入固定值，否则每次重启密钥都会变。
 *   DATA_FILE   JSON 数据文件，默认 <项目根>/data/db.json
 *   BASE_PATH   部署子路径，如 /buzzer。反代若已剥掉前缀可不设；设了则两种都兼容。
 *   SESSION_DAYS 登录会话有效天数，默认 7
 *
 * 部署形态：本进程同时托管前端 dist/ 静态文件与 /api 接口，
 * 反代把 https://<域名>/buzzer/ 转到 http://127.0.0.1:8106/ 即可。
 *
 * 抢答先后以服务端收到请求的时刻为准（receivedAt 在处理请求最开始取），
 * 不信任选手手机的本地时钟；前端倒计时用 serverNow 校准偏移只作显示。
 * 实时性用短轮询（选手 500ms / 控制台与大屏 700ms），状态由服务端时间戳推导，
 * 进程重启后也能按 openAt/closeAt 恢复当前轮次阶段。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')

const PORT = Number(process.env.PORT || 8106)
const HOST = process.env.HOST || '127.0.0.1'
const BASE_PATH = (process.env.BASE_PATH || '').replace(/\/+$/, '')
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(ROOT, 'data', 'db.json')
const SESSION_MS = Math.max(1, Number(process.env.SESSION_DAYS || 7)) * 24 * 3600 * 1000

let ACCESS_KEY = process.env.ACCESS_KEY || ''
if (!ACCESS_KEY) {
  ACCESS_KEY = crypto.randomBytes(12).toString('base64url')
  console.warn('[buzzer] 警告：未设置 ACCESS_KEY，已随机生成本次运行的密钥（重启即变）：')
  console.warn(`[buzzer]   ACCESS_KEY=${ACCESS_KEY}`)
  console.warn('[buzzer] 正式部署请通过环境变量注入固定密钥。')
}

/* ------------------------------------------------------------------ 数据层 */

function emptyDb() {
  return { version: 1, rooms: [] }
}

function loadDb() {
  if (!fs.existsSync(DATA_FILE)) return emptyDb()
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
    if (!parsed || !Array.isArray(parsed.rooms)) throw new Error('数据结构不对')
    return parsed
  } catch (err) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const corrupt = `${DATA_FILE}.corrupt-${stamp}`
    try { fs.renameSync(DATA_FILE, corrupt) } catch { /* ignore */ }
    console.error(`[buzzer] 数据文件损坏（${err.message}），已改名保留：${corrupt}`)
    for (let i = 1; i <= 5; i++) {
      const bak = `${DATA_FILE}.bak.${i}`
      if (!fs.existsSync(bak)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(bak, 'utf8'))
        if (parsed && Array.isArray(parsed.rooms)) {
          console.error(`[buzzer] 已从备份恢复：${bak}`)
          return parsed
        }
      } catch { /* 继续试下一份 */ }
    }
    console.error('[buzzer] 无可用备份，以空数据启动。')
    return emptyDb()
  }
}

const db = loadDb()

let lastBackupAt = 0
function rotateBackups() {
  // 备份轮转最多每 10 秒一次，避免抢答高峰频繁拷贝；原子写本身每次都做。
  const now = Date.now()
  if (now - lastBackupAt < 10_000) return
  if (!fs.existsSync(DATA_FILE)) return
  lastBackupAt = now
  try {
    for (let i = 5; i >= 2; i--) {
      const src = `${DATA_FILE}.bak.${i - 1}`
      if (fs.existsSync(src)) fs.renameSync(src, `${DATA_FILE}.bak.${i}`)
    }
    fs.copyFileSync(DATA_FILE, `${DATA_FILE}.bak.1`)
  } catch (err) {
    console.error('[buzzer] 备份轮转失败：', err.message)
  }
}

function saveDb() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true })
  rotateBackups()
  const tmp = `${DATA_FILE}.tmp-${process.pid}`
  const payload = JSON.stringify(db, null, 2)
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, payload)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, DATA_FILE) // 同目录 rename 是原子替换
}

if (!fs.existsSync(DATA_FILE) && db.rooms.length) {
  try { saveDb() } catch (err) { console.error('[buzzer] 恢复落盘失败：', err.message) }
}

/* ------------------------------------------------------------------ 工具 */

const nowIso = () => new Date().toISOString()
const uid = () => crypto.randomBytes(9).toString('base64url')
const longToken = () => crypto.randomBytes(18).toString('base64url') // 144bit，不可猜

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest()
}
function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b))
}
function cleanStr(v, max) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
}
function clampInt(v, min, max, fallback) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}
function fmtTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
function csvEscape(v) {
  let s = String(v ?? '')
  if (/^[=+\-@\t]/.test(s)) s = `'${s}` // 防电子表格公式注入
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/* ------------------------------------------------------------------ 会话 */

const sessions = new Map() // sha256(token) hex -> expiresAt
function createSession() {
  const token = crypto.randomBytes(32).toString('base64url')
  sessions.set(sha256(token).toString('hex'), Date.now() + SESSION_MS)
  return token
}
function bearer(req) {
  const m = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)
  return m ? m[1].trim() : ''
}
function checkSession(req) {
  const token = bearer(req)
  if (!token) return false
  const key = sha256(token).toString('hex')
  const exp = sessions.get(key)
  if (!exp) return false
  if (exp < Date.now()) {
    sessions.delete(key)
    return false
  }
  return true
}
function dropSession(req) {
  const token = bearer(req)
  if (token) sessions.delete(sha256(token).toString('hex'))
}

/* ------------------------------------------------------------------ 限流 */

const buckets = new Map() // key -> {count, resetAt}
function rateLimit(key, limit, windowMs) {
  const now = Date.now()
  let b = buckets.get(key)
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs }
    buckets.set(key, b)
  }
  b.count += 1
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k)
  }
  return b.count <= limit
}
function clientIp(req) {
  // 只在本机反代场景下信任 X-Forwarded-For 的第一段；直连时该头可伪造，
  // 但限流是防刷的软措施，且管理接口另有密钥校验，可接受。
  const xff = req.headers['x-forwarded-for']
  if (typeof xff === 'string' && xff) return xff.split(',')[0].trim()
  return req.socket.remoteAddress || 'unknown'
}

/* ------------------------------------------------------------------ HTTP 基础 */

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}
function sendError(res, status, code, message, extra = {}) {
  sendJson(res, status, { ok: false, code, message, ...extra })
}

const MAX_BODY = 256 * 1024
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(Object.assign(new Error('JSON 格式不正确'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; base-uri 'self'; form-action 'self'",
  )
}

/* ------------------------------------------------------------------ 领域逻辑
 *
 * 房间 room：
 *   { id, code(6位房间码), joinToken(选手扫码), screenToken(大屏免登录),
 *     title, mode:'team'|'personal', joinOpen, correctScore, wrongScore,
 *     phase:'idle'|'countdown'|'open'|'closed', players:[], rounds:[],
 *     adjustments:[], createdAt, updatedAt }
 * 选手 player：{ id, name, score, tokenHash, joinedAt, lastSeenAt }
 * 轮次 round：{ id, roundNo, question, countdownSec, windowSec,
 *     startedAt, openAt, closeAt, lockedAt(毫秒时间戳或 null),
 *     buzzes:[{playerId,name,at,elapsedMs}], early:[{playerId,name,at}],
 *     winnerId, judged:null|'correct'|'wrong', scoreDelta }
 * rounds 最后一项即当前轮；phase=idle 且当前轮 startedAt 为空 = 待开始。
 */

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // 去掉易混淆的 I/L/O/0/1
function newRoomCode() {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = ''
    const bytes = crypto.randomBytes(6)
    for (let i = 0; i < 6; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length]
    if (!db.rooms.some((r) => r.code === code)) return code
  }
  return uid().slice(0, 6).toUpperCase()
}

function newRound(roundNo) {
  return {
    id: uid(),
    roundNo,
    question: '',
    countdownSec: 3,
    windowSec: 20,
    startedAt: null,
    openAt: null,
    closeAt: null,
    lockedAt: null,
    buzzes: [],
    early: [],
    winnerId: null,
    judged: null,
    scoreDelta: 0,
  }
}

function currentRound(room) {
  return room.rounds[room.rounds.length - 1] || null
}

/** 按服务端时间推导阶段：倒计时到点自动开放，窗口到点自动关闭。 */
function refreshPhase(room, now = Date.now()) {
  const round = currentRound(room)
  if (!round || !round.startedAt) {
    room.phase = 'idle'
    return room.phase
  }
  if (round.lockedAt) room.phase = 'closed'
  else if (now < round.openAt) room.phase = 'countdown'
  else if (now < round.closeAt) room.phase = 'open'
  else room.phase = 'closed'
  return room.phase
}

function leaderboard(room) {
  const round = currentRound(room)
  const buzzByPlayer = new Map((round?.buzzes || []).map((b, i) => [b.playerId, { rank: i + 1, elapsedMs: b.elapsedMs }]))
  const now = Date.now()
  return [...room.players]
    .sort((a, b) => b.score - a.score || a.joinedAt.localeCompare(b.joinedAt))
    .map((p, i) => ({
      rank: i + 1,
      id: p.id,
      name: p.name,
      score: p.score,
      joinedAt: p.joinedAt,
      online: Boolean(p.lastSeenAt && now - p.lastSeenAt < 6000),
      buzzRank: buzzByPlayer.get(p.id)?.rank ?? null,
      elapsedMs: buzzByPlayer.get(p.id)?.elapsedMs ?? null,
    }))
}

function buzzList(room) {
  const round = currentRound(room)
  return (round?.buzzes || []).map((b, i) => ({
    rank: i + 1,
    playerId: b.playerId,
    name: b.name,
    at: b.at,
    elapsedMs: b.elapsedMs,
    isWinner: round.winnerId === b.playerId,
  }))
}

/** 对外状态（管理端 / 选手 / 大屏共用骨架，敏感字段按 audience 裁剪）。 */
function roomState(room, audience = 'screen') {
  const now = Date.now()
  refreshPhase(room, now)
  const round = currentRound(room)
  const winnerBuzz = round?.buzzes.find((b) => b.playerId === round.winnerId) || null
  const state = {
    id: room.id,
    title: room.title,
    mode: room.mode,
    code: room.code,
    joinOpen: room.joinOpen,
    correctScore: room.correctScore,
    wrongScore: room.wrongScore,
    phase: room.phase,
    serverNow: now,
    roundNo: round?.roundNo ?? 1,
    question: round?.question || '',
    countdownSec: round?.countdownSec ?? 3,
    windowSec: round?.windowSec ?? 20,
    startedAt: round?.startedAt ?? null,
    openAt: round?.openAt ?? null,
    closeAt: round?.closeAt ?? null,
    lockedAt: round?.lockedAt ?? null,
    judged: round?.judged ?? null,
    scoreDelta: round?.scoreDelta ?? 0,
    buzzes: buzzList(room),
    earlyCount: round?.early?.length ?? 0,
    winner: winnerBuzz
      ? { playerId: winnerBuzz.playerId, name: winnerBuzz.name, elapsedMs: winnerBuzz.elapsedMs }
      : null,
    leaderboard: leaderboard(room),
    playerCount: room.players.length,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  }
  if (audience === 'admin') {
    state.joinToken = room.joinToken
    state.screenToken = room.screenToken
    state.early = (round?.early || []).map((e) => ({ playerId: e.playerId, name: e.name, at: e.at }))
    state.roundCount = room.rounds.filter((r) => r.startedAt).length
  }
  return state
}

function roomSummary(room) {
  refreshPhase(room)
  const round = currentRound(room)
  return {
    id: room.id,
    code: room.code,
    title: room.title,
    mode: room.mode,
    joinOpen: room.joinOpen,
    phase: room.phase,
    roundNo: round?.roundNo ?? 1,
    playerCount: room.players.length,
    roundCount: room.rounds.filter((r) => r.startedAt).length,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  }
}

function parseRoomInput(body, base = {}) {
  const title = cleanStr(body.title ?? base.title, 80)
  if (!title) return { error: '活动标题不能为空' }
  const mode = body.mode ?? base.mode ?? 'team'
  if (!['team', 'personal'].includes(mode)) return { error: '模式不正确（team / personal）' }
  return {
    value: {
      title,
      mode,
      joinOpen: body.joinOpen !== undefined ? Boolean(body.joinOpen) : (base.joinOpen ?? true),
      correctScore: clampInt(body.correctScore ?? base.correctScore, 0, 1000, 10),
      wrongScore: clampInt(body.wrongScore ?? base.wrongScore, -1000, 0, -5),
    },
  }
}

function findRoom(id) {
  return db.rooms.find((r) => r.id === id)
}
function findRoomByJoinToken(token) {
  return db.rooms.find((r) => r.joinToken === token)
}
function findRoomByScreenToken(token) {
  return db.rooms.find((r) => r.screenToken === token)
}
function findRoomByCode(code) {
  return db.rooms.find((r) => r.code === String(code || '').trim().toUpperCase())
}
function findPlayerByToken(room, token) {
  if (!token) return null
  const hash = sha256(token).toString('hex')
  return room.players.find((p) => p.tokenHash === hash) || null
}

/** 撤销本轮判定已加的分（清空/重判前调用）。 */
function undoJudgement(room) {
  const round = currentRound(room)
  if (!round || !round.judged || !round.scoreDelta) return
  const player = room.players.find((p) => p.id === round.winnerId)
  if (player) player.score -= round.scoreDelta
  room.adjustments.push({
    id: uid(),
    playerId: round.winnerId,
    name: player?.name || round.buzzes.find((b) => b.playerId === round.winnerId)?.name || '',
    delta: -round.scoreDelta,
    reason: `第${round.roundNo}轮撤销判定`,
    roundNo: round.roundNo,
    at: nowIso(),
  })
  round.judged = null
  round.scoreDelta = 0
}

function sendCsv(res, filename, rows) {
  const csv = '\uFEFF' + rows.map((r) => r.map(csvEscape).join(',')).join('\r\n') + '\r\n'
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  })
  return res.end(csv)
}

/* ------------------------------------------------------------------ 路由 */

async function handleApi(req, res, pathname, query, receivedAt) {
  const method = req.method
  const ip = clientIp(req)

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'studio-buzzer', time: nowIso() })
  }

  /* ---- 公开：选手加入 / 抢答 ---- */
  // 房间码查询（手动输入加入前先看活动信息）
  const codeMatch = pathname.match(/^\/api\/public\/rooms\/by-code\/([^/]+)$/)
  if (codeMatch && method === 'GET') {
    if (!rateLimit(`code:${ip}`, 120, 60_000)) {
      return sendError(res, 429, 'RATE_LIMITED', '查询太频繁，请稍后再试。')
    }
    const room = findRoomByCode(decodeURIComponent(codeMatch[1]))
    if (!room) return sendError(res, 404, 'ROOM_NOT_FOUND', '房间码不正确，请核对大屏或主持人给的 6 位房间码。')
    return sendJson(res, 200, {
      ok: true,
      room: { title: room.title, mode: room.mode, code: room.code, joinOpen: room.joinOpen, playerCount: room.players.length },
    })
  }

  const joinMatch = pathname.match(/^\/api\/public\/join\/([^/]+)(\/join|\/state|\/buzz)?$/)
  const joinByCode = pathname === '/api/public/join-by-code'
  if (joinMatch || joinByCode) {
    let room = null
    let sub = ''
    if (joinMatch) {
      room = findRoomByJoinToken(decodeURIComponent(joinMatch[1]))
      sub = joinMatch[2] || ''
      if (!room) return sendError(res, 404, 'ROOM_NOT_FOUND', '抢答链接不存在或已失效，请重新扫码。')
    }
    // 查看活动信息（扫码落地页）
    if (joinMatch && method === 'GET' && !sub) {
      return sendJson(res, 200, {
        ok: true,
        room: { title: room.title, mode: room.mode, code: room.code, joinOpen: room.joinOpen, playerCount: room.players.length },
      })
    }
    // 加入（扫码链接或房间码）
    if (method === 'POST' && (sub === '/join' || joinByCode)) {
      // 现场多人共用同一出口 IP，限流放宽，只防脚本刷爆
      if (!rateLimit(`join:${ip}`, 300, 60_000)) {
        return sendError(res, 429, 'RATE_LIMITED', '加入太频繁，请稍后再试。')
      }
      const body = await readBody(req)
      if (joinByCode) {
        room = findRoomByCode(body.code)
        if (!room) return sendError(res, 404, 'ROOM_NOT_FOUND', '房间码不正确，请核对大屏或主持人给的 6 位房间码。')
      }
      const name = cleanStr(body.name, 30)
      if (!name) return sendError(res, 400, 'INVALID_INPUT', room.mode === 'team' ? '请填写队名。' : '请填写你的名字。')
      if (!room.joinOpen) {
        return sendError(res, 403, 'JOIN_CLOSED', '本场抢答已停止加入，如有疑问请联系主持人。')
      }
      if (room.players.length >= 500) {
        return sendError(res, 403, 'ROOM_FULL', '本场选手人数已达上限。')
      }
      const dup = room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())
      if (dup) {
        return sendError(res, 409, 'NAME_TAKEN', `「${name}」已经有人用了，请换个${room.mode === 'team' ? '队名' : '名字'}，或确认是不是你之前加入过。`)
      }
      const playerToken = crypto.randomBytes(24).toString('base64url')
      const player = {
        id: uid(),
        name,
        score: 0,
        tokenHash: sha256(playerToken).toString('hex'),
        joinedAt: nowIso(),
        lastSeenAt: Date.now(),
      }
      room.players.push(player)
      room.updatedAt = nowIso()
      saveDb()
      return sendJson(res, 201, {
        ok: true,
        playerToken,
        joinToken: room.joinToken,
        me: { id: player.id, name: player.name, score: player.score },
        state: roomState(room, 'player'),
      })
    }
    // 选手状态轮询 / 抢答（需选手令牌）
    if (joinMatch && (sub === '/state' || sub === '/buzz')) {
      const player = findPlayerByToken(room, req.headers['x-player-token'] || '')
      if (!player) return sendError(res, 401, 'PLAYER_UNAUTHORIZED', '选手身份已失效，请重新扫码加入。')
      player.lastSeenAt = Date.now() // 仅内存更新，不落盘
      if (sub === '/state' && method === 'GET') {
        if (!rateLimit(`poll:${ip}`, 6000, 60_000)) {
          return sendError(res, 429, 'RATE_LIMITED', '请求太频繁，请稍后再试。')
        }
        const state = roomState(room, 'player')
        const myBuzz = state.buzzes.find((b) => b.playerId === player.id)
        return sendJson(res, 200, {
          ok: true,
          state,
          me: { id: player.id, name: player.name, score: player.score, buzzRank: myBuzz?.rank ?? null, elapsedMs: myBuzz?.elapsedMs ?? null },
        })
      }
      if (sub === '/buzz' && method === 'POST') {
        if (!rateLimit(`buzz:${player.id}`, 30, 60_000) || !rateLimit(`buzz-ip:${ip}`, 1200, 60_000)) {
          return sendError(res, 429, 'RATE_LIMITED', '操作太频繁，请稍后再试。')
        }
        await readBody(req).catch(() => ({})) // 读掉请求体（内容不用，时刻以 receivedAt 为准）
        const round = currentRound(room)
        refreshPhase(room, receivedAt)
        if (!round || room.phase === 'idle') {
          return sendError(res, 409, 'NOT_STARTED', '本轮还没开始，等主持人发令。', { state: roomState(room, 'player') })
        }
        if (room.phase === 'countdown') {
          if (!round.early.some((e) => e.playerId === player.id)) {
            round.early.push({ playerId: player.id, name: player.name, at: receivedAt })
            saveDb()
          }
          return sendError(res, 409, 'TOO_EARLY', '抢跑了！等倒计时结束再拍。', { state: roomState(room, 'player') })
        }
        if (room.phase === 'closed') {
          return sendError(res, 409, 'ROUND_CLOSED', '本轮抢答已结束。', { state: roomState(room, 'player') })
        }
        const existing = round.buzzes.findIndex((b) => b.playerId === player.id)
        if (existing >= 0) {
          return sendJson(res, 200, {
            ok: true,
            already: true,
            rank: existing + 1,
            elapsedMs: round.buzzes[existing].elapsedMs,
            state: roomState(room, 'player'),
          })
        }
        const elapsedMs = Math.max(0, receivedAt - round.openAt)
        round.buzzes.push({ playerId: player.id, name: player.name, at: receivedAt, elapsedMs })
        if (!round.winnerId) round.winnerId = player.id // 第一个拍到的默认第一名，主持人可改判
        room.updatedAt = nowIso()
        saveDb()
        return sendJson(res, 201, {
          ok: true,
          rank: round.buzzes.length,
          elapsedMs,
          state: roomState(room, 'player'),
        })
      }
    }
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '方法不允许')
  }

  /* ---- 公开：大屏展示（免登录 token） ---- */
  const screenMatch = pathname.match(/^\/api\/public\/screen\/([^/]+)$/)
  if (screenMatch && method === 'GET') {
    if (!rateLimit(`screen:${ip}`, 3000, 60_000)) {
      return sendError(res, 429, 'RATE_LIMITED', '请求太频繁，请稍后再试。')
    }
    const room = findRoomByScreenToken(decodeURIComponent(screenMatch[1]))
    if (!room) return sendError(res, 404, 'ROOM_NOT_FOUND', '大屏链接不存在或已失效，请向主持人重新获取。')
    return sendJson(res, 200, { ok: true, state: roomState(room, 'screen') })
  }

  /* ---- 管理端 ---- */
  if (pathname === '/api/admin/login' && method === 'POST') {
    if (!rateLimit(`login:${ip}`, 10, 5 * 60_000)) {
      return sendError(res, 429, 'RATE_LIMITED', '登录尝试太频繁，请 5 分钟后再试。')
    }
    const body = await readBody(req)
    const key = typeof body.key === 'string' ? body.key : ''
    if (!key || !safeEqual(key, ACCESS_KEY)) {
      return sendError(res, 401, 'INVALID_KEY', '密钥不正确，请重新输入。')
    }
    return sendJson(res, 200, { ok: true, token: createSession(), expiresInDays: SESSION_MS / 86400000 })
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!rateLimit(`admin:${ip}`, 1800, 60_000)) {
      return sendError(res, 429, 'RATE_LIMITED', '请求太频繁，请稍后再试。')
    }
    if (!checkSession(req)) {
      return sendError(res, 401, 'UNAUTHORIZED', '登录已过期，请重新输入密钥。')
    }
    if (pathname === '/api/admin/logout' && method === 'POST') {
      dropSession(req)
      return sendJson(res, 200, { ok: true })
    }
    if (pathname === '/api/admin/me' && method === 'GET') {
      return sendJson(res, 200, { ok: true })
    }

    if (pathname === '/api/admin/rooms' && method === 'GET') {
      const list = [...db.rooms]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(roomSummary)
      return sendJson(res, 200, { ok: true, rooms: list })
    }
    if (pathname === '/api/admin/rooms' && method === 'POST') {
      const body = await readBody(req)
      const { value, error } = parseRoomInput(body)
      if (error) return sendError(res, 400, 'INVALID_INPUT', error)
      const room = {
        id: uid(),
        code: newRoomCode(),
        joinToken: longToken(),
        screenToken: longToken(),
        ...value,
        phase: 'idle',
        players: [],
        rounds: [newRound(1)],
        adjustments: [],
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      db.rooms.push(room)
      saveDb()
      return sendJson(res, 201, { ok: true, room: roomState(room, 'admin') })
    }

    const roomMatch = pathname.match(/^\/api\/admin\/rooms\/([^/]+)(?:\/(.+))?$/)
    if (roomMatch) {
      const room = findRoom(decodeURIComponent(roomMatch[1]))
      if (!room) return sendError(res, 404, 'ROOM_NOT_FOUND', '抢答房间不存在。')
      const sub = roomMatch[2] || ''
      const okState = (status = 200, extra = {}) =>
        sendJson(res, status, { ok: true, room: roomState(room, 'admin'), ...extra })

      if (!sub && method === 'GET') return okState()
      if (!sub && (method === 'PUT' || method === 'PATCH')) {
        const body = await readBody(req)
        const { value, error } = parseRoomInput(body, room)
        if (error) return sendError(res, 400, 'INVALID_INPUT', error)
        Object.assign(room, value, { updatedAt: nowIso() })
        saveDb()
        return okState()
      }
      if (!sub && method === 'DELETE') {
        db.rooms = db.rooms.filter((r) => r.id !== room.id)
        saveDb()
        return sendJson(res, 200, { ok: true })
      }
      if (sub === 'regenerate-join-token' && method === 'POST') {
        room.joinToken = longToken()
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'regenerate-screen-token' && method === 'POST') {
        room.screenToken = longToken()
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'regenerate-code' && method === 'POST') {
        room.code = newRoomCode()
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }

      /* 主持人控制台动作 */
      if (sub === 'start' && method === 'POST') {
        const body = await readBody(req)
        refreshPhase(room)
        if (room.phase === 'countdown' || room.phase === 'open') {
          return sendError(res, 409, 'ROUND_RUNNING', '本轮抢答正在进行，先锁定或等它结束。')
        }
        let round = currentRound(room)
        if (!round || round.startedAt) {
          // 上一轮已结束但没点下一轮：直接开新一轮
          round = newRound((round?.roundNo ?? 0) + 1)
          room.rounds.push(round)
        }
        const countdownSec = [3, 5, 10].includes(Number(body.countdownSec)) ? Number(body.countdownSec) : 3
        const windowSec = clampInt(body.windowSec, 5, 120, 20)
        const now = Date.now()
        round.question = cleanStr(body.question, 200)
        round.countdownSec = countdownSec
        round.windowSec = windowSec
        round.startedAt = now
        round.openAt = now + countdownSec * 1000
        round.closeAt = round.openAt + windowSec * 1000
        round.lockedAt = null
        round.buzzes = []
        round.early = []
        round.winnerId = null
        round.judged = null
        round.scoreDelta = 0
        room.phase = 'countdown'
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'lock' && method === 'POST') {
        refreshPhase(room)
        const round = currentRound(room)
        if (!round?.startedAt || room.phase === 'idle') {
          return sendError(res, 409, 'NOT_STARTED', '本轮还没开始。')
        }
        if (room.phase !== 'closed') {
          round.lockedAt = Date.now()
          room.phase = 'closed'
          room.updatedAt = nowIso()
          saveDb()
        }
        return okState()
      }
      if (sub === 'next-round' && method === 'POST') {
        refreshPhase(room)
        if (room.phase === 'countdown' || room.phase === 'open') {
          return sendError(res, 409, 'ROUND_RUNNING', '本轮抢答还没结束，先锁定再进入下一轮。')
        }
        const round = currentRound(room)
        if (round?.startedAt) room.rounds.push(newRound(round.roundNo + 1))
        room.phase = 'idle'
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'clear-round' && method === 'POST') {
        // 清空本轮：撤销判定分、清抢答顺序，回到待开始（题号不变）
        undoJudgement(room)
        const round = currentRound(room)
        if (round) {
          const keepQuestion = round.question
          Object.assign(round, newRound(round.roundNo), { id: round.id, question: keepQuestion })
        }
        room.phase = 'idle'
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'set-winner' && method === 'POST') {
        const body = await readBody(req)
        const round = currentRound(room)
        if (!round?.buzzes.some((b) => b.playerId === body.playerId)) {
          return sendError(res, 400, 'INVALID_INPUT', '该选手不在本轮抢答顺序里。')
        }
        if (round.judged) undoJudgement(room) // 改判第一名前先撤销已加的分
        round.winnerId = body.playerId
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'judge' && method === 'POST') {
        const body = await readBody(req)
        const round = currentRound(room)
        refreshPhase(room)
        if (!round?.winnerId) return sendError(res, 409, 'NO_WINNER', '本轮还没有抢到的人。')
        if (body.result !== 'correct' && body.result !== 'wrong') {
          return sendError(res, 400, 'INVALID_INPUT', '判定结果不正确（correct / wrong）。')
        }
        if (round.judged) undoJudgement(room) // 允许改判：先撤销旧分
        const player = room.players.find((p) => p.id === round.winnerId)
        if (!player) return sendError(res, 409, 'PLAYER_GONE', '第一名选手已被移除，无法计分。')
        const delta = body.result === 'correct' ? room.correctScore : room.wrongScore
        player.score += delta
        round.judged = body.result
        round.scoreDelta = delta
        room.adjustments.push({
          id: uid(),
          playerId: player.id,
          name: player.name,
          delta,
          reason: `第${round.roundNo}轮判定${body.result === 'correct' ? '答对' : '答错'}`,
          roundNo: round.roundNo,
          at: nowIso(),
        })
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'undo-judge' && method === 'POST') {
        undoJudgement(room)
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }

      /* 选手与计分 */
      const playerMatch = sub.match(/^players\/([^/]+)(\/adjust)?$/)
      if (playerMatch) {
        const player = room.players.find((p) => p.id === decodeURIComponent(playerMatch[1]))
        if (!player) return sendError(res, 404, 'PLAYER_NOT_FOUND', '选手不存在。')
        if (!playerMatch[2] && method === 'DELETE') {
          room.players = room.players.filter((p) => p.id !== player.id)
          room.updatedAt = nowIso()
          saveDb()
          return okState()
        }
        if (!playerMatch[2] && (method === 'PUT' || method === 'PATCH')) {
          const body = await readBody(req)
          const name = cleanStr(body.name, 30)
          if (!name) return sendError(res, 400, 'INVALID_INPUT', '名字不能为空。')
          if (room.players.some((p) => p.id !== player.id && p.name.toLowerCase() === name.toLowerCase())) {
            return sendError(res, 409, 'NAME_TAKEN', `「${name}」已经有人用了。`)
          }
          player.name = name
          room.updatedAt = nowIso()
          saveDb()
          return okState()
        }
        if (playerMatch[2] && method === 'POST') {
          const body = await readBody(req)
          const delta = clampInt(body.delta, -1000, 1000, 0)
          if (!delta) return sendError(res, 400, 'INVALID_INPUT', '加减分不能为 0。')
          player.score += delta
          room.adjustments.push({
            id: uid(),
            playerId: player.id,
            name: player.name,
            delta,
            reason: cleanStr(body.reason, 80) || '主持人手动调整',
            roundNo: currentRound(room)?.roundNo ?? null,
            at: nowIso(),
          })
          room.updatedAt = nowIso()
          saveDb()
          return okState()
        }
      }
      if (sub === 'reset-scores' && method === 'POST') {
        for (const p of room.players) p.score = 0
        room.adjustments.push({
          id: uid(), playerId: null, name: '', delta: 0,
          reason: '重置全部分数', roundNo: null, at: nowIso(),
        })
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'clear-all' && method === 'POST') {
        // 清空记录：选手保留，分数归零，轮次与计分记录清零
        for (const p of room.players) p.score = 0
        room.rounds = [newRound(1)]
        room.adjustments = []
        room.phase = 'idle'
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }
      if (sub === 'clear-players' && method === 'POST') {
        refreshPhase(room)
        if (room.phase === 'countdown' || room.phase === 'open') {
          return sendError(res, 409, 'ROUND_RUNNING', '抢答进行中不能清空选手，先锁定本轮。')
        }
        room.players = []
        room.rounds = [newRound(1)]
        room.adjustments = []
        room.phase = 'idle'
        room.updatedAt = nowIso()
        saveDb()
        return okState()
      }

      /* 记录与导出 */
      if (sub === 'records' && method === 'GET') {
        refreshPhase(room)
        const rounds = [...room.rounds]
          .filter((r) => r.startedAt)
          .sort((a, b) => b.roundNo - a.roundNo)
          .map((r) => ({
            roundNo: r.roundNo,
            question: r.question,
            countdownSec: r.countdownSec,
            startedAt: r.startedAt,
            winnerName: r.buzzes.find((b) => b.playerId === r.winnerId)?.name || '',
            judged: r.judged,
            scoreDelta: r.scoreDelta,
            buzzes: r.buzzes.map((b, i) => ({ rank: i + 1, name: b.name, elapsedMs: b.elapsedMs, at: b.at })),
            earlyNames: (r.early || []).map((e) => e.name),
          }))
        return sendJson(res, 200, {
          ok: true,
          room: roomState(room, 'admin'),
          rounds,
          adjustments: [...room.adjustments].sort((a, b) => b.at.localeCompare(a.at)),
        })
      }
      if (sub === 'export-leaderboard.csv' && method === 'GET') {
        const rows = [
          ['名次', room.mode === 'team' ? '队名' : '姓名', '分数', '加入时间'],
          ...leaderboard(room).map((p) => [p.rank, p.name, p.score, fmtTime(p.joinedAt)]),
        ]
        return sendCsv(res, `${room.title.replace(/[\\/:*?"<>|]/g, '_')}-排行榜.csv`, rows)
      }
      if (sub === 'export-records.csv' && method === 'GET') {
        const rows = [['轮次', '题目', '抢答顺序', room.mode === 'team' ? '队名' : '姓名', '用时(秒)', '抢到时间', '是否第一名', '判定', '本轮得分']]
        for (const r of room.rounds.filter((x) => x.startedAt)) {
          if (!r.buzzes.length) {
            rows.push([r.roundNo, r.question, '', '（无人抢答）', '', fmtTime(new Date(r.startedAt).toISOString()), '', '', ''])
            continue
          }
          r.buzzes.forEach((b, i) => {
            const isWinner = r.winnerId === b.playerId
            rows.push([
              r.roundNo,
              r.question,
              i + 1,
              b.name,
              (b.elapsedMs / 1000).toFixed(3),
              fmtTime(new Date(b.at).toISOString()),
              isWinner ? '是' : '',
              isWinner ? (r.judged === 'correct' ? '答对' : r.judged === 'wrong' ? '答错' : '未判定') : '',
              isWinner && r.judged ? r.scoreDelta : '',
            ])
          })
        }
        rows.push([])
        rows.push(['计分记录'])
        rows.push(['时间', room.mode === 'team' ? '队名' : '姓名', '分值变化', '原因'])
        for (const a of room.adjustments) {
          rows.push([fmtTime(a.at), a.name, a.delta, a.reason])
        }
        return sendCsv(res, `${room.title.replace(/[\\/:*?"<>|]/g, '_')}-抢答记录.csv`, rows)
      }
    }
    return sendError(res, 404, 'NOT_FOUND', '接口不存在。')
  }

  return sendError(res, 404, 'NOT_FOUND', '接口不存在。')
}

/* ------------------------------------------------------------------ 静态文件 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

function serveStatic(req, res, pathname) {
  // 短链 → hash 路由（相对跳转，兼容任意子路径部署）
  // /j/:joinToken 选手扫码加入；/screen/:screenToken 大屏；/join 手动输房间码
  const shortMatch = pathname.match(/^\/(j|screen)\/([^/]+)\/?$/)
  if (shortMatch) {
    res.writeHead(302, { Location: `../#/${shortMatch[1]}/${shortMatch[2]}` })
    return res.end()
  }
  if (pathname === '/join' || pathname === '/join/') {
    res.writeHead(302, { Location: '../#/join' })
    return res.end()
  }
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  try { rel = decodeURIComponent(rel) } catch { /* keep raw */ }
  const filePath = path.normalize(path.join(DIST, rel))
  if (!filePath.startsWith(DIST)) {
    res.writeHead(403); return res.end('Forbidden')
  }
  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isFile()) {
      const ext = path.extname(filePath).toLowerCase()
      const isAsset = rel.startsWith('assets/')
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': isAsset
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      })
      if (req.method === 'HEAD') return res.end()
      return fs.createReadStream(filePath).pipe(res)
    }
    // SPA 回退：非文件路径一律回 index.html（前端 hash 路由接管）
    const indexPath = path.join(DIST, 'index.html')
    if (fs.existsSync(indexPath)) {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' })
      if (req.method === 'HEAD') return res.end()
      return fs.createReadStream(indexPath).pipe(res)
    }
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('前端尚未构建：请先在项目目录执行 npm install && npm run build')
  })
}

/* ------------------------------------------------------------------ 启动 */

const server = http.createServer(async (req, res) => {
  const receivedAt = Date.now() // 抢答先后以此为准，不受请求体解析耗时影响
  securityHeaders(res)
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    let pathname = url.pathname
    if (BASE_PATH && (pathname === BASE_PATH || pathname.startsWith(BASE_PATH + '/'))) {
      pathname = pathname.slice(BASE_PATH.length) || '/'
    }
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url.searchParams, receivedAt)
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname)
    } else {
      sendError(res, 405, 'METHOD_NOT_ALLOWED', '方法不允许')
    }
  } catch (err) {
    console.error('[buzzer] 请求处理出错：', err)
    if (!res.headersSent) {
      sendError(res, err.status || 500, 'SERVER_ERROR', err.status ? err.message : '服务器内部错误，请稍后再试。')
    } else {
      res.end()
    }
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[buzzer] 现场抢答服务已启动 http://${HOST}:${PORT}/`)
  console.log(`[buzzer] 数据文件：${DATA_FILE}（房间 ${db.rooms.length} 个）`)
  if (BASE_PATH) console.log(`[buzzer] BASE_PATH=${BASE_PATH}`)
})
