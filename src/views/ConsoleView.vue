<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check, Close, Delete, Lock, Monitor, RefreshRight, Right, VideoPlay,
} from '@element-plus/icons-vue'
import { api, fmtElapsed, modeLabel, PHASE_LABELS, screenUrl } from '../api.js'
import { phaseSecondsLeft, useNowTick, usePolling } from '../usePolling.js'
import LeaderboardTable from '../components/LeaderboardTable.vue'

const props = defineProps({ roomId: { type: String, required: true } })
const emit = defineEmits(['unauthorized', 'room-updated', 'navigate'])

const room = ref(null)
const offset = ref(0)
const busy = ref(false)
const question = ref('')
const countdownSec = ref(3)
const windowSec = ref(20)
let questionRoundKey = ''

const now = useNowTick(100)
const secondsLeft = computed(() => phaseSecondsLeft(room.value, now.value, offset.value))
const phase = computed(() => room.value?.phase || 'idle')
const running = computed(() => phase.value === 'countdown' || phase.value === 'open')

function applyRoom(data) {
  room.value = data
  offset.value = data.serverNow - Date.now()
  emit('room-updated', data)
  // 新一轮待开始时把题干框同步为服务端值（不打断主持人正在输入的当前轮）
  const key = `${data.roundNo}:${data.phase}`
  if (data.phase === 'idle' && questionRoundKey !== key) {
    questionRoundKey = key
    question.value = data.question || ''
    countdownSec.value = data.countdownSec || 3
    windowSec.value = data.windowSec || 20
  }
}

const { error: pollError, refresh } = usePolling(async () => {
  try {
    const data = await api.getRoom(props.roomId)
    applyRoom(data.room)
  } catch (e) {
    if (e.status === 401) { emit('unauthorized'); return }
    throw e
  }
}, 700)

async function act(fn, successMsg) {
  if (busy.value) return
  busy.value = true
  try {
    const data = await fn()
    if (data?.room) applyRoom(data.room)
    else await refresh()
    if (successMsg) ElMessage.success(successMsg)
  } catch (e) {
    if (e.status === 401) emit('unauthorized')
    else ElMessage.error(e.message)
    refresh()
  } finally {
    busy.value = false
  }
}

const start = () => act(
  () => api.startRound(props.roomId, { question: question.value, countdownSec: countdownSec.value, windowSec: windowSec.value }),
)
const lock = () => act(() => api.lockRound(props.roomId), '本轮已锁定')
const nextRound = () => act(() => api.nextRound(props.roomId))
const judge = (result) => act(() => api.judge(props.roomId, result), result === 'correct' ? '已判对并加分' : '已判错并扣分')
const undoJudge = () => act(() => api.undoJudge(props.roomId), '已撤销判定')
const setWinner = (playerId) => act(() => api.setWinner(props.roomId, playerId), '已改判第一名')

async function clearRound() {
  try {
    await ElMessageBox.confirm('清空本轮抢答顺序与判定（题号不变，分数判定会撤销）？', '清空本轮', {
      type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消',
    })
  } catch { return }
  act(() => api.clearRound(props.roomId), '本轮已清空')
}
async function toggleJoin(val) {
  await act(() => api.updateRoom(props.roomId, {
    title: room.value.title, mode: room.value.mode,
    correctScore: room.value.correctScore, wrongScore: room.value.wrongScore,
    joinOpen: val,
  }), val ? '已开放加入' : '已停止加入')
}
function openScreen() {
  if (room.value) window.open(screenUrl(room.value.screenToken), '_blank')
}
watch(phase, (p, prev) => {
  if (prev === 'countdown' && p === 'open') ElMessage.success('抢答开始！')
})
</script>

<template>
  <div v-if="room">
    <el-alert v-if="pollError" type="warning" :title="`连接异常：${pollError}`" show-icon :closable="false" style="margin-bottom: 14px" />

    <!-- 状态横幅 -->
    <div class="phase-banner" :class="`phase-${phase}`">
      <div class="banner-left">
        <div class="banner-round">第 {{ room.roundNo }} 轮 · {{ modeLabel(room.mode) }} · 房间码 <strong>{{ room.code }}</strong></div>
        <div class="banner-phase">
          {{ PHASE_LABELS[phase] }}
          <span v-if="secondsLeft !== null" class="banner-seconds">{{ secondsLeft }} 秒</span>
        </div>
        <div v-if="room.question" class="banner-question">{{ room.question }}</div>
        <div v-else class="banner-question muted-light">（未填写题目）</div>
      </div>
      <div class="banner-winner">
        <template v-if="room.winner">
          <div class="winner-label">{{ room.judged ? (room.judged === 'correct' ? '答对' : '答错') : '抢到第一' }}</div>
          <div class="winner-name">{{ room.winner.name }}</div>
          <div class="winner-time">用时 {{ fmtElapsed(room.winner.elapsedMs) }}</div>
        </template>
        <template v-else>
          <div class="winner-label">等待抢答</div>
          <div class="winner-name dim">{{ room.playerCount }} 人已加入</div>
        </template>
      </div>
    </div>

    <div class="console-grid">
      <div class="console-main">
        <!-- 主持人控制 -->
        <el-card shadow="never" class="block">
          <template #header><span class="sec-title">主持人控制</span></template>
          <el-form label-width="92px">
            <el-form-item label="本轮题目">
              <el-input
                v-model="question" maxlength="200" :disabled="running"
                placeholder="可空：只在大屏与记录里展示，如「安全生产月是几月？」"
              />
            </el-form-item>
            <el-form-item label="倒计时">
              <el-radio-group v-model="countdownSec" :disabled="running">
                <el-radio-button :value="3">3 秒</el-radio-button>
                <el-radio-button :value="5">5 秒</el-radio-button>
                <el-radio-button :value="10">10 秒</el-radio-button>
              </el-radio-group>
              <span class="muted small hint">倒计时结束后开放抢答，选手提前拍会提示抢跑</span>
            </el-form-item>
            <el-form-item label="抢答窗口">
              <el-select v-model="windowSec" :disabled="running" style="width: 150px">
                <el-option :value="10" label="10 秒" />
                <el-option :value="20" label="20 秒" />
                <el-option :value="30" label="30 秒" />
                <el-option :value="60" label="60 秒" />
              </el-select>
              <span class="muted small hint">开放后到时自动关闭，也可手动锁定</span>
            </el-form-item>
          </el-form>
          <div class="control-row">
            <el-button
              type="primary" size="large" :icon="VideoPlay" :loading="busy" :disabled="running"
              @click="start"
            >
              {{ phase === 'closed' ? '开始下一轮抢答' : '开始抢答' }}
            </el-button>
            <el-button size="large" :icon="Lock" :loading="busy" :disabled="!running" @click="lock">锁定本轮</el-button>
            <el-button size="large" :icon="Right" :loading="busy" :disabled="phase !== 'closed'" @click="nextRound">下一轮</el-button>
            <el-button size="large" plain :icon="Delete" :loading="busy" @click="clearRound">清空本轮</el-button>
          </div>
          <div class="judge-row">
            <span class="judge-label">判定第一名：</span>
            <el-button
              type="success" :icon="Check" :loading="busy" :disabled="!room.winner"
              @click="judge('correct')"
            >
              判对 +{{ room.correctScore }}
            </el-button>
            <el-button
              type="danger" plain :icon="Close" :loading="busy" :disabled="!room.winner"
              @click="judge('wrong')"
            >
              判错 {{ room.wrongScore }}
            </el-button>
            <el-button v-if="room.judged" :icon="RefreshRight" :loading="busy" @click="undoJudge">撤销判定</el-button>
            <span v-if="room.judged" class="muted small">
              已判定{{ room.judged === 'correct' ? '答对' : '答错' }}（{{ room.scoreDelta > 0 ? '+' : '' }}{{ room.scoreDelta }} 分），可改判
            </span>
          </div>
        </el-card>

        <!-- 抢答顺序 -->
        <el-card shadow="never" class="block">
          <template #header>
            <span class="sec-title">抢答顺序（服务端判定）</span>
            <span v-if="room.early?.length" class="early-note">抢跑：{{ room.early.map((e) => e.name).join('、') }}</span>
          </template>
          <el-empty v-if="!room.buzzes.length" description="还没有人抢答" :image-size="72" />
          <ol v-else class="buzz-list">
            <li v-for="b in room.buzzes" :key="b.playerId" :class="{ winner: b.isWinner }">
              <span class="buzz-rank">{{ b.rank }}</span>
              <span class="buzz-name">{{ b.name }}</span>
              <el-tag v-if="b.isWinner" type="warning" effect="dark" size="small">第一名</el-tag>
              <span class="buzz-time">{{ fmtElapsed(b.elapsedMs) }}</span>
              <el-button
                v-if="!b.isWinner" size="small" text type="primary" :loading="busy"
                @click="setWinner(b.playerId)"
              >
                设为第一
              </el-button>
            </li>
          </ol>
        </el-card>
      </div>

      <div class="console-side">
        <el-card shadow="never" class="block">
          <template #header><span class="sec-title">现场入口</span></template>
          <div class="entry-row">
            <span>允许选手加入</span>
            <el-switch :model-value="room.joinOpen" @change="toggleJoin" />
          </div>
          <div class="entry-btns">
            <el-button type="primary" plain @click="emit('navigate', 'share')">二维码与房间码</el-button>
            <el-button :icon="Monitor" @click="openScreen">打开大屏页</el-button>
          </div>
          <p class="muted small entry-tip">大屏页免登录，适合投屏：显示题目、状态、抢到者与排行榜。</p>
        </el-card>

        <el-card shadow="never" class="block">
          <template #header><span class="sec-title">排行榜</span></template>
          <LeaderboardTable :rows="room.leaderboard" :mode="room.mode" />
        </el-card>
      </div>
    </div>
  </div>
  <el-card v-else shadow="never"><el-skeleton :rows="6" animated /></el-card>
</template>

<style scoped>
.phase-banner {
  display: flex; justify-content: space-between; gap: 20px; flex-wrap: wrap;
  border-radius: 18px; padding: 20px 24px; margin-bottom: 16px; color: #fff;
  background: linear-gradient(120deg, #2f7bff, #4a9bff);
  box-shadow: 0 14px 34px -14px rgba(47, 123, 255, 0.55);
}
.phase-banner.phase-countdown { background: linear-gradient(120deg, #e8890c, #ffb84d); }
.phase-banner.phase-open { background: linear-gradient(120deg, #1fa36b, #2fbf8f); }
.phase-banner.phase-closed { background: linear-gradient(120deg, #42566b, #5b7ba6); }
.banner-round { font-size: 13px; opacity: 0.9; letter-spacing: 0.04em; }
.banner-phase { font-size: 34px; font-weight: 800; line-height: 1.25; margin-top: 4px; }
.banner-seconds { font-size: 24px; font-weight: 700; opacity: 0.95; }
.banner-question { font-size: 16px; margin-top: 4px; max-width: 640px; }
.muted-light { opacity: 0.75; }
.banner-winner { text-align: right; min-width: 180px; }
.winner-label { font-size: 13px; letter-spacing: 0.2em; opacity: 0.9; }
.winner-name { font-size: 34px; font-weight: 800; line-height: 1.25; }
.winner-name.dim { opacity: 0.85; font-size: 24px; }
.winner-time { font-size: 14px; opacity: 0.92; }
.console-grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: 16px; align-items: stretch; }
/* 左右两列底边对齐：每列最后一张卡撑满剩余高度 */
.console-main, .console-side { display: flex; flex-direction: column; min-width: 0; }
.console-main > .block:last-child, .console-side > .block:last-child { flex: 1; margin-bottom: 0; }
.block { margin-bottom: 16px; }
.hint { margin-left: 12px; }
.control-row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 6px; }
.judge-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 16px; padding-top: 16px; border-top: 1px dashed #dbe7f7; }
.judge-label { font-weight: 700; color: #42566b; }
.early-note { float: right; color: #e8890c; font-size: 13px; }
.buzz-list { list-style: none; margin: 0; padding: 0; }
.buzz-list li {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 12px; border-radius: 12px; margin-bottom: 8px; background: #f4f9ff;
}
.buzz-list li.winner { background: #fff4e0; outline: 1px solid #ffd28a; }
.buzz-rank {
  width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center;
  background: #2f7bff; color: #fff; font-weight: 800; flex: none;
}
li.winner .buzz-rank { background: linear-gradient(135deg, #ffb84d, #ff8a3d); }
.buzz-name { font-weight: 700; font-size: 16px; color: #1d2b3a; }
.buzz-time { margin-left: auto; color: #7d90a6; font-variant-numeric: tabular-nums; }
.entry-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; font-weight: 600; color: #42566b; }
.entry-btns { display: flex; gap: 10px; flex-wrap: nowrap; }
.entry-btns .el-button { flex: none; white-space: nowrap; }
.control-row .el-button, .judge-row .el-button { flex: none; white-space: nowrap; }
.entry-tip { margin: 12px 0 0; line-height: 1.7; }
@media (max-width: 1080px) { .console-grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) {
  .banner-phase, .winner-name { font-size: 26px; }
  .banner-winner { text-align: left; }
  .hint { display: block; margin: 6px 0 0; }
}
</style>
