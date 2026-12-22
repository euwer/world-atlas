import { createServer } from 'node:http'
import { createReadStream, statSync, existsSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { createGzip } from 'node:zlib'
const root = resolve(process.argv[2] || 'dist')
if (!existsSync(root + '/index.html')) throw Error('Build the atlas first')
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
}
createServer((req, res) => {
  let path = (req.url || '/').split('?')[0]
  if (!path.startsWith('/') || path.includes('..')) {
    res.writeHead(400).end()
    return
  }
  const file = resolve(root, '.' + path + (path.endsWith('/') ? 'index.html' : ''))
  const type = mime[extname(file)]
  const stat = file.startsWith(root + sep) && type ? statSync(file, { throwIfNoEntry: false }) : null
  if (!stat?.isFile()) {
    res.writeHead(404).end('Not found')
    return
  }
  if (!['GET', 'HEAD'].includes(req.method || '')) {
    res.writeHead(405).end()
    return
  }
  const gzip = /gzip/.test(req.headers['accept-encoding'] || '') && !/woff2|png|webp|jpeg/.test(type)
  const revision = /^\/assets\/[a-z0-9-]+\.glb\?v=([a-f0-9]{24})$/.exec(req.url || '')?.[1]
  const packed = revision
    ? statSync(file + '.' + revision + '.gz', { throwIfNoEntry: false })
    : undefined
  const precompressed = gzip && packed?.isFile() ? packed : undefined
  const versioned =
    /^\/assets\/guide\/(?:art|champions)\/[a-f0-9]{24}\.(webp|jpg|png)$/.test(path) || !!packed
  const tag = `W/"${stat.ino}-${stat.size}-${stat.mtimeMs}"`
  const headers = {
    Vary: 'Accept-Encoding',
    'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    ETag: tag,
  }
  if (req.headers['if-none-match']?.split(/,\s*/).includes(tag)) {
    res.writeHead(304, headers).end()
    return
  }
  res.writeHead(200, {
    ...headers,
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...(precompressed
      ? { 'Content-Length': precompressed.size }
      : !gzip
        ? { 'Content-Length': stat.size }
        : {}),
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(precompressed ? file + '.' + revision + '.gz' : file)
  if (gzip && !precompressed) stream.pipe(createGzip()).pipe(res)
  else stream.pipe(res)
}).listen(Number(process.env.PORT || 3000), process.argv[3] || process.env.HOST || '127.0.0.1')
