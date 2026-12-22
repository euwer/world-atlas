import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Document, getBounds, NodeIO, type Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import { makeLod } from '../scripts/lod.ts'

function paintedRoof() {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const parent = doc.createNode().setTranslation([12, -4, 7])
  doc.createScene().addChild(parent)
  // Two overlapping sheets with different quantization origins and colours.
  for (const z of [0, 1]) {
    const xyz: number[] = [],
      rgb: number[] = [],
      faces: number[] = []
    for (let i = 0; i < 81; i++) {
      const x = i % 9,
        y = Math.floor(i / 9)
      xyz.push(4095 * x, 4095 * y, (4 - Math.abs(4 - x)) * 4100)
      rgb.push(13 * x, 29 * y, z ? 230 : 82)
      if (x && y) faces.push(i - 10, i - 9, i, i - 10, i, i - 1)
    }
    // A speck beyond the roof may disappear. The full bounds must survive.
    xyz.push(0, 0, -30000, 1, 0, -30000, 0, 1, -30000)
    rgb.push(23, 47, 83, 42, 83, 76, 51, 93, 76)
    faces.push(81, 82, 83)
    const p = doc
      .createPrimitive()
      .setAttribute(
        'POSITION',
        doc
          .createAccessor()
          .setBuffer(buffer)
          .setType('VEC3')
          .setNormalized(true)
          .setArray(Int16Array.from(xyz)),
      )
      .setAttribute(
        'COLOR_0',
        doc
          .createAccessor()
          .setBuffer(buffer)
          .setType('VEC3')
          .setNormalized(true)
          .setArray(Uint8Array.from(rgb)),
      )
      .setIndices(
        doc.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(Uint16Array.from(faces)),
      )
      .setMaterial(doc.createMaterial('roof-' + z))
    parent.addChild(
      doc
        .createNode()
        .setMesh(doc.createMesh().addPrimitive(p))
        .setScale([8 + z, 9, 10 + z])
        .setTranslation([z * 2, 0, z]),
    )
  }
  doc.createExtension(KHRMeshQuantization).setRequired(true)
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  return doc
}

function samples(p: Primitive) {
  const v = p.getAttribute('POSITION')!,
    c = p.getAttribute('COLOR_0')!
  assert.equal(c.getCount(), v.getCount())
  return Array.from({ length: v.getCount() }, (_, i) =>
    [...v.getElement(i, []), ...c.getElement(i, [])].join(','),
  )
}

test('city previews round-trip packed coloured geometry on the original node grids', async (t) => {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
  const folder = await mkdtemp(join(tmpdir(), 'atlas-lod-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const input = join(folder, 'source.glb')
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder })
  const doc = paintedRoof()
  await io.write(input, doc)
  const original = await readFile(input)
  const root = doc.getRoot()
  const expected = getBounds(root.listScenes()[0])
  for (const ratio of [0.085, 0.025]) {
    const output = join(folder, ratio + '.glb')
    const result = await makeLod(input, output, ratio)
    const preview = (await io.read(output)).getRoot()
    assert.deepEqual(result.bounds, expected)
    assert.equal(result.bytes, (await readFile(output)).length)
    assert.equal(result.triangles, 258)
    assert.ok(result.kept > 0 && result.kept < result.triangles)
    assert.deepEqual(
      preview.listNodes().map((n) => n.getWorldMatrix()),
      root.listNodes().map((n) => n.getWorldMatrix()),
    )
    assert.equal(preview.listMeshes().length, 2)
    let triangles = 0
    for (const [i, mesh] of preview.listMeshes().entries()) {
      const source = root.listMeshes()[i].listPrimitives()[0]
      const allowed = new Set(samples(source))
      const p = mesh.listPrimitives()[0]
      const kept = samples(p)
      assert.ok(kept.length > 0 && kept.every((vertex) => allowed.has(vertex)))
      assert.equal(p.getMaterial()?.getName(), source.getMaterial()?.getName())
      const indices = p.getIndices()!.getArray()!
      assert.ok(
        indices.length > 0 && indices.length % 3 === 0 && indices.every((index) => index < kept.length),
      )
      triangles += indices.length / 3
    }
    assert.equal(result.kept, triangles)
  }
  await assert.rejects(makeLod(input, input), /separate/)
  assert.deepEqual(await readFile(input), original)
})
