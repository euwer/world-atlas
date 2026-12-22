import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
process.env.ATLAS_CONTENT = 'atlas'
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' })
const site = 'atlas/site'
const hosts = new Set([
  'ddragon.leagueoflegends.com',
  'map.leagueoflegends.com',
  'dd.b.pvp.net',
  'cmsassets.rgpub.io',
  'fortiche.b-cdn.net',
])
const urls = new Set()
JSON.parse(readFileSync('atlas/assets/guide/guide.json', 'utf8'), (key, value) => {
  if (key === 'image') {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.username || url.password)
      throw Error('Expected an external HTTPS illustration')
    urls.add(value)
  }
  return value
})
console.log('External image URLs:', urls.size)
if (readdirSync('atlas/assets/guide').some((name) => name !== 'guide.json'))
  throw Error('Keep guide images external. Only guide.json belongs here.')

// Build from the project data, with no network or access token at build time.
rmSync(site, { recursive: true, force: true })
run('scripts/check.ts')
run('scripts/build.ts')
run('scripts/check.ts', '--site')
if (existsSync(join(site, 'assets/guide'))) throw Error('Unexpected packaged guide media')
for (const name of readdirSync(join(site, 'assets'))) {
  // A static host serves the original binary. These precompressed siblings
  // are for the local development server and have no incoming links.
  if (/\.glb\.[\da-f]{24}\.gz$/.test(name)) rmSync(join(site, 'assets', name))
}
writeFileSync(
  join(site, '_headers'),
  `/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/world.json
  Cache-Control: public, max-age=0, must-revalidate
/assets/*
  Cache-Control: public, max-age=3600, stale-while-revalidate=86400
`,
)
rmSync('dist', { recursive: true, force: true })
renameSync(site, 'dist')
console.log('World Atlas is ready in dist/')
