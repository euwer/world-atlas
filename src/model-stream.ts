function statusOf(error: unknown) {
  return error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0
}

// Cache the whole download/decode operation. A visit can promote queued work
// before dispatch. Once fetch starts, share it rather than downloading a second
// copy. Only foreground demand can retry a transient failure immediately.
export function modelStore<T>(read: (id: string, priority: RequestPriority) => Promise<T>) {
  const entries = new Map<string, { task: Promise<T>; promote: () => void }>()
  function load(id: string, priority: RequestPriority = 'auto') {
    const current = entries.get(id)
    if (current) {
      if (priority !== 'low') current.promote()
      return current.task
    }

    let demanded = false
    const task = Promise.resolve().then(async () => {
      let level: RequestPriority = demanded ? 'high' : priority
      let retried = false
      for (;;) {
        try {
          return await read(id, level)
        } catch (error) {
          const status = statusOf(error)
          if (
            !retried &&
            (level === 'high' || (level === 'low' && demanded)) &&
            navigator.onLine !== false &&
            (!status || status === 408 || status >= 500)
          ) {
            retried = true
            level = 'high'
            continue
          }
          // Missing assets stay missing for this version of the atlas.
          if (status !== 404 && status !== 410) entries.delete(id)
          throw error
        }
      }
    })
    entries.set(id, {
      task,
      promote: () => {
        demanded = true
      },
    })
    return task
  }
  return Object.assign(load, {
    promote: (id: string) => entries.get(id)?.promote(),
    release: (id: string) => entries.delete(id),
  })
}

// The first ready upgrade goes straight through. During a gesture, space
// subsequent decodes using measured frame time. At rest or on a slow device
// release a ready pair together so their GPU uploads can share a redraw.
export function decodeQueue(now = () => performance.now()) {
  const pending: (() => void)[] = []
  let last = -Infinity
  let spacing = 0
  let batch = true
  let timer: number | undefined
  function flush() {
    if (!pending.length || document.hidden || timer !== undefined) return
    const time = now()
    const delay = last + spacing - time
    if (delay > 0) {
      timer = window.setTimeout(() => {
        timer = undefined
        flush()
      }, Math.ceil(delay))
      return
    }
    last = time
    for (const release of pending.splice(0, batch ? pending.length : 1)) release()
    if (pending.length) flush()
  }
  function resume() {
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined
    flush()
  }
  return {
    wait: () =>
      new Promise<void>((resolve) => {
        pending.push(resolve)
        flush()
      }),
    frame(moving: boolean, frameMs: number, slow: boolean) {
      batch = !moving || slow || frameMs >= 32
      spacing = moving ? Math.max(48, Math.min(160, 2 * frameMs)) : 0
      if (!moving && pending.length) resume()
    },
    visibilityChanged: resume,
  }
}

export function modelURL(id: string, revisions?: Record<string, string>) {
  const hash = Object.hasOwn(revisions ?? {}, id) ? revisions?.[id] : undefined
  return '/assets/' + id + '.glb' + (hash ? '?v=' + encodeURIComponent(hash) : '')
}

// Wait for both the network and the main thread. The initial delay gives the
// map and guide a head start. Each subsequent job includes decoding the mesh.
export function warmModels(jobs: (() => Promise<unknown>)[], busy: () => boolean) {
  if (!jobs.length) return
  const connection = (
    navigator as Navigator & {
      connection?: Partial<EventTarget> & { saveData?: boolean; effectiveType?: string }
    }
  ).connection
  let next = 0
  let active = false
  let timer: number | undefined
  let idle: number | undefined
  const allowed = () =>
    !document.hidden &&
    navigator.onLine !== false &&
    !connection?.saveData &&
    !connection?.effectiveType?.includes('2g')
  const occupied = () =>
    busy() ||
    Array.from(document.images ?? []).some((img) => img.fetchPriority === 'high' && !img.complete)

  function schedule(delay: number) {
    if (active || !allowed() || next === jobs.length) return
    timer = window.setTimeout(() => {
      timer = undefined
      if (!allowed()) return
      if (occupied()) return schedule(240)
      if (
        typeof window.requestIdleCallback === 'function' &&
        typeof window.cancelIdleCallback === 'function'
      )
        idle = window.requestIdleCallback(run, { timeout: 600 })
      else void run()
    }, delay)
  }
  async function run() {
    idle = undefined
    if (!allowed()) return
    if (occupied()) return schedule(240)
    active = true
    try {
      await jobs[next++]()
    } catch {
      // A speculative failure must not stop later jobs or replace the active UI.
    }
    active = false
    if (next === jobs.length) {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
      connection?.removeEventListener?.('change', resume)
    } else schedule(140)
  }
  function resume() {
    if (timer !== undefined) window.clearTimeout(timer)
    if (idle !== undefined) window.cancelIdleCallback(idle)
    timer = idle = undefined
    schedule(140)
  }
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('online', resume)
  window.addEventListener('offline', resume)
  connection?.addEventListener?.('change', resume)
  schedule(1150)
}
