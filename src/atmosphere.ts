import * as T from 'three'

// Geographic coordinates are east, north, elevation. One scene unit is a metre.
type Basin = {
  level: number
  divide: number
  spray: ReadonlyArray<readonly [number, number, number]>
}

const vertex = `
#include <common>
#include <shadowmap_pars_vertex>
varying vec3 world,paint,normalW,materialPoint,materialNormal;
void main(){
 vec4 local=vec4(position,1.);
 vec3 n=normal;
 #ifdef USE_INSTANCING
   local=instanceMatrix*local;
   mat3 frame=mat3(instanceMatrix);
   n=frame*(n/vec3(dot(frame[0],frame[0]),dot(frame[1],frame[1]),dot(frame[2],frame[2])));
 #endif
 vec4 worldPosition=modelMatrix*local;
 world=worldPosition.xyz;
 // Mesh coordinates can be quantized. Restore their scale in metres,
 // keeping the finish on the object when a vessel moves or banks.
 materialPoint=position*vec3(length(modelMatrix[0].xyz),length(modelMatrix[1].xyz),length(modelMatrix[2].xyz));
 materialNormal=normal;
 #ifdef USE_COLOR
  paint=color.rgb;
 #else
  paint=vec3(1.);
 #endif
 vec3 transformedNormal=normalMatrix*n;
 normalW=normalize(transformDirectionByInverseViewMatrix(transformedNormal,viewMatrix));
 #include <shadowmap_vertex>
 gl_Position=projectionMatrix*viewMatrix*worldPosition;
}`

// Sample a common tile of dry pigment in world coordinates. Interpolated
// values give broad washes, two finer samples break their edges into strokes.
function pigmentTile() {
  let seed = 277
  const pixels = new Uint8Array(256 * 256)
  for (let i = 0; i < pixels.length; i++) {
    seed = Math.imul(1664525, seed) + 1013904223
    pixels[i] = seed >>> 24
  }
  const tile = new T.DataTexture(pixels, 256, 256, T.RedFormat)
  tile.wrapS = tile.wrapT = T.RepeatWrapping
  tile.magFilter = T.LinearFilter
  tile.minFilter = T.LinearMipmapLinearFilter
  tile.generateMipmaps = true
  tile.needsUpdate = true
  return tile
}

// Shared across the landscape, flumes, traffic and sky. Time is simulation time.
export const tideClock = { value: 0 }
export const artSheet: { value: T.Texture | null } = { value: null }
export const finishSheet: { value: T.Texture | null } = { value: null }
const grain = { value: pigmentTile() }
const sunlight = { value: new T.Vector3(-0.84, 0.68, -0.25) }

const pigment = `
uniform float time;
uniform sampler2D art;
uniform sampler2D grain;
float wash(vec2 uv) {return texture2D(grain,uv/256.).r;}
float brush(vec2 p){
  mat2 twist=mat2(1.81,.94,-.94,1.81);
  float body=wash(p);
  p=twist*p;
  return .57*body+.28*wash(p)+.15*wash(twist*p);
}
`
export const horizonPaint = `
// Terrain, water and sky continue this band at the far clip plane.
// The narrow light strip belongs to the sky above the darker sea.
vec3 horizonColor(vec3 ray) {
 float west=max(0.,dot(ray.xz,vec2(-.83,-.557)));
 float gleam=west*west;
 float rim=1.-smoothstep(.0,.022,abs(ray.y-.004));
 vec3 sea=mix(vec3(.275,.453,.534),vec3(.492,.663,.738),smoothstep(-.21,-.014,ray.y));
 // A cooler strip of sea separates the silver water from the cloud base.
 sea-=vec3(.038,.076,.064)*smoothstep(-.068,-.003,ray.y);
 vec3 bank=vec3(.786,.887,.916);
 vec3 color=mix(sea,bank,smoothstep(-.0028,.0038,ray.y));
 return color+vec3(.096,.074,.042)*(rim+.75*gleam);
}
`
const skyPaint = `
uniform vec3 sunlight;
// Use the tilt of the entire camera, so the sky and sea always agree when
// framing a horizon. Aerial views look through a much thinner layer of mist.
float birdseye() {
 float tilt=smoothstep(.22,.85,viewMatrix[1].z);
 return smoothstep(102.,480.,cameraPosition.y)*mix(.48,1.,tilt);
}
${horizonPaint}
vec3 skyColor(vec3 ray) {
 float slope=max(0.,ray.y);
 vec3 solar=normalize(vec3(-.84,.32,-.56));
 float gap=length(ray-solar);
 float glow=exp(-3.9*gap);
 vec3 blue=mix(vec3(.75,.885,.915),vec3(.155,.37,.576),smoothstep(.0,.425,slope));
 vec3 sky=blue;
 if(textureSize(art,0).x>1){
   // A continuous panorama with an overlap at each repeat. Use angular
   // gradients before wrapping, so the join survives a slow orbit.
   float bearing=atan(ray.x,-ray.z)-.393+sin(.009*time)*.013;
   float phase=fract(.5+bearing*(3./6.28318530718));
   float bias=sin(5.*bearing)*.015+sin(2.*bearing)*.026;
   float altitude=.514+clamp(slope*.826+.084+bias,0.,.476);
   vec2 st=vec2(.1+.8*phase,altitude);
   vec2 uv=vec2(bearing*.381972,altitude);
   vec2 gx=dFdx(uv),gy=dFdy(uv);
   vec3 stroke=textureGrad(art,st,gx,gy).rgb;
   if(phase<.11||phase>.89){
     vec3 next=textureGrad(art,st+vec2(phase<.5?.8:-.8,0.),gx,gy).rgb;
     stroke=mix(stroke,next,.5*(1.-smoothstep(.0,.11,min(phase,1.-phase))));
   }
   // Retain blue light in the shaded cloud masses and reserve pearl for
   // their bright rims. Keep more blue sky between the billows.
   float cloud=smoothstep(.22,.62,stroke.r);
   float lift=smoothstep(.44,.983,dot(stroke,vec3(.32,.54,.14)));
   vec3 light=mix(vec3(.416,.581,.698),vec3(.997,.992,.974),lift);
   vec3 air=mix(blue,stroke*vec3(.933,.867,.829)+vec3(.061,.079,.046),.68);
   vec3 pearl=mix(stroke,light,.77);
   sky=mix(blue,mix(air,pearl,cloud),smoothstep(-.032,.048,ray.y)*(1.-smoothstep(.43,.88,ray.y)));
 }else{
   vec2 p=ray.xz/(slope+.06);
   float veil=brush(p*1.1);
   float cloud=smoothstep(.52,.87,brush(p*2.35+veil*.93)+.19*brush(p*6.4));
   sky=mix(sky,vec3(.959,.972,.946),cloud*smoothstep(.003,.14,slope));
 }
 sky=mix(sky,vec3(.996,.866,.651),glow*.42);
 sky+=vec3(.311,.191,.063)*glow+vec3(.47,.37,.263)*exp(-17.*gap);
 sky+=vec3(.91,.814,.57)*(1.-smoothstep(.015,.021,gap));
 return mix(horizonColor(ray),sky,smoothstep(.003,.051,ray.y));
}
`

const light =
  pigment +
  skyPaint +
  `
#include <common>
#include <shadowmap_pars_fragment>
uniform bool receiveShadow;
#include <shadowmask_pars_fragment>
varying vec3 world,paint,normalW;
uniform float metal;
`
const masonry =
  light +
  `
uniform vec3 base,emission;
uniform sampler2D finishArt;
uniform float roughness;
varying vec3 materialPoint,materialNormal;

// Mirror inside one swatch. Differentiate the continuous coordinates,
// then flip each gradient to follow the mirrored surface. The inset grows
// with the texel footprint to stop a coarse mip picking up its neighbor.
vec3 swatch(sampler2D sheet,vec2 uv,vec2 corner,vec2 span){
 vec2 tile=1.-abs(2.*fract(.5*uv)-1.);
 vec2 flip=1.-2.*mod(floor(uv),2.);
 vec2 gx=dFdx(uv)*flip;
 vec2 gy=dFdy(uv)*flip;
 float footprint=max(length(gx),length(gy));
 float limit=min(1.,.04/max(.00001,footprint));
 float pad=min(.065,.003+1.55*footprint);
 vec2 st=corner+span*clamp(tile,vec2(pad),vec2(1.-pad));
 return textureGrad(sheet,st,gx*limit*span,gy*limit*span).rgb;
}

#ifdef SHELTERED
uniform vec3 districtOrigin;
#if WELL_COUNT > 0
uniform vec4 wells[WELL_COUNT];
#endif
#if PASSAGES > 0
uniform vec4 passages[PASSAGES];
#endif

// Diffuse spill from a small opening. Use a finite radius for each pool
// so the floor below a sign never diverges at its light source.
float spill(vec3 delta,vec3 n,float radius){
 float d2=dot(delta,delta);
 float cosine=dot(n,delta)*inversesqrt(d2+.12);
 return (.21+.79*max(0.,cosine))*radius/(radius+d2);
}

// Integrate a soft light shaft only up to the nearest visible surface.
// The front wall of a gallery therefore stays dark in every view.
float lightWell(vec3 eye,vec3 q,vec3 center,vec3 radius) {
 vec3 a=(eye-center)/radius,axis=(q-eye)/radius;
 float span=max(.0001,length(axis));
 vec3 direction=axis/span;
 float along=-dot(a,direction);
 vec3 delta=a+direction*along;
 return exp(-dot(delta,delta))*(smoothstep(-1.,1.,span-along)-smoothstep(-1.,1.,-along));
}

void main(){
 vec3 q=world-districtOrigin;
 vec3 eye=cameraPosition-districtOrigin;
 vec3 N=normalize(normalW)*(gl_FrontFacing ? 1. : -1.);
 vec3 V=normalize(eye-q);
 vec3 L=normalize(sunlight);
 float range=length(eye-q);
 float face=clamp(dot(N,V),0.,1.);
 float rim=1.-face;
 // Height alone cannot distinguish a deep court from an exposed
 // hillside. Outside the escarpment even low roofs receive daylight.
 float outside=smoothstep(54.,128.,max(abs(q.x),abs(q.z)*.92));
 float gorge=0.;
 float arcade=0.;
 float crossLight=0.;
 float depthLight=0.;
 float skyColumn=0.;
 #if PASSAGES > 0
 for(int i=0;i<PASSAGES;i++){
   vec2 local=q.xz-passages[i].xy;
   vec2 size=passages[i].zw;
   vec2 margin=abs(local)-size;
   float side=max(margin.x,margin.y);
   outside=min(outside,smoothstep(-9.,26.,side));
   if(max(size.x,size.y)<31.)continue;
   float open=1.-smoothstep(-7.,18.,side);
   float lengthwise=max(size.x,size.y);
   float enclosed=1.-smoothstep(34.,62.,lengthwise);
   arcade=max(arcade,enclosed*open);
   gorge=max(gorge,open);
   vec2 axis=size.x>size.y?vec2(1.,0.):vec2(0.,1.);
   float slit=dot(local,axis.yx)+.125*q.y-3.;
   crossLight=max(crossLight,open*(1.-smoothstep(1.,12.+.09*q.y,abs(slit))));
   vec2 origin=passages[i].xy;
   // The short galleries are roofed. Their light wells end above the
   // heads of pedestrians, leaving a clear path along the paving.
   float stride=lengthwise*.32;
   vec3 core=vec3(origin.x,18.,origin.y);
   vec3 throat=mix(vec3(6.7,15.,6.7),vec3(4.,8.,4.),enclosed);
   vec3 upper=mix(vec3(13.,24.,13.),vec3(5.,12.,5.),enclosed);
   depthLight+=lightWell(eye,q,core+vec3(axis.x,0.,axis.y)*stride,throat);
   skyColumn+=lightWell(eye,q,core-vec3(axis.x,-.94,axis.y)*stride,upper);
 }
 #endif
 float high=mix(smoothstep(34.,82.,q.y),1.,outside);
 float deep=(1.-smoothstep(8.,40.,q.y))*(1.-outside);
 float overhead=max(0.,N.y);
 float sky=mix(smoothstep(46.,84.,q.y),1.,outside)*getShadowMask();
 float key=max(0.,dot(N,L))*sky;
 float copper=smoothstep(.15,.21,metal);
 float iron=smoothstep(.06,.13,metal);
 float glass=iron*(1.-smoothstep(.47,.63,roughness))*(1.-copper);
 float lamp=smoothstep(.025,.186,max(emission.r,max(emission.g,emission.b)));
 vec3 tint=pow(max(base*paint,vec3(.0003)),vec3(.455));
 vec3 dye=tint;
 vec3 normal=abs(normalize(materialNormal));
 vec2 p=normal.y>max(normal.x,normal.z) ? materialPoint.xz
          : vec2(normal.x>normal.z?materialPoint.z:materialPoint.x,materialPoint.y);
 float stain=brush(p*vec2(.55,.225));
 float wear=brush(p*vec2(2.5,.87)+stain);
 if(textureSize(finishArt,0).x>1){
   float plate=step(.06,metal);
   vec3 coat=swatch(finishArt,p*mix(vec2(.26,.35),vec2(.48,.62),plate),
                    vec2(0.,.5*(1.-plate)),vec2(.5));
   tint*=1.+.73*(dot(coat,vec3(.26,.58,.16))-mix(.78,.41,plate));
   tint=mix(tint,coat,.14*copper);
 }
 // Rain collects in the seams, leaving patches of blue-green oxide.
 // The broken edge of the stain catches light on raised bronze.
 float loft=1.-deep;
 float oxide=smoothstep(.525,.688,.74*stain+.26*wear)*iron*(1.-glass);
 float soot=loft*(1.-smoothstep(.234,.529,stain+.143*(wear-.5)));
 tint=mix(tint,vec3(.183,.321,.267),oxide*(.245+.268*copper));
 tint*=.99+.4*(stain-.5)+.255*(wear-.5)-.225*soot;
 // Smoke darkens the enclosed sides of the upper blocks. Leave the
 // enamel and the lamps in their original pigment families.
 float casing=iron*(1.-glass);
 float masonry=1.-max(iron,lamp);
 float carbon=gorge*(.39*casing+.32*high*masonry);
 float value=dot(tint,vec3(.29,.57,.14));
 tint=mix(tint,vec3(.782,.824,.91)*value,carbon);
 tint*=1.-gorge*(.16*casing+.17*high+.18*soot);

 // Light enters the opening at a steep angle. Its footprint broadens
 // with height while the side galleries stay in violet shadow.
 vec2 projected=q.xz+q.y*vec2(.226,.082);
 float slit=(1.-smoothstep(1.7,10.5+.165*q.y,abs(projected.x-2.)))*(1.-outside);
 slit=max(slit,crossLight*.87);
 float cuts=brush(projected*vec2(.169,.071));
 float shaft=slit*smoothstep(.46,.725,cuts);
 float skylight=max(0.,dot(N,normalize(vec3(-.25,1.,-.12))));
 float edge=.5+(.5-smoothstep(-3.,3.,q.x))*N.x;
 // Cool skylight on open facets, violet beneath ledges. At street height
 // the opening illuminates the paving mostly by warm reflected light.
 vec3 ambient=mix(vec3(.249,.187,.307),vec3(.389,.451,.529),.36*edge+.57*skylight);
 ambient+=mix(vec3(.091,.178,.169),vec3(.241,.253,.135),deep)*slit*(.29+.71*skylight);
 // The outer roofs stay in shadow except where the opening breaks
 // through. Lift the sun-facing rim, not the whole top of the tower.
 float opening=smoothstep(.27,.72,cuts+.26*slit);
 ambient=mix(ambient,vec3(.46,.456,.448)*(.75+.27*overhead+.31*opening),high);
 vec3 cold=mix(vec3(.389,.694,.398),vec3(.564,.733,.305),loft)*shaft*(.2+.8*skylight)*(1.-.32*deep);
 // Warm light skims the decks and chimney rims. Under them the soft
 // reflection of the opposite wall is cool and much less directional.
 float deck=high*crossLight*opening;
 vec3 shade=vec3(.219,.203,.257)+vec3(.101,.141,.161)*skylight;
 shade+=vec3(.062,.076,.094)*edge+vec3(.084,.071,.056)*high;
 ambient=mix(ambient,shade,gorge);
 cold*=1.-gorge*(.54+.33*high);
 ambient+=vec3(.079,.097,.135)*outside*(.55+.45*overhead);
 key*=mix(.37+.65*opening,.764+.284*opening,outside);
 key*=1.-gorge*(.47-.43*overhead);
 vec3 color=tint*(ambient+cold+vec3(1.1,.782,.488)*key);
 color+=vec3(.724,.498,.257)*deck*(.08+.94*overhead)*(.093+tint);

 // Stagger the lights on opposite walls of the passage and its galleries.
 // The most distant portal has a broad amber reflection on the paving.
 float level=smoothstep(11.,25.,q.y);
 vec2 rail=vec2(mix(4.65,16.,level),mix(3.4,29.,level));
 vec3 east=vec3(rail-q.xy,mod(11.-q.z,16.)-8.);
 vec3 west=vec3(rail*vec2(-1.,1.)-q.xy,mod(5.-q.z,16.)-8.);
 float left=spill(west,N,9.)*(1.-smoothstep(4.,8.,abs(west.z)));
 float right=spill(east,N,8.)*(1.-smoothstep(4.,8.,abs(east.z)));
 float entry=spill(vec3(.5,4.6,-25.)-q,N,29.)*deep;
 vec3 litGlass=mix(vec3(.217,.526,.654),vec3(1.,.485,.212),smoothstep(.31,.67,cuts));
 vec3 pools=vec3(1.015,.527,.162)*left+litGlass*right;
 pools*=1.+arcade*(.14+.62*opening);
 color+=(tint+.053)*(pools*(1.-high)+vec3(1.172,.575,.149)*entry);

 // The grazing bands change with the view, while the oxide and chipped
 // finish stay on the fittings. Vertical panes pick up the green vault.
 float shine=max(0.,dot(N,normalize(V+vec3(-.27,.91,-.31))));
 vec3 glint=mix(vec3(.257,.487,.521),vec3(.991,.558,.196),copper);
 glint=mix(glint,vec3(.709,.708,.535),loft*(1.-copper)*.61);
 glint=mix(glint,mix(vec3(.474,.676,.82),vec3(.95,.713,.445),copper),gorge);
 color+=glint*(.11+.89*iron)*(.34+.66*wear)*
        (pow(shine,31.)*(.186+.59*slit)+rim*rim*(.044+.19*skylight));
 float elevation=reflect(-V,N).y+.21*(wear-.5);
 float pane=smoothstep(-.28,.65,elevation);
 color+=glass*mix(.214*dye,vec3(.135,.242,.233),pane)*(.24+.43*rim+.43*stain);
 color+=loft*rim*rim*iron*opening*mix(vec3(.139,.176,.129),vec3(.319,.154,.058),copper);
 // A narrow reflection of the opening moves across glass and curved
 // metal. Tarnish breaks the stripe and leaves a dark edge beside it.
 float facet=smoothstep(.364,.662,wear+.18*(stain-.5));
 float band=1.-smoothstep(.018,.138,abs(elevation-.317));
 float streak=gorge*band*(.26+.74*facet)*(.32+.68*opening);
 color+=streak*(vec3(.254,.327,.289)*glass+glint*casing*.268);
 color+=gorge*glass*vec3(.042,.11,.064)*pane*facet;
 color*=1.-gorge*casing*(1.-facet)*(.31-.13*overhead);
 color+=vec3(.026,.012,.034)*(1.-skylight);

 // Daylight through gaps in the overhead lattice lands on the cobbles.
 // Keep the penumbra attached to the architecture as the camera moves.
 float breakLight=smoothstep(.28,.62,cuts)*(.81+.19*stain);
 float street=deep*slit*breakLight*skylight;
 color+=mix(vec3(.21,.247,.126),vec3(.211,.183,.118),arcade)*street*(.34+.77*tint);
 color+=vec3(.129,.166,.142)*glass*edge*(.23+.72*pane);
 color*=mix(vec3(1.11,1.14,1.12),vec3(1.09,1.04,.98),high);
 // A light well rises from below the span. Integrate only the part of
 // its elliptical cross section between the eye and the first surface.
 // Ironwork in front stops the ray before it reaches the bright column.
 vec3 well=vec3(0.,33.6,-16.)+vec3(0.,-4.4,-5.9);
 vec3 radius=vec3(6.55,9.25,5.25);
 float volume=lightWell(eye,q,well,radius);
 float tier=smoothstep(13.,29.,q.y)*(1.-smoothstep(39.,53.,q.y));
 float ironwork=tier*iron*(1.-glass);
 color*=1.-.32*ironwork;
 color+=vec3(.113,.198,.077)*spill(well-q,N,48.)*loft*(.18+.82*rim);
 float path=min(range,95.)*(1.-.78*high)*smoothstep(2.,16.,range);
 float fog=(1.-exp(-path*mix(.014,.008,deep)))*(.6+.29*slit);
 vec3 mist=mix(vec3(.218,.238,.225),vec3(.278,.288,.202),deep);
 mist=mix(mist,vec3(.653,.56,.431),high);
 color=mix(color,mist,fog*(1.-.52*ironwork)*(1.-outside)*(1.-.545*gorge));
 float interiorView=1.-smoothstep(68.,126.,eye.y);
 float distant=gorge*smoothstep(16.,112.,range)*(1.-smoothstep(73.,138.,q.y));
 vec3 dust=mix(vec3(.223,.247,.263),vec3(.783,.591,.399),high);
 color=mix(color,dust,distant*(.32+.25*high)*(.28+.72*interiorView));
 // Keep the emerging glow green at the base, thinning to cool grey
 // over the span. Retain the shape of the windows beyond the shaft.
 color+=vec3(.256,.401,.143)*volume;
 color+=vec3(.184,.172,.137)*high*opening*slit*smoothstep(12.,64.,range)*(1.-gorge*(1.-interiorView*.69));
 // Lit paint replaces the diffuse surface response. Preserve variations
 // in the colored panes instead of adding white to every bright face.
 vec3 paneTint=mix(dye,dye*vec3(1.18,.934,.57),loft);
 vec3 luminous=paneTint*(1.145+.341*wear)*(.88+.12*face)*(1.-.25*fog);
 float side=smoothstep(7.,20.,abs(q.x));
 float above=smoothstep(38.,64.,q.y);
 luminous*=1.-loft*(.264+.178*high+.245*side+.165*above-.102*opening);
 luminous+=gorge*loft*dye*(.13+.16*facet)*(1.-.7*high);
 color=mix(color,luminous+.314*color,lamp);
 float beamPath=smoothstep(6.,22.,range);
 color+=beamPath*interiorView*(vec3(.133,.211,.066)*min(1.,depthLight)+vec3(.207,.162,.109)*min(1.,skyColumn));
 // At the rim sunlight catches the upper walks. Retain the localized
 // green light below the bridges, even looking down from above.
 float upperView=gorge*(1.-interiorView);
 color+=upperView*(vec3(.089,.146,.039)*min(1.,depthLight)
                  +vec3(.126,.096,.062)*min(1.,skyColumn));
 color+=vec3(.164,.119,.078)*upperView*high*(.56+.44*opening)*smoothstep(70.,163.,range);
 #if WELL_COUNT > 0
 for(int i=0;i<WELL_COUNT;i++){
   vec3 center=wells[i].xyz;
   float extent=wells[i].w;
   vec3 amber=vec3(.331,.227,.072);
   float glimmer=lightWell(eye,q,center,extent*vec3(1.,.75,1.3));
   color+=amber*(.55*glimmer*beamPath+spill(center-q,N,extent*extent)*(.49+.51*rim));
 }
 #endif
 color*=1.-upperView*.06*(1.-lamp);
 color+=vec3(.009,.018,.012)*slit*(1.-high)*(1.-gorge);
 // Recede with the adjacent daylight buildings at oblique angles.
 // A steep view should retain the local value and texture of rooftops.
 float distanceWash=outside*smoothstep(148.,475.,range)*(1.-.9*birdseye());
 color=mix(color,vec3(.449,.536,.604),.411*distanceWash);
 vec3 over=max(color-.76,vec3(0.));
 color-=over*over/(over+.273);
 // Leave the water range free. The mip chain carries the local fraction
 // of lamps to the display pass at no extra texture cost.
 gl_FragColor=vec4(color,mix(.941176+.058824*outside,.784314,lamp));
}
#else
vec3 air(vec3 color,vec3 q,float veil,float shaft) {
 vec3 line=q-cameraPosition;
 vec3 ray=normalize(line);
 float overhead=birdseye();
 float span=max(.1,length(line.xz)+8.*(veil-.5));
 float dust=pow(max(0.,dot(ray,normalize(vec3(-.72,.1,-.56)))),7.);
 // Let the middle planes keep their enamel darks. Compress contrast in
 // the next bank of buildings toward slate rather than lifting to white.
 float bank=.338*smoothstep(135.,277.,span)+.115*smoothstep(265.,537.,span)+.158*smoothstep(440.,1150.,span);
 float weight=bank*(1.-.91*overhead);
 vec3 haze=mix(vec3(.415,.525,.622),vec3(.816,.767,.68),dust*(.24+.17*shaft));
 return mix(color,haze,weight);
}
void main(){
 vec3 N=normalize(normalW)*(gl_FrontFacing ? 1. : -1.);
 vec3 V=normalize(cameraPosition-world);
 vec3 L=normalize(sunlight);
 float key=max(0.,dot(N,L));
 float visibility=getShadowMask();
 // Cross the broad planes of stone with cut, mostly vertical brushwork.
 vec3 P=materialPoint;
 vec2 surface=vec2(P.x*.91+P.z*.71,P.y+.32*P.z);
 float sweep=brush(surface*vec2(.75,.245));
 vec2 dragged=surface*vec2(4.,.95)+.75*sweep;
 float chips=brush(dragged);
 float cuts=smoothstep(.57,.69,.65*chips+.35*sweep);
 float patina=(sweep-.48)*.233+(chips-.5)*.105+.064*cuts;
 vec3 tint=pow(max(base*paint,vec3(.001)),vec3(.45));
 float gold=smoothstep(.16,.221,metal);
 float glass=smoothstep(.085,.108,metal)*(1.-smoothstep(.565,.7,roughness))*(1.-gold);
 float rust=smoothstep(.14,.31,tint.r-tint.g);
 float tile=smoothstep(.008,.113,tint.g-tint.r);
 float lantern=smoothstep(.08,.57,emission.r)*smoothstep(.12,.34,tint.r-tint.b);
 float high=smoothstep(3.,46.,world.y);
 float rim=pow(1.-clamp(dot(N,V),0.,1.),4.)*visibility;
 float glint=pow(max(0.,dot(N,normalize(L+V))),18.);
 float value=dot(tint,vec3(.29,.57,.14));
 float range=length(cameraPosition-world);
 float matte=(1.-smoothstep(.0,.009,metal))*(1.-smoothstep(9.,27.,range));
 vec3 localTint=tint;
 tint=mix(vec3(value),tint,.94);
 tint+=rust*vec3(.045,.015,-.005)+tile*vec3(-.015,.026,.031);
 // Keep courses level across corners. Steep roof planes take the long
 // axis from their ridge and flatter ones take the overhead projection.
 vec3 face=abs(normalize(materialNormal));
 vec2 grid=vec2(face.x>face.z ? P.z : P.x,P.y);
 if(face.y>max(face.x,face.z))grid=P.xz;
 float roof=step(.145,N.y)*step(.038,metal)*(1.-step(.16,metal));
 float panel=roof*max(step(.5,glass),step(.105,localTint.g-localTint.r));
 float bronze=step(.16,metal);
 float stone=smoothstep(.002,.009,metal)*(1.-smoothstep(.023,.037,metal))*smoothstep(.64,.8,roughness);
 float dry=0.;
 float detail=1.-smoothstep(93.,337.,range);
 if(textureSize(finishArt,0).x>1){
    // At full scale each repeat covers eight limestone courses or ten
    // rows of slate. TextureLoader puts the upper row above v = 0.5.
    vec2 repeatSize=mix(vec2(5.2,3.8),vec2(3.92,2.95),roof);
    repeatSize=mix(repeatSize,vec2(2.42,1.8),bronze);
    repeatSize=mix(repeatSize,vec2(6.32,4.35),panel);
    vec2 corner=.5*vec2(roof,1.-bronze-panel);
    vec3 coat=swatch(finishArt,grid/repeatSize,corner,vec2(.5));
    float mean=mix(mix(.782,.246,roof),.409,bronze);
    mean=mix(mean,.546,panel);
    dry=dot(coat,vec3(.27,.59,.14))-mean;
    float amount=.875*stone+1.04*roof+.856*bronze;
    tint*=1.+amount*dry*detail;
    tint=mix(tint,coat,(.06*stone+.084*roof+.19*bronze+.135*panel)*detail);
 }else if(textureSize(art,0).x>1){
    vec2 u=grid*mix(vec2(.13,.162),vec2(.219,.232),roof);
    vec3 coat=swatch(art,u,vec2(.25*(roof+2.*bronze),0.),vec2(.25,.5));
    dry=dot(coat,vec3(.27,.59,.14))-mix(mix(.78,.28,roof),.48,bronze);
    tint*=1.+.55*dry*detail;
    tint=mix(tint,coat,(.19*bronze+.08*roof)*detail);
 }
 if(textureSize(art,0).x>1){
    float chip=swatch(art,surface*.053,vec2(.75,0.),vec2(.25,.5)).r-.47;
    tint*=1.+.243*chip*detail;
 }
 float limestone=stone*smoothstep(.43,.76,value);
 tint=mix(tint,vec3(.885,.848,.729),.2*limestone);
 // Keep the vertex colors of small matte forms. Directional light
 // reflected from the paving reveals their shaded faces and folds.
 tint=mix(tint,localTint,.88*matte);
 // Sky light fills the shaded walls. The clearer, warmer key from the
 // west separates roof planes from the cooler streets below.
 float open=smoothstep(-.19,.8,N.y);
 vec3 bounce=mix(vec3(.314,.361,.445),vec3(.49,.557,.674),high);
 bounce*=.925+.209*open+.11*min(N.y,0.);
 // Project one broad band of cloud shade along the shadow light. The
 // same break in the clouds runs down the wall and across the roof.
 vec2 lightPlane=world.xz-world.y*L.xz/L.y;
 float cloud=smoothstep(.291,.678,brush(lightPlane*vec2(.014,.019)));
 // Smaller openings in the same cloud cast broken shafts across the
 // pavement. The bounce off the paving reaches the adjoining wall.
 float shaft=smoothstep(.443,.655,brush(lightPlane*vec2(.081,.128))+.084*(sweep-.5));
 float fill=smoothstep(.035,.854,N.z*.694-N.x*.453)*(.52+.48*high);
 // Pale surfaces pick up reflected light from the opposite bank. Weight
 // the broad light by the base pigment, independent of masonry texture.
 float pale=(1.-gold)*smoothstep(.445,.698,value);
 bounce+=vec3(.165,.144,.103)*fill;
 bounce+=vec3(.322,.27,.164)*pale*fill*(.38+.718*cloud);
 bounce+=vec3(.24,.18,.097)*shaft*stone*(.22+.56*open+.47*fill);
 float reflected=matte*(.32+.68*smoothstep(-.55,.75,N.z*.72-N.x*.36-N.y*.55));
 bounce+=vec3(.252,.213,.164)*reflected;
 float beam=pow(key,.87)*visibility*(.694+.458*cloud+.148*shaft);
 // On the faces turned directly into the key, share exposure with
 // the reflected light so shaded courses survive an orbit toward it.
 vec3 sun=vec3(1.057,.921,.723)*beam;
 vec3 color=tint*(bounce*(1.-.327*beam)+sun)*(.967+patina);
 color+=mix(vec3(.025,.025,.048),vec3(.017,.041,.067),open)*(1.-beam);
 // Glazing reflects the sky above the opposite cornice. Grazing angles
 // retain more of that light without painting a glow over nearby stone.
 float facing=clamp(dot(N,V),0.,1.);
 float elevation=reflect(-V,N).y+.13*dry*detail;
 float skyView=smoothstep(-.28,.6,elevation);
 vec3 skyGlass=mix(vec3(.234,.336,.374),vec3(.648,.802,.821),skyView);
 // The reflected cloud rim slides over curved glazing. Vary its angle
 // slightly by pane and keep the highlight within the glass silhouette.
 float glaze=max(glass,.7*panel);
 float fleck=1.-smoothstep(.028,.206,abs(elevation-.258));
 float reflection=glaze*(.121+.096*high+.191*(1.-facing))*(.56+.44*visibility);
 color=mix(color,skyGlass,reflection);
 color+=vec3(.133,.178,.174)*glaze*fleck*(.44+.56*visibility);
 // Compress highlights before writing to the 8-bit scene buffer, leaving
 // room for the narrow reflection on the sunward edge of raised metal.
 color*=1.-.14*birdseye()*max(0.,N.y);
 float chased=.45+.21*cuts+.34*smoothstep(.32,.68,sweep+dry*detail);
 float sparkle=glint*(.032+.197*gold+.244*glaze)*visibility;
 // Worn metal returns a broken ribbon of sky on the shaded bank.
 // Reuse the projected pigment for the scratches beside raised trim.
 color+=vec3(.047,.063,.071)*bronze*chased*(1.-beam)*(.26+.74*open);
 color+=gold*vec3(.278,.171,.067)*chased*(.21+.215*high+1.12*beam+.27*shaft);
 color+=vec3(.981,.871,.645)*(rim*.216*key+sparkle+.144*lantern);
 // Retain the patina in broad metallic caps while leaving the thin
 // sunward lip of the fitting and shafts of moving water bright.
 color*=1.-.131*gold*open*(1.-glint)*(.56+.44*sweep);
 vec3 excess=max(color-.731,vec3(0.));
 color-=excess*excess/(excess+.305);
 float verdigris=smoothstep(.07,.17,metal)*(1.-gold)*smoothstep(.625,.773,sweep-.1*chips);
 color=mix(color,vec3(.19,.435,.39)*(.65+.4*high),verdigris*.485);
 color*=mix(1.,.656+.28*cloud,birdseye());
 color=mix(color,vec3(.29,.375,.414),birdseye()*.18);
 // The aerated streams have the soft highlight of a wet dielectric.
 #ifdef AERATED
   // Follow the parabolic sheet. Darker gaps open between fine falling
   // filaments and catch the surrounding cool light before impact.
   float thread=brush(vec2(world.x*5.2+.22*sweep,world.y*.242+world.z*.312+time*2.2));
   float veil=smoothstep(.35,.68,thread+.16*(chips-.5));
   float froth=1.-smoothstep(.55,4.,world.y);
   color=localTint*mix(vec3(.39,.511,.552),vec3(.793,.858,.867),veil);
   color+=vec3(.128,.155,.14)*(smoothstep(.56,.75,thread)+froth);
   color+=vec3(.022,.037,.046)+.37*patina;
 #endif
 // Emissive vertex paint is independent of the direction of the sun.
 color+=emission*pow(max(paint*base,vec3(.0001)),vec3(.66))*.74;
 gl_FragColor=vec4(air(color,world,sweep,shaft),1.);
}
#endif
`

const water =
  light +
  `
uniform float height, divide, lockWidth,meters;
#if CUT_COUNT > 0
uniform vec4 dryCuts[CUT_COUNT];
#endif
uniform mat4 projectionMatrix;
uniform sampler2D deepField;
uniform vec3 chart;
uniform sampler2D field;
#if SPRING_COUNT > 0
uniform vec4 springs[SPRING_COUNT];
#endif
float spray(vec3 q){
 float s=0.;
 #if SPRING_COUNT > 0
 for(int i=0;i<SPRING_COUNT;i++){
    vec4 origin=springs[i];
    vec3 d=(q-origin.xyz)/vec3(max(1.,origin.w),6.,7.);
    s+=exp(-dot(d,d)*.88);
 }
 #endif
 return min(s,1.);
}

vec3 offshore(vec2 p,float lightness){
 vec2 gust=vec2(brush(p*.0087),brush(p*.0119+12.));
 float cloud=brush(p*.016+gust*1.72+vec2(time*.018,time*.003));
 float roll=brush(p*.057+gust*3.25);
 float tide=brush(p*.117+gust*5.18);
 vec3 sea=mix(vec3(.067,.103,.155),vec3(.174,.281,.335),cloud);
 sea+=vec3(.07,.106,.145)*(roll-.43)+.049*(tide-.5);
 float cover=smoothstep(.46,.79,cloud+.32*(roll-.5))*smoothstep(.32,.68,gust.x);
 sea+=vec3(.126,.161,.168)*cover;
 return sea*(.76+.24*lightness);
}

vec3 chartWater(vec2 p){
 vec2 q=p/chart.z+chart.xy;
 vec2 uv=vec2(.5,.5)+q/vec2(200.,-110.);
 float shore=texture2D(deepField,uv).r;
 shore=mix(shore,1.,smoothstep(.50,.54,max(abs(uv.x-.5),abs(uv.y-.5))));
 float broad=brush(q*.068+vec2(time*.013,0.));
 float chartView=smoothstep(7900.,20700.,cameraPosition.y);
 // Glints travel along a fixed current. Fade subpixel flashes at scale.
 float seaSpan=shore*shore*16.;
 float eddies=wash(q*.415+vec2(time*.013,0.));
 vec2 flow=vec2(.91*q.x-.42*q.y,.42*q.x+.91*q.y);
 vec2 chop=vec2(8.7,18.3)*flow+vec2(.52,-.96)*time+2.9*eddies;
 float glint=smoothstep(.66,.93,wash(chop)+.14*(eddies-.5));
 float light=glint*smoothstep(.42,.76,broad)*smoothstep(.12,1.8,seaSpan);
 float tide=wash(flow*1.16+1.23*broad+vec2(.02,.057)*time);
 float edge=exp(-seaSpan*2.86);
 float crest=edge*smoothstep(.33,.64,brush(q*.88));
 float current=wash(flow*vec2(6.7,10.8)+vec2(.11,-.19)*time+1.72*tide);
 float mist=brush(q*.55+.98*tide+.31*current+vec2(.015,.009)*time);
 float veil=smoothstep(.513,.866,brush(q*.105+1.66*broad));
 // Altitude is uniform across a frame. Only the transition needs both
 // the fine wave field and the atmospheric layer of the full map.
 vec3 blue=vec3(0.);
 if(chartView<1.){
    blue=offshore(q*2.7+vec2(time*.022,0.),.84);
    float shelf=exp(-seaSpan*.53);
    blue=mix(blue*.58,vec3(.12,.234,.279),exp(-seaSpan*.176)*(.55+.35*broad));
    blue+=vec3(.046,.089,.092)*shelf*(.38+.53*eddies);
    blue+=vec3(.067,.098,.113)*crest*smoothstep(.24,.76,eddies);
    // The inner shelf catches the light under broken surf. Resolve it in
    // metres and filter the crests as they shrink into the chart.
    float foam=(1.-smoothstep(.019,.137,seaSpan))*smoothstep(.24,.69,tide*.72+.28*current);
    blue+=vec3(.102,.25,.24)*edge*(.5+.47*tide);
    blue+=vec3(.226,.281,.245)*foam*(.58+current*.42);
    blue+=vec3(.038,.05,.058)*(mist-.39);
    // Cold haze drifts through the southern volcanic chain, with clear
    // water between banks rather than a continuous halo on every coast.
    float haunted=smoothstep(29.,41.,q.x)*smoothstep(11.,19.,q.y);
    float clear=1.-smoothstep(7200.,14000.,cameraPosition.y);
    float ragged=smoothstep(.45,.87,mist*.63+.51*eddies);
    blue=mix(blue,vec3(.035,.106,.133)+ragged*vec3(.115,.23,.198),haunted*clear*(.35+.46*shelf));
    blue+=vec3(.175,.225,.208)*light*(1.-.8*chartView)*(1.-.47*haunted);
    blue+=vec3(.069,.076,.085)*veil;
    if(chartView<=0.)return blue;
 }
 // The shelf picks up diffuse light; the open sea breaks into broad
 // currents under slow-moving cloud banks. All coordinates are metric.
 vec2 wind=vec2(time*.0044,time*.0017);
 vec2 w=mat2(.97,-.24,.24,.97)*q;
 vec2 gust=vec2(brush(w*.082-wind),brush(w*.053+wind+53.));
 float haze=brush(w*vec2(.067,.115)+gust*1.78-wind*1.8);
 float storm=brush(w*vec2(.137,.229)+gust*1.93+1.32*haze-wind*2.2);
 float rim=smoothstep(4.,15.,seaSpan);
 float radiance=clamp(.29+.46*haze+.21*(storm-.54)+.115*(broad-.5),0.,1.);
 vec3 ink=mix(vec3(.028,.052,.059),vec3(.206,.269,.282),radiance);
 ink+=vec3(.069,.084,.085)*(1.-rim)*(.26+.82*haze);
 ink+=vec3(.058,.136,.152)*exp(-seaSpan*.88)*(.34+.68*eddies);
 ink+=vec3(.072,.102,.113)*crest*smoothstep(.26,.86,eddies);
 float clouds=smoothstep(.47,.80,.48*haze+.46*storm+.16*broad);
 float bank=smoothstep(.2,.8,gust.x)*smoothstep(.25,.68,haze);
 ink+=vec3(.141,.164,.171)*clouds*(.22+.78*rim)*(.25+.75*bank);
 float wisps=brush(w*vec2(.385,.51)+vec2(1.9*haze,2.7*storm)-wind*2.4);
 float froth=smoothstep(.43,.88,.25*haze+.27*storm+.39*wisps+.24*gust.y);
 float hazeBank=smoothstep(.32,.68,haze)*bank;
 ink+=vec3(.108,.123,.14)*froth*hazeBank*rim;
 float vapor=smoothstep(.36,.8,haze*.43+wisps*.37+mist*.29+storm*.16);
 float west=1.-smoothstep(0.,2.8,length((q-vec2(-73.,-8.))*vec2(.109,.324)));
 ink+=vec3(.23,.248,.278)*west*vapor*rim;
 ink+=vec3(.059,.071,.085)*veil+.049*light;
 // Beyond the ice shelf, dissipate the banks into dark open water.
 float offshoreWind=1.-smoothstep(41.,78.,abs(q.y));
 ink+=vec3(.09,.11,.119)*smoothstep(27.,52.,-q.y)*smoothstep(.23,.66,storm);
 float north=smoothstep(25.,47.,-q.y)*(1.-smoothstep(-52.,-16.,q.x));
 ink+=vec3(.114,.129,.135)*north*(.41+.84*vapor);
 ink=mix(vec3(.042,.065,.092)+.065*storm,ink,.12+.88*offshoreWind);
 vec2 basin=(q-vec2(-14.,-4.))*vec2(.014,.019);
 float falloff=smoothstep(.72,1.31,length(basin)+.13*(broad-.5));
 ink*=(.964+.088*wisps)*(1.-.39*falloff);
 return mix(blue,ink,chartView);
}

void main(){
 #if CUT_COUNT > 0
 for(int i=0;i<CUT_COUNT;i++){
    vec4 slot=dryCuts[i];
    if(all(lessThan(abs(world.xz-slot.xy),slot.zw)))discard;
 }
 #endif
 vec3 ray=normalize(world-cameraPosition);
 // At boat height each basin needs its own physical surface coordinates.
 // Projecting the upper pool onto the lower sea at a grazing angle makes
 // near waves slide with the camera and folds the pattern at the lock.
 // Only the distant chart uses a single sea datum across both pools.
 float chartBlend=smoothstep(185.,465.,cameraPosition.y);
 float coast=max(smoothstep(lockWidth,lockWidth*1.65,abs(world.x)),chartBlend);
 float shift=world.y*chartBlend/max(.012,-ray.y);
 vec2 p=world.xz+ray.xz*shift;
 float d=distance(world,cameraPosition)+shift;
 float overhead=birdseye();
 float farScale=smoothstep(1240.,6200.,cameraPosition.y);
 // Never stretch the local river texture to an archipelago offshore.
 vec2 border=abs(world.xz)-meters*vec2(100.,55.);
 float outlying=smoothstep(0.,900.,max(border.x,border.y));
 farScale=max(farScale,outlying*smoothstep(220.,1320.,cameraPosition.y));
 // At any camera altitude the last visible strip of the basin must
 // meet the sky exactly. gl_FragCoord.w is reciprocal view distance.
 float farClip=projectionMatrix[3][2]/(projectionMatrix[2][2]+1.);
 float limit=smoothstep(.70,.955,1./(gl_FragCoord.w*farClip));
 vec3 horizon=horizonColor(ray);
 if(farScale>=1.){
    gl_FragColor=vec4(mix(chartWater(p),horizon,limit),1.);return;
 }
 vec2 current=vec2(.14*time,.65*time);
 float pool=smoothstep(height-.6,height,world.y);
 float h=brush((p-current)*.105);
 // The large, slow wash steers the short crests. Bend their fronts
 // with the current instead of repeating one diagonal over the basin.
 float wind=wash((p-current*.31)*vec2(.012,.029)+.62*h)-.5;
 float drift=wash((p-current*.23)*vec2(.052,.073)+vec2(.84*h,1.26*wind));
 vec2 curl=vec2(2.6*(drift-.5)+.78*wind,1.75*(h-.5)-.63*wind);
 vec2 swell=mat2(.997,.078,-.078,.997)*(p-current*.69)+curl;
 vec2 breeze=mat2(.934,-.358,.358,.934)*(p-current*.37)-curl*.46;
 vec2 ribs=mix((p-current*.37)*vec2(1.61,8.6),breeze*vec2(4.2,2.45),pool);
 vec2 rolls=mix((p-current*.69)*vec2(.41,2.1),swell*vec2(1.16,.47),pool);
 float chop=brush(ribs+h*2.7);
 float wave=brush(rolls+h*1.7+sin(time*.88+p.x*.54)*.28);
 if(d<93.){
   float nearBank=(1.-smoothstep(42.,93.,d))*(1.-smoothstep(.2,.72,-ray.y));
   float crossWave=brush((p-current*.51)*vec2(1.48,1.05)+vec2(1.61*h,wave));
   wave=mix(wave,crossWave,.48*nearBank);
   chop=mix(chop,crossWave,.25*nearBank);
 }
 float surf=spray(world);
 float lightness=getShadowMask();
 // The color difference between the two basins belongs at the lock.
 // Offshore both sides share the same light and broken wave pattern.
 vec2 local=p+vec2(0.,divide);
 float extent=length(local*vec2(1.,.345));
 float bay=smoothstep(137.,363.,extent);
 float upper=mix(pool,
                 smoothstep(-160.,210.,-local.y),coast);
 upper=mix(upper,.743,bay);
 // The red channel encodes the square root of the distance to dry
 // land. A broad, soft lee behind the banks gives way to a dark contact
 // edge and an occasional short broken line of foam at the waterline.
 vec2 atlasUV=vec2(.5,.5)+p/vec2(200.,-110.)/meters;
 vec2 edge=abs(atlasUV-.5);
 float depth=mix(texture2D(field,atlasUV).r,1.,smoothstep(.42,.50,max(edge.x,edge.y)));
 float bank=depth*depth*16.*meters;
 float margin=pool*(1.-overhead)*(1.-smoothstep(220.,470.,d));
 float lee=margin*(1.-smoothstep(1.,17.+12.*drift,bank+2.25*(wave-.5)));
 float contact=margin*(1.-smoothstep(.4,4.7,bank));
 float facing=pow(1.-clamp(-ray.y,0.,1.),2.);
 float line=smoothstep(.51,.69,wave*.69+chop*.31);
 vec3 deep=mix(vec3(.045,.157,.197),vec3(.147,.407,.46),h);
 vec3 shallow=mix(vec3(.078,.291,.361),vec3(.418,.658,.736),facing);
 shallow+=vec3(.096,.145,.144)*(h-.44);
 shallow+=vec3(.154,.19,.175)*(drift-.5);
 vec3 col=mix(deep,shallow,upper);
 col+=vec3(.32,.44,.49)*(.42*(wave-.45)+.25*(chop-.47)+.25*line)*(1.-.32*pool);
 col*=.52+.48*lightness;
 // Grazing light leaves broken, bright facets in the current. Keep the
 // reflections legible at long range by growing the facets with distance.
 float stretch=1./(1.+.006*mix(max(0.,-local.y),extent,bay));
 vec2 ripples=mix((local-current*.44)*vec2(1.36,7.6)*stretch,
                   swell*vec2(2.98,1.47)+vec2(1.46*wave,1.31*chop),pool);
 float flash=wash(ripples+h+sin(time*.92+p.x*.2)*.24)+.31*(chop-.5)+.28*(wave-.5);
 flash+=.74*upper*(wash(mix(ripples*vec2(.79,.43),breeze*vec2(1.86,1.37),pool)+12.)-.5);
 // At grazing angles one pixel spans a long strip of water. Introduce
 // larger broken facets before the finer crests disappear into their mips.
 float footprint=length(fwidth(p));
 float distant=smoothstep(.22,1.2,footprint);
 vec2 fetch=(p-current*.84)*vec2(.49,.59)+vec2(2.1*drift,.93*h);
 float fleck=wash(fetch+vec2(10.27,8.48))-.5;
 float lace=wash(breeze*vec2(6.7,4.14)+vec2(1.3*chop,1.82*drift))-.5;
 flash+=pool*(.57*lace+(.18+.82*distant)*fleck);
 // At eye level the metre-scale swell fills the foreground. Short
 // crossing capillary waves break the cloud reflections into strokes.
 // Keep both fields stationary in the water and filter them out before
 // they can alias, without changing the open channel seen from the hill.
 float nearPool=pool*(1.-smoothstep(7.,23.,cameraPosition.y-world.y))
                    *(1.-smoothstep(15.,48.,d));
 float teeth=0.;
 if(nearPool>0.){
   vec2 crestUV=(p-.16*current)+vec2(.085*chop,.072*wave);
   float tips=wash(mat2(.993,.117,-.117,.993)*crestUV*vec2(16.3,5.5)+vec2(lace,1.9*fleck));
   float crosscut=wash(mat2(.891,-.454,.454,.891)*(p-.09*current)*vec2(26.,14.)
                       +vec2(1.7*chop,wave));
   teeth=.82*(tips-.5)+.46*(crosscut-.5);
   flash=mix(flash,.46*flash+.25+teeth,nearPool);
 }
 // Grow the highlight transition with the pixel footprint. Small wave
 // facets coalesce into flecks instead of switching on and off as we pan.
 float spread=min(.10,.31*fwidth(flash));
 float glitter=smoothstep(.75+.104*upper-spread,.88+.133*upper+spread,flash);
 glitter*=1.-.62*smoothstep(88.,260.,cameraPosition.y);
 float lane=pow(max(0.,dot(ray.xz/max(length(ray.xz),.001),normalize(vec2(-.71,-.72)))),17.);
 float back=smoothstep(65.,234.,d);
 vec3 ivory=vec3(1.,.907,.724);
 col=mix(col,vec3(.353,.527,.614),back*upper*.65);
 // Low frequency wind survives minification where the smaller ripples
 // no longer cover a whole pixel. It stays anchored as the camera turns.
 col+=bay*vec3(.107,.135,.138)*(wind+.52*(h-.5));
 col+=ivory*lane*(.07+.053*upper+.076*wave)*lightness;
 col+=ivory*glitter*(.021+.057*upper+lane*.305)*(.32+.68*lightness)*(1.-.83*smoothstep(.24,.67,-ray.y));
 // The bright break in the cloud deck reflects across the lower pool.
 // Keep the reflection in the lit current and out of the cast shadows.
 float catchLight=max(0.,dot(reflect(ray,vec3(0.,1.,0.)),normalize(vec3(-.23,.451,-.864))));
 float gleam=pow(catchLight,15.)*(1.-upper)*(1.-bay)*(.18+.82*lightness);
 float sparkle=smoothstep(.617-spread,.834+spread,flash);
 col+=vec3(.984,.963,.852)*gleam*(.078+.136*facing+.665*sparkle);
 // Shallow sky reflections break into cool troughs and warm facets on
 // the upper channel. Reuse its wave field so the highlights travel with
 // the crests and disappear as the mip chain filters them at the horizon.
 float skim=pool*(1.-smoothstep(.12,.77,-ray.y))*(1.-smoothstep(76.,235.,cameraPosition.y));
 // Reflected skylight comes in broad patches with calm intervals,
 // underlaid by blue-green strokes and picked out by a few warm glints.
 float lit=smoothstep(.36,.73,.56*h+.44*drift+.4*wind);
 float breakLight=smoothstep(.34,.70,wave+.21*(chop-.5)+.19*fleck);
 float facet=smoothstep(.70-spread,.92+spread,flash)*breakLight;
 float pearl=lit*(.003+.081*breakLight)+(.21+.79*lit)*facet*.61;
 // Darken the lee of each crest. Only the small sunward lips carry
 // the full sky value. Broad swells remain blue between them.
 float lip=smoothstep(.19,.42,teeth+.135*(chop-.5))*smoothstep(.31,.67,wave);
 col+=nearPool*(vec3(.118,.188,.225)*teeth-vec3(.023,.055,.061)*(1.-facing));
 pearl=mix(pearl,.39*pearl+(.17+.16*lit)*lip,nearPool);
 col+=skim*(vec3(.079,.125,.166)*(wave-.59+.47*lace+.36*fleck)
            +vec3(.82,.795,.686)*pearl*(.18+.82*lightness));
 vec3 shade=vec3(.036,.122,.167)+vec3(.052,.086,.092)*(h+wave-.93);
 col=mix(col,shade,.58*lee+.26*contact);
 float foam=(1.-smoothstep(.48,2.3,bank))*smoothstep(.51,.76,chop+.26*(wave-.45)+.21*fleck);
 col+=vec3(.173,.252,.224)*foam*margin;
 col=mix(col,vec3(.768,.874,.829),surf*smoothstep(.296,.70,chop+.16*wave));
 if(overhead>0.){
   float shoal=exp(-19.*depth*depth)*(.79+.35*h);
   col=mix(col,offshore(p,lightness)+shoal*vec3(.079,.142,.159),overhead);
 }
 if(farScale>0.)col=mix(col,chartWater(p),farScale);
 float silver=(1.-smoothstep(.085,.44,-ray.y))*(1.-farScale);
 float fog=silver*smoothstep(515.,4360.+cameraPosition.y,d);
 col=mix(col,horizon,max(fog,limit));
 // A broken reflection reaches toward the horizon and vanishes before
 // the end of the water surface, along with the near ripple pattern.
 col+=ivory*silver*(.045+.097*lane)*glitter*(1.-limit)*(1.-.86*lee);
 // Water stores the ripple in alpha for the reflected scene pass.
 float normalSlip=.47*(wave-.5)+.19*(chop-.5)+pool*(.17*fleck+.18*lace)+nearPool*.29*teeth;
 gl_FragColor=vec4(col,mix(clamp(.41+normalSlip,.09,.69),1.,max(farScale,max(fog,limit))));
}`

const vapor =
  pigment +
  `
varying vec2 coord;
uniform float seed;
void main(){
 vec2 uv=coord*2.-1.;
 float fade=max(0.,1.-dot(uv,uv));
 float wash1=brush(uv*vec2(2.4,3.8)+seed-vec2(time*.18,time*.39));
 float curls=brush(uv*vec2(5.,6.)+wash1*2.6-time*.28);
 float cloud=.61*wash1+.39*curls;
 vec3 mist=mix(vec3(.45,.664,.745),vec3(.91,.957,.879),smoothstep(.235,.724,cloud));
 gl_FragColor=vec4(mist,fade*(.055+.414*smoothstep(.331,.686,cloud)));
}`

// A single instanced draw carries all the plumes. Each puff expands and
// curls in world space before its soft outline turns toward the camera.
export function createVents(
  vents: ReadonlyArray<readonly [number, number, number]>,
  origin: T.Vector3,
) {
  const group = new T.Group()
  group.position.copy(origin)
  if (!vents.length) return group
  const count = 6
  const steam = new T.ShaderMaterial({
    uniforms: { grain, time: tideClock },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float time;
      varying vec2 coord;
      varying float seed,opacity;
      void main(){
        float id=float(gl_InstanceID);
        float source=floor(id/${count}.);
        seed=source*17.37+id*3.23;
        float age=fract(id/${count}.+source*.37+time*(.177+.021*sin(source*1.73)));
        float turn=time*1.36+source*3.67-age*4.85;
        vec4 center=modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.);
        center.xyz+=vec3(.44*sin(turn)+.36*cos(source*2.7),3.37+.41*sin(seed),.42*cos(turn))*age;
        vec4 v=viewMatrix*center;
        float radius=.33+age*(.91+.14*cos(seed));
        float depth=-v.z;
        opacity=smoothstep(.03,.16,age)*(1.-smoothstep(.42,.98,age));
        opacity*=smoothstep(.46,1.9,depth)*(1.-smoothstep(66.,126.,depth));
        v.xy+=position.xy*vec2(1.,1.24)*radius;
        coord=uv*2.-1.;
        gl_Position=projectionMatrix*v;
      }`,
    fragmentShader:
      pigment +
      `
      varying vec2 coord;
      varying float seed,opacity;
      void main(){
        vec2 st=coord*vec2(1.73,1.19)+seed-vec2(.07,.34)*time;
        float roll=brush(st);
        float curl=wash(st*3.4+roll*2.8);
        float density=1.-dot(coord,coord)+.73*(roll-.5)+.37*(curl-.5);
        float edge=1.-smoothstep(.6,1.,dot(coord,coord));
        vec3 mist=mix(vec3(.403,.52,.486),vec3(.827,.857,.75),roll);
        gl_FragColor=vec4(mist,.244*opacity*edge*smoothstep(.06,1.12,density));
      }`,
  })
  const cloud = new T.InstancedMesh(new T.PlaneGeometry(2, 2), steam, vents.length * count)
  const transform = new T.Matrix4()
  vents.forEach(([x, y, z], i) => {
    transform.makeTranslation(x, z, -y)
    for (let j = 0; j < count; j++) cloud.setMatrixAt(i * count + j, transform)
  })
  cloud.computeBoundingSphere()
  if (cloud.boundingSphere) cloud.boundingSphere.radius += 5
  group.add(cloud)
  return group
}

function surface(fragmentShader: string, vertexColors = false) {
  return new T.ShaderMaterial({
    uniforms: {
      ...T.UniformsUtils.clone(T.UniformsLib.lights),
      grain,
      sunlight,
      finishArt: finishSheet,
      time: tideClock,
      art: artSheet,
    },
    vertexColors,
    vertexShader: vertex,
    fragmentShader,
    lights: true,
    side: T.DoubleSide,
  })
}

export function paintArchitecture(
  model: T.Group,
  sheltered = false,
  origin = new T.Vector3(),
  passages: T.Vector4[] = [],
  wells: T.Vector4[] = [],
) {
  model.traverse((mesh) => {
    if (!(mesh instanceof T.Mesh)) return
    const painted = (material: T.MeshStandardMaterial) => {
      const finish = surface(masonry, mesh.geometry.hasAttribute('color'))
      if (sheltered) {
        finish.defines.SHELTERED = 1
        finish.defines.PASSAGES = passages.length
        finish.defines.WELL_COUNT = wells.length
        if (wells.length) finish.uniforms.wells = { value: wells }
        if (passages.length) finish.uniforms.passages = { value: passages }
        finish.uniforms.districtOrigin = { value: origin }
      }
      finish.uniforms.base = { value: material.color ?? new T.Color(0xffffff) }
      finish.uniforms.emission = {
        value: (material.emissive?.clone() ?? new T.Color(0)).multiplyScalar(
          material.emissiveIntensity ?? 1,
        ),
      }
      finish.uniforms.metal = { value: material.metalness ?? 0 }
      finish.uniforms.roughness = { value: material.roughness ?? 1 }
      // Luminous glass can share a wet surface's roughness. Keep lamp
      // paint out of the animated streams and their shadow layer.
      if (material.roughness < 0.55 && material.metalness < 0.05 && !material.emissive?.getHex())
        finish.defines.AERATED = 1
      return finish
    }
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(painted) : painted(mesh.material)
    mesh.castShadow = mesh.receiveShadow = true
  })
}

export function createBasin(
  settings: Basin,
  field: T.Texture,
  meters: number,
  deepField: T.Texture = field,
  chart = new T.Vector3(0, 0, meters),
  dryCuts: T.Vector4[] = [],
) {
  const group = new T.Group()
  const springs = settings.spray.map(([x, y, r]) => new T.Vector4(x, 0, -y, r))
  const pool = surface(water)
  pool.defines.CUT_COUNT = dryCuts.length
  if (dryCuts.length) pool.uniforms.dryCuts = { value: dryCuts }
  pool.defines.SPRING_COUNT = springs.length
  pool.uniforms.springs = { value: springs }
  pool.uniforms.deepField = { value: deepField }
  pool.uniforms.chart = { value: chart }
  pool.uniforms.field = { value: field }
  pool.uniforms.meters = { value: meters }
  pool.uniforms.height = { value: settings.level }
  pool.uniforms.divide = { value: settings.divide }
  pool.uniforms.lockWidth = {
    value: Math.max(12, ...springs.map((p) => Math.abs(p.x) + p.w)) * 1.28,
  }
  pool.side = T.FrontSide
  const span = 200000
  // Concentrate vertices near the lock and both basin origins. Projecting
  // a single 400 km triangle against a 2 cm wake loses depth precision.
  const surfaceGeometry = new T.PlaneGeometry(span * 2, span, 32, 32)
  const pos = surfaceGeometry.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) / span,
      y = pos.getY(i) / span
    pos.setXY(
      i,
      span * (x - Math.sin(Math.PI * x) / Math.PI),
      span * (y - Math.sin(4 * Math.PI * y) / (4 * Math.PI)),
    )
  }
  for (const high of [false, true]) {
    const plane = new T.Mesh(surfaceGeometry, pool)
    // Underlap the low plane to close the gap outside the retaining wall
    // when it is seen from below. The upper water hides it from above.
    if (!high) plane.scale.y = 2
    plane.rotation.x = -Math.PI / 2
    plane.position.set(0, high ? settings.level : 0, (high ? -span / 2 : 0) - settings.divide)
    // Paint the opaque faces first, then shade only visible water pixels.
    plane.renderOrder = high ? 1 : 2
    plane.receiveShadow = true
    group.add(plane)
  }
  // Project only the camera's rotation. Setting the clip depth to the far
  // plane keeps the sky infinitely distant through a continuous dolly.
  const sky = new T.Mesh(
    new T.SphereGeometry(1, 48, 20),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { grain, sunlight, time: tideClock, art: artSheet },
      vertexShader: `varying vec3 direction;
        void main(){
          direction=position;
          vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*direction,1.);
          gl_Position=clip.xyww;
        }`,
      fragmentShader:
        pigment +
        skyPaint +
        `varying vec3 direction;
          void main(){gl_FragColor=vec4(skyColor(normalize(direction)),1.);}`,
    }),
  )
  sky.frustumCulled = false
  sky.renderOrder = 3
  group.add(sky)
  for (const [i, p] of springs.entries()) {
    for (let j = 0; j < 4; j++) {
      const mist = new T.Mesh(
        new T.PlaneGeometry(2.65 * p.w + 5 + j * 3, 7.6 + j * 1.25),
        new T.ShaderMaterial({
          uniforms: { grain, time: tideClock, seed: { value: i * 11 + j * 3.1 } },
          transparent: true,
          depthWrite: false,
          side: T.DoubleSide,
          vertexShader: `varying vec2 coord;
       void main(){coord=uv;vec4 center=modelViewMatrix*vec4(0.,0.,0.,1.);center.xy+=position.xy;gl_Position=projectionMatrix*center;}`,
          fragmentShader: vapor,
        }),
      )
      mist.position.set(p.x + Math.sin(j * 3.7 + i) * 2, j * 0.49 + 0.66, p.z + 1.3 + j * 1.62)
      group.add(mist)
    }
  }
  return group
}
