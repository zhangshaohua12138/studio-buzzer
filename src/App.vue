<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import LoginView from './views/LoginView.vue'
import PlayerView from './views/PlayerView.vue'
import ScreenView from './views/ScreenView.vue'
import RoomsView from './views/RoomsView.vue'
import ConsoleView from './views/ConsoleView.vue'
import PlayersView from './views/PlayersView.vue'
import ShareView from './views/ShareView.vue'
import RecordsView from './views/RecordsView.vue'
import AdminLayout from './layout/AdminLayout.vue'
import { api, getToken, setToken } from './api.js'

/* hash 路由：
   #/j/:joinToken 选手扫码加入/抢答（公开）；#/join?code=XXXXXX 输房间码加入（公开）
   #/screen/:screenToken 大屏展示（公开免登录）
   #/rooms 房间列表；#/room/:id/console|players|share|records 管理端子页 */
function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [pathPart, queryPart] = raw.split('?')
  const parts = pathPart.split('/').filter(Boolean)
  const query = new URLSearchParams(queryPart || '')
  if (parts[0] === 'j' && parts[1]) return { name: 'player', joinToken: decodeURIComponent(parts[1]) }
  if (parts[0] === 'join') return { name: 'player-join', code: (query.get('code') || '').toUpperCase() }
  if (parts[0] === 'screen' && parts[1]) return { name: 'screen', screenToken: decodeURIComponent(parts[1]) }
  if (parts[0] === 'room' && parts[1]) {
    const page = ['console', 'players', 'share', 'records'].includes(parts[2]) ? parts[2] : 'console'
    return { name: page, roomId: decodeURIComponent(parts[1]) }
  }
  return { name: 'rooms' }
}
const route = ref(parseHash())
const authed = ref(Boolean(getToken()))
const currentRoomName = ref('')
const TITLES = { rooms: '抢答房间', console: '主持人控制台', players: '选手与排行榜', share: '二维码与大屏', records: '记录与导出' }
const title = computed(() => TITLES[route.value.name] || '现场抢答')
const isPublic = computed(() => ['player', 'player-join', 'screen'].includes(route.value.name))

function navigate(page, roomId = route.value.roomId) {
  const hash = page === 'rooms' || !roomId ? '#/rooms' : `#/room/${encodeURIComponent(roomId)}/${page}`
  if (window.location.hash !== hash) window.location.hash = hash
  else route.value = parseHash()
}
function onHashChange() {
  route.value = parseHash()
  if (route.value.name === 'rooms') currentRoomName.value = ''
}
async function verifySession() {
  if (!getToken()) { authed.value = false; return }
  try {
    await api.me()
    authed.value = true
    if (route.value.roomId && !currentRoomName.value) {
      const data = await api.listRooms()
      const found = data.rooms.find((r) => r.id === route.value.roomId)
      if (found) currentRoomName.value = found.title
    }
  } catch { authed.value = false }
}
function onLogin() { authed.value = true; if (isPublic.value) navigate('rooms') }
async function onLogout() {
  try { await api.logout() } catch { /* ignore */ }
  setToken(''); authed.value = false
  ElMessage.success('已退出登录')
}
function onUnauthorized() { setToken(''); authed.value = false; ElMessage.warning('登录已过期，请重新输入密钥') }
function openRoom(room, page = 'console') { currentRoomName.value = room.title; navigate(page, room.id) }

onMounted(() => {
  // 短链兼容：/j/:token、/screen/:token、/join（服务端也会 302，这里兜底直开 dist 的情况）
  const m = window.location.pathname.match(/\/(j|screen)\/([^/]+)\/?$/)
  if (m && !window.location.hash) window.location.hash = `#/${m[1]}/${m[2]}`
  window.addEventListener('hashchange', onHashChange)
  if (!isPublic.value) verifySession()
})
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange))
</script>

<template>
  <PlayerView
    v-if="route.name === 'player' || route.name === 'player-join'"
    :key="route.joinToken || route.code || 'join'"
    :join-token="route.joinToken || ''"
    :initial-code="route.code || ''"
  />
  <ScreenView v-else-if="route.name === 'screen'" :key="route.screenToken" :screen-token="route.screenToken" />
  <LoginView v-else-if="!authed" @login="onLogin" />
  <AdminLayout
    v-else
    :active="route.name"
    :title="title"
    :room-id="route.roomId || ''"
    :room-name="currentRoomName"
    @navigate="(page) => navigate(page)"
    @logout="onLogout"
  >
    <RoomsView v-if="route.name === 'rooms'" @open-room="openRoom" @unauthorized="onUnauthorized" />
    <ConsoleView
      v-else-if="route.name === 'console'" :key="route.roomId" :room-id="route.roomId"
      @unauthorized="onUnauthorized" @room-updated="(r) => (currentRoomName = r.title)"
      @navigate="(page) => navigate(page)"
    />
    <PlayersView
      v-else-if="route.name === 'players'" :key="route.roomId" :room-id="route.roomId"
      @unauthorized="onUnauthorized" @room-updated="(r) => (currentRoomName = r.title)"
    />
    <ShareView
      v-else-if="route.name === 'share'" :key="route.roomId" :room-id="route.roomId"
      @unauthorized="onUnauthorized" @room-updated="(r) => (currentRoomName = r.title)"
    />
    <RecordsView
      v-else-if="route.name === 'records'" :key="route.roomId" :room-id="route.roomId"
      @unauthorized="onUnauthorized" @room-updated="(r) => (currentRoomName = r.title)"
    />
  </AdminLayout>
</template>
