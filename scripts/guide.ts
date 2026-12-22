import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import type { Guide } from '../src/guide.ts'
import { extname, join } from 'node:path'
import { z } from 'zod'
import { root, output } from './world.ts'
const name = z.string().min(1)
const url = z.url({ protocol: /^https$/ })
const image = z.union([
  z.string().regex(/^(art|champions)\/[a-zA-Z0-9._-]+\.(?:png|webp|jpg)$/),
  url.refine(
    (value) => value.startsWith('https://') && !new URL(value).username && !new URL(value).password,
  ),
])
const person = z.object({ id: name, name, title: z.string(), image, source: url })
const plate = z.object({
  id: name,
  title: z.string(),
  description: z
    .string()
    .nullish()
    .transform((t) => t || ''),
  image,
  source: url,
  credit: name.optional().default(''),
  page: url.optional(),
  detail: z
    .tuple([z.number().min(0).max(100), z.number().min(0).max(100), z.number().min(1).max(5)])
    .optional(),
})
const section = z.object({
  id: name,
  title: name,
  subtitle: z.string(),
  image,
  source: url,
  slides: z.array(plate).min(1),
  view: name.nullish().transform((v) => v ?? undefined),
})
const region = z.object({
  id: name,
  name,
  source: url,
  image,
  subtitle: z.string().optional(),
  facts: z.array(z.object({ label: name, description: z.string() })),
  champions: z.array(person),
  sections: z.array(section),
})
const guide = z.object({
  regions: z.record(name, region),
  places: z.record(name, z.array(plate)),
  champions: z.array(person),
  patch: name.optional(),
  credit: name.optional(),
})
export async function loadGuide(dir = join(root, 'assets/guide'), dest = join(output, 'assets/guide')) {
  const file = join(dir, 'guide.json')
  if (!existsSync(file)) return
  const parsed: Guide = guide.parse(JSON.parse(readFileSync(file, 'utf8')))
  function read(path: string) {
    const from = join(dir, path)
    if (!lstatSync(from).isFile()) throw Error('Missing local guide illustration ' + path)
    return readFileSync(from)
  }
  function save(group: string, bytes: Buffer, suffix = '.webp') {
    const key = createHash('sha256').update(bytes).digest('hex').slice(0, 24)
    const path = group + '/' + key + suffix
    mkdirSync(join(dest, group), { recursive: true })
    writeFileSync(join(dest, path), bytes)
    return path
  }

  // Pack each row as one image. At a square CSS size, object-fit: cover
  // reveals one cell. The index can reuse the same files as the regions.
  type Person = Guide['champions'][number]
  const index = new Map<string, Pick<Person, 'image' | 'position'>>()
  async function portraits(people: Person[]) {
    // External images remain URLs. The build never downloads, processes
    // or redistributes them as a local strip or thumbnail.
    people = people.filter((c) => !c.image.startsWith('https://'))
    const size = 96
    for (let offset = 0; offset < people.length; offset += 32) {
      const row = people.slice(offset, offset + 32)
      const tiles = await Promise.all(
        row.map(async (c, i) => ({
          input: await sharp(read(c.image)).resize(size, size).png().toBuffer(),
          top: 0,
          left: i * size,
        })),
      )
      const strip = await sharp({
        create: { width: size * row.length, height: size, channels: 4, background: '#0000' },
      })
        .composite(tiles)
        .webp({ quality: 90 })
        .toBuffer()
      const image = save('champions', strip)
      row.forEach((c, i) => {
        const cell = { image, position: (100 * i) / Math.max(1, row.length - 1) }
        index.set(c.image, cell)
        Object.assign(c, cell)
      })
    }
  }

  // Keep the gallery at source resolution. Only card and header images
  // need a smaller copy, including when a very large source is shared.
  const full = new Map<string, string>()
  const previews = new Map<string, string>()
  async function illustration(entry: { image: string }, preview: boolean) {
    const path = entry.image
    if (path.startsWith('https://')) return
    const cache = preview ? previews : full
    let image = cache.get(path)
    if (!image) {
      const bytes = read(path)
      const small =
        preview && bytes.length > 16000
          ? await sharp(bytes)
              .resize({ width: 840, withoutEnlargement: true })
              .webp({ quality: 85 })
              .toBuffer()
          : null
      image =
        small && small.length < bytes.length ? save('art', small) : save('art', bytes, extname(path))
      cache.set(path, image)
    }
    entry.image = image
  }
  for (const r of Object.values(parsed.regions)) {
    await portraits(r.champions)
    await illustration(r, true)
    for (const section of r.sections) {
      await illustration(section, true)
      for (const slide of section.slides) await illustration(slide, false)
    }
  }
  const others: Person[] = []
  for (const c of parsed.champions) {
    const cell = index.get(c.image)
    if (cell) Object.assign(c, cell)
    else others.push(c)
  }
  await portraits(others)
  for (const photos of Object.values(parsed.places)) {
    for (const photo of photos) await illustration(photo, !photo.detail)
  }
  return parsed
}
