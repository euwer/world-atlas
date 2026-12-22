import * as T from 'three'

export interface TrafficPath {
  model: string
  center: [number, number, number]
  radius: number
  straight: number
  speed: number
  count: number
  length: number
  scale: number
  phase: number
  flight?: boolean
  angle?: number
}

const tau = 2 * Math.PI

// Aircraft follow a circular track in the east/north plane. The derivative
// of position and the longitudinal axis are identical, including at the seam.
export function flightPose(
  path: TrafficPath,
  seconds: number,
  phase: number,
  transverse: boolean,
  p: T.Vector3,
) {
  const [x, north, z] = path.center
  const heading = (path.angle ?? 0) + phase * tau + (seconds * path.speed) / path.radius
  const rollPhase = heading * 3 + phase
  p.set(
    x - path.radius * Math.sin(heading),
    z + 0.016 * path.length * path.scale * Math.sin(rollPhase),
    -north - path.radius * Math.cos(heading),
  )
  // Model bows point along -X for broadside meshes, -Z for lengthwise ones.
  return heading + (transverse ? 0 : Math.PI * 0.5)
}

// Both halves are the same straight and semicircle, rotated half a turn.
// Distance along the track gives a constant speed, even at the joins.
function course(path: TrafficPath) {
  const {
    center: [x, y, z],
    radius,
    straight,
  } = path
  const half = straight + Math.PI * radius
  const lap = 2 * half
  const direction = path.speed < 0 ? -1 : 1
  // Average the heel over the hull so the vessel leans into the turn
  // gradually. The heading itself always follows the centreline.
  const reach = Math.min(path.length * path.scale * 0.38, radius * 0.72, straight / 2)
  // Long, heavy vessels respond more slowly to waves and heel less.
  const response = Math.min(1, Math.sqrt(10 / (path.length * path.scale)))
  const heel = -direction * response * Math.min(0.083, Math.atan(path.speed ** 2 / (radius * 9.81)))
  function bank(distance: number) {
    if (!reach) return heel
    const run = T.MathUtils.euclideanModulo(distance, half)
    const inset = run < straight ? -Math.min(run, straight - run) : Math.min(run - straight, half - run)
    return heel * T.MathUtils.smoothstep(inset, -reach, reach)
  }
  function sample(distance: number, out: T.Vector3) {
    const d = T.MathUtils.euclideanModulo(distance, lap)
    const sign = d < half ? 1 : -1
    const run = d < half ? d : d - half
    const turn = Math.max(0, run - straight) / radius
    out.set(
      x - sign * radius * Math.cos(turn),
      z,
      -y - sign * (Math.min(run, straight) - straight / 2 + radius * Math.sin(turn)),
    )
    return -turn + (sign === direction ? 0 : Math.PI)
  }
  return { lap, direction, sample, bank, response }
}

function foamMaterial() {
  // Mipmapped pigment breaks up distant crests without sparkling as the camera moves.
  const pixels = new Uint8Array(128 * 128)
  let seed = 43
  for (let i = 0; i < pixels.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223
    pixels[i] = seed >>> 24
  }
  const grain = new T.DataTexture(pixels, 128, 128, T.RedFormat)
  grain.wrapS = grain.wrapT = T.RepeatWrapping
  grain.magFilter = T.LinearFilter
  grain.minFilter = T.LinearMipmapLinearFilter
  grain.generateMipmaps = grain.needsUpdate = true
  return new T.ShaderMaterial({
    uniforms: { grain: { value: grain }, seconds: { value: 0 } },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: `
      attribute vec2 hullSpace;
      varying vec2 trail, water, keel;
      void main(){
        trail=uv;
        keel=hullSpace;
        water=(modelMatrix*vec4(position,1.)).xz;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 trail, water, keel;
      uniform sampler2D grain;
      uniform float seconds;
      float dab(vec2 p){return texture2D(grain,p/128.).r-.5;}
      float ridge(float x,float width,float aa){
        return 1.-smoothstep(0.,width+aa,abs(x));
      }
      void main(){
        float u=abs(trail.x), age=trail.y;
        float aa=min(.24,.7*fwidth(trail.x));
        // The hull sets the envelope. Individual flecks linger on the water.
        vec2 p=water+vec2(.09,-.13)*seconds;
        // A broad cross-current bends one side before the other. Fine
        // bristles leave islands of bright foam as the surface settles.
        float eddy=dab(p*vec2(.55,.38));
        float swell=dab(p*vec2(1.53,1.18)+1.4*eddy);
        float lace=dab(p*vec2(4.,8.)+1.6*swell);
        float flecks=dab(p*vec2(11.,20.)+lace);
        float brine=.48+.31*eddy+.39*swell+.24*lace+.23*flecks;
        float scatter=smoothstep(.15,.83,age);
        float drift=trail.x+(.10+.26*scatter)*eddy;
        float edge=abs(drift)-.66-.13*swell-.095*lace-.048*flecks;
        float crest=ridge(edge,.125+.09*eddy,aa);
        float curl=ridge(edge+.19-.18*swell,.064+.06*lace,aa);
        float wash=ridge(edge,.36,aa);
        float jet=ridge(drift+.18*lace+.15*swell,.48-.18*age,aa);
        float churn=jet*smoothstep(.21,.35,age)*(1.-smoothstep(.42,.9,age));
        float glow=smoothstep(.22,.65,brine);
        float broken=smoothstep(.19+.25*scatter,.55+.13*scatter,brine);
        float foam=(.2+.8*broken)*crest+.53*glow*curl+.73*churn*glow;
        float salt=smoothstep(.53,.73,brine)*(.36*wash+.23*churn);
        float fade=smoothstep(0.,.09,age)*(1.-smoothstep(.22,.99,age-.16*eddy));
        float alpha=min(.94,foam+salt+.14*wash+.19*churn)*fade;
        alpha*=(1.-smoothstep(.82,1.,u))*(1.-smoothstep(.87,1.,age))*(1.-scatter*(1.-broken));
        vec3 col=mix(vec3(.47,.86,.92),vec3(1.,1.,.945),smoothstep(.03,.81,foam+.24*glow));
        // The hull occludes skylight just along the waterline. A soft,
        // cool contact tint sits below the broken crests in the same pass.
        vec2 hull=keel*vec2(4.95,2.13);
        float contact=1.-smoothstep(.41,1.13,dot(hull,hull)+.08*swell);
        float shade=.43*contact*(1.-alpha)*(1.-smoothstep(.86,1.,u));
        gl_FragColor=vec4(col*alpha+vec3(.033,.092,.146)*shade,alpha+shade);
      }`,
  })
}

// Sample earlier positions analytically so the wake is correct on the first
// frame and after a suspended tab, even halfway through a tight turn.
function wakeFactory(
  length: number,
  path: TrafficPath,
  route: ReturnType<typeof course>,
  foam: T.ShaderMaterial,
) {
  const rows = 40
  const span = Math.min(3 * length, (0.8 * route.lap) / path.count)
  // Keep the inner edge inside the bend radius without turning the
  // diverging crests into parallel lines in a narrow channel.
  const limit = Math.min(1.05 * length, 0.94 * path.radius)
  const width = new Float32Array(rows + 1)
  const bow = 0.45 * length
  const stern = 0.34 * length
  const uv = [],
    hull = [],
    indices = []
  for (let i = 0; i <= rows; i++) {
    const j = 2 * i
    width[i] = limit * (1 - Math.exp(-(0.115 * length + (0.49 * span * i) / rows) / limit))
    uv.push(-1, i / rows, 1, i / rows)
    const side = width[i] / length,
      aft = ((span * i) / rows - bow) / length
    hull.push(-side, aft, side, aft)
    if (i < rows) indices.push(j, j + 2, j + 1, j + 1, j + 2, j + 3)
  }
  // Route siblings share their topology and all immutable attributes.
  const index = new T.Uint16BufferAttribute(indices, 1)
  const coords = new T.Float32BufferAttribute(uv, 2)
  const hullSpace = new T.Float32BufferAttribute(hull, 2)
  return () => {
    const geometry = new T.BufferGeometry()
    const position = new T.BufferAttribute(new Float32Array((rows + 1) * 6), 3)
    geometry.setIndex(index)
    geometry.setAttribute('uv', coords)
    geometry.setAttribute('hullSpace', hullSpace)
    geometry.setAttribute('position', position.setUsage(T.DynamicDrawUsage))
    geometry.boundingSphere = new T.Sphere(new T.Vector3(), span + length)
    const mesh = new T.Mesh(geometry, foam)
    const bounds = new T.Sphere(mesh.position, span + length)
    const point = new T.Vector3()
    let lastDistance = NaN,
      straightSide = 0
    function update(center: T.Vector3, distance: number, frustum: T.Frustum) {
      mesh.position.set(center.x, path.center[2] + 0.02, center.z)
      if (distance === lastDistance || !frustum.intersectsSphere(bounds)) return
      // A ribbon wholly on one straight only translates. Keep its GPU buffer
      // intact until either end starts turning.
      const tip = T.MathUtils.euclideanModulo(distance, route.lap)
      const half = route.lap * 0.5
      const run = tip % half
      const tail = run - route.direction * Math.max(0, span - bow - stern)
      const side =
        run <= path.straight && tail >= 0 && tail <= path.straight ? (tip < half ? 1 : -1) : 0
      lastDistance = distance
      if (side && side === straightSide) return
      straightSide = side
      for (let i = 0; i <= rows; i++) {
        const along = (span * i) / rows
        // Foam peels off the rigid stern. Following the keel centre alone
        // would slide the wash sideways through the hull in a sharp bend.
        const offset = Math.min(stern, along - bow)
        const yaw = route.sample(distance - route.direction * (along - bow - offset), point)
        const c = Math.cos(yaw),
          s = Math.sin(yaw)
        const x = point.x - center.x + offset * s,
          z = point.z - center.z + offset * c
        position.setXYZ(i * 2, x - width[i] * c, 0, z + width[i] * s)
        position.setXYZ(i * 2 + 1, x + width[i] * c, 0, z - width[i] * s)
      }
      position.needsUpdate = true
    }
    return { mesh, update }
  }
}

// Moored boats cast the same cool contact tint but have no wake. Their
// fixed footprints fit a single draw and need no per-frame buffer updates.
function mooringShade(count: number) {
  const shape = new T.CircleGeometry(1, 16).rotateX(-Math.PI / 2).scale(0.22, 1, 0.51)
  const ink = new T.BufferAttribute(new Float32Array(shape.attributes.position.count * 4), 4)
  for (let i = 0; i < ink.count; i++) ink.setXYZW(i, 0.033, 0.092, 0.146, i === 0 ? 0.73 : 0)
  shape.setAttribute('color', ink)
  const tint = new T.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  const shade = new T.InstancedMesh(shape, tint, count)
  shade.count = 0
  return shade
}

export async function createTraffic(
  scene: T.Scene,
  paths: TrafficPath[],
  asset: (id: string) => Promise<T.Group>,
  material: (mesh: T.Group) => void,
): Promise<(seconds: number, camera: T.PerspectiveCamera) => void> {
  // The models are rigid. Preserve each part's authored transform (including
  // glTF quantization) and draw all visible copies of that part together.
  type Part = { draw: T.InstancedMesh; local: T.Matrix4; axis?: T.Vector3; rate: number }
  const models = new Map<string, { parts: Part[]; transverse: boolean; radius: number }>()
  const draws: T.InstancedMesh[] = []
  const ids = [...new Set(paths.map((p) => p.model))]
  const sources = await Promise.all(ids.map((id) => asset(id)))
  sources.forEach((model, i) => {
    const id = ids[i]
    const capacity = paths.reduce((sum, p) => sum + (p.model === id ? p.count : 0), 0)
    material(model)
    model.updateMatrixWorld(true)
    const box = new T.Box3().setFromObject(model)
    const size = box.getSize(new T.Vector3())
    const radius = box.getCenter(new T.Vector3()).length() + size.length() * 0.5
    const parts: Part[] = []
    model.traverse((part) => {
      if (!(part instanceof T.Mesh)) return
      const draw = new T.InstancedMesh(part.geometry, part.material, capacity)
      draw.instanceMatrix.setUsage(T.DynamicDrawUsage)
      draw.receiveShadow = part.receiveShadow
      // The survey caches its static shadow map. Cull each moving instance
      // independently and leave it out of that map.
      draw.frustumCulled = false
      draw.count = 0
      scene.add(draw)
      draws.push(draw)
      // glTF mesh quantization can move the pivot away from the packed
      // vertex origin. Spin in assembly space around the authored hub.
      const pivot = part.userData.hub
      const axis =
        Array.isArray(pivot) && pivot.length === 3 && pivot.every(Number.isFinite)
          ? new T.Vector3(pivot[0], pivot[2], -pivot[1])
          : undefined
      const rate = typeof part.userData.rpm === 'number' ? (part.userData.rpm * tau) / 60 : 0
      parts.push({ draw, local: part.matrixWorld, axis, rate })
    })
    models.set(id, { parts, transverse: size.x > size.z, radius })
  })
  const moored = paths.reduce((n, p) => (!p.flight && !p.speed ? n + p.count : n), 0)
  const shade = moored ? mooringShade(moored) : null
  if (shade) scene.add(shade)
  const matrix = new T.Matrix4()
  const rotation = new T.Matrix4(),
    hub = new T.Vector3()
  const foam = foamMaterial()
  const frustum = new T.Frustum()
  const clip = new T.Matrix4()
  const fleet = paths.flatMap((path) => {
    const route = course(path)
    const length = path.length * path.scale
    const model = models.get(path.model)!
    const makeWake = path.flight || !path.speed ? null : wakeFactory(length, path, route, foam)
    const transverse = model.transverse
    return Array.from({ length: path.count }, (_, i) => {
      const hull = new T.Object3D()
      hull.scale.setScalar(path.scale)
      const bounds = new T.Sphere(hull.position, model.radius * path.scale)
      const trail = makeWake?.()
      if (trail) scene.add(trail.mesh)
      const phase = path.phase + i / path.count
      if (shade && !path.flight && !path.speed) {
        const yaw = route.sample(phase * route.lap, hull.position)
        hull.position.y += 0.02
        matrix
          .makeRotationY(yaw)
          .scale(new T.Vector3(length, 1, length))
          .setPosition(hull.position)
        shade.setMatrixAt(shade.count++, matrix)
      }
      const seed = tau * phase + path.center[0] * 0.18 + path.center[1] * 0.09
      return { path, route, length, hull, trail, phase, seed, transverse, bounds, parts: model.parts }
    })
  })
  return (seconds, camera) => {
    foam.uniforms.seconds.value = seconds
    frustum.setFromProjectionMatrix(
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    )
    const focal =
      0.5 *
      camera.projectionMatrix.elements[5] *
      (typeof window === 'undefined' ? 1080 : window.innerHeight * window.devicePixelRatio)
    for (const draw of draws) draw.count = 0
    for (const { path, route, length, hull, trail, phase, seed, transverse, bounds, parts } of fleet) {
      const t = seconds + seed
      const p = hull.position
      const distance = phase * route.lap + seconds * path.speed
      if (path.flight) {
        const heading = flightPose(path, seconds, phase, transverse, p)
        const bank = Math.min(0.085, Math.atan((path.speed * path.speed) / (9.81 * path.radius)))
        hull.rotation.set(
          transverse ? bank : 0.012 * Math.cos(0.42 * t),
          heading,
          transverse ? 0.012 * Math.cos(0.42 * t) : bank,
          'YXZ',
        )
      } else {
        const yaw = route.sample(distance, p)
        const bank = route.bank(distance)
        const wave = route.response * seconds + seed
        p.y +=
          Math.min(0.11, length * 0.009) *
          (0.74 * Math.sin(1.72 * wave) + 0.26 * Math.sin(2.81 * wave + seed))
        hull.rotation.set(
          route.response * (0.009 * Math.sin(1.72 * wave + 1.4) + 0.003 * Math.sin(2.81 * wave + seed)),
          yaw,
          bank +
            route.response * (0.018 * Math.sin(1.27 * wave + seed) + 0.006 * Math.sin(2.11 * wave)),
          'YXZ',
        )
      }
      const visible = length * focal > 0.5 * camera.position.distanceTo(p)
      if (visible && frustum.intersectsSphere(bounds)) {
        hull.updateMatrix()
        for (const { draw, local, axis, rate } of parts) {
          matrix.copy(hull.matrix)
          if (axis && rate) {
            rotation.makeRotationX(seconds * rate)
            hub.copy(axis).applyMatrix4(rotation).negate().add(axis)
            matrix.multiply(rotation.setPosition(hub))
          }
          draw.setMatrixAt(draw.count++, matrix.multiply(local))
        }
      }
      if (trail) {
        trail.mesh.visible = visible
        if (visible) trail.update(p, distance, frustum)
      }
    }
    for (const draw of draws) {
      draw.visible = draw.count > 0
      if (draw.visible) draw.instanceMatrix.needsUpdate = true
    }
  }
}
