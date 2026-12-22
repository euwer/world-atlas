import { icon } from './icons.ts'
import type { World, Place } from './schema.ts'
export const route = (p: Place) => '/places/' + p.id + '/'
export function escape(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
export function normalize(text: string) {
  return text
    .normalize('NFKD')
    .replace(/\p{Mark}|['’]/gu, '')
    .replace(/-/g, ' ')
    .toLowerCase()
    .trim()
}
export function matches(places: Place[], term: string, group: string) {
  const query = normalize(term)
  return places.filter(
    (p) =>
      (!group || p.kind === group) &&
      [p.name, ...p.aliases, p.id].some((value) => normalize(value).includes(query)),
  )
}
const e = escape
export function list(places: Place[]) {
  return places
    .map(
      (p) =>
        `<a class="row" href="${route(p)}"><span>${e(p.name)}</span><small>${e(p.kind)}</small></a>`,
    )
    .join('')
}
export function viewpointName(name: string) {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
}
export function article(world: World, p: Place, interactive = true) {
  const parent = world.places.find((item) => item.id === p.region)
  const items = world.places.filter((q) => q.region === p.id)
  const district = world.districts.find((d) => d.id === p.id)

  const host = world.districts.find((d) => d.stops.some((s) => s.place === p.id))
  const stop = host?.stops.find((s) => s.place === p.id)
  const subjects = world.illustrations || []
  const tile = subjects.indexOf(subjects.includes(p.id) ? p.id : parent?.id || '')
  const chapter = world.labels.find((m) => m.id === p.id || m.id === p.region)
  const picture =
    tile >= 0
      ? `<div class="plate" role="img" aria-label="Artist’s interpretation of ${e(subjects[tile].replaceAll('-', ' '))}" style="--row:${tile};--rows:${subjects.length}"></div>`
      : ''
  const device = chapter?.crest
    ? `<svg class="charge" aria-hidden="true" viewBox="-20 -20 40 40"><path fill-rule="evenodd" d="${e(chapter.crest)}"/></svg>`
    : ''
  return `<article>
  ${picture}
  <div class="bookplate">${device}<div><h1>${e(p.name)}</h1>
   <small>${parent ? `<a href="${route(parent)}">${e(parent.name)}</a> · ` : ''}${p.kind}</small></div></div>
 ${p.aliases.length ? `<em>Also known as ${p.aliases.map(e).join(', ')}</em>` : ''}
 <p class="lead">${e(p.summary)}</p>
 ${district && interactive ? `<button class="primary" data-enter="${p.id}">Zoom into ${e(p.name)} ${icon('next')}</button><p>${e(district.description)}</p>` : ''}
 ${host && stop && interactive && world.survey ? `<button class="primary" data-enter="${host.id}" data-view="${e(viewpointName(stop.name))}">View ${e(stop.name)} in 3D ${icon('next')}</button>` : ''}
 ${items.length ? `<h2>Places in ${e(p.name)}</h2>${list(items)}` : ''}
 <h2>Placement · ${e(p.placement)}</h2>
 <p>${e(p.note)}${p.point ? '' : ' This entry has no map pin.'}</p>
 <h2>Sources</h2>
 <ul>${p.sources.map((s) => `<li><a href="${e(s.url)}" target="_blank" rel="noopener noreferrer">${e(s.title)} ${icon('out')}</a></li>`).join('')}</ul>
 <small>Checked ${p.checked}</small></article>`
}
export function credits(w: World) {
  return (
    [...w.notices, ...w.credits].map((t) => '<p>' + e(t) + '</p>').join('') +
    `<p><a href="${e(w.source)}">Engine source · AGPL-3.0-only ${icon('out')}</a> · <a href="/credits.txt">Software credits</a></p>`
  )
}
