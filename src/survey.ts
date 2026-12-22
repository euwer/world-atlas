import * as T from 'three'
import { cameraObstacles } from './obstacles.ts'
import { walkingKeys, walkStep, walkRange, isWalkKey, lookFromEye } from './walk.ts'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { createTraffic, flightPose, type TrafficPath } from './traffic.ts'
import {
  createBasin,
  createVents,
  paintArchitecture,
  artSheet,
  finishSheet,
  tideClock,
} from './atmosphere.ts'
import { makeBackdrop } from './backdrop.ts'
import { makeGlaze } from './glaze.ts'
import { paintLand } from './materials.ts'
import { decodeQueue, modelStore, modelURL, warmModels } from './model-stream.ts'
import {
  byRank,
  entranceLayers,
  layerBounds,
  rankLayer,
  refinementQueue,
  requestedView,
  type ModelLods,
} from './refinement.ts'
import { splitTerrain } from './terrain-tiles.ts'
import { applyDolly, focusTerrain, pickDolly, samePick, wheelFactor, type Dolly } from './dolly.ts'
import { clamp, minimumPitch, streetReach, roofHeight, surveyDensity, passageAt } from './camera.ts'
import type { World, Point, District } from './schema.ts'
import type { Overlay } from './viewer.ts'

type Orbit = { x: number; y: number; z: number; zoom: number; tilt: number; yaw: number }
const smooth = T.MathUtils.smoothstep
const mix = T.MathUtils.lerp

// A survey is one continuous metric space. The surface grid is authored in
// map units and the architecture in metres. Convert once, at the root nodes.
export async function makeSurvey(
  canvas: HTMLCanvasElement,
  w: World & {
    extras: string[]
    finishes?: boolean
    biomes?: boolean
    modelLods?: ModelLods
    modelRevisions?: Record<string, string>
    surveyTextures?: Record<string, string>
  },
  overlay: Overlay,
  warn: (s: string) => void,
  onFocus: (id: string) => void,
) {
  const { meters, range } = w.survey!
  const atlas = w.survey!.continent
  const factor = atlas?.meters || meters
  const [offsetX, offsetY] = atlas?.origin || [0, 0]
  const east = (x: number) => (x - offsetX) * factor
  const north = (y: number) => (y - offsetY) * factor
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const scene = new T.Scene()
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    alpha: false,
  })
  const context = renderer.getContext()
  const debug = context.getExtension('WEBGL_debug_renderer_info')
  const device = context.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER)
  const software = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i.test(device)
  const constrained = matchMedia('(pointer:coarse)').matches
  const quality = document.getElementById('quality')
  let ultra = !software && !constrained && renderer.capabilities.maxTextureSize >= 4096
  try {
    const saved = localStorage.getItem('atlas.render.4k')
    if (saved !== null) ultra = saved === 'on'
  } catch {
    /* Storage is optional in local review files. */
  }
  const glaze = makeGlaze(renderer)
  const camera = new T.PerspectiveCamera(42, 1, 0.35, 12000)
  const aim = new T.Vector3()
  const corridor = new T.Box3()
  let dolly: Dolly | undefined
  let walkPose: Dolly | undefined
  const walking = walkingKeys()
  const obstacles = cameraObstacles()
  const previousEye = new T.Vector3()
  const fromStep = new T.Vector3()
  let previousStreet: Site | undefined
  let chartPick: Dolly | undefined
  // Several trackpad or pinch events can land before the next image.
  // Sample the depth attachment at most once per displayed frame.
  let sampled = false
  let depth: number | undefined
  function depthAt(x: number, y: number) {
    if (!sampled) {
      depth = glaze.depthAt(x, y)
      sampled = true
    }
    return depth
  }
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const decodes = decodeQueue()
  const asset = modelStore(async (id, priority) => {
    if (window.atlasPack) return (await loader.loadAsync(modelURL(id))).scene
    const response = await fetch(modelURL(id, w.modelRevisions), { priority })
    if (!response.ok) throw Object.assign(Error('Could not load ' + id), { status: response.status })
    const bytes = await response.arrayBuffer()
    if (previews.has(id)) await decodes.wait()
    return (await loader.parseAsync(bytes, '/assets/')).scene
  })
  const sun = new T.DirectionalLight(0xffece1, 2.4)
  sun.position.set(-588, 476, -175)
  Object.assign(sun.shadow.camera, {
    left: -370,
    right: 370,
    top: 370,
    bottom: -370,
    near: 1,
    far: 1700,
  })
  sun.shadow.camera.updateProjectionMatrix()
  const shadowSize =
    software || constrained ? 2048 : Math.min(4096, renderer.capabilities.maxTextureSize)
  sun.shadow.mapSize.set(shadowSize, shadowSize)
  sun.shadow.bias = -0.00015
  sun.shadow.normalBias = 0.112
  sun.shadow.intensity = 0.78
  sun.castShadow = true
  renderer.shadowMap.enabled = true
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.type = T.PCFShadowMap
  scene.add(sun, sun.target, new T.HemisphereLight(0xfffaea, 0x8995bc, 1.9))
  const backdrop = makeBackdrop(renderer, scene, camera)
  const canal = w.districts.find((d) => d.canal)?.canal

  const sites = w.districts.map((d) => {
    const [x, y] = w.places.find((p) => p.id === d.id)!.point!
    const [dx, dy] = d.siteOffset ?? [0, 0]
    return { d, x: east(x) + dx, y: north(y) + dy, base: d.base ?? 0 }
  })
  type Site = (typeof sites)[number]
  const getSite = (id?: string) => sites.find((t) => t.d.id === id)
  // The same district can include both an underground street and dry
  // neighborhoods outside its rim. Only constrain the eye inside the cut.
  function insideCut(s: Site | undefined, point: Orbit) {
    return (
      !!s?.d.hollow &&
      ((Math.abs(point.x - s.x) < s.d.hollow.halfSize[0] &&
        Math.abs(point.y - s.y) < s.d.hollow.halfSize[1]) ||
        !!passageAt(s.d.hollow, point.x - s.x, point.y - s.y))
    )
  }
  const fit = () => {
    const aspect = window.innerWidth / window.innerHeight
    const vertical = aspect < 1 ? 56 : 42
    const distance =
      (factor * Math.max(w.height, w.width / aspect)) / (2 * Math.tan((vertical * Math.PI) / 360))
    return atlas ? range / distance : 1
  }
  function tiltLimit(zoom: number, point = target) {
    const r = range / zoom
    const limit = atlas ? minimumPitch(r) : 0.005
    if (r <= walkRange && dolly && dolly === walkPose) return -1.32
    if (r < 82 && insideCut(bookmark ?? intent, point)) return mix(-0.78, limit, smooth(r, 34, 82))
    return limit
  }
  const home = (): Orbit => ({
    x: east(w.center[0]),
    y: north(w.center[1]),
    z: 15,
    zoom: fit(),
    tilt: atlas ? 1.515 : 1.2,
    yaw: atlas ? 0 : 0.035,
  })
  let view = home(),
    target = home()
  let tracking: TrafficPath | undefined
  let bookmark: Site | undefined
  let stopYaw = 0
  const trackedPoint = new T.Vector3()
  let flight: { from: Orbit; start: number; duration: number } | undefined
  let frame = 0,
    last = 0,
    width = 1,
    height = 1,
    ratio = 1
  let focusId = '',
    intent: Site | undefined
  let ready = false
  const pending = new Map<string, Promise<boolean>>()
  const loaded = new Set<string>()
  let shadowPending = false
  const origin = new T.Vector3()
  const pointers = new Map<number, Point>()
  let orbitPointer: number | undefined
  function project(x: number, y: number, z = 0): Point {
    const site = sites.find((a) => Math.abs(a.x - east(x)) < 1 && Math.abs(a.y - north(y)) < 1)
    const pos = origin
      .set(east(x), site ? site.base + site.d.target : z * factor, -north(y))
      .project(camera)
    if (pos.z > 1 || pos.z < -1) return [-10000, -10000]
    return [((1 + pos.x) * width) / 2, ((1 - pos.y) * height) / 2]
  }
  function resize() {
    chartPick = undefined
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (atlas && target.zoom < fit()) {
      target = home()
      view = { ...target }
      flight = undefined
    }
    camera.aspect = width / height
    camera.fov = height > width ? 56 : 42
    camera.updateProjectionMatrix()
    // Resolve subpixel rails and rigging before the browser downsamples.
    // Allocate on resize only. Neither zoom nor a pointer changes density.
    ratio = surveyDensity(
      width,
      height,
      devicePixelRatio,
      renderer.capabilities.maxTextureSize,
      software,
      constrained,
      ultra,
    )
    quality?.setAttribute('aria-pressed', String(ultra))
    canvas.dataset.quality = ultra ? '4K' : 'Auto'
    renderer.setDrawingBufferSize(width, height, ratio)
    sceneUpdate()
  }
  function draw() {
    if (ready && !frame) frame = requestAnimationFrame(render)
  }
  const lods = atlas && !window.atlasPack ? w.modelLods : undefined
  const previews = new Map<string, T.Group>()
  const idsFor = (site: Site) => [
    site.d.id,
    ...(site.d.extensions ?? []),
    ...(site.d.approach ? [site.d.approach] : []),
  ]
  const layers = sites.flatMap((site) =>
    idsFor(site).map((id) => {
      const lod = lods?.[id]
      return { id, site, bounds: lod && layerBounds(lod, site.x, site.y, site.base) }
    }),
  )
  const owners = new Map(layers.map(({ id, site }) => [id, site]))
  function releasePreview(id: string, mesh = previews.get(id)) {
    if (!mesh) return
    mesh.removeFromParent()
    mesh.traverse((node) => {
      if (!(node instanceof T.Mesh)) return
      node.geometry.dispose()
      const materials = Array.isArray(node.material) ? node.material : [node.material]
      for (const mat of materials) mat.dispose()
    })
    previews.delete(id)
    const key = lods![id].preview
    asset.release(key)
    pending.delete(key)
  }
  function model(id: string, site: Site, background = false, preview = false): Promise<boolean> {
    if (loaded.has(id) || (preview && previews.has(id))) return Promise.resolve(true)
    const key = (preview && lods?.[id]?.preview) || id
    const work = pending.get(key)
    if (work) {
      if (!background) {
        asset.promote(key)
        // A speculative request might already have failed while being
        // promoted. Demand for a missing skyline can use the original.
        if (key !== id) return work.then((ok) => ok || model(id, site))
      }
      return work
    }
    const job = asset(key, background ? 'low' : 'high')
      .then((mesh) => {
        if (key !== id && loaded.has(id)) {
          releasePreview(id, mesh)
          return true
        }
        mesh.position.set(site.x, site.base, -site.y)
        paintArchitecture(
          mesh,
          !!site.d.hollow,
          mesh.position,
          openings(site),
          site.d.hollow?.lamps?.map(([x, y, z, reach]) => new T.Vector4(x, z, -y, reach)),
        )
        if (id === site.d.id && site.d.vents?.length && !previews.has(id))
          scene.add(createVents(site.d.vents, mesh.position))
        // Add the full mesh and free the smaller one in the same frame.
        backdrop.add(mesh)
        if (site.d.hollow) obstacles.set(id, mesh)
        if (key !== id) previews.set(id, mesh)
        else {
          loaded.add(id)
          releasePreview(id)
        }
        if (view.zoom < 0.075) shadowPending = true
        else {
          renderer.shadowMap.needsUpdate = true
          draw()
        }
        return true
      })
      .catch(() => {
        pending.delete(key)
        if (!background) {
          if (key !== id) return model(id, site)
          warn(
            previews.has(id)
              ? 'Some fine details could not load. The overview remains available.'
              : 'Some buildings could not load. The map and place guide are available.',
          )
        }
        return false
      })
    pending.set(key, job)
    return job
  }
  const fillSkyline = refinementQueue((id) => model(id, owners.get(id)!, false, true))
  const refine = refinementQueue((id) => model(id, owners.get(id)!))
  const frustum = new T.Frustum()
  const transform = new T.Matrix4()
  function firstLayers(site: Site, pose: Orbit) {
    const r = range / pose.zoom
    const { x, y, z, tilt, yaw } = pose
    const center = new T.Vector3(x, z, -y)
    const aspect = (canvas.clientWidth || innerWidth) / (canvas.clientHeight || innerHeight)
    const shot = new T.PerspectiveCamera(aspect < 1 ? 56 : 42, aspect, 0.35, 12000)
    shot.position.set(
      x + Math.sin(yaw) * r * Math.cos(tilt),
      z + Math.sin(tilt) * r,
      -y + Math.cos(yaw) * r * Math.cos(tilt),
    )
    if (site.d.hollow && insideCut(site, pose)) {
      const part = passageAt(site.d.hollow, x - site.x, y - site.y)
      const ceiling = site.base + (part?.rim ?? site.d.hollow.rim) + 12
      shot.position.y += smooth(r, 34, 86) * Math.max(0, ceiling - shot.position.y)
    }
    shot.lookAt(center)
    shot.updateMatrixWorld()
    frustum.setFromProjectionMatrix(
      transform.multiplyMatrices(shot.projectionMatrix, shot.matrixWorldInverse),
    )
    const visible = layers.flatMap(({ id, site: owner, bounds }) => {
      if (owner !== site || !bounds || !frustum.intersectsBox(bounds.box)) return []
      return [{ id, rank: rankLayer(bounds, shot.position, center, true, true, r) }]
    })
    return entranceLayers(site.d.id, visible)
  }
  function plan(ids: string[]) {
    if (document.hidden) return
    fillSkyline.update(ids.filter((id) => !previews.has(id) && !loaded.has(id)))
    refine.update(ids.filter((id) => previews.has(id)))
  }
  function stopPose(
    site: Site,
    point: [number, number, number],
    camera?: [number, number, number],
  ): Orbit {
    const [x, y, z] = point
    const [radius, tilt, yaw] = camera ?? [50, 0.39, x > 0 ? -0.3 : 0.27]
    return { x: site.x + x, y: site.y + y, z: site.base + z, zoom: range / radius, tilt, yaw }
  }
  function enter(site: Site, stop?: District['stops'][number]) {
    const pose = stop ? stopPose(site, stop.point, stop.camera) : station(site)
    const ids = firstLayers(site, pose)
    const ready = Promise.all(ids.map((id) => model(id, site, false, true))).then(
      (results) => results[ids.indexOf(site.d.id)],
    )
    return { site, stop, pose, ids, ready }
  }
  function updateLayers(radius: number, district?: Site) {
    if (!lods) return
    if (radius > 4200 || document.hidden) {
      fillSkyline.update([])
      refine.update([])
      return
    }
    frustum.setFromProjectionMatrix(
      transform.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    )
    const priorities: { id: string; rank: number }[] = []
    const skyline: { id: string; rank: number }[] = []
    for (const { id, site, bounds } of layers) {
      if (!bounds || loaded.has(id)) continue
      const visible = frustum.intersectsBox(bounds.box)
      const own = district === site
      if (!previews.has(id)) {
        const distance = bounds.box.distanceToPoint(aim)
        if ((own || visible) && distance < 2250 && !pending.has(id))
          skyline.push({ id, rank: (own ? 0 : 800) + (visible ? 0 : 500) + distance })
        continue
      }
      const rank = rankLayer(bounds, camera.position, aim, visible, own, radius)
      if (Number.isFinite(rank)) priorities.push({ id, rank })
    }
    fillSkyline.update(byRank(skyline))
    refine.update(byRank(priorities))
  }
  const loadArchitecture = () => layers.map(({ id, site }) => model(id, site))
  const startURL = new URL(location.href)
  const direct = startURL.searchParams.has('visit')
    ? getSite(startURL.pathname.split('/')[2])
    : undefined
  // Only the visible previews compete with the critical terrain files.
  // Reuse the same promise when the app hands the route to setDistrict.
  let entrance = lods && direct ? enter(direct, requestedView(direct.d, startURL)) : undefined
  const deferCity = !!atlas && !window.atlasPack && (!!lods || !direct)
  const stations = deferCity ? null : loadArchitecture()
  const texture = (file: string) =>
    new T.TextureLoader().loadAsync(
      (!window.atlasPack && w.surveyTextures?.[file]) || '/assets/' + file,
    )
  const landscape = Promise.all([
    asset('relief', 'high'),
    texture('field.png'),
    texture('pigment.webp').catch(() => null),
  ])

  let upgrading = false
  let animation: ((time: number, camera: T.PerspectiveCamera) => void) | undefined
  let worldField: T.Texture | undefined
  let atlasPigment: T.Texture | null = null
  const chartFrame = new T.Vector3(offsetX, -offsetY, factor)
  let loadRegion: ((background?: boolean) => Promise<void>) | undefined
  if (atlas) {
    const optionalSheet = (enabled: boolean | undefined, file: string) =>
      enabled ? texture(file + '.webp').catch(() => null) : null
    const [far, coast, farPigment, art, finishes, biomes] = await Promise.all([
      asset('continent', 'high'),
      texture('continent-field.png'),
      texture('continent-pigment.webp'),
      texture('paint.webp'),
      optionalSheet(w.finishes, 'finish'),
      optionalSheet(w.biomes, 'biomes'),
    ])
    art.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    artSheet.value = art
    if (finishes) finishes.anisotropy = art.anisotropy
    finishSheet.value = finishes
    if (biomes) biomes.anisotropy = Math.min(4, art.anisotropy)
    worldField = coast
    atlasPigment = biomes
    const lay = (g: T.Group, tile = false) => {
      g.scale.setScalar(factor)
      g.position.set(east(0), 0, -north(0))
      if (tile) splitTerrain(g)
      paintLand(g, coast, farPigment, factor, atlas.origin, meters, biomes)
      backdrop.add(g)
    }
    lay(far)
    loaded.add('continent')
    loadRegion = async (background = false) => {
      if (upgrading) return
      upgrading = true
      await asset('continent-detail', background ? 'low' : 'auto')
        .then((g) => {
          lay(g, true)
          // Keep the full survey at every distance from now on. Frustum
          // culling discards unseen tiles without switching meshes on zoom.
          far.visible = false
          loaded.add('continent-detail')
          draw()
        })
        .catch(() => {
          if (background) upgrading = false
          else warn('Detailed relief unavailable.')
        })
    }
  }
  const [grid, field, pigment] = await landscape
  function openings(site: Site) {
    return (site.d.hollow?.passages || []).map(
      (p) => new T.Vector4(p.center[0], -p.center[1], ...p.halfSize),
    )
  }
  if (canal)
    scene.add(
      createBasin(
        canal,
        field,
        meters,
        worldField || field,
        chartFrame,
        sites.flatMap((site) =>
          site.d.hollow
            ? [
                new T.Vector4(site.x, -site.y, ...site.d.hollow.halfSize),
                ...openings(site).map((v) => {
                  v.x += site.x
                  v.y -= site.y
                  return v
                }),
              ]
            : [],
        ),
      ),
    )
  // Traffic and planting are independent of streamed architectural layers.
  async function populate() {
    const jobs: Promise<unknown>[] = lods ? [] : stations || loadArchitecture()
    if (w.traffic?.length)
      jobs.push(
        createTraffic(scene, w.traffic, asset, paintArchitecture)
          .then((run) => {
            animation = run
          })
          .catch(() => warn('Traffic unavailable. The atlas is still navigable.')),
      )
    if (w.extras.includes('groves'))
      jobs.push(
        asset('groves', 'high')
          .then((banks) => {
            banks.scale.setScalar(meters)
            paintArchitecture(banks)
            banks.traverse((part) => {
              if (part.userData.terrain === true)
                paintLand(
                  part,
                  field,
                  pigment,
                  meters,
                  undefined,
                  atlas ? meters : undefined,
                  atlasPigment,
                  fissures,
                  canal,
                  chartFrame,
                )
            })
            backdrop.add(banks)
            loaded.add('groves')
            sceneUpdate()
          })
          .catch(() => warn('Planting details unavailable.')),
      )
    await Promise.all(jobs)
    renderer.shadowMap.needsUpdate = true
    sceneUpdate()
  }
  let city: Promise<void> | undefined
  function streamCity() {
    return (city ??= populate())
  }
  if (pigment) pigment.anisotropy = 2
  const fissures = sites.flatMap((site) => {
    if (!site.d.hollow) return []
    // Include the original excavation as well as its extensions. Otherwise
    // a bare cliff behind a window can cut through all the intervening haze.
    const main = new T.Vector4(0, 0, ...site.d.hollow.halfSize)
    const origin = new T.Vector3(site.x, site.base, -site.y)
    return [main, ...openings(site)].map((span) => ({ origin, span }))
  })
  function terrain(g: T.Group, tile = false) {
    g.scale.setScalar(meters)
    if (tile) splitTerrain(g)
    paintLand(
      g,
      field,
      pigment,
      meters,
      undefined,
      atlas ? meters : undefined,
      atlasPigment,
      fissures,
      canal,
      chartFrame,
    )
    backdrop.add(g)
  }
  terrain(grid)
  loaded.add('relief')
  let detailRequested = false
  async function requestDetail(background = false) {
    if (detailRequested) return
    detailRequested = true
    await asset('detail', background ? 'low' : 'auto')
      .then((mesh) => {
        terrain(mesh, true)
        grid.visible = false
        loaded.add('detail')
        draw()
      })
      .catch(() => {
        if (background) detailRequested = false
        else warn('Using the lighter terrain mesh.')
      })
  }
  function station(site: Site): Orbit {
    const [dx, dy] = site.d.overview?.offset ?? [0, 3]
    const [radius, tilt, yaw] =
      site.d.overview?.camera ?? (site.d.canal ? [139, 0.245, 0.19] : [162, 0.074, 0.196])
    return {
      x: site.x + dx,
      y: site.y + dy,
      z: site.base + site.d.target,
      zoom: range / radius,
      tilt,
      yaw,
    }
  }
  function nearest(x: number, y: number) {
    let best = sites[0],
      distance = Infinity
    for (const s of sites) {
      const d = Math.hypot(s.x - x, s.y - y)
      if (d < distance) {
        distance = d
        best = s
      }
    }
    return { site: best, distance }
  }
  let simulation = 0,
    previousTime = 0,
    scheduled = 0
  let dirty = true
  const sceneUpdate = () => {
    dirty = true
    draw()
  }
  // Interpolate radius geometrically to keep fractional wheel steps constant
  // on screen. Interpolate horizontal travel in proportion to radius to keep
  // the destination under the pointer across large changes of scale.
  function interpolate(start: Orbit, t: number) {
    const zoom = start.zoom * Math.pow(target.zoom / start.zoom, t)
    const span = 1 - start.zoom / target.zoom
    let travel = Math.abs(span) < 1e-5 ? t : (1 - start.zoom / zoom) / span
    // Clear the rooftops first when crossing from one elevation to another.
    // Enter the new shaft only after reaching its opening.
    const across =
      flight &&
      Math.hypot(start.x - target.x, start.y - target.y) > (insideCut(intent, target) ? 39 : 110) &&
      Math.min(start.zoom, target.zoom) > 1.35
    const lift = across ? 156 * Math.sin(Math.PI * t) : 0
    if (across) travel = smooth(t, 0.205, 0.795)
    const delta = target.yaw - start.yaw
    view = {
      x: mix(start.x, target.x, travel),
      y: mix(start.y, target.y, travel),
      z: mix(start.z, target.z, t) + lift,
      tilt: mix(start.tilt, target.tilt, t),
      zoom,
      yaw: start.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * t,
    }
  }
  function stopFlight() {
    if (!flight) return
    flight = undefined
    target = { ...view }
  }
  function travelTo(next: Orbit) {
    previousStreet = undefined
    walking.clear()
    chartPick = undefined
    dolly = undefined
    target = next
    const steps = Math.abs(Math.log(target.zoom / view.zoom))
    if (!canvas.dataset.rendered || motion.matches) {
      view = { ...next }
      flight = undefined
    } else
      flight = {
        from: { ...view },
        start: performance.now(),
        duration: clamp(
          580 + 214 * steps + Math.hypot(view.x - next.x, view.y - next.y) * 3.2,
          580,
          1820,
        ),
      }
    move()
  }
  function walkSite() {
    const site = getSite(focusId)
    if (
      !site?.d.hollow ||
      flight ||
      entering ||
      tracking ||
      !ready ||
      range / Math.min(view.zoom, target.zoom) > walkRange
    )
      return
    return site
  }
  function anchorLook() {
    if (!walkSite() || (dolly && dolly === walkPose)) return
    chartPick = undefined
    dolly = walkPose = pickDolly(camera, aim, view, 0, 0, width, height, () => undefined)
  }
  function stopWalking() {
    walking.clear()
  }
  function blocksWalking(el: EventTarget | null) {
    return (
      el instanceof Element &&
      el.closest('input,textarea,select,[contenteditable],[role="textbox"],dialog')
    )
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.key === 'Escape') {
        stopWalking()
        return
      }
      const key = event.key.toLowerCase()
      if (key === 'shift') {
        if (!event.repeat && walking.active) walking.boost(true, performance.now())
        return
      }
      if (
        !isWalkKey(key) ||
        event.defaultPrevented ||
        event.isComposing ||
        blocksWalking(event.target) ||
        document.hidden ||
        !canvas.getClientRects().length ||
        document.querySelector('#panel:not([hidden]),dialog[open]') ||
        !walkSite()
      )
        return
      event.preventDefault()
      if (!event.repeat && walking.press(key, performance.now(), event.shiftKey)) {
        anchorLook()
        draw()
      }
    },
    true,
  )
  window.addEventListener(
    'keyup',
    (event) => {
      if (event.key === 'Shift') walking.boost(false, performance.now())
      else walking.release(event.key.toLowerCase(), performance.now())
    },
    true,
  )
  window.addEventListener('blur', stopWalking)
  document.addEventListener('focusin', (event) => {
    if (blocksWalking(event.target) || document.querySelector('#panel:not([hidden])')) stopWalking()
  })
  function render(now: number) {
    const start = performance.now()
    frame = 0
    const dt = last ? clamp(now - last, 1, 64) : 16
    if (!motion.matches && previousTime) simulation += clamp((now - previousTime) / 1000, 0, 1.25)
    previousTime = now
    tideClock.value = simulation
    last = now
    let moving = false
    if (tracking && view.zoom > 1.35) {
      flightPose(tracking, simulation, tracking.phase, true, trackedPoint)
      target.x = trackedPoint.x
      target.y = -trackedPoint.z
      target.z = trackedPoint.y
      if (!flight) {
        view.x = target.x
        view.y = target.y
        view.z = target.z
      }
    }
    const zone = walkSite()
    if (!zone && walking.pending) stopWalking()
    const keys = walking.pending ? walking.take(start) : undefined
    if (keys && (keys.yaw || keys.pitch)) {
      anchorLook()
      target.yaw += keys.yaw
      target.tilt = clamp(target.tilt + keys.pitch, tiltLimit(target.zoom), 1.52)
      dirty = true
    }
    const angle = target.yaw - view.yaw
    const unsettled =
      Math.abs(Math.log(view.zoom / target.zoom)) > 0.00017 ||
      Math.hypot(view.x - target.x, view.y - target.y, view.z - target.z) >
        (range / target.zoom) * 0.00012 ||
      Math.abs(target.tilt - view.tilt) > 0.00017 ||
      Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) > 0.00017
    if (flight && !motion.matches) {
      const progress = smooth(now, flight.start, flight.start + flight.duration)
      if (progress < 1) {
        interpolate(flight.from, progress)
        moving = true
      } else {
        view = { ...target }
        flight = undefined
      }
    } else if (!motion.matches && unsettled) {
      interpolate(view, 1 - Math.exp(-dt / (pointers.size || walking.active ? 39 : 94)))
      moving = true
    } else {
      view = { ...target }
      flight = undefined
    }

    if (walking.active) moving = true
    const active = moving || pointers.size > 0
    // A long flight or a burst of input can cross several bands in one frame.
    view.tilt = clamp(view.tilt, tiltLimit(view.zoom, view), 1.52)
    const { x, y, z, zoom, tilt, yaw } = view
    const r = range / zoom
    if (zoom <= 1.35) dolly = undefined
    const pickDepth = dolly ? (dolly.depth * dolly.ref.zoom) / zoom : Infinity
    camera.near = Math.max(0.035, Math.min(Math.max(0.35, r * 0.013), pickDepth * 0.2))
    if (zone) camera.near = Math.min(camera.near, 0.18)
    camera.far = Math.max(21000, r * 4.25)
    camera.updateProjectionMatrix()
    let lookHeight = z
    const horizontal = r * Math.cos(tilt)
    camera.position.set(
      x + Math.sin(yaw) * horizontal,
      z + Math.sin(tilt) * r,
      -y + Math.cos(yaw) * horizontal,
    )
    // As the eye leaves a deep cut, rise above the rim before retreating
    // across the rock wall. Keep the same target, yaw and camera throughout.
    const cellar = sites.find((s) => insideCut(s, view))
    corridor.makeEmpty()
    if (cellar?.d.hollow) {
      const part = passageAt(cellar.d.hollow, x - cellar.x, y - cellar.y)
      const cx = cellar.x + (part?.center[0] || 0),
        cy = cellar.y + (part?.center[1] || 0)
      const {
        halfSize: [w, h],
        rim,
      } = part || cellar.d.hollow
      const inner =
        1 - smooth(Math.max(Math.abs(x - cx) / w, Math.abs(y - cy) / h), part ? 0.84 : 0.56, 1)
      const floor = cellar.base
      const top = floor + rim
      const climb = smooth(r, 34, 86) * inner
      const ceiling = top + 12
      const rise = Math.max(0, ceiling - camera.position.y)
      camera.position.y += climb * rise
      const inside = inner * (1 - smooth(camera.position.y, top - 12, ceiling))
      // At walking height rotate the eye within the street. Above the
      // terraces the full orbit is available again.
      const k = smooth(Math.max(camera.position.y, z) - floor, 16, 54)
      const dx = mix(w * 0.068, w * 0.23, k),
        dy = mix(h * 0.5, h * 0.585, k)
      const side = part?.clearance[0] ?? dx
      const south = part?.clearance[1] ?? Math.max(dy, Math.min(h * 0.585, cellar.y - y + h * 0.09))
      const north = part?.clearance[1] ?? dy * 0.715
      corridor.min.set(cx - side, floor + 1.35, -cy - north)
      corridor.max.set(cx + side, part?.ceiling ? floor + part.ceiling : ceiling, -cy + south)
      const reach = streetReach(
        x - cx,
        y - cy,
        camera.position.x - x,
        -camera.position.z - y,
        r,
        side,
        south,
        north,
      )
      // Preserve the climb used to leave the opening, including on a side view.
      const constrained = mix(1, reach, inside)
      camera.position.x = x + (camera.position.x - x) * constrained
      camera.position.z = -y + (camera.position.z + y) * constrained
      camera.position.y -= Math.sin(tilt) * r * (1 - constrained) * (1 - climb)
      // Let a low camera look up without ever slipping below the floor.
      const riseFromGround = Math.max(0, floor + 1.54 - camera.position.y)
      camera.position.y += riseFromGround
      lookHeight += riseFromGround
      if (part?.ceiling)
        camera.position.y = mix(
          Math.min(camera.position.y, floor + part.ceiling),
          camera.position.y,
          climb,
        )
    }
    // Preserve the eye of a framed stop until the user actually orbits.
    // The survey envelope clears nearby roofs without steepening every view.
    const host = bookmark ?? intent
    if (!cellar && host?.d.clearance && !tracking) {
      const floor = roofHeight(
        host.d.clearance,
        camera.position.x - host.x,
        -camera.position.z - host.y,
      )
      const delta = Math.abs(Math.atan2(Math.sin(yaw - stopYaw), Math.cos(yaw - stopYaw)))
      const freedom = bookmark ? smooth(delta, 0.035, 0.39) : 1
      if (floor > camera.position.y) camera.position.y = mix(camera.position.y, floor, freedom)
    }
    if (!cellar && tilt < 0) {
      // When the eye reaches a roof or the water, keep the last part of
      // the drag responsive by pivoting the lens around the safe eye.
      camera.position.y = Math.max(1.6, camera.position.y)
      lookHeight += Math.min(
        Math.max(0, camera.position.y - z - r * Math.sin(tilt)),
        -r * Math.sin(tilt),
      )
    }
    aim.set(x, lookHeight, -y)
    if (dolly && dolly === walkPose) lookFromEye(dolly, view, camera.position, aim)
    else if (dolly) applyDolly(dolly, view, camera.position, aim, !!cellar, corridor)
    // Only sweep contiguous input. A flight to another viewpoint and the
    // climb out of a roofed passage follow their own authored clearance.
    const climbing =
      cellar &&
      dolly &&
      dolly !== walkPose &&
      r > 34 &&
      zoom < dolly.ref.zoom &&
      camera.position.y > previousEye.y &&
      (r > 56 || camera.position.y > corridor.max.y)
    let blocked = false
    if (zone && zone === previousStreet && !climbing)
      blocked = obstacles.sweep(previousEye, camera.position, aim, false)

    const stepping = keys && (keys.forward || keys.right || keys.up)
    if (zone && keys && stepping) {
      // High viewpoints have room to move over the rooftops. At street
      // level retain the surveyed limits while models are streaming.
      if (corridor.isEmpty() || (camera.position.y >= corridor.max.y - 0.1 && r > 56)) {
        const { x, y, d, base } = zone
        corridor.min.set(x - d.width / 2, base + 1.6, -y - d.height / 2)
        corridor.max.set(x + d.width / 2, base + 2 * walkRange, -y + d.height / 2)
      }
      fromStep.copy(camera.position)
      walkStep(camera.position, aim, corridor, keys.forward, keys.right, keys.up, r)
      obstacles.sweep(fromStep, camera.position, aim, !keys.up)
      chartPick = undefined
      dirty = true
    }
    previousEye.copy(camera.position)
    camera.lookAt(aim)
    if (stepping || (blocked && !unsettled))
      dolly = walkPose = pickDolly(camera, aim, view, 0, 0, width, height, () => undefined)
    camera.updateMatrixWorld()
    const { site, distance } = nearest(x, y)
    const close = distance < Math.max(154, site.d.width * 0.56)
    // Keep the destination ahead of scenery that briefly crosses a flight.
    if (!flight && !entering)
      updateLayers(r, bookmark ?? (intent && zoom > 1.35 ? intent : close ? site : undefined))
    if (
      !upgrading &&
      Math.max(zoom, target.zoom) > 0.047 &&
      (!lods || (zoom < 1.35 && target.zoom < 1.35) || (!flight && distance > 1200))
    )
      void loadRegion?.()
    if (!city && target.zoom > 0.22 && nearest(target.x, target.y).distance < 2200) void streamCity()
    if (shadowPending && zoom >= 0.075) {
      shadowPending = false
      renderer.shadowMap.needsUpdate = true
    }
    if (!detailRequested && Math.max(zoom, target.zoom) > 0.135) void requestDetail()
    animation?.(simulation, camera)
    canvas.dataset.clock = simulation.toFixed(3)
    const near =
      flight && intent && zoom > 1.35
        ? intent.d.id
        : bookmark && zoom > 1.35
          ? bookmark.d.id
          : zoom > 2.65 && close && (loaded.has(site.d.id) || previews.has(site.d.id))
            ? site.d.id
            : ''
    if (near !== focusId) {
      focusId = near
      if (near && !flight) intent = getSite(near)
      onFocus(near)
    }
    previousStreet = walkSite()
    if (
      dirty ||
      active ||
      canvas.dataset.moving === 'true' ||
      canvas.dataset.focus !== near ||
      !canvas.dataset.rendered
    )
      overlay(project, zoom, yaw)
    const animated = !!(animation || canal)
    backdrop.prepare(!tracking && !active && !motion.matches && !dirty && animated && !document.hidden)
    dirty = false
    glaze(scene, camera)
    decodes.frame(moving, Math.max(dt, performance.now() - start), constrained || software)
    sampled = false
    canvas.dataset.rendered = 'true'
    canvas.dataset.zoom = zoom.toFixed(7)
    canvas.dataset.range = r.toFixed(3)
    canvas.dataset.eye = [camera.position.x, -camera.position.z, camera.position.y]
      .map((n) => n.toFixed(3))
      .join(',')
    canvas.dataset.pitch = tilt.toFixed(6)
    canvas.dataset.yaw = yaw.toFixed(6)
    canvas.dataset.center = [aim.x, -aim.z, aim.y].map((n) => n.toFixed(3)).join(',')
    canvas.dataset.focus = near
    canvas.dataset.preview = [...previews.keys()].join(',')
    canvas.dataset.loaded = [...loaded].join(',')
    canvas.dataset.moving = String(active)
    if (moving) draw()
    else {
      last = 0
      if (!document.hidden && !motion.matches && animated) {
        const delay = r < 680 ? 0 : r < 2500 ? 30 : r < 15000 ? 64 : 150
        clearTimeout(scheduled)
        if (delay) scheduled = window.setTimeout(draw, delay)
        else draw()
      }
    }
  }
  function move() {
    dirty = true
    const panSpace = atlas ? smooth(target.zoom / fit(), 1, 2.4) : 1
    target.x = clamp(
      target.x,
      mix(east(w.center[0]), east(-100), panSpace),
      mix(east(w.center[0]), east(100), panSpace),
    )
    target.y = clamp(
      target.y,
      mix(north(w.center[1]), north(-55), panSpace),
      mix(north(w.center[1]), north(55), panSpace),
    )
    const chamber = bookmark ?? intent
    if (chamber?.d.hollow && target.zoom > range / 72 && insideCut(chamber, target)) {
      // Keep the focus inside the free central passage at walking height.
      const part = passageAt(chamber.d.hollow, target.x - chamber.x, target.y - chamber.y)
      const [w, h] = chamber.d.hollow.halfSize
      target.z = clamp(
        target.z,
        chamber.base + 1.7,
        chamber.base + (part?.ceiling ?? chamber.d.hollow.rim - 4),
      )
      const upper = smooth(target.z - chamber.base, 14, 55)
      const width = w * mix(0.042, 0.18, upper)
      if (part) {
        const x = chamber.x + part.center[0],
          y = chamber.y + part.center[1]
        const [dx, dy] = part.clearance.map((n) => n * 0.78)
        target.x = clamp(target.x, x - dx, x + dx)
        target.y = clamp(target.y, y - dy, y + dy)
      } else {
        target.x = clamp(target.x, chamber.x - width, chamber.x + width)
        target.y = clamp(target.y, chamber.y - 0.56 * h, chamber.y + 0.32 * h)
      }
    }
    target.tilt = clamp(target.tilt, tiltLimit(target.zoom), 1.52)
    draw()
  }
  // Intersection of a screen ray with the horizontal plane at the focal
  // height. Solve it on the target orbit so burst wheel events accumulate.
  function rayOffset(dx: number, dy: number): Point {
    const a = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height
    const t = range / target.zoom
    const q = Math.max(0.34, Math.sin(target.tilt) + dy * a * Math.cos(target.tilt))
    const u = (dx * a * t * Math.sin(target.tilt)) / q,
      v = (-dy * a * t) / q
    const c = Math.cos(target.yaw),
      s = Math.sin(target.yaw)
    return [c * u - s * v, s * u + c * v]
  }
  function zoom(amount: number, dx = 0, dy = 0, _instant = false, hint?: string) {
    stopFlight()
    const prev = target.zoom

    const min = fit()
    const [a, b] = rayOffset(dx, dy)
    const pointed = nearest(target.x + a, target.y + b)
    const pick = getSite(hint)
    const center = nearest(target.x, target.y)
    if (amount > 1) {
      if (pick) intent = pick
      else if (!intent && prev < 2.8 && pointed.distance < Math.min(800, 170 / prev))
        intent = pointed.site
      else if (!intent && center.distance < 192 && prev > 0.48) intent = center.site
      else if (!intent && !dx && !dy && atlas && center.distance < (range / prev) * 0.05)
        intent = center.site
    }
    // Preserve the point under the pointer in the same tangent plane.
    // The automatic descent is weighted by log distance so fractional
    // wheel deltas never kick the camera toward a marker in a single step.
    const closest = Math.min(pointed.distance, center.distance)
    const maxZoom = insideCut(bookmark ?? intent, target)
      ? range / 12
      : bookmark
        ? range / 27
        : intent || !atlas
          ? 17
          : mix(0.24, 17, 1 - smooth(closest, 210, 630))
    const next = clamp(prev * amount, min, Math.max(prev, maxZoom))
    if (Math.abs(prev - next) < 1e-8) return
    const pointer = !pick && !tracking && !!canvas.dataset.rendered
    const local =
      pointer &&
      view.zoom > 1.35 &&
      (dolly || view.zoom >= 2.4) &&
      (bookmark || intent || center.distance < 480)
    if (local) {
      chartPick = undefined
      if (!dolly || dolly === walkPose || !samePick(dolly, dx, dy, view))
        dolly = pickDolly(camera, aim, view, dx, dy, width, height, depthAt)
    } else if (pointer && (dx || dy) && !dolly) {
      if (!chartPick || chartPick.dx !== dx || chartPick.dy !== dy)
        chartPick = pickDolly(camera, aim, view, dx, dy, width, height, depthAt)
    } else chartPick = undefined
    // The wheel is a dolly. Make only a small reversible pitch correction
    // over the entire range of the atlas; rotation belongs to the user.
    const pitchBias = (v: number) => 0.12 * smooth(Math.log(v), Math.log(fit()), Math.log(8))
    const steer = dolly && next >= 1.35 ? 0 : pitchBias(prev) - pitchBias(next)
    target.tilt = clamp(target.tilt + steer, tiltLimit(next), 1.52)
    target.zoom = next
    if (next < 2.65 && amount < 1) {
      tracking = undefined
      bookmark = undefined
    }
    if (dolly && next >= 1.35) {
      move()
      return
    }
    if (!chartPick) {
      const [c, d] = rayOffset(dx, dy)
      const preserve = smooth(target.tilt, 0.12, 0.75)
      target.x += (a - c) * preserve
      target.y += (b - d) * preserve
    }
    if (intent && !bookmark) {
      const site = station(intent)
      if (amount > 1 && (pick || (!dx && !dy)) && prev < range / (intent.d.hollow ? 52 : 130)) {
        const strength = smooth(next, 0.085, 1.35)
        const ease = 1 - Math.exp(-Math.abs(Math.log(next / prev)) * (0.86 + strength * 3.4))
        target.x = mix(target.x, site.x, ease)
        target.y = mix(target.y, site.y, ease)
      }
      const baseline = (zoom: number) => mix(15, site.z, smooth(zoom, 0.7, 4.2))
      const retain = amount >= 1 ? 1 : Math.pow(Math.min(next, 4.2) / Math.min(prev, 4.2), 1.6)
      target.z = baseline(next) + (target.z - baseline(prev)) * retain
      if (amount < 1 && next <= 0.38) intent = undefined
    }
    if (chartPick && !focusTerrain(chartPick, target, range / next)) {
      const [c, d] = rayOffset(dx, dy)
      target.x += a - c
      target.y += b - d
    }
    if (atlas && next < min * 2 && amount < 1) {
      // End at the framed chart, with no second ring of empty ocean.
      const approach = clamp((prev - next) / Math.max(1e-6, prev - min), 0, 1)
      target.x = mix(target.x, home().x, approach)
      target.y = mix(target.y, home().y, approach)
      target.z = mix(target.z, 15, approach)
    }
    move()
  }
  function shift(dx: number, dy: number) {
    if (!dx && !dy) return
    tracking = undefined
    stopFlight()
    const r = range / target.zoom
    const c = Math.cos(target.yaw),
      s = Math.sin(target.yaw)
    const indoor = insideCut(bookmark ?? intent, target) ? 1 - smooth(r, 36, 82) : 0
    // At a side wall the rendered orbit is shorter than its requested
    // radius. Scale panning by the visible span so details follow the hand.
    chartPick = undefined
    const radius = mix(r, clamp(camera.position.distanceTo(aim), 0.6, r), indoor)
    const amount = (radius * 2 * Math.tan((camera.fov * Math.PI) / 360)) / height
    const u = dx * amount
    const v =
      -dy * amount * mix(1 / Math.max(0.65, Math.sin(target.tilt)), Math.sin(target.tilt), indoor)
    // In a narrow street the ground-plane projection is nearly singular.
    // Vertical dragging tracks the screen plane, then returns to map panning.
    target.z += dy * amount * Math.cos(target.tilt) * indoor
    const [x, y] = [c * u - s * v, s * u + c * v]
    target.x -= x
    target.y -= y
    if (
      bookmark &&
      !bookmark.d.hollow &&
      Math.hypot(target.x - bookmark.x, target.y - bookmark.y) > Math.max(180, bookmark.d.width * 0.65)
    )
      bookmark = undefined
    if (!bookmark && target.zoom < 2.8 && pointers.size < 2) intent = undefined
    move()
  }
  let request = 0
  let entering = false
  async function setDistrict(d?: District) {
    stopWalking()
    tracking = undefined
    bookmark = undefined
    const ticket = ++request
    entering = !!d
    if (!d) return true
    const site = getSite(d.id)!
    refine.retry()
    fillSkyline.retry()
    refine.update([])
    fillSkyline.update([])
    // The selector updates history in the same event as setDistrict().
    // For a return to the overview, allow that URL change to finish.
    await Promise.resolve()
    if (request !== ticket) return false
    const stop = lods ? requestedView(site.d, new URL(location.href)) : undefined
    const next = !lods
      ? undefined
      : entrance?.site === site && entrance.stop === stop
        ? entrance
        : enter(site, stop)
    entrance = undefined
    const available = await (next?.ready ?? model(d.id, site))
    if (request !== ticket) return false
    entering = false
    if (!available) throw Error('Missing architecture')
    intent = site
    if (next) plan(next.ids)
    void streamCity()
    travelTo(next?.pose ?? station(site))
    return true
  }
  function focus([x, y]: Point, zoomLevel: number, z = 0) {
    tracking = undefined
    bookmark = undefined
    if (intent && zoomLevel === 2.65) {
      const stop = intent.d.stops.find((s) => s.point[0] === x && s.point[1] === y && s.point[2] === z)
      bookmark = intent
      stopYaw = stop?.camera?.[2] ?? 0
      tracking = stop?.track ? w.traffic?.find((t) => t.flight && t.model === stop.track) : undefined
      target = stopPose(intent, [x, y, z], stop?.camera)
      if (lods) plan(firstLayers(intent, target))
    } else {
      const chosen = nearest(east(x), north(y)).site
      const local = sites.some((s) => s.x === east(x) && s.y === north(y))
      intent = local ? chosen : undefined
      const region = !!atlas && !!document.querySelector('#panel.region-guide:not([hidden])')
      const panel = document.getElementById('panel')
      const mobile = width <= 720 || height <= 490
      const bounds =
        region &&
        w.labels.find((label) => {
          if (!label.bounds) return false
          const at = w.places.find((p) => p.id === label.id)?.point
          return at && at[0] === x && at[1] === y
        })?.bounds
      target = {
        ...home(),
        x: east(x),
        y: north(y),
        z: local ? chosen.base + 15 : 180,
        zoom: region
          ? Math.min(0.195, fit() * (local ? 4.7 : 2.55))
          : local
            ? 1.77
            : Math.min(0.175, fit() * zoomLevel),
        tilt: region ? 1.13 : local ? 0.95 : 1.185,
        yaw: region ? 0 : local ? 0.12 : 0,
      }
      if (bounds && panel) {
        // Fit the whole chain inside the visible part of the tilted map.
        // Screen corners project to a trapezoid on the ground. Take its
        // narrowest horizontal span and scale the orbit about its midpoint.
        const [[west, south], [eastEdge, northEdge]] = bounds
        const left = mobile ? 0 : 52,
          right = mobile ? width : width - panel.clientWidth
        const top = mobile ? 44 : 0,
          bottom = mobile ? height - panel.clientHeight : height
        const margin = Math.max(0, 0.125 * Math.min(right - left, bottom - top))
        const x1 = left + margin - width / 2,
          x2 = right - margin - width / 2
        const y1 = top + margin - height / 2,
          y2 = bottom - margin - height / 2
        const [nw, high] = rayOffset(x1, y1),
          [ne] = rayOffset(x2, y1)
        const [sw, low] = rayOffset(x1, y2),
          [se] = rayOffset(x2, y2)
        const l = Math.max(nw, sw),
          r = Math.min(ne, se)
        const scale = Math.min(
          (r - l) / ((eastEdge - west) * factor),
          (high - low) / ((northEdge - south) * factor),
        )
        const zoom = clamp(target.zoom * scale, fit(), 0.34)
        const change = target.zoom / zoom
        target.x = east((west + eastEdge) / 2) - ((l + r) * change) / 2
        target.y = north((south + northEdge) / 2) - ((high + low) * change) / 2
        target.zoom = zoom
      } else {
        const [a, b] = rayOffset(
          mobile ? 0 : -((panel?.clientWidth || width * 0.27) - 48) / 2,
          mobile ? -Math.min(height * 0.29, (panel?.clientHeight || height * 0.35) * 0.5) : 0,
        )
        target.x -= a
        target.y -= b
      }
    }
    travelTo(target)
  }
  function reset() {
    tracking = undefined
    bookmark = undefined
    intent = undefined
    travelTo(home())
  }
  function turn(a: number) {
    chartPick = undefined
    stopFlight()
    anchorLook()
    if (a) target.yaw += a
    else {
      const low = Math.max(0.62, tiltLimit(target.zoom))
      target.tilt = target.tilt > (low + 1.39) * 0.5 ? low : 1.39
    }
    move()
  }
  function look(dx: number, dy: number) {
    stopFlight()
    anchorLook()
    chartPick = undefined
    target.yaw -= dx * 0.006
    target.tilt += dy * 0.0048
    move()
  }
  let dragged = 0
  const pins = document.getElementById('pins')!
  function gesture() {
    const [a, b] = Array.from(pointers.values())
    return b
      ? {
          x: (a[0] + b[0]) / 2,
          y: (a[1] + b[1]) / 2,
          length: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
        }
      : { x: a[0], y: a[1], length: 1 }
  }
  for (const surface of [canvas, pins]) {
    surface.oncontextmenu = (e) => e.preventDefault()
    surface.onpointerdown = (e) => {
      if (pointers.size >= 2 || (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2)) return
      if (e.button === 2) {
        orbitPointer = e.pointerId
        e.preventDefault()
      }
      if (!pointers.size) dragged = 0
      else dragged = 12
      const pin = (e.target as Element).closest<HTMLElement>('.pin')
      const el = pin || canvas
      el.setPointerCapture(e.pointerId)
      pointers.set(e.pointerId, [e.clientX, e.clientY])
    }
    surface.onpointermove = (e) => {
      if (!pointers.has(e.pointerId)) {
        // Relative look while moving; the cursor stays available for UI
        // and wheel anchoring, without requiring pointer lock or a click.
        if (
          walking.moving &&
          !e.buttons &&
          e.pointerType === 'mouse' &&
          walkSite() &&
          (e.target === canvas || e.target === pins)
        )
          look(e.movementX, e.movementY)
        return
      }
      const old = gesture()
      pointers.set(e.pointerId, [e.clientX, e.clientY])
      const now = gesture()
      const dx = now.x - old.x,
        dy = now.y - old.y
      dragged += Math.hypot(dx, dy)
      if (pointers.size === 2)
        zoom(now.length / old.length, now.x - width / 2, now.y - height / 2, true)
      if (
        pointers.size === 1 &&
        (orbitPointer === e.pointerId ||
          (e.buttons & 2) !== 0 ||
          (e.pointerType === 'touch' && !!focusId && !e.shiftKey))
      ) {
        look(dx, dy)
      } else shift(dx, dy)
    }
    surface.onpointerup =
      surface.onpointercancel =
      surface.onlostpointercapture =
        (e) => {
          if (orbitPointer === e.pointerId) orbitPointer = undefined
          pointers.delete(e.pointerId)
          draw()
        }
    surface.onwheel = (e) => {
      e.preventDefault()
      const pin = (e.target as Element).closest<HTMLAnchorElement>('.pin')
      const units = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? height : 1
      zoom(
        wheelFactor(range / target.zoom, e.deltaY * units),
        e.clientX - width / 2,
        e.clientY - height / 2,
        false,
        pin?.pathname.split('/')[2],
      )
    }
  }
  pins.addEventListener(
    'click',
    (e) => {
      if (dragged > 6 && e.detail) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    true,
  )
  canvas.ondblclick = (e) => zoom(1.72, e.clientX - width / 2, e.clientY - height / 2)
  canvas.addEventListener('webglcontextrestored', () => {
    renderer.shadowMap.needsUpdate = true
    draw()
  })
  window.addEventListener('online', () => {
    refine.retry()
    fillSkyline.retry()
    if (!loaded.has('continent-detail')) upgrading = false
    if (!loaded.has('detail')) detailRequested = false
    draw()
  })
  document.addEventListener('visibilitychange', () => {
    stopWalking()
    previousTime = 0
    decodes.visibilityChanged()
    if (document.hidden) {
      fillSkyline.update([])
      refine.update([])
    } else draw()
  })
  motion.addEventListener('change', () => {
    previousTime = 0
    draw()
  })
  if (quality)
    quality.onclick = () => {
      ultra = !ultra
      try {
        localStorage.setItem('atlas.render.4k', ultra ? 'on' : 'off')
      } catch {
        /* Use this tab only. */
      }
      resize()
      warn((ultra ? '4K' : 'Auto') + ' · ' + canvas.width + ' × ' + canvas.height)
    }
  if (entrance) await entrance.ready
  if (!deferCity) await streamCity()
  ready = true
  new ResizeObserver(resize).observe(canvas.parentElement!)
  resize()
  if (deferCity) {
    // Alternate connected districts, so the first neighborhood of each
    // arrives before the distant roofs of either one.
    const districts = sites.map((site) =>
      [...(site.d.extensions || []), ...(site.d.approach ? [site.d.approach] : [])].map(
        (id) => () => model(id, site, true, !!lods),
      ),
    )
    const layers = Array.from({ length: Math.max(0, ...districts.map((d) => d.length)) }, (_, i) =>
      districts.flatMap((d) => (d[i] ? [d[i]] : [])),
    ).flat()
    const extras = new Set([
      ...(w.traffic || []).map((p) => p.model),
      ...w.extras.filter((id) => id === 'groves'),
    ])
    warmModels(
      [
        ...sites.map((site) => () => model(site.d.id, site, true, !!lods)),
        () => requestDetail(true),
        ...layers,
        () => loadRegion!(true),
        ...[...extras].map((id) => () => asset(id, 'low')),
        () => streamCity(),
      ],
      () =>
        !!pointers.size ||
        !!flight ||
        entering ||
        canvas.dataset.moving === 'true' ||
        refine.busy ||
        fillSkyline.busy ||
        document.querySelector('dialog[open]') !== null,
    )
  }
  return {
    focus,
    reset,
    zoom,
    setDistrict,
    shift,
    turn,
    draw: sceneUpdate,
    cancel: () => {
      stopWalking()
      request++
      entering = false
    },
  }
}
