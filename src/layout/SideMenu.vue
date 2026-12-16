<script setup>
import { DataBoard, List, Monitor, Trophy, UserFilled } from '@element-plus/icons-vue'

defineProps({
  active: { type: String, required: true },
  collapsed: { type: Boolean, default: false },
  roomId: { type: String, default: '' },
  roomName: { type: String, default: '' },
})
const emit = defineEmits(['select'])
</script>

<template>
  <div>
    <el-menu
      class="side-menu"
      :default-active="active"
      :collapse="collapsed"
      :collapse-transition="false"
      @select="(index) => emit('select', index)"
    >
      <el-menu-item index="rooms">
        <el-icon><List /></el-icon>
        <template #title>抢答房间</template>
      </el-menu-item>
      <template v-if="roomId">
        <div v-if="!collapsed" class="menu-group-label">{{ roomName || '当前房间' }}</div>
        <el-menu-item index="console">
          <el-icon><DataBoard /></el-icon>
          <template #title>主持人控制台</template>
        </el-menu-item>
        <el-menu-item index="players">
          <el-icon><UserFilled /></el-icon>
          <template #title>选手与排行榜</template>
        </el-menu-item>
        <el-menu-item index="share">
          <el-icon><Monitor /></el-icon>
          <template #title>二维码与大屏</template>
        </el-menu-item>
        <el-menu-item index="records">
          <el-icon><Trophy /></el-icon>
          <template #title>记录与导出</template>
        </el-menu-item>
      </template>
    </el-menu>
    <p v-if="!collapsed" class="menu-hint">
      {{ roomId ? '左侧为当前房间的子页；切换房间请回「抢答房间」。' : '点开一个房间后，这里会出现控制台、选手与大屏。' }}
    </p>
  </div>
</template>

<style scoped>
.side-menu { border-right: 0; background: transparent; }
.side-menu:not(.el-menu--collapse) { width: 100%; }
.menu-group-label {
  margin: 16px 12px 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.04em;
  color: #8fb3e8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.menu-hint { margin: 18px 12px 0; font-size: 12px; line-height: 1.7; color: #a9b8ca; }
</style>
