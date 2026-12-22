import type { Guide } from './guide.ts'

export function guideURL(path: string) {
  return path.startsWith('https://') ? path : '/assets/guide/' + path
}

type Region = Guide['regions'][string]
const portraits = (r: Region) => r.champions.map((c) => c.image)

export function firstPanelImages(r: Region) {
  return [...new Set([...portraits(r), r.image, ...r.sections.slice(0, 2).map((s) => s.image)])]
}

// Warm only the compact regional panels, never full gallery slides or models.
// The same URLs are used by <img>, including on a static host.
export function warmGuide(root: HTMLElement, guide: Guide) {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }
  ).connection
  const regions = Object.values(guide.regions)
  const queue = [
    ...new Set([
      ...regions.flatMap(portraits),
      ...regions.flatMap(firstPanelImages),
      ...regions.flatMap((r) => r.sections.map((s) => s.image)),
    ]),
  ]
  // A remote plate may be a full-size original. Fetch it only on a
  // regional hint or when its actual card is displayed.
  const background = queue.filter((path) => !path.startsWith('https://'))
  const seen = new Set<string>()
  const loading = new Map<string, HTMLImageElement>()
  let running = false
  let hovering = 0
  let pauseUntil = 0
  function load(path: string, priority: 'high' | 'low') {
    if (seen.has(path)) return
    const pending = loading.get(path)
    if (pending) {
      if (priority === 'high') pending.fetchPriority = 'high'
      return
    }
    const image = new Image()
    loading.set(path, image)
    image.decoding = 'async'
    image.fetchPriority = priority
    image.onload = image.onerror = () => {
      if (image.naturalWidth) seen.add(path)
      loading.delete(path)
      if (running) schedule()
    }
    image.referrerPolicy = 'no-referrer'
    image.src = guideURL(path)
  }
  function hint(event: Event) {
    const node = (event.target as Element).closest<HTMLAnchorElement>('a[href^="/places/"]')
    if (!node) return
    const region = guide.regions[node.pathname.split('/')[2]]
    if (!region) return
    clearTimeout(hovering)
    const promote = () => {
      pauseUntil = performance.now() + 700
      for (const path of firstPanelImages(region)) load(path, 'high')
    }
    if (event.type === 'pointerover') hovering = window.setTimeout(promote, 65)
    else promote()
  }
  let scheduled = false
  function schedule() {
    if (scheduled || document.hidden || !background.length || loading.size >= 2) return
    scheduled = true
    const tick = () => {
      scheduled = false
      if (document.hidden || loading.size >= 2) return
      if (pauseUntil <= performance.now()) {
        while (background.length && loading.size < 2) load(background.shift()!, 'low')
      }
      schedule()
    }
    window.setTimeout(
      () => {
        if ('requestIdleCallback' in window) window.requestIdleCallback(tick, { timeout: 800 })
        else tick()
      },
      Math.max(75, pauseUntil - performance.now()),
    )
  }
  const allowed = !connection?.saveData && !connection?.effectiveType?.includes('2g')
  if (allowed) {
    for (const name of ['pointerover', 'pointerdown', 'focusin']) root.addEventListener(name, hint)
    root.addEventListener('pointerout', () => clearTimeout(hovering))
  }
  return () => {
    if (!allowed || running) return
    running = true
    document.addEventListener('visibilitychange', schedule)
    schedule()
  }
}
