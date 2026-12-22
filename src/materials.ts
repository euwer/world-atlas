import * as T from 'three'
import { horizonPaint } from './atmosphere.ts'

// All lighting is in world space. The static field stores sqrt(distance to
// land / 16), terrain visibility to the sun, and height / 10 in RGB.
export const shared = `
uniform sampler2D field;
varying vec3 world;
vec2 atlasUV(){return vec2(world.x/200.+.5,.5-world.z/110.);}
float hash(vec2 p){
 vec3 p3=fract(vec3(p.xyx)*.1031);
 p3+=dot(p3,p3.yzx+33.33);
 return fract((p3.x+p3.y)*p3.z);
}
float noise(vec2 p){
 vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1)),f.x),f.y);
}
float fbm(vec2 p){
 mat2 m=mat2(1.63,1.24,-1.24,1.63);
 float f=.5*noise(p);p=m*p; f+=.25*noise(p);p=m*p;f+=.125*noise(p);p=m*p;return f+.0625*noise(p);
}
`
export function ocean(field: T.Texture) {
  const material = new T.ShaderMaterial({
    uniforms: { field: { value: field } },
    vertexShader: `varying vec3 world;
  void main(){vec4 v=modelMatrix*vec4(position,1.);world=v.xyz;gl_Position=projectionMatrix*viewMatrix*v;}`,
    fragmentShader:
      shared +
      `
  void main(){
   vec2 p=world.xz;
   vec2 uv=atlasUV();
   vec3 data=texture2D(field,uv).rgb;
   float border=max(abs(world.x)-100.,abs(world.z)-55.);
   data=mix(data,vec3(1.,1.,0.),smoothstep(0.,11.,border));
   float d=data.r*data.r*16.;

   vec2 gust = vec2(fbm(.044*p+9.),fbm(.065*p+74.));
   float roll=fbm(p*.067+gust*2.35);
   float tide=fbm(p*.55+gust*7.);
   float rim=d*(.37+1.42*roll);
   vec3 col=mix(vec3(.073,.099,.117),vec3(.18,.265,.31),exp(-rim*.107));
   col+=vec3(.052,.069,.079)*(roll-.41)*2.1;
   col+=vec3(.033,.055,.062)*(tide-.43);
   // Coastal caustics break into fragments where the shelf is shallow.
   col+=vec3(.035,.081,.087)*exp(-rim*.58)*(.16+.96*tide);
   col+=vec3(.044,.071,.104)*exp(-rim*4.)*(.06+.7*roll);
   float fog=smoothstep(.37,.84,roll+.19*(tide-.5));
   float cover=smoothstep(.11,.87,gust.x+(tide-.48)*.35);
   col=mix(col,vec3(.6,.68,.71),fog*cover*.32);
   float ripple=fbm(vec2(p.x*3.,p.y*9.)+gust*6.);
   float fleck=smoothstep(.75,.92,ripple);
   col+=vec3(.23,.29,.31)*(fleck+.16*(ripple-.47));
   col*=.9+.10*data.g;
   float fine=hash(gl_FragCoord.xy)-.5;
   gl_FragColor=vec4(col+fine*.017,1.);
  }`,
  })
  const mesh = new T.Mesh(new T.PlaneGeometry(800, 800), material)
  mesh.rotation.x = -Math.PI / 2
  return mesh
}
// One small, periodic field supplies all surface marks. The first pair
// encodes broken color and the light across its leading edge. The second
// pair gives the independent marks of smaller tufts and layers of rock.
// Mips integrate the strokes as the ground recedes, including at a grazing
// angle. All land meshes on a renderer share the same texture.
function makeGroundPigment() {
  const size = 256
  const cells = new Uint8Array(size * size * 4)
  let seed = 539
  for (let i = 0; i < cells.length; i += 4) {
    seed = Math.imul(seed, 1664525) + 1013904223
    cells[i] = seed >>> 24
    seed = Math.imul(seed, 1664525) + 1013904223
    cells[i + 2] = seed >>> 24
  }
  for (let i = 0; i < cells.length; i += 4) {
    const next = (i + 4 * (size + 1)) % cells.length
    const prev = (i + cells.length - 4 * (size + 1)) % cells.length
    cells[i + 1] = (255 + cells[next] - cells[prev]) >> 1
    cells[i + 3] = (255 + cells[next + 2] - cells[prev + 2]) >> 1
  }
  const texture = new T.DataTexture(cells, size, size)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.generateMipmaps = texture.needsUpdate = true
  return texture
}

const groundPigment = makeGroundPigment()

export function paintLand(
  group: T.Object3D,
  field: T.Texture,
  pigmentMap: T.Texture | null,
  meters = 1,
  origin?: [number, number],
  inset?: number,
  biomes: T.Texture | null = null,
  cuts: { origin: T.Vector3; span: T.Vector4 }[] = [],
  canal?: { level: number; divide: number },
  chartFrame?: T.Vector3,
) {
  const stoneFaces = group.userData.terrain === true
  const material = new T.ShaderMaterial({
    lights: true,
    defines: { ...(origin ? { REGIONAL: 1 } : {}), OPENINGS: cuts.length },
    uniforms: {
      ...T.UniformsUtils.clone(T.UniformsLib.lights),
      extent: { value: new T.Vector2((inset || 0) * 100, (inset || 0) * 55) },
      meters: { value: meters },
      chartFrame: { value: chartFrame ?? new T.Vector3(0, 0, meters) },
      offset: { value: new T.Vector2(...(origin || [0, 0])) },
      pigmentMap: { value: pigmentMap },
      biomeField: { value: biomes },
      pigmentGrain: { value: groundPigment },
      openings: { value: cuts },
      stoneFaces: { value: stoneFaces },
      basin: { value: new T.Vector2(canal?.level ?? 0, -(canal?.divide ?? 0)) },
      field: { value: field },
    },
    vertexColors: true,
    side: T.DoubleSide,
    vertexShader: `
   #include <common>
   #include <shadowmap_pars_vertex>
   uniform float meters;
   uniform vec2 offset,extent;
   varying vec3 world,base,norm,point;
   void main(){
     vec4 v=modelMatrix*vec4(position,1.);
     point=v.xyz;
     #ifdef REGIONAL
     // Only compress distant peaks above the coastal datum at low eye
     // heights. Release the full relief as the camera clears the peaks.
     vec2 outside=max(abs(v.xz)-extent,vec2(0.));
     float reliefScale=smoothstep(0.,640.,length(outside))*
                       (1.-smoothstep(175.,1810.,cameraPosition.y));
     float datum = max(v.y,18.);
     v.y = mix(v.y,18.+(datum-18.)*.104,reliefScale*step(18.,v.y));
     #endif
     world=v.xyz/meters+vec3(offset.x,0.,-offset.y); base=color.rgb;
     vec3 transformedNormal=normalMatrix*normal;
     norm=transformDirectionByInverseViewMatrix(transformedNormal,viewMatrix);
     vec4 worldPosition=v;
     #include <shadowmap_vertex>
     gl_Position=projectionMatrix*viewMatrix*v;
   }`,
    fragmentShader: `
   #include <common>
   #include <shadowmap_pars_fragment>
   uniform float meters;
   uniform vec2 offset,extent;
   uniform bool receiveShadow;
   uniform vec2 basin;
   uniform bool stoneFaces;
   uniform vec3 chartFrame;
   #include <shadowmask_pars_fragment>
   varying vec3 world,base,norm,point;
   uniform sampler2D field,pigmentMap,biomeField,pigmentGrain;
   #if OPENINGS > 0
    struct Opening {vec3 origin; vec4 span;};
    uniform Opening openings[OPENINGS];
   #endif

   ${horizonPaint}
   // Two different survey grids describe the same physical surface.
   // Their blue channels differ: local tree cover vs. regional climate.
   // Decode the broad pigments first. Finer paint below is always in metres.
   struct Ground {
     vec3 color;
     float rock;
     float grove;
     float sand;
     float ice;
     float cold;
     float river;
     float climate;
   };
   Ground groundAt(vec3 dye,vec2 uv,float sun,vec2 fieldData) {
     Ground g=Ground(dye,0.,0.,0.,0.,0.,0.,0.);
     if(textureSize(pigmentMap,0).x<2){
       g.color*=.78+.25*sun;
       return g;
     }
     #ifdef REGIONAL
       vec3 stroke=texture2D(pigmentMap,uv).rgb;
       // The continental albedo is shaded from the same elevation field
       // as the mesh. Keep its narrow sounds and riverbanks visible from
       // above, leaving the finer brushwork to the near material.
       vec3 paint=dye;
       if(textureSize(biomeField,0).x>1)paint=texture2D(biomeField,uv).rgb;
       g.sand=1.-smoothstep(.07,.46,stroke.b);
       g.cold=smoothstep(.505,.85,stroke.b);
       g.ice=smoothstep(.74,.988,stroke.b);
       g.rock=smoothstep(.38,.93,stroke.r);
       g.river=1.-smoothstep(.088,.315,stroke.r);
       g.grove=smoothstep(.0,.118,paint.g-paint.r)*(1.-g.rock);
       g.climate=clamp((paint.r-paint.b)*2.6-.36-.9*g.grove,-1.,1.);
       float closeLand=1.-smoothstep(2200.,10400.,cameraPosition.y);
       float high=smoothstep(8300.,23000.,cameraPosition.y);
       float ridge=(stroke.g-.51)*2.1;
       vec3 pigment=mix(paint,dye,.17*closeLand);
       pigment*=1.+closeLand*(.11*(sun-.615)+.083*ridge+.08*(fieldData.x-1.));
       vec3 air=vec3(.243,.318,.355);
       pigment=mix(pigment,air,high*(.028+.135*g.ice));
       g.color=pigment*(1.-high*.055);
       return g;
     #else
       vec2 grid=.5+asinh(vec2(world.x,-world.z)/21.)/vec2(4.52928389,3.38111822);
       // The local survey resolves small tree canopies. Prefilter those
       // marks into woodland masses before they shrink to subpixel noise.
       float high=smoothstep(1200.,6100.,cameraPosition.y);
       vec3 stroke=texture2D(pigmentMap,grid,high*1.72).rgb;
       g.grove=smoothstep(.133,.913,stroke.b);
       vec3 grass=mix(vec3(.527,.538,.282),vec3(.206,.334,.193),g.grove);
       vec3 rock=mix(vec3(.58,.483,.367),vec3(.386,.352,.296),g.grove*.74);
       vec3 bed=mix(grass,dye,.215);
       g.rock=smoothstep(.381,.93,stroke.r);
       g.river=1.-smoothstep(.088,.315,stroke.r);
       float relief=(stroke.g-.51)*2.1;
       bed=mix(bed,mix(rock,dye,.207),g.rock*.93);
       bed=mix(bed,vec3(.618,.677,.712),g.ice*.82);
       float light=.978+(.341-.12*g.ice)*relief+(.072+.039*g.rock)*(sun-.615);
       light*=.886+.114*fieldData.x;
       vec3 col=bed*light+vec3(.058,.042,.022)*max(relief,0.);
       col+=vec3(.018,.034,.054)*max(-relief,0.);
       col+=vec3(.05,.043,.035)*g.rock*smoothstep(.35,.91,relief);
       g.color=col;
       return g;
     #endif
   }

   vec4 pigment(vec2 metres){
     return texture2D(pigmentGrain,metres/256.)-.5;
   }

   #ifndef REGIONAL
   // Carry the same long beds around corners. A pair of projections
   // keeps the grain on the intact face of steep and oblique cuts.
   vec3 limestone(vec3 m,vec3 n,float sun,float sea,vec4 bank,vec4 fold,float width,vec3 dye,vec4 grain) {
     vec2 w=n.zx*n.zx;
     float height=m.y+dot(m.xz,vec2(.061,-.092))+3.7*bank.r+2.1*fold.g;
     vec2 along=m.xz+vec2(.115,-.138)*height;
     vec4 x=textureLod(pigmentGrain,vec2(.145*along.x,.21*height)/256.,0.);
     vec4 z=textureLod(pigmentGrain,vec2(.145*along.y,.21*height)/256.,0.);
     vec4 slab=mix(x,z,w.y/(w.x+w.y+.001))-.5;
     float bed=height+.86*slab.r+.29*slab.a;
     vec2 strata=vec2(.024*m.x+.031*m.z+.6*slab.a,.247*bed);
     vec4 stratum=textureLod(pigmentGrain,strata/256.,0.)-.5;
     // Stagger the short marks across the dominant face and turn the
     // fine chisel marks diagonally through the bedding.
     float side=w.x>w.y?along.x:along.y;
     vec2 uv=vec2(side+.47*slab.b,bed+.22*slab.r);
     float lod=log2(max(.001,width));
     vec4 cleft=textureLod(pigmentGrain,uv*vec2(.94,.647)/256.,lod+.1)-.5;
     vec2 u=mat2(.926,.378,-.378,.926)*uv+.23*cleft.rb;
     vec4 chips=textureLod(pigmentGrain,u*vec2(.77,2.38)/256.,lod+1.4)-.5;
     vec4 run=textureLod(pigmentGrain,(uv*vec2(4.44,3.38)+chips.rb)/256.,lod+2.43)-.5;
     float detail=1.-smoothstep(.2,.8,width);
     float facet=slab.g+.46*cleft.a+.21*run.g;
     float block=smoothstep(-.043,.061,facet+.31*slab.r);
     float band=stratum.r+.36*slab.r+.26*cleft.r+.21*chips.g;
     float bench=smoothstep(-.073,.027,band);
     float recess=1.-smoothstep(.047,.139,abs(band+.115));
     float lip=1.-smoothstep(.019,.087,abs(band-.046));
     float joint=slab.b+.235*cleft.b+.046*run.b;
     float deep=(1.-smoothstep(.013,.057,abs(joint)))*smoothstep(-.13,.22,slab.r+cleft.g);
     float sunlit=smoothstep(.054,.946,sun+.31*facet+.21*stratum.g);
     float patina=smoothstep(-.23,.24,.68*slab.r+.61*bank.b+.56*chips.r+.24*run.a);
     float ridge=smoothstep(-.076,.05,chips.g+.55*chips.a+.24*cleft.g+.32*run.r);
     float light=.566*sunlit+.116*block+.159*bench+.067*ridge+.038;
     light+=.129*(stratum.g+.57*cleft.g+.42*chips.b+.655*run.g);
     light-=.153*recess*(.54+.46*block);
     float cool=1.-smoothstep(.13,.41,light);
     vec3 stone=mix(vec3(.129,.123,.144),vec3(.805,.683,.505),light);
     stone+=vec3(.021,.048,.083)*cool;
     stone+=vec3(.089,.043,.005)*(patina-.42);
     stone*=1.-.255*deep*detail;
     stone+=vec3(.191,.153,.102)*lip*(.34+.66*sunlit)*detail*smoothstep(-.34,.14,cleft.a+slab.b);
     if(stoneFaces){
       // Retain mineral caps and the baked shadow of each detached
       // ledge. Flat caps take their finer grain from the overhead map.
       float up=smoothstep(.5,.91,abs(n.y));
       vec3 face=dye*(.592+.446*sunlit+.153*grain.g+.128*bank.b);
       face+=vec3(.029,.044,.067)*(1.-sunlit);
       stone=mix(stone,face,.33+.5*up);
       stone*=.69+.41*smoothstep(.146,.684,dot(dye,vec3(.3,.56,.14)));
     }
     float lichen=smoothstep(.15,.43,slab.a+.56*cleft.r+.28*chips.a);
     stone=mix(stone,vec3(.182,.247,.155)*(.84+.51*sunlit),lichen*.4);
     // The first wet ledge picks up the diffuse blue-green of the basin.
     // The reflected fill recedes gradually beneath the overhang.
     float rise=m.y-sea+1.19*slab.r+.49*run.r;
     float dry=smoothstep(.14,3.16,rise);
     float bounce=(1.-smoothstep(1.1,9.6,rise))*(.54+.46*max(0.,1.-n.y));
     vec3 wet=stone*vec3(.35,.404,.489)+vec3(.052,.085,.112);
     stone=mix(wet,stone,dry)+vec3(.009,.039,.061)*bounce*(1.-.6*sunlit);
     return stone;
   }
   #endif

   void main(){
     vec2 uv=vec2(.5+world.x/200.,.5-world.z/110.);
     vec3 dye=pow(max(base,vec3(.0001)),vec3(.4545));
     float shadow=getShadowMask();
     vec3 n=normalize(norm);
     #ifndef REGIONAL
     if(stoneFaces&&!gl_FrontFacing)n=-n;
     #endif
     float sun=dot(n,normalize(vec3(-.84,.68,-.25)));
     #ifdef REGIONAL
     Ground g=groundAt(dye,uv,sun,texture2D(field,uv).gb);
     #else
     Ground g=Ground(dye,1.,0.,0.,0.,0.,0.,0.);
     if(!stoneFaces)g=groundAt(dye,uv,sun,texture2D(field,uv).gb);
     #endif
     vec3 m=point;
     // Color and illumination are anchored to the survey, independent of
     // its UV density. Let the moving footprint choose how many marks fit.
     vec2 ground=m.xz;
     vec2 sweep=mat2(.91,.42,-.42,.91)*ground;
     vec4 mass=pigment(ground*.0107);
     vec4 bank=pigment(sweep*vec2(.041,.063)+mass.rb*1.52);
     vec4 blade=pigment(ground*vec2(.152,.224)+bank.rb*1.26);
     vec4 grain=pigment(sweep*vec2(.49,.82)+blade.rb*.84);
     // The low skyline uses compressed peaks. Fog and surface footprint
     // follow the rendered position, while pigments stay on the original rock.
     vec3 toEye=cameraPosition-vec3(m.x,world.y*meters,m.z);
     vec3 ray=normalize(toEye);
     float width=length(toEye)*max(length(dFdx(ray)),length(dFdy(ray)));
     float chart=smoothstep(2700.,10800.,cameraPosition.y);
     float close=1.-smoothstep(4.,22.,width);
     #ifdef REGIONAL
       vec2 chartXZ=world.xz;
     #else
       vec2 chartXZ=m.xz/chartFrame.z+chartFrame.xy;
     #endif
     if(extent.x>0.){
       // At the shared mesh edge only its vertex pigments are guaranteed
       // to match. Taper out the independent map channels, never the brush.
       vec2 margin=abs(m.xz)-extent;
       float toBorder=max(margin.x,margin.y);
       float gap=abs(toBorder);
       float blend=smoothstep(6.,354.+210.*mass.b+91.*bank.r,gap);
       vec3 commonColor=mix(vec3(.39,.441,.241),dye,.44);
       g.color=mix(commonColor,g.color,blend);
       // One continental paint layer spans both grids. Its coastline
       // includes the actual city survey. Use it on both sides of the
       // join, with a wide overlap into the surrounding mountains.
       float survey=smoothstep(1200.,6100.,cameraPosition.y);
       if(survey>0. && textureSize(biomeField,0).x>1){
         vec2 chartUV=.5+chartXZ/vec2(200.,-110.);
         vec3 terrain=texture2D(biomeField,chartUV).rgb;
         float dry=smoothstep(.04,.23,max(terrain.r,terrain.g));
         float weight=survey*(1.-smoothstep(0.,590.,toBorder));
         g.color=mix(g.color,mix(commonColor,terrain,dry),.87*weight);
       }
       g.grove=mix(.36,g.grove,blend);
       g.rock*=blend;
       g.river*=blend;
       g.sand*=blend;
       g.cold*=blend;
       g.ice*=blend;
       g.climate*=blend;
       n=normalize(mix(vec3(0.,1.,0.),n,smoothstep(6.,121.,gap)));
       sun=dot(n,normalize(vec3(-.84,.68,-.25)));
     }

     float slope=1.-clamp(n.y,0.,1.);
     float stone=max(g.rock,smoothstep(.094,.485,slope));
     float grove=g.grove*(1.-g.sand)*(1.-stone)*(1.-g.ice);
     float wash=.68*mass.r+.32*bank.r;
     float marks=bank.b*.34+blade.b*.49+grain.b*.24;
     float recess=mass.b*.45+bank.r*.56+marks*.48;
     float lee=mass.g*.4+bank.a*.51+blade.g*.55+grain.a*.37;

     // Let broad crown shadows break into clusters toward the clearings.
     // Cool valleys support denser woods, dry grass takes a yellow edge.
     float hills=1.-max(stone,max(g.sand,g.ice));
     float humid=smoothstep(.055,.48,-g.climate);
     float leaves=smoothstep(.013,.342,recess+.23*grove);
     vec3 green=mix(vec3(.131,.236,.119),vec3(.074,.207,.184),max(g.cold,humid));
     vec3 col=mix(g.color,green,leaves*hills*(.46+.28*grove)*close);
     float clumps=smoothstep(.019,.292,.63*blade.r+.37*grain.b+bank.b*.36);
     vec3 leaf=mix(vec3(.093,.088,.024),vec3(.059,.121,.064),humid);
     col+=leaf*(clumps-.25)*hills*(.48+.92*grove)*close;
     col+=vec3(.096,.065,.028)*close*hills*smoothstep(.133,.38,marks+wash*.61);
     col*=1.+.139*wash+close*(.295*marks+.128*bank.r+(.245+.21*grove)*lee)*
          (1.-.49*max(stone,g.sand));

     // On open sand, give the slip face a narrow edge of light. The
     // pigment field bends the crest and breaks the length of each dune.
     float wind=.0065*sweep.y+.61*mass.r+.336*mass.a+.04*bank.b;
     float spread=fwidth(wind);
     float desert=g.sand*(1.-stone)*(1.-g.river);
     if(desert>0.){
       float crest=fract(wind)-.5;
       float resolve=1.-smoothstep(.085,.245,spread);
       float face=crest/(.037+spread+abs(crest));
       float dune=face*(1.-smoothstep(.026,.46,abs(crest)))*resolve;
       float exposed=smoothstep(-.275,.24,mass.b+.22*g.climate);
       col+=vec3(.132,.106,.056)*desert*dune*(.2+.8*exposed);
       col+=vec3(.079,.058,.031)*close*desert*(bank.a+.51*blade.g);
     }

     if(extent.x>0.){
       // Oblique cuts run down the faces instead of horizontal rings on
       // every peak. Project from both sides, blending by slope normal.
       vec2 west=mat2(.917,-.398,.398,.917)*m.zy;
       vec2 north=mat2(.891,.454,-.454,.891)*m.xy;
       vec4 along=pigment(west*vec2(.067,.021)+mass.rb);
       vec4 across=pigment(north*vec2(.058,.024)+mass.br);
       vec3 weights=n*n;
       vec4 fold=weights.x*along+weights.z*across+weights.y*bank;
       float fault=fold.r+.26*fold.a+.28*mass.r+.185*marks;
       float feather=.052+.58*fwidth(fault);
       float edge=2.*feather*fault/(fault*fault+feather*feather);
       edge*=1.-smoothstep(.065,.238,feather);
       float split=smoothstep(.07,.298,fold.g+.32*fold.a+.25*blade.a);
       float lit=smoothstep(-.64,.827,sun);
       float wear=smoothstep(.076,.48,slope);
       vec3 rock=mix(vec3(.495,.444,.395),vec3(.615,.424,.315),g.sand);
       rock=mix(rock,vec3(.351,.445,.529),g.cold);
       rock=mix(g.color,rock,.45)*(.712+.356*lit+.149*fold.r);
       rock+=vec3(.032,.046,.069)*(1.-lit);
       float damp=humid*(1.-max(g.cold,g.sand));
       rock+=vec3(-.044,.021,.056)*damp*(1.-lit);
       float sea=18.*smoothstep(.0,80.,-m.z);
       float dry=smoothstep(.24,8.5,m.y-sea+5.*bank.r);
       rock=mix(rock*vec3(.55,.617,.683)+vec3(.012,.026,.037),rock,dry);
       float snow=g.ice*(1.-.37*wear);
       col=mix(col,rock,wear*(1.-snow)*(.34+.37*close));
       col*=1.+(.108+.097*stone)*(sun-.595)*(.44+.56*close);
       float flake=edge*(.245+.33*split)+.52*(split-.25);
       col+=mix(vec3(.105,.088,.071),vec3(.095,.092,.093),g.cold)*stone*flake;
       float moss=damp*smoothstep(.21,.79,n.y)*stone;
       float ledge=smoothstep(.08,.51,fold.r+.68*mass.b+.65*wash+.37*marks);
       col=mix(col,vec3(.207,.336,.177)*(.66+.51*lit),moss*ledge*.52);
       vec3 ice=mix(vec3(.225,.335,.436),vec3(.899,.947,.951),lit);
       ice+=vec3(.135,.139,.135)*(fold.a+.52*marks)*close;
       col=mix(col,ice,snow*(.158+.18*close));
       col+=vec3(.035,.06,.085)*(1.-lit)*g.cold*stone;
       #ifndef REGIONAL
       float local=(1.-smoothstep(.54,2.1,width))*(1.-smoothstep(432.,1264.,length(toEye)));
       float footprint=max(length(dFdx(m)),length(dFdy(m)));
       if(stoneFaces){
         col=dye*(.676+.315*lit+.149*fold.r);
       }
       float level=basin.x*step(m.z,basin.y);
       if(local>.001&&m.y>level-.5){
         // The shelf field is zero inland. Sample a broad footprint just
         // seaward of the slope to follow headlands and both lock basins.
         vec2 shelfUV=uv+vec2(n.x,-n.z)*14./(vec2(200.,110.)*meters);
         float shore=stoneFaces?1.:smoothstep(.003,.051,textureLod(field,shelfUV,4.74).r);
         float relief=stoneFaces?1.:smoothstep(.064,.395,slope+.074*g.rock);
         float cliff=relief*local*shore;
         float rise=m.y-level+.85*grain.b+1.57*blade.g;
         float fringe=(1.-smoothstep(.4,4.7,rise))*local*shore;
         float ledgeLight=smoothstep(-.156,.22,blade.r+.54*grain.g+.33*bank.b);
         vec3 shingle=mix(vec3(.172,.217,.254),vec3(.55,.445,.327),ledgeLight);
         shingle*=.684+.23*sun+.15*smoothstep(.4,2.45,rise);
         col=mix(col,shingle,.79*fringe);
         if(cliff>.001){
           vec3 coast=limestone(m,n,sun,level,bank,fold,min(footprint,3.4*width),dye,grain);
           col=mix(col,coast,cliff*.963);
         }
       }
       #endif
       vec3 highlight=max(col-.79,vec3(0.));
       col-=highlight*highlight/(highlight+.29);
     }
     vec3 stream=mix(vec3(.147,.235,.256),vec3(.26,.401,.469),g.cold);
     stream+=vec3(.018,.035,.01)*g.sand;
     float water=smoothstep(.057,.936,g.river+.095*close*marks);
     stream+=vec3(.041,.062,.064)*close*bank.a;
     col*=1.-.415*water*(1.-water);
     col=mix(col,stream*(.91+.14*sun+.13*wash),water*.9);
     col*=.49+.51*shadow;

     // The city and the continent meet in world space. Apply the same
     // scale-dependent lighting after their material channels converge.
     if(extent.x>0.){
       col=mix(col,g.color,.88*chart);
       // Soften the ice shelf in the same banks of air as the polar sea.
       // Keep the desert warm towards the equator. Let the far coasts
       // recede into the same overcast as the open sea around them.
       vec2 fromCenter=(chartXZ-vec2(-14.,-4.))*vec2(.014,.019);
       float outer=smoothstep(.72,1.31,length(fromCenter));
       float southern=smoothstep(20.,40.,chartXZ.y);
       col*=1.-chart*(.19*outer+.20*southern);
       col=mix(col,vec3(.183,.247,.274),chart*(.032+.06*outer));
       float north=smoothstep(29.,47.,-chartXZ.y)*(1.-smoothstep(-52.,-18.,chartXZ.x));
       float bankShade=texture2D(pigmentGrain,chartXZ*.0005).r;
       col=mix(col,vec3(.236,.307,.33)+.096*bankShade,north*chart*(.31+.46*bankShade));

       float span=length(toEye.xz);
       float gaze=1.-smoothstep(.24,.83,ray.y);
       float groundFog=gaze*(1.-smoothstep(200.,3100.,cameraPosition.y));
       float ink=dot(col,vec3(.31,.53,.16));
       float shelf=smoothstep(450.,1850.,span)*groundFog;
       vec3 cliff=vec3(.62,.95,1.16)*ink+vec3(.038,.044,.068);
       col=mix(col,cliff,shelf*.38);
       float haze=.089*smoothstep(320.,820.,span)+.21*smoothstep(840.,2530.,span);
       col=mix(col,vec3(.335,.578,.722),haze*groundFog);
       float marine=smoothstep(625.,2350.,span)*(1.-smoothstep(102.,570.,cameraPosition.y));
       col=mix(col,vec3(.701,.819,.852),max(marine*.81,smoothstep(1800.,9500.,span)*.90)*groundFog);
       // At grazing angles distant islands meet the same band of light
       // as the sea rather than reading as a pale slab along the horizon.
       float rim=smoothstep(1500.,5100.,span)*(1.-smoothstep(.046,.245,ray.y));
       col=mix(col,horizonColor(-ray),rim*groundFog);
     }
     #if OPENINGS > 0
       // A view through metalwork can hit the actual cut rock. It must
       // receive the same distant skylight as the structures in front.
       for(int i=0;i<OPENINGS;i++){
         vec3 q=m-openings[i].origin;
         vec4 box=openings[i].span;
         vec2 gap=abs(q.xz-box.xy)-box.zw;
         float inside=1.-smoothstep(-2.,12.,max(gap.x,gap.y));
         if(inside>0.){
           float high=smoothstep(22.,82.,q.y);
           vec3 slate=vec3(.105,.103,.119)+vec3(.153,.114,.079)*(.46+wash+.36*high);
           float distanceFog=smoothstep(10.,110.,length(toEye))*(1.-smoothstep(66.,123.,cameraPosition.y-openings[i].origin.y));
           vec3 mist=mix(vec3(.33,.465,.269),vec3(.658,.55,.398),high);
           col=mix(col,mix(slate*(.8+.38*sun)+col*.17,mist,.88*distanceFog),inside);
         }
       }
     #endif
     gl_FragColor=vec4(col,1.);
   }`,
  })
  group.traverse((o) => {
    if (o instanceof T.Mesh && o.geometry.hasAttribute('color')) {
      o.material = material
      o.receiveShadow = true
    }
  })
}
