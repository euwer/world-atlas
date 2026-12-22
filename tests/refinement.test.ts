import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vector3 } from 'three'
import {
  entranceLayers,
  layerBounds,
  rankLayer,
  refinementQueue,
  requestedView,
} from '../src/refinement.ts'
import { modelStore } from '../src/model-stream.ts'

function bounds(size: number, x = 0) {
  return layerBounds({ preview: 'lod-town', min: [-size, 0, -size], max: [size, 20, size] }, x, 0, 0)
}
test('priority follows the viewed district from skyline to street', () => {
  const block = bounds(80)
  const coast = bounds(470)
  const aim = new Vector3()
  const rank = (layer: typeof block, radius: number, visible = true, own = true) =>
    rankLayer(layer, new Vector3(0, 10, radius), aim, visible, own, radius)
  assert.equal(rank(coast, 2600), Infinity)
  assert.ok(Number.isFinite(rank(coast, 1200)))
  assert.equal(rank(block, 1200), Infinity)
  assert.equal(rank(block, 450, false), Infinity)
  assert.ok(rank(block, 165) < rank(coast, 165))
  assert.ok(rank(block, 100) < rank(bounds(80, 120), 100))
  assert.ok(Number.isFinite(rank(block, 30, false)))
  assert.equal(rank(block, 30, false, false), Infinity)
})

test('district transforms also apply to remote and underground layer bounds', () => {
  const { box } = layerBounds(
    { preview: 'lod-basin', min: [-20, 0, 64], max: [95, 55, 99] },
    85,
    10,
    -37,
  )
  assert.deepEqual(box.min.toArray(), [65, -37, 54])
  assert.deepEqual(box.max.toArray(), [180, 18, 89])
})

test('rapid camera switches replace stale work without duplicating active transfers', async () => {
  const calls: string[] = []
  const completions: ((ok: boolean) => void)[] = []
  const queue = refinementQueue((id) => {
    calls.push(id)
    return new Promise((resolve) => completions.push(resolve))
  })
  queue.update(['port', 'port', 'mill', 'wall'])
  queue.update(['mill', 'port', 'tower', 'island'])
  assert.deepEqual(calls, ['port', 'mill'])
  completions.shift()!(true)
  await Promise.resolve()
  assert.deepEqual(calls, ['port', 'mill', 'tower'])
  queue.update([])
  completions.shift()!(false)
  completions.shift()!(true)
  await Promise.resolve()
  queue.update(['mill'])
  assert.equal(calls.length, 3)
  queue.retry()
  queue.update(['mill'])
  assert.deepEqual(calls, ['port', 'mill', 'tower', 'mill'])
  completions.shift()!(true)
})

test('dropping a retired preview preserves the original mesh cache', async () => {
  const load = modelStore(async (id) => ({ id }))
  const preview = await load('lod-port')
  const original = await load('port')
  load.release('lod-port')
  assert.equal(await load('port'), original)
  assert.notEqual(await load('lod-port'), preview)
})

test('deep links use the viewpoint of their own district, including renamed stops', () => {
  const market = {
    name: 'Service tunnel',
    previousSlug: 'southern-passage',
    point: [0, -49.4, 2.4] as [number, number, number],
  }
  const group = { id: 'low-town', stops: [market] }
  for (const name of ['service-tunnel', 'southern-passage']) {
    assert.equal(
      requestedView(group, new URL('https://example.org/places/low-town/?visit=1&view=' + name)),
      market,
    )
  }
  for (const path of [
    '/places/upper-town/?visit=1&view=service-tunnel',
    '/places/low-town/?visit=1',
    '/places/low-town/?view=service-tunnel',
    '/places/low-town/?visit=1&view=unknown',
  ]) {
    assert.equal(requestedView(group, new URL('https://example.org' + path)), undefined)
  }
})

test('cold starts require only the nearest visible layers and the navigation anchor', () => {
  const near = [
    { id: 'shop', rank: 4 },
    { id: 'core', rank: 20 },
    { id: 'unseen', rank: Infinity },
    { id: 'walk', rank: 2 },
    { id: 'door', rank: 1 },
  ]
  assert.deepEqual(entranceLayers('core', near), ['door', 'walk', 'shop', 'core'])
  assert.deepEqual(entranceLayers('walk', near), ['door', 'walk', 'shop'])
  assert.deepEqual(entranceLayers('core', []), ['core'])
})

test('a remote lighthouse stop prioritizes its large shoreline layer over downtown', () => {
  const camera = new Vector3(-300, 47.5, 73)
  const target = new Vector3(-182, 40.5, 88)
  const layers = [
    { id: 'core', min: [-89, -3, -69], max: [89, 83, 69] },
    { id: 'crossing', min: [-112, -3, 121], max: [89, 67, 239] },
    { id: 'approach', min: [-165, -8, -142], max: [163, 63, 149] },
    { id: 'shore', min: [-445, -18, -514], max: [347, 66, 494] },
  ] as const
  const ranked = layers.map(({ id, min, max }) => ({
    id,
    rank: rankLayer(
      layerBounds({ preview: id, min: [...min], max: [...max] }, 0, 160, 18),
      camera,
      target,
      true,
      true,
      119,
    ),
  }))
  assert.equal(entranceLayers('core', ranked)[0], 'shore')
})
test('a rejected transfer cannot strand queued foreground work or block warming forever', async () => {
  const seen: string[] = []
  const q = refinementQueue(async (id) => {
    seen.push(id)
    if (id === 'failed') throw Error('network')
    return true
  })
  q.update(['failed', 'b', 'c'])
  assert.equal(q.busy, true)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(q.busy, false)
  assert.deepEqual(seen, ['failed', 'b', 'c'])
})
