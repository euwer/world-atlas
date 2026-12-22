import { readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { book, place } from '../src/schema.ts'
export const root = resolve(process.env.ATLAS_CONTENT || 'sample')
export const output = process.env.ATLAS_CONTENT ? join(root, 'site') : resolve('dist')
function json(path: string) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'))
}
export function readWorld() {
  const places = readdirSync(join(root, 'places'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => place.array().parse(json('places/' + f)))
  return book.parse({
    ...json('world.json'),
    places: places.sort((a, b) => a.name.localeCompare(b.name, 'en')),
  })
}
