import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { crc32, inflateSync } from 'node:zlib'
import { NodeIO, Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { getBounds } from '@gltf-transform/functions'
import { MeshoptDecoder } from 'meshoptimizer'
import { route } from '../src/content.ts'
import type { World } from '../src/schema.ts'
import { output, readWorld, root } from './world.ts'

const MiB = 1024 ** 2
const budgets = {
  skyline: { triangles: 165000, bytes: 4 * MiB },
  civic: { triangles: 175000, bytes: 4 * MiB },
  approach: { triangles: 108000, bytes: 3 * MiB },
  district: { triangles: 74_999, bytes: 3 * MiB - 1 },
  relief: { triangles: 350_000, bytes: 5 * MiB },
  detail: { triangles: 1_250_000, bytes: 15 * MiB },
  landmarks: { triangles: 190_000, bytes: 5 * MiB },
  groves: { triangles: 190_000, bytes: 5 * MiB },
}
type Role = keyof typeof budgets
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder })

export async function checkModel(bytes: Uint8Array, role: Role) {
  const budget = budgets[role]
  assert(bytes.length <= budget.bytes, `Maximum size is ${budget.bytes} bytes`)
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  assert(bytes.length >= 20 && header.getUint32(8, true) === bytes.length, 'Invalid GLB length')
  // Only decode in memory. Never resolve a contributor's paths against the host.
  const source = await io.binaryToJSON(bytes)
  const { json } = source
  assert(json.asset.version === '2.0', 'Expected glTF 2.0')
  assert(
    !json.images?.some((image) => image.uri && image.bufferView !== undefined),
    'Ambiguous image URI',
  )
  assert(
    !json.cameras?.length && !json.animations?.length && !json.skins?.length,
    'Remove cameras, animations and skins',
  )
  assert(
    !json.extensionsUsed?.some((name) =>
      ['KHR_lights_punctual', 'EXT_mesh_gpu_instancing'].includes(name),
    ),
    'Remove lights and bake GPU instances into static meshes',
  )
  await MeshoptDecoder.ready
  const scene = (await io.readJSON(source)).getRoot().listScenes()[json.scene ?? 0]
  assert(scene, 'Missing scene')
  let triangles = 0
  // Count every rendered instance, including repeated uses of one mesh.
  scene.traverse((node) => {
    const mesh = node.getMesh()
    if (!mesh) return
    assert(node.getWorldMatrix().every(Number.isFinite), 'Non-finite mesh transform')
    for (const primitive of mesh.listPrimitives()) {
      assert(
        primitive.getMode() === Primitive.Mode.TRIANGLES && !primitive.listTargets().length,
        'Export static triangles without morph targets',
      )
      const positions = primitive.getAttribute('POSITION')
      assert(
        positions?.getType() === 'VEC3' && positions.getCount() >= 3,
        'Missing or invalid positions',
      )
      for (const attr of primitive.listAttributes()) {
        assert(attr.getCount() === positions.getCount(), 'Mismatched vertex counts')
        assert(attr.getArray()?.every(Number.isFinite), 'Non-finite vertex data')
      }
      const indices = primitive.getIndices()
      if (indices) {
        assert(
          indices.getType() === 'SCALAR' &&
            [5121, 5123, 5125].includes(indices.getComponentType()) &&
            !indices.getNormalized() &&
            indices.getArray()?.every((i) => Number.isInteger(i) && i >= 0 && i < positions.getCount()),
          'Invalid triangle index',
        )
      }
      const count = indices?.getCount() ?? positions.getCount()
      assert(count > 0 && count % 3 === 0, 'Incomplete triangles')
      triangles += count / 3
      assert(triangles <= budget.triangles, `Maximum triangle count is ${budget.triangles}`)
    }
  })
  assert(triangles, 'Empty scene')
  // getBounds applies parent transforms and dequantizes packed positions.
  const { min, max } = getBounds(scene)
  const [east, up, north] =
    role === 'skyline'
      ? [520, 200, 520]
      : role === 'approach'
        ? [180, 90, 160]
        : role === 'district' || role === 'civic'
          ? [90, 90, 70]
          : [100, 55, 55]
  assert(
    [east, up, north].every(
      (extent, i) => min[i] >= -extent - 0.01 && max[i] <= extent + 0.01 && min[i] <= max[i],
    ),
    `Outside scene bounds: ${min} to ${max} (+Y up)`,
  )
  assert(min[0] < max[0] && min[2] < max[2], 'Empty ground footprint')
  return { triangles, min, max }
}

export function checkField(png: Buffer) {
  // Same non-interlaced RGB format and dimensions as scripts/field.py.
  assert(
    png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      png.toString('ascii', 12, 16) === 'IHDR' &&
      png.readUInt32BE(8) === 13 &&
      png.readUInt32BE(16) === 1800 &&
      png.readUInt32BE(20) === 990 &&
      png.subarray(24, 29).equals(Buffer.from([8, 2, 0, 0, 0])),
    'Expected field.png at 1800 × 990, RGB8',
  )
  const data = []
  let offset = 8
  while (offset < png.length) {
    const end = offset + 8 + png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    assert(
      end + 4 <= png.length && crc32(png.subarray(offset + 4, end)) === png.readUInt32BE(end),
      `Corrupt field.png ${type} chunk`,
    )
    if (type === 'IDAT') data.push(png.subarray(offset + 8, end))
    offset = end + 4
    if (type === 'IEND') break
  }
  assert(
    offset === png.length && png.toString('ascii', offset - 8, offset - 4) === 'IEND',
    'Invalid PNG end',
  )
  const stride = 1800 * 3 + 1
  const size = stride * 990
  const rows = inflateSync(Buffer.concat(data), { maxOutputLength: size })
  assert(rows.length === size, 'Incomplete field.png')
  for (let i = 0; i < size; i += stride) assert(rows[i] <= 4, 'Invalid PNG filter')
}

function models(world: World) {
  const files = new Map<string, Role>([
    ['relief.glb', 'relief'],
    ['detail.glb', 'detail'],
  ])
  for (const role of ['landmarks', 'groves'] as const) {
    if (existsSync(join(root, 'assets', role + '.glb'))) files.set(role + '.glb', role)
  }
  for (const { id, approach } of world.districts) {
    assert(
      !['relief', 'detail', 'landmarks', 'groves'].includes(id),
      `Reserved district filename: ${id}.glb`,
    )
    files.set(id + '.glb', world.survey ? 'civic' : 'district')
    if (approach) files.set(approach + '.glb', 'approach')
  }
  if (world.survey?.continent) {
    files.set('continent.glb', 'relief')
    files.set('continent-detail.glb', 'detail')
  }
  for (const d of world.districts)
    for (const key of d.extensions || []) files.set(key + '.glb', 'skyline')
  for (const vessel of world.traffic || []) files.set(vessel.model + '.glb', 'district')
  return files
}

export function checkSite(world: World, assets: string[]) {
  const origin = new URL(process.env.SITE_URL || 'http://localhost:3000').origin
  const files = new Set(['world.json', 'robots.txt', ...assets.map((name) => 'assets/' + name)])
  if (world.survey?.continent) {
    const { modelLods, modelRevisions, surveyTextures } = JSON.parse(
      readFileSync(join(output, 'world.json'), 'utf8'),
    )
    for (const path of Object.values(surveyTextures as Record<string, string>)) {
      assert.match(path, /^\/assets\/[a-z-]+\.(?:png|webp)\?v=[a-f0-9]{24}$/)
      const [asset, revision] = path.slice(1).split('?v=')
      const digest = createHash('sha256')
        .update(readFileSync(join(output, asset)))
        .digest('hex')
      assert.equal(digest.slice(0, 24), revision, 'Stale survey texture revision for ' + asset)
      files.add(asset)
    }
    for (const { id, approach, extensions } of world.districts) {
      for (const layer of [id, ...(extensions ?? []), ...(approach ? [approach] : [])]) {
        const name = modelLods?.[layer]?.preview
        assert.equal(name, 'lod-' + layer)
        assert.match(modelRevisions[name], /^[a-f0-9]{24}$/)
        files.add('assets/' + name + '.glb')
        files.add('assets/' + name + '.glb.' + modelRevisions[name] + '.gz')
      }
    }
  }
  const pages = ['/', ...world.places.map(route)]
  for (const page of pages) {
    const html = readFileSync(join(output, page, 'index.html'), 'utf8')
    for (const [, link] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const url = new URL(link, origin + page)
      if (url.origin !== origin) continue
      if (url.hash && url.pathname === page)
        assert(html.includes('id="' + url.hash.slice(1) + '"'), `Broken anchor ${link} in ${page}`)
      files.add(url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''))
    }
  }
  const css = readFileSync(join(output, 'style.css'), 'utf8')
  for (const [, path] of css.matchAll(/url\(["']?(?!data:)([^"'()]+)["']?\)/g)) {
    const url = new URL(path, origin)
    if (url.origin === origin) files.add(url.pathname)
  }
  if (!world.private) {
    const sitemap = readFileSync(join(output, 'sitemap.xml'), 'utf8')
    for (const page of pages)
      assert(sitemap.includes(`<loc>${origin + page}</loc>`), `Missing sitemap entry ${page}`)
  }
  // Follow the static and dynamic module imports emitted by esbuild.
  for (const path of files) {
    const file = join(output, path)
    assert(statSync(file, { throwIfNoEntry: false })?.isFile(), `Broken local link ${path}`)
    if (!path.endsWith('.js')) continue
    const script = readFileSync(file, 'utf8')
    for (const [, chunk] of script.matchAll(/(?:import\s*\(?|from)\s*["'](\.\/[^"']+\.js)["']/g))
      files.add(new URL(chunk, origin + path).pathname)
  }
  console.log('Checked local links on', pages.length, 'pages')
}

if (import.meta.main) {
  const world = readWorld()
  if (process.env.SITE_URL) world.private = false
  const files = models(world)
  if (process.argv.includes('--site'))
    checkSite(world, [
      'field.png',
      ...files.keys(),
      ...['finish.webp', 'biomes.webp'].filter((file) => existsSync(join(root, 'assets', file))),
      ...(world.survey?.continent
        ? ['continent-field.png', 'continent-pigment.webp', 'paint.webp']
        : []),
    ])
  else {
    checkField(readFileSync(join(root, 'assets', 'field.png')))
    for (const [file, role] of files) {
      try {
        const bytes = readFileSync(join(root, 'assets', file))
        const { triangles } = await checkModel(bytes, role)
        console.log(file, triangles, 'triangles,', bytes.length, 'bytes')
      } catch (cause) {
        throw new Error('Invalid asset ' + file, { cause })
      }
    }
    console.log('Checked', world.places.length, 'places and field.png')
  }
}
