<script setup>
import { fmtElapsed, nameLabel } from '../api.js'

defineProps({
  rows: { type: Array, default: () => [] },
  mode: { type: String, default: 'team' },
  showBuzz: { type: Boolean, default: true },
  highlightId: { type: String, default: '' },
})
</script>

<template>
  <el-table :data="rows" stripe style="width: 100%" empty-text="还没有选手加入，扫码或输房间码即可加入">
    <el-table-column label="名次" width="70" align="center">
      <template #default="{ row }">
        <span class="rank-badge" :class="{ top: row.rank <= 3 }">{{ row.rank }}</span>
      </template>
    </el-table-column>
    <el-table-column :label="nameLabel(mode)" min-width="140">
      <template #default="{ row }">
        <span :class="{ 'is-me': row.id === highlightId }">{{ row.name }}</span>
        <el-tag v-if="row.online" size="small" type="success" effect="plain" class="online-tag">在线</el-tag>
      </template>
    </el-table-column>
    <el-table-column v-if="showBuzz" label="本轮抢答" width="150" align="center">
      <template #default="{ row }">
        <template v-if="row.buzzRank">
          第 {{ row.buzzRank }} 名 · {{ fmtElapsed(row.elapsedMs) }}
        </template>
        <span v-else class="muted">—</span>
      </template>
    </el-table-column>
    <el-table-column label="分数" width="90" align="center">
      <template #default="{ row }"><strong class="score">{{ row.score }}</strong></template>
    </el-table-column>
    <el-table-column v-if="$slots.actions" label="操作" width="372" align="right" fixed="right">
      <template #default="{ row }"><slot name="actions" :row="row" /></template>
    </el-table-column>
  </el-table>
</template>

<style scoped>
.rank-badge {
  display: inline-grid; place-items: center;
  width: 26px; height: 26px; border-radius: 50%;
  background: #eef5ff; color: #42566b; font-weight: 700; font-size: 13px;
}
.rank-badge.top { background: linear-gradient(135deg, #ffb84d, #ff8a3d); color: #fff; }
.is-me { font-weight: 800; color: #2f7bff; }
.online-tag { margin-left: 8px; }
.score { font-size: 16px; color: #1d2b3a; }
</style>
