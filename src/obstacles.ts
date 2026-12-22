import {
  Box3,
  InterleavedBufferAttribute,
  MathUtils,
  Mesh,
  Triangle,
  Vector3,
  type Object3D,
} from 'three'

// The packed static meshes have spatially adjacent runs of triangles.
// Index just their bounds and share the original vertex and index buffers.
// Only materialize world-space faces close to the moving camera.
const batch = 32 * 3

function indexMesh(mesh: Mesh) {
  const pos = mesh.geometry.getAttribute('position')
  const index = mesh.geometry.index?.array
  const count = index?.length ?? pos.count
  const bounds = new Float32Array(Math.ceil(count / batch) * 6)
  const matrix = mesh.matrixWorld.clone()
  const inverse = matrix.clone().invert()
  const box = new Box3()
  // Compare in the original quantized grid. Decoding the entire model here
  // would delay every replacement of the lower-resolution skyline.
  const values = pos.array
  const factor =
    pos.normalized && !(values instanceof Float64Array) ? MathUtils.normalize(1, values) : 1
  const packed = pos instanceof InterleavedBufferAttribute
  const step = packed ? pos.data.stride : pos.itemSize
  const offset = packed ? pos.offset : 0
  for (let begin = 0, b = 0; begin < count; begin += batch, b += 6) {
    box.makeEmpty()
    const end = Math.min(begin + batch, count)
    const { min, max } = box
    for (let i = begin; i < end; i++) {
      const cursor = (index?.[i] ?? i) * step + offset
      const x = values[cursor],
        y = values[cursor + 1],
        z = values[cursor + 2]
      min.x = Math.min(min.x, x)
      min.y = Math.min(min.y, y)
      min.z = Math.min(min.z, z)
      max.x = Math.max(max.x, x)
      max.y = Math.max(max.y, y)
      max.z = Math.max(max.z, z)
    }
    box.min.toArray(bounds, b)
    box.max.toArray(bounds, b + 3)
  }
  function vertex(v: Vector3, i: number) {
    return v.fromBufferAttribute(pos, index?.[i] ?? i).applyMatrix4(matrix)
  }
  return (area: Box3, faces: Triangle[], used: number) => {
    box.copy(area).applyMatrix4(inverse)
    const { min, max } = box
    min.multiplyScalar(factor)
    max.multiplyScalar(factor)
    for (let b = 0, begin = 0; b < bounds.length; b += 6, begin += batch) {
      if (
        bounds[b] > max.x ||
        bounds[b + 3] < min.x ||
        bounds[b + 1] > max.y ||
        bounds[b + 4] < min.y ||
        bounds[b + 2] > max.z ||
        bounds[b + 5] < min.z
      )
        continue
      const end = Math.min(begin + batch, count)
      for (let i = begin; i < end; i += 3) {
        const tri = (faces[used] ??= new Triangle())
        vertex(tri.a, i)
        vertex(tri.b, i + 1)
        vertex(tri.c, i + 2)
        if (area.intersectsTriangle(tri)) used++
      }
    }
    return used
  }
}

// Keep a margin around the near plane, even in a wide viewport.
export const eyeRadius = 0.72
const stride = eyeRadius * 0.5

export function cameraObstacles() {
  const layers = new Map<string, ReturnType<typeof indexMesh>[]>()
  const area = new Box3(),
    cache = new Box3()
  const faces: Triangle[] = []
  let used = 0
  function nearby(eye: Vector3) {
    if (cache.containsPoint(eye)) return
    cache.set(eye, eye).expandByScalar(1.25)
    area.copy(cache).expandByScalar(eyeRadius + stride)
    used = 0
    for (const layer of layers.values()) for (const query of layer) used = query(area, faces, used)
  }

  const cursor = new Vector3(),
    step = new Vector3(),
    delta = new Vector3(),
    normal = new Vector3(),
    contact = new Vector3()
  // Each substep stays on the eye's side of every nearby triangle.
  // Its closest point gives a separating plane, including edges, thin
  // sheets and back faces. Project walking onto the wall without adding
  // any height. A wheel movement instead stays on the picked ray.
  function sweep(start: Vector3, eye: Vector3, aim: Vector3, slide: boolean) {
    const length = eye.distanceTo(start)
    if (length < 1e-7 || !layers.size) return false
    const steps = Math.ceil(length / stride)
    step.subVectors(eye, start).divideScalar(steps)
    cursor.copy(start)
    for (let i = 0; i < steps; i++) {
      nearby(cursor)
      delta.copy(step)
      for (let pass = 0; pass < 4; pass++) {
        // Resolve the first contact, not the first face in the index
        // buffer. Interior edges on a flat wall must not steer the eye.
        let fraction = 1
        for (let j = 0; j < used; j++) {
          faces[j].closestPointToPoint(cursor, normal)
          normal.subVectors(cursor, normal)
          const gap = normal.length()
          if (gap > eyeRadius + stride || gap < 1e-8) continue
          normal.divideScalar(gap)
          const approach = -normal.dot(delta)
          const allowance = Math.max(0, gap - eyeRadius)
          if (approach * fraction <= allowance + 1e-7) continue
          fraction = allowance / approach
          contact.copy(normal)
        }
        if (fraction === 1) break
        if (!slide || pass === 3) {
          delta.multiplyScalar(fraction)
          break
        }
        contact.y = 0
        const horizontal = contact.lengthSq()
        if (horizontal < 1e-8) break
        delta.addScaledVector(contact, (-(1 - fraction) * contact.dot(delta)) / horizontal)
      }
      if (delta.lengthSq() < 1e-14) break
      cursor.add(delta)
    }
    if (cursor.distanceToSquared(eye) < 1e-12) return false
    aim.add(cursor).sub(eye)
    eye.copy(cursor)
    return true
  }
  return {
    set(id: string, group: Object3D) {
      group.updateWorldMatrix(true, true)
      const meshes: ReturnType<typeof indexMesh>[] = []
      group.traverse((part) => {
        if (part instanceof Mesh && part.geometry.getAttribute('position')) meshes.push(indexMesh(part))
      })
      layers.set(id, meshes)
      cache.makeEmpty()
    },
    sweep,
  }
}
