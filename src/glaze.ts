import * as T from 'three'

// The district shaders paint directly into the display palette. The alpha
// channel carries water ripples below .74 and lamp coverage in sheltered
// districts between .78 and .95. Daylight surfaces use the full value.
export function makeGlaze(renderer: T.WebGLRenderer) {
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const device = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  const software = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i.test(device)
  const size = new T.Vector2()
  const buffer = new T.WebGLRenderTarget(1, 1, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapNearestFilter,
    depthTexture: new T.DepthTexture(1, 1),
  })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const projection = new T.Matrix4()
  const up = new T.Vector3()
  const quad = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.ShaderMaterial({
      uniforms: {
        sceneColor: { value: buffer.texture },
        sceneDepth: { value: buffer.depthTexture },
        size: { value: size },
        district: { value: 1 },
        aerial: { value: 0 },
        coverage: { value: false },
        lens: { value: projection },
        up: { value: up },
      },
      depthTest: false,
      depthWrite: false,
      vertexShader: `varying vec2 coord;
    void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader: `
   varying vec2 coord;
   uniform sampler2D sceneColor,sceneDepth;
   uniform vec2 size;
   uniform float district, aerial;
   uniform bool coverage;
   uniform mat4 lens;
   uniform vec3 up;
   float distanceAt(float sampleZ){
     float z=sampleZ*2.-1.;
     return lens[3][2]/(z+lens[2][2]);
   }
   // March the reflected ray through this frame's depth, taking short steps
   // along hulls and progressively longer steps toward distant banks.
   vec3 reflection(vec3 col,float ripple,float swell,float range){
     vec2 focal=vec2(lens[0][0],lens[1][1]);
     float distant=smoothstep(130.,328.,range);
     vec3 origin=vec3((coord*2.-1.)/focal,-1.)*range;
     vec3 ray=reflect(normalize(origin),up);
     // At water level the opposite wall is much farther down the ray
     // than a boat hull. Stretch the later samples, keeping the near ones
     // and the tap count. Wave slopes break up the vertical reflections.
     float angle=abs(dot(ray,up));
     float grazing=1.-smoothstep(.16,.68,angle);
     // Camera elevation relative to this particular pool, in view space.
     float low=(1.-smoothstep(7.,23.,abs(dot(origin,up))))*(1.-smoothstep(20.,64.,range));
     // Use connected, world-anchored disturbances instead of a fixed
     // projected step edge. The shorter ripples slide the reflected
     // silhouette sideways, the broader swell moves it along the bank.
     float fine=ripple-.41;
     float roll=clamp(swell-.41,-.09,.09);
     float reach=.24+clamp(.65*fine-.37*roll,-.083,.095);
     vec2 scatter=vec2(.246*fine-.136*roll,(.052+.185*grazing)*roll+.098*fine);
     scatter+=low*vec2(.124*fine+.076*roll,.105*fine-.178*roll);
     for(int i=0;i<11;i++){
       vec3 q=origin+ray*reach;
       vec2 slope=scatter*min(1.,.18*reach);
       vec2 uv=.5-.5*q.xy*focal/q.z+slope;
       if(q.z>=0. || any(greaterThan(abs(uv-.5),vec2(.5))))break;
       float gap=-q.z-distanceAt(textureLod(sceneDepth,uv,0.).r);
       if(gap>0. && gap<.58*reach+.29){
          // Reproject to the depth of the wall instead of using the far
          // end of each step. This keeps reflected banks in one piece.
          float contact=max(.0,reach-.87*gap/max(.25,-ray.z));
          vec3 bank=origin+ray*contact;
          vec2 st=.5-.5*bank.xy*focal/bank.z+slope;
          vec4 hit=textureLod(sceneColor,st,1.);
          if(hit.a>.73){
            float strength=(.52-.31*angle)*(1.-smoothstep(8.,82.+127.*grazing,contact));
            float confidence=smoothstep(.73,.98,hit.a)*(1.-smoothstep(.21,.56,gap/(reach+.64)));
            strength*=confidence*(1.-smoothstep(.45,.5,max(abs(st.x-.5),abs(st.y-.5))));
            // Preserve the reflection at a hull or a cliff's foot. Farther
            // from contact, a low view sees the bank broken by small waves.
            float spread=low*smoothstep(1.5,15.,contact);
            strength*=1.-spread*(.43+.32*smoothstep(.035,.18,abs(fine)));
            float foam=(1.-smoothstep(.2,1.79,contact))*smoothstep(.36,.525,ripple);
            vec3 tint=hit.rgb*vec3(.785,.825,.904)+vec3(.001,.027,.049);
            col=mix(col,tint,strength*(1.-distant));
            col+=vec3(.214,.267,.255)*foam*(1.-distant);
            break;
          }
       }
       reach=reach*(1.638+.231*grazing)+.09;
     }
     return col;
   }
   float value(vec3 rgb){return dot(rgb,vec3(.27,.60,.13));}
   vec3 sampleAt(vec2 uv){return textureLod(sceneColor,uv,0.).rgb;}

   // Estimate contact at creases from paired depth samples. A tilted flat
   // wall has opposing depth changes and contributes no darkening.
   float crease(vec2 stepUV,float centerZ,float radius){
      float a=centerZ-distanceAt(textureLod(sceneDepth,coord+stepUV,0.).x);
      float b=centerZ-distanceAt(textureLod(sceneDepth,coord-stepUV,0.).x);
      vec2 t=vec2(a,b)/radius;
      vec2 w=1.-smoothstep(vec2(.8),vec2(4.),abs(t));
      return clamp(dot(clamp(t,vec2(-1.),vec2(1.)),w)-.048,0.,1.);
   }
   // The map's marks are already painted into the relief. Preserve the
   // central texel and bring out shading at two scales. Limit the gain on
   // abrupt changes so shorelines don't acquire a bright fringe.
   vec3 landscape(vec3 c,float narrow,float broad){
     vec3 soft=textureLod(sceneColor,coord,1.).rgb;
     float key=value(c);
     float detail=clamp(key-narrow,-.06,.06)*.48+clamp(narrow-broad,-.086,.086)*.28;
     float edge=smoothstep(.04,.132,abs(key-narrow));
     c=mix(c,soft,(coverage ? .21 : .50)*edge)+detail*(1.-edge);
     c+=vec3(.009,.01,.021)*(1.-smoothstep(.03,.24,key));
     return c;
   }

   void main(){
     ivec2 center=ivec2(gl_FragCoord.xy);
     vec4 raw=texelFetch(sceneColor,center,0);
     // These two scales supply both architectural glow and hill shading.
     vec4 narrow=textureLod(sceneColor,coord,2.);
     vec3 pool=narrow.rgb;
     float nearLight=value(pool);
     vec4 broad=textureLod(sceneColor,coord,4.);
     vec3 field=broad.rgb;
     float illumination=value(field);
     vec3 terrain=vec3(0.);
     if(aerial>0.){
       terrain=landscape(raw.rgb,nearLight,illumination);
       // The uniform blend has reached its endpoint. No depth, reflection
       // or directional strokes remain visible at this scale.
       if(aerial>=1.){
         gl_FragColor=vec4(terrain,1.);
         return;
       }
     }
     float range=distanceAt(texelFetch(sceneDepth,center,0).r);
     float close=1.-smoothstep(70.,194.,range);
     vec2 pixel=1./size;
     vec3 c=raw.rgb;
     // Resolve stair steps along the contour in a symmetric footprint.
     // Flat stone and sky keep their original, world-space brushwork.
     ivec2 lo=max(center-ivec2(1),ivec2(0)),hi=min(center+ivec2(1),ivec2(size)-1);
     vec3 ne=texelFetch(sceneColor,hi,0).rgb,sw=texelFetch(sceneColor,lo,0).rgb;
     vec3 nw=texelFetch(sceneColor,ivec2(lo.x,hi.y),0).rgb;
     vec3 se=texelFetch(sceneColor,ivec2(hi.x,lo.y),0).rgb;
     vec2 gradient=.5*vec2(value(ne+se-sw-nw),value(ne+nw-sw-se));
     float power=dot(gradient,gradient);
     vec2 axis=vec2(-gradient.y,gradient.x)*inversesqrt(power+.002);
     vec2 stepUV=axis*pixel*.90;
     vec3 centerLine=.5*(sampleAt(coord-stepUV)+sampleAt(coord+stepUV));
     vec3 neighborhood=.25*(ne+sw+nw+se);
     float crest=abs(value(c-neighborhood));
     float edge=smoothstep(.0012,.035,power);
     float tip=smoothstep(.053,.21,crest);
     vec3 col=mix(c,centerLine,(coverage ? .134 : .57)*edge);
     col=mix(col,neighborhood,(coverage ? .039 : .211-.042*close)*tip);
     // Restrict isolated, nearly white glints against dark trim. Connected
     // highlights and saturated light retain their original intensity.
     float surround=value(max(max(ne,nw),max(se,sw)));
     float pin=smoothstep(.24,.55,min(c.r,min(c.g,c.b))-surround);
     col*=1.-.29*pin*(1.-smoothstep(.24,.51,nearLight))*district;
     if(raw.a<.722 && range<328.){
       col=reflection(col,raw.a,narrow.a,range);
       vec3 tint=mix(vec3(.846,.919,.966),vec3(1.,.995,.968),smoothstep(.24,.81,value(col)));
       col*=mix(tint,vec3(1.),smoothstep(130.,328.,range));
     }

     // Shade the inside of a join. Use a short footprint so the effect
     // dies away before individual ledges are thinner than a pixel.
     if(range<270.&&raw.a>.82&&district>0.){
       float scale=clamp(.004*size.y,2.,7.);
       vec2 st=pixel*scale;
       float extent=max(.14,range*scale*2./(size.y*lens[1][1]));
       float under=crease(vec2(st.x,0.),range,extent)+crease(vec2(0.,st.y),range,extent);
       col*=1.-vec3(.032,.030,.024)*under*district*(1.-smoothstep(84.,246.,range));
     }

     // Two soft footprints contain the fraction of light-emitting paint.
     // Reflect its actual hue into nearby dark surfaces. A bright sky or
     // a whitewashed wall alone cannot trigger the effect.
     float sheltered=smoothstep(.751,.779,raw.a)*(1.-smoothstep(.943,1.,raw.a))
                    *(1.-smoothstep(166.,362.,range))*district;
     vec3 interior=col;
     if(sheltered>0.){
       vec2 lamps=clamp((vec2(240.)-255.*vec2(narrow.a,broad.a))/40.,0.,1.);
       lamps*=smoothstep(vec2(.205),vec2(.52),vec2(max(max(pool.r,pool.g),pool.b),
                                                       max(max(field.r,field.g),field.b)));
       vec3 spill=pool*lamps.x*.323+field*lamps.y*.48;
       interior+=spill*smoothstep(.795,.94,raw.a)*(1.-smoothstep(.14,.66,value(col)));
       interior+=vec3(.008,.004,.014)*(1.-smoothstep(.048,.22,value(col)));
       interior*=1.-.19*smoothstep(.19,.5,dot(coord-.5,coord-.5));
     }
     // Collect light from broad, bright patches. Confine the blue spill
     // to luminous details on solid surfaces, away from sky and water.
     float sky=smoothstep(720.,1600.,range);
     float land=(1.-sky)*district;
     // Recesses catch the light of nearby facades. Fade this in with
     // distance so a row of windows reads as one shaded plane. Keep
     // the dark trim on isolated foreground silhouettes.
     float solid=land*smoothstep(.72,.97,raw.a);
     float bank=solid*smoothstep(54.,208.,range);
     float indirect=clamp(.68*nearLight+.32*illumination-value(col),0.,.29);
     col+=vec3(.216,.242,.234)*bank*indirect;
     // Only saturated cyan sources scatter light into adjacent pigment.
     // The blue component of natural wall shade stays on its own plane.
     float cyan=min(pool.b-pool.r,pool.g-pool.r);
     float aura=smoothstep(.215,.47,cyan)*smoothstep(.496,.793,pool.b);
     col+=vec3(.056,.156,.217)*aura*solid;
     float key=value(col);
     float shade=1.-smoothstep(.16,.54,key);
     float sun=smoothstep(.44,.81,key);
     float glint=max(0.,nearLight-key)*smoothstep(.5,.84,nearLight);
     float glow=max(0.,illumination-key)*smoothstep(.38,.8,illumination);
     col=mix(vec3(key),col,1.-.065*close-.067*sky*district);
     col+=vec3(.029,.013,-.012)*land*(1.-shade);
     col+=vec3(1.,.886,.725)*(.047*glint+.081*glow);
     col+=(key-.38)*(.081*close+.014*land);
     col+=vec3(.037,.028,.004)*sun*land;
     col+=vec3(.016,.01,.003)*shade*close;
     vec2 delta=coord-.5;
     col*=1.-.112*close*smoothstep(.13,.5,dot(delta,delta));
     vec3 over=max(vec3(0.),col-.82);
     col-=over*over/(over+.45);
     col+=vec3(.013,.014,.024)*(1.-smoothstep(.036,.265,key));
     gl_FragColor=vec4(mix(mix(col,interior,sheltered),terrain,aerial),1.);
   }`,
    }),
  )
  quad.frustumCulled = false

  // The scene pass already resolves multisampled depth. Only on a pick,
  // copy one texel's float bits to a portable RGBA8 readback target.
  const sample = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
  const texel = new T.Vector2()
  const bytes = new Uint8Array(4)
  const result = new DataView(bytes.buffer)
  const probe = new T.Mesh(
    quad.geometry,
    new T.ShaderMaterial({
      uniforms: { sceneDepth: { value: buffer.depthTexture }, texel: { value: texel } },
      depthTest: false,
      depthWrite: false,
      blending: T.NoBlending,
      toneMapped: false,
      vertexShader: quad.material.vertexShader,
      fragmentShader: `
        uniform highp sampler2D sceneDepth;
        uniform ivec2 texel;
        void main(){
          uint bits=floatBitsToUint(texelFetch(sceneDepth,texel,0).r);
          uvec4 bytes=uvec4(bits,bits>>8u,bits>>16u,bits>>24u)&255u;
          gl_FragColor=vec4(bytes)/255.;
        }`,
    }),
  )
  probe.frustumCulled = false

  function depthAt(ndcX: number, ndcY: number): number | undefined {
    if (
      !(Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1) ||
      !size.x ||
      !size.y ||
      gl.isContextLost() ||
      size.x !== gl.drawingBufferWidth ||
      size.y !== gl.drawingBufferHeight
    )
      return
    texel.set(
      Math.min(size.x - 1, Math.floor((ndcX + 1) * 0.5 * size.x)),
      Math.min(size.y - 1, Math.floor((ndcY + 1) * 0.5 * size.y)),
    )
    const target = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace()
    const mip = renderer.getActiveMipmapLevel()
    bytes.fill(255)
    try {
      renderer.setRenderTarget(sample)
      renderer.render(probe, camera)
      renderer.readRenderTargetPixels(sample, 0, 0, 1, 1, bytes)
    } catch {
      return
    } finally {
      renderer.setRenderTarget(target, face, mip)
    }
    const depth = result.getFloat32(0, true)
    if (!(depth >= 0 && depth < 1)) return
    // Invert the last displayed projection in double precision. This is
    // forward depth along the camera axis for either projection type.
    const m = projection.elements
    const z = depth * 2 - 1
    const distance = (m[14] - z * m[15]) / (m[10] - z * m[11])
    return Number.isFinite(distance) && distance > 0 ? distance : undefined
  }

  function render(scene: T.Scene, eye: T.Camera) {
    renderer.getDrawingBufferSize(size)
    // Reserve hardware edge samples for 1x displays at modest sizes. On
    // dense displays resolve edges in the stroke pass to bound GPU memory.
    if (buffer.width !== size.x || buffer.height !== size.y) {
      buffer.samples =
        !software && renderer.getPixelRatio() < 1.4 && size.x * size.y <= 2000000
          ? Math.min(renderer.capabilities.maxSamples, 4)
          : 0
      buffer.setSize(size.x, size.y)
      quad.material.uniforms.coverage.value = buffer.samples > 0
    }
    quad.material.uniforms.district.value = 1 - T.MathUtils.smoothstep(eye.position.y, 136, 420)
    // Make the crossover independent of input, frame rate and canvas size.
    quad.material.uniforms.aerial.value = T.MathUtils.smoothstep(eye.position.y, 900, 4900)
    renderer.setRenderTarget(buffer)
    renderer.render(scene, eye)
    projection.copy(eye.projectionMatrix)
    up.set(0, 1, 0).transformDirection(eye.matrixWorldInverse)
    renderer.setRenderTarget(null)
    renderer.render(quad, camera)
  }
  return Object.assign(render, { depthAt })
}
