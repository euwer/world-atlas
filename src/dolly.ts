import * as T from 'three'
import { clamp, type View } from './camera.ts'

const smooth = T.MathUtils.smoothstep

/** Integrate in log distance. Reversing the same wheel input retraces the
 * step, even when it crosses the threshold between a street and a region. */
export function wheelFactor(radius: number, pixels: number) {
  const x = Math.log(radius / 120)
  const ticks = x / (x < 0 ? 0.00135 : 0.002) + clamp(pixels, -300, 300)
  return Math.exp(x - ticks * (ticks < 0 ? 0.00135 : 0.002))
}

export type Dolly = ReturnType<typeof pickDolly>

export function pickDolly(
  camera: T.PerspectiveCamera,
  aim: T.Vector3,
  ref: View,
  dx: number,
  dy: number,
  width: number,
  height: number,
  depthAt: (x: number, y: number) => number | undefined,
) {
  const x = (2 * dx) / width,
    y = (-2 * dy) / height
  const eye = camera.position.clone()
  const distance = Math.max(camera.near, eye.distanceTo(aim))
  const u = x / camera.projectionMatrix.elements[0]
  const v = y / camera.projectionMatrix.elements[5]
  // One unit on the ray advances one metre along camera Z, the coordinate
  // returned by the renderer's depth attachment. Sky uses the focal plane.
  const ray = new T.Vector3(u, v, -1).applyQuaternion(camera.quaternion)
  const sampled = depthAt(x, y)
  const depth =
    sampled && Number.isFinite(sampled) && sampled > 0 ? Math.min(sampled, 2.5 * distance) : distance
  return {
    ref: { ...ref },
    eye,
    aim: aim.clone(),
    ray,
    dx,
    dy,
    distance,
    depth,
    u,
    v,
    point: eye.clone().addScaledVector(ray, depth),
    pitch: Math.asin(clamp((eye.y - aim.y) / distance, -1, 1)),
  }
}

export function samePick(pick: Dolly, dx: number, dy: number, view: View) {
  const ref = pick.ref
  return (
    Math.abs(pick.dx - dx) < 0.5 &&
    Math.abs(pick.dy - dy) < 0.5 &&
    Math.abs(view.yaw - ref.yaw) < 0.0001 &&
    Math.abs(view.tilt - ref.tilt) < 0.0001 &&
    Math.hypot(view.x - ref.x, view.y - ref.y, view.z - ref.z) < 0.0001
  )
}

/** Move a map camera parallel to its surveyed datum. The cursor ray must
 * intersect the picked surface at its actual elevation, even on a ridge. */
export function focusTerrain(pick: Dolly, target: View, radius: number) {
  const { point, u, v } = pick
  const s = Math.sin(target.tilt),
    c = Math.cos(target.tilt)
  const down = s - v * c
  if (down < 0.12) return false
  const depth = (target.z + radius * s - point.y) / down
  if (depth <= 0 || depth > radius * 3) return false
  const lateral = u * depth
  const along = (c + v * s) * depth - radius * c
  const cos = Math.cos(target.yaw),
    sin = Math.sin(target.yaw)
  target.x = point.x - lateral * cos + along * sin
  target.y = -point.z - lateral * sin - along * cos
  return true
}

/** Translate the eye and the look-at point along the very same cursor ray.
 * The point stays under the cursor throughout the animated move. Work from
 * the actual eye, including any previous roof and passage corrections. */
export function applyDolly(
  pick: Dolly,
  view: View,
  eye: T.Vector3,
  aim: T.Vector3,
  street: boolean,
  bounds?: T.Box3,
) {
  const { ref, distance, depth, ray } = pick
  const k = ref.zoom / view.zoom
  const rotation = Math.hypot(view.yaw - ref.yaw, view.tilt - ref.tilt)
  // When turning, resume the safe orbit arm around the *new* focus.
  // Returning the pivot itself would slide the city sideways on right drag.
  const turn = smooth(rotation, 0.05, 1.25)
  const blend = smooth(view.zoom, 1.35, Math.min(ref.zoom, 2.4))
  const escape = street && distance < 48 ? smooth(k, 1.2, 2.4) : smooth(k, 1.45, 3.8)
  const weight = (1 - escape) * blend
  if (weight > 0) {
    // Use the same depth in both directions. Re-picking a wall beyond
    // the nominal aim after a pointer change must also retrace the move.
    let shift = (1 - k) * depth
    // The picked surface is visible on the way in, but the reverse ray
    // can go through a wall behind the camera. Stop on the same ray before
    // crossing that wall, then let the ordinary exit path take over.
    if (k > 1 && bounds && bounds.containsPoint(pick.eye)) {
      for (const axis of ['x', 'y', 'z'] as const) {
        if (Math.abs(ray[axis]) < 1e-8) continue
        const edge = ray[axis] > 0 ? bounds.min[axis] : bounds.max[axis]
        shift = Math.max(shift, (edge - pick.eye[axis]) / ray[axis])
      }
    }
    const pivot = pick.aim
      .clone()
      .lerp(pick.eye, 1 - k)
      .addScaledVector(ray, shift)
    pivot.x += view.x - ref.x
    pivot.y += view.z - ref.z
    pivot.z -= view.y - ref.y
    const span = distance * k
    const pitch = clamp(pick.pitch + view.tilt - ref.tilt, -1.45, 1.54)
    const horizontal = span * Math.cos(pitch)
    const arm = new T.Vector3(
      horizontal * Math.sin(view.yaw),
      span * Math.sin(pitch),
      horizontal * Math.cos(view.yaw),
    )
    if (turn > 0) arm.lerp(eye.clone().sub(aim), turn)
    eye.lerp(arm.add(pivot), weight)
    aim.lerp(pivot, weight)
  }
  // Beyond the initial pose the safety orbit can alter the effective pitch.
  // Compensate in its image plane until map framing takes over. A narrow
  // street needs the clearance path instead when emerging through its roof.
  if (escape > 0 && blend > 0 && (!street || distance >= 48) && view.zoom > 1.35) {
    const forward = aim.clone().sub(eye).normalize()
    const right = new T.Vector3(-forward.z, 0, forward.x).normalize()
    const up = right.clone().cross(forward)
    const offset = pick.point.clone().sub(eye)
    offset.x += view.x - ref.x
    offset.y += view.z - ref.z
    offset.z -= view.y - ref.y
    const z = offset.dot(forward)
    if (z <= 0) return
    const adjust = right
      .multiplyScalar(offset.dot(right) - pick.u * z)
      .addScaledVector(up, offset.dot(up) - pick.v * z)
    eye.addScaledVector(adjust, blend * (1 - turn))
    aim.addScaledVector(adjust, blend * (1 - turn))
  }
}
