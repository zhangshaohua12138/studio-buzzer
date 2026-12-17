<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { DataBoard, Delete, Edit, Monitor, Plus, Trophy, UserFilled } from '@element-plus/icons-vue'
import { api, modeLabel, PHASE_LABELS } from '../api.js'

const emit = defineEmits(['open-room', 'unauthorized'])
const rooms = ref([])
const loading = ref(false)
const dialogOpen = ref(false)
const editing = ref(null)
const saving = ref(false)
const form = reactive({ title: '', mode: 'team', correctScore: 10, wrongScore: -5, joinOpen: true })

const totalPlayers = computed(() => rooms.value.reduce((s, r) => s + r.playerCount, 0))
const liveRooms = computed(() => rooms.value.filter((r) => r.phase === 'countdown' || r.phase === 'open').length)

async function load() {
  loading.value = true
  try {
    const data = await api.listRooms()
    rooms.value = data.rooms
  } catch (e) {
    if (e.status === 401) emit('unauthorized')
    else ElMessage.error(e.message)
  } finally {
    loading.value = false
  }
}
onMounted(load)

function openCreate() {
  editing.value = null
  Object.assign(form, { title: '', mode: 'team', correctScore: 10, wrongScore: -5, joinOpen: true })
  dialogOpen.value = true
}
async function openEdit(room) {
  try {
    const { room: full } = await api.getRoom(room.id)
    editing.value = full
    Object.assign(form, {
      title: full.title, mode: full.mode,
      correctScore: full.correctScore, wrongScore: full.wrongScore, joinOpen: full.joinOpen,
    })
    dialogOpen.value = true
  } catch (e) { ElMessage.error(e.message) }
}
async function save() {
  if (!form.title.trim()) { ElMessage.warning('请填写活动标题'); return }
  saving.value = true
  try {
    if (editing.value) {
      await api.updateRoom(editing.value.id, { ...form })
      ElMessage.success('房间已更新')
    } else {
      const { room } = await api.createRoom({ ...form })
      ElMessage.success('抢答房间已创建')
      dialogOpen.value = false
      emit('open-room', room, 'share')
      return
    }
    dialogOpen.value = false
    load()
  } catch (e) {
    if (e.status === 401) emit('unauthorized')
    else ElMessage.error(e.message)
  } finally {
    saving.value = false
  }
}
async function remove(room) {
  try {
    await ElMessageBox.confirm(
      `确定删除「${room.title}」吗？选手、分数与抢答记录都会一并删除，不能恢复。`,
      '删除房间', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch { return }
  try {
    await api.deleteRoom(room.id)
    ElMessage.success('房间已删除')
    load()
  } catch (e) { ElMessage.error(e.message) }
}
function phaseTag(phase) {
  return { idle: 'info', countdown: 'warning', open: 'success', closed: '' }[phase] || 'info'
}
</script>

<template>
  <div>
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-icon blue"><el-icon><DataBoard /></el-icon></div>
        <div><div class="stat-value">{{ rooms.length }}</div><div class="stat-label">抢答房间</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon pink"><el-icon><UserFilled /></el-icon></div>
        <div><div class="stat-value">{{ totalPlayers }}</div><div class="stat-label">已加入选手</div></div>
      </div>
      <div class="stat-card">
        <div class="stat-icon green"><el-icon><Trophy /></el-icon></div>
        <div><div class="stat-value">{{ liveRooms }}</div><div class="stat-label">正在抢答</div></div>
      </div>
    </div>

    <div class="toolbar">
      <el-button type="primary" :icon="Plus" @click="openCreate">新建抢答房间</el-button>
      <span class="muted small">建好房间后把二维码投到大屏，选手扫码填名字即可加入。</span>
    </div>

    <el-card shadow="never">
      <el-table v-loading="loading" :data="rooms" stripe style="width: 100%" empty-text="还没有抢答房间，点「新建抢答房间」开始">
        <el-table-column label="活动标题" min-width="200">
          <template #default="{ row }">
            <div class="room-title">{{ row.title }}</div>
            <div class="muted small">{{ modeLabel(row.mode) }} · 第 {{ row.roundNo }} 轮 · 已进行 {{ row.roundCount }} 轮</div>
          </template>
        </el-table-column>
        <el-table-column label="房间码" width="110" align="center">
          <template #default="{ row }"><span class="room-code">{{ row.code }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="120" align="center">
          <template #default="{ row }">
            <el-tag :type="phaseTag(row.phase)" effect="light">{{ PHASE_LABELS[row.phase] }}</el-tag>
            <div v-if="!row.joinOpen" class="muted small">已停止加入</div>
          </template>
        </el-table-column>
        <el-table-column prop="playerCount" label="选手数" width="90" align="center" />
        <el-table-column label="操作" width="336" align="right" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" size="small" :icon="DataBoard" @click="emit('open-room', row, 'console')">控制台</el-button>
            <el-button size="small" :icon="Monitor" @click="emit('open-room', row, 'share')">二维码</el-button>
            <el-button size="small" :icon="Edit" @click="openEdit(row)">编辑</el-button>
            <el-button size="small" type="danger" plain :icon="Delete" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-dialog v-model="dialogOpen" :title="editing ? '编辑抢答房间' : '新建抢答房间'" width="min(520px, 92vw)">
      <el-form label-width="96px">
        <el-form-item label="活动标题">
          <el-input v-model="form.title" maxlength="80" placeholder="如：安全生产知识竞赛抢答" />
        </el-form-item>
        <el-form-item label="模式">
          <el-radio-group v-model="form.mode">
            <el-radio-button value="team">队伍模式</el-radio-button>
            <el-radio-button value="personal">个人模式</el-radio-button>
          </el-radio-group>
          <div class="muted small form-tip">
            {{ form.mode === 'team' ? '选手加入时填队名，一队一台手机抢答。' : '选手加入时填自己的名字，各自抢答。' }}
          </div>
        </el-form-item>
        <el-form-item label="答对加分">
          <el-input-number v-model="form.correctScore" :min="0" :max="1000" />
        </el-form-item>
        <el-form-item label="答错扣分">
          <el-input-number v-model="form.wrongScore" :min="-1000" :max="0" />
          <span class="muted small" style="margin-left: 10px">填 0 表示答错不扣分</span>
        </el-form-item>
        <el-form-item label="允许加入">
          <el-switch v-model="form.joinOpen" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">{{ editing ? '保存' : '创建房间' }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.room-title { font-weight: 700; color: #1d2b3a; }
.room-code {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-weight: 800; letter-spacing: 0.12em; color: #2f7bff; font-size: 15px;
}
.form-tip { margin-top: 6px; line-height: 1.6; }
</style>
