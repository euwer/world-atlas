import type { World, District } from './schema.ts'
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export type View = { x: number; y: number; z: number; zoom: number; yaw: number; tilt: number }
export function home(w: World, d?: District): View {
  return d
    ? {
        x: 0,
        y: d.canal ? 3 : 0,
        z: d.target,
        zoom: 1,
        yaw: d.canal ? 0.21 : 0.17,
        tilt: d.canal ? 0.28 : 0.66,
      }
    : { x: w.center[0], y: w.center[1], z: 0, zoom: 1, yaw: 0, tilt: 1.31 }
}
export function scale(w: World, d: District | undefined, width: number, height: number) {
  // A portrait overview leaves vertical room for the index and place sheet.
  return d ? Math.min(width / d.width, height / d.height) : Math.min(width / w.width, height / w.height)
}
export function pan(view: View, dx: number, dy: number, pixels: number) {
  const east = dx / pixels,
    north = -dy / (pixels * Math.sin(view.tilt))
  const c = Math.cos(view.yaw),
    s = Math.sin(view.yaw)
  view.x -= east * c - north * s
  view.y -= east * s + north * c
}
export function zoomAt(view: View, factor: number, x: number, y: number, base: number, max: number) {
  const prev = view.zoom
  view.zoom = clamp(prev * factor, 1, max)
  pan(view, x * (prev / view.zoom - 1), y * (prev / view.zoom - 1), base * prev)
}
export function constrain(view: View, district: boolean) {
  const bound = district ? 90 : 100,
    vertical = district ? 70 : 55
  view.x = clamp(view.x, -bound, bound)
  view.y = clamp(view.y, -vertical, vertical)
  view.tilt = clamp(view.tilt, 0.11, 1.56)
}
export function ease(view: View, target: View, amount: number) {
  let moving = false
  for (const key of Object.keys(target) as (keyof View)[]) {
    const delta = target[key] - view[key]
    if (Math.abs(delta) < 0.0001 || amount === 1) view[key] = target[key]
    else {
      view[key] += delta * amount
      moving = true
    }
  }
  return moving
}

/** Minimum depression below the horizon at the current orbit radius, in metres.
 * A local viewpoint can face the skyline. A distant camera has to look down
 * far enough to keep the nearest mountains below the top of the frame.
 * The near ramp lets the camera look up from street level. The other
 * two keep trackpad increments continuous across coast and map scales.
 */
export function minimumPitch(radius: number) {
  function ramp(start: number, end: number) {
    const t = clamp(Math.log(Math.max(radius, 1) / start) / Math.log(end / start), 0, 1)
    return t * t * (3 - 2 * t)
  }
  return 0.005 - 0.162 * (1 - ramp(70, 185)) + 0.425 * ramp(185, 4500) + 0.216 * ramp(2300, 31200)
}

/** Fixed for a given viewport and device, independent of input and camera. */
export function surveyDensity(
  width: number,
  height: number,
  pixelRatio: number,
  maxTextureSize: number,
  software: boolean,
  coarse: boolean,
  ultra = false,
) {
  if (ultra) {
    // A wide screen resolves 3840 × 2160 at 16:9. Other aspects preserve
    // the composition, including portrait screens, within a 12 MP budget.
    const edge = Math.max(width, height, 1)
    return Math.min(
      maxTextureSize / edge,
      Math.sqrt(12000000 / Math.max(1, width * height)),
      Math.max(1, 3840 / edge),
    )
  }
  const base = software ? 1.25 : coarse ? 1.5 : 1.75
  const limit = coarse ? 5500000 : software ? 8355840 : 11800000
  const requested = Math.max(base, pixelRatio)
  const bound = maxTextureSize / Math.max(1, width, height)
  const budget = Math.sqrt(limit / Math.max(1, width * height))
  return Math.min(bound, 3, requested, Math.max(1, budget))
}

/** Shorten an orbit inside a rectangular passage along the viewing ray.
 * Moving each axis separately changes both heading and pitch on a side view.
 * The view target is already expressed relative to the district center.
 */
export function passageReach(
  x: number,
  y: number,
  offsetX: number,
  offsetY: number,
  halfWidth: number,
  south: number,
  north: number,
) {
  const limit = (v: number, delta: number, lo: number, hi: number) => {
    if (Math.abs(delta) < 1e-8) return 1
    return clamp(((delta > 0 ? hi : lo) - v) / delta, 0.005, 1)
  }
  return Math.min(limit(x, offsetX, -halfWidth, halfWidth), limit(y, offsetY, -south, north))
}

/** Apply the same fraction of the available orbit at all zoom levels.
 * Even in the narrow side view a wheel step still moves the eye. */
export function streetReach(
  x: number,
  y: number,
  offsetX: number,
  offsetY: number,
  radius: number,
  halfWidth: number,
  south: number,
  north: number,
) {
  const outer = Math.max(1, 34 / Math.max(radius, 0.01))
  return passageReach(x, y, offsetX * outer, offsetY * outer, halfWidth, south, north)
}

// Each passage describes both its terrain opening and the navigable
// interior. Prefer the one whose clear floor contains the target.
export function passageAt(hollow: District['hollow'], x: number, y: number) {
  const passages = hollow?.passages
  if (!passages) return
  let best: (typeof passages)[number] | undefined
  let score = Infinity
  for (const part of passages) {
    const dx = Math.abs(x - part.center[0]),
      dy = Math.abs(y - part.center[1])
    if (dx >= part.halfSize[0] || dy >= part.halfSize[1]) continue
    const distance = Math.max(dx - part.clearance[0], dy - part.clearance[1])
    if (distance < score) {
      best = part
      score = distance
    }
  }
  return best
}

/** Interpolate surveyed eye clearances. Rows run from south to north
 * around the physical anchor. Heights are metres above the sea datum.
 */
export function roofHeight(grid: NonNullable<District['clearance']>, east: number, north: number) {
  const { step, columns, heights } = grid
  const rows = heights.length / columns
  const u = east / step + (columns - 1) / 2
  const v = north / step + (rows - 1) / 2
  if (u < 0 || v < 0 || u > columns - 1 || v > rows - 1) return 0
  const i = Math.min(Math.floor(u), columns - 2),
    j = Math.min(Math.floor(v), rows - 2)
  const at = (index: number) => heights[index] + (u - i) * (heights[index + 1] - heights[index])
  const base = j * columns + i
  const edge = clamp(Math.min(u, v, columns - 1 - u, rows - 1 - v) / 5, 0, 1)
  return (at(base) * (1 - v + j) + at(base + columns) * (v - j)) * edge * edge * (3 - 2 * edge)
}
