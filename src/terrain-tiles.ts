import * as T from 'three'

const columns = 10
const rows = 7

// Partition static, indexed land before its first draw. Each tile has its
// own culling bounds and draw range over the same vertex and index buffers.
export function splitTerrain(group: T.Object3D) {
  const meshes: T.Mesh[] = []
  group.updateWorldMatrix(true, true)
  group.traverse((node) => {
    if (node instanceof T.Mesh && node.constructor === T.Mesh) meshes.push(node)
  })
  for (const mesh of meshes) splitMesh(mesh)
}

function splitMesh(mesh: T.Mesh) {
  const source = mesh.geometry
  const position = source.getAttribute('position')
  const index = source.index
  if (
    !index ||
    !position ||
    index.count < 6 ||
    index.count % 3 ||
    Array.isArray(mesh.material) ||
    source.groups.length ||
    source.drawRange.start !== 0 ||
    source.drawRange.count < index.count ||
    Object.keys(source.morphAttributes).length
  )
    return

  if (!source.boundingBox) source.computeBoundingBox()
  const { min, max } = source.boundingBox!
  const values = position.array
  const factor =
    position.normalized && !(values instanceof Float64Array) ? T.MathUtils.normalize(1, values) : 1
  const packed = position instanceof T.InterleavedBufferAttribute
  const stride = packed ? position.data.stride : position.itemSize
  const offset = packed ? position.offset : 0
  const scaleX = columns / (factor * (max.x - min.x) || 1)
  const scaleZ = rows / (factor * (max.z - min.z) || 1)
  const originX = min.x * factor
  const originZ = min.z * factor
  function tileAt(x: number, z: number) {
    const column = Math.min(columns - 1, Math.max(0, Math.floor((x - originX) * scaleX)))
    const row = Math.min(rows - 1, Math.max(0, Math.floor((z - originZ) * scaleZ)))
    return column + columns * row
  }
  const tiles = Array.from({ length: columns * rows }, () => ({
    box: new T.Box3(),
    count: 0,
    start: 0,
  }))
  const indices = index.array
  const bucket = new Uint8Array(index.count / 3)
  // Most triangles lie entirely within one tile. Read each position
  // once and revisit only faces which straddle a boundary.
  const owner = new Uint8Array(position.count)
  const pt = new T.Vector3()
  function extend(slot: number, cursor: number) {
    tiles[slot].box.expandByPoint(pt.fromArray(values, cursor))
  }
  for (let i = 0, v = offset; i < position.count; i++, v += stride) {
    const slot = tileAt(values[v], values[v + 2])
    owner[i] = slot
    extend(slot, v)
  }
  for (let face = 0, i = 0; face < bucket.length; face++, i += 3) {
    let slot = owner[indices[i]]
    if (slot !== owner[indices[i + 1]] || slot !== owner[indices[i + 2]]) {
      const a = indices[i] * stride + offset
      const b = indices[i + 1] * stride + offset
      const c = indices[i + 2] * stride + offset
      slot = tileAt(
        (values[a] + values[b] + values[c]) / 3,
        (values[a + 2] + values[b + 2] + values[c + 2]) / 3,
      )
      extend(slot, a)
      extend(slot, b)
      extend(slot, c)
    }
    bucket[face] = slot
    tiles[slot].count += 3
  }
  const occupied = tiles.filter((tile) => tile.count)
  if (occupied.length < 2) return

  let end = 0
  for (const tile of occupied) {
    tile.start = end
    end += tile.count
  }
  const offsets = Uint32Array.from(tiles, (tile) => tile.start)
  const ordered = new (indices.constructor as T.TypedArrayConstructor)(indices.length)
  for (let face = 0, i = 0; face < bucket.length; face++, i += 3) {
    const slot = bucket[face]
    const dst = offsets[slot]
    ordered[dst] = indices[i]
    ordered[dst + 1] = indices[i + 1]
    ordered[dst + 2] = indices[i + 2]
    offsets[slot] += 3
  }

  // The vertex shader can lower peaks toward sea level. Project that
  // endpoint back to local coordinates, including the asset's own transform.
  const sea = mesh.matrixWorld
    .clone()
    .invert()
    .multiply(new T.Matrix4().makeScale(1, 0, 1))
    .multiply(mesh.matrixWorld)
  const shared = new T.BufferAttribute(ordered, 1)
  for (const tile of occupied) {
    const geometry = new T.BufferGeometry()
    geometry.attributes = { ...source.attributes }
    geometry.setIndex(shared)
    geometry.setDrawRange(tile.start, tile.count)
    tile.box.min.divideScalar(factor)
    tile.box.max.divideScalar(factor)
    geometry.boundingBox = tile.box.union(tile.box.clone().applyMatrix4(sea))
    geometry.boundingSphere = tile.box.getBoundingSphere(new T.Sphere())
    geometry.boundingSphere.radius *= 1.000001
    if (tile.start === 0) {
      mesh.geometry = geometry
      continue
    }
    // Identity children inherit the original transform, including quantization.
    const part = new T.Mesh(geometry, mesh.material)
    part.castShadow = mesh.castShadow
    part.receiveShadow = mesh.receiveShadow
    part.renderOrder = mesh.renderOrder
    part.layers.mask = mesh.layers.mask
    part.frustumCulled = mesh.frustumCulled
    mesh.add(part)
  }
}
