<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api, fmtElapsed, getPlayerSession, nameLabel, PHASE_LABELS, setPlayerSession } from '../api.js'
import { phaseSecondsLeft, useNowTick, usePolling } from '../usePolling.js'
import LeaderboardTable from '../components/LeaderboardTable.vue'

const props = defineProps({
  joinToken: { type: String, default: '' },
  initialCode: { type: String, default: '' },
})

const info = ref(null) // {title, mode, code, joinOpen, playerCount}
const loadError = ref('')
const code = ref(props.initialCode || '')
const name = ref('')
const joining = ref(false)
const session = ref(null) // {playerToken, name}
const activeJoinToken = ref(props.joinToken || '')
const state = ref(null)
const me = ref(null)
const offset = ref(0)
const buzzing = ref(false)
const buzzMsg = ref('')

const now = useNowTick(100)
const secondsLeft = computed(() => phaseSecondsLeft(state.value, now.value, offset.value))
const phase = computed(() => state.value?.phase || 'idle')
const myBuzz = computed(() => state.value?.buzzes?.find((b) => b.playerId === me.value?.id) || null)
const mode = computed(() => state.value?.mode || info.value?.mode || 'team')

function applyState(data) {
  if (data.state) {
    state.value = data.state
    offset.value = data.state.serverNow - Date.now()
  }
  if (data.me) me.value = data.me
}

async function loadInfo() {
  loadError.value = ''
  try {
    if (props.joinToken) {
      const data = await api.publicJoinInfo(props.joinToken)
      info.value = data.room
      if (data.room?.title) document.title = `${data.room.title} · 现场抢答`
      const saved = getPlayerSession(props.joinToken)
      if (saved?.playerToken) {
        session.value = saved
        activeJoinToken.value = props.joinToken
      }
    } else if (code.value.trim().length === 6) {
      const data = await api.publicRoomByCode(code.value.trim())
      info.value = data.room
    }
  } catch (e) {
    loadError.value = e.message
  }
}
onMounted(loadInfo)
watch(code, () => { if (!props.joinToken) loadInfo() })

async function join() {
  if (joining.value) return
  if (!name.value.trim()) { ElMessage.warning(`请填写${nameLabel(mode.value)}`); return }
  if (!props.joinToken && code.value.trim().length !== 6) { ElMessage.warning('请填写 6 位房间码'); return }
  joining.value = true
  try {
    const data = props.joinToken
      ? await api.joinRoom(props.joinToken, name.value.trim())
      : await api.joinByCode(code.value.trim(), name.value.trim())
    activeJoinToken.value = data.joinToken
    session.value = { playerToken: data.playerToken, name: data.me.name }
    setPlayerSession(data.joinToken, session.value)
    applyState(data)
    ElMessage.success('加入成功，等主持人发令！')
    refresh()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    joining.value = false
  }
}

const { refresh } = usePolling(async () => {
  if (!session.value || !activeJoinToken.value) return
  try {
    const data = await api.playerState(activeJoinToken.value, session.value.playerToken)
    applyState(data)
  } catch (e) {
    if (e.status === 401) {
      setPlayerSession(activeJoinToken.value, null)
      session.value = null
      state.value = null
      loadError.value = '选手身份已失效（可能二维码已换新），请重新加入。'
      loadInfo()
    }
    // 其他网络错误静默重试
  }
}, 500)

function beep(freq = 880, ms = 160) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = beep.ctx || (beep.ctx = new Ctx())
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq
    gain.gain.value = 0.12
    osc.connect(gain); gain.connect(ctx.destination)
    osc.start(); osc.stop(ctx.currentTime + ms / 1000)
  } catch { /* ignore */ }
}
watch(phase, (p, prev) => {
  if (prev === 'countdown' && p === 'open') {
    beep(1180, 220)
    try { navigator.vibrate?.(120) } catch { /* ignore */ }
  }
  if (p === 'idle' || p === 'countdown') buzzMsg.value = ''
})

async function buzz() {
  if (buzzing.value || myBuzz.value) return
  buzzing.value = true
  try {
    const data = await api.buzz(activeJoinToken.value, session.value.playerToken)
    applyState(data)
    buzzMsg.value = `第 ${data.rank} 名 · 用时 ${fmtElapsed(data.elapsedMs)}`
    beep(data.rank === 1 ? 1320 : 880, 180)
    try { navigator.vibrate?.(data.rank === 1 ? [80, 40, 80] : 60) } catch { /* ignore */ }
  } catch (e) {
    if (e.data?.state) applyState(e.data)
    buzzMsg.value = e.message
    if (e.code === 'TOO_EARLY') { beep(220, 200); try { navigator.vibrate?.(160) } catch { /* ignore */ } }
    else ElMessage.warning(e.message)
  } finally {
    buzzing.value = false
  }
}

function leave() {
  setPlayerSession(activeJoinToken.value, null)
  session.value = null
  state.value = null
  me.value = null
  name.value = ''
  loadInfo()
}

const buzzButton = computed(() => {
  if (myBuzz.value) return { text: `第 ${myBuzz.value.rank} 名`, sub: `用时 ${fmtElapsed(myBuzz.value.elapsedMs)}`, disabled: true, cls: 'done' }
  if (phase.value === 'open') return { text: '抢答！', sub: secondsLeft.value !== null ? `还剩 ${secondsLeft.value} 秒` : '', disabled: false, cls: 'open' }
  if (phase.value === 'countdown') return { text: String(secondsLeft.value ?? ''), sub: '倒计时…别抢跑', disabled: false, cls: 'countdown' }
  if (phase.value === 'closed') return { text: '本轮结束', sub: state.value?.winner ? `${state.value.winner.name} 抢到第一` : '无人抢答', disabled: true, cls: 'closed' }
  return { text: '等待开始', sub: '主持人发令后这里会变绿', disabled: true, cls: 'idle' }
})
</script>

<template>
  <div class="player-page">
    <header class="player-head">
      <div class="brand">工作室 · 现场抢答</div>
      <h1>{{ state?.title || info?.title || '现场抢答' }}</h1>
      <p v-if="info || state" class="head-sub">
        {{ mode === 'team' ? '队伍模式' : '个人模式' }}
        <template v-if="state || info"> · 房间码 {{ state?.code || info?.code }}</template>
        <template v-if="state"> · {{ state.playerCount }} 人已加入</template>
      </p>
    </header>

    <!-- 加入表单 -->
    <div v-if="!session" class="join-card">
      <el-alert v-if="loadError" type="error" :title="loadError" show-icon :closable="false" style="margin-bottom: 16px" />
      <template v-if="!loadError || !props.joinToken">
        <label v-if="!props.joinToken" class="field">
          <span>房间码</span>
          <el-input
            v-model="code" size="large" maxlength="6" inputmode="numeric" autocomplete="off" placeholder="大屏上的 6 位房间码"
            class="code-input" @keyup.enter="join"
          />
        </label>
        <label class="field">
          <span>{{ nameLabel(mode) }}</span>
          <el-input
            v-model="name" size="large" maxlength="30"
            :placeholder="mode === 'team' ? '填你们的队名，一队一台手机' : '填你的名字'"
            @keyup.enter="join"
          />
        </label>
        <el-alert
          v-if="info && !info.joinOpen" type="warning" title="本场已停止加入，请联系主持人"
          show-icon :closable="false" style="margin-bottom: 14px"
        />
        <el-button
          type="primary" size="large" class="join-btn" :loading="joining"
          :disabled="info && !info.joinOpen" @click="join"
        >
          加入抢答
        </el-button>
        <p class="muted small join-tip">加入后不要锁屏，保持页面打开等主持人发令。</p>
      </template>
    </div>

    <!-- 抢答界面 -->
    <template v-else>
      <div class="me-bar">
        <span class="me-name">{{ me?.name || session.name }}</span>
        <span class="me-score">{{ me?.score ?? 0 }} 分</span>
        <span class="me-phase">第 {{ state?.roundNo ?? 1 }} 轮 · {{ PHASE_LABELS[phase] }}</span>
      </div>

      <p v-if="state?.question" class="question">{{ state.question }}</p>

      <button
        type="button" class="buzz-btn" :class="buzzButton.cls"
        :disabled="buzzButton.disabled || buzzing" @click="buzz"
      >
        <span class="buzz-text">{{ buzzButton.text }}</span>
        <span v-if="buzzButton.sub" class="buzz-sub">{{ buzzButton.sub }}</span>
      </button>
      <p v-if="buzzMsg" class="buzz-msg">{{ buzzMsg }}</p>
      <p v-else-if="state?.winner && phase === 'closed'" class="buzz-msg">
        本轮第一：{{ state.winner.name }}（{{ fmtElapsed(state.winner.elapsedMs) }}）
        <template v-if="state.judged">· 已判定{{ state.judged === 'correct' ? '答对' : '答错' }}</template>
      </p>

      <div v-if="state?.buzzes?.length" class="panel">
        <h2>本轮抢答顺序</h2>
        <ol class="buzz-list">
          <li v-for="b in state.buzzes" :key="b.playerId" :class="{ winner: b.isWinner, me: b.playerId === me?.id }">
            <span class="rank">{{ b.rank }}</span>
            <span class="bname">{{ b.name }}</span>
            <span class="btime">{{ fmtElapsed(b.elapsedMs) }}</span>
          </li>
        </ol>
      </div>

      <div class="panel">
        <h2>排行榜</h2>
        <LeaderboardTable :rows="state?.leaderboard || []" :mode="mode" :highlight-id="me?.id || ''" />
      </div>

      <button type="button" class="leave-link" @click="leave">换个名字重新加入</button>
    </template>
  </div>
</template>

<style scoped>
.player-page {
  min-height: 100vh; min-height: 100dvh; box-sizing: border-box;
  padding: calc(20px + env(safe-area-inset-top)) 16px calc(40px + env(safe-area-inset-bottom)); max-width: 640px; margin: 0 auto;
  background:
    radial-gradient(560px 300px at 90% -6%, rgba(147, 197, 253, 0.5), transparent 60%),
    linear-gradient(165deg, #eaf3ff 0%, #f4f9ff 48%, #e9f2ff 100%);
  font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #1d2b3a;
}
.player-head { text-align: center; margin: 10px 0 20px; }
.brand { font-size: 12px; letter-spacing: 0.3em; color: #7d90a6; }
.player-head h1 { margin: 8px 0 6px; font-size: 26px; line-height: 1.3; }
.head-sub { margin: 0; color: #5b7ba3; font-size: 15px; line-height: 1.7; }
.join-card, .panel {
  background: rgba(255, 255, 255, 0.94); border-radius: 18px; padding: 22px 20px;
  border: 1px solid rgba(190, 215, 248, 0.55);
  box-shadow: 0 10px 30px -12px rgba(47, 123, 255, 0.18);
  margin-bottom: 16px;
}
.field { display: block; margin-bottom: 16px; }
.field span { display: block; margin-bottom: 8px; font-size: 15.5px; font-weight: 700; color: #42566b; }
.code-input :deep(input) {
  text-transform: uppercase; letter-spacing: 0.35em; font-weight: 800; text-align: center; font-size: 20px;
}
.join-btn { width: 100%; height: 52px; font-size: 17px; font-weight: 700; }
.join-tip { text-align: center; margin: 12px 0 0; }
.me-bar {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  background: #fff; border-radius: 14px; padding: 12px 16px; margin-bottom: 14px;
  border: 1px solid rgba(190, 215, 248, 0.55);
}
.me-name { font-size: 18px; font-weight: 800; }
.me-score { color: #2f7bff; font-weight: 800; }
.me-phase { margin-left: auto; color: #5b7ba3; font-size: 14px; }
.question {
  text-align: center; font-size: 20px; font-weight: 700; line-height: 1.5;
  margin: 6px 4px 16px;
}
.buzz-btn { -webkit-touch-callout: none;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  width: min(300px, 78vw); aspect-ratio: 1; border-radius: 50%;
  margin: 10px auto 14px; border: none; cursor: pointer; color: #fff;
  font-family: inherit; -webkit-tap-highlight-color: transparent;
  touch-action: manipulation; user-select: none;
  transition: transform 0.08s ease, background 0.2s ease;
}
.buzz-btn:active:not(:disabled) { transform: scale(0.96); }
.buzz-btn:disabled { cursor: default; }
.buzz-btn.idle { background: radial-gradient(circle at 35% 30%, #9db8d6, #6d8cae); box-shadow: 0 18px 40px -14px rgba(66, 86, 107, 0.6); }
.buzz-btn.countdown { background: radial-gradient(circle at 35% 30%, #ffb84d, #e8890c); box-shadow: 0 18px 40px -14px rgba(232, 137, 12, 0.65); }
.buzz-btn.open {
  background: radial-gradient(circle at 35% 30%, #3ed598, #149a68);
  box-shadow: 0 18px 44px -12px rgba(20, 154, 104, 0.7);
  animation: buzz-pulse 0.7s ease-in-out infinite alternate;
}
.buzz-btn.done { background: radial-gradient(circle at 35% 30%, #ffb84d, #ff8a3d); box-shadow: 0 18px 40px -14px rgba(255, 138, 61, 0.65); }
.buzz-btn.closed { background: radial-gradient(circle at 35% 30%, #8fa3ba, #5b7ba6); box-shadow: 0 18px 40px -14px rgba(91, 123, 166, 0.6); }
@keyframes buzz-pulse { from { transform: scale(1); } to { transform: scale(1.045); } }
.buzz-text { font-size: 46px; font-weight: 900; line-height: 1.1; }
.buzz-sub { font-size: 15px; opacity: 0.92; }
.buzz-msg { text-align: center; font-size: 17px; font-weight: 700; color: #b25e09; min-height: 24px; margin: 0 0 16px; }
.panel h2 { margin: 0 0 14px; font-size: 16px; }
.buzz-list { list-style: none; margin: 0; padding: 0; }
.buzz-list li {
  display: flex; align-items: center; gap: 12px; padding: 9px 12px;
  border-radius: 12px; margin-bottom: 8px; background: #f4f9ff;
}
.buzz-list li.winner { background: #fff4e0; outline: 1px solid #ffd28a; }
.buzz-list li.me { outline: 2px solid #2f7bff; }
.rank {
  width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
  background: #2f7bff; color: #fff; font-weight: 800; font-size: 13px; flex: none;
}
li.winner .rank { background: linear-gradient(135deg, #ffb84d, #ff8a3d); }
.bname { font-weight: 700; }
.btime { margin-left: auto; color: #7d90a6; font-variant-numeric: tabular-nums; }
.leave-link {
  display: block; margin: 6px auto 0; background: none; border: none; cursor: pointer;
  min-height: 48px; padding: 12px 20px; color: #5b7ba3; font-size: 14.5px; text-decoration: underline; font-family: inherit;
}
</style>
