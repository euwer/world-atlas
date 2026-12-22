import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { pickDolly, applyDolly, focusTerrain, samePick, wheelFactor } from '../src/dolly.ts'
import type { View } from '../src/camera.ts'

const width = 960,
  height = 540
function setup(tilt: number, radius: number, actual = tilt) {
  const camera = new T.PerspectiveCamera(42, width / height, 0.2, 30000)
  const view: View = { x: 134, y: -52, z: 31, yaw: -1.43, tilt, zoom: 900 / radius }
  const aim = new T.Vector3(view.x, view.z, -view.y)
  const position = (v: View, pitch = v.tilt) => {
    const r = 900 / v.zoom
    const c = r * Math.cos(pitch)
    return new T.Vector3(
      v.x + Math.sin(v.yaw) * c,
      v.z + r * Math.sin(pitch),
      -v.y + Math.cos(v.yaw) * c,
    )
  }
  camera.position.copy(position(view, actual))
  camera.lookAt(aim)
  camera.updateMatrixWorld()
  return { camera, view, aim, position }
}
function verify(camera: T.PerspectiveCamera, point: T.Vector3, dx: number, dy: number) {
  const projected = point.clone().project(camera)
  assert(Math.abs((projected.x * width) / 2 - dx) < 0.001)
  assert(Math.abs((projected.y * height) / 2 + dy) < 0.001)
}

test('equal wheel inputs cancel across street scale and do not depend on event grouping', () => {
  for (const r of [12, 35, 93, 119, 120, 121, 170, 330, 2000, 30000]) {
    for (const px of [-1277, -300, -100, -7.21, 0.01, 90, 120, 265, 300, 1200]) {
      const step = wheelFactor(r, px)
      assert(Math.abs(step * wheelFactor(r / step, -px) - 1) < 1e-12)
      assert.equal(step > 1, px < 0)
      if (Math.abs(px) <= 300) {
        let next = r
        for (let i = 0; i < 20; i++) next /= wheelFactor(next, px / 20)
        assert(Math.abs(next / r - 1 / step) < 1e-12)
      }
    }
  }
})

test('visible points stay under the cursor through a full dolly, including raised eyes and low angles', () => {
  for (const [tilt, r, actual] of [
    [0.33, 91, 0.67],
    [0.042, 166, 0.042],
    [-0.2, 21, -0.2],
    [1.02, 50, 1.02],
  ]) {
    for (const [dx, dy] of [
      [-278, 74],
      [299, -110],
      [0, 0],
      [35, 123],
    ]) {
      for (const scale of [0.6, 1, 1.65]) {
        const { camera, view, aim, position } = setup(tilt, r, actual)
        const start = camera.position.clone()
        const pick = pickDolly(camera, aim, view, dx, dy, width, height, () => r * scale)
        const point = pick.point.clone()
        for (const k of [0.97, 0.75, 0.49, 0.3, 0.2, 0.55, 0.92, 1, 1.1, 1.18, 1]) {
          const curr = { ...view, zoom: view.zoom / k }
          const look = aim.clone()
          camera.position.copy(position(curr, actual))
          applyDolly(pick, curr, camera.position, look, r < 100)
          camera.lookAt(look)
          camera.updateMatrixWorld()
          verify(camera, point, dx, dy)
          if (k === 1) assert(camera.position.distanceTo(start) < 1e-8)
          else assert(camera.position.distanceTo(start) > 0.01)
        }
        assert(samePick(pick, dx, dy, view))
        assert(!samePick(pick, -dx + 23, dy, view))
        assert(!samePick(pick, dx, dy, { ...view, yaw: 1.9 }))
      }
    }
  }
})

test('a different cursor location uses the view actually on the screen', () => {
  const { camera, view, aim } = setup(0.12, 165, 0.23)
  for (const [dx, dy, z] of [
    [100, -26, 132],
    [-214, 158, 80],
    [17, 0, 45],
    [310, 21, 21],
  ]) {
    const pick = pickDolly(camera, aim, view, dx, dy, width, height, () => z)
    const start = camera.position.clone()
    view.zoom *= 1.32
    applyDolly(pick, view, camera.position, aim, false)
    camera.lookAt(aim)
    camera.updateMatrixWorld()
    verify(camera, pick.point, dx, dy)
    assert(start.distanceTo(camera.position) > 4)
  }
})

test('terrain zoom holds an elevated surface through a pitch correction and falls back at the horizon', () => {
  const { camera, view, aim, position } = setup(1.13, 3400)
  const pick = pickDolly(camera, aim, view, 204, -103, width, height, () => 2900)
  const next = { ...view, zoom: view.zoom * 1.35, tilt: 1.09 }
  assert(focusTerrain(pick, next, 900 / next.zoom))
  camera.position.copy(position(next))
  camera.lookAt(next.x, next.z, -next.y)
  camera.updateMatrixWorld()
  verify(camera, pick.point, 204, -103)
  assert.equal(focusTerrain(pick, { ...view, tilt: 0.01 }, 1900), false)
  const sky = pickDolly(camera, aim, view, -126, -38, width, height, () => undefined)
  assert.equal(sky.depth, sky.distance)
})

test('re-picking a deep surface and reversing restores the original eye', () => {
  const { camera, aim, view } = setup(0.28, 100, 0.37)
  const eye = camera.position.clone()
  for (const [k, depth] of [
    [0.8, 160],
    [1.25, 128],
  ]) {
    const pick = pickDolly(camera, aim, view, 128, 56, width, height, () => depth)
    view.zoom /= k
    applyDolly(pick, view, camera.position, aim, true)
    camera.lookAt(aim)
    camera.updateMatrixWorld()
  }
  assert(camera.position.distanceTo(eye) < 1e-8)
})

test('a street pullback stays inside the wall while still following the same ray', () => {
  const { camera, aim, view } = setup(-0.1, 18)
  const pick = pickDolly(camera, aim, view, 144, 61, width, height, () => 42)
  const bounds = new T.Box3().setFromCenterAndSize(camera.position, new T.Vector3(3, 10, 9))
  view.zoom /= 1.19
  applyDolly(pick, view, camera.position, aim, true, bounds)
  camera.lookAt(aim)
  camera.updateMatrixWorld()
  verify(camera, pick.point, 144, 61)
  assert(bounds.expandByScalar(0.0001).containsPoint(camera.position))
  assert(camera.position.distanceTo(pick.eye) > 0.5)
})

test('rotating after cursor zoom keeps the new focus instead of resetting to the district center', () => {
  const { camera, aim, view, position } = setup(0.365, 93, 0.657)
  const pick = pickDolly(camera, aim, view, -163, -21, width, height, () => 108)
  const closer = { ...view, zoom: view.zoom * 3 }
  const pivot = aim.clone()
  applyDolly(pick, closer, camera.position, pivot, true)
  assert(pivot.distanceTo(aim) > 10)
  for (const angle of [0.15, 0.6, 1.5, 2.7, 4.6]) {
    const rotated = { ...closer, yaw: closer.yaw + angle }
    const current = aim.clone()
    const eye = position(rotated)
    applyDolly(pick, rotated, eye, current, true)
    assert(current.distanceTo(pivot) < 1e-8)
    assert(eye.distanceTo(current) > 10)
  }
})
