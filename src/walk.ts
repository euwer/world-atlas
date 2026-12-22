import { clamp, type View } from './camera.ts'
import type { Dolly } from './dolly.ts'
import type { Box3, Vector3 } from 'three'

// Include the descent from an overview as well as the street itself.
export const walkRange = 180
export const isWalkKey = (key: string) => /^(?:[wasdrf]|arrow(?:left|right|up|down))$/.test(key)

// Integrate input transitions as well as frames. Short taps work between
// frames, diagonals preserve speed, and key repeat never adds another step.
export function walkingKeys() {
  const held = new Set<string>()
  let last = 0,
    tap = false,
    sprint = false
  let forward = 0,
    right = 0,
    up = 0,
    yaw = 0,
    pitch = 0
  const axis = (plus: string, minus: string) => Number(held.has(plus)) - Number(held.has(minus))
  function integrate(now: number) {
    if (held.size) {
      const dt = clamp(now - last, 0, 200) / 1000
      const x = axis('d', 'a'),
        y = axis('w', 's'),
        z = axis('r', 'f')
      const step = (dt * (sprint ? 1.8 : 1)) / Math.max(1, Math.hypot(x, y, z))
      right += x * step
      forward += y * step
      up += z * step
      yaw += axis('arrowleft', 'arrowright') * dt * 1.8
      pitch += axis('arrowdown', 'arrowup') * dt * 1.24
    }
    last = now
  }
  function reset() {
    forward = right = up = yaw = pitch = 0
    tap = false
  }
  return {
    get active() {
      return held.size > 0
    },
    get moving() {
      return !!(axis('d', 'a') || axis('w', 's') || axis('r', 'f'))
    },
    get pending() {
      return !!(held.size || forward || right || up || yaw || pitch)
    },
    press(key: string, now: number, shift = false) {
      if (!isWalkKey(key) || held.has(key)) return false
      tap = !held.size
      integrate(now)
      held.add(key)
      sprint = shift
      return true
    },
    boost(enabled: boolean, now: number) {
      integrate(now)
      sprint = enabled
    },
    release(key: string, now: number) {
      if (!held.has(key)) return
      integrate(tap ? Math.max(last + 16, now) : now)
      tap = false
      held.delete(key)
    },
    take(now: number) {
      integrate(now)
      const delta = { forward, right, up, yaw, pitch }
      reset()
      return delta
    },
    clear() {
      held.clear()
      sprint = false
      reset()
    },
  }
}

export function walkSpeed(radius: number) {
  return clamp(8 + radius * 0.23, 11, 48)
}

// Move the eye and the aim together. Looking up shouldn't slow the
// horizontal stride, and swinging the camera close to a wall mustn't
// shorten the stride by shrinking the orbit arm.
export function walkStep(
  eye: Vector3,
  aim: Vector3,
  bounds: Box3,
  forward: number,
  right: number,
  up = 0,
  radius = eye.distanceTo(aim),
) {
  const x = aim.x - eye.x,
    z = aim.z - eye.z
  const length = Math.hypot(x, z)
  if (length < 1e-6) return
  const speed = walkSpeed(radius)
  const rate = speed / length
  const limit = (p: number, d: number, lo: number, hi: number) =>
    clamp(d, Math.min(0, lo - p), Math.max(0, hi - p))
  const dx = limit(eye.x, (x * forward - z * right) * rate, bounds.min.x, bounds.max.x)
  const dz = limit(eye.z, (z * forward + x * right) * rate, bounds.min.z, bounds.max.z)
  const dy = limit(eye.y, up * speed * 0.65, bounds.min.y, bounds.max.y)
  eye.x += dx
  eye.y += dy
  eye.z += dz
  aim.x += dx
  aim.y += dy
  aim.z += dz
}

// First-person rotation is centred on the rendered eye. The nominal
// target can be deep inside a neighbouring building after a cursor zoom.
export function lookFromEye(pose: Dolly, view: View, eye: Vector3, aim: Vector3) {
  const pitch = clamp(pose.pitch + view.tilt - pose.ref.tilt, -1.43, 1.52)
  const yaw = Math.atan2(pose.eye.x - pose.aim.x, pose.eye.z - pose.aim.z) + view.yaw - pose.ref.yaw
  eye.set(
    pose.eye.x + view.x - pose.ref.x,
    pose.eye.y + view.z - pose.ref.z,
    pose.eye.z - view.y + pose.ref.y,
  )
  const horizontal = pose.distance * Math.cos(pitch)
  aim.set(
    eye.x - horizontal * Math.sin(yaw),
    eye.y - pose.distance * Math.sin(pitch),
    eye.z - horizontal * Math.cos(yaw),
  )
}
