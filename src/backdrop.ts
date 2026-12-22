import * as T from 'three'

// Reuse the exact color and depth of still geometry at rest. Every moving
// object is still depth-tested against the bridge, the hills and the quay.
// During a gesture all geometry is rendered directly at the display size.
export function makeBackdrop(renderer: T.WebGLRenderer, scene: T.Scene, eye: T.PerspectiveCamera) {
  const size = new T.Vector2()
  const layer = new T.WebGLRenderTarget(1, 1, {
    depthTexture: new T.DepthTexture(1, 1),
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  })
  const plate = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.ShaderMaterial({
      uniforms: { paint: { value: layer.texture }, depth: { value: layer.depthTexture } },
      depthTest: true,
      depthWrite: true,
      depthFunc: T.AlwaysDepth,
      vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: `
    uniform sampler2D paint,depth;
    void main(){
      ivec2 pixel=ivec2(gl_FragCoord.xy);
      gl_FragColor=texelFetch(paint,pixel,0);
      gl_FragDepth=texelFetch(depth,pixel,0).r;
    }`,
    }),
  )
  plate.frustumCulled = false
  plate.renderOrder = -10000
  plate.visible = false
  scene.add(plate)
  scene.traverse((o) => {
    if (o instanceof T.Light) o.layers.enable(1)
  })
  let valid = false
  const gl = renderer.getContext()
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const device = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  const software = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i.test(device)
  function add(group: T.Group) {
    group.traverse((o) => {
      if (!(o instanceof T.Mesh)) return
      const materials = Array.isArray(o.material) ? o.material : [o.material]
      if (materials.every((m) => !m.defines?.AERATED)) o.layers.set(1)
    })
    scene.add(group)
    valid = false
  }
  function prepare(resting: boolean) {
    renderer.getDrawingBufferSize(size)
    const area = size.x * size.y
    // Do not change multisample coverage on high-end 1x displays or
    // reserve an extra pair of full-size attachments at 4K.
    const budget = matchMedia('(pointer:coarse)').matches ? 4200000 : 10500000
    const reuse = area <= budget && (software || renderer.getPixelRatio() >= 1.4 || area > 2000000)
    eye.layers.set(0)
    plate.visible = false
    if (!resting || !reuse) {
      eye.layers.enable(1)
      valid = false
      return
    }
    if (!valid || renderer.shadowMap.needsUpdate || layer.width !== size.x || layer.height !== size.y) {
      eye.layers.set(1)
      layer.setSize(size.x, size.y)
      renderer.setRenderTarget(layer)
      renderer.render(scene, eye)
      renderer.setRenderTarget(null)
      eye.layers.set(0)
      valid = true
    }
    plate.visible = true
  }
  return { add, prepare }
}
