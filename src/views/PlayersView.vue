<script setup>
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Download, Edit, Minus, Plus, RefreshLeft } from '@element-plus/icons-vue'
import { api, nameLabel } from '../api.js'
import { usePolling } from '../usePolling.js'
import LeaderboardTable from '../components/LeaderboardTable.vue'

const props = defineProps({ roomId: { type: String, required: true } })
const emit = defineEmits(['unauthorized', 'room-updated'])
const room = ref(null)
const busy = ref(false)

const { error: pollError, refresh } = usePolling(async () => {
  try {
    const data = await api.getRoom(props.roomId)
    room.value = data.room
    emit('room-updated', data.room)
  } catch (e) {
    if (e.status === 401) { emit('unauthorized'); return }
    throw e
  }
}, 1500)

async function act(fn, successMsg) {
  if (busy.value) return
  busy.value = true
  try {
    const data = await fn()
    if (data?.room) room.value = data.room
    else await refresh()
    if (successMsg) ElMessage.success(successMsg)
  } catch (e) {
    if (e.status === 401) emit('unauthorized')
    else ElMessage.error(e.message)
  } finally {
    busy.value = false
  }
}

const adjust = (row, delta) => act(() => api.adjustScore(props.roomId, row.id, delta))
async function adjustCustom(row) {
  let value
  try {
    const res = await ElMessageBox.prompt(
      `给「${row.name}」加减分（正数加分、负数扣分，如 10 或 -5）`,
      '手动调整分数',
      { inputPattern: /^-?\d+$/, inputErrorMessage: '请输入整数', confirmButtonText: '确定', cancelButtonText: '取消' },
    )
    value = Number(res.value)
  } catch { return }
  if (!value) { ElMessage.warning('分值不能为 0'); return }
  adjust(row, value)
}
async function rename(row) {
  let value
  try {
    const res = await ElMessageBox.prompt(`修改${nameLabel(room.value.mode)}`, '改名', {
      inputValue: row.name, confirmButtonText: '保存', cancelButtonText: '取消',
      inputValidator: (v) => (v && v.trim() ? true : '名字不能为空'),
    })
    value = res.value.trim()
  } catch { return }
  act(() => api.renamePlayer(props.roomId, row.id, value), '已改名')
}
async function remove(row) {
  try {
    await ElMessageBox.confirm(`确定移除「${row.name}」吗？其分数会从排行榜消失，历史记录保留名字。`, '移除选手', {
      type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消',
    })
  } catch { return }
  act(() => api.deletePlayer(props.roomId, row.id), '选手已移除')
}
async function resetScores() {
  try {
    await ElMessageBox.confirm('把所有选手分数重置为 0？抢答记录保留。', '重置分数', {
      type: 'warning', confirmButtonText: '重置', cancelButtonText: '取消',
    })
  } catch { return }
  act(() => api.resetScores(props.roomId), '分数已重置')
}
async function clearPlayers() {
  try {
    await ElMessageBox.confirm('清空全部选手、分数与抢答记录？房间和二维码保留，选手需重新扫码加入。', '清空选手', {
      type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消',
    })
  } catch { return }
  act(() => api.clearPlayers(props.roomId), '已清空选手')
}
async function exportCsv() {
  try { await api.exportLeaderboard(props.roomId) } catch (e) { ElMessage.error(e.message) }
}
</script>

<template>
  <div v-if="room">
    <el-alert v-if="pollError" type="warning" :title="`连接异常：${pollError}`" show-icon :closable="false" style="margin-bottom: 14px" />
    <div class="toolbar">
      <span class="muted">共 {{ room.playerCount }} 名选手 · 房间码 <strong class="code">{{ room.code }}</strong>{{ room.joinOpen ? ' · 可加入' : ' · 已停止加入' }}</span>
      <span class="spacer" />
      <el-button :icon="Download" @click="exportCsv">导出排行榜 CSV</el-button>
      <el-button :icon="RefreshLeft" :loading="busy" @click="resetScores">重置分数</el-button>
      <el-button type="danger" plain :icon="Delete" :loading="busy" @click="clearPlayers">清空选手</el-button>
    </div>
    <el-card shadow="never">
      <template #header><span class="sec-title">排行榜（实时）</span></template>
      <LeaderboardTable :rows="room.leaderboard" :mode="room.mode">
        <template #actions="{ row }">
          <el-button size="small" :icon="Plus" :loading="busy" @click="adjust(row, 1)">1</el-button>
          <el-button size="small" :icon="Minus" :loading="busy" @click="adjust(row, -1)">1</el-button>
          <el-button size="small" type="primary" plain :loading="busy" @click="adjustCustom(row)">加减分</el-button>
          <el-button size="small" :icon="Edit" :loading="busy" @click="rename(row)">改名</el-button>
          <el-button size="small" type="danger" plain :icon="Delete" :loading="busy" @click="remove(row)">移除</el-button>
        </template>
      </LeaderboardTable>
    </el-card>
  </div>
  <el-card v-else shadow="never"><el-skeleton :rows="6" animated /></el-card>
</template>

<style scoped>
.code { color: #2f7bff; letter-spacing: 0.1em; }
</style>
