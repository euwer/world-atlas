import type { World, Place, District } from './schema.ts'
import type { Overlay } from './viewer.ts'
import { escape as e, route } from './content.ts'
import { icon } from './icons.ts'

type Caption = { a: HTMLAnchorElement; x: number; y: number; half: number; side: boolean }

// On a narrow map reserve all the interactive seals first. Find a free
// side for each caption without moving the geographic point it belongs to.
function arrangeCaptions(pins: Caption[], width: number, height: number) {
  const regions = pins.map(({ x, y }) => [x - 13, y - 13, x + 13, y + 13])
  const textHeight = Math.max(6, Math.min(8, width * 0.015))
  for (const { a, x, y, half, side } of pins) {
    const dx = Math.min(width - half - 4, Math.max(half + 4, x)) - x
    const dy = 16 + textHeight
    const across = half + 17
    const lateral = [
      [-across, 0],
      [across, 0],
    ]
    const step = Math.min(half * 0.56, 13)
    const vertical = [
      [dx, dy],
      [dx + step, dy],
      [dx - step, dy],
      [dx, -dy],
    ]
    const candidates = side ? [...lateral, ...vertical] : [...vertical, ...lateral]
    const space = candidates.find(([u, v]) => {
      const l = x + u - half,
        r = x + u + half,
        t = y + v - textHeight,
        b = y + v + textHeight
      if (l < 1 || r > width - 1 || t < 44 || b > height - 36) return false
      if (regions.some(([left, top, right, bottom]) => l < right && r > left && t < bottom && b > top))
        return false
      regions.push([l, t, r, b])
      return true
    })
    a.classList.toggle('seal-only', !space)
    if (space) {
      a.style.setProperty('--caption-x', space[0] + 'px')
      a.style.setProperty('--caption-y', space[1] + 'px')
    }
  }
}

export function makePins(layer: HTMLElement, w: World) {
  const major = new Map(w.labels.map((m) => [m.id, m]))
  const featured = new Set(w.highlights)
  const sites = new Set(w.districts.map((d) => d.id))
  let group = 'region',
    chosen = '',
    district: District | undefined
  const byId = new Map(w.places.map((p) => [p.id, p]))
  function anchor(p: Place) {
    const m = major.get(p.id),
      a = document.createElement('a')
    a.href = route(p)
    a.draggable = false
    a.title = p.name
    a.className = m ? 'major pin' : 'minor pin'
    if (m?.side) a.classList.add('side')
    if (p.kind === 'city') a.classList.add('town')
    if (featured.has(p.id)) a.classList.add('feature')
    const crest = m?.crest
      ? `<svg viewBox="-20 -20 40 40" class="crest" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${e(m.crest)}"/></svg>`
      : icon(m?.icon || 'compass')
    if (sites.has(p.id)) a.classList.add('site')
    a.innerHTML = `<span class="seal">${m ? crest : sites.has(p.id) ? icon('box') : featured.has(p.id) ? icon('landmark') : ''}</span><span class="place-name">${e(m?.text || p.name)}</span>`
    if (m) a.setAttribute('aria-label', p.name)
    if (m?.side) {
      const neighbors = w.labels
        .filter((l) => l.side)
        .map((l) => byId.get(l.id)!)
        .filter((q) => q?.point && q.point[0] === p.point![0] && q.point[1] === p.point![1])
      if (neighbors.length === 2) {
        a.classList.add('twinned')
        if (neighbors[0] === p) {
          const caption = document.createElement('span')
          caption.className = 'pair-name'
          caption.setAttribute('aria-hidden', 'true')
          caption.textContent = neighbors.map((q) => q.name).join(' & ')
          a.append(caption)
        }
      }
    }
    const [x, y] = p.point!,
      offset = m?.offset || [0, 0]
    layer.append(a)
    return { a, p, m, x: x + offset[0], y: y + offset[1] }
  }
  const pins = [
    ...w.labels.map((m) => byId.get(m.id)!),
    ...w.places
      .filter((p) => p.point && !major.has(p.id))
      .sort((a, b) => Number(featured.has(b.id)) - Number(featured.has(a.id))),
  ].map(anchor)
  const seas = w.seas.map((s) => {
    const a = document.createElement('span')
    a.textContent = s.name
    a.className = 'sea'
    layer.append(a)
    return { a, ...s }
  })
  const overlay: Overlay = (project, zoom) => {
    const width = innerWidth,
      height = innerHeight,
      mobile = width <= 720
    const obstacles: number[][] = []
    const overview = !!w.survey?.continent && zoom < 0.058
    const compact = overview && (mobile || height <= 490)
    const captions: Caption[] = []
    const pairGap = compact ? 16 : mobile ? 19 : Math.max(22, Math.min(31, Math.round(height * 0.032)))
    layer.classList.toggle('overview', overview)
    layer.classList.toggle('compact', compact)
    layer.style.setProperty('--pair-gap', pairGap + 'px')
    layer.classList.toggle('regional', zoom > (mobile ? 3 : 1.75))
    const panel = document.getElementById('panel')!
    const sheet = panel.hidden ? null : panel.getBoundingClientRect()
    layer.classList.toggle('local', !!w.survey?.continent && zoom > 0.36)
    const selected = pins.find((pin) => pin.p.id === chosen)
    for (const pin of selected ? [selected, ...pins.filter((pin) => pin !== selected)] : pins) {
      const { a, p, x, y, m } = pin
      const active = p.id === chosen
      const atlas = !!w.survey?.continent
      const far = zoom < 0.058
      const city = zoom > 0.36
      const sidePair = !!(atlas && m?.side && !city)
      const show = atlas
        ? zoom < 2.58 &&
          (city ? sites.has(p.id) : far ? !!m : sites.has(p.id) || sidePair || !m || active)
        : w.survey
          ? zoom < 2.55 &&
            (group === 'region' ||
              (group === 'city' && p.kind === 'region') ||
              (group === 'landmark' && p.kind !== 'region'))
          : active ||
            (group === 'region'
              ? m
                ? zoom < (mobile ? 3 : 1.75)
                : zoom > (mobile ? 3 : 1.75)
              : group === 'city'
                ? ['city', 'district'].includes(p.kind)
                : group === 'landmark'
                  ? p.kind === 'landmark' || sites.has(p.id)
                  : false)
      // A paired label shares a geographic anchor. Stack its two seals
      // in screen space, even when the map has rotated through 90 degrees.
      const paired = sidePair && m?.offset?.[1]
      const offset = city && atlas ? w.districts.find((d) => d.id === p.id)?.siteOffset : undefined
      const factor = w.survey?.continent?.meters ?? 1
      const [left, top] = offset
        ? project(p.point![0] + offset[0] / factor, p.point![1] + offset[1] / factor, 0.5)
        : (atlas && !far && !m?.bounds) || paired
          ? project(...p.point!, 0.5)
          : project(x, y, 0.5)
      const tx = Math.round(left)
      const feature = featured.has(p.id)
      let ty = Math.round(top) + (feature ? Math.min(87, zoom * 13) : active && zoom > 3.1 ? 54 : 0)
      const regional = atlas ? !far : zoom > (w.survey ? 2.45 : mobile ? 3 : 1.75)
      if (active && regional && m && !atlas) {
        a.hidden = true
        continue
      }
      if (!m && !regional && group === 'region' && !active) {
        a.hidden = true
        continue
      }
      a.hidden = !!district || !show || left < 14 || left > width - 14 || top < 52 || top > height - 36
      if (a.hidden) continue
      if (!mobile && tx < 73) {
        a.hidden = true
        continue
      }
      const name = m?.text || p.name
      if (compact && m) {
        if (paired) ty -= Math.sign(paired) * pairGap
        const titleWidth = Math.max(10, Math.min(13, width * 0.026)) * 0.39 * name.length + 2
        captions.push({ a, x: tx, y: ty, half: titleWidth, side: !!paired })
        a.inert =
          !!sheet && tx >= sheet.left && ty >= sheet.top && tx <= sheet.right && ty <= sheet.bottom
        a.classList.toggle('active', active)
        a.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0) translate(-50%,-50%)'
        continue
      }
      const half = m?.side ? 25 : (m ? (mobile ? 4.7 : width < 981 ? 5 : 6) : 3.8) * name.length + 4
      if (
        !active &&
        (tx - half < 1 || tx + half > width - 1 || ty < 74 || ty > height - (mobile ? 106 : 57))
      ) {
        a.hidden = true
        continue
      }
      if (paired) ty -= Math.sign(paired) * pairGap
      else if ((!atlas || far) && m && pin.m?.offset?.[1]) {
        const center = project(x, p.point![1], 0.5)[1]
        const offset = pin.m.offset[1]
        const padding = mobile ? 15 : 19
        if (Math.abs(ty - center) < padding) ty = Math.round(center - Math.sign(offset) * padding)
      }
      if (!active && mobile && tx + half > width - 45 && ty > height - 220) {
        a.hidden = true
        continue
      }
      const box =
        !m && !feature
          ? [tx - 10, ty - 13, tx + 2 * half + 25, ty + 13]
          : feature
            ? [tx - half, ty - 27, tx + half, ty + 33]
            : [
                tx - half,
                ty - (m?.side ? (mobile ? 16 : 21) : m ? (mobile ? 24 : 32) : 12),
                tx + half,
                ty + (m?.side ? (mobile ? 16 : 21) : m ? (mobile ? 25 : 34) : 12),
              ]
      if (!active && !m && (box[0] < 0 || box[2] > width - 4)) {
        a.hidden = true
        continue
      }
      const collide = obstacles.some(
        ([l, t, r, b]) => box[0] < r && box[2] > l && box[1] < b && box[3] > t,
      )
      if (collide && !active) {
        a.hidden = true
        continue
      }
      a.inert =
        !!sheet &&
        box[0] < sheet.right &&
        box[2] > sheet.left &&
        box[1] < sheet.bottom &&
        box[3] > sheet.top
      obstacles.push(box)
      a.classList.toggle('active', active)
      a.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0) translate(-50%,-50%)'
    }
    if (compact) arrangeCaptions(captions, width, height)
    for (const sea of seas) {
      const [x, y] = project(...sea.point)
      sea.a.hidden = !!district || group !== 'region' || zoom > 1.8 || mobile
      sea.a.style.transform =
        'translate(' + x + 'px,' + y + 'px) translate(-50%,-50%) rotate(' + sea.angle + 'deg)'
    }
  }
  return {
    overlay,
    select(id: string, d?: District) {
      chosen = id
      district = d
    },
    group(value: string) {
      group = value
    },
  }
}
