<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Monitor, RefreshRight } from '@element-plus/icons-vue'
import { api, joinByCodeUrl, joinUrl, screenUrl } from '../api.js'
import QrCard from '../components/QrCard.vue'

const props = defineProps({ roomId: { type: String, required: true } })
const emit = defineEmits(['unauthorized', 'room-updated'])
const room = ref(null)
const busy = ref(false)

const joinLink = computed(() => (room.value ? joinUrl(room.value.joinToken) : ''))
const screenLink = computed(() => (room.value ? screenUrl(room.value.screenToken) : ''))

async function load() {
  try {
    const data = await api.getRoom(props.roomId)
    room.value = data.room
    emit('room-updated', data.room)
  } catch (e) {
    if (e.status === 401) emit('unauthorized')
    else ElMessage.error(e.message)
  }
}
onMounted(load)

async function act(fn, confirmText, successMsg) {
  try {
    await ElMessageBox.confirm(confirmText, '请确认', {
      type: 'warning', confirmButtonText: '确定', cancelButtonText: '取消',
    })
  } catch { return }
  busy.value = true
  try {
    const data = await fn()
    room.value = data.room
    ElMessage.success(successMsg)
  } catch (e) { ElMessage.error(e.message) } finally { busy.value = false }
}
const regenJoin = () => act(
  () => api.regenerateJoinToken(props.roomId),
  '换新二维码后，旧二维码立即失效，已加入选手的手机也需重新扫码。确定？',
  '已生成新二维码',
)
const regenScreen = () => act(
  () => api.regenerateScreenToken(props.roomId),
  '换新大屏链接后，旧链接立即失效。确定？',
  '已生成新大屏链接',
)
const regenCode = () => act(
  () => api.regenerateCode(props.roomId),
  '换新房间码后，旧房间码不能再加入。确定？',
  '已生成新房间码',
)
async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(`${label}已复制`)
  } catch {
    ElMessage.warning('复制失败，请长按/选中手动复制')
  }
}
</script>

<template>
  <div v-if="room" class="share-grid">
    <el-card shadow="never">
      <template #header><span class="sec-title">选手扫码加入</span></template>
      <QrCard
        :url="joinLink"
        :title="room.title"
        :subtitle="`扫码填${room.mode === 'team' ? '队名' : '名字'}加入抢答 · 房间码 ${room.code}`"
        :tip="`选手扫码填${room.mode === 'team' ? '队名' : '名字'}即可加入，无需登录`"
        kicker="扫 码 抢 答"
        file-label="抢答二维码"
      />
      <div class="code-box">
        <div class="code-label">房间码（手动输入加入）</div>
        <div class="code-value">{{ room.code }}</div>
        <div class="code-actions">
          <el-button size="small" :icon="CopyDocument" @click="copy(room.code, '房间码')">复制房间码</el-button>
          <el-button size="small" :icon="CopyDocument" @click="copy(joinByCodeUrl(room.code), '输码加入链接')">复制输码链接</el-button>
          <el-button size="small" plain :icon="RefreshRight" :loading="busy" @click="regenCode">换房间码</el-button>
        </div>
      </div>
      <div class="danger-row">
        <el-button plain :icon="RefreshRight" :loading="busy" @click="regenJoin">换新二维码（旧码作废）</el-button>
      </div>
    </el-card>

    <el-card shadow="never">
      <template #header><span class="sec-title">大屏展示（投屏）</span></template>
      <QrCard
        :url="screenLink"
        :title="room.title"
        subtitle="大屏展示页：题目、状态、抢到者与排行榜"
        tip="在投屏电脑上打开大屏链接即可，无需登录"
        kicker="大 屏 展 示"
        file-label="大屏二维码"
      />
      <div class="screen-actions">
        <el-button type="primary" :icon="Monitor" @click="window.open(screenLink, '_blank')">打开大屏页</el-button>
        <el-button :icon="CopyDocument" @click="copy(screenLink, '大屏链接')">复制大屏链接</el-button>
      </div>
      <p class="muted small tip">
        大屏页深色大字，显示题目、倒计时/抢答状态、抢到者、抢答顺序与排行榜，并带房间码方便选手手动加入。
      </p>
      <div class="danger-row">
        <el-button plain :icon="RefreshRight" :loading="busy" @click="regenScreen">换新大屏链接（旧链接作废）</el-button>
      </div>
    </el-card>
  </div>
  <el-card v-else shadow="never"><el-skeleton :rows="6" animated /></el-card>
</template>

<style scoped>
.share-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr)); gap: 16px; align-items: stretch; }
/* 并排两卡等高：卡体撑满、底部换码按钮贴底对齐 */
.share-grid .el-card { height: 100%; display: flex; flex-direction: column; }
.share-grid .el-card :deep(.el-card__body) { flex: 1; display: flex; flex-direction: column; }
.code-box {
  margin-top: 18px; padding: 16px; text-align: center;
  background: #f4f9ff; border: 1px dashed #bfd7ff; border-radius: 14px;
}
.code-label { font-size: 13px; color: #7d90a6; }
.code-value {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 40px; font-weight: 800; letter-spacing: 0.28em; text-indent: 0.28em;
  color: #2f7bff; margin: 6px 0 12px;
}
.code-actions, .screen-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: nowrap; }
.screen-actions { margin-top: 16px; }
.tip { margin: 14px 0 0; line-height: 1.7; }
.danger-row { margin-top: auto; padding-top: 16px; border-top: 1px dashed #dbe7f7; text-align: center; }
.code-actions .el-button, .screen-actions .el-button, .danger-row .el-button { flex: none; white-space: nowrap; }
@media (max-width: 560px) { .code-actions, .screen-actions { flex-wrap: wrap; } }
</style>
