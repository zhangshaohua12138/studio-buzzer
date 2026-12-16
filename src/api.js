/* 接口封装：相对路径，部署在 /buzzer/ 等任意子路径都能用。密钥只在登录时发服务端校验。 */
const TOKEN_KEY = 'studio-buzzer-session'
export function getToken() { try { return localStorage.getItem(TOKEN_KEY) || '' } catch { return '' } }
export function setToken(t) {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY) } catch { /* ignore */ }
}

/* 选手身份：按 joinToken 存，刷新页面不用重新加入 */
const PLAYER_KEY = 'studio-buzzer-player'
export function getPlayerSession(joinToken) {
  try {
    const all = JSON.parse(localStorage.getItem(PLAYER_KEY) || '{}')
    return all[joinToken] || null
  } catch { return null }
}
export function setPlayerSession(joinToken, session) {
  try {
    const all = JSON.parse(localStorage.getItem(PLAYER_KEY) || '{}')
    if (session) all[joinToken] = session
    else delete all[joinToken]
    localStorage.setItem(PLAYER_KEY, JSON.stringify(all))
  } catch { /* ignore */ }
}

function apiUrl(path) { return new URL(`api/${path.replace(/^\/+/, '')}`, window.location.href).toString() }
export function appBaseUrl() {
  const url = new URL(window.location.href)
  url.hash = ''; url.search = ''
  url.pathname = url.pathname.replace(/index\.html$/, '')
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.toString()
}
export function joinUrl(joinToken) { return `${appBaseUrl()}#/j/${joinToken}` }
export function screenUrl(screenToken) { return `${appBaseUrl()}#/screen/${screenToken}` }
export function joinByCodeUrl(code) { return `${appBaseUrl()}#/join?code=${encodeURIComponent(code)}` }

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.message || `请求失败（${status}）`)
    this.status = status
    this.code = data?.code || ''
    this.data = data || {}
  }
}
async function request(path, { method = 'GET', body, auth = true, playerToken = '' } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (auth && getToken()) headers.Authorization = `Bearer ${getToken()}`
  if (playerToken) headers['X-Player-Token'] = playerToken
  let res
  try { res = await fetch(apiUrl(path), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }) }
  catch { throw new ApiError(0, { message: '网络连接失败，请检查网络后重试。' }) }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) { if (res.status === 401 && auth) setToken(''); throw new ApiError(res.status, data) }
  return data
}
const enc = encodeURIComponent

async function downloadCsv(path, fallbackName) {
  const res = await fetch(apiUrl(path), {
    headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
  })
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d) }
  const blob = await res.blob()
  const m = (res.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = m ? decodeURIComponent(m[1]) : fallbackName
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const api = {
  login: (key) => request('admin/login', { method: 'POST', body: { key }, auth: false }),
  logout: () => request('admin/logout', { method: 'POST', body: {} }),
  me: () => request('admin/me'),
  listRooms: () => request('admin/rooms'),
  createRoom: (payload) => request('admin/rooms', { method: 'POST', body: payload }),
  getRoom: (id) => request(`admin/rooms/${enc(id)}`),
  updateRoom: (id, payload) => request(`admin/rooms/${enc(id)}`, { method: 'PUT', body: payload }),
  deleteRoom: (id) => request(`admin/rooms/${enc(id)}`, { method: 'DELETE' }),
  regenerateJoinToken: (id) => request(`admin/rooms/${enc(id)}/regenerate-join-token`, { method: 'POST', body: {} }),
  regenerateScreenToken: (id) => request(`admin/rooms/${enc(id)}/regenerate-screen-token`, { method: 'POST', body: {} }),
  regenerateCode: (id) => request(`admin/rooms/${enc(id)}/regenerate-code`, { method: 'POST', body: {} }),
  startRound: (id, payload) => request(`admin/rooms/${enc(id)}/start`, { method: 'POST', body: payload }),
  lockRound: (id) => request(`admin/rooms/${enc(id)}/lock`, { method: 'POST', body: {} }),
  nextRound: (id) => request(`admin/rooms/${enc(id)}/next-round`, { method: 'POST', body: {} }),
  clearRound: (id) => request(`admin/rooms/${enc(id)}/clear-round`, { method: 'POST', body: {} }),
  setWinner: (id, playerId) => request(`admin/rooms/${enc(id)}/set-winner`, { method: 'POST', body: { playerId } }),
  judge: (id, result) => request(`admin/rooms/${enc(id)}/judge`, { method: 'POST', body: { result } }),
  undoJudge: (id) => request(`admin/rooms/${enc(id)}/undo-judge`, { method: 'POST', body: {} }),
  renamePlayer: (id, pid, name) => request(`admin/rooms/${enc(id)}/players/${enc(pid)}`, { method: 'PUT', body: { name } }),
  deletePlayer: (id, pid) => request(`admin/rooms/${enc(id)}/players/${enc(pid)}`, { method: 'DELETE' }),
  adjustScore: (id, pid, delta, reason) => request(`admin/rooms/${enc(id)}/players/${enc(pid)}/adjust`, { method: 'POST', body: { delta, reason } }),
  resetScores: (id) => request(`admin/rooms/${enc(id)}/reset-scores`, { method: 'POST', body: {} }),
  clearAll: (id) => request(`admin/rooms/${enc(id)}/clear-all`, { method: 'POST', body: {} }),
  clearPlayers: (id) => request(`admin/rooms/${enc(id)}/clear-players`, { method: 'POST', body: {} }),
  records: (id) => request(`admin/rooms/${enc(id)}/records`),
  exportLeaderboard: (id) => downloadCsv(`admin/rooms/${enc(id)}/export-leaderboard.csv`, '排行榜.csv'),
  exportRecords: (id) => downloadCsv(`admin/rooms/${enc(id)}/export-records.csv`, '抢答记录.csv'),

  /* 公开：选手 / 大屏 */
  publicRoomByCode: (code) => request(`public/rooms/by-code/${enc(code)}`, { auth: false }),
  publicJoinInfo: (joinToken) => request(`public/join/${enc(joinToken)}`, { auth: false }),
  joinRoom: (joinToken, name) => request(`public/join/${enc(joinToken)}/join`, { method: 'POST', body: { name }, auth: false }),
  joinByCode: (code, name) => request('public/join-by-code', { method: 'POST', body: { code, name }, auth: false }),
  playerState: (joinToken, playerToken) => request(`public/join/${enc(joinToken)}/state`, { auth: false, playerToken }),
  buzz: (joinToken, playerToken) => request(`public/join/${enc(joinToken)}/buzz`, { method: 'POST', body: {}, auth: false, playerToken }),
  screenState: (screenToken) => request(`public/screen/${enc(screenToken)}`, { auth: false }),
}

/* ---------- 展示小工具 ---------- */
export const PHASE_LABELS = {
  idle: '待开始',
  countdown: '倒计时',
  open: '抢答中',
  closed: '本轮结束',
}
export function fmtElapsed(ms) {
  if (ms === null || ms === undefined) return '—'
  return `${(ms / 1000).toFixed(2)} 秒`
}
export function fmtClock(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
export function modeLabel(mode) { return mode === 'team' ? '队伍模式' : '个人模式' }
export function nameLabel(mode) { return mode === 'team' ? '队名' : '姓名' }
