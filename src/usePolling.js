import { onBeforeUnmount, onMounted, ref } from 'vue'

/** 短轮询：fn 负责拉数据并赋值；上一轮没回来时跳过，避免请求堆积。 */
export function usePolling(fn, intervalMs = 700) {
  const error = ref('')
  let timer = null
  let busy = false
  let stopped = false

  async function refresh() {
    if (busy || stopped) return
    busy = true
    try {
      await fn()
      error.value = ''
    } catch (e) {
      error.value = e?.message || '网络异常，正在重试…'
    } finally {
      busy = false
    }
  }
  onMounted(() => {
    refresh()
    timer = setInterval(refresh, intervalMs)
  })
  onBeforeUnmount(() => {
    stopped = true
    if (timer) clearInterval(timer)
  })
  return { error, refresh }
}

/** 本地时钟 tick（100ms），配合服务端时间偏移显示倒计时。 */
export function useNowTick(intervalMs = 100) {
  const now = ref(Date.now())
  let timer = null
  onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, intervalMs) })
  onBeforeUnmount(() => { if (timer) clearInterval(timer) })
  return now
}

/**
 * 根据服务端状态算显示用的倒计时秒数：
 * countdown 阶段返回距开放的秒数（向上取整），open 阶段返回距关闭的秒数。
 * offset = state.serverNow - 本地收到时刻，抵消手机时钟偏差（仅显示，判定在服务端）。
 */
export function phaseSecondsLeft(state, localNow, offset) {
  if (!state) return null
  const serverNow = localNow + offset
  if (state.phase === 'countdown' && state.openAt) {
    return Math.max(0, Math.ceil((state.openAt - serverNow) / 1000))
  }
  if (state.phase === 'open' && state.closeAt) {
    return Math.max(0, Math.ceil((state.closeAt - serverNow) / 1000))
  }
  return null
}
