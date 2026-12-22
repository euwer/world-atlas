import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3, PerspectiveCamera, Group, Mesh, PlaneGeometry, BoxGeometry } from 'three'
import { cameraObstacles, eyeRadius } from '../src/obstacles.ts'
import { pickDolly } from '../src/dolly.ts'
import { walkingKeys, walkStep, walkSpeed, lookFromEye } from '../src/walk.ts'

const space = new Box3(new Vector3(-80, -20, -80), new Vector3(80, 20, 80))
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b)
test('held movement is independent of key repeat, refresh rate and diagonal input', () => {
  for (const step of [10, 25, 50, 100]) {
    const keys = walkingKeys()
    keys.press('w', 0)
    keys.press('d', 0)
    const eye = new Vector3(0, 2, 0),
      aim = new Vector3(0, 2, -20)
    for (let ms = step; ms <= 1000; ms += step) {
      assert.equal(keys.press('w', ms), false)
      const delta = keys.take(ms)
      walkStep(eye, aim, space, delta.forward, delta.right)
    }
    near(eye.x, -eye.z)
    near(Math.hypot(eye.x, eye.z), 12.6)
    near(eye.distanceTo(aim), 20)
  }
})
test('input between frames is consumed exactly once, opposite keys cancel and blur clears motion', () => {
  const keys = walkingKeys()
  assert.equal(keys.press('q', 0), false)
  keys.press('s', 100)
  keys.release('s', 130)
  near(keys.take(150).forward, -0.03)
  near(keys.take(180).forward, 0)
  keys.press('a', 180)
  keys.press('d', 180)
  near(keys.take(240).right, 0)
  keys.release('d', 240)
  near(keys.take(260).right, -0.02)
  keys.clear()
  assert.equal(keys.active, false)
  near(keys.take(360).right, 0)
})
test('a steep pitch and a quarter turn keep forward and right motion level and reversible', () => {
  const eye = new Vector3(2, -6, 3),
    aim = new Vector3(7, 11, 3)
  const before = eye.clone(),
    target = aim.clone()
  walkStep(eye, aim, space, 0.1, 0)
  assert.ok(eye.x > before.x)
  near(eye.y, before.y)
  near(eye.z, before.z)
  walkStep(eye, aim, space, 0, 0.1)
  assert.ok(eye.z > before.z)
  near(aim.y, target.y)
  walkStep(eye, aim, space, -0.1, -0.1)
  near(eye.distanceTo(before), 0)
  near(aim.distanceTo(target), 0)
})
test('the eye slides along passage walls and never jumps back from a corrected wheel position', () => {
  const eye = new Vector3(79.9, 1, 0),
    aim = new Vector3(79.9, 1, -10)
  walkStep(eye, aim, space, 0.1, 0.1)
  near(eye.x, 80)
  assert.ok(eye.z < 0)
  near(eye.distanceTo(aim), 10)
  eye.x = aim.x = 81
  walkStep(eye, aim, space, 0, 0.1)
  near(eye.x, 81)
  walkStep(eye, aim, space, 0, -0.04)
  assert.ok(eye.x < 81 && eye.x > 80)
})

test('a same-frame tap produces just one short step', () => {
  const keys = walkingKeys()
  assert.equal(keys.pending, false)
  keys.press('w', 100)
  keys.release('w', 100)
  assert.equal(keys.active, false)
  assert.equal(keys.pending, true)
  near(keys.take(130).forward, 0.016)
  assert.equal(keys.pending, false)
})

test('speed survives a short arm, and Shift starts and stops while walking', () => {
  const keys = walkingKeys()
  keys.press('w', 0)
  keys.boost(true, 100)
  keys.boost(false, 200)
  keys.release('w', 300)
  near(keys.take(300).forward, 0.38)
  assert.ok(walkSpeed(12) > 10)
  assert.ok(walkSpeed(93) > walkSpeed(28))
  keys.press('arrowright', 310)
  keys.press('arrowup', 310)
  const turn = keys.take(410)
  assert.ok(turn.yaw < 0 && turn.pitch < 0)
  assert.equal(turn.right, 0)
  keys.clear()
  keys.press('r', 415)
  assert.ok(keys.take(515).up > 0)
})

test('turning after a strafe or shortened orbit pivots about the displayed eye', () => {
  const camera = new PerspectiveCamera(56, 1, 0.1, 1000)
  camera.position.set(3.2, 5.47, 28.697)
  const aim = new Vector3(3.2, 3, 1)
  camera.lookAt(aim)
  const ref = { x: 0, y: -1, z: 3, tilt: 0.089, yaw: 0, zoom: 30 }
  const pose = pickDolly(camera, aim, ref, 0, 0, 800, 600, () => undefined)
  for (const yaw of [0.342, -1.7, Math.PI, 5 * Math.PI]) {
    const eye = new Vector3()
    lookFromEye(pose, { ...ref, yaw }, eye, aim)
    near(eye.distanceTo(camera.position), 0)
    near(eye.distanceTo(aim), pose.distance)
    near(aim.x, eye.x - Math.sin(yaw) * 27.697)
  }
})

test('a fast move cannot tunnel through a single back-facing sheet or a corner', () => {
  const walls = cameraObstacles()
  const group = new Group()
  const wall = new Mesh(new PlaneGeometry(30, 10))
  wall.rotation.y = Math.PI / 2
  group.add(wall)
  group.position.set(5, 0, 0)
  walls.set('wall', group)
  const start = new Vector3(0, 0, 0)
  const eye = new Vector3(20, 0, -6),
    aim = eye.clone().add(new Vector3(0, 0, -10))
  assert.ok(walls.sweep(start, eye, aim, true))
  near(eye.x, 5 - eyeRadius)
  near(eye.z, -6)
  near(aim.z, eye.z - 10)
  near(aim.x, eye.x)
  const plate = new Mesh(new BoxGeometry(25, 5, 0.02))
  plate.position.z = -4
  walls.set('corner', plate)
  eye.set(10, 0, -8)
  walls.sweep(start, eye, aim, true)
  near(eye.x, 5 - eyeRadius)
  near(eye.z, -3.99 + eyeRadius)
  eye.set(-2, 0, 0)
  assert.equal(walls.sweep(start, eye, aim, false), false)
})

test('dolly stops along the original cursor ray, and full geometry replaces the cached preview', () => {
  const walls = cameraObstacles()
  const panel = new Mesh(new PlaneGeometry(25, 25))
  panel.position.z = -3
  walls.set('layer', panel)
  const from = new Vector3()
  const end = new Vector3(3, 1, -6)
  const aim = end.clone()
  assert.ok(walls.sweep(from, end, aim, false))
  near(end.z, -3 + eyeRadius)
  near(end.x, -end.z / 2)
  near(end.y, -end.z / 6)
  walls.set('layer', new Group())
  end.set(3, 1, -6)
  assert.equal(walls.sweep(from, end, aim, false), false)
})
