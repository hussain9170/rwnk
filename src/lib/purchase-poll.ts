export function startPurchasePolling(check: () => Promise<boolean>, onStop: () => void, intervalMs = 6000, maxAttempts = 15) {
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, attempts = 0
  const stop = () => { stopped = true; clearTimeout(timer) }
  const tick = async () => {
    attempts++
    let done = false
    try { done = await check() } catch { /* a failed request also counts */ }
    if (stopped) return
    if (done || attempts >= maxAttempts) { stop(); if (!done) onStop(); return }
    timer = setTimeout(tick, intervalMs)
  }
  timer = setTimeout(tick, intervalMs)
  return stop
}
