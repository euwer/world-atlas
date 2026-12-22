import * as T from 'three'
import { makeGlaze } from './glaze.ts'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { paintLand, ocean } from './materials.ts'
import { home, scale, pan, zoomAt, constrain, ease } from './camera.ts'
import type { View } from './camera.ts'
import type { World, District, Point } from './schema.ts'

export type Overlay = (
  project: (x: number, y: number, z?: number) => Point,
  zoom: number,
  yaw: number,
) => void

export async function makeView(
  canvas: HTMLCanvasElement,
  w: World & { extras: string[]; pigment?: boolean },
  overlay: Overlay,
  warn: (s: string) => void,
  onFocus: (id: string) => void = () => {},
) {
  if (window.atlasPack) {
    const assets = window.atlasPack.assets
    T.DefaultLoadingManager.setURLModifier((url) => assets[url] || url)
  }
  if (w.survey) return (await import('./survey.ts')).makeSurvey(canvas, w, overlay, warn, onFocus)
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const small = matchMedia('(max-width: 720px)')
  const gl = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'low-power',
  })
  gl.shadowMap.enabled = true
  gl.shadowMap.type = T.PCFShadowMap
  gl.shadowMap.autoUpdate = false
  const scene = new T.Scene()
  const renderStudy = makeGlaze(gl)
  const perspective = new T.PerspectiveCamera(40, 1, 0.35, 1400)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 1200)
  const sun = new T.DirectionalLight(0xffefd4, 2.7)
  sun.position.set(-100, 160, -80)
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, {
    left: -108,
    right: 108,
    top: 104,
    bottom: -104,
    near: 1,
    far: 420,
  })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.normalBias = 0.09
  sun.shadow.bias = -0.0002
  sun.shadow.intensity = 0.68
  scene.add(sun, new T.HemisphereLight(0xfff8ec, 0x849fbd, 1.9))
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const asset = async (name: string) => (await loader.loadAsync('/assets/' + name + '.glb')).scene
  const [field, low, pigment] = await Promise.all([
    new T.TextureLoader().loadAsync('/assets/field.png'),
    asset('relief'),
    w.pigment ? new T.TextureLoader().loadAsync('/assets/pigment.webp').catch(() => null) : null,
  ])
  const map = new T.Group()
  if (pigment) pigment.anisotropy = 4
  paintLand(low, field, pigment)
  map.add(low, ocean(field))
  scene.add(map)
  scene.background = new T.Color('#102e3d')
  let district: District | undefined, model: T.Group | undefined, detail: T.Group | undefined
  function initial() {
    const origin = home(w)
    if (innerWidth < innerHeight * 0.86) {
      origin.zoom = Math.min(2.36, (innerHeight / innerWidth) * 1.14)
      origin.x = w.center[0] - w.width * 0.07
      origin.tilt = 1.27
    }
    return origin
  }
  let target = initial(),
    view = { ...target }
  let frame = 0,
    last = 0,
    base = 1,
    width = 0,
    height = 0
  // Panning an orthographic camera with fixed orientation translates every
  // point equally. Keep a margin around the live WebGL viewport so short pans
  // can be composited without submitting the full terrain for every frame.
  let margin = 0
  let painted: View | undefined
  const pending = new Set<string>()
  const extras = new Map<string, T.Group>()
  function stream(name: string) {
    if (pending.has(name)) return
    pending.add(name)
    asset(name)
      .then((g) => {
        if (name === 'detail') {
          detail = g
          paintLand(g, field, pigment)
        } else {
          g.traverse((o) => {
            if (o instanceof T.Mesh) {
              o.castShadow = o.receiveShadow = true
              const surface = o.material as T.MeshStandardMaterial
              surface.color.multiplyScalar(0.62)
            }
          })
          extras.set(name, g)
        }
        map.add(g)
        if (!district) {
          painted = undefined
          gl.shadowMap.needsUpdate = true
          draw()
        }
      })
      .catch(() => {
        pending.delete(name)
        warn('Extra detail unavailable. The overview is still usable.')
      })
  }
  function project(x: number, y: number, z = 0): Point {
    const p = new T.Vector3(x, z, -y).project(camera)
    return [((p.x + 1) * width) / 2, ((1 - p.y) * height) / 2]
  }
  function resize() {
    width = canvas.parentElement!.clientWidth
    height = canvas.parentElement!.clientHeight
    margin = district ? 0 : Math.min(96, Math.floor(width * 0.16))
    painted = undefined
    canvas.style.inset = -margin + 'px auto auto ' + -margin + 'px'
    base = scale(w, district, width, height)
    gl.setPixelRatio(Math.min(window.devicePixelRatio, small.matches ? 1.5 : 1.75))
    gl.setSize(width + margin * 2, height + margin * 2, true)
    draw()
  }
  function draw() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function render(now: number) {
    frame = 0
    const dt = last ? Math.max(1, now - last) : 16
    last = now
    const moving = ease(view, target, motion.matches || dt > 115 ? 1 : 1 - Math.exp(-dt / 61))
    const { x, y, z, zoom, yaw } = view
    const tilt = view.tilt
    const radius = 350 * Math.cos(tilt)
    canvas.parentElement!.classList.toggle('nearby', !district && zoom > (small.matches ? 3 : 1.75))
    camera.position.set(
      x + Math.sin(yaw) * radius,
      z + 350 * Math.sin(tilt),
      -y + Math.cos(yaw) * radius,
    )
    camera.lookAt(x, z, -y)
    camera.left = -width / (2 * zoom * base)
    camera.right = -camera.left
    camera.top = height / (2 * zoom * base)
    camera.bottom = -camera.top
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    if (!district) {
      const close = zoom > (small.matches ? 3.4 : 1.55)
      if (target.zoom > 1.55 && !small.matches) stream('detail')
      if (detail) {
        if (detail.visible !== close) painted = undefined
        detail.visible = close
        low.visible = !detail.visible
      }
      for (const name of w.extras) {
        const show = zoom > (name === 'landmarks' ? 1.38 : small.matches ? 5 : 4.5)
        if (show) stream(name)
        const g = extras.get(name)
        if (g) {
          if (g.visible !== show) {
            painted = undefined
            gl.shadowMap.needsUpdate = true
          }
          g.visible = show
        }
      }
    }
    const shadows = !!district || Array.from(extras.values()).some((g) => g.visible)
    if (shadows !== sun.castShadow) {
      sun.castShadow = shadows
      gl.shadowMap.needsUpdate = true
    }
    // Use the visible frustum for DOM labels and include the margin only
    // while issuing the 3D draw. Repaint on zoom, asset or angle changes.
    overlay(project, zoom, yaw)
    const dx = painted ? (painted.x - x) * base * zoom : 0
    const dy = painted ? (y - painted.y) * base * zoom * Math.sin(tilt) : 0
    if (
      !district &&
      painted &&
      painted.zoom === zoom &&
      painted.yaw === yaw &&
      yaw === 0 &&
      painted.tilt === tilt &&
      Math.max(Math.abs(dx), Math.abs(dy)) <= margin
    ) {
      canvas.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)'
    } else {
      canvas.style.transform = 'none'
      const pad = margin / (zoom * base)
      camera.left -= pad
      camera.right += pad
      camera.top += pad
      camera.bottom -= pad
      camera.updateProjectionMatrix()
      if (district?.canal) {
        perspective.aspect = width / height
        perspective.fov = height > width ? 56 : 42
        const range = 120 / zoom
        const radius = range * Math.cos(tilt)
        perspective.position.set(
          x + Math.sin(yaw) * radius,
          z + range * Math.sin(tilt),
          -y + Math.cos(yaw) * radius,
        )
        perspective.lookAt(x, z, -y)
        perspective.updateProjectionMatrix()
        renderStudy(scene, perspective)
      } else gl.render(scene, camera)
      painted = { ...view, tilt }
    }
    canvas.dataset.rendered = 'true'
    canvas.dataset.moving = String(moving)
    canvas.dataset.zoom = zoom.toFixed(2)
    canvas.dataset.loaded = [...extras.keys(), ...(detail ? ['detail'] : [])].join(',')
    if (moving) draw()
    else last = 0
  }
  function move(instant = false) {
    constrain(target, !!district)
    if (district?.canal) {
      target.tilt = Math.min(1.05, Math.max(0.115, target.tilt))
      target.x = Math.min(52, Math.max(-52, target.x))
      target.y = Math.min(46, Math.max(-50, target.y))
    }
    if (instant) Object.assign(view, target)
    draw()
  }
  function zoom(factor: number, x = 0, y = 0, instant = false) {
    zoomAt(target, factor, x, y, base, district ? 7 : 18)
    move(instant)
  }
  function reset() {
    target = home(w, district)
    move()
  }
  function focus([x, y]: Point, zoomLevel: number, z = 0) {
    target = { ...home(w, district), x, y, z, zoom: zoomLevel }
    if (district?.canal) {
      target.tilt = 0.38
      target.yaw = x > 0 ? -0.28 : 0.26
    }
    // Keep the focused point clear of the article sheet.
    if (!district)
      pan(
        target,
        small.matches ? 0 : -Math.min(196, width * 0.14),
        small.matches ? -height * 0.17 : 0,
        base * target.zoom,
      )
    move()
  }
  let request = 0
  const cache = new Map<string, T.Group>()
  const horizon = new T.Mesh(
    new T.PlaneGeometry(1200, 1200),
    new T.MeshStandardMaterial({ roughness: 0.5 }),
  )
  horizon.rotation.x = -Math.PI / 2
  horizon.visible = false
  scene.add(horizon)
  async function setDistrict(d?: District) {
    const ticket = ++request
    let next: T.Group | undefined
    if (d) {
      try {
        next = cache.get(d.id)
        if (!next) {
          const loaded = await asset(d.id)
          next = loaded
          cache.set(d.id, next)
        }
      } catch (error) {
        if (ticket !== request) return false
        throw error
      }
      if (ticket !== request) return false
    }
    horizon.visible = !!d?.water
    if (d?.water) {
      horizon.position.y = d.water.level
      horizon.material.color.set(d.water.color)
    }
    if (model) scene.remove(model)
    model = next
    sun.castShadow = !!model
    if (d?.canal) sun.position.set(-138, 170, -126)
    else sun.position.set(-100, 160, -80)
    if (model) {
      model.traverse((o) => {
        if (!d?.canal && o instanceof T.Mesh) o.castShadow = o.receiveShadow = true
      })
      scene.add(model)
      gl.shadowMap.needsUpdate = true
    }
    district = d
    map.visible = !d
    target = home(w, d)
    view = { ...target }
    resize()
    return true
  }
  function turn(angle: number) {
    if (angle) target.yaw += angle
    else target.tilt = target.tilt > 1.3 ? 1.1 : 1.56
    move()
  }
  function shift(dx: number, dy: number) {
    pan(target, dx, dy, base * target.zoom)
    move()
  }
  const pointers = new Map<number, Point>()
  function gesture() {
    const [a, b] = Array.from(pointers.values())
    if (!b) return { x: a[0], y: a[1], distance: 1 }
    return {
      x: (a[0] + b[0]) / 2,
      y: (a[1] + b[1]) / 2,
      distance: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
    }
  }
  const pinLayer = document.getElementById('pins')!
  let dragged = 0
  function down(e: PointerEvent) {
    if (pointers.size >= 2) return
    const pin = (e.target as Element).closest<HTMLElement>('.pin')
    if (!pin) canvas.focus({ preventScroll: true })
    if (!pointers.size) dragged = 0
    else dragged = 10
    ;(pin || canvas).setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  }
  function drag(e: PointerEvent) {
    if (!pointers.has(e.pointerId)) return
    const a = gesture()
    pointers.set(e.pointerId, [e.clientX, e.clientY])
    const b = gesture()
    dragged += Math.hypot(b.x - a.x, b.y - a.y)
    if (pointers.size === 2) zoom(b.distance / a.distance, b.x - width / 2, b.y - height / 2, true)
    if (
      pointers.size === 1 &&
      (e.buttons & 2 || (district && e.pointerType === 'touch' && !e.shiftKey))
    ) {
      target.yaw -= (b.x - a.x) * 0.008
      target.tilt += (b.y - a.y) * 0.006
    } else pan(target, b.x - a.x, b.y - a.y, base * target.zoom)
    move(true)
  }
  pinLayer.addEventListener(
    'click',
    (e) => {
      if (dragged > 6 && e.detail) {
        e.stopPropagation()
        e.preventDefault()
      }
    },
    true,
  )
  for (const surface of [canvas, pinLayer]) {
    surface.oncontextmenu = (e) => e.preventDefault()
    surface.onpointerdown = down
    surface.onpointermove = drag
    surface.onlostpointercapture =
      surface.onpointerup =
      surface.onpointercancel =
        (e) => {
          if (pointers.delete(e.pointerId)) draw()
        }
    surface.onwheel = (e) => {
      e.preventDefault()
      zoom(
        Math.exp(-Math.max(-1, Math.min(1, e.deltaY * (e.deltaMode ? 0.04 : 0.002)))),
        e.clientX - width / 2,
        e.clientY - height / 2,
      )
    }
  }
  canvas.ondblclick = (e) => zoom(1.7, e.clientX - width / 2, e.clientY - height / 2)
  canvas.addEventListener('webglcontextlost', () =>
    warn('Graphics paused. The place index and reading mode are still available.'),
  )
  canvas.addEventListener('webglcontextrestored', () => {
    painted = undefined
    gl.shadowMap.needsUpdate = true
    draw()
  })
  new ResizeObserver(resize).observe(canvas.parentElement!)
  resize()
  return {
    reset,
    zoom,
    focus,
    setDistrict,
    shift,
    turn,
    draw,
    cancel: () => {
      request++
    },
  }
}
export type Viewer = Awaited<ReturnType<typeof makeView>>
