import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { splitTerrain } from '../src/terrain-tiles.ts'

function fixture() {
  const group = new T.Group()
  group.position.set(-5, 0, 7)
  group.scale.setScalar(4)
  const geometry = new T.BufferGeometry()
  // Quantized XYZ, interleaved with a padding word as in compressed meshes.
  const positions = new Int16Array([
    3, -30000, 12000, -30000, 3, -29000, 10500, -30200, 3, -28800, 9400, -29700, 3, 30000, 12500, 30000,
    3, 29000, 9900, 30200, 3, 28800, 10200, 29700,
  ])
  const packed = new T.InterleavedBuffer(positions, 4)
  geometry.setAttribute('position', new T.InterleavedBufferAttribute(packed, 3, 1, true))
  geometry.setAttribute('normal', new T.BufferAttribute(new Float32Array(18), 3))
  geometry.setAttribute('color', new T.BufferAttribute(new Uint8Array(18), 3, true))
  geometry.setIndex([3, 4, 5, 0, 4, 5, 0, 1, 2, 0, 4, 5])
  const mesh = new T.Mesh(geometry)
  mesh.receiveShadow = true
  mesh.position.set(6, 14, -2)
  mesh.rotation.y = 0.35
  mesh.scale.setScalar(9)
  group.add(mesh)
  return { group, mesh, geometry }
}

function parts(group: T.Object3D) {
  const tiles: T.Mesh[] = []
  group.traverse((node) => {
    if (node instanceof T.Mesh) tiles.push(node)
  })
  return tiles
}

test('tiles share all buffers and preserve every oriented triangle including duplicates', () => {
  const { group, mesh, geometry } = fixture()
  splitTerrain(group)
  const tiles = parts(group)
  assert.equal(tiles.length, 3)
  const index = tiles[0].geometry.index!
  const faces: string[] = []
  let end = 0
  for (const tile of tiles) {
    assert.equal(tile.material, mesh.material)
    assert.equal(tile.receiveShadow, true)
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      assert.equal(tile.geometry.getAttribute(name), attribute)
    }
    assert.equal(tile.geometry.index, index)
    const { start, count } = tile.geometry.drawRange
    assert.equal(start, end)
    assert.equal(count % 3, 0)
    for (let i = start; i < start + count; i += 3) {
      faces.push(index.array.slice(i, i + 3).join(','))
    }
    end += count
  }
  assert.equal(end, geometry.index!.count)
  assert.deepEqual(faces.sort(), ['0,1,2', '0,4,5', '0,4,5', '3,4,5'])
  splitTerrain(group)
  assert.equal(parts(group).length, tiles.length)
})

test('tile bounds include boundary faces and their full descent to sea level', () => {
  const { group, mesh } = fixture()
  group.updateMatrixWorld()
  const original = mesh.matrixWorld.clone()
  splitTerrain(group)
  group.updateMatrixWorld()
  for (const tile of parts(group)) {
    assert(tile.matrixWorld.equals(original))
    const { boundingSphere, index, drawRange, attributes } = tile.geometry
    const sphere = boundingSphere!.clone().applyMatrix4(tile.matrixWorld)
    for (let i = drawRange.start; i < drawRange.start + drawRange.count; i++) {
      const point = new T.Vector3().fromBufferAttribute(attributes.position, index!.getX(i))
      point.applyMatrix4(original)
      assert(sphere.containsPoint(point))
      assert(sphere.containsPoint(point.setY(0)))
    }
  }
})
