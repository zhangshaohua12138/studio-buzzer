<script setup>
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Download } from '@element-plus/icons-vue'
import { api, fmtClock, fmtElapsed, nameLabel } from '../api.js'
import { usePolling } from '../usePolling.js'
import LeaderboardTable from '../components/LeaderboardTable.vue'

const props = defineProps({ roomId: { type: String, required: true } })
const emit = defineEmits(['unauthorized', 'room-updated'])
const room = ref(null)
const rounds = ref([])
const adjustments = ref([])
const busy = ref(false)

const { error: pollError, refresh } = usePolling(async () => {
  try {
    const data = await api.records(props.roomId)
    room.value = data.room
    rounds.value = data.rounds
    adjustments.value = data.adjustments
    emit('room-updated', data.room)
  } catch (e) {
    if (e.status === 401) { emit('unauthorized'); return }
    throw e
  }
}, 3000)

async function exportLeaderboard() {
  try { await api.exportLeaderboard(props.roomId) } catch (e) { ElMessage.error(e.message) }
}
async function exportRecords() {
  try { await api.exportRecords(props.roomId) } catch (e) { ElMessage.error(e.message) }
}
async function clearAll() {
  try {
    await ElMessageBox.confirm('清空全部抢答记录与计分记录，分数归零、轮次回到第 1 轮？选手保留。', '清空记录', {
      type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消',
    })
  } catch { return }
  busy.value = true
  try {
    await api.clearAll(props.roomId)
    ElMessage.success('记录已清空')
    await refresh()
  } catch (e) { ElMessage.error(e.message) } finally { busy.value = false }
}
function judgedLabel(r) {
  if (!r.winnerName) return '无人抢答'
  if (r.judged === 'correct') return `答对 +${r.scoreDelta}`
  if (r.judged === 'wrong') return `答错 ${r.scoreDelta}`
  return '未判定'
}
</script>

<template>
  <div v-if="room">
    <el-alert v-if="pollError" type="warning" :title="`连接异常：${pollError}`" show-icon :closable="false" style="margin-bottom: 14px" />
    <div class="toolbar">
      <el-button type="primary" :icon="Download" @click="exportLeaderboard">导出排行榜 CSV</el-button>
      <el-button type="primary" plain :icon="Download" @click="exportRecords">导出抢答记录 CSV</el-button>
      <span class="spacer" />
      <el-button type="danger" plain :icon="Delete" :loading="busy" @click="clearAll">清空记录</el-button>
    </div>

    <el-card shadow="never" class="block">
      <template #header><span class="sec-title">排行榜</span></template>
      <LeaderboardTable :rows="room.leaderboard" :mode="room.mode" :show-buzz="false" />
    </el-card>

    <el-card shadow="never" class="block">
      <template #header><span class="sec-title">每轮抢答记录</span></template>
      <el-empty v-if="!rounds.length" description="还没有进行过抢答" :image-size="72" />
      <el-table v-else :data="rounds" stripe style="width: 100%">
        <el-table-column label="轮次" width="80" align="center">
          <template #default="{ row }">第 {{ row.roundNo }} 轮</template>
        </el-table-column>
        <el-table-column label="题目" min-width="180">
          <template #default="{ row }">{{ row.question || '—' }}</template>
        </el-table-column>
        <el-table-column label="开始时间" width="110" align="center">
          <template #default="{ row }">{{ fmtClock(row.startedAt) }}</template>
        </el-table-column>
        <el-table-column :label="`抢答顺序（${nameLabel(room.mode)} · 用时）`" min-width="280">
          <template #default="{ row }">
            <template v-if="row.buzzes.length">
              <span v-for="b in row.buzzes" :key="b.rank" class="buzz-chip" :class="{ first: b.rank === 1 }">
                {{ b.rank }}. {{ b.name }} {{ fmtElapsed(b.elapsedMs) }}
              </span>
            </template>
            <span v-else class="muted">无人抢答</span>
            <div v-if="row.earlyNames.length" class="early">抢跑：{{ row.earlyNames.join('、') }}</div>
          </template>
        </el-table-column>
        <el-table-column label="第一名" width="130" align="center">
          <template #default="{ row }"><strong>{{ row.winnerName || '—' }}</strong></template>
        </el-table-column>
        <el-table-column label="判定" width="120" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.judged === 'correct'" type="success" effect="light">{{ judgedLabel(row) }}</el-tag>
            <el-tag v-else-if="row.judged === 'wrong'" type="danger" effect="light">{{ judgedLabel(row) }}</el-tag>
            <span v-else class="muted">{{ judgedLabel(row) }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-card shadow="never" class="block">
      <template #header><span class="sec-title">计分记录</span></template>
      <el-empty v-if="!adjustments.length" description="还没有计分记录" :image-size="72" />
      <el-table v-else :data="adjustments" stripe style="width: 100%">
        <el-table-column label="时间" width="170">
          <template #default="{ row }">{{ new Date(row.at).toLocaleString('zh-CN', { hour12: false }) }}</template>
        </el-table-column>
        <el-table-column :label="nameLabel(room.mode)" min-width="140">
          <template #default="{ row }">{{ row.name || '—' }}</template>
        </el-table-column>
        <el-table-column label="分值变化" width="110" align="center">
          <template #default="{ row }">
            <strong :class="row.delta > 0 ? 'plus' : row.delta < 0 ? 'minus' : ''">
              {{ row.delta > 0 ? `+${row.delta}` : row.delta }}
            </strong>
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="原因" min-width="200" />
      </el-table>
    </el-card>
  </div>
  <el-card v-else shadow="never"><el-skeleton :rows="6" animated /></el-card>
</template>

<style scoped>
.block { margin-bottom: 16px; }
.buzz-chip {
  display: inline-block; margin: 2px 6px 2px 0; padding: 2px 10px;
  background: #eef5ff; border-radius: 999px; font-size: 13px; color: #42566b;
}
.buzz-chip.first { background: #fff0dd; color: #b25e09; font-weight: 700; }
.early { margin-top: 4px; font-size: 12.5px; color: #e8890c; }
.plus { color: #1fa36b; }
.minus { color: #e5484d; }
</style>
