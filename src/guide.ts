import { escape as e, list, route, viewpointName } from './content.ts'
import { guideURL } from './guide-cache.ts'
import { icon, navIcon } from './icons.ts'
import type { District, Place, World } from './schema.ts'

export type Illustration = {
  id: string
  title: string
  description: string
  image: string
  source: string
  credit: string
  page?: string
  detail?: [number, number, number]
}
type Chapter = {
  id: string
  title: string
  subtitle: string
  image: string
  source: string
  slides: Illustration[]
  view?: string
}
type Champion = {
  id: string
  name: string
  title: string
  image: string
  source: string
  position?: number
}
type Region = {
  id: string
  name: string
  source: string
  image: string
  subtitle?: string
  facts: { label: string; description: string }[]
  champions: Champion[]
  sections: Chapter[]
}
export type Guide = {
  champions: Champion[]
  regions: Record<string, Region>
  places: Record<string, Illustration[]>
  patch?: string
  credit?: string
}

function image(path: string, desc = '', urgent = false, position?: number) {
  const url = guideURL(path)
  const source = window.atlasPack?.assets[url] || url
  const crop = position === undefined ? '' : ` style="object-position:${position}% center"`
  return `<img${crop} class="guide-image" referrerpolicy="no-referrer" alt="${e(desc)}" src="${e(source)}" loading="${urgent ? 'eager' : 'lazy'}" decoding="async"${urgent ? ' fetchpriority="high"' : ''}>`
}
function external(url: string, title: string) {
  return `<a class="source-link" href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(title)} ${icon('out')}</a>`
}
function heading(title: string) {
  return `<h2 class="guide-heading">${e(title)}</h2>`
}
export function regionalArticle(w: World, p: Place, guide: Guide) {
  const r = guide.regions[p.id]
  if (!r) return ''
  const label = w.labels.find((m) => m.id === p.id)
  const crest = label?.crest
    ? `<svg viewBox="-20 -20 40 40" aria-hidden="true"><path fill-rule="evenodd" fill="currentColor" d="${e(label.crest)}"/></svg>`
    : icon(label?.icon || 'compass')
  const district = w.districts.find((d) => d.id === p.id)
  const linked = district ? undefined : w.districts.find((d) => d.stops.some((s) => s.place === p.id))
  const jump = linked?.stops.find((s) => s.place === p.id)
  const plate = (key: string, name: string, d: District, view = '', fallback = '') => {
    const art = guide.places[key]?.[0] || guide.places[fallback]?.[0] || guide.places[d.id]?.[0]
    const crop = art?.detail
    const style = crop
      ? ` style="--crop-x:${crop[0]}%;--crop-y:${crop[1]}%;--crop-scale:${crop[2]}"`
      : ''
    return `<button class="place-scene"${style} data-enter="${d.id}" data-view="${e(view)}" title="${e(art?.credit || name)}">${image(art?.image || r.image)}
   <span><strong>${e(name)}</strong><small>Explore in 3D</small></span>${icon('box')}</button>`
  }
  const stops = district?.stops || []
  const models = w.districts.filter((d) => w.places.some((q) => q.id === d.id && q.region === p.id))
  const modeled = new Set([...stops.map((s) => s.place), ...models.map((d) => d.id)])
  const other = w.places.filter((q) => q.region === p.id && !modeled.has(q.id))
  const facts = r.facts.filter((f) => f.description)
  const subtitle = r.subtitle || facts.find((f) => /environment/i.test(f.label))?.description || p.kind
  const chapters = r.sections
    .map(
      (s, i) =>
        `<button class="feature-plate" data-chapter="${i}">${image(s.image, '', i < 2)}<span><strong>${e(s.title)}</strong><small>${e(s.subtitle)}</small></span>${icon('next')}</button>`,
    )
    .join('')
  const explore = district || linked
  const stopCards = (views: boolean) =>
    district
      ? stops
          .filter((s) => !!s.viewpointOnly === views)
          .map((s) => plate(viewpointName(s.name), s.name, district, viewpointName(s.name), s.place))
          .join('')
      : ''
  const cards =
    models.map((d) => plate(d.id, w.places.find((q) => q.id === d.id)!.name, d)).join('') +
    stopCards(false)
  const views = stopCards(true)
  return `<article class="guide-book">
   <div class="guide-head">${image(r.image, '', true)}
     <div class="region-sign"><span>${crest}</span><div><h1>${e(r.name)}</h1><small>${e(subtitle)}</small></div></div>
     ${r.champions.length ? `<nav class="champions" aria-label="Champions of ${e(r.name)}">${r.champions.map((c) => `<a href="${e(c.source)}" target="_blank" rel="noopener noreferrer" aria-label="${e(c.name)}" title="${e(c.name)} · ${e(c.title)}">${image(c.image, c.name, true, c.position)}</a>`).join('')}</nav>` : ''}
   </div>
   <div class="guide-inset">
   ${facts.length ? `<dl class="facts">${facts.map((f) => `<div><dt>${e(f.label)}</dt><dd>${e(f.description)}</dd></div>`).join('')}</dl>` : ''}
   <p class="region-intro">${e(p.summary)}</p>
   <div class="region-links">${external(r.source, 'Learn more about ' + r.name)}
    ${explore ? `<button class="enter-city" data-enter="${explore.id}" data-view="${jump ? viewpointName(jump.name) : ''}">${icon('box')} ${jump ? e(jump.name) : 'Explore in 3D'}</button>` : ''}</div>
   ${chapters ? `<section class="feature-group">${heading('Featured in ' + r.name)}${chapters}</section>` : ''}
   ${cards ? `<section class="place-group">${heading('Places in ' + r.name)}${cards}</section>` : ''}
   ${views ? `<section class="place-group camera-group">${heading('Views of ' + r.name)}${views}</section>` : ''}
   ${other.length ? `<details class="other-entries"><summary>${cards ? 'More from the atlas' : 'Places in ' + e(r.name)} <b>${other.length}</b></summary>${list(other)}</details>` : ''}
   <p class="art-credit">${e(guide.credit || 'Artwork credited to the original artists')}</p>
   <div class="paired-region">${w.labels
     .filter(
       (m) =>
         m.id !== p.id &&
         p.point &&
         w.places.some(
           (q) => q.id === m.id && q.point && q.point[0] === p.point![0] && q.point[1] === p.point![1],
         ),
     )
     .map((m) => {
       const q = w.places.find((q) => q.id === m.id)!
       return `<a href="${route(q)}">${e(q.name)} ${icon('next')}</a>`
     })
     .join('')}</div>
   </div>
 </article>`
}

export function openChapter(w: World, region: Region, at: number, trigger: HTMLElement) {
  const section = region.sections[at]
  if (!section?.slides.length) return
  const dialog = document.createElement('dialog')
  dialog.className = 'exhibition'
  dialog.setAttribute('aria-label', section.title)
  let index = 0
  const slug = section.view
  const district =
    slug &&
    w.districts.find((d) => d.id === slug || d.stops.some((s) => viewpointName(s.name) === slug))
  dialog.innerHTML = `<div class="exhibit"><div class="folio-top"><span>${e(region.name)}<i>✧</i>${e(section.title)}</span><button aria-label="Close gallery" data-dismiss>${icon('close')}</button></div>
  <div class="folio-image"></div>
  <div class="folio-bottom"><div class="folio-nav"><button aria-label="Previous artwork" data-step="-1">${navIcon('left')}</button>
  <output></output><button aria-label="Next artwork" data-step="1">${navIcon('right')}</button></div><div class="caption" aria-live="polite"></div></div>
  ${district ? `<button data-enter="${district.id}" data-view="${slug === district.id ? '' : e(slug!)}" class="enter-city">${icon('box')} Explore in 3D</button>` : ''}</div>`
  const update = () => {
    const s = section.slides[index]
    dialog.querySelector('.folio-image')!.innerHTML = image(s.image, s.title, true)
    dialog.querySelector('.caption')!.innerHTML =
      `<h2>${e(s.title)}</h2><p>${e(s.description || '')}</p>${external(s.source, s.credit || 'Artwork source')}`
    dialog.querySelector('output')!.textContent = index + 1 + ' / ' + section.slides.length
    dialog
      .querySelectorAll<HTMLButtonElement>('[data-step]')
      .forEach((b) => (b.disabled = section.slides.length < 2))
  }
  let contact: [number, number] | undefined
  const photo = dialog.querySelector<HTMLElement>('.folio-image')!
  photo.onpointerdown = (e) => {
    contact = [e.clientX, e.clientY]
    photo.setPointerCapture(e.pointerId)
  }
  photo.onpointerup = (e) => {
    if (!contact) return
    const dx = e.clientX - contact[0],
      dy = e.clientY - contact[1]
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1)
    contact = undefined
  }
  photo.onpointercancel = () => {
    contact = undefined
  }
  const step = (delta: number) => {
    index = (index + delta + section.slides.length) % section.slides.length
    update()
  }
  dialog.onkeydown = (ev) => {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault()
      step(ev.key === 'ArrowRight' ? 1 : -1)
    }
    ev.stopPropagation()
  }
  dialog.onclick = (ev) => {
    const node = ev.target as HTMLElement
    const target = node.closest<HTMLElement>('button')
    if (target?.dataset.step) step(Number(target.dataset.step))
    if (node === dialog || node.closest('[data-dismiss]') || target?.dataset.enter) dialog.close()
  }
  dialog.onclose = () => {
    dialog.remove()
    if (trigger.isConnected) trigger.focus({ preventScroll: true })
  }
  document.querySelector('#atlas')!.append(dialog)
  update()
  dialog.showModal()
}

export function championIndex(guide: Guide, term: string) {
  const key = term.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const heroes = guide.champions.filter((c) =>
    [c.name, c.title].some((t) =>
      t
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .includes(key),
    ),
  )
  const cards = heroes
    .map(
      (c) =>
        `<a class="portrait-row" target="_blank" rel="noopener noreferrer" href="${e(c.source)}">${image(c.image, '', false, c.position)}<div><strong>${e(c.name)}</strong><small>${e(c.title)}</small></div>${icon('out')}</a>`,
    )
    .join('')
  return { count: heroes.length, html: cards || '<p>No champions found.</p>' }
}
