import { appendFileSync, copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function fonts(output: string): void {
  for (const [family, file, target] of [
    ['@fontsource-variable/cinzel', 'cinzel-latin-wght-normal', 'display'],
    ['@fontsource-variable/commissioner', 'commissioner-latin-wght-normal', 'text'],
  ]) {
    const dir = join('node_modules', family)
    copyFileSync(join(dir, 'files', file + '.woff2'), join(output, target + '.woff2'))
    const license = readFileSync(join(dir, 'LICENSE'), 'utf8')
    appendFileSync(join(output, 'credits.txt'), '\n\n' + family + '\n' + license)
  }
}
