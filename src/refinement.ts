import { Box3, Vector3 } from 'three'
import { viewpointName } from './content.ts'
import type { District } from './schema.ts'

export type ModelLods = Record<
  string,
  {
    preview: string
    min: [number, number, number]
    max: [number, number, number]
  }
>

// Bounds come from the original mesh, not from its reduced skyline. A
// landmark can be well outside its district's origin, especially at sea.
export function layerBounds(lod: ModelLods[string], x: number, y: number, base: number) {
  const box = new Box3(new Vector3(...lod.min), new Vector3(...lod.max))
  const span = box.getSize(new Vector3())
  box.translate(new Vector3(x, base, -y))
  return {
    box,
    span: Math.max(span.x, span.y, span.z),
    reach: Math.min(1150, Math.max(265, 4.5 * Math.max(span.x, span.y, span.z))),
  }
}

// Nearest walls and the layer under the cursor win over a large skyline
// enclosing the whole view. Zoom out of range and unstarted work disappears.
export function rankLayer(
  bounds: ReturnType<typeof layerBounds>,
  eye: Vector3,
  aim: Vector3,
  visible: boolean,
  ownDistrict: boolean,
  radius: number,
) {
  const distance = bounds.box.distanceToPoint(eye)
  const focus = bounds.box.distanceToPoint(aim)
  const close = ownDistrict && radius < 300 && focus < 650
  if (!close && (!visible || distance > bounds.reach)) return Infinity
  // A large coastal layer can contain the camera and its subject. Cap the
  // size penalty so a close view of that shore beats the next district.
  const scale = Math.max(1.7, Math.min(3, 275 / Math.max(1, radius)))
  return (
    (visible ? 0 : 1500) +
    (ownDistrict ? 0 : 450) +
    focus * scale +
    distance * 0.21 +
    Math.min(bounds.span * 0.45, 275)
  )
}

export type RankedLayer = { id: string; rank: number }

export function byRank(items: RankedLayer[]) {
  return items.sort((a, b) => a.rank - b.rank).map(({ id }) => id)
}

// The district anchor is needed for navigation, but the opening shot can
// be several blocks away from it. Let the remaining skyline stream in.
export function entranceLayers(anchor: string, visible: RankedLayer[]) {
  const first = byRank(visible.filter(({ rank }) => Number.isFinite(rank))).slice(0, 3)
  return [...new Set([...first, anchor])]
}

export function requestedView(district: Pick<District, 'id' | 'stops'>, url: URL) {
  const name = url.searchParams.get('view')
  if (!name || !url.searchParams.has('visit') || url.pathname.split('/')[2] !== district.id) return
  return (
    district.stops.find((stop) => viewpointName(stop.name) === name) ??
    district.stops.find((stop) => stop.previousSlug === name)
  )
}

// Re-rank on camera updates, rather than appending to a FIFO during travel.
// Even a direct jump into a large district is limited to two full layers
// in flight. The caller supplies only work that hasn't completed yet.
export function refinementQueue(load: (id: string) => Promise<boolean>) {
  const active = new Set<string>()
  const failed = new Set<string>()
  let queued: string[] = []
  function finish(id: string, ok: boolean) {
    if (!ok) failed.add(id)
    active.delete(id)
    fill()
  }
  function fill() {
    while (active.size < 2 && queued.length) {
      const id = queued.shift()!
      if (active.has(id) || failed.has(id)) continue
      active.add(id)
      void load(id).then(
        (ok) => finish(id, ok),
        () => finish(id, false),
      )
    }
  }
  return {
    get busy() {
      return active.size > 0
    },
    update(ids: string[]) {
      queued = ids.filter((id) => !active.has(id))
      fill()
    },
    retry() {
      failed.clear()
    },
  }
}
