<script setup>
import { computed, ref, watch } from 'vue'
import QRCode from 'qrcode'
import { api, fmtElapsed, joinByCodeUrl, PHASE_LABELS } from '../api.js'
import { phaseSecondsLeft, useNowTick, usePolling } from '../usePolling.js'

const props = defineProps({ screenToken: { type: String, required: true } })
const state = ref(null)
const offset = ref(0)
const qrDataUrl = ref('')

const now = useNowTick(100)
const secondsLeft = computed(() => phaseSecondsLeft(state.value, now.value, offset.value))
const phase = computed(() => state.value?.phase || 'idle')
const topRows = computed(() => (state.value?.leaderboard || []).slice(0, 10))

const { error: pollError } = usePolling(async () => {
  const data = await api.screenState(props.screenToken)
  state.value = data.state
  offset.value = data.state.serverNow - Date.now()
}, 700)

watch(() => state.value?.code, async (code) => {
  if (!code) return
  try {
    qrDataUrl.value = await QRCode.toDataURL(joinByCodeUrl(code), {
      width: 512, margin: 1, errorCorrectionLevel: 'M',
      color: { dark: '#0b1e3a', light: '#ffffff' },
    })
  } catch { qrDataUrl.value = '' }
})

function fullscreen() {
  try {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen()
  } catch { /* ignore */ }
}
const phaseHint = computed(() => {
  if (!state.value) return ''
  if (phase.value === 'idle') return '扫码加入，等主持人发令'
  if (phase.value === 'countdown') return '准备抢答，别抢跑'
  if (phase.value === 'open') return '抢答中！拍手机上的绿色按钮'
  return state.value.winner ? '本轮抢答结束' : '本轮无人抢答'
})
</script>

<template>
  <div class="screen-page" :class="`phase-${phase}`">
    <header class="screen-head">
      <div>
        <div class="kicker">现场抢答 · 第 {{ state?.roundNo ?? 1 }} 轮</div>
        <h1>{{ state?.title || '现场抢答' }}</h1>
      </div>
      <div class="head-right">
        <div class="join-box">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="扫码加入二维码" />
          <div class="join-text">
            <div class="join-label">扫码加入 · 房间码</div>
            <div class="join-code">{{ state?.code || '------' }}</div>
            <div class="join-count">{{ state?.playerCount ?? 0 }} 人已加入</div>
          </div>
        </div>
        <button type="button" class="fs-btn" @click="fullscreen">全屏</button>
      </div>
    </header>

    <el-alert v-if="pollError && !state" type="error" :title="pollError" show-icon :closable="false" class="screen-alert" />

    <main class="screen-main">
      <section class="stage">
        <div class="phase-label">{{ PHASE_LABELS[phase] }}</div>
        <p v-if="state?.question" class="question">{{ state.question }}</p>

        <div v-if="phase === 'countdown'" class="big-count">{{ secondsLeft }}</div>
        <div v-else-if="state?.winner" class="winner-box">
          <div class="winner-label">
            {{ state.judged ? (state.judged === 'correct' ? '答对了' : '答错了') : '抢到第一' }}
          </div>
          <div class="winner-name">{{ state.winner.name }}</div>
          <div class="winner-time">用时 {{ fmtElapsed(state.winner.elapsedMs) }}</div>
        </div>
        <div v-else-if="phase === 'open'" class="big-open">
          抢！
          <span v-if="secondsLeft !== null" class="open-seconds">还剩 {{ secondsLeft }} 秒</span>
        </div>
        <div v-else class="big-wait">{{ phase === 'closed' ? '本轮结束' : '等待开始' }}</div>

        <p class="phase-hint">{{ phaseHint }}</p>

        <ol v-if="state?.buzzes?.length" class="buzz-strip">
          <li v-for="b in state.buzzes" :key="b.playerId" :class="{ winner: b.isWinner }">
            <span class="b-rank">{{ b.rank }}</span>
            <span class="b-name">{{ b.name }}</span>
            <span class="b-time">{{ fmtElapsed(b.elapsedMs) }}</span>
          </li>
        </ol>
      </section>

      <aside class="board">
        <h2>排行榜</h2>
        <p v-if="!topRows.length" class="board-empty">还没有选手加入</p>
        <ol v-else class="board-list">
          <li v-for="row in topRows" :key="row.id">
            <span class="rank" :class="{ top: row.rank <= 3 }">{{ row.rank }}</span>
            <span class="name">{{ row.name }}</span>
            <span class="score">{{ row.score }}</span>
          </li>
        </ol>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.screen-page {
  min-height: 100dvh; box-sizing: border-box; padding: 28px 36px 36px;
  color: #eaf2ff; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  background:
    radial-gradient(900px 500px at 85% -10%, rgba(47, 123, 255, 0.35), transparent 60%),
    radial-gradient(700px 420px at -10% 110%, rgba(231, 84, 140, 0.18), transparent 60%),
    linear-gradient(160deg, #081a38 0%, #0b2447 55%, #081a38 100%);
}
.screen-page.phase-open {
  background:
    radial-gradient(900px 500px at 85% -10%, rgba(47, 191, 143, 0.32), transparent 60%),
    linear-gradient(160deg, #06281d 0%, #0a3a2a 55%, #06281d 100%);
}
.screen-page.phase-countdown {
  background:
    radial-gradient(900px 500px at 85% -10%, rgba(255, 184, 77, 0.3), transparent 60%),
    linear-gradient(160deg, #2b1c05 0%, #3d2708 55%, #2b1c05 100%);
}
.screen-head { display: flex; justify-content: space-between; gap: 24px; flex-wrap: wrap; align-items: flex-start; }
.kicker { letter-spacing: 0.35em; font-size: 14px; color: #9fc2f5; font-weight: 700; }
.screen-head h1 { margin: 8px 0 0; font-size: clamp(28px, 4vw, 46px); line-height: 1.2; }
.head-right { display: flex; gap: 14px; align-items: flex-start; }
.join-box {
  display: flex; gap: 16px; align-items: center;
  background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(159, 194, 245, 0.35);
  border-radius: 18px; padding: 12px 18px 12px 12px;
}
.join-box img { width: 104px; height: 104px; border-radius: 10px; background: #fff; }
.join-label { font-size: 14px; color: #9fc2f5; }
.join-code {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 42px; font-weight: 900; letter-spacing: 0.22em; line-height: 1.15; color: #fff;
}
.join-count { font-size: 14px; color: #c9dcfa; }
.fs-btn {
  background: rgba(255, 255, 255, 0.1); color: #eaf2ff; border: 1px solid rgba(159, 194, 245, 0.4);
  border-radius: 10px; padding: 9px 16px; cursor: pointer; font-family: inherit; font-size: 14px;
}
.fs-btn:hover { background: rgba(255, 255, 255, 0.2); }
.screen-alert { margin-top: 20px; }
.screen-main {
  display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(300px, 1fr);
  gap: 28px; margin-top: 28px; align-items: start;
}
.stage { text-align: center; padding: 10px 6px; }
.phase-label {
  display: inline-block; padding: 7px 22px; border-radius: 999px;
  background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(159, 194, 245, 0.4);
  font-size: 18px; font-weight: 700; letter-spacing: 0.25em; text-indent: 0.25em;
}
.question { font-size: clamp(26px, 3.6vw, 44px); font-weight: 800; line-height: 1.4; margin: 26px 0 6px; }
.big-count { font-size: clamp(130px, 22vw, 280px); font-weight: 900; line-height: 1.05; color: #ffb84d; }
.big-open { font-size: clamp(110px, 18vw, 220px); font-weight: 900; line-height: 1.1; color: #3ed598; }
.open-seconds { display: block; font-size: clamp(20px, 2.6vw, 32px); color: #b9f2dd; font-weight: 700; }
.big-wait { font-size: clamp(56px, 9vw, 110px); font-weight: 900; line-height: 1.2; color: #9fc2f5; margin-top: 18px; }
.winner-box { margin-top: 16px; }
.winner-label { font-size: clamp(18px, 2.4vw, 28px); letter-spacing: 0.4em; text-indent: 0.4em; color: #ffd28a; font-weight: 800; }
.winner-name { font-size: clamp(64px, 11vw, 150px); font-weight: 900; line-height: 1.15; color: #fff; word-break: break-all; }
.winner-time { font-size: clamp(20px, 2.8vw, 34px); color: #c9dcfa; font-weight: 700; }
.phase-hint { font-size: clamp(17px, 2.2vw, 26px); color: #c9dcfa; margin: 18px 0 0; }
.buzz-strip {
  list-style: none; display: flex; flex-wrap: wrap; gap: 12px; justify-content: center;
  margin: 28px 0 0; padding: 0;
}
.buzz-strip li {
  display: flex; align-items: center; gap: 10px; padding: 10px 18px; border-radius: 999px;
  background: rgba(255, 255, 255, 0.09); border: 1px solid rgba(159, 194, 245, 0.3);
  font-size: clamp(16px, 2vw, 22px);
}
.buzz-strip li.winner { background: rgba(255, 184, 77, 0.22); border-color: #ffb84d; }
.b-rank {
  width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center;
  background: #2f7bff; color: #fff; font-weight: 900; font-size: 15px;
}
li.winner .b-rank { background: linear-gradient(135deg, #ffb84d, #ff8a3d); }
.b-name { font-weight: 800; }
.b-time { color: #9fc2f5; font-variant-numeric: tabular-nums; }
.board {
  background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(159, 194, 245, 0.3);
  border-radius: 20px; padding: 22px 24px;
}
.board h2 { margin: 0 0 16px; font-size: 26px; letter-spacing: 0.15em; }
.board-empty { color: #9fc2f5; font-size: 18px; }
.board-list { list-style: none; margin: 0; padding: 0; }
.board-list li {
  display: flex; align-items: center; gap: 14px; padding: 10px 4px;
  border-bottom: 1px dashed rgba(159, 194, 245, 0.22); font-size: clamp(18px, 2.2vw, 26px);
}
.board-list li:last-child { border-bottom: none; }
.rank {
  width: 38px; height: 38px; border-radius: 50%; display: grid; place-items: center; flex: none;
  background: rgba(255, 255, 255, 0.12); font-weight: 900; font-size: 17px;
}
.rank.top { background: linear-gradient(135deg, #ffb84d, #ff8a3d); color: #fff; }
.name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.score { margin-left: auto; font-weight: 900; font-variant-numeric: tabular-nums; }
@media (max-width: 900px) {
  .screen-page { padding: 20px 16px 28px; }
  .screen-main { grid-template-columns: minmax(0, 1fr); }
  .join-box img { width: 84px; height: 84px; }
  .join-code { font-size: 32px; }
}
</style>
