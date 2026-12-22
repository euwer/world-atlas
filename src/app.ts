import { viewpointName, article, credits, escape as e, list, matches, route } from './content.ts'
import { icon, navIcon, compass } from './icons.ts'
import { makePins } from './pins.ts'
import type { World, Place, District } from './schema.ts'
import { regionalArticle, openChapter, championIndex, type Guide } from './guide.ts'
import { warmGuide } from './guide-cache.ts'
import type { Viewer } from './viewer.ts'

declare global {
  interface Window {
    atlasPack?: {
      world: World & { extras: string[]; guide?: Guide }
      assets: Record<string, string>
      sun: string
    }
  }
}
const pack = window.atlasPack
function currentURL() {
  return pack
    ? new URL(location.hash.startsWith('#/') ? location.hash.slice(1) : '/', 'https://atlas.invalid')
    : new URL(location.href)
}
function navigateTo(url: string, push = false) {
  const path = pack ? '#' + url : url
  if (push) history.pushState(null, '', path)
  else history.replaceState(null, '', path)
}
function get<T extends HTMLElement = HTMLElement>(query: string) {
  return document.querySelector<T>(query)!
}
const button = (id: string, title: string, glyph: string, show = false) =>
  `<button id="${id}" aria-label="${title}">${navIcon(glyph)}${show ? '<span>' + title + '</span>' : ''}</button>`
const source = (w: World) =>
  `<a href="${e(w.source)}" target="_blank" rel="noopener">Source ${navIcon('out')}</a>`
async function start() {
  if (location.hash === '#index' || location.search.includes('read=1')) {
    document
      .querySelectorAll<HTMLAnchorElement>('#reading a[href^="/"]')
      .forEach((a) => (a.search = '?read=1'))
    get('#reading nav').insertAdjacentHTML(
      'afterbegin',
      '<a href="' + e(location.pathname) + '">3D view</a> · ',
    )
    return
  }
  const viewerModule = import('./viewer.ts')
  const w: World & { extras: string[]; guide?: Guide } =
    pack?.world ?? (await fetch('/world.json').then((r) => r.json()))
  const brand = w.brand ?? 'World Atlas'
  const walkable = w.survey && w.districts.some((d) => d.hollow)
  const root = get('#atlas')
  document.addEventListener(
    'error',
    (event) => {
      const image = event.target
      if (
        image instanceof HTMLImageElement &&
        image.matches('.guide-image') &&
        image.src.startsWith('https://') &&
        new URL(image.src).origin !== location.origin
      ) {
        image.classList.remove('guide-image')
        image.classList.add('missing-art')
        image.src = pack?.sun || '/sun.svg'
      }
    },
    true,
  )
  const warm = !pack && w.guide ? warmGuide(root, w.guide) : undefined
  root.innerHTML = `
 <canvas id="view" role="application" aria-label="3D map. Drag to pan, right-drag to rotate and tilt. Arrow keys move, plus and minus zoom, Home resets.${walkable ? ' In the undercity use W A S D to move, Shift to hurry, R and F for height, and arrow keys to look around.' : ''}" tabindex="0"></canvas>
 <div id="shade"></div><nav id="pins" aria-label="Map locations"></nav>
 <header>
   <button id="brand" aria-label="Reset camera"><img src="${pack?.sun || '/sun.svg'}" alt="" width="58" height="58"><span>${e(brand)}<small>${e(w.title)}</small></span></button>
   <div class="tools">
     <button id="search" class="glass" aria-label="Search places">${navIcon('search')}<span>Search places</span><kbd>/</kbd></button>
     <button id="browse" class="glass" aria-label="Atlas index">${icon('book')}<span>Atlas index</span></button>
   </div>
 </header>
 <aside id="panel" class="glass" aria-label="Atlas details" hidden>
   <div class="panel-top">${button('previous', 'Back', 'back')}<span id="section"></span>${button('share', 'Copy place link', 'link')}${button('close', 'Close panel', 'close')}</div>
   <div id="contents"></div>
 </aside>
 <div id="modes" role="group" aria-label="Map labels" class="glass">
   ${[
     ['region', 'Regions'],
     ['city', 'Cities'],
     ['landmark', 'Landmarks'],
   ]
     .map(
       ([key, title]) =>
         `<button data-mode="${key}" aria-label="${title}" aria-pressed="${key === 'region'}">${navIcon(key)}<span>${title}</span></button>`,
     )
     .join('')}
 </div>
 <div id="controls" role="group" aria-label="Camera controls">
   <button id="north" aria-label="Reset map orientation">${compass()}</button>
   <div class="glass">${w.survey ? '<button id="quality" type="button" aria-label="4K rendering" aria-pressed="false"><span>4K</span></button>' : ''}${button('plus', 'Zoom in', 'plus')}${button('minus', 'Zoom out', 'minus')}${button('reset', 'Reset view', 'reset')}</div>
   <div class="glass">${button('labels', 'Toggle labels', 'eye')}${button('tilt', 'Change perspective', 'layers')}</div>
 </div>
 <div id="visiting" class="glass" hidden></div>
 <footer id="foot">${button('about', 'Unofficial fan project', 'info', true)}<i></i>${source(w)}</footer>
 <div id="message" role="status">Loading ${e(w.title)}…</div>`
  if (w.survey?.continent) {
    root.classList.add('continents')
    const entry = w.districts[0]
    const destination = w.places.find((p) => p.id === entry.id)!
    root.insertAdjacentHTML(
      'afterbegin',
      `<section id="cover" aria-label="World atlas" hidden><div class="masthead">
    <strong>${e(brand)}</strong>
    <h1>${e(w.title)}</h1>
    <svg viewBox="0 0 600 30" aria-hidden="true"><path stroke="currentColor" fill="none" stroke-width="1.5" d="M1 2H270L279 11H288L300 24L312 11H321L330 2H599M30 6H265L273 14H285L300 29L315 14H327L335 6H570M280 2L300 20L320 2Z"/><path fill="currentColor" d="M292 2L300 11L308 2Z"/></svg>
    </div><div class="entry-actions"><button id="begin">World map</button><button data-enter="${entry.id}" class="feature-link">Explore ${e(destination.name)}</button></div></section>`,
    )
    const cover = get('#cover')
    const dismiss = () => {
      cover.hidden = true
      root.classList.remove('opening')
    }
    const enter = currentURL().pathname === '/' && !currentURL().search
    if (enter) {
      root.classList.add('opening')
      cover.hidden = false
    }
    root.addEventListener(
      'pointerdown',
      (e) => {
        if (!(e.target as Element).closest('.entry-actions')) dismiss()
      },
      true,
    )
    root.addEventListener('click', dismiss, true)
    window.addEventListener(
      'keydown',
      (e) => {
        if (
          [
            'Escape',
            'ArrowDown',
            'ArrowUp',
            'ArrowLeft',
            'ArrowRight',
            '-',
            '+',
            '=',
            'Home',
            '/',
          ].includes(e.key)
        )
          dismiss()
      },
      true,
    )
    window.addEventListener('wheel', dismiss, { passive: true, capture: true })
  }
  const reading = get('#reading')
  const canvas = get<HTMLCanvasElement>('#view')
  const panel = get('#panel'),
    contents = get('#contents'),
    labels = get('#pins'),
    visit = get('#visiting')
  const pins = makePins(labels, w)
  let viewer: Viewer | undefined,
    selected: Place | undefined,
    district: District | undefined,
    mode = 'region',
    labelsVisible = true
  let deferred: { p: Place; view?: string } | undefined
  let panelFrame = 0
  let loading = false
  let timer: number,
    previous = 'home',
    state = 'home',
    lastIndex = '',
    lastGroup = ''
  function notify(text = '') {
    clearTimeout(timer)
    get('#message').textContent = text
    timer = window.setTimeout(() => (get('#message').textContent = ''), 3500)
  }
  function cancel() {
    cancelAnimationFrame(panelFrame)
    viewer?.cancel()
    if (loading) notify()
    loading = false
  }
  function show(kind: string, title: string, html: string) {
    cancel()
    if (kind !== 'place') viewer?.draw()
    previous = state
    state = kind
    panel.hidden = false
    get('#section').textContent = title
    get('#share').hidden = kind !== 'place'
    get('#previous').hidden = kind !== 'place' || (previous !== 'index' && !selected?.region)
    contents.innerHTML = html
    contents.scrollTop = 0
    panel.dataset.kind = kind
    panel.classList.toggle('region-guide', !!contents.querySelector('.guide-book'))
    get('#close').innerHTML = icon(panel.classList.contains('region-guide') ? 'next' : 'close')
    get('#close').focus({ preventScroll: true })
  }
  function hide() {
    if (!panel.hidden) canvas.focus({ preventScroll: true })
    panel.hidden = true
    viewer?.draw()
    state = 'home'
  }
  function index(term = '', group = '') {
    show(
      'index',
      'Atlas index',
      `
    <label class="find">${navIcon('search')}<input type="search" aria-label="Find a place" placeholder="Search names and aliases" value="${e(term)}"></label>
    <div class="filters"><select aria-label="Type of place">${['', 'region', 'city', 'district', 'landmark', 'realm', ...(w.guide ? ['champions'] : [])].map((t) => `<option value="${t}">${t ? t[0].toUpperCase() + t.slice(1) : 'All places'}</option>`).join('')}</select><span id="count" aria-live="polite"></span></div>
    <div id="results"></div>`,
    )
    const input = get<HTMLInputElement>('.find input'),
      filter = get<HTMLSelectElement>('.filters select')
    filter.value = group
    function update() {
      lastIndex = input.value
      lastGroup = filter.value
      if (w.guide && lastGroup === 'champions') {
        const heroes = championIndex(w.guide, lastIndex)
        get('#count').textContent = heroes.count + ' of ' + w.guide.champions.length
        get('#results').innerHTML = heroes.html
        return
      }
      const results = matches(w.places, lastIndex, lastGroup)
      get('#count').textContent = results.length + ' of ' + w.places.length
      get('#results').innerHTML =
        (!lastIndex && !lastGroup
          ? w.districts
              .map(
                (d) =>
                  `<button class="primary" data-enter="${d.id}">${icon('box')} Zoom to ${e(find(d.id)!.name)} ${icon('next')}</button>`,
              )
              .join('')
          : '') +
        (results.length
          ? list(results)
          : '<p>No matching places. Try a shorter name or another type.</p>')
    }
    input.oninput = filter.onchange = update
    input.onkeydown = (ev) => {
      if (ev.key === 'Enter') get<HTMLAnchorElement>('#results a')?.click()
    }
    update()
    input.focus()
  }
  function about() {
    show(
      'about',
      'Field guide',
      `<article><h1>${e(brand)}</h1>
   <p class="lead">${w.places.length} entries in ${e(w.title)}. ${w.places.filter((p) => p.point).length} have map positions. You can find every entry in the index.</p>
   <h2>Exploring</h2><p>Drag with the left mouse button to pan. Hold the right button and drag sideways to rotate or vertically to tilt at any distance. On a touchscreen, drag to orbit in a district and use two fingers to pan. Pinch, scroll or double-click to zoom. Select a name to read its story.</p>
   <p>${w.survey ? 'The 4K control keeps high resolution during camera moves. Turn it off for a lighter graphics load. ' : ''}Use arrow keys to pan, + and − to zoom, Home to reset, / to search and Escape to go back. Q and E rotate the view.</p>
   ${walkable ? '<p>In the undercity, use WASD to move, Shift to move faster and R / F to rise or descend. Look around with the arrow keys or move the mouse while walking. No mouse button is required.</p>' : ''}
   <p><a href="${e(location.pathname)}?read=1">Open the text edition ${icon('next')}</a></p>
   <h2>Credits and terms</h2>${credits(w)}</article>`,
    )
  }
  const find = (id: string) => w.places.find((p) => p.id === id)
  function chooseMode(value: string) {
    mode = value
    pins.group(value)
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode))
    toggleLabels(true)
  }
  function toggleLabels(show: boolean) {
    labelsVisible = show
    labels.hidden = !show
    get('#labels').innerHTML = icon(show ? 'eye' : 'hide')
    get('#labels').setAttribute('aria-pressed', String(show))
    viewer?.draw()
  }
  async function navigate(p?: Place, inside = false, push = true, view?: string) {
    cancel()
    if (inside && !viewer) {
      deferred = p ? { p, view } : undefined
      notify('Loading the map…')
      return
    }
    const next = inside ? w.districts.find((d) => d.id === p?.id) : undefined
    if (next || district) {
      if (next) {
        loading = true
        notify()
      }
      try {
        if (!(await viewer?.setDistrict(next))) return
      } catch {
        if (loading) {
          loading = false
          notify('District unavailable. You can still read this entry.')
          if (!push && p) navigateTo(route(p))
          await navigate(p, false, push)
        }
        return
      }
      loading = false
      notify()
    }
    selected = p
    district = next
    const url =
      (p ? route(p) : '/') +
      (district ? '?visit=1' + (view ? '&view=' + encodeURIComponent(view) : '') : '')
    if (push && url !== currentURL().pathname + currentURL().search) navigateTo(url, true)
    document.title = (p ? p.name + ' · ' : '') + w.title + ' · ' + brand
    root.classList.toggle('district', !!district)
    visit.hidden = !district
    pins.select(p?.id || '', district)
    if (district && p) {
      hide()
      views(district, p)
    } else if (p) {
      const guide = w.guide && regionalArticle(w, p, w.guide)
      show('place', guide ? p.name : 'Place guide', guide || article(w, p))
      // Start the panel's image requests and give it a paint before an
      // expensive map flight. A second selection cancels the queued focus.
      if (viewer) {
        const focus = () => {
          if (p.point) viewer?.focus(p.point, p.kind === 'region' ? 2.5 : 5.2)
          else viewer?.draw()
        }
        if (guide) panelFrame = requestAnimationFrame(focus)
        else focus()
      }
    } else {
      hide()
      viewer?.reset()
    }
  }

  function views(district: District, p: Place) {
    visit.innerHTML = `${button('left', 'Rotate left', 'left')}<label for="stop">Viewpoint</label><select id="stop" aria-label="District viewpoint"><option value="">${e(p.name)}</option>${district.stops.map((s, i) => `<option value="${i}">${e(s.name)}</option>`).join('')}</select>${button('right', 'Rotate right', 'right')}`

    visit.dataset.camera = ''
    const select = get<HTMLSelectElement>('#stop')
    // A shared regional pin can have several elevations. Keep the adjoining
    // district in the same selector as the local cameras.
    const neighbors = w.survey
      ? w.districts.flatMap((d) => {
          const q = find(d.id)
          return q?.point &&
            p.point &&
            q.id !== p.id &&
            q.point[0] === p.point[0] &&
            q.point[1] === p.point[1]
            ? [q]
            : []
        })
      : []
    if (neighbors.length) {
      const links = document.createElement('optgroup')
      links.label = 'Connected districts'
      for (const q of neighbors) links.append(new Option(q.name, 'district:' + q.id))
      select.append(links)
    }
    const names = district.stops.map((s) => viewpointName(s.name))
    const showStop = (i: number) => {
      visit.dataset.camera = district.stops[i].dock || 'left'
      select.value = String(i)
      const [x, y, z] = district.stops[i].point
      viewer?.focus([x, y], 2.65, z)
    }
    const here = currentURL()
    const slug = here.searchParams.get('view') ?? ''
    const requested = names.includes(slug)
      ? names.indexOf(slug)
      : district.stops.findIndex((s) => s.previousSlug === slug)
    if (requested >= 0 && names[requested] !== slug && here.pathname === route(p)) {
      here.searchParams.set('view', names[requested])
      navigateTo(here.pathname + here.search)
    }
    if (w.survey && requested >= 0 && here.pathname === route(p)) showStop(requested)
    select.onchange = () => {
      if (select.value.startsWith('district:')) {
        const next = neighbors.find((q) => 'district:' + q.id === select.value)
        if (next) void navigate(next, true)
        return
      }
      const i = select.value === '' ? -1 : Number(select.value)
      if (i < 0) {
        visit.dataset.camera = ''
        void viewer?.setDistrict(district)
      } else {
        showStop(i)
        if (district.hollow) canvas.focus({ preventScroll: true })
      }
      if (w.survey)
        navigateTo(route(p) + '?visit=1' + (i < 0 ? '' : '&view=' + encodeURIComponent(names[i])))
    }
  }
  function syncCamera(id: string) {
    if (!w.survey || id === (district?.id || '')) return
    const site = w.districts.find((d) => d.id === id)
    const p = find(id)
    district = site
    selected = p
    pins.select(id, site)
    hide()
    visit.hidden = !site
    root.classList.toggle('district', !!site)
    if (site && p) views(site, p)
    navigateTo(p ? route(p) + '?visit=1' : '/')
    document.title = (p ? p.name + ' · ' : '') + w.title + ' · ' + brand
  }
  function follow() {
    return navigate(
      find(currentURL().pathname.split('/')[2]),
      currentURL().searchParams.has('visit'),
      false,
    )
  }
  function close() {
    cancel()
    if (state === 'home' && w.survey) {
      viewer?.reset()
      return
    }
    if (state === 'place' || (state === 'home' && district))
      void navigate(district ? selected : undefined)
    else if (selected && !district) void navigate(selected)
    else hide()
  }
  function reset() {
    const stop = get<HTMLSelectElement>('#stop')
    if (stop) stop.value = ''
    viewer?.reset()
  }
  const actions: Record<string, () => void> = {
    begin: () => canvas.focus({ preventScroll: true }),
    brand: () => {
      chooseMode('region')
      void navigate()
    },
    browse: () => (state === 'index' ? close() : index()),
    search: () => index(),
    about,
    close,

    previous: () =>
      previous === 'index' ? index(lastIndex, lastGroup) : navigate(find(selected?.region || '')),
    plus: () => viewer?.zoom(1.48),
    minus: () => viewer?.zoom(1 / 1.48),
    reset,
    north: reset,
    tilt: () => viewer?.turn(0),
    labels: () => toggleLabels(!labelsVisible),
    left: () => viewer?.turn(-0.48),
    right: () => viewer?.turn(0.48),
    share: async () => {
      try {
        await navigator.clipboard.writeText(location.href)
        notify('Link copied')
      } catch {
        window.prompt('Copy place link', location.href)
      }
    },
  }
  root.onclick = (ev) => {
    const el = (ev.target as Element).closest<HTMLElement>('a,button')
    if (!el) return
    if (
      pack &&
      el instanceof HTMLAnchorElement &&
      (el.pathname === '/credits.txt' || el.search === '?read=1')
    ) {
      ev.preventDefault()
      reading.hidden = false
      root.hidden = true
      const section =
        el.pathname === '/credits.txt' ? 'credits' : selected ? 'entry-' + selected.id : 'index'
      document.getElementById(section)?.scrollIntoView()
      return
    }
    if (
      el instanceof HTMLAnchorElement &&
      el.pathname.startsWith('/places/') &&
      el.origin === location.origin &&
      !el.search &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.shiftKey
    ) {
      ev.preventDefault()
      void navigate(find(el.pathname.split('/')[2]))
    } else if (el.dataset.chapter !== undefined && w.guide && selected)
      openChapter(w, w.guide.regions[selected.id], Number(el.dataset.chapter), el)
    else if (el.dataset.mode) chooseMode(el.dataset.mode)
    else if (el.dataset.enter) void navigate(find(el.dataset.enter), true, true, el.dataset.view)
    else actions[el.id]?.()
  }
  if (pack)
    reading.querySelector('nav a')?.addEventListener('click', (ev) => {
      ev.preventDefault()
      reading.hidden = true
      root.hidden = false
      viewer?.draw()
    })
  window.onpopstate = follow
  window.onkeydown = (ev) => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey) return
    if (ev.key === 'Escape') {
      close()
      return
    }
    if (ev.target instanceof Element && ev.target.matches('input,select,textarea')) return
    if (ev.key === '/') {
      ev.preventDefault()
      index()
      return
    }
    if (!panel.hidden && ev.target instanceof Node && panel.contains(ev.target)) return
    const keys: Record<string, () => void> = {
      '+': actions.plus,
      '=': actions.plus,
      '-': actions.minus,
      Home: actions.reset,
      ArrowLeft: () => viewer?.shift(74, 0),
      ArrowRight: () => viewer?.shift(-74, 0),
      ArrowUp: () => viewer?.shift(0, 74),
      ArrowDown: () => viewer?.shift(0, -74),
    }
    if (district || w.survey) {
      keys.q = actions.left
      keys.e = actions.right
    }
    if (keys[ev.key]) {
      ev.preventDefault()
      keys[ev.key]()
    }
  }
  toggleLabels(true)
  reading.hidden = true
  root.hidden = false
  // A direct reading link can display its panel while the terrain loads.
  const earlyGuide =
    !currentURL().searchParams.has('visit') && !!w.guide?.regions[currentURL().pathname.split('/')[2]]
  if (earlyGuide) await follow()
  try {
    viewer = await (await viewerModule).makeView(canvas, w, pins.overlay, notify, syncCamera)
    if (get('#message').textContent?.startsWith('Loading ')) notify()
    root.classList.add('loaded')
    if (deferred) await navigate(deferred.p, true, true, deferred.view)
    else if (selected && state === 'place') {
      if (selected.point) viewer.focus(selected.point, selected.kind === 'region' ? 2.5 : 5.2)
    } else if (!earlyGuide && currentURL().pathname !== '/') await follow()
    if (warm) requestAnimationFrame(warm)
  } catch (err) {
    console.error(err)
    root.hidden = true
    reading.hidden = false
    window.onkeydown = null
    window.onpopstate = null
    reading.insertAdjacentHTML(
      'afterbegin',
      '<p role="status">3D view unavailable. Browse the text edition below.</p>',
    )
  }
}
start().catch(console.error)
