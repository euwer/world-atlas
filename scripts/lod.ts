import {
  getBounds,
  Logger,
  NodeIO,
  Primitive,
  Verbosity,
  type Mesh,
  type vec3,
} from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Each painted material was packed with its own local quantization grid.
// Measure triangles in metres, but never write the decoded positions back.
// Keeping the source accessors also keeps normal and colour discontinuities.
function measure(primitive: Primitive, scale: vec3) {
  const pos = primitive.getAttribute('POSITION')
  const src = primitive.getIndices()
  if (!pos || primitive.getMode() !== Primitive.Mode.TRIANGLES || primitive.listTargets().length)
    throw Error('City LOD requires static triangles')
  const coords = new Float32Array(pos.getCount() * 3)
  const point: vec3 = [0, 0, 0]
  for (let i = 0; i < pos.getCount(); i++) {
    pos.getElement(i, point)
    for (let k = 0; k < 3; k++) coords[3 * i + k] = point[k] * scale[k]
  }
  const indices = src
    ? new Uint32Array(src.getArray()!)
    : Uint32Array.from({ length: pos.getCount() }, (_, i) => i)
  let score = 0
  let largest = -1
  let fallback = 0
  for (let j = 0; j < indices.length; j += 3) {
    const area = doubleArea(coords, indices, j)
    // Keep broad roofs ahead of filigree. Sublinear weighting still gives
    // small, highly articulated materials some of the triangle budget.
    score += Math.pow(area, 0.7)
    if (area > largest) {
      largest = area
      fallback = j
    }
  }
  if (!Number.isFinite(score) || score <= 0) throw Error('City mesh has no valid surface')
  return { primitive, coords, indices, score, fallback }
}

function doubleArea(p: Float32Array, indices: Uint32Array, j: number) {
  const a = 3 * indices[j],
    b = 3 * indices[j + 1],
    c = 3 * indices[j + 2]
  const x = p[b] - p[a],
    y = p[b + 1] - p[a + 1],
    z = p[b + 2] - p[a + 2]
  const u = p[c] - p[a],
    v = p[c + 1] - p[a + 1],
    w = p[c + 2] - p[a + 2]
  return Math.sqrt((y * w - v * z) ** 2 + (z * u - x * w) ** 2 + (x * v - y * u) ** 2)
}

/** Build a preview directly from a packed static city layer. */
export async function makeLod(input: string, output: string, ratio?: number) {
  if (resolve(input) === resolve(output) || !output.endsWith('.glb'))
    throw Error('Use a separate .glb for the city preview')
  if (ratio !== undefined && !(ratio > 0 && ratio < 1))
    throw RangeError('Triangle ratio must be between zero and one')
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready])
  const io = new NodeIO()
    .setLogger(new Logger(Verbosity.WARN))
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    })
  const doc = await io.readBinary(await readFile(input))
  const root = doc.getRoot()
  if (root.listAnimations().length || root.listSkins().length)
    throw Error('Animated layers must load at full resolution')
  const scene = root.listScenes()[0]
  if (!scene || !root.listMeshes().length) throw Error('City layer has no scene or geometry')
  const bounds = getBounds(scene)
  // Widely scattered buildings need more faces to keep isolated roofs.
  const span = Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2])
  ratio ??= span > 450 ? 0.125 : 0.075
  const scales = new Map<Mesh, vec3>()
  for (const node of root.listNodes()) {
    const mesh = node.getMesh()
    if (mesh && !scales.has(mesh)) scales.set(mesh, node.getWorldScale())
  }
  const parts = root
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives().map((p) => measure(p, scales.get(mesh) ?? [1, 1, 1])))
  const triangles = parts.reduce((n, p) => n + p.indices.length / 3, 0)
  let budget = Math.max(parts.length, Math.round(triangles * ratio))
  let weight = parts.reduce((n, p) => n + p.score, 0)
  let kept = 0
  // Give large faces priority. Pass unspent capacity to the next primitive,
  // reserving at least one triangle for even the smallest material group.
  parts.sort((a, b) => b.score / b.indices.length - a.score / a.indices.length)
  for (const [j, { primitive, coords, indices, score, fallback }] of parts.entries()) {
    const quota = Math.max(
      1,
      Math.min(budget - (parts.length - j - 1), Math.round((budget * score) / (weight || 1))),
    )
    // Packed buildings consist of many separate solids with split edges.
    // Prune eliminates the smallest ones, Permissive allows hard-edge seams
    // to collapse while retaining original vertex tuples and material IDs.
    const reduced =
      quota * 3 >= indices.length
        ? indices
        : MeshoptSimplifier.simplify(indices, coords, 3, quota * 3, 0.6, ['Permissive', 'Prune'])[0]
    let end = 0
    for (let i = 0; i < reduced.length; i += 3) {
      if (!doubleArea(coords, reduced, i)) continue
      reduced[end++] = reduced[i]
      reduced[end++] = reduced[i + 1]
      reduced[end++] = reduced[i + 2]
    }
    const compact = end ? reduced.slice(0, end) : indices.slice(fallback, fallback + 3)
    const source = primitive.getIndices() ?? primitive.getAttribute('POSITION')!
    primitive.setIndices(
      doc.createAccessor().setBuffer(source.getBuffer()).setType('SCALAR').setArray(compact),
    )
    kept += compact.length / 3
    budget -= compact.length / 3
    weight -= score
  }
  await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }))
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
    method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
  })
  await io.write(output, doc)
  return { triangles, kept, bytes: io.lastWriteBytes, bounds }
}
