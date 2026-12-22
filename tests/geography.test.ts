import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { NodeIO, type vec3 } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { MeshoptDecoder } from 'meshoptimizer'
import { book, place } from '../src/schema.ts'

const read = (file: string) => readFileSync(join('atlas', file))
const places = readdirSync('atlas/places')
  .filter((f) => f.endsWith('.json'))
  .flatMap((f) => place.array().parse(JSON.parse(read('places/' + f).toString())))
const w = book.parse({ ...JSON.parse(read('world.json').toString()), places })
const { origin, meters } = w.survey!.continent!
const lock = w.districts.find((d) => d.canal)!.canal!
const cities = new Set(w.districts.map((d) => d.id))
type Probe = { id: string; x: number; y: number; elevation: number }
const samples = () =>
  w.places.flatMap((p) =>
    p.point && !cities.has(p.id)
      ? [{ id: p.id, x: p.point[0], y: p.point[1], elevation: -Infinity }]
      : [],
  )

// Project down onto the actual packed triangles. Use the same coordinates
// and two sea levels as the viewer, including the independent city inset.
async function measure(asset: string, points: Probe[], local = false) {
  await MeshoptDecoder.ready
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
  const doc = await io.readBinary(read('assets/' + asset + '.glb'))
  const scale = local ? w.survey!.meters / meters : 1
  const [offsetX, offsetY] = local ? origin : [0, 0]
  const bins = new Map<number, Probe[]>()
  for (const p of points) {
    const k = Math.floor(p.x)
    if (!bins.has(k)) bins.set(k, [])
    bins.get(k)!.push(p)
  }
  doc
    .getRoot()
    .listScenes()[0]
    .traverse((node) => {
      const transform = node.getWorldMatrix()
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const index = primitive.getIndices()!.getArray()!
        const pos = primitive.getAttribute('POSITION')!
        const xyz = new Float64Array(pos.getCount() * 3)
        const temp: vec3 = [0, 0, 0]
        for (let i = 0; i < pos.getCount(); i++) {
          const [u, v, w] = pos.getElement(i, temp)
          const axis = (j: number) =>
            scale * (transform[j] * u + transform[j + 4] * v + transform[j + 8] * w + transform[j + 12])
          xyz[i * 3] = axis(0) + offsetX
          xyz[i * 3 + 1] = offsetY - axis(2)
          xyz[i * 3 + 2] = axis(1)
        }
        for (let i = 0; i < index.length; i += 3) {
          const a = index[i] * 3,
            b = index[i + 1] * 3,
            c = index[i + 2] * 3
          const x = xyz[a],
            y = xyz[a + 1]
          const lo = Math.floor(Math.min(x, xyz[b], xyz[c]))
          const hi = Math.floor(Math.max(x, xyz[b], xyz[c]))
          for (let k = lo; k <= hi; k++) {
            const group = bins.get(k)
            if (!group) continue
            const bx = xyz[b] - x,
              by = xyz[b + 1] - y,
              cx = xyz[c] - x,
              cy = xyz[c + 1] - y
            const det = bx * cy - cx * by
            if (Math.abs(det) < 1e-12) continue
            for (const p of group) {
              const u = ((p.x - x) * cy - (p.y - y) * cx) / det
              const v = ((p.y - y) * bx - (p.x - x) * by) / det
              if (u < 0 || v < 0 || u + v > 1) continue
              const h = xyz[a + 2] * (1 - u - v) + xyz[b + 2] * u + xyz[c + 2] * v
              p.elevation = Math.max(
                p.elevation,
                h * meters - (p.y >= origin[1] + lock.divide / meters ? lock.level : 0),
              )
            }
          }
        }
      }
    })
}

for (const [base, inset] of [
  ['continent', 'relief'],
  ['continent-detail', 'detail'],
]) {
  test(base + ' keeps land pins above water and sounds between the islands open', async () => {
    const land = samples()
    // Bracket each narrow strait with dry controls to catch merged or
    // missing islands even if a place marker moves along with the mesh.
    const probes = (rows: [string, number, number][]): Probe[] =>
      rows.map(([id, x, y]) => ({ id, x, y, elevation: -Infinity }))
    land.push(
      ...probes([
        ['Western entrance to Bilgewater Bay', 22.4, -6.1],
        ['Eastern entrance to Bilgewater Bay', 25.2, -6.1],
        ['Helia', 42, -19],
        ['Eastern rim of the Shadow Isles', 44.65, -19],
        ['Navori', 17, 22],
        ['Fae’lor', 12, 22],
      ]),
    )
    const gaps = probes([
      ['Serpent Isles / Ixtal', 20.5, -5.7],
      ['Serpent Isles / Ionia', 24, 0],
      ['Helia / Serpent Isles', 34, -13],
      ['Helia / Shurima', 28, -21],
      ['Navori / southern peninsula', 27, 17],
      ['Fae’lor / Navori', 13.85, 22],
      ['Fae’lor / Valoran', 6, 22],
      ['Bilgewater Bay', 23.56, -6.1],
      ['Eastern entrance', 24.5, -6.1],
      ['Eastern channel of Helia', 43.46, -19],
      ['South of Helia', 40.35, -22],
      ['West of the northern ice shelf', -83, 43],
      ['North of the ice shelf', -59, 53.8],
      ['Western sea', -47, -8],
    ])
    // Sample the city mesh boundary and two metres on either side of it.
    // The north and south edges cross broad headlands. Only the northeast
    // corner reaches dry ground on the eastern edge. The west is open sea.
    const insetScale = w.survey!.meters / meters
    const seam = (x: number, y: number, vertical = false) =>
      probes(
        [-2, 0, 2].map((distance) => [
          'Piltover seam',
          origin[0] + x + (vertical ? distance / meters : 0),
          origin[1] + y + (vertical ? 0 : distance / meters),
        ]),
      )
    const east = 100 * insetScale,
      north = 55 * insetScale
    for (const x of [-1.4, 0.4, 1.2, 2.4, 3.6, 4.8, 6]) land.push(...seam(x, north))
    for (const x of [-4, -2.8, -1.42, -0.8, -0.25, 0.25]) land.push(...seam(x, -north))
    land.push(...seam(east, 3.7, true))
    gaps.push(...seam(-east, 0, true), ...seam(east, 0, true))
    const all = [...land, ...gaps]
    await measure(base, all)
    await measure(inset, all, true)
    assert.ok(land.length > 6)
    assert.deepEqual(
      land.filter((p) => p.elevation <= 0),
      [],
    )
    assert.deepEqual(
      gaps.filter((p) => p.elevation > 0),
      [],
    )
  })
}
