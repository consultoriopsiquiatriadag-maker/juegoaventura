/* =========================================
   AEROCALMA – THERAPEUTIC AIRPORT SIMULATOR
   game.js v3.0 – GTA-style Visual Upgrade
   ========================================= */
'use strict';

// ── STATE ──────────────────────────────────────────
let scene, camera, renderer, controls;
let composer; // postprocessing
// Privacidad: todos los datos (ansiedad pre/post, diary, progreso) quedan en localStorage del navegador.
// No se envia informacion a ningun servidor. Sin tracking, analytics ni telemetria.

let isGameActive=false, isPaused=false, currentZoneIndex=-1;
let visitedZones=new Set(), breathCount=0;
let speechSynth=window.speechSynthesis, isSpeaking=false;
let cachedVoices=[];
let breathInterval=null, breathPhaseTimer=null, breathCycles=0;
const movement={forward:false,backward:false,left:false,right:false};
const velocity=new THREE.Vector3();
const clock=new THREE.Clock();
// Velocidad de caminata en m/s. Antes la fórmula daba ~50 m/s en computadora y
// ~12,6 m/s en celular: desplazamientos tan rápidos favorecen el mareo.
// 3,5 m/s = paso ágil (una persona camina a ~1,4 m/s); cruza el hall en ~40 s.
const PLAYER_SPEED=3.5, PLAYER_HEIGHT=1.68;
const PLAYER_SPEED_CALM=2.2; // Modo calma: velocidad reducida para menor estimulacion
let npcs=[], ringMeshes=[], luggageBelt=null;
let flightBoardCanvas, flightBoardCtx, flightBoardTexture;
let boardTimer=0;
let _boardVersion=-1;  // F32: última versión del horario dibujada en el tablero
let gltfLoader=null, cabinMixers=[];
let ambientLight=null;
const AMBIENT_COLOR=0xffe2bf;     // ambiente cálido (≈3200 K)
const AMBIENT_BASE=0.20;          // intensidad base del ciclo ambiental (relleno bajo → sombras visibles)
const SUN_INTENSITY=1.8;          // sol dominante sobre el piso iluminado
const HEMI_INTENSITY=0.10;        // relleno de cielo
const CEIL_LIGHT_INTENSITY=0.22;  // luces puntuales del techo del hall
const SUN_COLOR=0xfffaed;         // sol de tarde, blanco apenas cálido
// Dirección HACIA el sol: entra por los ventanales del lado +X, ~36° de elevación.
// La usan la luz direccional, el cielo y los haces volumétricos (js/light-shafts.js).
const SUN_DIRECTION=new THREE.Vector3(65,50,25).normalize();
// Niebla: da profundidad a la terminal sin tapar el fondo del hall
// (0.007 → 25% a 75 m, el avión sigue visible).
const FOG_COLOR=0xd6e0ec, FOG_DENSITY=0.007;
let gameStartTime=0;            // ms al iniciar recorrido
let menuAnimId=null;            // requestAnimationFrame del canvas del menú
const prefersReducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const isMobile = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
// ══════════════════════════════════════════════════
// FASE 15 -- CALIDAD DE RENDERIZADO
// ══════════════════════════════════════════════════
const BLOOM_STRENGTH=0.25;      // bloom base (calidad normal/alta): halo sutil, no deslumbra
const QUALITY_LEVELS={
  ultra:{pixelRatio:Math.min(devicePixelRatio,2),shadowEnabled:true,shadowSize:4096,bloomStrength:0.35},
  high:{pixelRatio:Math.min(devicePixelRatio,2),shadowEnabled:true,shadowSize:4096,bloomStrength:BLOOM_STRENGTH},
  normal:{pixelRatio:isMobile?Math.min(devicePixelRatio,1.5):Math.min(devicePixelRatio,2),shadowEnabled:true,shadowSize:isMobile?1024:2048,bloomStrength:BLOOM_STRENGTH},
  low:{pixelRatio:1,shadowEnabled:false,bloomStrength:0,reduceNPCs:false}
};
let currentQuality='normal';
let sunLight=null; // sol principal (setupLighting); su mapa de sombras sigue a la calidad
// Resolución del mapa de sombras del sol. Antes shadowSize no se usaba:
// el sol quedaba siempre en 2048 aunque se eligiera "alta" o "ultra".
function applySunShadowSize(size){
  if(!sunLight || sunLight.shadow.mapSize.x===size) return;
  sunLight.shadow.mapSize.set(size,size);
  if(sunLight.shadow.map){ sunLight.shadow.map.dispose(); sunLight.shadow.map=null; } // se recrea al próximo render
}
function setQuality(level,silent){
  if(!QUALITY_LEVELS[level]) return;
  currentQuality=level;
  // En celular se llama antes de init(): sin renderer todavía. Antes esto
  // cortaba todo el script y el simulador no arrancaba en móviles.
  // Se guarda el nivel y init() lo aplica al crear el renderer.
  if(!renderer) return;
  var q=QUALITY_LEVELS[level];
  renderer.setPixelRatio(q.pixelRatio);
  renderer.shadowMap.enabled=q.shadowEnabled;
  if(q.shadowSize>0 && renderer.shadowMap.enabled){
    renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    applySunShadowSize(q.shadowSize);
  }
  if(composer){
    var bloomPass=composer.passes.find(function(p){return p instanceof THREE.UnrealBloomPass;});
    if(bloomPass) bloomPass.strength=q.bloomStrength;
  }
  if(!silent) showToast('Calidad: '+level+(isMobile?' (movil)':''));
}
// Auto-detect quality on mobile
if(isMobile) setQuality('low');
let calmMode=false;             // Modo Calma: estimulación reducida
let isThirdPerson=false;         // FASE 75: true cuando camMode>0 (se mantiene por compatibilidad)
// ── FASE 75 (F41): CÁMARAS INTERCAMBIABLES ──
// `camera` sigue siendo el jugador (posición, choques, zonas, interacciones);
// en tercera persona la imagen se dibuja desde `viewCam`, que va detrás.
const CAM_MODES=[
  {name:'Primera persona',ico:'👁️'},
  {name:'Tercera persona cercana',ico:'🧍',back:2.3,up:0.45,side:0.55,lift:0.35},
  {name:'Tercera persona panorámica',ico:'🏞️',back:5.4,up:1.45,side:0.6,lift:0.6}
];
let camMode=0, viewCam=null, _renderPass=null, _camInstant=false;
try{ const v=parseInt(localStorage.getItem('aerocalma_cam'),10); if(v>=0&&v<3) camMode=v; _camInstant=localStorage.getItem('aerocalma_cam_instant')==='1'; }catch(e){}
isThirdPerson=camMode>0;
let playerMesh=null;
let playerWorldPos=new THREE.Vector3(0,PLAYER_HEIGHT,52);
let _normalFogDensity=0.006;   // se lee después de setupLighting() para manejar Sky on/off

// ── AMBIENTE SONORO (Fase 5) ──────────────────────
// Apagado por defecto: el recorrido empieza siempre sin audio.
// El usuario lo activa voluntariamente (botón en menú o pausa).
// Sonido ambiente: activo por defecto; arranca con el clic en "Iniciar Recorrido"
// (política de audio de los navegadores) y se recuerda si la persona lo apaga.
let audioEnabled=_loadSoundPref();
function _loadSoundPref(){ try{ return localStorage.getItem('aerocalma_sound')!=='off'; }catch(e){ return true; } }
let audioCtx=null, ambientMaster=null, musicGainNode=null, hallGainNode=null;
let ambientNodes=null;            // referencias para detener/limpiar al salir
const AMBIENT_MUSIC_BASE=0.05;    // música -- volumen bajo, no invasivo
const AMBIENT_HALL_BASE=0.35;     // FASE 72: grabación real de hall (ajustable)
let textScale=1;                // Escala de texto del panel de zona (0.85 – 1.4)
let guidedMode=true;            // true = panel abre automático al entrar a zona
let startAtZone=-1;             // índice de zona para ir directo al iniciar (goToZone)
const DIARY_KEY='aerocalma_diary';
let anxietyPre=-1;              // nivel de ansiedad antes del recorrido (0-10, -1 = no seleccionó)
let anxietyPost=-1;             // nivel de ansiedad al terminar el recorrido
// ── MOBILE ─────────────────────────────────────────
let mobileYaw = Math.PI;
let mobilePitch = 0;
const joystick  = { active:false, id:null, baseX:0, baseY:0, nx:0, ny:0 };
const lookTouch = { active:false, id:null, lastX:0, lastY:0 };
let rotateLeft=false, rotateRight=false; // botones de rotación móvil

// ── HELPERS ───────────────────────────────────────
// mkMat: PBR MeshStandardMaterial -- mejora visual base automática
function mkMat(c,o={}){
  const defaults={ roughness:0.75, metalness:0.0 };
  // Si se pasa emissive, emissiveIntensity, transparent, opacity -- se respetan
  return new THREE.MeshStandardMaterial({color:c, ...defaults, ...o});
}
// mkStd: alias explícito con parámetros PBR completos
function mkStd(c,rough=0.75,metal=0.0,opts={}){
  return new THREE.MeshStandardMaterial({color:c,roughness:rough,metalness:metal,...opts});
}
// mkLamb: MeshLambertMaterial -- difuso sin cálculos especulares, para props decorativos
// Fase 8: úsalo en props pequeños (bancos, señales, detalles de tiendas, etc.)
function mkLamb(c,opts={}){
  return new THREE.MeshLambertMaterial({color:c,...opts});
}
function mkBox(w,h,d){ return new THREE.BoxGeometry(w,h,d); }

function box(x,y,z,w,h,d,col,cast=true,recv=true,matOpts={}){
  const m=new THREE.Mesh(mkBox(w,h,d), matOpts.mat||mkMat(col,matOpts));
  m.position.set(x,y+h/2,z); m.castShadow=cast; m.receiveShadow=recv;
  scene.add(m); _staticProps.add(m); return m;
}
function cyl(x,y,z,rt,rb,h,seg,col,cast=true){
  const m=new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,seg),mkMat(col));
  m.position.set(x,y+h/2,z); m.castShadow=cast; scene.add(m); _staticProps.add(m); return m;
}
function tex(w,h,fn){
  const c=document.createElement('canvas'); c.width=w; c.height=h;
  const ctx=c.getContext('2d'); fn(ctx,c);
  return new THREE.CanvasTexture(c);
}
function sign(x,y,z,sw,sh,depth,canvasTex,ry=0,emissive=0x111111){
  const mat=new THREE.MeshLambertMaterial({map:canvasTex,emissive,emissiveIntensity:0.35});
  const m=new THREE.Mesh(mkBox(sw,sh,depth),mat);
  m.position.set(x,y,z); m.rotation.y=ry; scene.add(m); return m;
}

// ══════════════════════════════════════════════════
// FASE 13 -- TIPS TERAPEUATICOS POR ZONA
// ══════════════════════════════════════════════════
function getZoneTherapyTip(zoneId){
  const tips={
    entrance:'Podes usar la tecnica de respiracion 4-7-8 antes de entrar.',
    checkin:'Tenelos documentos listos reduces la ansiedad al maximo.',
    security:'Recorda: si el arco suena, no es peligro -- es un boton o llaves.',
    lounge:'Usa esta zona para descansar. Camina un poco antes de seguir.',
    boarding:'Cuando subas, buscá el asiento de pasillo para sensacion de control.',
    plane:'La turbulencia es como baches de auto -- incomoda pero segura.',
    arrival:'Felicitaciones! Cada vuelo completado reduce el miedo al siguiente.'
  };
  return tips[zoneId]||'Tomate un momento para respirar y observar tu entorno.';
}
function openCurrentZonePanel(){ if(currentZoneIndex>=0){ openZonePanel(currentZoneIndex); narrateCurrentZone(); } }
function openCurrentZonePanelAndTip(){
  if(currentZoneIndex>=0){
    openZonePanel(currentZoneIndex);
    narrateCurrentZone();
    showToast(getZoneTherapyTip(ZONE_DATA[currentZoneIndex].id));
  }
}


// ── INIT ──────────────────────────────────────────
function init(){
  scene=new THREE.Scene();
  scene.background=new THREE.Color(0x87ceeb);
  scene.fog=new THREE.FogExp2(FOG_COLOR,FOG_DENSITY);

  camera=new THREE.PerspectiveCamera(72,innerWidth/innerHeight,0.1,400);
  camera.position.set(0,PLAYER_HEIGHT,52);

  renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  renderer.setSize(innerWidth,innerHeight);
  // Fase 8: móvil cap 1.5 (era 2) -- mayor impacto en batería y frame rate
  renderer.setPixelRatio(isMobile?Math.min(devicePixelRatio,1.5):Math.min(devicePixelRatio,2));
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  // Color: ACES Filmic comprime las luces altas de forma suave (look cinematográfico,
  // sin blancos quemados) y sRGB es el espacio de salida de la pantalla.
  // Con el composer, ACES se aplica en la RenderPass y el sRGB en la pasada final
  // (ver setupPostProcessing).
  renderer.outputEncoding=THREE.sRGBEncoding;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.1;
  if(currentQuality!=='normal') setQuality(currentQuality,true); // p. ej. 'low' en celular
  document.body.insertBefore(renderer.domElement,document.getElementById('ui-root'));

  controls=new THREE.PointerLockControls(camera,renderer.domElement);
  scene.add(controls.getObject());
  // FASE 129: el navegador sólo deja tomar el mouse tras un click o una tecla que cuente como
  // gesto (Esc no cuenta). Antes, al cerrar una ventana con Esc, se pedía igual y aparecían
  // errores en la consola. Ahora, sin gesto válido, se avisa que hay que hacer click.
  controls.lock=function(){
    if(navigator.userActivation&&!navigator.userActivation.isActive){
      if(isGameActive&&!isPaused&&!uiModalOpen) showToast('🖱 Hacé click en la escena para mirar alrededor con el mouse.');
      return;
    }
    try{ const p=this.domElement.requestPointerLock(); if(p&&p.catch) p.catch(()=>{}); }catch(e){}
  };

  // GLTF Loader
  if(typeof THREE.GLTFLoader !== 'undefined') gltfLoader=new THREE.GLTFLoader();

  _T('setupLighting',()=>setupLighting());
  _T('setupDustParticles',()=>setupDustParticles());
  // Guardar densidad base de niebla (depende de si Three.Sky está disponible)
  if(scene.fog) _normalFogDensity=scene.fog.density;
  _T('buildWorld',()=>buildWorld());
  _T('_arrHideIntruders',()=>_arrHideIntruders()); // FASE 48: la sala de llegadas queda limpia
  _T('_airsideCut',()=>_airsideCut());       // FASE 70: el hall termina en el ventanal de la puerta A7
  _T('buildAirside',()=>buildAirside());      // FASE 70: plataforma, avión completo por fuera y handling
  _T('buildInteractiveSpots',()=>buildInteractiveSpots()); // FASE 37: mostrador B2 y kiosko de bienestar
  _T('buildGuideArrows',()=>buildGuideArrows());      // FASE 58: flechas guía en el piso
  // FASE 83-A: las luces se ajustan a la GPU ANTES del primer dibujo. Antes se hacía
  // después del reflejo: en celular los sombreados se compilaban dos veces (con
  // 58 luces y otra vez con 12), unos 5 s de carga perdidos.
  window._lightFit=fitLightsToGPU(); // FASE 41: evita la pantalla blanca en GPUs de celular
  _T('captureFloorReflections',()=>captureFloorReflections()); // después del mundo y antes de las personas
  _T('spawnNPCs',()=>spawnNPCs(isMobile)); // en celular, versión liviana (5 caminantes + tripulación)
  _T('upgradeHallWalkers',()=>upgradeHallWalkers()); // FASE 86: personas del hall con esqueleto (se cargan solas)
  _T('spawnStaffNPCs',()=>spawnStaffNPCs());
  _T('upgradeStaff',()=>upgradeStaff());   // FASE 88: personal sin rostro propio con esqueleto
  _T('upgradeRoles',()=>upgradeRoles());   // FASE 89: Madrid, PSA, B2 y doctor
  _T('loadCabinCrew',()=>loadCabinCrew());
  _T('upgradeCrew',()=>upgradeCrew());     // FASE 90: TCP y pilotos (después de crear la tripulación de cabina)
  _T('optimizeSceneResources',()=>optimizeSceneResources()); // FASE 36: comparte materiales/geometrías y fusiona props fijos
  _T('buildCabinPassengers',()=>_paxGlbLoad()); // FASE 138 pasajeros sentados y embarcando · F140: con los personajes nuevos (al cargar)
  _T('buildArrivalPax',()=>buildArrivalPax());   // FASE 139 pasajeros que bajan con vos y esperan la valija
  _T('collectMadrid',()=>_collectMadrid());   // FASE 105: Madrid oculto hasta que llegás
  _T('setupPostProcessing',()=>setupPostProcessing());
  _T('setupEvents',()=>setupEvents());
  _T('setupInteractionUI',()=>setupInteractionUI());
  _T('animate',()=>animate());
  setTimeout(animLoad,200);
}

// ── POST PROCESSING ────────────────────────────────
function setupPostProcessing(){
  // Sin postprocesado en móvil -- ahorra GPU y mejora framerate
  if(isMobile){ composer=null; return; }
  if(typeof THREE.EffectComposer==='undefined'){ composer=null; return; }

  // Buffers intermedios en media precisión (HalfFloat): la imagen viaja en
  // espacio lineal y en 8 bits se verían bandas en sombras y degradés.
  const caps=renderer.capabilities;
  const halfFloatOK=caps.isWebGL2 || !!renderer.extensions.get('OES_texture_half_float');
  const pr=renderer.getPixelRatio();
  // Mínimo 1 px: si la ventana arranca oculta (tamaño 0) los buffers quedarían
  // vacíos y WebGL tiraría errores hasta el primer resize.
  const vw=Math.max(1,innerWidth), vh=Math.max(1,innerHeight);
  const rtOpts={
    minFilter:THREE.LinearFilter, magFilter:THREE.LinearFilter, format:THREE.RGBAFormat,
    type:halfFloatOK?THREE.HalfFloatType:THREE.UnsignedByteType
  };
  // El antialias del canvas no aplica a los buffers del composer: en WebGL2 se
  // usa un buffer con multisampling para que los bordes no salgan dentados.
  const useMSAA=caps.isWebGL2 && THREE.WebGLMultisampleRenderTarget;
  const rt=useMSAA
    ? new THREE.WebGLMultisampleRenderTarget(vw*pr,vh*pr,rtOpts)
    : new THREE.WebGLRenderTarget(vw*pr,vh*pr,rtOpts);
  if(useMSAA) rt.samples=4;
  composer=new THREE.EffectComposer(renderer,rt);

  // 1) Escena → buffer lineal. ACES se aplica acá (renderer.toneMapping),
  //    así el umbral del bloom trabaja sobre valores ya tonemapeados (0..1).
  _renderPass=new THREE.RenderPass(scene,camera);   // FASE 75: la cámara de dibujo cambia según el modo
  composer.addPass(_renderPass);

  // 2) Bloom con umbral alto: solo lo casi blanco brilla (LEDs del techo,
  //    texto de las pantallas FIDS, claraboyas). El piso al sol queda debajo.
  const bloomPass=new THREE.UnrealBloomPass(
    new THREE.Vector2(vw,vh),
    BLOOM_STRENGTH, // strength -- halo sutil
    0.4,            // radius   -- halo corto y suave, no "niebla" de luz
    0.88            // threshold (luminancia lineal tras ACES). Medido: con 0.85 la
                    // pared blanca al sol también brillaba (~15% de la imagen)
  );
  composer.addPass(bloomPass);

  // 3) Lineal → sRGB. Sin esta pasada la imagen sale oscura y lavada, y la
  //    pasada final del bloom de r128 volvía a aplicar ACES por segunda vez.
  if(THREE.GammaCorrectionShader){
    composer.addPass(new THREE.ShaderPass(THREE.GammaCorrectionShader));
  }
  // Resize handler del composer -- el de camera/renderer está en setupEvents
}

function animLoad(){
  // FASE 73: sigue desde el porcentaje real que dejó la carga de archivos
  if(window.__loadIv) clearInterval(window.__loadIv);
  const set=window.__setLoadPct||(()=>{});
  let w=window.__loadPct||0; set(w);
  const iv=setInterval(()=>{ w+=1.2; set(Math.min(w,100));
    if(w>=100){ clearInterval(iv); setTimeout(()=>{ document.getElementById('loading-screen').classList.add('hidden'); document.getElementById('main-menu').classList.remove('hidden'); startMenuAnimation(); updateDiaryDisplay(); },400); }
  },20);
}

// ── LIGHTING ──────────────────────────────────────
function setupLighting(){
  // Ambiente cálido (tono miel suave) -- rellena las zonas en sombra sin aplanarlas
  ambientLight=new THREE.AmbientLight(AMBIENT_COLOR,AMBIENT_BASE);
  scene.add(ambientLight);

  // Luz solar de media tarde entrando por los ventanales laterales.
  // Viene del lado +X (ventanales derechos), baja (~36° de elevación),
  // así los pilares, bancos y personas proyectan sombras largas y oblicuas
  // que cruzan el hall hacia los ventanales de enfrente.
  // El sol es la fuente dominante sobre el piso iluminado; si el relleno
  // (ambiente + hemisferio + techo) pesa más, las sombras desaparecen.
  const HALL_CENTER=new THREE.Vector3(0,0,-5);
  const SUN_DIR=SUN_DIRECTION;
  const sun=new THREE.DirectionalLight(SUN_COLOR,SUN_INTENSITY);
  sun.position.copy(HALL_CENTER).addScaledVector(SUN_DIR,140);
  sun.target.position.copy(HALL_CENTER);
  scene.add(sun.target);
  sun.castShadow=true;
  sunLight=sun;
  sun.shadow.mapSize.width=sun.shadow.mapSize.height=QUALITY_LEVELS[currentQuality].shadowSize||1024;
  // Frustum ajustado al hall (38×142) en vez de ±120 → ~40% más resolución por texel
  sun.shadow.camera.left=-85; sun.shadow.camera.right=85;
  sun.shadow.camera.top=85;   sun.shadow.camera.bottom=-85;
  sun.shadow.camera.near=1;   sun.shadow.camera.far=300;
  sun.shadow.bias=-0.0004;
  sun.shadow.normalBias=0.03; // sol rasante → evita "shadow acne" en el piso
  scene.add(sun);

  // Relleno de cielo suave (era 0.30), no compite con el sol
  scene.add(new THREE.HemisphereLight(0x9ad5f5,0x9a8060,HEMI_INTENSITY));

  // Luces de techo del terminal -- cálidas, sin saturar
  // Fase 8: reducidas de 24 (8z×3x) a 8 (8z×1 central) → misma percepción, mejor rendimiento
  // Bajadas (eran 0.70): de día el sol manda; fuertes "rellenaban" todas las sombras
  [-55,-40,-25,-10,5,20,35,50].forEach(z=>{
    const l=new THREE.PointLight(0xfff5e0,CEIL_LIGHT_INTENSITY,30);
    l.position.set(0,11.5,z); scene.add(l);
  });

  // Luces de acento por zona (colored)
  // Fase 8: intensidad 0.45 (era 0.7) -- más sutil, coherente con baja estimulación
  ZONE_DATA.forEach(z=>{
    const l=new THREE.PointLight(z.color,0.45,10);
    l.position.set(z.position.x,2,z.position.z); scene.add(l);
  });

  // Luces de la cabina del avión: ver _cabinLighting() (dentro del fuselaje)

  // Sky atmosférico
  if(typeof THREE.Sky !== 'undefined'){
    const sky=new THREE.Sky();
    sky.scale.setScalar(450);
    scene.add(sky);
    const su=sky.material.uniforms;
    // FASE 84: cielo más limpio y azul (antes 2.5 / 2.0 / 0.008 se veía casi blanco
    // a través de los ventanales y de la puerta A7)
    su['turbidity'].value=1.2;
    su['rayleigh'].value=1.0;
    su['mieCoefficient'].value=0.004;
    su['mieDirectionalG'].value=0.82;
    su['sunPosition'].value.copy(SUN_DIR); // cielo coherente con la luz direccional
    scene.background=null; // Sky reemplaza el fondo sólido
    scene.fog=new THREE.FogExp2(FOG_COLOR,FOG_DENSITY);
  }
}

// ══════════════════════════════════════════════════
// ATMOSPHERIC DUST PARTICLES
// ══════════════════════════════════════════════════
function setupDustParticles(){
  const count=300;
  const positions=new Float32Array(count*3);
  for(let i=0;i<count;i++){
    positions[i*3]=(Math.random()-0.5)*36;
    positions[i*3+1]=Math.random()*8+0.5;
    positions[i*3+2]=(Math.random()-0.5)*140;
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(positions,3));
  const mat=new THREE.PointsMaterial({color:0xfff5e0,size:0.04,transparent:true,opacity:0.35,sizeAttenuation:true});
  const particles=new THREE.Points(geo,mat);
  scene.add(particles);
}

// ══════════════════════════════════════════════════
// BUILD WORLD
// ══════════════════════════════════════════════════
// FASE 83-A: cuánto tarda cada parte del armado (window.__initTimes, en ms)
window.__initTimes=[];
function _T(name,fn){ const t=performance.now(); const r=fn(); window.__initTimes.push([name,Math.round(performance.now()-t)]); return r; }
function buildWorld(){
  _T('buildGround',()=>buildGround()); _T('buildShell',()=>buildShell()); _T('buildFloorTile',()=>buildFloorTile()); _T('buildCeiling',()=>buildCeiling());
  _T('buildWalls',()=>buildWalls()); _T('buildPillars',()=>buildPillars());
  _T('buildEntrance',()=>buildEntrance()); _T('buildCheckIn',()=>buildCheckIn()); _T('buildSecurity',()=>buildSecurity());
  _T('buildLounge',()=>buildLounge()); _T('buildBoarding',()=>buildBoarding()); _T('buildPlane',()=>buildPlane()); _T('buildArrivals',()=>buildArrivals()); // FASE 48: llegadas en Madrid (reemplaza la zona vieja)
  _T('buildShops',()=>buildShops()); _T('buildDirectionSigns',()=>buildDirectionSigns()); _T('buildFlightBoard',()=>buildFlightBoard()); // Fase 6: tiendas laterales enriquecidas
  // ── FASE 2: Estructuras base del hall ──────────
  _T('buildTransitionBenches',()=>buildTransitionBenches());
  _T('buildInfoPosts',()=>buildInfoPosts());
  _T('buildSidewallWindows',()=>buildSidewallWindows());
  // F31: haces de luz volumétrica entrando por los ventanales soleados
  if(window.AeroLightShafts){ AeroLightShafts.build(scene,SUN_DIRECTION); AeroLightShafts.setCalm(calmMode); }
  _T('buildCorridorEdgeMarkers',()=>buildCorridorEdgeMarkers());
  // ── FASE 3: Puestos funcionales del hall ───────
  _T('buildServicePosts',()=>buildServicePosts());
  _T('buildHallAmbience',()=>buildHallAmbience());
  // ───────────────────────────────────────────────
  // (FASE 66: la vista de "pista" pintada frente a la entrada se reemplazó por la calle real)
  _T('buildExterior',()=>buildExterior()); _T('buildZoneRings',()=>buildZoneRings());
  // ── FASE 25: Calidad máxima del hall ───────────
  _T('buildEntranceFacade',()=>buildEntranceFacade());   // FASE 66: frente vidriado con puertas y calle con autos
  _T('buildEntranceSideWindows',()=>buildEntranceSideWindows());
  _T('buildHallQuality',()=>buildHallQuality());
  // ── FASE 29: Señalética suspendida (puertas, baños, FIDS) ──
  if(window.AeroSignage){ AeroSignage.build(scene); AeroSignage.setCalm(calmMode); }
  // ── FASE 33: Sendero de tránsito + delimitadores (al final: ve todo lo construido) ──
  _T('buildTransitGuide',()=>buildTransitGuide());
}

// ─── GROUND ──────────────────────────────────────
function buildGround(){
  // FASE 70: pasto y pista con un hueco donde está la plataforma (3 m más abajo)
  const A=AIRSIDE, gMat=mkMat(0x5a8a55), tMat=mkMat(0x4a4a4a);
  const R=(x0,x1,z0,z1,y,m)=>{ if(x1<=x0||z1<=z0) return; const p=new THREE.Mesh(new THREE.PlaneGeometry(x1-x0,z1-z0),m); p.rotation.x=-Math.PI/2; p.position.set((x0+x1)/2,y,(z0+z1)/2); p.receiveShadow=true; scene.add(p); };
  R(-300,300,A.cutZ,300,0,gMat); R(-300,300,-300,A.z1,0,gMat); R(-300,A.x0,A.z1,A.cutZ,0,gMat); R(A.x1,300,A.z1,A.cutZ,0,gMat);
  R(-65,65,A.cutZ,105,0.02,tMat); R(-65,65,-215,A.z1,0.02,tMat);
  // Touchdown zone markings (two rows of barred rectangles)
  const tdMat=mkMat(0xffffff,{roughness:0.5});
  for(let row=0;row<2;row++){
    for(let i=0;i<10;i++){
      const bar=new THREE.Mesh(new THREE.PlaneGeometry(2.5,1.5),tdMat);
      bar.rotation.x=-Math.PI/2; bar.position.set(-15+i*3,0.05,-78-row*8); scene.add(bar);
    }
  }
  // Centerline dashed
  for(let i=0;i<15;i++){ const m=new THREE.Mesh(new THREE.PlaneGeometry(2.5,18),tdMat); m.rotation.x=-Math.PI/2; m.position.set(0,0.04,-70-i*10); scene.add(m); }
  // Threshold markings (4 bars wide)
  for(let row=0;row<4;row++){
    for(let col=0;col<3;col++){
      const m=new THREE.Mesh(new THREE.PlaneGeometry(1.5,5),tdMat); m.rotation.x=-Math.PI/2; m.position.set(-3+col*3,0.04,-88+row*2.5); scene.add(m);
    }
  }
  // Runway edge lights (continuous white along edges)
  const edgeMat=mkMat(0xffffff,{emissive:0xffffff,emissiveIntensity:0.4});
  const redMat=mkMat(0xff0000,{emissive:0xff0000,emissiveIntensity:0.6});
  const grnMat=mkMat(0x00ff00,{emissive:0x00ff00,emissiveIntensity:0.6});
  for(let i=0;i<20;i++){
    const rz=-70-i*10;
    const side=new THREE.Mesh(mkBox(0.2,0.3,0.2),i<4?redMat:i>15?grnMat:edgeMat);
    side.position.set(-14.5,0.2,rz); scene.add(side);
    const side2=new THREE.Mesh(mkBox(0.2,0.3,0.2),i<4?redMat:i>15?grnMat:edgeMat);
    side2.position.set(14.5,0.2,rz); scene.add(side2);
  }
  // PAPI lights (4 per side, on short pylons at runway edge)
  for(let side=-1;side<=1;side+=2){
    for(let i=0;i<4;i++){
      const papi=new THREE.Mesh(mkBox(0.15,0.15,0.15),grnMat);
      papi.position.set(side*15,2.5,-90+i*3); scene.add(papi);
      const papiPole=new THREE.Mesh(mkBox(0.05,2.5,0.05),mkMat(0x333333));
      papiPole.position.set(side*15,1.25,-90+i*3); scene.add(papiPole);
    }
  }
  // Approach lights (PAPI-style row + runway end lights)
  for(let i=0;i<25;i++){
    const al=new THREE.Mesh(mkBox(0.2,0.4,0.2),edgeMat); al.position.set(0,0.2,-115-i*3); scene.add(al);
  }
  // Runway end lights (red at far end)
  for(let i=0;i<6;i++){
    const rel=new THREE.Mesh(mkBox(0.3,0.3,0.3),redMat); rel.position.set(-25+i*10,0.2,-140); scene.add(rel);
    const rel2=new THREE.Mesh(mkBox(0.3,0.3,0.3),redMat); rel2.position.set(-25+i*10,0.2,-143); scene.add(rel2);
  }
  // Taxiway edge blue lights
  const blueMat=mkMat(0x0000ff,{emissive:0x0000ff,emissiveIntensity:0.5});
  for(let i=0;i<15;i++){
    const bl=new THREE.Mesh(mkBox(0.15,0.15,0.15),blueMat); bl.position.set(-18,0.15,-60-i*8); scene.add(bl);
    const bl2=new THREE.Mesh(mkBox(0.15,0.15,0.15),blueMat); bl2.position.set(18,0.15,-60-i*8); scene.add(bl2);
  }
  // Taxiway dashed centerline (yellow)
  for(let i=0;i<15;i++){
    const td=new THREE.Mesh(new THREE.PlaneGeometry(1.5,3),mkMat(0xddaa00,{emissive:0x443300,emissiveIntensity:0.3}));
    td.rotation.x=-Math.PI/2; td.position.set(0,0.05,-60-i*8); scene.add(td);
  }
  // Apron markings (parking zone lines)
  for(let i=0;i<5;i++){
    const pz=new THREE.Mesh(new THREE.PlaneGeometry(8,0.3),mkMat(0xffffff,{roughness:0.6}));
    pz.rotation.x=-Math.PI/2; pz.position.set(0,0.05,-30-i*6); scene.add(pz);
    const pzl=new THREE.Mesh(new THREE.PlaneGeometry(0.3,6),mkMat(0xffffff,{roughness:0.6}));
    pzl.rotation.x=-Math.PI/2; pzl.position.set(-4,0.05,-30-i*6); scene.add(pzl);
    const pzr=new THREE.Mesh(new THREE.PlaneGeometry(0.3,6),mkMat(0xffffff,{roughness:0.6}));
    pzr.rotation.x=-Math.PI/2; pzr.position.set(4,0.05,-30-i*6); scene.add(pzr);
  }
  // Terminal approach apron
  const apMat=mkMat(0x505050,{roughness:0.6});
  const apron=new THREE.Mesh(new THREE.PlaneGeometry(50,20),apMat);
  apron.rotation.x=-Math.PI/2; apron.position.set(0,0.01,-40); scene.add(apron);
}

// ─── SHELL ───────────────────────────────────────
function buildShell(){
  // Main terminal body -- beige structural box
  box(0,0,-5,40,14,142,0xe0d8cc,false,false);

  // Glass curtain wall facade (multi-panel airport terminal glass)
  const gMat=mkMat(0x88b8d8,{transparent:true,opacity:0.3,roughness:0.1,metalness:0.05});
  const gMat2=mkMat(0x99ccee,{transparent:true,opacity:0.25,roughness:0.15,metalness:0.08});
  // Left glass panel (z=6)
  const glL=new THREE.Mesh(mkBox(12,10,0.3),gMat); glL.position.set(-14,6,6); scene.add(glL);
  // Center-left glass panel
  const glCL=new THREE.Mesh(mkBox(12,10,0.3),gMat); glCL.position.set(-1,6,6); scene.add(glCL);
  // Center-right glass panel
  const glCR=new THREE.Mesh(mkBox(12,10,0.3),gMat2); glCR.position.set(12,6,6); scene.add(glCR);
  // Right glass panel
  const glR=new THREE.Mesh(mkBox(12,10,0.3),gMat); glR.position.set(25,6,6); scene.add(glR);
  // Upper glass band (clerestory)
  const glU=new THREE.Mesh(mkBox(40,1.5,0.2),gMat); glU.position.set(0,13,6); scene.add(glU);

  // Roof overhang with deeper fascia
  box(0,13.5,23,46,0.8,14,0xb0a898,false,false);
  box(0,13.8,23,46,0.3,2,0xa09888,false,false);

  // Side walls (glass strip lower, solid upper)
  const sideMat=mkMat(0xccc4b8,{roughness:0.7});
  const glassSide=mkMat(0x88b8d8,{transparent:true,opacity:0.2,roughness:0.2});
  box(-20,0,-5,0.5,14,142,0xccc4b8,false,false);
  box(20,0,-5,0.5,14,142,0xccc4b8,false,false);
  // Lower glass strip on left wall (z=6 to z=56)
  const sideGlassL=new THREE.Mesh(mkBox(0.3,3,50),glassSide); sideGlassL.position.set(-20.15,2,26); scene.add(sideGlassL);
  // Lower glass strip on right wall
  const sideGlassR=new THREE.Mesh(mkBox(0.3,3,50),glassSide); sideGlassR.position.set(20.15,2,26); scene.add(sideGlassR);

  // Main entrance canopy -- large overhang above door zone
  box(0,10.5,36,24,1.5,3,0x808890,false,false);
  const canMat=mkMat(0x9098a0,{roughness:0.3,metalness:0.15});
  const canopy=new THREE.Mesh(mkBox(24,0.15,5),canMat); canopy.position.set(0,11.3,36); scene.add(canopy);
  // Two entrance door frames
  box(-6,3.5,35,1.5,7,0.3,0x404040,false,false);
  box(6,3.5,35,1.5,7,0.3,0x404040,false,false);
}

// ─── FLOOR TILE ── Granito claro pulido con reflejos reales ─
// Textura procedural: baldosones grandes de granito/mármol claro con juntas.
function createTileFloorTexture(){
  const canvas=document.createElement('canvas');
  canvas.width=1024; canvas.height=1024;
  const ctx=canvas.getContext('2d');

  // Fondo de granito/mármol claro
  ctx.fillStyle='#e8ecf0';
  ctx.fillRect(0,0,1024,1024);

  // Cuadrícula de baldosas grandes
  ctx.strokeStyle='#c5ccd6';
  ctx.lineWidth=4;
  const tileSize=128;
  for(let x=0;x<=1024;x+=tileSize){
    ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,1024); ctx.stroke();
  }
  for(let y=0;y<=1024;y+=tileSize){
    ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(1024,y); ctx.stroke();
  }

  const texture=new THREE.CanvasTexture(canvas);
  texture.wrapS=THREE.RepeatWrapping;
  texture.wrapT=THREE.RepeatWrapping;
  // Piso de 38×142 → 4×15 repeticiones = baldosas cuadradas de ~1.2 m
  // (con 10×20 quedaban rectangulares de 0.47×0.89 m).
  texture.repeat.set(4,15);
  texture.anisotropy=renderer.capabilities.getMaxAnisotropy(); // juntas nítidas en ángulo rasante
  return texture;
}

let hallFloorMat=null; // recibe el envMap en captureFloorReflections()
const reflectiveFloorMats=[]; // otros pisos pulidos que comparten el mismo envMap (sendero)

function buildFloorTile(){
  // Muy pulido para que refleje el entorno del hall (ver captureFloorReflections)
  hallFloorMat=new THREE.MeshStandardMaterial({
    map:createTileFloorTexture(),
    roughness:0.2,
    metalness:0.05
  });
  const fm=new THREE.Mesh(new THREE.PlaneGeometry(38,142),hallFloorMat);
  fm.rotation.x=-Math.PI/2; fm.position.set(0,0.09,-5); fm.receiveShadow=true; scene.add(fm);
}

// Reflejos reales en el piso: una sola captura del hall al cargar.
// Sin envMap, roughness 0.2 solo da brillos puntuales de las luces; con él, el
// piso refleja techo, ventanales, carteles y pantallas (borrosos según la rugosidad).
// Se captura una vez (costo de carga, no por cuadro): las personas y lo que se
// mueve no aparecen en el reflejo.
function captureFloorReflections(){
  if(!hallFloorMat || !THREE.CubeCamera || !THREE.PMREMGenerator) return;
  // FASE 83-A: en calidad baja (celular) no se captura: el reflejo casi no se
  // nota en pantallas chicas y la captura compilaba otra tanda de sombreados.
  if(currentQuality==='low') return;
  const caps=renderer.capabilities;
  const halfFloatOK=caps.isWebGL2 || !!renderer.extensions.get('OES_texture_half_float');
  const cubeRT=new THREE.WebGLCubeRenderTarget(isMobile?128:256,{
    format:THREE.RGBAFormat,
    type:halfFloatOK?THREE.HalfFloatType:THREE.UnsignedByteType,
    generateMipmaps:false
  });
  const cubeCam=new THREE.CubeCamera(0.3,300,cubeRT);
  cubeCam.position.set(0,1.6,-5); // altura de ojos, centro del hall
  // FASE 83-A: se captura con el mismo tone mapping que la pasada principal
  // (que también dibuja en un buffer lineal): así ambas usan los mismos
  // sombreados y se compilan una sola vez (antes: sin tone mapping, otra tanda).
  scene.add(cubeCam);
  _T('refl:cubo',()=>cubeCam.update(renderer,scene));
  scene.remove(cubeCam);

  const pmrem=new THREE.PMREMGenerator(renderer);
  const env=_T('refl:pmrem',()=>pmrem.fromCubemap(cubeRT.texture)).texture; // mips prefiltrados por rugosidad
  pmrem.dispose(); cubeRT.dispose();

  [hallFloorMat,...reflectiveFloorMats].forEach(m=>{
    m.envMap=env;
    m.envMapIntensity=1.0; // físicamente correcto: el Fresnel ya limita el reflejo
    m.needsUpdate=true;
  });
}

// ─── FASE 43: PUERTA DE EMBARQUE, MANGA Y NARIZ DEL AVIÓN ──
// Recorrido real de embarque:
//  sala de espera → GATE A7 (frente vidriado, 2 puertas automáticas y un
//  tótem para escanear la tarjeta) → manga cerrada con ventanales →
//  puerta delantera izquierda del avión → cabina.
// El cockpit gigante (18 m) se reemplazó por la nariz real del fuselaje con
// un cockpit compacto: los pilotos se ven por la puerta abierta del mamparo.
const GATE={ z:-21.6, half:8, open:1.15 };
// FASE 84: un solo material de vidrio polarizado para todo el frente de la puerta A7
let _tintGlass=null;
function _tintedGlassMat(){ return _tintGlass||(_tintGlass=new THREE.MeshBasicMaterial({color:0x18283a,transparent:true,opacity:0.42,depthWrite:false,side:THREE.DoubleSide})); }       // línea del gate y medio ancho del frente vidriado
const PLANE_DOOR={ z0:-33.05, z1:-34.15, top:2.1 }; // puerta delantera izquierda (en la cabina)
// Recorrido de la manga (centro del pasillo), del gate a la puerta del avión
const JETWAY=[[0,-21.75],[0,-24.6],[-4.3,-24.6],[-4.3,-33.6],[-2.72,-33.6]];
let gateFlaps=[], gateFlapTarget=0, gateLed=null, _autoWalk=null;

function buildBoarding(){
  const Z=GATE.z;
  // FASE 124: se quitó el cartel colgante 'PUERTA A7 · GATE A7 · EMBARQUE'
  // ── Frente vidriado con marco metálico (deja ver la manga y el avión)
  const glass=new THREE.MeshStandardMaterial({color:0xcfe8f6,transparent:true,opacity:0.22,roughness:0.06,metalness:0.1,depthWrite:false});
  [[-GATE.half,-GATE.open-0.45],[GATE.open+0.45,GATE.half]].forEach(([a,b])=>{
    const gp=new THREE.Mesh(new THREE.BoxGeometry(b-a,2.9,0.05),_tintedGlassMat()); gp.position.set((a+b)/2,1.6,Z); scene.add(gp);   // FASE 84: polarizado
    for(let px=a;px<=b+0.01;px+=(b-a)/5) box(px,0.09,Z,0.08,3.0,0.12,0x5b6670);
  });
  box(0,3.09,Z,GATE.half*2+0.1,0.16,0.18,0x5b6670);           // riel superior
  box(0,0.09,Z,GATE.half*2+0.1,0.1,0.16,0x5b6670,false);       // zócalo
  // Dintel del acceso con cartel
  const dt=tex(512,96,(ctx)=>{ ctx.fillStyle='#0a1628'; ctx.fillRect(0,0,512,96); ctx.fillStyle='#ffd166'; ctx.font='bold 52px Arial'; ctx.textAlign='center'; ctx.fillText('A7',90,66); ctx.fillStyle='#fff'; ctx.font='bold 34px Arial'; ctx.fillText('ACCESO AL AVIÓN →',310,62); });
  sign(0,2.75,Z+0.1,2.9,0.55,0.08,dt,0,0x221a00);
  // ── Puertas automáticas (e-gates): 2 pedestales + hojas de vidrio
  const pedM=mkStd(0xe9edf1,0.35,0.15), topM=mkStd(0x22282f,0.3,0.3);
  [-1,1].forEach(sd=>{
    const px=sd*(GATE.open-0.2);
    const ped=new THREE.Mesh(new THREE.BoxGeometry(0.34,1.05,1.5),pedM); ped.position.set(px,0.09+0.525,Z); ped.castShadow=true; scene.add(ped);
    const top=new THREE.Mesh(new THREE.BoxGeometry(0.36,0.05,1.52),topM); top.position.set(px,0.09+1.075,Z); scene.add(top);
    // Hoja de vidrio con bisagra en el pedestal
    const hinge=new THREE.Group(); hinge.position.set(px-sd*0.17,0.09,Z+0.2); scene.add(hinge);
    const flap=new THREE.Mesh(new THREE.BoxGeometry(GATE.open-0.4,0.75,0.03),new THREE.MeshStandardMaterial({color:0xbfe3f5,transparent:true,opacity:0.5,roughness:0.08,depthWrite:false}));
    flap.position.set(-sd*(GATE.open-0.4)/2,0.75,0); hinge.add(flap);
    hinge.userData.side=sd; gateFlaps.push(hinge);
  });
  // Luz de estado sobre el pedestal derecho (roja: cerrado · verde: adelante)
  gateLed=new THREE.Mesh(new THREE.BoxGeometry(0.3,0.04,0.3),new THREE.MeshStandardMaterial({color:0x222222,emissive:0xff4d4d,emissiveIntensity:1.2}));
  gateLed.position.set(GATE.open-0.2,0.09+1.12,Z+0.45); scene.add(gateLed);
  // ── Tótem de escaneo (frente al acceso)
  const tg=new THREE.Group(); tg.name='boardingTotem'; tg.position.set(2.05,0.09,Z+1.15); tg.rotation.y=-0.35;
  const tp=new THREE.Group(); tg.add(tp);
  const TB=(w,h,d,col,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r,m||0)); o.position.set(0,py+h/2,pz||0); o.castShadow=true; tp.add(o); };
  TB(0.62,0.05,0.42,0x5c6368,0,0,0.5,0.3); TB(0.48,1.62,0.26,0xf2f5f8,0.05,0,0.35,0.05); TB(0.5,0.08,0.28,0xef4444,1.67,0,0.4,0.1);
  _optimizeCharacter(tp);
  const ts=tex(256,512,(ctx)=>{ ctx.fillStyle='#0a1628'; ctx.fillRect(0,0,256,512); ctx.fillStyle='#ef4444'; ctx.fillRect(0,0,256,70);
    ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 30px Arial'; ctx.fillText('GATE A7',128,46);
    ctx.font='bold 26px Arial'; ctx.fillText('Escaneá tu',128,130); ctx.fillText('tarjeta de',128,164); ctx.fillText('embarque',128,198);
    ctx.strokeStyle='#4ecdc4'; ctx.lineWidth=6; ctx.strokeRect(58,240,140,140);
    ctx.fillStyle='#4ecdc4'; for(let i=0;i<7;i++) ctx.fillRect(74+i*17,262,8+((i*5)%3)*4,96);
    ctx.fillStyle='#9fb3c8'; ctx.font='22px Arial'; ctx.fillText('Acercá el código',128,430); ctx.fillText('al lector',128,460); });
  ts.encoding=THREE.sRGBEncoding;
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(0.4,0.8),new THREE.MeshStandardMaterial({map:ts,emissive:0xffffff,emissiveMap:ts,emissiveIntensity:0.5}));
  scr.position.set(0,1.18,0.135); tg.add(scr);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.8,1.9,0.6),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,0.95,0); tg.add(hit);
  scene.add(tg);
  // ── Mostrador de la puerta con agente y pantalla del vuelo
  box(-4.4,0.09,Z+1.3,2.6,1.05,0.75,0x2d4a63); box(-4.4,1.14,Z+1.3,2.7,0.06,0.85,0xdfe5ea);
  addMonitor(-4.9,1.2,Z+1.05);
  const agent=buildCharacter({skin:SKINS[1],hair:HAIRS[2],top:0x8a1c1c,pants:0x1a2240,shoes:0x111111,role:'agent',tieCol:0xffd166});
  agent.position.set(-4.2,0,Z+0.55); agent.userData.isNPC=true; agent.userData.isStaff=true; agent.userData.role='agent';
  agent.userData.idlePhase=0.7; agent.userData.baseRotY=0; npcs.push(agent); scene.add(agent);
  const gt=tex(512,256,(ctx)=>{ ctx.fillStyle='#0a1628'; ctx.fillRect(0,0,512,256); ctx.fillStyle='#4a9eff'; ctx.font='bold 34px Arial'; ctx.textAlign='center'; ctx.fillText('A7 · ACL 3421 · MADRID',256,52); ctx.strokeStyle='#4a9eff'; ctx.lineWidth=2; ctx.beginPath(); ctx.moveTo(40,70); ctx.lineTo(472,70); ctx.stroke(); ctx.fillStyle='#fff'; ctx.font='24px Arial'; ctx.fillText('Salida 08:15  ·  Embarque 07:45',256,118); ctx.fillStyle='#4ecdc4'; ctx.font='bold 38px Arial'; ctx.fillText('✓ EMBARQUE EN CURSO',256,190); ctx.fillStyle='#9fb3c8'; ctx.font='22px Arial'; ctx.fillText('Escaneá tu tarjeta en el tótem',256,232); });
  sign(-4.4,4.0,Z+0.15,3.8,1.9,0.1,gt,0,0x001122);
  // FASE 118: se quitó el cartel amarillo "Llegadas y Equipajes · Madrid / Se llega volando" (FASE 57) del ventanal de la puerta
  addInteractable({id:'gate',x:1.1,z:Z+2.3,radius:2.6,icon:'🎫',label:'Escanear tarjeta de embarque',
    root:tg,onTrigger:openGateModal});
  buildJetway();
}

// ── Manga: pasillo cerrado con ventanales, sigue JETWAY ─────
function buildJetway(){
  const W=2.3, H=2.55, y0=0.09, n=JETWAY.length;
  const wallM=mkStd(0xd9dee3,0.55,0.15), glassM=new THREE.MeshStandardMaterial({color:0xa9d6ef,transparent:true,opacity:0.3,roughness:0.05,metalness:0.1,depthWrite:false});
  const floorM=mkStd(0x3d4a5c,0.9,0), ceilM=mkStd(0xf1f1ee,0.7,0);
  const lightM=new THREE.MeshStandardMaterial({color:0xfff6e6,emissive:0xfff1dc,emissiveIntensity:0.9});
  const P=JETWAY.map(([x,z])=>new THREE.Vector2(x,z));
  // Vértices desplazados a cada lado (inglete en las esquinas)
  const off=(side)=>P.map((p,i)=>{
    const dIn=i>0?p.clone().sub(P[i-1]).normalize():null, dOut=i<n-1?P[i+1].clone().sub(p).normalize():null;
    const nrm=d=>new THREE.Vector2(-d.y,d.x).multiplyScalar(side*W/2);
    if(!dIn) return p.clone().add(nrm(dOut));
    if(!dOut) return p.clone().add(nrm(dIn));
    const a=nrm(dIn), b=nrm(dOut); return p.clone().add(a).add(b);   // giros de 90°
  });
  const g=new THREE.Group(); g.name='jetway'; scene.add(g);
  const seg=(a,b,yA,h,mat,t)=>{ const L=a.distanceTo(b); if(L<0.01) return; const m=new THREE.Mesh(new THREE.BoxGeometry(t||0.1,h,L+(t||0.1)),mat);
    m.position.set((a.x+b.x)/2,yA+h/2,(a.y+b.y)/2); m.rotation.y=Math.atan2(b.x-a.x,b.y-a.y); m.castShadow=true; m.receiveShadow=true; g.add(m); };
  [-1,1].forEach(sd=>{
    const o=off(sd);
    for(let i=0;i<n-1;i++){
      seg(o[i],o[i+1],y0,0.95,wallM);              // antepecho
      seg(o[i],o[i+1],y0+0.95,1.05,glassM,0.04);  // ventanal
      seg(o[i],o[i+1],y0+2.0,H-2.0,wallM);         // dintel
    }
  });
  // Piso, techo y luz central por tramo
  for(let i=0;i<n-1;i++){
    const a=P[i], b=P[i+1], L=a.distanceTo(b)+W, ang=Math.atan2(b.x-a.x,b.y-a.y), cx=(a.x+b.x)/2, cz=(a.y+b.y)/2;
    const f=new THREE.Mesh(new THREE.BoxGeometry(W,0.06,L),floorM); f.position.set(cx,0.12,cz); f.rotation.y=ang; f.receiveShadow=true; g.add(f);
    const c=new THREE.Mesh(new THREE.BoxGeometry(W+0.1,0.1,L),ceilM); c.position.set(cx,y0+H+0.05,cz); c.rotation.y=ang; g.add(c);
    const l=new THREE.Mesh(new THREE.BoxGeometry(0.35,0.02,Math.max(0.5,L-W-0.4)),lightM); l.position.set(cx,y0+H-0.01,cz); l.rotation.y=ang; g.add(l);
  }
  // Fuelle de unión con el avión (alrededor de la puerta)
  const bel=mkStd(0x2f3640,0.8,0.1), dz=(PLANE_DOOR.z0+PLANE_DOOR.z1)/2, dw=PLANE_DOOR.z0-PLANE_DOOR.z1;
  [-1,1].forEach(s=>{ const b=new THREE.Mesh(new THREE.BoxGeometry(0.62,PLANE_DOOR.top+0.2,0.16),bel); b.position.set(-2.45,0.09+(PLANE_DOOR.top+0.2)/2,dz+s*(dw/2+0.1)); g.add(b); });
  const bt=new THREE.Mesh(new THREE.BoxGeometry(0.62,0.22,dw+0.36),bel); bt.position.set(-2.45,0.09+PLANE_DOOR.top+0.2,dz); g.add(bt);
  const bf=new THREE.Mesh(new THREE.BoxGeometry(0.62,0.06,dw+0.2),floorM); bf.position.set(-2.45,0.13,dz); g.add(bf);
  // Cartel dentro de la manga
  const mt=tex(512,96,(ctx)=>{ ctx.fillStyle='#0a1628'; ctx.fillRect(0,0,512,96); ctx.fillStyle='#fff'; ctx.font='bold 36px Arial'; ctx.textAlign='center'; ctx.fillText('✈  Avión  ·  Aircraft  →',256,62); });
  const ms=new THREE.Mesh(new THREE.PlaneGeometry(1.6,0.3),new THREE.MeshStandardMaterial({map:mt,emissive:0xffffff,emissiveMap:mt,emissiveIntensity:0.5}));
  ms.position.set(-4.3,2.35,-25.75); g.add(ms);
}

// ── Nariz del avión con cockpit compacto ─────────────────────
function buildAircraftNose(){
  const {R,cy,shell,floorY,zFront,x}=CABIN, Ro=R+shell;
  const zN=-29.4, tipLen=2.9;                     // tramo recto hasta zN y luego el cono
  const skin=new THREE.MeshStandardMaterial({color:0xf3f1ec,roughness:0.45,metalness:0.1,side:THREE.DoubleSide});
  // Tramo recto (anillo completo, el piso del hall tapa lo de abajo)
  const ring=new THREE.Mesh(new THREE.CylinderGeometry(Ro,Ro,Math.abs(zN-zFront),64,1,true),skin);
  ring.rotation.x=Math.PI/2; ring.position.set(x,cy,(zFront+zN)/2); ring.castShadow=true; scene.add(ring);
  // Cono de la nariz (perfil elíptico) con franja oscura del parabrisas
  const prof=[]; for(let i=0;i<=16;i++){ const t=i/16; prof.push(new THREE.Vector2(Math.max(0.001,Ro*Math.sqrt(1-t*t*0.985)),t*tipLen)); }
  const wt=tex(512,256,(ctx)=>{ ctx.fillStyle='#f3f1ec'; ctx.fillRect(0,0,512,256);
    ctx.fillStyle='#1b2430'; ctx.beginPath(); ctx.moveTo(150,70); ctx.lineTo(362,70); ctx.lineTo(340,118); ctx.lineTo(172,118); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#16324a'; ctx.fillRect(0,198,512,9); ctx.fillStyle='#4ecdc4'; ctx.fillRect(0,209,512,4); });   // FASE 99: colores de la librea
  wt.encoding=THREE.sRGBEncoding;
  const cone=new THREE.Mesh(new THREE.LatheGeometry(prof,64),new THREE.MeshStandardMaterial({map:wt,roughness:0.45,metalness:0.1,side:THREE.DoubleSide}));
  cone.rotation.x=Math.PI/2; cone.rotation.y=Math.PI;   // eje del torno → +z; la franja queda arriba-adelante
  cone.position.set(x,cy,zN); cone.castShadow=true; scene.add(cone);
  // Piso del cockpit
  const flLen=(zN+0.8)-zFront;
  const fl=new THREE.Mesh(new THREE.BoxGeometry(_cabinHalf(floorY)*2-0.1,0.06,flLen),mkStd(0x2a2d35,0.8,0));
  fl.position.set(x,floorY-0.02,zFront+flLen/2); scene.add(fl);
  buildCockpit737(zN);   // FASE 63: cabina de mando estilo Boeing 737 (procedural)
}

// Puerta delantera izquierda: marco interior en la cabina
function _cabinDoorFrame(){
  const {floorY,x}=CABIN, fm=mkStd(0xbfc6cc,0.35,0.5);
  const xin=-_cabinHalf(floorY+1.0)+0.06;
  [PLANE_DOOR.z0,PLANE_DOOR.z1].forEach(zz=>{ const p=new THREE.Mesh(new THREE.BoxGeometry(0.16,PLANE_DOOR.top-floorY,0.08),fm); p.position.set(x+xin,(PLANE_DOOR.top+floorY)/2,zz); scene.add(p); });
  const h=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.08,PLANE_DOOR.z0-PLANE_DOOR.z1+0.08),fm); h.position.set(x+xin+0.05,PLANE_DOOR.top,(PLANE_DOOR.z0+PLANE_DOOR.z1)/2); scene.add(h);
  const st=tex(256,64,(ctx)=>{ ctx.fillStyle='#16324a'; ctx.fillRect(0,0,256,64); ctx.fillStyle='#fff'; ctx.font='bold 28px Arial'; ctx.textAlign='center'; ctx.fillText('L1 · Bienvenida',128,42); });
  const s=new THREE.Mesh(new THREE.PlaneGeometry(0.7,0.18),new THREE.MeshBasicMaterial({map:st})); s.position.set(x+xin+0.12,PLANE_DOOR.top+0.18,(PLANE_DOOR.z0+PLANE_DOOR.z1)/2); s.rotation.y=Math.PI/2; scene.add(s);
}

// ── Escaneo de la tarjeta y caminata guiada hasta la puerta del avión ──
let _gateTimer=null;
function openGateModal(){
  const f=_pickFlight();
  ['gate-bp-flight','gate-bp-dest'].forEach((id,i)=>{ const e=document.getElementById(id); if(e) e.textContent=i?f.dest:f.code; });
  const st=document.getElementById('gate-status'); st.className='ib-status'; st.textContent='';
  document.getElementById('btn-gate-scan').classList.remove('hidden'); document.getElementById('btn-gate-scan').disabled=false;
  document.getElementById('btn-gate-walk').classList.add('hidden');
  document.querySelector('#gate-modal .bp-card').classList.remove('scanning');
  openUiModal('gate-modal');
}
function scanBoardingPass(){
  const b=document.getElementById('btn-gate-scan'); b.disabled=true;
  document.querySelector('#gate-modal .bp-card').classList.add('scanning');
  const st=document.getElementById('gate-status'); st.className='ib-status pending'; st.innerHTML='<span class="ib-spinner" aria-hidden="true"></span> Leyendo tu tarjeta de embarque…';
  clearTimeout(_gateTimer);
  _gateTimer=setTimeout(()=>{
    st.className='ib-status ok'; st.innerHTML='<span class="ib-check" aria-hidden="true">✓</span> Embarque confirmado. Asiento 14C. ¡Buen viaje!';
    b.classList.add('hidden'); document.getElementById('btn-gate-walk').classList.remove('hidden');
    gateFlapTarget=1; if(gateLed) gateLed.material.emissive.setHex(0x22c55e);
    playUiTone('success'); logInteraction('embarque','tarjeta');
  },1600);
}
// Camina sola por la manga hasta la puerta del avión (cualquier tecla o el
// joystick la interrumpen). Ritmo de paso tranquilo.
function walkToAircraft(){
  closeUiModal('gate-modal');
  const pts=[[0,-20.4],...JETWAY,[-1.3,-33.6],[-0.15,-34.3],[0,-35.0]].map(([x,z])=>new THREE.Vector3(x,PLAYER_HEIGHT,z));
  const curve=new THREE.CatmullRomCurve3(pts,false,'centripetal',0.2);
  camera.position.copy(pts[0]);
  _autoWalk={curve,t:0,len:curve.getLength(),speed:calmMode?1.3:1.8};
  showToast('🚶 Caminando por la manga hacia el avión…');
}
function updateAutoWalk(delta){
  if(!_autoWalk) return;
  const moving=movement.forward||movement.backward||movement.left||movement.right||Math.abs(joystick.nx)>0.1||Math.abs(joystick.ny)>0.1;
  if(moving||!isGameActive){ _autoWalk=null; return; }
  if(isPaused||uiModalOpen) return;
  const a=_autoWalk; a.t=Math.min(1,a.t+delta*a.speed/a.len);
  const p=a.curve.getPointAt(a.t), ahead=a.curve.getPointAt(Math.min(1,a.t+0.04));
  camera.position.set(p.x,PLAYER_HEIGHT,p.z);
  if(a.t<0.995){
    const yaw=Math.atan2(-(ahead.x-p.x),-(ahead.z-p.z));
    const cur=isMobile?mobileYaw:camera.rotation.y;
    const ny=_lerpAngle(cur,yaw,Math.min(1,delta*3));
    if(isMobile){ mobileYaw=ny; } else { camera.rotation.order='YXZ'; camera.rotation.set(camera.rotation.x*0.95,ny,0); }
  }
  if(a.t>=1){ _autoWalk=null; showToast('✈ ¡Bienvenido a bordo! Tu asiento es el 14C.'); }
}
function updateGate(delta){
  gateFlaps.forEach(h=>{ const target=-gateFlapTarget*h.userData.side*1.45; /* se abren hacia el lado del avión */ h.rotation.y+=(target-h.rotation.y)*Math.min(1,delta*3); });
  // Las hojas se cierran solas cuando la persona ya cruzó (o se alejó)
  if(gateFlapTarget&&!_autoWalk&&!uiModalOpen&&camera.position.z<GATE.z-6) { gateFlapTarget=0; if(gateLed) gateLed.material.emissive.setHex(0xff4d4d); }
}

// ─── FASE 44: SONIDO DE AVIONES, REVISTAS, CARGA Y BAÑOS ───

// ── Paso lejano de un avión (motores a reacción) en la zona de Embarque ──
// Ruido filtrado con un barrido de frecuencia, un retumbo grave y paneo de
// izquierda a derecha; sube y baja suave (sin golpes). Respeta el silencio,
// la pausa y el Modo Calma porque va por el canal del ambiente.
let _jetTimer=0;
function playJetFlyby(){
  if(!audioEnabled||!audioCtx||!ambientMaster) return;
  const t=audioCtx.currentTime+0.05, dur=11;
  const len=audioCtx.sampleRate*2, buf=audioCtx.createBuffer(1,len,audioCtx.sampleRate), d=buf.getChannelData(0);
  let b=0; for(let i=0;i<len;i++){ b=0.97*b+0.03*(Math.random()*2-1); d[i]=b*6; }   // ruido "marrón": más grave
  const src=audioCtx.createBufferSource(); src.buffer=buf; src.loop=true;
  const bp=audioCtx.createBiquadFilter(); bp.type='bandpass'; bp.Q.value=0.8;
  bp.frequency.setValueAtTime(220,t); bp.frequency.linearRampToValueAtTime(820,t+dur*0.45); bp.frequency.linearRampToValueAtTime(260,t+dur);
  const lp=audioCtx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=1400;
  const rum=audioCtx.createBiquadFilter(); rum.type='lowpass'; rum.frequency.value=110;
  const g=audioCtx.createGain(), peak=calmMode?0.35:0.7;
  g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(peak,t+dur*0.42); g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  const pan=audioCtx.createStereoPanner?audioCtx.createStereoPanner():null;
  src.connect(bp); bp.connect(lp); lp.connect(g); src.connect(rum); rum.connect(g);
  if(pan){ pan.pan.setValueAtTime(-0.8,t); pan.pan.linearRampToValueAtTime(0.8,t+dur); g.connect(pan); pan.connect(ambientMaster); }
  else g.connect(ambientMaster);
  src.start(t); src.stop(t+dur+0.1);
  src.onended=()=>{ try{ g.disconnect(); if(pan) pan.disconnect(); }catch(e){} };
}
function updateJetSounds(delta){
  const z=currentZoneIndex>=0?ZONE_DATA[currentZoneIndex]:null;
  if(!z||z.id!=='boarding'||!audioEnabled||isPaused) return;
  _jetTimer-=delta;
  if(_jetTimer<=0){ playJetFlyby(); _jetTimer=calmMode?60+Math.random()*30:32+Math.random()*20; }
}

// Busca el primer lugar libre de una lista (para no chocar con lo existente)
function _freeSpot(list,r){ scene.updateMatrixWorld(true); return list.find(p=>_floorIsFree(p.x,p.z,r))||null; }

// ── Puesto de revistas digitales ─────────────────────────────
function _magCoverTex(title,c1,c2){
  return tex(256,340,(ctx)=>{ const g=ctx.createLinearGradient(0,0,0,340); g.addColorStop(0,c1); g.addColorStop(1,c2); ctx.fillStyle=g; ctx.fillRect(0,0,256,340);
    ctx.fillStyle='rgba(255,255,255,0.9)'; ctx.font='bold 20px Georgia'; ctx.fillText('AeroCalma',16,34); ctx.fillRect(16,44,224,3);
    ctx.fillStyle='#fff'; ctx.font='bold 26px Georgia'; _wrapLines(ctx,title,224,6).forEach((l,i)=>ctx.fillText(l,16,110+i*32));
    ctx.font='16px Arial'; ctx.fillStyle='rgba(255,255,255,0.8)'; ctx.fillText('Dr. Pedro Nicolas Dagnino',16,322); });
}
function buildMagazineStand(){
  const spot={x:13,z:-6};   // FASE 109: donde estaba la expendedora (antes quedaba en medio, al salir de seguridad)
  const face=spot.x<0?1:-1;
  const g=new THREE.Group(); g.name='magazineStand'; g.position.set(spot.x,0.09,spot.z); g.rotation.y=face*Math.PI/2;
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.6:r,0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); };
  B(1.9,0.75,0.6,0x6b4a33,0,0,0,0.7);  B(2.0,0.05,0.7,0xe9e1d3,0,0.75,0,0.4);   // mesón
  B(1.9,1.3,0.12,0x5a3d28,0,0.8,-0.3,0.7);                                     // atril trasero
  [1.05,1.55].forEach(y=>B(1.85,0.04,0.16,0xdccfb8,0,y,-0.2,0.6));             // repisas
  _optimizeCharacter(parts);
  const covers=[['Claves para entender la ansiedad antes de volar','#1f4e79','#2f7cb3'],['Ejercicios de respiración y regulación','#1d6b4f','#38a37a'],['Preguntas frecuentes sobre el proceso terapéutico','#5b3a7a','#8a5fb0']];
  covers.forEach(([t,a,b],i)=>{ const m=new THREE.Mesh(new THREE.PlaneGeometry(0.42,0.56),new THREE.MeshStandardMaterial({map:_magCoverTex(t,a,b),roughness:0.5}));
    m.position.set(-0.6+i*0.6,1.37,-0.14); m.rotation.x=-0.18; g.add(m);
    const flat=new THREE.Mesh(new THREE.PlaneGeometry(0.34,0.46),m.material); flat.rotation.x=-Math.PI/2; flat.rotation.z=(i-1)*0.15; flat.position.set(-0.6+i*0.6,0.81,0.12); g.add(flat); });
  const st=tex(512,96,(ctx)=>{ ctx.fillStyle='#2b1d12'; ctx.fillRect(0,0,512,96); ctx.fillStyle='#f5d9a8'; ctx.font='bold 36px Georgia'; ctx.textAlign='center'; ctx.fillText('Revistas · Lecturas de bienestar',256,60); });
  const sg=new THREE.Mesh(new THREE.PlaneGeometry(1.9,0.36),new THREE.MeshStandardMaterial({map:st,emissive:0xffffff,emissiveMap:st,emissiveIntensity:0.35})); sg.position.set(0,2.32,-0.23); g.add(sg);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(2.1,2.4,0.9),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1.2,0); g.add(hit);
  const mk=_markerSprite('📚','Revistas de bienestar','#c8a35a'); mk.position.set(0,2.95,0); mk.scale.multiplyScalar(0.85); g.add(mk);
  scene.add(g);
  addInteractable({id:'magazines',x:spot.x+face*1.4,z:spot.z,radius:2.3,icon:'📚',label:'Ver revistas digitales',
    root:g,marker:mk,markerBaseY:2.95,onTrigger:()=>openUiModal('mag-modal')});
}

// ── FASE 53: reels del Dr. Dagnino dentro del juego ──────────
// Se ven en el mismo panel (Instagram los permite incrustar). Para sumar uno,
// agregá su código (lo que va después de /reel/ en el link) y un título.
const MAG_REELS=[
  { id:'DersC38Pt1K', title:'¿Humedad y ansiedad?', tag:'Ansiedad' },
];
let _reelOpen=false;
function renderReels(){
  const list=document.getElementById('reel-list'); if(!list) return;
  list.innerHTML='';
  MAG_REELS.forEach(r=>{
    const b=document.createElement('button'); b.type='button'; b.className='reel-card';
    b.innerHTML='<span class="rc-play" aria-hidden="true">▶</span><span class="rc-tag"></span><span class="rc-title"></span>';
    b.querySelector('.rc-tag').textContent=r.tag||'Reel'; b.querySelector('.rc-title').textContent=r.title;
    b.setAttribute('aria-label','Ver el reel: '+r.title);
    b.addEventListener('click',()=>openReel(r));
    list.appendChild(b);
  });
}
function openReel(r){
  stopSpeech(); suspendAmbientAudio(); _reelOpen=true;      // silencio de fondo para escucharlo bien
  document.getElementById('reel-title').textContent=r.title;
  document.getElementById('reel-open').href='https://www.instagram.com/reel/'+r.id+'/';
  document.getElementById('reel-frame').src='https://www.instagram.com/reel/'+r.id+'/embed/';
  document.getElementById('mag-lists').classList.add('hidden');
  document.getElementById('reel-viewer').classList.remove('hidden');
  logInteraction('reel',r.id);
}
function closeReel(){
  if(!_reelOpen) return;
  _reelOpen=false;
  document.getElementById('reel-frame').src='about:blank';   // corta el video y el audio
  document.getElementById('reel-viewer').classList.add('hidden');
  document.getElementById('mag-lists').classList.remove('hidden');
  if(isGameActive&&!isPaused) resumeAmbientAudioIfEnabled();
}
function closeMagModal(){ closeReel(); closeUiModal('mag-modal'); }

// ── Estaciones de carga de teléfonos ─────────────────────────
const chargeLeds=[];
function _buildChargeColumn(x,z,face){
  const g=new THREE.Group(); g.name='chargeStation'; g.position.set(x,0.09,z); g.rotation.y=face*Math.PI/2;
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.4:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; parts.add(o); };
  B(0.6,0.06,0.6,0x3a4048,0,0,0,0.5,0.3); B(0.42,1.9,0.42,0x26313c,0,0.06,0,0.35,0.25); B(0.48,0.08,0.48,0x4ecdc4,0,1.96,0,0.4,0.1);
  for(let i=0;i<4;i++) B(0.09,0.05,0.02,0x0d1116,-0.13+(i%2)*0.26,0.95+Math.floor(i/2)*0.22,0.215,0.5,0.2);   // tomas USB
  _optimizeCharacter(parts);
  const sc=tex(128,128,(ctx)=>{ ctx.fillStyle='#0d1e30'; ctx.fillRect(0,0,128,128); ctx.fillStyle='#4ecdc4'; ctx.font='bold 54px Arial'; ctx.textAlign='center'; ctx.fillText('⚡',64,62); ctx.font='bold 18px Arial'; ctx.fillText('CARGA',64,96); ctx.fillStyle='#9fb3c8'; ctx.font='14px Arial'; ctx.fillText('gratis',64,116); });
  const s=new THREE.Mesh(new THREE.PlaneGeometry(0.34,0.34),new THREE.MeshStandardMaterial({map:sc,emissive:0xffffff,emissiveMap:sc,emissiveIntensity:0.6})); s.position.set(0,1.6,0.215); g.add(s);
  // Tira LED de carga (late suave)
  const led=new THREE.Mesh(new THREE.BoxGeometry(0.04,0.9,0.02),new THREE.MeshStandardMaterial({color:0x113322,emissive:0x2ee59d,emissiveIntensity:1}));
  led.position.set(0.19,0.5,0.215); g.add(led); chargeLeds.push(led);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.7,2,0.7),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1,0); g.add(hit);
  const mk=_markerSprite('⚡','Cargar el teléfono','#4ecdc4'); mk.position.set(0,2.6,0); mk.scale.multiplyScalar(0.75); g.add(mk);
  scene.add(g);
  addInteractable({id:'charge',x:x+face*1.1,z,radius:2.0,icon:'⚡',label:'Cargar el teléfono',root:g,marker:mk,markerBaseY:2.6,onTrigger:openChargeModal});
}
function buildChargeStations(){
  // Una en el hall de check-in, una después de seguridad y una en la sala de espera
  const bands=[[{x:12.6,z:22},{x:-12.6,z:26.5},{x:12.6,z:30},{x:12.6,z:42},{x:9.2,z:44.5}],[{x:-12.6,z:2},{x:12.6,z:1},{x:-12.6,z:-1.5}],[{x:12.6,z:-16.5},{x:-12.6,z:-17},{x:12.6,z:-11}]];
  let n=0;
  bands.forEach(list=>{ const p=list.find(q=>_freeSpot([q],0.5)&&_freeSpot([{x:q.x-Math.sign(q.x)*1.1,z:q.z}],0.35)); if(p){ _buildChargeColumn(p.x,p.z,p.x<0?1:-1); n++; } });
  return n;
}
let _chargeTimer=null;
function openChargeModal(){
  clearInterval(_chargeTimer);
  let pct=18; const fill=document.getElementById('batt-fill'), lab=document.getElementById('batt-pct');
  const setP=()=>{ fill.style.width=pct+'%'; lab.textContent=pct+'%'; };
  setP(); document.getElementById('charge-step').textContent='Conectando…'; document.getElementById('charge-tip').classList.add('hidden'); document.getElementById('btn-charge-done').classList.add('hidden');
  openUiModal('charge-modal');
  _chargeTimer=setInterval(()=>{ pct=Math.min(100,pct+4); setP();
    if(pct>=100){ clearInterval(_chargeTimer);
      document.getElementById('charge-step').textContent='Batería al 100%. Mantener el teléfono conectado un momento te permite hacer una pausa mental de las pantallas y conectar con el entorno.';
      document.getElementById('charge-tip').classList.remove('hidden'); document.getElementById('btn-charge-done').classList.remove('hidden');
      playUiTone('success'); logInteraction('carga','telefono'); }
    else document.getElementById('charge-step').textContent='Cargando… Mientras tanto, levantá la vista: ¿qué ves a tu alrededor?';
  },140);
}

// ── Sector de baños ─────────────────────────────────────────
// Entre la pared lateral del hall (x≈-16.85) y el pasillo; acceso libre del mostrador A3 del check-in
const RESTROOM={x0:-16.7,x1:-13.6,z0:28.4,z1:35.4,H:3.3,door0:32.6,door1:34.2};
function _tileTex(base,grout,cells){
  const t=tex(256,256,(ctx)=>{ ctx.fillStyle=grout; ctx.fillRect(0,0,256,256); const s=256/cells;
    for(let i=0;i<cells;i++) for(let j=0;j<cells;j++){ ctx.fillStyle=base; ctx.fillRect(i*s+2,j*s+2,s-4,s-4); ctx.fillStyle='rgba(255,255,255,0.18)'; ctx.fillRect(i*s+3,j*s+3,s-8,3); } });
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.encoding=THREE.sRGBEncoding; return t;
}
function _pictoTex(){
  return tex(512,200,(ctx)=>{ ctx.fillStyle='#1f2a36'; ctx.fillRect(0,0,512,200); ctx.fillStyle='#fff';
    const person=(cx,skirt)=>{ ctx.beginPath(); ctx.arc(cx,42,16,0,Math.PI*2); ctx.fill();
      if(skirt){ ctx.beginPath(); ctx.moveTo(cx-12,64); ctx.lineTo(cx+12,64); ctx.lineTo(cx+26,124); ctx.lineTo(cx-26,124); ctx.closePath(); ctx.fill(); ctx.fillRect(cx-10,124,7,40); ctx.fillRect(cx+3,124,7,40); }
      else { ctx.fillRect(cx-16,64,32,62); ctx.fillRect(cx-14,126,11,40); ctx.fillRect(cx+3,126,11,40); } };
    person(90,true); person(200,false);
    ctx.beginPath(); ctx.arc(318,42,16,0,Math.PI*2); ctx.fill(); ctx.lineWidth=12; ctx.strokeStyle='#fff'; ctx.beginPath(); ctx.arc(318,124,34,0.3,Math.PI*1.9); ctx.stroke(); ctx.fillRect(310,62,14,50);
    ctx.font='bold 40px Arial'; ctx.textAlign='left'; ctx.fillText('Baños',390,88); ctx.font='24px Arial'; ctx.fillStyle='#b9c8d8'; ctx.fillText('Toilets',392,124); });
}
function buildRestrooms(){
  const R=RESTROOM, D=R.x1-R.x0, W=R.z1-R.z0, cz=(R.z0+R.z1)/2, cx=(R.x0+R.x1)/2;
  const g=new THREE.Group(); g.name='restrooms'; scene.add(g);
  const wallT=_tileTex('#eef2f4','#c9d2d8',6); wallT.repeat.set(4,2.5);
  const wallM=new THREE.MeshStandardMaterial({map:wallT,roughness:0.35});
  const floorT=_tileTex('#b7c3cc','#8d9aa5',4); floorT.repeat.set(5,6);
  const B=(w,h,d,mat,px,py,pz)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat); o.position.set(px,py+h/2,pz); o.receiveShadow=true; o.castShadow=true; g.add(o); return o; };
  const fl=new THREE.Mesh(new THREE.PlaneGeometry(D,W),new THREE.MeshStandardMaterial({map:floorT,roughness:0.3})); fl.rotation.x=-Math.PI/2; fl.position.set(cx,0.1,cz); fl.receiveShadow=true; g.add(fl);
  B(0.2,R.H,W,wallM,R.x0+0.1,0.09,cz);                                  // fondo
  [R.z0,R.z1].forEach(z=>B(D,R.H,0.2,wallM,cx,0.09,z));                  // laterales
  B(D,0.12,W,mkStd(0xf4f6f7,0.7,0),cx,R.H+0.09,cz);                     // techo
  const panelM=new THREE.MeshStandardMaterial({color:0xffffff,emissive:0xf4f8ff,emissiveIntensity:0.9});
  [cz-1.6,cz+1.6].forEach(z=>{ const p=new THREE.Mesh(new THREE.BoxGeometry(1.6,0.03,0.9),panelM); p.position.set(cx,R.H+0.02,z); g.add(p); });
  // Frente con acceso (sin puerta: entrada en "L" típica de aeropuerto)
  const frontM=mkStd(0x2c4a63,0.5,0.1);
  B(0.2,R.H,R.door0-R.z0,frontM,R.x1,0.09,(R.z0+R.door0)/2);
  B(0.2,R.H,R.z1-R.door1,frontM,R.x1,0.09,(R.door1+R.z1)/2);
  B(0.2,R.H-2.45,R.door1-R.door0,frontM,R.x1,2.54,(R.door0+R.door1)/2);
  const pt=_pictoTex(); pt.encoding=THREE.sRGBEncoding;
  const ps=new THREE.Mesh(new THREE.PlaneGeometry(2.4,0.94),new THREE.MeshBasicMaterial({map:pt,toneMapped:false})); ps.position.set(R.x1+0.11,2.95,(R.door0+R.door1)/2); ps.rotation.y=Math.PI/2; g.add(ps);
  // Mesada con 2 lavabos y espejos sobre el fondo
  const stone=mkStd(0xf3f1ec,0.25,0.05), chrome=mkStd(0xd9dee2,0.15,0.9);
  B(0.62,0.08,3.6,stone,R.x0+0.51,0.85,30.6);
  B(0.55,0.85,3.5,mkStd(0x7b8a96,0.6,0.1),R.x0+0.48,0.0,30.6);
  const mirrorM=new THREE.MeshStandardMaterial({color:0xdfe7ec,metalness:1.0,roughness:0.05});
  reflectiveFloorMats.push(mirrorM);   // recibe el mapa de reflejos del hall (ver captureFloorReflections)
  [29.7,31.5].forEach(z=>{
    const bowl=new THREE.Mesh(new THREE.SphereGeometry(0.22,20,12,0,Math.PI*2,0,Math.PI/2),mkStd(0xffffff,0.15,0.05)); bowl.scale.set(1,0.45,1.25); bowl.rotation.x=Math.PI; bowl.position.set(R.x0+0.55,0.98,z); g.add(bowl);
    const tap=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,0.22,10),chrome); tap.position.set(R.x0+0.3,1.05,z); g.add(tap);
    const spout=new THREE.Mesh(new THREE.BoxGeometry(0.16,0.025,0.03),chrome); spout.position.set(R.x0+0.37,1.15,z); g.add(spout);
    const frame=new THREE.Mesh(new THREE.BoxGeometry(0.04,1.1,0.95),chrome); frame.position.set(R.x0+0.21,1.82,z); g.add(frame);
    const mirror=new THREE.Mesh(new THREE.PlaneGeometry(0.86,1.0),mirrorM); mirror.position.set(R.x0+0.235,1.82,z); mirror.rotation.y=Math.PI/2; g.add(mirror);
  });
  // Cabina (box) en la esquina del fondo
  const partM=mkStd(0x8fa7b8,0.45,0.1);
  [[R.x0,R.x0+1.5]].forEach(([a,b],i)=>{
    B(0.05,2.0,1.6,partM,b,0.24,R.z1-0.8);                                       // tabique
    B(b-a-0.75,2.0,0.05,partM,a+(b-a-0.75)/2,0.24,R.z1-1.6);                     // panel frontal
    const door=B(0.7,1.95,0.05,mkStd(0x6f8ea3,0.45,0.1),b-0.4,0.27,R.z1-1.62);
    const ind=new THREE.Mesh(new THREE.BoxGeometry(0.1,0.05,0.02),new THREE.MeshStandardMaterial({color:0x113322,emissive:0x2ee59d,emissiveIntensity:1.1})); ind.position.set(b-0.15,1.2,R.z1-1.66); g.add(ind);
    const wc=new THREE.Mesh(new THREE.CylinderGeometry(0.2,0.17,0.42,16),mkStd(0xffffff,0.2,0.05)); wc.position.set((a+b)/2,0.3,R.z1-0.45); g.add(wc);
    const tank=new THREE.Mesh(new THREE.BoxGeometry(0.42,0.38,0.18),mkStd(0xffffff,0.2,0.05)); tank.position.set((a+b)/2,0.65,R.z1-0.17); g.add(tank);
  });
  B(0.25,0.35,0.22,mkStd(0xcfd6db,0.25,0.6),R.x1-0.9,1.15,R.z0+0.21);           // secador de manos
  const L=new THREE.PointLight(0xf4f8ff,0.55,7); L.position.set(cx,R.H-0.3,cz); g.add(L);
  // Interacción: frente a los lavabos y en una cabina
  const hitS=new THREE.Mesh(new THREE.BoxGeometry(1.2,2,3.7),new THREE.MeshBasicMaterial({visible:false})); hitS.position.set(R.x0+0.6,1,30.6); g.add(hitS);
  addInteractable({id:'restroom-sink',x:R.x0+1.5,z:30.6,radius:1.5,icon:'💧',label:'Pausa en el lavabo',root:g,onTrigger:openRestroomModal});
  addInteractable({id:'restroom-box',x:R.x0+0.75,z:R.z1-2.2,radius:0.9,icon:'🚪',label:'Entrar a un box',root:g,onTrigger:openRestroomModal});
}
function openRestroomModal(){ openUiModal('restroom-modal'); }
// Agua fría: gotas y tono frío en pantalla con un mensaje guiado
function coldWaterFace(){
  closeUiModal('restroom-modal');
  const ov=document.getElementById('cold-water'), drops=ov.querySelector('.cw-drops');
  if(!drops.childElementCount){ for(let i=0;i<46;i++){ const s=document.createElement('i'); s.style.left=(Math.random()*100)+'%'; s.style.animationDelay=(Math.random()*2.2)+'s'; s.style.animationDuration=(1.6+Math.random()*1.4)+'s'; drops.appendChild(s); } }
  ov.classList.remove('hidden'); setTimeout(()=>ov.classList.add('show'),30);
  uiModalOpen=true; releaseMovementKeys();
  playWaterSplash();
  setTimeout(()=>playVoice('agua-fria'),700);
  logInteraction('baño','agua-fria');
  clearTimeout(ov._t); ov._t=setTimeout(()=>{ ov.classList.remove('show'); setTimeout(()=>{ ov.classList.add('hidden'); uiModalOpen=false; },900); },calmMode?11000:9800);
}
function playWaterSplash(){
  const out=_uiOut(); if(!out) return;
  const t=audioCtx.currentTime, len=audioCtx.sampleRate*1.6, buf=audioCtx.createBuffer(1,len,audioCtx.sampleRate), d=buf.getChannelData(0);
  for(let i=0;i<len;i++) d[i]=(Math.random()*2-1)*Math.pow(1-i/len,1.5);
  const src=audioCtx.createBufferSource(); src.buffer=buf;
  const hp=audioCtx.createBiquadFilter(); hp.type='highpass'; hp.frequency.value=900;
  const g=audioCtx.createGain(); g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(0.12,t+0.15); g.gain.exponentialRampToValueAtTime(0.0001,t+1.6);
  src.connect(hp); hp.connect(g); g.connect(out); src.start(t);
}
function restroomBreathing(){
  closeUiModal('restroom-modal');
  openBreathing();
  const sub=document.querySelector('#breathing-modal .breath-subtitle'); if(sub) sub.textContent='Pausa en el baño · '+BREATH_PATTERNS[breathPattern].sub;
  startBreathing();
  logInteraction('baño','respiracion');
}

// ─── FASE 37: PUNTOS DE INTERACCIÓN (check-in y kiosko) ─────
// Exposición guiada a micro-situaciones reales: entregar documentos en el
// mostrador y elegir algo para tomar en la sala de espera. Al acercarse
// aparece un aviso ("E · Entregar documentos"); se activa con E, con un clic
// mirando el lugar o tocando el aviso en el celular.
const interactables=[];
let activeInteractable=null;
let uiModalOpen=false;          // un panel de la interfaz tiene el foco: no caminar ni pausar
let checkinLamp=null;           // luz de estado del mostrador B2
let checkinState='idle';        // idle · verifying · ok
const _ipRay=new THREE.Raycaster();

function _markerSprite(icon,text,accent){
  const c=document.createElement('canvas'); c.width=768; c.height=160;
  const x=c.getContext('2d'), W=c.width;
  x.fillStyle='rgba(13,30,48,0.82)';
  x.beginPath(); x.moveTo(40,8); x.arcTo(W-8,8,W-8,152,32); x.arcTo(W-8,152,8,152,32); x.arcTo(8,152,8,8,32); x.arcTo(8,8,W-8,8,32); x.fill();
  x.strokeStyle=accent; x.lineWidth=6; x.stroke();
  x.font='72px "Segoe UI Emoji",sans-serif'; x.textBaseline='middle'; x.fillText(icon,36,86);
  // Texto ajustado al ancho disponible
  let fs=50; do{ x.font='600 '+fs+'px "DM Sans",Arial,sans-serif'; fs-=2; }while(x.measureText(text).width>W-170 && fs>24);
  x.fillStyle='#fff'; x.fillText(text,138,86);
  const t=new THREE.CanvasTexture(c); t.encoding=THREE.sRGBEncoding;
  const s=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthWrite:false}));
  s.scale.set(2.9,0.6,1);
  return s;
}

function addInteractable(def){
  // def: {id,x,z,radius,icon,label,root,onTrigger,markerY}
  if(def.root){ def.root.updateMatrixWorld(true); }
  interactables.push(def);
  return def;
}

function buildInteractiveSpots(){
  buildCheckinDesk();
  buildWellnessKiosk();
  buildConsultorio();   // FASE 38
  buildRestrooms();     // FASE 44: sector de baños (antes que los demás: ocupa su lugar)
  buildAeroInfoCenter(); // FASE 78: Centro de Información (local ex AeroCafé)
  buildKnowledgeCenter(); // FASE 119: Centro de Conocimiento Aeronáutico (entrada)
  buildMagazineStand(); // FASE 44: revistas digitales (FASE 109: antes que el mate, para que el dispenser no le quede delante)
  buildMateDispensers();// FASE 40: agua caliente para el mate
  buildReviewsMural();  // FASE 42: mural de reseñas
  buildDonationTotem(); // FASE 42: aporte voluntario
  buildFlightSimTotem();// FASE 64: simulador de vuelo (Cessna 172 en Buenos Aires)
  buildPackingSign();   // FASE 65: cómo armar una maleta de forma inteligente
  buildInfoSigns();     // FASE 66: RENAPER, mapa, farmacia y medicina aeronáutica
  buildSaludMentalSign();// FASE 67: Centro virtual de Salud Mental
  buildAerolineasScreen(); // FASE 81: biblioteca audiovisual "Animate a volar"
  buildChargeStations();// FASE 44: estaciones de carga
  buildSeatSpot();      // FASE 46: asiento 14C (vuelo simulado)
}

// ── Mostrador B2 del check-in ───────────────────────────────
function buildCheckinDesk(){
  const cx=5.5, cz=25.2;                 // mostrador B2 (fila con agentes, z=24.2)
  const g=new THREE.Group(); g.name='checkinDeskB2';
  // Luz de estado sobre el mesón: azul suave en espera, verde al verificar
  const lampMat=new THREE.MeshStandardMaterial({color:0x223344,emissive:0x5ba4d4,emissiveIntensity:0.9,roughness:0.3});
  checkinLamp=new THREE.Mesh(new THREE.CylinderGeometry(0.09,0.1,0.05,20),lampMat);
  checkinLamp.position.set(cx+1.2,1.255,cz+0.45);
  g.add(checkinLamp);
  // Bandeja de documentos
  const tray=new THREE.Mesh(new THREE.BoxGeometry(0.42,0.025,0.3),mkStd(0xd9d4cc,0.5,0.1));
  tray.position.set(cx+0.35,1.235,cz+0.55); g.add(tray);
  // Zona de clic invisible que cubre el mesón
  const hit=new THREE.Mesh(new THREE.BoxGeometry(4.6,1.4,1.8),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(cx,0.7,cz); hit.name='hit'; g.add(hit);
  // Cartel flotante
  const mk=_markerSprite('🛂','Practicá el check-in','#8b5cf6');
  mk.position.set(cx,2.75,cz+0.3); g.add(mk);
  scene.add(g);
  addInteractable({id:'checkin',x:cx,z:cz+1.6,radius:2.8,icon:'🛂',label:'Entregar documentos',
    root:g,marker:mk,markerBaseY:2.75,onTrigger:openCheckinModal});
}

// ── Kiosko "Pausa · Café & Agua" en la sala de espera ───────
function buildWellnessKiosk(){
  scene.updateMatrixWorld(true);
  // Primer lugar libre de la sala (sin asientos ni otros muebles)
  const spots=[{x:-8,z:-14.5},{x:8,z:-14.5},{x:-7,z:-5.5}];
  const spot=spots.find(p=>_floorIsFree(p.x,p.z,1.6))||spots[0];
  const face=spot.x<0?1:-1;              // el frente mira al pasillo central
  const g=new THREE.Group(); g.name='wellnessKiosk';
  g.position.set(spot.x,0.09,spot.z); g.rotation.y=face*Math.PI/2;
  const M=(geo,col,r,m,px,py,pz)=>{ const o=new THREE.Mesh(geo,mkStd(col,r,m||0)); o.position.set(px,py,pz); o.castShadow=true; o.receiveShadow=true; g.add(o); return o; };
  const B=(w,h,d,col,px,py,pz,r)=>M(new THREE.BoxGeometry(w,h,d),col,r==null?0.6:r,0,px,py+h/2,pz);
  // Mostrador de madera con tapa clara y franja verde de la zona
  B(2.8,1.02,0.9,0x7a5236,0,0,0,0.7);
  B(3.0,0.06,1.05,0xeee6d8,0,1.02,0.02,0.35);
  B(2.82,0.1,0.02,0x10b981,0,0.62,0.46,0.5);
  // Estantería trasera con agua, tazas y café
  B(2.8,2.2,0.38,0x5a3d28,0,0,-0.95,0.8);
  [0.95,1.4,1.85].forEach(y=>B(2.7,0.035,0.4,0xdccfb8,0,y,-0.86,0.6));
  for(let i=0;i<9;i++) M(new THREE.CylinderGeometry(0.045,0.045,0.24,10),0x6cc3ec,0.15,0,-1.15+i*0.29,1.105,-0.82); // agua
  for(let i=0;i<7;i++) M(new THREE.CylinderGeometry(0.06,0.045,0.11,12),0xf6f1ea,0.4,0,-1.05+i*0.35,1.49,-0.82);   // tazas
  for(let i=0;i<5;i++) B(0.22,0.28,0.12,[0x8a5a2b,0x5c3a1e,0x9a6b3a][i%3],-0.9+i*0.45,1.885,-0.82,0.8);              // café en grano
  // Máquina de café y tazas sobre el mesón
  B(0.5,0.55,0.42,0x2e2e30,-0.85,1.08,-0.12,0.35);
  B(0.36,0.06,0.2,0x9aa0a6,-0.85,1.2,0.12,0.3);
  M(new THREE.CylinderGeometry(0.05,0.04,0.1,12),0xffffff,0.4,0,-0.6,1.13,0.2);
  M(new THREE.CylinderGeometry(0.05,0.04,0.1,12),0xffffff,0.4,0,0.75,1.13,0.25);
  // Postes y techito
  [-1.45,1.45].forEach(px=>B(0.08,2.55,0.08,0x3a3a3c,px,0,0.42,0.4));
  B(3.2,0.1,1.7,0xf3ece2,0,2.55,-0.2,0.6);
  // Cartel
  const st=tex(512,128,(ctx)=>{ ctx.fillStyle='#0f2a22'; ctx.fillRect(0,0,512,128); ctx.fillStyle='#9ef0cf'; ctx.textAlign='center'; let fs=54; do{ ctx.font='bold '+fs+'px Georgia'; fs-=2; }while(ctx.measureText('Pausa · Café & Agua').width>470&&fs>20); ctx.fillText('Pausa · Café & Agua',256,82); });
  st.encoding=THREE.sRGBEncoding;
  const sm=new THREE.Mesh(new THREE.PlaneGeometry(2.6,0.6),new THREE.MeshStandardMaterial({map:st,emissive:0xffffff,emissiveMap:st,emissiveIntensity:0.55,roughness:0.6}));
  sm.position.set(0,2.95,0.6); g.add(sm);
  _optimizeCharacter(g);                // une las piezas fijas (mismo método que los personajes)
  const hit=new THREE.Mesh(new THREE.BoxGeometry(3.2,2.6,2.2),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(0,1.3,-0.3); g.add(hit);
  const mk=_markerSprite('☕','Tomate un momento','#10b981');
  mk.position.set(0,3.65,0.4); g.add(mk);
  scene.add(g);
  addInteractable({id:'kiosk',x:spot.x+face*1.5,z:spot.z,radius:2.8,icon:'☕',label:'Elegir algo para tomar',
    root:g,marker:mk,markerBaseY:3.65,onTrigger:openKioskModal});
}

// ── Detección por proximidad (cada cuadro, barato) ──────────
function updateInteractables(delta,t){
  let best=null,bd=Infinity;
  if(isGameActive&&!isPaused&&!uiModalOpen&&!_flight){
    const p=camera.position;
    for(const it of interactables){ const d=Math.hypot(p.x-it.x,p.z-it.z); if(d<it.radius&&d<bd){bd=d;best=it;} }
    if(!best&&p.z>GATE.z){ const n=_nearestTalker(); if(n) best=_talkTrigger(n); }   // FASE 60
  }
  if(best!==activeInteractable){
    activeInteractable=best;
    const el=document.getElementById('interact-prompt');
    if(el){
      if(best){
        el.querySelector('.ip-key').textContent=isMobile?best.icon:'E';
        el.querySelector('.ip-label').textContent=best.label;
        el.classList.remove('hidden');
      } else el.classList.add('hidden');
    }
  }
  // Carteles flotantes: vaivén lento (casi quietos en Modo Calma)
  const amp=calmMode?0.02:0.07;
  interactables.forEach((it,i)=>{ if(it.marker) it.marker.position.y=it.markerBaseY+Math.sin(t*1.2+i)*amp; });
  // Luz del mostrador: late suave mientras verifica
  if(checkinLamp&&checkinState==='verifying') checkinLamp.material.emissiveIntensity=0.6+Math.abs(Math.sin(t*3))*0.9;
}

function triggerInteraction(){
  if(!activeInteractable||uiModalOpen) return false;
  activeInteractable.onTrigger();
  return true;
}
// Clic con el puntero bloqueado: solo si se está mirando el lugar
function _clickInteract(){
  if(!activeInteractable||!activeInteractable.root||uiModalOpen) return;
  _ipRay.setFromCamera({x:0,y:0},camera); _ipRay.far=7;
  if(_ipRay.intersectObject(activeInteractable.root,true).length) triggerInteraction();
}

function openUiModal(id){
  closeZonePanel();
  uiModalOpen=true;
  releaseMovementKeys();
  joystick.active=false; joystick.nx=joystick.ny=0;
  const jh=document.getElementById('joystick-handle'); if(jh) jh.style.transform='translate(0px,0px)';
  if(!isMobile&&controls.isLocked) controls.unlock();
  document.getElementById(id).classList.remove('hidden');
}
function closeUiModal(id){
  document.getElementById(id).classList.add('hidden');
  uiModalOpen=false;
  if(!isMobile&&isGameActive&&!isPaused) controls.lock();
}




// ─── FASE 63: CABINA DE MANDO ESTILO 737 ────────────────────
// Modelada a mano con la distribución típica de un 737 NG (no usa archivos
// externos): seis pantallas (PFD/ND de cada piloto, motores y sistemas al
// centro), glareshield con el panel de piloto automático (MCP), panel de techo
// lleno de interruptores, pedestal con aceleradores, flaps y dos FMC, columnas
// con yoke y parabrisas de seis paños.
function _ckTex(w,h,draw){ const t=tex(w,h,draw); t.encoding=THREE.sRGBEncoding; t.anisotropy=4; return t; }
function _duPFD(){ return _ckTex(256,256,(c)=>{
  c.fillStyle='#000'; c.fillRect(0,0,256,256);
  c.save(); c.beginPath(); c.rect(62,34,132,150); c.clip();
  c.fillStyle='#2f78d8'; c.fillRect(62,34,132,78); c.fillStyle='#8b5a2b'; c.fillRect(62,112,132,72);
  c.strokeStyle='#fff'; c.lineWidth=2; c.beginPath(); c.moveTo(62,112); c.lineTo(194,112); c.stroke();
  c.lineWidth=1.5; [[-30,30],[-15,18],[15,18],[30,30]].forEach(([dy,w])=>{ c.beginPath(); c.moveTo(128-w,112+dy); c.lineTo(128+w,112+dy); c.stroke(); });
  c.restore();
  c.fillStyle='#ffd400'; c.fillRect(88,110,26,5); c.fillRect(142,110,26,5); c.fillRect(125,109,6,7);
  c.fillStyle='#3a3f48'; c.fillRect(8,34,46,150); c.fillRect(202,34,46,150);
  c.fillStyle='#fff'; c.font='bold 13px Arial'; c.textAlign='center';
  [160,150,140,130].forEach((v,i)=>c.fillText(v,31,58+i*36)); [3400,3300,3200,3100].forEach((v,i)=>c.fillText(v,225,58+i*36));
  c.fillStyle='#000'; c.strokeStyle='#fff'; c.lineWidth=1.5; c.fillRect(10,102,44,20); c.strokeRect(10,102,44,20); c.fillRect(200,102,48,20); c.strokeRect(200,102,48,20);
  c.fillStyle='#fff'; c.font='bold 15px Arial'; c.fillText('145',32,118); c.fillText('3250',224,118);
  c.fillStyle='#38e04a'; c.font='bold 12px Arial'; c.fillText('MCP SPD   LNAV   VNAV PTH',128,22);
  c.strokeStyle='#fff'; c.lineWidth=1.5; c.beginPath(); c.arc(128,300,96,Math.PI*1.22,Math.PI*1.78); c.stroke();
  c.fillStyle='#fff'; c.font='bold 12px Arial'; c.fillText('27',128,224); c.fillText('24',80,232); c.fillText('30',176,232);
  c.fillStyle='#ff4fd8'; c.fillRect(126,206,4,10); }); }
function _duND(){ return _ckTex(256,256,(c)=>{
  c.fillStyle='#000'; c.fillRect(0,0,256,256);
  c.strokeStyle='#fff'; c.lineWidth=2; c.beginPath(); c.arc(128,236,170,Math.PI*1.2,Math.PI*1.8); c.stroke();
  for(let a=-50;a<=50;a+=10){ const r=a*Math.PI/180-Math.PI/2; c.beginPath(); c.moveTo(128+Math.cos(r)*170,236+Math.sin(r)*170); c.lineTo(128+Math.cos(r)*160,236+Math.sin(r)*160); c.stroke(); }
  c.fillStyle='#fff'; c.font='bold 13px Arial'; c.textAlign='center'; c.fillText('27',128,82);
  c.strokeStyle='#ff4fd8'; c.lineWidth=3; c.beginPath(); c.moveTo(128,232); c.lineTo(150,140); c.lineTo(196,72); c.stroke();
  c.strokeStyle='#5ee0ff'; c.lineWidth=2; [[150,140],[196,72]].forEach(([x,y])=>{ c.beginPath(); c.moveTo(x,y-7); c.lineTo(x+7,y); c.lineTo(x,y+7); c.lineTo(x-7,y); c.closePath(); c.stroke(); });
  c.fillStyle='#5ee0ff'; c.font='12px Arial'; c.textAlign='left'; c.fillText('SADL',160,144); c.fillText('MAD',206,76);
  c.fillStyle='#fff'; c.font='12px Arial'; c.fillText('GS 280  TAS 302',8,18); c.textAlign='right'; c.fillStyle='#ff4fd8'; c.fillText('MAD  42 NM',248,18);
  c.fillStyle='#fff'; c.beginPath(); c.moveTo(128,222); c.lineTo(120,246); c.lineTo(136,246); c.closePath(); c.fill(); }); }
function _duENG(){ return _ckTex(256,256,(c)=>{
  c.fillStyle='#000'; c.fillRect(0,0,256,256);
  const dial=(x,y,r,v,txt)=>{ c.strokeStyle='#fff'; c.lineWidth=2; c.beginPath(); c.arc(x,y,r,Math.PI*0.75,Math.PI*2.25); c.stroke();
    c.fillStyle='rgba(120,130,140,0.55)'; c.beginPath(); c.moveTo(x,y); c.arc(x,y,r-3,Math.PI*0.75,Math.PI*(0.75+1.5*v)); c.closePath(); c.fill();
    const a=Math.PI*(0.75+1.5*v); c.strokeStyle='#fff'; c.lineWidth=2.5; c.beginPath(); c.moveTo(x,y); c.lineTo(x+Math.cos(a)*(r-4),y+Math.sin(a)*(r-4)); c.stroke();
    c.fillStyle='#000'; c.fillRect(x-4,y-r-20,46,17); c.strokeStyle='#fff'; c.lineWidth=1; c.strokeRect(x-4,y-r-20,46,17);
    c.fillStyle='#fff'; c.font='bold 13px Arial'; c.textAlign='center'; c.fillText(txt,x+19,y-r-7); };
  dial(68,78,40,0.82,'92.5'); dial(188,78,40,0.82,'92.4'); dial(68,180,30,0.62,'795'); dial(188,180,30,0.62,'790');
  c.fillStyle='#38e04a'; c.font='bold 12px Arial'; c.textAlign='center'; c.fillText('N1',128,82); c.fillText('EGT',128,184);
  c.fillStyle='#fff'; c.font='11px Arial'; c.fillText('FUEL  5.4  8.1  5.4',128,246); }); }
function _duSYS(){ return _ckTex(256,256,(c)=>{
  c.fillStyle='#000'; c.fillRect(0,0,256,256);
  c.strokeStyle='#fff'; c.lineWidth=2; c.fillStyle='#5ee0ff'; c.font='bold 14px Arial'; c.textAlign='center';
  [[20,90,'5420'],[98,90,'8130'],[176,90,'5410']].forEach(([x,y,v])=>{ c.strokeRect(x,y,60,46); c.fillText(v,x+30,y+29); });
  c.fillStyle='#fff'; c.font='12px Arial'; c.fillText('FUEL  KG',128,60); c.fillText('TOTAL  18960',128,180);
  c.fillStyle='#38e04a'; c.fillText('GEAR DOWN',128,226); }); }
function _cduTex(){ return _ckTex(128,140,(c)=>{
  c.fillStyle='#1d2126'; c.fillRect(0,0,128,140); c.fillStyle='#000'; c.fillRect(10,8,108,62);
  c.fillStyle='#4be06a'; c.font='9px monospace'; ['  ACT RTE 1','SADL    MAD','FL320  .78','DEP 0910Z','<INDEX  LEGS>'].forEach((l,i)=>c.fillText(l,13,20+i*11));
  c.fillStyle='#cfd3d8'; for(let r=0;r<5;r++) for(let k=0;k<6;k++) c.fillRect(10+k*18,78+r*12,14,8); }); }
function _mcpTex(){ return _ckTex(512,64,(c)=>{
  c.fillStyle='#4a5058'; c.fillRect(0,0,512,64);
  const win=(x,w,v)=>{ c.fillStyle='#0a0a0a'; c.fillRect(x,12,w,22); c.fillStyle='#ff9d2e'; c.font='bold 17px monospace'; c.textAlign='center'; c.fillText(v,x+w/2,29); };
  win(30,52,'145'); win(150,44,'270'); win(250,72,'32000'); win(352,58,'-1200'); win(440,40,'2');
  c.fillStyle='#e8e8e8'; for(let i=0;i<14;i++) c.fillRect(20+i*35,42,24,12);
  c.fillStyle='#7cff8a'; [1,4,8].forEach(i=>c.fillRect(26+i*35,44,12,3)); }); }
function _efisTex(){ return _ckTex(128,48,(c)=>{ c.fillStyle='#4a5058'; c.fillRect(0,0,128,48); c.fillStyle='#d7d9dc';
  [[20,24],[64,24],[108,24]].forEach(([x,y])=>{ c.beginPath(); c.arc(x,y,11,0,Math.PI*2); c.fill(); }); c.fillStyle='#222'; [[20,24],[64,24],[108,24]].forEach(([x,y])=>c.fillRect(x-1,y-10,2,9)); }); }
function _ovhTex(){ return _ckTex(512,512,(c)=>{
  c.fillStyle='#4f555d'; c.fillRect(0,0,512,512);
  c.strokeStyle='#363b41'; c.lineWidth=3;
  for(let r=0;r<6;r++) for(let k=0;k<5;k++){ const x=8+k*101, y=8+r*84; c.strokeRect(x,y,95,78);
    c.fillStyle='#e9e9e9'; c.font='8px Arial'; c.fillText(['FUEL','ELEC','HYD','APU','BLEED','PRESS','ANTI-ICE','LIGHTS'][(r*5+k)%8],x+6,y+12);
    for(let i=0;i<4;i++){ const sx=x+12+i*21, sy=y+30;
      if((r+k+i)%3===0){ c.fillStyle=((r*k+i)%4===0)?'#3fa8ff':'#24272b'; c.fillRect(sx-6,sy-6,16,12); }
      else { c.fillStyle='#cfd2d6'; c.beginPath(); c.arc(sx+2,sy,4,0,Math.PI*2); c.fill(); c.fillRect(sx+1,sy-12,3,10); }
      c.fillStyle='#c9ccd0'; c.fillRect(sx-4,sy+20,14,3); } } }); }
function _pedTex(){ return _ckTex(256,384,(c)=>{
  c.fillStyle='#4a5058'; c.fillRect(0,0,256,384); c.strokeStyle='#2f3338'; c.lineWidth=3;
  for(let r=0;r<5;r++){ const y=150+r*46; c.strokeRect(10,y,236,40); c.fillStyle='#0a0a0a'; c.fillRect(30,y+10,60,18); c.fillRect(150,y+10,60,18);
    c.fillStyle='#ff9d2e'; c.font='bold 12px monospace'; c.fillText(['118.30','121.90','123.45','109.50','7000'][r],34,y+24); c.fillText(['119.10','124.70','118.00','110.30','TA/RA'][r],154,y+24);
    c.fillStyle='#d7d9dc'; c.beginPath(); c.arc(118,y+20,8,0,Math.PI*2); c.fill(); }
  c.fillStyle='#2f3338'; c.fillRect(70,10,116,120); c.fillStyle='#1c1f23'; c.fillRect(96,18,10,104); c.fillRect(150,18,10,104); }); }

function buildCockpit737(zN){
  const {floorY:F,x}=CABIN;
  const grey=mkStd(0x4c5259,0.7,0.15), dark=mkStd(0x1b1d21,0.6,0.1), black=mkStd(0x0e0f11,0.5,0.1);
  const add=(geo,m,px,py,pz,rx=0,ry=0,rz=0)=>{ const o=new THREE.Mesh(geo,m); o.position.set(px,py,pz); o.rotation.set(rx,ry,rz); scene.add(o); return o; };
  const scr=(t,w,h)=>new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({map:t,toneMapped:false}));
  // Panel principal (levemente inclinado hacia la nariz) con 6 pantallas
  const pg=new THREE.Group(); pg.position.set(x,F+0.88,zN+0.55); pg.rotation.x=0.15; scene.add(pg);
  const body=new THREE.Mesh(new THREE.BoxGeometry(2.7,0.72,0.14),grey); pg.add(body);
  const pfd=_duPFD(), nd=_duND();
  [[-1.06,0,pfd],[-0.66,0,nd],[0.66,0,nd],[1.06,0,pfd],[0,0.16,_duENG()],[0,-0.19,_duSYS()]].forEach(([dx,dy,t])=>{
    const bz=new THREE.Mesh(new THREE.BoxGeometry(0.36,0.34,0.03),black); bz.position.set(dx,dy,-0.08); pg.add(bz);
    const p=scr(t,0.3,0.3); p.position.set(dx,dy,-0.097); p.rotation.y=Math.PI; pg.add(p);
  });
  // Instrumentos de respaldo y palanca del tren de aterrizaje
  [[-0.31,0.18],[0.31,0.18]].forEach(([dx,dy])=>{ const b=new THREE.Mesh(new THREE.BoxGeometry(0.13,0.13,0.03),black); b.position.set(dx,dy,-0.08); pg.add(b);
    const p=scr(_ckTex(64,64,(c)=>{ c.fillStyle='#2f78d8'; c.fillRect(0,0,64,32); c.fillStyle='#8b5a2b'; c.fillRect(0,32,64,32); c.fillStyle='#ffd400'; c.fillRect(18,30,28,4); }),0.1,0.1); p.position.set(dx,dy,-0.097); p.rotation.y=Math.PI; pg.add(p); });
  { const gl=new THREE.Mesh(new THREE.BoxGeometry(0.03,0.16,0.03),mkStd(0xbfc3c7,0.4,0.6)); gl.position.set(0.31,-0.14,-0.11); gl.rotation.x=-0.5; pg.add(gl);
    const kb=new THREE.Mesh(new THREE.CylinderGeometry(0.035,0.035,0.04,12),mkStd(0xf2f2f2,0.4,0)); kb.position.set(0.31,-0.07,-0.15); kb.rotation.z=Math.PI/2; pg.add(kb); }
  // Glareshield con el MCP (piloto automático) y los paneles EFIS
  add(new THREE.BoxGeometry(2.8,0.08,0.62),dark,x,F+1.27,zN+0.62);
  add(new THREE.BoxGeometry(2.8,0.14,0.08),dark,x,F+1.2,zN+0.3);
  { const m=scr(_mcpTex(),1.24,0.13); m.position.set(x,F+1.2,zN+0.255); m.rotation.y=Math.PI; scene.add(m);
    const ef=_efisTex(); [-0.95,0.95].forEach(dx=>{ const e=scr(ef,0.34,0.12); e.position.set(x+dx,F+1.2,zN+0.255); e.rotation.y=Math.PI; scene.add(e); }); }
  // Parabrisas: seis paños con cielo y parantes oscuros
  const sk=_ckTex(512,256,(c)=>{ const gr=c.createLinearGradient(0,0,0,256); gr.addColorStop(0,'#3a78c2'); gr.addColorStop(0.75,'#bfe0f6'); gr.addColorStop(1,'#e8f3fb'); c.fillStyle=gr; c.fillRect(0,0,512,256);
    c.fillStyle='rgba(255,255,255,0.9)'; [[90,190,80,14],[280,205,110,13],[440,185,60,11]].forEach(([a,b,w,h])=>{ c.beginPath(); c.ellipse(a,b,w,h,0,0,Math.PI*2); c.fill(); }); });
  const skyM=new THREE.MeshBasicMaterial({map:sk,toneMapped:false});
  const frameM=mkStd(0x2a2d33,0.6,0.2);
  [[-0.36,0,0.68],[0.36,0,0.68],[-1.02,-0.55,0.62],[1.02,0.55,0.62],[-1.5,-1.05,0.45],[1.5,1.05,0.45]].forEach(([dx,yaw,w],i)=>{
    const zz=zN+0.95+(i<2?0:i<4?-0.18:-0.6);
    const p=new THREE.Mesh(new THREE.PlaneGeometry(w,0.52),skyM); p.position.set(x+dx,F+1.58,zz); p.rotation.set(0,Math.PI+yaw,0); scene.add(p);
    [-1,1].forEach(sd=>{ const post=new THREE.Mesh(new THREE.BoxGeometry(0.05,0.6,0.05),frameM); post.position.set(x+dx+sd*Math.cos(yaw)*w/2,F+1.58,zz-sd*Math.sin(yaw)*w/2); post.rotation.y=yaw; scene.add(post); });
    const top=new THREE.Mesh(new THREE.BoxGeometry(w+0.05,0.06,0.06),frameM); top.position.set(x+dx,F+1.87,zz); top.rotation.y=yaw; scene.add(top);
  });
  // Panel de techo (overhead) con interruptores, inclinado hacia adelante
  { const ov=new THREE.Mesh(new THREE.PlaneGeometry(1.3,1.5),new THREE.MeshStandardMaterial({map:_ovhTex(),roughness:0.7,metalness:0.1}));
    ov.position.set(x,F+2.12,zN-0.25); ov.rotation.x=Math.PI/2+0.32; scene.add(ov);
    add(new THREE.BoxGeometry(1.36,0.08,1.56),dark,x,F+2.19,zN-0.24,0.32,0,0); }
  // Pedestal central: radios, aceleradores, freno aerodinámico, flaps y dos FMC
  const pz0=zN-1.15, pz1=zN+0.45;
  add(new THREE.BoxGeometry(0.46,0.66,pz1-pz0),grey,x,F+0.33,(pz0+pz1)/2);
  { const tp=new THREE.Mesh(new THREE.PlaneGeometry(0.44,pz1-pz0-0.02),new THREE.MeshStandardMaterial({map:_pedTex(),roughness:0.7}));
    tp.position.set(x,F+0.665,(pz0+pz1)/2); tp.rotation.x=-Math.PI/2; tp.rotation.z=Math.PI; scene.add(tp); }
  const cdu=_cduTex();
  [-0.11,0.11].forEach(dx=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(0.19,0.21),new THREE.MeshBasicMaterial({map:cdu,toneMapped:false})); p.position.set(x+dx,F+0.69,zN+0.28); p.rotation.set(-Math.PI/2+0.55,Math.PI,0,'YXZ'); scene.add(p); });
  const knobW=mkStd(0xeeeeee,0.5,0), knobB=mkStd(0x111111,0.4,0.1), steel=mkStd(0xb9bec4,0.3,0.7);
  [-0.06,0.06].forEach(dx=>{ add(new THREE.BoxGeometry(0.025,0.2,0.04),steel,x+dx,F+0.76,zN-0.35,-0.35); const k=add(new THREE.CylinderGeometry(0.03,0.03,0.07,12),knobB,x+dx,F+0.86,zN-0.32,0,0,Math.PI/2); });
  add(new THREE.BoxGeometry(0.02,0.16,0.03),steel,x-0.18,F+0.74,zN-0.45,-0.3); add(new THREE.BoxGeometry(0.08,0.03,0.04),knobW,x-0.18,F+0.82,zN-0.43);   // speedbrake
  add(new THREE.BoxGeometry(0.02,0.16,0.03),steel,x+0.18,F+0.74,zN-0.6,-0.3); add(new THREE.BoxGeometry(0.06,0.04,0.06),knobW,x+0.18,F+0.82,zN-0.58);    // flaps
  // Columnas de mando con yoke
  [-0.62,0.62].forEach(px=>{
    add(new THREE.CylinderGeometry(0.035,0.045,0.82,10),dark,x+px,F+0.41,zN+0.0,-0.12);
    add(new THREE.BoxGeometry(0.3,0.045,0.045),dark,x+px,F+0.83,zN-0.05);
    [-1,1].forEach(sd=>{ add(new THREE.BoxGeometry(0.045,0.15,0.05),black,x+px+sd*0.15,F+0.88,zN-0.05,0,0,sd*0.12); });
    add(new THREE.CylinderGeometry(0.05,0.05,0.04,14),mkStd(0xcfd2d6,0.4,0.4),x+px,F+0.83,zN-0.08,Math.PI/2);
    // consolas laterales
    add(new THREE.BoxGeometry(0.32,0.62,1.3),grey,x+px*2.0,F+0.31,zN-0.55);
  });
  { const tl=add(new THREE.CylinderGeometry(0.05,0.05,0.03,14),knobB,x-1.18,F+0.66,zN-0.45); }   // tiller del comandante
  // Mamparo de fondo con la puerta abierta, en tono cabina
  add(new THREE.BoxGeometry(0.12,0.2,0.12),dark,x,F+0.05,zN-1.2);
}

// ── Pilotos en butacas giratorias: si los mirás al pasar, se dan vuelta y saludan
const PILOT_CPT={skin:0xe8bfa0,hair:0x8e8b86,top:0xf4f5f7,pants:0x16213a,shoes:0x0a0a0a,role:'pilot',female:false,hairStyle:'side',noHat:true,iris:0x3c5a7a,glasses:false,seed:51};
const PILOT_FO ={skin:0xc99a76,hair:0x24170f,top:0xf4f5f7,pants:0x16213a,shoes:0x0a0a0a,role:'pilot',female:true,hairStyle:'ponytail',noHat:true,lashes:true,iris:0x4a2e1c,glasses:false,seed:52};
const _pilots=[];
function spawnCockpitPilots(){
  const {floorY:F,x}=CABIN, zN=-29.4;
  const seatM=mkStd(0x0f1013,0.8,0.05), seatL=mkStd(0x1d1f24,0.8,0.05), metal=mkStd(0x8c9196,0.4,0.6);
  [[-0.62,PILOT_CPT,'👨‍✈️ El comandante se da vuelta y te saluda: «¡Bienvenido a bordo! Hoy tenemos un vuelo tranquilo.»',1],
   [ 0.62,PILOT_FO ,'👩‍✈️ La primera oficial te saluda: «¡Hola! Cualquier cosa que necesites, la tripulación está para ayudarte.»',-1]].forEach(([px,look,msg,ws])=>{
    const pv=new THREE.Group(); pv.position.set(x+px,F,zN-0.6); scene.add(pv);
    const B=(w,h,d,m,a,b,c2)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); o.position.set(a,b,c2); o.castShadow=true; pv.add(o); return o; };
    const col=new THREE.Mesh(new THREE.CylinderGeometry(0.06,0.12,0.38,12),metal); col.position.y=0.19; pv.add(col);
    B(0.56,0.12,0.56,seatM,0,0.44,0.02);                         // asiento
    B(0.54,0.9,0.12,seatM,0,0.95,-0.3);                          // respaldo
    B(0.3,0.2,0.1,seatL,0,1.5,-0.31);                            // apoyacabeza
    [-1,1].forEach(sd=>B(0.07,0.06,0.42,seatL,sd*0.3,0.68,0.0)); // apoyabrazos
    const n=buildCharacter(look);
    n.position.set(0,-0.25,0.05); pv.add(n);
    n.children.forEach(c=>{ if(c.userData.isLeg){ c.rotation.x=-Math.PI/2; const j=_joint(c); if(j) j.rotation.x=Math.PI/2; }
      if(c.userData.isArm){ c.rotation.x=-0.9; const j=_joint(c); if(j) j.rotation.x=-0.5; } });
    _pilots.push({pv,n,msg,ws,turn:0,state:'idle',t:0,cool:0,ph:Math.random()*6});
  });
}
const _plF=new THREE.Vector3();
function updateCockpitPilots(delta,t){
  if(!_pilots.length) return;
  const p=camera.position; camera.getWorldDirection(_plF);
  const L=(a,b,k)=>a+(b-a)*Math.min(1,delta*k);
  for(const P of _pilots){
    const hx=P.pv.position.x, hy=P.pv.position.y+1.5, hz=P.pv.position.z;
    const dx=hx-p.x, dy=hy-p.y, dz=hz-p.z, d=Math.hypot(dx,dy,dz)||1;
    const look=(dx*_plF.x+dy*_plF.y+dz*_plF.z)/d;
    const near=isGameActive&&!_flight&&!uiModalOpen&&d<3.8&&p.z>-33.6;
    const want=Math.max(-2.45,Math.min(2.45,Math.atan2(p.x-hx,p.z-hz)));
    P.cool-=delta; P.t+=delta; P.ph+=delta;
    if(P.state==='idle'&&near&&look>0.93&&P.cool<=0){ P.state='turn'; P.t=0; }
    if(P.state==='turn'||P.state==='wave'||P.state==='hold'){
      P.turn=L(P.turn,want,2.2);
      if(P.state==='turn'&&P.t>1.0){ P.state='wave'; P.t=0; showToast(P.msg); }
      else if(P.state==='wave'&&P.t>2.8){ P.state='hold'; P.t=0; }
      else if(P.state==='hold'&&(!near||P.t>4)){ P.state='back'; P.t=0; }
    } else if(P.state==='back'){
      P.turn=L(P.turn,0,1.8); if(Math.abs(P.turn)<0.02){ P.turn=0; P.state='idle'; P.cool=12; }
    }
    P.pv.rotation.y=P.turn;
    const k=Math.min(1,Math.abs(P.turn)/1.3);          // 0: manos en el yoke · 1: de frente a vos
    P.n.children.forEach(c=>{
      if(!c.userData.isArm) return;
      const s=c.userData.side, j=_joint(c);
      if(P.state==='wave'&&s===P.ws){
        const a=Math.min(1,P.t*3)*(P.t>2.3?Math.max(0,(2.8-P.t)/0.5):1);
        c.rotation.x=L(c.rotation.x,-0.25*a-0.9*(1-a),10);
        c.rotation.z=s*(0.06+a*(2.5+Math.sin(t*11)*0.3));
        if(j) j.rotation.x=-0.5*(1-a)-0.3*a;
      } else {
        c.rotation.x=L(c.rotation.x,-0.9*(1-k)-0.12*k,4); c.rotation.z=L(c.rotation.z,s*0.06,5);
        if(j) j.rotation.x=L(j.rotation.x,-0.5*(1-k)-0.75*k,4);
      }
    });
    const hg=P.n.userData.headGroup;
    if(hg){
      if(P.state==='idle'){ hg.rotation.y=L(hg.rotation.y,Math.sin(P.ph*0.22)*0.15,1.5); hg.rotation.x=L(hg.rotation.x,-0.06+Math.sin(P.ph*0.3)*0.05,1.5); }
      else { hg.rotation.y=L(hg.rotation.y,Math.max(-0.8,Math.min(0.8,want-P.turn)),4); hg.rotation.x=L(hg.rotation.x,0.05,4); }
    }
  }
}

// ─── FASE 62: POLICÍA DE SEGURIDAD AEROPORTUARIA (PSA) ──────
// Dos versiones del uniforme formal (saco gris oscuro, camisa blanca, corbata):
// ella, con pelo oscuro tirante y rodete bajo, aros de perla y sonrisa amplia;
// él, con pelo corto oscuro y sienes canosas, barba completa canosa y ojos marrones.
const PSA_F={skin:0xdcab88,hair:0x100b08,top:0x1d1f25,pants:0x1a1b20,shoes:0x111111,role:'police',
  female:true,hairStyle:'slick',noHat:true,psaUniform:true,earrings:true,lashes:true,lipColor:0xb0525a,iris:0x4a2e1c,glasses:false,seed:21};
const PSA_M={skin:0xc28d66,hair:0x2a2826,top:0x1d1f25,pants:0x1a1b20,shoes:0x111111,role:'police',
  female:false,hairStyle:'short',temples:0x8e8a84,stubble:0x8b8680,noHat:true,psaUniform:true,iris:0x3b2416,glasses:false,seed:33};
let psaArchOfficer=null;
const psaOfficers=[];            // FASE 121: oficiales del control (el más cercano atiende cada carril)
// FASE 63: tripulantes de cabina (TCP). Ella: piel clara, pelo castaño cobrizo
// tirante con rodete, ojos claros, labios rojos y pañuelo azul/marino/amarillo.
// Él: piel clara, pelo castaño oscuro, barba completa oscura, corbata azul.
const TCP_F={skin:0xf0cdb4,hair:0x6a3b22,top:0xfbfbf8,pants:0x1c2a5e,shoes:0x111111,role:'attendant',
  female:true,hairStyle:'slick',noHat:true,tcp:true,scarf:true,lashes:true,lipColor:0xb23a3e,iris:0x5b7a8c,glasses:false,seed:31};
const TCP_M={skin:0xeac3a8,hair:0x3b271a,top:0xfbfbf8,pants:0x1c2a5e,shoes:0x111111,role:'attendant',tieCol:0x2f6fc4,
  female:false,hairStyle:'short',noHat:true,tcp:true,stubble:0x3b271a,iris:0x6b5a45,glasses:false,seed:32};
// Al llegar al arco central, el oficial se te pone enfrente y te avisa que hay
// que hacer un control. Pasos guiados: bandeja → arco → (a veces) detector
// manual → "todo en orden". Una vez por recorrido.
// FASE 121: lo mismo en los tres carriles (arcos en x=-8, 0 y 8). Atiende el
// oficial más cercano; si tiene que cruzar un separador (x=±4, z 1..15), lo
// rodea por delante (z=15.8) en vez de atravesarlo.
const SEC_LANES=[-8,0,8];
const _psa={state:'idle',home:null,t:0,ph:0,timer:null,o:null,lane:0,path:null};
function updateSecurityCheck(delta){
  const p=camera.position, S=_psa;
  if(S.state==='idle'){
    if(!psaArchOfficer||!isGameActive||isPaused||uiModalOpen||_flight||_autoWalk) return;
    const lane=SEC_LANES.find(l=>Math.abs(p.x-l)<3.6);
    if(lane!=null&&p.z<14.4&&p.z>9.4){
      if(_psaWarn.state!=='idle') return;                  // FASE 123: primero termina el aviso
      const pool=psaOfficers.length?psaOfficers:[psaArchOfficer];
      const o=pool.reduce((a,b)=>Math.abs(b.position.x-lane)<Math.abs(a.position.x-lane)?b:a);
      S.o=o; S.lane=lane; S.state='approach'; S.t=0; S.home={x:o.position.x,z:o.position.z,ry:o.rotation.y}; o._psa=true;
      const cross=x=>[-4,4].some(d=>(x-d)*(lane-d)<0);
      S.path=cross(o.position.x)?[{x:o.position.x,z:15.8},{x:lane+(o.position.x>lane?1.6:-1.6),z:15.8}]:[];
      showToast('👮 Un momento, por favor…');
    }
    return;
  }
  const o=S.o; if(!o) return;
  if(S.state==='approach'){
    releaseMovementKeys(); joystick.nx=joystick.ny=0;   // la persona se detiene
    S.t+=delta;
    if(S.path.length){ if(_psaStep(o,S.path[0].x,S.path[0].z,delta,1.9)) S.path.shift(); if(S.t<9) return; }
    const tx=Math.max(S.lane-1.4,Math.min(S.lane+1.4,p.x)), tz=p.z-1.35;
    if(_psaStep(o,tx,tz,delta,1.9)||S.t>9){
      o.rotation.y=Math.atan2(p.x-o.position.x,p.z-o.position.z);
      _relaxPose(o,0); S.state='talk'; openPsa();
    }
    return;
  }
  if(S.state==='talk'){
    o.rotation.y=_lerpAngle(o.rotation.y,Math.atan2(p.x-o.position.x,p.z-o.position.z),Math.min(1,delta*4));
    return;
  }
  if(S.state==='return'){
    if(S.path===null){ const cross=[-4,4].some(d=>(o.position.x-d)*(S.home.x-d)<0); S.path=cross?[{x:o.position.x,z:15.8},{x:S.home.x,z:15.8}]:[]; }
    if(S.path.length){ if(_psaStep(o,S.path[0].x,S.path[0].z,delta,1.4)) S.path.shift(); return; }
    if(_psaStep(o,S.home.x,S.home.z,delta,1.4)){
      o.rotation.y=S.home.ry; _relaxPose(o,0); o._psa=false; S.state='done';
    }
  }
}
// Un paso de caminata hacia (tx,tz); devuelve true al llegar
function _psaStep(o,tx,tz,delta,speed){
  const dx=tx-o.position.x, dz=tz-o.position.z, d=Math.hypot(dx,dz);
  if(d<0.08){ o.position.y=0; return true; }
  const st=Math.min(d,speed*delta*(calmMode?0.75:1));
  o.position.x+=dx/d*st; o.position.z+=dz/d*st;
  o.rotation.y=_lerpAngle(o.rotation.y,Math.atan2(dx,dz),Math.min(1,delta*8));
  _psa.ph+=delta*speed*4.2; _walkPose(o,_psa.ph,1);
  o.position.y=Math.abs(Math.cos(_psa.ph))*0.025;
  return false;
}
const PSA_STEPS={
  intro:{say:'Buen día. Soy oficial de la Policía de Seguridad Aeroportuaria. Antes de pasar tenemos que hacerte un control de rutina. Es breve y lo hacemos con todos los pasajeros.',
    btns:[['ok','De acuerdo','btn-primary'],['why','¿Hice algo mal?','btn-ghost']]},
  why:{say:'Para nada. Es un control de rutina, igual para todas las personas. No significa que hayas hecho algo malo. ¿Arrancamos?',
    btns:[['ok','Sí, arranquemos','btn-primary']]},
  tray:{say:'Por favor, dejá la mochila, la campera y el celular en la bandeja. La notebook y los líquidos van aparte, en otra bandeja.',
    btns:[['arch','Listo, ya lo dejé ✓','btn-primary']]},
  arch:{say:'Perfecto. Ahora pasá despacio por el arco, sin apuro.',wait:'Pasando por el arco…'},
  beep:{say:'El arco sonó: suele ser un cinturón, unas monedas o un botón de metal. No es nada grave. Abrí los brazos un momento, por favor.',wait:'Revisión con el detector manual…'},
  done:{say:'Todo en orden. Gracias por tu paciencia. Podés retirar tus cosas de la bandeja. ¡Buen viaje!',
    tip:'💙 ¿Notaste cómo la tensión subió al principio y después bajó? Eso es exactamente lo que estamos practicando.',
    btns:[['finish','Retirar mis cosas y seguir','btn-primary']]}
};
function _psaShow(id){
  const st=PSA_STEPS[id];
  document.getElementById('psa-text').textContent=st.say;
  const bubble=document.getElementById('psa-bubble'); bubble.classList.remove('psa-in'); void bubble.offsetWidth; bubble.classList.add('psa-in');
  const tip=document.getElementById('psa-tip'); tip.textContent=st.tip||''; tip.classList.toggle('hidden',!st.tip);
  const acts=document.getElementById('psa-actions'); acts.innerHTML='';
  (st.btns||[]).forEach(([act,label,cls])=>{ const b=document.createElement('button'); b.type='button'; b.className=cls; b.textContent=label; b.addEventListener('click',()=>_psaAct(act)); acts.appendChild(b); });
  const wait=document.getElementById('psa-wait'), fill=document.getElementById('psa-fill');
  clearTimeout(_psa.timer);
  if(st.wait){
    wait.classList.remove('hidden'); document.getElementById('psa-wait-txt').textContent=st.wait;
    fill.style.transition='none'; fill.style.width='0%'; void fill.offsetWidth;
    const ms=calmMode?3000:2300;
    fill.style.transition=`width ${ms}ms linear`; fill.style.width='100%';
    _psa.timer=setTimeout(()=>{
      if(id==='arch'){ if(Math.random()<0.35){ playUiTone&&playUiTone('alert'); _psaShow('beep'); } else _psaShow('done'); }
      else _psaShow('done');
    },ms);
  } else wait.classList.add('hidden');
  if(id==='done'&&typeof playUiTone==='function') playUiTone('success');
}
function _psaAct(a){
  if(a==='ok') _psaShow('tray');
  else if(a==='why') _psaShow('why');
  else if(a==='arch') _psaShow('arch');
  else if(a==='finish') closePsa(true);
}
function openPsa(){
  const o=_psa.o||psaArchOfficer, f=o&&o.userData.female;
  document.getElementById('psa-ava').textContent=f?'👮‍♀️':'👮‍♂️';
  document.getElementById('psa-who').textContent=(f?'👮‍♀️':'👮‍♂️')+' Policía de Seguridad Aeroportuaria';
  _psaShow('intro');
  openUiModal('psa-modal');
}
function closePsa(passed){
  clearTimeout(_psa.timer);
  closeUiModal('psa-modal');
  _psa.state='return'; _psa.path=null;
  if(passed){
    // Del otro lado del arco de su carril, mirando hacia la sala de embarque
    camera.position.set(_psa.lane||0,camera.position.y,5.4);
    if(isMobile){ mobileYaw=0; } else camera.rotation.set(0,0,0,'YXZ');
    showToast('✅ Control de seguridad superado. Seguí hacia la Sala de Embarque.');
    if(typeof logInteraction==='function') logInteraction('security','control');
  }
}

// ─── FASE 60: PREGUNTARLE A LA GENTE ────────────────────────
// Al acercarse a una persona de la terminal aparece "💬 Preguntar algo". Se
// elige una de tres preguntas y la persona responde con indicaciones reales
// según dónde estás parado y hacia dónde mirás. La persona se detiene y te
// mira mientras conversan; al responder, las flechas del piso marcan el camino.
let _talkNpc=null, _talkGuide=null;
const TALK_R=2.4;
function _talkable(n){
  const r=n.userData.role;
  if(!n.visible||n._psa||n.userData.isPilotDetailed||n.userData.isAttendantDetailed) return false;
  if(r!=='civilian'&&r!=='agent'&&r!=='police') return false;
  return n.position.z>GATE.z+0.5&&n.position.z<56;     // solo en la terminal
}
function _talkWho(n){
  const r=n.userData.role, f=n.userData.female;
  if(r==='police') return {ico:'👮',name:f?'Oficial de seguridad':'Oficial de seguridad'};
  if(r==='agent') return {ico:'🧑‍💼',name:f?'Agente del aeropuerto':'Agente del aeropuerto'};
  return {ico:f?'👩':'👨',name:f?'Pasajera':'Pasajero'};
}
function _talkTrigger(n){
  if(!n._talkIt) n._talkIt={id:'talk',icon:'💬',label:'Preguntar algo',radius:TALK_R,root:n,onTrigger:()=>openTalk(n)};
  n._talkIt.x=n.position.x; n._talkIt.z=n.position.z;
  return n._talkIt;
}
// Persona más cercana, delante de la cámara
function _nearestTalker(){
  const p=camera.position, f=new THREE.Vector3(); camera.getWorldDirection(f);
  const fl=Math.hypot(f.x,f.z)||1; let best=null, bd=TALK_R;
  for(const n of npcs){
    if(!_talkable(n)) continue;
    const dx=n.position.x-p.x, dz=n.position.z-p.z, d=Math.hypot(dx,dz);
    if(d>=bd||d<0.2) continue;
    if((dx*f.x+dz*f.z)/(d*fl)<0.35) continue;         // tiene que estar más o menos enfrente
    bd=d; best=n;
  }
  return best;
}
// "adelante", "a tu izquierda"... según hacia dónde mirás
function _talkDir(x,z){
  const p=camera.position, f=new THREE.Vector3(); camera.getWorldDirection(f);
  const fl=Math.hypot(f.x,f.z)||1, fx=f.x/fl, fz=f.z/fl;
  const vx=x-p.x, vz=z-p.z, d=Math.hypot(vx,vz);
  const a=Math.atan2(vx*(-fz)+vz*fx, vx*fx+vz*fz)*180/Math.PI;
  let dir;
  if(Math.abs(a)<35) dir='derecho hacia adelante';
  else if(Math.abs(a)<135) dir=a>0?'a tu derecha':'a tu izquierda';
  else dir='detrás tuyo (date vuelta)';
  const m=Math.max(5,Math.round(d/5)*5);
  return {dir,dist:d<4?'acá nomás':'a unos '+m+' metros',d};
}
const TALK_OPEN=['¡Claro!','Sí, por supuesto.','Mirá, te explico.','¡Cómo no!','Dale, es fácil.'];
const TALK_CLOSE=['¡Buen viaje!','Tranqui, hay tiempo.','Cualquier cosa, preguntá de nuevo.','Que tengas un lindo vuelo.'];
function _talkAnswer(q,n){
  const p=camera.position, sd=(n.id||0);
  const op=TALK_OPEN[sd%TALK_OPEN.length], cl=TALK_CLOSE[(sd>>1)%TALK_CLOSE.length];
  const pastSec=p.z<4;                                  // ya pasó el control de seguridad
  let tx,tz,txt,nodes;
  if(q==='banos'){
    tx=RESTROOM.x1+1.2; tz=(RESTROOM.door0+RESTROOM.door1)/2;
    const D=_talkDir(tx,tz);
    txt=pastSec
      ?`Los baños están en el hall de entrada, antes del control de seguridad: volvé por el pasillo central; quedan junto a la pared del hall, al lado del Centro de Información Aeronáutica, ${D.dist} de acá. Buscá el cartel 🚻.`
      :`Los baños están ${D.dir}, ${D.dist}, junto a la pared del hall, al lado del Centro de Información Aeronáutica. Buscá el cartel 🚻 en la puerta.`;
    nodes=[{x:0,z:-4},{x:0,z:16},{x:-6,z:26},{x:-6,z:tz},{x:tx,z:tz}];
  } else if(q==='cafe'){
    // FASE 78: el café está en la sala de embarque (kiosko "Pausa · Café & Agua")
    const K=interactables.find(o=>o.id==='kiosk')||{x:-6.5,z:-14.5};
    tx=K.x; tz=K.z;
    const D=_talkDir(tx,tz);
    txt=pastSec
      ?`El café está acá en la sala de embarque: el kiosko "Pausa · Café & Agua", ${D.dir}, ${D.dist}. Hay café, té y agua; tomar algo tibio ayuda a bajar un cambio.`
      :`El café está del otro lado del control de seguridad, en la sala de embarque: el kiosko "Pausa · Café & Agua". Hay café, té y agua; tomar algo tibio ayuda a bajar un cambio.`;
    nodes=pastSec?[{x:tx,z:tz}]:[{x:0,z:16},{x:0,z:-4},{x:tx,z:tz}];
  } else {
    tx=0.4; tz=GATE.z+2.1;
    const D=_talkDir(tx,tz);
    txt=pastSec
      ?`La puerta de embarque A7 está ${D.dir}, ${D.dist}, al fondo de la sala de embarque. Ahí escaneás tu tarjeta en el tótem y seguís por la manga hasta el avión.`
      :`Para embarcar: primero hacé el check-in en los mostradores, después pasá el control de seguridad por el pasillo central, y la puerta A7 queda al fondo de la sala de embarque, ${D.dist} de acá.`;
    nodes=['entrance','checkin','security','lounge'].map(id=>{ const z=ZONE_DATA.find(d=>d.id===id); return {x:0,z:z.position.z}; });
    nodes[3]={x:1.8,z:nodes[3].z}; nodes.push({x:tx,z:tz});
  }
  return {text:op+' '+txt+' '+cl, nodes};
}
function openTalk(n){
  _talkNpc=n; n._talk=true;
  const w=_talkWho(n);
  document.getElementById('talk-who').textContent=w.ico+' '+w.name;
  document.getElementById('talk-ava').textContent=w.ico;
  document.getElementById('talk-answer').classList.add('hidden');
  document.getElementById('btn-talk-done').classList.add('hidden');
  document.querySelectorAll('#talk-modal .talk-q').forEach(b=>b.classList.remove('chosen'));
  openUiModal('talk-modal');
}
function askTalk(q){
  if(!_talkNpc) return;
  const a=_talkAnswer(q,_talkNpc);
  document.querySelectorAll('#talk-modal .talk-q').forEach(b=>b.classList.toggle('chosen',b.dataset.q===q));
  const box=document.getElementById('talk-answer');
  box.classList.add('hidden'); void box.offsetWidth;
  document.getElementById('talk-text').textContent=a.text;
  box.classList.remove('hidden');
  document.getElementById('btn-talk-done').classList.remove('hidden');
  _talkGuide={nodes:a.nodes,until:clock.getElapsedTime()+40};
}
function closeTalk(){
  if(_talkNpc) _talkNpc._talk=false;
  _talkNpc=null;
  closeUiModal('talk-modal');
  if(_talkGuide) showToast('➡️ Seguí las flechas del piso: te marcan el camino.');
}

// ── Check-in: panel guiado ──────────────────────────────────
let _checkinTimer=null;
function _setCheckinLamp(state){
  checkinState=state;
  if(!checkinLamp) return;
  const m=checkinLamp.material;
  if(state==='ok'){ m.emissive.setHex(0x22c55e); m.emissiveIntensity=1.6; }
  else if(state==='verifying'){ m.emissive.setHex(0xf2c14e); }
  else { m.emissive.setHex(0x5ba4d4); m.emissiveIntensity=0.9; }
}
// El viaje del recorrido: el mismo vuelo en el check-in, en el gate A7 y a bordo
const TRIP_FLIGHT={code:'ACL 3421',dest:'MADRID',time:'08:15',gate:'A7'};
function _pickFlight(){ return TRIP_FLIGHT; }
function openCheckinModal(){
  const f=_pickFlight();
  const set=(id,v)=>{ const e=document.getElementById(id); if(e) e.textContent=v; };
  set('bp-flight',f.code); set('bp-dest',f.dest); set('bp-gate',f.gate); set('bp-time',f.time);
  set('checkin-agent-msg','«Hola, buen día. ¿Me mostrás tu documento y tu reserva, por favor?»');
  const st=document.getElementById('checkin-status'); st.className='ib-status'; st.innerHTML='';
  document.getElementById('btn-checkin-hand').classList.remove('hidden');
  document.getElementById('btn-checkin-hand').disabled=false;
  document.getElementById('btn-checkin-continue').classList.add('hidden');
  document.querySelector('#checkin-modal .doc-row').classList.remove('handed');
  if(checkinState!=='ok') _setCheckinLamp('idle');
  openUiModal('checkin-modal');
}
function handCheckinDocs(){
  const btn=document.getElementById('btn-checkin-hand'); btn.disabled=true;
  document.querySelector('#checkin-modal .doc-row').classList.add('handed');
  const st=document.getElementById('checkin-status');
  st.className='ib-status pending'; st.innerHTML='<span class="ib-spinner" aria-hidden="true"></span> El agente está revisando tu documentación…';
  _setCheckinLamp('verifying');
  clearTimeout(_checkinTimer);
  _checkinTimer=setTimeout(()=>{
    _setCheckinLamp('ok');
    st.className='ib-status ok';
    st.innerHTML='<span class="ib-check" aria-hidden="true">✓</span> Documentación verificada correctamente. Todo en orden para tu vuelo.';
    document.getElementById('checkin-agent-msg').textContent='«Perfecto, ya está todo listo. Acá tenés tu tarjeta de embarque. ¡Buen viaje!»';
    btn.classList.add('hidden');
    document.getElementById('btn-checkin-continue').classList.remove('hidden');
    playUiTone('success');
    logInteraction('checkin','documentos');
  },2000);
}
function continueFromCheckin(){
  clearTimeout(_checkinTimer);
  closeUiModal('checkin-modal');
  showToast('🔍 Seguí la franja del piso hacia el Control de Seguridad');
}

// ── Kiosko: menú de bienestar ───────────────────────────────
const KIOSK_ITEMS={
  cafe:{name:'Café caliente',msg:'Has comprado un café. Tomarte unos minutos para hidratarte o respirar ayuda a relajar los hombros y estabilizar el ritmo cardíaco.',tip:'Si la cafeína te acelera, tomalo despacio o alterná con agua.'},
  agua:{name:'Agua',msg:'Elegiste agua. Hidratarte antes del vuelo reduce la fatiga y la sequedad del aire de cabina.',tip:'Tomá unos sorbos lentos y notá cómo bajan los hombros con cada exhalación.'},
  te:{name:'Té de hierbas',msg:'Elegiste un té de hierbas, sin cafeína. Sostener una taza tibia con las dos manos es una señal de calma para el cuerpo.',tip:'Inhalá su aroma en 4 tiempos y soltá el aire en 6.'}
};
function openKioskModal(){
  document.querySelectorAll('#kiosk-modal .kiosk-item').forEach(b=>{ b.classList.remove('chosen'); b.disabled=false; });
  document.getElementById('kiosk-result').classList.add('hidden');
  document.getElementById('btn-kiosk-done').classList.add('hidden');
  openUiModal('kiosk-modal');
}
function chooseKioskItem(id){
  const it=KIOSK_ITEMS[id]; if(!it) return;
  // FASE 78: el café se toma en tres sorbos lentos (la pausa de café vive ahora acá)
  if(id==='cafe'){ document.getElementById('kiosk-modal').classList.add('hidden'); logInteraction('kiosk',id); openCafeModal(); return; }
  document.querySelectorAll('#kiosk-modal .kiosk-item').forEach(b=>{ b.classList.toggle('chosen',b.dataset.item===id); b.disabled=true; });
  const r=document.getElementById('kiosk-result');
  r.innerHTML=`<p class="kr-msg">${it.msg}</p><p class="kr-tip">${it.tip}</p>`;
  r.classList.remove('hidden');
  document.getElementById('btn-kiosk-done').classList.remove('hidden');
  playUiTone('success');
  logInteraction('kiosk',id);
}

// Registro en el diario local (sin datos personales): contadores y las
// últimas 20 interacciones, para que el terapeuta pueda ver la práctica.
function logInteraction(type,item){
  const d=loadDiary();
  d.interactions=d.interactions||{};
  const key=type+':'+item;
  d.interactions[key]=(d.interactions[key]||0)+1;
  d.interactionLog=(d.interactionLog||[]).concat([{type,item,at:new Date().toISOString()}]).slice(-20);
  saveDiary(d);
}

function setupInteractionUI(){
  const on=(id,fn)=>{ const e=document.getElementById(id); if(e) e.addEventListener('click',fn); };
  on('interact-prompt',()=>triggerInteraction());
  on('btn-checkin-hand',handCheckinDocs);
  on('btn-checkin-continue',continueFromCheckin);
  on('btn-close-checkin',()=>{ clearTimeout(_checkinTimer); if(checkinState==='verifying') _setCheckinLamp('idle'); closeUiModal('checkin-modal'); });
  on('btn-close-kiosk',()=>closeUiModal('kiosk-modal'));
  on('btn-close-talk',closeTalk); on('btn-talk-done',closeTalk);
  on('btn-close-psa',()=>closePsa(false));
  document.querySelectorAll('#talk-modal .talk-q').forEach(b=>b.addEventListener('click',()=>askTalk(b.dataset.q)));
  on('btn-close-office',()=>closeUiModal('office-modal'));
  on('btn-gate-scan',scanBoardingPass);
  on('btn-close-mag',closeMagModal);
  on('btn-reel-back',closeReel);
  renderReels();
  document.querySelectorAll('#mag-modal .mag-cover').forEach(a=>a.addEventListener('click',()=>logInteraction('revista',a.dataset.mag)));
  on('btn-close-charge',()=>{ clearInterval(_chargeTimer); closeUiModal('charge-modal'); });
  on('btn-charge-done',()=>{ closeUiModal('charge-modal'); showToast('⚡ Teléfono cargado. Buen momento para mirar alrededor.'); });
  on('btn-close-restroom',()=>closeUiModal('restroom-modal'));
  on('btn-bagdesk-verify',verifyBagDesk);
  on('btn-bagdesk-give',_bagDeskSuccess);
  on('btn-bagdesk-done',closeBagDesk);
  on('btn-close-bagdesk',closeBagDesk);
  on('btn-reg-water',coldWaterFace);
  on('btn-reg-breath',restroomBreathing);
  on('btn-hud-sound',toggleAmbientSound);
  setupProfileUI();   // FASE 76
  on('btn-care',openCare); on('btn-care-continue',closeCare); on('btn-close-care',closeCare); on('btn-care-end',endForToday); on('btn-care-back',_careMenu);   // FASE 79
  document.querySelectorAll('#care-modal [data-care]').forEach(b=>b.addEventListener('click',()=>careOpenTool(b.dataset.care)));
  document.querySelectorAll('#breathing-modal [data-breath]').forEach(b=>b.addEventListener('click',()=>setBreathPattern(b.dataset.breath)));
  _syncBreathUI();
  on('btn-close-aeroinfo',closeAeroInfo); on('btn-ai-back-airport',closeAeroInfo); on('btn-ai-list',_aiShowList); on('btn-ai-listen',_aiSpeak);   // FASE 78
  on('btn-ai-prev',()=>_aiShowCard(_ai.idx-1)); on('btn-ai-next',()=>_aiShowCard(_ai.idx+1));
  on('btn-close-kc',closeKnowledge); on('btn-kc-back',closeKnowledge);   // FASE 119
  on('btn-kc-aeroinfo',()=>{ closeKnowledge(); setTimeout(openAeroInfo,80); });
  const _aig=document.getElementById('aeroinfo-grid'); if(_aig) _aig.addEventListener('click',(e)=>{ const b=e.target.closest('[data-ai]'); if(b) _aiShowCard(+b.dataset.ai); });
  on('btn-profile',openProfileModal); on('btn-profile-save',saveProfileModal); on('btn-profile-cancel',closeProfileModal);
  on('btn-close-profile',closeProfileModal); on('btn-profile-reset',resetProfileModal);
  on('btn-hud-cam',cycleCamMode); on('btn-cam-pause',cycleCamMode); on('btn-cam-instant',toggleCamInstant);   // FASE 75
  _syncCamUI();
  on('btn-flight-skip',skipToLanding);
  on('btn-flight-breath',()=>{ if(_flight) openBreathing(); });
  on('btn-bag-breath',()=>openBreathing());
  on('btn-flight-stand',()=>endFlight(false));
  on('btn-flight-motion',toggleFlightMotion); on('btn-flight-engine',toggleFlightEngine);   // FASE 80
  on('btn-fs-start',_fsStart); on('btn-fs-cancel',()=>closeUiModal('flight-setup')); on('btn-close-fs',()=>closeUiModal('flight-setup'));
  on('fs-motion',toggleFlightMotion); on('fs-engine',toggleFlightEngine);
  document.querySelectorAll('#flight-setup [data-seat]').forEach(b=>b.addEventListener('click',()=>{ _flightPrefs.seat=b.dataset.seat; _fsSync(); }));
  document.querySelectorAll('#flight-setup [data-level]').forEach(b=>b.addEventListener('click',()=>{ _flightPrefs.level=+b.dataset.level; _fsSync(); }));
  syncSoundButtons();
  on('btn-gate-walk',walkToAircraft);
  on('btn-close-gate',()=>{ clearTimeout(_gateTimer); closeUiModal('gate-modal'); });
  on('btn-close-reviews',()=>closeUiModal('reviews-modal'));
  on('btn-close-donation',()=>closeUiModal('donation-modal'));
  on('btn-close-flightsim',()=>closeUiModal('flightsim-modal'));
  on('btn-close-packing',()=>closeUiModal('packing-modal'));
  on('btn-close-link',()=>closeUiModal('link-modal')); on('btn-link-back',()=>closeUiModal('link-modal'));
  on('btn-link-go',()=>{ if(_linkCur) logInteraction(_linkCur,'abrir'); setTimeout(()=>closeUiModal('link-modal'),150); });
  on('btn-close-map',()=>closeUiModal('map-modal'));
  on('btn-close-sm',()=>closeUiModal('sm-modal')); on('btn-sm-back',()=>closeUiModal('sm-modal'));
  on('btn-sm-go',()=>{ logInteraction('saludmental','abrir'); setTimeout(()=>closeUiModal('sm-modal'),150); });
  on('sm-preview-link',()=>{ logInteraction('saludmental','abrir'); setTimeout(()=>closeUiModal('sm-modal'),150); }); on('btn-map-back',()=>closeUiModal('map-modal'));
  on('btn-packing-back',()=>closeUiModal('packing-modal'));
  on('btn-packing-go',()=>{ logInteraction('maleta','abrir'); setTimeout(()=>closeUiModal('packing-modal'),150); });
  on('btn-flightsim-back',()=>closeUiModal('flightsim-modal'));
  on('btn-flightsim-go',()=>{ logInteraction('simulador','abrir'); setTimeout(()=>closeUiModal('flightsim-modal'),150); });
  on('btn-donation-copy',copyDonationAlias);
  on('btn-donation-back',()=>closeUiModal('donation-modal'));
  const rf=document.getElementById('review-form'); if(rf) rf.addEventListener('submit',submitReview);
  // El logo del consultorio en su panel (mismo dibujo que el cartel 3D)
  const ol=document.getElementById('office-logo'); if(ol) ol.src=drawConsultorioLogo(256).toDataURL('image/png');
  on('btn-cafe-sip',cafeSip);
  on('btn-cafe-done',()=>{ closeUiModal('cafe-modal'); showToast('☕ Pausa de café registrada en tu diario'); });
  on('btn-close-cafe',()=>{ clearTimeout(_cafeTimer); closeUiModal('cafe-modal'); });
  on('btn-mate-fill',fillMate);
  on('btn-mate-done',()=>{ closeUiModal('mate-modal'); showToast('♨️ Termo cargado. ¡Buen mate!'); });
  on('btn-close-mate',()=>{ clearTimeout(_mateTimer); closeUiModal('mate-modal'); });
  // Cartel de zona: tocar/clic abre la información
  on('approach-hint',()=>{ if(document.getElementById('approach-hint').classList.contains('is-inside')&&currentZoneIndex>=0) openZonePanel(currentZoneIndex); });
  on('btn-office-back',()=>closeUiModal('office-modal'));
  on('btn-office-whatsapp',()=>logInteraction('consultorio','whatsapp'));
  on('btn-kiosk-done',()=>{ closeUiModal('kiosk-modal'); showToast('☕ Registrado en tu diario de práctica'); });
  document.querySelectorAll('#kiosk-modal .kiosk-item').forEach(b=>b.addEventListener('click',()=>chooseKioskItem(b.dataset.item)));
  document.addEventListener('mousedown',e=>{ if(e.button===0&&!isMobile&&controls.isLocked) _clickInteract(); });
  // Escape cierra el panel abierto
  document.addEventListener('keydown',e=>{
    if(e.code!=='Escape'||!uiModalOpen) return;
    if(!document.getElementById('checkin-modal').classList.contains('hidden')) document.getElementById('btn-close-checkin').click();
    else if(!document.getElementById('kiosk-modal').classList.contains('hidden')) closeUiModal('kiosk-modal');
    else if(!document.getElementById('talk-modal').classList.contains('hidden')) closeTalk();
    else if(!document.getElementById('psa-modal').classList.contains('hidden')) closePsa(false);
    else if(!document.getElementById('office-modal').classList.contains('hidden')) closeUiModal('office-modal');
    else if(!document.getElementById('mag-modal').classList.contains('hidden')){ if(_reelOpen) closeReel(); else closeMagModal(); }
    else if(!document.getElementById('charge-modal').classList.contains('hidden')){ clearInterval(_chargeTimer); closeUiModal('charge-modal'); }
    else if(!document.getElementById('restroom-modal').classList.contains('hidden')) closeUiModal('restroom-modal');
    else if(!document.getElementById('bagdesk-modal').classList.contains('hidden')) closeBagDesk();
    else if(!document.getElementById('gate-modal').classList.contains('hidden')){ clearTimeout(_gateTimer); closeUiModal('gate-modal'); }
    else if(!document.getElementById('reviews-modal').classList.contains('hidden')) closeUiModal('reviews-modal');
    else if(!document.getElementById('donation-modal').classList.contains('hidden')) closeUiModal('donation-modal');
    else if(!document.getElementById('flightsim-modal').classList.contains('hidden')) closeUiModal('flightsim-modal');
    else if(!document.getElementById('packing-modal').classList.contains('hidden')) closeUiModal('packing-modal');
    else if(!document.getElementById('link-modal').classList.contains('hidden')) closeUiModal('link-modal');
    else if(!document.getElementById('map-modal').classList.contains('hidden')) closeUiModal('map-modal');
    else if(!document.getElementById('profile-modal').classList.contains('hidden')) closeProfileModal();
    else if(!document.getElementById('flight-setup').classList.contains('hidden')) closeUiModal('flight-setup');
    else if(!document.getElementById('care-modal').classList.contains('hidden')){ if(!document.getElementById('care-detail').classList.contains('hidden')) _careMenu(); else closeCare(); }
    else if(!document.getElementById('aeroinfo-modal').classList.contains('hidden')){ if(_ai.idx>=0) _aiShowList(); else closeAeroInfo(); }
    else if(!document.getElementById('kc-modal').classList.contains('hidden')){ const kb=document.querySelector('#kc-view:not(.hidden) .kc-back'); if(kb) kb.click(); else closeKnowledge(); }   // FASE 119; FASE 129: Esc vuelve un nivel
    else if(!document.getElementById('sm-modal').classList.contains('hidden')) closeUiModal('sm-modal');
    else if(!document.getElementById('cafe-modal').classList.contains('hidden')){ clearTimeout(_cafeTimer); closeUiModal('cafe-modal'); }
    else if(!document.getElementById('mate-modal').classList.contains('hidden')){ clearTimeout(_mateTimer); closeUiModal('mate-modal'); }
    else if(!document.getElementById('zone-panel').classList.contains('hidden')) closeZonePanel();
  });
  // Sonido de interfaz para todos los botones (si el sonido está activado)
  document.addEventListener('click',e=>{
    const b=e.target.closest&&e.target.closest('button');
    if(!b||b.disabled) return;
    if(['btn-checkin-hand','btn-cafe-sip','btn-mate-fill','btn-gate-scan'].includes(b.id)||b.classList.contains('kiosk-item')) return; // tienen su propio sonido
    playUiTone(b.classList.contains('btn-primary')?'confirm':'tap');
  },true);
}

// ─── FASE 38: CONSULTORIO DR. PEDRO DAGNINO ───────────────
// Un local más del hall, cerca de la entrada. Al acercarse: "Visitar el
// consultorio". La puerta se abre, se ve al doctor sentado en su escritorio
// (gira la cabeza hacia el visitante) y se ofrece escribir por WhatsApp a la
// Central de turnos. El enlace se abre solo si el usuario lo toca.
const CONSULTORIO_WHATSAPP='5491124769361'; // Central de turnos (formato internacional, sin +)
const CONSULTORIO_MSG='Hola, me comunico desde AeroCalma. Quisiera solicitar un turno con el Dr. Pedro Nicolas Dagnino.';
let officeDoor=null, officeDoorTarget=0, officeDoctor=null, _officeCloseT=0;

function buildConsultorio(){
  const g=new THREE.Group(); g.name='consultorioDagnino';
  // FASE 56: en la Sala de Embarque (pared izquierda, entre z=-10 y z=-4): es donde
  // la ansiedad anticipatoria suele ser mayor. Frente hacia el pasillo (+x).
  const OX=-17.4, OZ=-7, D=4.1, W=6, H=3.6;
  g.position.set(OX,0.09,OZ);
  const parts=new THREE.Group(); g.add(parts);     // piezas fijas (se fusionan)
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.7:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  const C=(rt,rb,h,col,px,py,pz,r)=>{ const o=new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,14),mkStd(col,r==null?0.6:r,0)); o.position.set(px,py+h/2,pz); o.castShadow=true; parts.add(o); return o; };

  // Envolvente: piso de madera, paredes cálidas, techo
  B(D,0.02,W,0x9a6f4c,D/2,0,0,0.55);
  B(0.2,H,W,0xece4d6,0.1,0,0);
  [-W/2,W/2].forEach(z=>B(D,H,0.2,0xe6ddcd,D/2,0,z));
  B(D,0.12,W,0xf4efe6,D/2,H,0);
  // Frente: paneles azul profundo a los lados de la puerta + dintel
  const DW=1.3;                                   // ancho de la puerta
  [[-W/2,-DW/2],[DW/2,W/2]].forEach(([a,b])=>B(0.16,H,b-a,0x1f3a56,D,0,(a+b)/2,0.5));
  B(0.16,H-2.35,DW,0x1f3a56,D,2.35,0,0.5);
  // Interior: alfombra, escritorio, sillón, sillas, biblioteca, planta, lámpara
  B(2.6,0.015,3.2,0x6f8f8a,2.0,0.02,0,0.95);                 // alfombra
  B(0.85,0.05,1.9,0x6b4630,1.65,0.74,0,0.45);                 // tapa del escritorio
  B(0.06,0.74,1.8,0x5a3a27,2.05,0,0,0.6);                     // frente del escritorio
  [-0.88,0.88].forEach(z=>B(0.8,0.74,0.06,0x5a3a27,1.65,0,z,0.6)); // laterales
  B(0.04,0.22,0.32,0x2b2d31,1.45,0.79,-0.45,0.35);            // monitor (lado del doctor)
  B(0.28,0.02,0.2,0x2b2d31,1.6,0.79,-0.45,0.35);
  C(0.05,0.07,0.02,0x2b2d31,1.5,0.79,0.55); C(0.012,0.012,0.36,0x2b2d31,1.5,0.81,0.55); // lámpara
  C(0.09,0.05,0.12,0xf2c879,1.58,1.12,0.55,0.4);
  B(0.22,0.03,0.3,0xf4f1ea,1.85,0.79,0.15,0.8);              // libreta
  // Sillón del doctor
  B(0.55,0.08,0.55,0x2f3b46,0.85,0.44,0,0.8); B(0.1,0.7,0.55,0x2f3b46,0.55,0.48,0,0.8);
  C(0.03,0.03,0.42,0x444a50,0.85,0.02,0);
  // Dos sillas para pacientes, frente al escritorio
  [-0.45,0.45].forEach(z=>{ B(0.48,0.06,0.48,0x7a9a8c,2.6,0.44,z,0.85); B(0.08,0.55,0.48,0x7a9a8c,2.86,0.5,z,0.85);
    [[-0.2,-0.2],[-0.2,0.2],[0.2,-0.2],[0.2,0.2]].forEach(([dx,dz])=>B(0.04,0.44,0.04,0x3a3a3a,2.6+dx,0,z+dz,0.5)); });
  // Biblioteca contra la pared del fondo
  B(0.35,2.3,1.4,0x6b4630,0.38,0,-2.1,0.7);
  [0.45,0.95,1.45,1.95].forEach((y,i)=>{ for(let k=0;k<6;k++) B(0.24,0.32+((k*7+i)%3)*0.04,0.13,[0x8a3b2e,0x2f5d7c,0xc8a35a,0x4a6b45,0x6a4c7a][(k+i)%5],0.42,y,-2.65+k*0.21,0.8); });
  // Planta en maceta
  C(0.22,0.17,0.45,0xd8cfc0,0.5,0,2.4,0.8);
  const leaf=new THREE.Mesh(new THREE.SphereGeometry(0.42,10,8),mkStd(0x4f8a55,0.85,0)); leaf.position.set(0.5,0.95,2.4); leaf.scale.set(1,1.3,1); leaf.castShadow=true; parts.add(leaf);
  // Diplomas en la pared del fondo
  const dip=tex(256,192,(ctx)=>{ ctx.fillStyle='#f8f3e6'; ctx.fillRect(0,0,256,192); ctx.strokeStyle='#b08d3a'; ctx.lineWidth=10; ctx.strokeRect(10,10,236,172); ctx.fillStyle='#4a3a20'; ctx.font='bold 22px Georgia'; ctx.textAlign='center'; ctx.fillText('DIPLOMA',128,70); ctx.font='14px Georgia'; ctx.fillText('Médico · Psiquiatría',128,104); ctx.fillStyle='#b08d3a'; ctx.beginPath(); ctx.arc(128,142,16,0,Math.PI*2); ctx.fill(); });
  dip.encoding=THREE.sRGBEncoding;
  [-0.55,0.55].forEach(z=>{ const m=new THREE.Mesh(new THREE.PlaneGeometry(0.62,0.46),new THREE.MeshStandardMaterial({map:dip,roughness:0.6})); m.position.set(0.21,1.85,z); m.rotation.y=Math.PI/2; g.add(m); });
  // Cartel del local (sobre el frente)
  const st=tex(1024,160,(ctx)=>{ ctx.fillStyle='#16324a'; ctx.fillRect(0,0,1024,160); ctx.fillStyle='#ffffff'; ctx.textAlign='center';
    ctx.font='bold 52px Georgia'; ctx.fillText('Consultorio Dr. Pedro Nicolas Dagnino',512,74,980); ctx.fillStyle='#8fd3f0'; ctx.font='32px Arial'; ctx.fillText('Médico especialista en Psiquiatría y Medicina Aeronáutica',512,128,980); });
  st.encoding=THREE.sRGBEncoding;
  const sign=new THREE.Mesh(new THREE.PlaneGeometry(5.4,0.84),new THREE.MeshStandardMaterial({map:st,emissive:0xffffff,emissiveMap:st,emissiveIntensity:0.45,roughness:0.6}));
  sign.position.set(D+0.165,H-0.55,0); sign.rotation.y=Math.PI/2; g.add(sign);
  // FASE 61: retroiluminación LED -- el cartel se separa de la pared y un halo
  // celeste-blanco se escapa por los bordes, como un letrero con LED detrás.
  const panel=new THREE.Mesh(new THREE.BoxGeometry(0.06,0.84,5.4),new THREE.MeshStandardMaterial({color:0x0f2436,roughness:0.5,metalness:0.3}));
  panel.position.set(D+0.13,H-0.55,0); g.add(panel);
  const halo=tex(640,170,(ctx)=>{ ctx.clearRect(0,0,640,170);
    ctx.shadowColor='rgba(255,255,255,1)'; ctx.fillStyle='rgba(255,255,255,1)';
    for(const b of [46,28,14]){ ctx.shadowBlur=b; ctx.fillRect(50,43,540,84); } });
  const haloM=new THREE.MeshBasicMaterial({map:halo,transparent:true,depthWrite:false,toneMapped:false});
  haloM.color.setRGB(0.4,1.5,2.4);           // >1: el bloom lo hace "brillar" como LED
  const hp=new THREE.Mesh(new THREE.PlaneGeometry(6.4,1.7),haloM);
  hp.position.set(D+0.09,H-0.55,0); hp.rotation.y=Math.PI/2; hp.renderOrder=2; g.add(hp);
  // Placa junto a la puerta
  const pl=tex(256,128,(ctx)=>{ ctx.fillStyle='#d9c48a'; ctx.fillRect(0,0,256,128); ctx.fillStyle='#3a2e14'; ctx.textAlign='center'; ctx.font='bold 24px Georgia'; ctx.fillText('Dr. Pedro Nicolas Dagnino',128,50,236); ctx.font='17px Georgia'; ctx.fillText('Psiquiatría y',128,82,236); ctx.fillText('Medicina Aeronáutica',128,104,236); });
  pl.encoding=THREE.sRGBEncoding;
  const plate=new THREE.Mesh(new THREE.PlaneGeometry(0.42,0.21),new THREE.MeshStandardMaterial({map:pl,roughness:0.35,metalness:0.4}));
  plate.position.set(D+0.09,1.5,1.0); plate.rotation.y=Math.PI/2; g.add(plate);

  // Puerta con bisagra (se abre hacia adentro)
  officeDoor=new THREE.Group(); officeDoor.position.set(D,0,-DW/2); g.add(officeDoor);
  const leafMat=mkStd(0x8a5a3b,0.55,0);
  const dl=new THREE.Mesh(new THREE.BoxGeometry(0.06,2.3,DW-0.04),leafMat); dl.position.set(0,1.15,DW/2); dl.castShadow=true; officeDoor.add(dl);
  const knob=new THREE.Mesh(new THREE.SphereGeometry(0.04,10,8),mkStd(0xd4b25a,0.25,0.8)); knob.position.set(0.06,1.05,DW-0.16); officeDoor.add(knob);

  // El doctor, sentado y de frente a la puerta
  // El doctor es Pedro Nicolas Dagnino: pelo corto canoso peinado hacia atrás, anteojos
  // rectangulares oscuros, barba corta canosa, saco azul marino, camisa blanca y estetoscopio.
  officeDoctor=buildCharacter({skin:0xedc4a4,hair:0x8f8b86,top:0x1f2a44,pants:0x232b3a,shoes:0x1a1a1a,role:'civilian',
    female:false,hairStyle:'swept',glasses:true,glassesStyle:'rect',stubble:0x6f6a66,doctorOutfit:true,seed:7});
  officeDoctor.position.set(0.85,-0.36,0); officeDoctor.rotation.y=Math.PI/2;
  officeDoctor.children.forEach(c=>{
    if(c.userData.isLeg){ c.rotation.x=-Math.PI/2; const j=c.children.find(o=>o.userData.isJoint); if(j) j.rotation.x=Math.PI/2; }  // sentado: muslos adelante, rodillas dobladas
    if(c.userData.isArm) c.rotation.x=-0.75;           // manos sobre el escritorio
  });
  g.add(officeDoctor);

  // Luz cálida interior
  const L=new THREE.PointLight(0xffe2bf,0.55,6.5); L.position.set(2.2,3.1,0); g.add(L);

  _optimizeCharacter(parts);
  _consultorioIdentity(g,D); // FASE 42: logo y foto institucional
  scene.add(g);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.4,2.6,W),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(D,1.3,0); g.add(hit);
  addInteractable({id:'consultorio',x:OX+D+1.4,z:OZ,radius:3.2,icon:'🩺',label:'Visitar el consultorio',
    root:g,onTrigger:openConsultorio});
}

function openConsultorio(){
  officeDoorTarget=-1.55;                            // abre la puerta
  setTimeout(()=>playVoice('consultorio'),500);       // FASE 45: saludo del doctor
  const a=document.getElementById('btn-office-whatsapp');
  if(a) a.href='https://wa.me/'+CONSULTORIO_WHATSAPP+'?text='+encodeURIComponent(CONSULTORIO_MSG);
  // Primero se ve la puerta abrirse y al doctor; después el panel
  uiModalOpen=true; releaseMovementKeys();
  setTimeout(()=>{ openUiModal('office-modal'); },1100);
  logInteraction('consultorio','visita');
}

function updateConsultorio(delta,t){
  if(!officeDoor) return;
  // Cierra sola cuando el visitante se aleja (y no hay panel abierto)
  if(officeDoorTarget!==0 && !uiModalOpen && (!activeInteractable||activeInteractable.id!=='consultorio')){
    _officeCloseT+=delta; if(_officeCloseT>3) officeDoorTarget=0;
  } else _officeCloseT=0;
  officeDoor.rotation.y+=(officeDoorTarget-officeDoor.rotation.y)*Math.min(1,delta*2.2);
  // El doctor respira y, con la puerta abierta, mira hacia el visitante
  if(officeDoctor){
    const hg=officeDoctor.userData.headGroup;
    officeDoctor.position.y=-0.36+Math.sin(t*1.1)*0.004;
    if(hg){
      let ty=0, tx=0.05;
      if(officeDoor.rotation.y<-0.4){
        const p=new THREE.Vector3(); officeDoctor.getWorldPosition(p);
        const ang=Math.atan2(camera.position.x-p.x,camera.position.z-p.z);
        ty=Math.max(-0.9,Math.min(0.9,_lerpAngle(0,ang-officeDoctor.rotation.y,1)));
        tx=-0.05;
      }
      hg.rotation.y+=(ty-hg.rotation.y)*Math.min(1,delta*2);
      hg.rotation.x+=(tx-hg.rotation.x)*Math.min(1,delta*2);
    }
  }
}

// ─── FASE 40: PAUSA DE CAFÉ Y AGUA PARA EL MATE ───────────
// AeroCafé: frente al local se puede "tomar un café" en tres sorbos lentos,
// cada uno con una consigna breve de relajación.
// Dispensers de agua caliente para el mate en varios puntos del hall.

function buildCafeSpot(){
  // Frente del local AeroCafé (buildCafe(-15.5,20): fachada en x≈-13.3)
  const g=new THREE.Group(); g.name='cafeSpot';
  const mk=_markerSprite('☕','Pausa de café','#b06a28');
  mk.position.set(-12.8,2.65,20); g.add(mk);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(2.4,3,8.5),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(-14.4,1.5,20); g.add(hit);
  scene.add(g);
  addInteractable({id:'cafe',x:-12.0,z:20,radius:3.0,icon:'☕',label:'Tomar un café',
    root:g,marker:mk,markerBaseY:2.65,onTrigger:openCafeModal});
}

const CAFE_SIPS=[
  'Primer sorbo. Sentí el calor de la taza entre las manos.',
  'Inhalá el aroma en 4 tiempos… y soltá el aire en 6.',
  'Último sorbo. Notá cómo bajan los hombros. No hay apuro.'
];
let _cafeSip=0, _cafeTimer=null;
function openCafeModal(){
  uiModalOpen=true;   // FASE 78: también se abre desde el kiosko
  _hidePildora('cafe-pildora');
  _cafeSip=0; clearTimeout(_cafeTimer);
  document.getElementById('cafe-cup').style.setProperty('--level','92%');
  document.getElementById('cafe-step').textContent='Sentate un momento. Lo tomamos en tres sorbos lentos.';
  const b=document.getElementById('btn-cafe-sip'); b.disabled=false; b.textContent='Tomar un sorbo'; b.classList.remove('hidden');
  document.getElementById('btn-cafe-done').classList.add('hidden');
  openUiModal('cafe-modal');
  playVoice('cafe');
}
function cafeSip(){
  const b=document.getElementById('btn-cafe-sip');
  if(_cafeSip>=CAFE_SIPS.length) return;
  document.getElementById('cafe-step').textContent=CAFE_SIPS[_cafeSip];
  _cafeSip++;
  document.getElementById('cafe-cup').style.setProperty('--level',Math.round(92*(1-_cafeSip/CAFE_SIPS.length))+'%');
  playUiTone(_cafeSip<CAFE_SIPS.length?'tap':'success');
  if(_cafeSip>=CAFE_SIPS.length){
    b.classList.add('hidden');
    _cafeTimer=setTimeout(()=>{
      document.getElementById('cafe-step').textContent='Listo. Te tomaste un momento para vos: eso también es parte del viaje.';
      document.getElementById('btn-cafe-done').classList.remove('hidden');
      if(!document.getElementById('cafe-modal').classList.contains('hidden')) playPildora('cafe-pildora');
    },2200);
    logInteraction('cafe','cafe');
  } else {
    // Pausa entre sorbos: marca un ritmo lento
    b.disabled=true; b.textContent='…';
    _cafeTimer=setTimeout(()=>{ b.disabled=false; b.textContent='Tomar otro sorbo'; },calmMode?3500:2600);
  }
}

// ── FASE 54: píldoras de salud mental con la voz del doctor ──
// Suenan al terminar el mate o el café (la persona eligió frenar y escuchar).
// Rotan: cada pausa reproduce la siguiente, también entre sesiones.
const SITE_URL='https://juegosconsultoriodagnino.netlify.app/';
const PILDORAS=[
  { key:'pildora-1', title:'Ansiedad: qué es y cómo bajarla', link:'Más en el sitio del consultorio', url:SITE_URL },
  { key:'pildora-2', title:'Ansiedad: los "¿y si…?"', link:'Más en el sitio del consultorio', url:SITE_URL },
  { key:'pildora-3', title:'Angustia: hacerle lugar', link:'Más en el sitio del consultorio', url:SITE_URL },
  { key:'pildora-4', title:'Depresión: reconocerla', link:'Psicoeducación en el sitio', url:SITE_URL },
  { key:'pildora-5', title:'Pequeños pasos y pedir ayuda', link:'Escribir a la Central de Turnos', wa:true }
];
function _nextPildora(){
  let i=0; try{ i=parseInt(localStorage.getItem('aerocalma_pildora')||'0',10)||0; }catch(e){}
  const p=PILDORAS[i%PILDORAS.length];
  try{ localStorage.setItem('aerocalma_pildora',String((i+1)%PILDORAS.length)); }catch(e){}
  return p;
}
function _hidePildora(id){ const el=document.getElementById(id); if(el) el.classList.add('hidden'); }
function playPildora(id){
  const el=document.getElementById(id); if(!el) return;
  const p=_nextPildora();
  el.querySelector('.pl-title').textContent=p.title;
  const a=el.querySelector('.pl-link');
  a.textContent=p.link+' ↗';
  a.href=p.wa?'https://wa.me/'+CONSULTORIO_WHATSAPP+'?text='+encodeURIComponent(CONSULTORIO_MSG):p.url;
  const stop=el.querySelector('.pl-stop'); stop.classList.remove('hidden'); stop.textContent='⏹ Detener';
  stop.onclick=()=>{ stopSpeech(); stop.classList.add('hidden'); };
  el.classList.remove('hidden');
  playVoice(p.key);
  logInteraction('pildora',p.key);
}

// ── Dispensers de agua caliente para el mate ────────────────
function _buildMateDispenser(x,z,face){
  const g=new THREE.Group(); g.name='mateDispenser';
  g.position.set(x,0.09,z); g.rotation.y=face*Math.PI/2;   // el frente (+z local) mira al pasillo
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.4:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  B(0.56,0.08,0.46,0x5c6368,0,0,0,0.5,0.3);                 // base
  B(0.5,1.38,0.4,0xc9d0d6,0,0.08,0,0.32,0.65);              // cuerpo de acero
  B(0.52,0.1,0.42,0x8f979e,0,1.46,0,0.35,0.7);              // tapa
  B(0.4,0.03,0.2,0x8f979e,0,0.62,0.24,0.4,0.6);             // bandeja de goteo
  B(0.34,0.5,0.02,0x2a2f35,0,0.92,0.205,0.5,0.1);           // panel frontal
  const tap=new THREE.Mesh(new THREE.CylinderGeometry(0.025,0.025,0.12,10),mkStd(0x2a2f35,0.4,0.3));
  tap.position.set(0,0.76,0.25); tap.rotation.x=Math.PI/2; parts.add(tap);
  const lever=new THREE.Mesh(new THREE.BoxGeometry(0.05,0.07,0.05),mkStd(0xc0392b,0.5,0)); lever.position.set(0,0.83,0.29); parts.add(lever);
  // Termo y mate apoyados al costado
  const th=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.045,0.3,12),mkStd(0x3d6b4f,0.45,0.2)); th.position.set(0.36,0.23,0.08); parts.add(th);
  const mate=new THREE.Mesh(new THREE.SphereGeometry(0.06,10,8),mkStd(0x8a5a2b,0.7,0)); mate.scale.set(1,1.1,1); mate.position.set(0.36,0.14,-0.08); parts.add(mate);
  B(0.26,0.07,0.32,0x5c6368,0.36,0,0,0.5,0.3);              // repisa lateral baja
  _optimizeCharacter(parts);
  // Pantallita de temperatura (con brillo propio)
  const dt=tex(128,64,(ctx)=>{ ctx.fillStyle='#120606'; ctx.fillRect(0,0,128,64); ctx.fillStyle='#ff6a3d'; ctx.font='bold 34px monospace'; ctx.textAlign='center'; ctx.fillText('78°C',64,44); });
  dt.encoding=THREE.sRGBEncoding;
  const disp=new THREE.Mesh(new THREE.PlaneGeometry(0.22,0.11),new THREE.MeshStandardMaterial({map:dt,emissive:0xffffff,emissiveMap:dt,emissiveIntensity:0.9}));
  disp.position.set(0,1.12,0.217); g.add(disp);
  // Cartel
  const st=tex(256,96,(ctx)=>{ ctx.fillStyle='#1d4a3a'; ctx.fillRect(0,0,256,96); ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 26px Arial'; ctx.fillText('AGUA CALIENTE',128,40); ctx.fillStyle='#bfe9d4'; ctx.font='22px Arial'; ctx.fillText('para el mate',128,74); });
  st.encoding=THREE.sRGBEncoding;
  const sg=new THREE.Mesh(new THREE.PlaneGeometry(0.5,0.19),new THREE.MeshStandardMaterial({map:st,roughness:0.6}));
  sg.position.set(0,1.32,0.206); g.add(sg);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.9,1.6,0.8),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(0,0.8,0); g.add(hit);
  const mk=_markerSprite('♨️','Agua para el mate','#2f9e74');
  mk.position.set(0,2.1,0.1); mk.scale.multiplyScalar(0.8); g.add(mk);
  scene.add(g);
  addInteractable({id:'mate',x:x+face*1.0,z,radius:2.2,icon:'♨️',label:'Cargar agua para el mate',
    root:g,marker:mk,markerBaseY:2.1,onTrigger:openMateModal});
}

function buildMateDispensers(){
  scene.updateMatrixWorld(true);
  // Uno por tramo del hall: check-in, seguridad, sala de espera, embarque
  const bands=[[34,30,38],[14,12,16,18],[-4,-2,-6,0,1,-1],[-16,-18,-14]];   // FASE 109: más lugares en la sala (el puesto de revistas ocupa uno)   // FASE 70: el último, antes del ventanal
  let n=0;
  bands.forEach(zs=>{
    for(const z of zs){
      const sides=(n%2===0)?[1,-1]:[-1,1];          // alterna lados del hall
      let placed=false;
      for(const sd of sides){
        for(const ax of [11.5,10.5,12.5]){
          const x=sd*ax;
          if(sd<0&&z>-11&&z<-3) continue;            // FASE 61: frente del consultorio, despejado
          if(sd>0&&Math.abs(z+6)<2.6) continue;      // FASE 109: frente del puesto de revistas (13,-6), despejado
          if(_floorIsFree(x,z,0.7)&&_floorIsFree(x-sd*1.0,z,0.4)){
            _buildMateDispenser(x,z,-sd); placed=true; n++; break;
          }
        }
        if(placed) break;
      }
      if(placed) break;
    }
  });
  return n;
}

let _mateTimer=null;
function openMateModal(){
  _hidePildora('mate-pildora');
  clearTimeout(_mateTimer);
  document.getElementById('mate-termo').style.setProperty('--level','8%');
  document.getElementById('mate-step').textContent='Agua a 75–80 °C: caliente, pero sin hervir, para no quemar la yerba.';
  const b=document.getElementById('btn-mate-fill'); b.disabled=false; b.classList.remove('hidden');
  document.getElementById('mate-tip').classList.add('hidden');
  document.getElementById('btn-mate-done').classList.add('hidden');
  openUiModal('mate-modal');
}
function fillMate(){
  const b=document.getElementById('btn-mate-fill'); b.disabled=true;
  document.getElementById('mate-step').textContent='Cargando el termo…';
  document.getElementById('mate-termo').style.setProperty('--level','92%');
  playUiTone('tap');
  _mateTimer=setTimeout(()=>{
    b.classList.add('hidden');
    document.getElementById('mate-step').textContent='Listo. Cebá despacio: el calor entre las manos y el ritual de cebar ayudan a bajar el ritmo.';
    document.getElementById('mate-tip').classList.remove('hidden');
    document.getElementById('btn-mate-done').classList.remove('hidden');
    playUiTone('success');
    logInteraction('mate','agua');
    setTimeout(()=>{ if(!document.getElementById('mate-modal').classList.contains('hidden')) playPildora('mate-pildora'); },900);
  },2600);
}

// ─── FASE 42: IDENTIDAD, RESEÑAS Y APORTE VOLUNTARIO ──────
const DOCTOR_PHOTO='assets/dr-dagnino.jpg';   // foto institucional del Dr. Dagnino
const MP_ALIAS='dr.peter.mp';                  // alias de Mercado Pago para aportes
const REVIEWS_KEY='aerocalma_reviews';

// Logo circular "Consultorio" (mismo diseño que el de la Central de turnos),
// dibujado por código para que se vea nítido a cualquier tamaño.
function drawConsultorioLogo(size){
  const c=document.createElement('canvas'); c.width=c.height=size;
  const x=c.getContext('2d'), R=size/2, k=size/1024;
  x.fillStyle='#ffffff'; x.beginPath(); x.arc(R,R,R-2,0,Math.PI*2); x.fill();
  const g=x.createLinearGradient(0,0,0,size); g.addColorStop(0,'#3f6a9e'); g.addColorStop(1,'#4a4370');
  x.strokeStyle=g; x.lineWidth=34*k; x.beginPath(); x.arc(R,R,R-20*k,0,Math.PI*2); x.stroke();
  // Texto en arco
  const arc=(text,radius,center,top,font)=>{
    x.save(); x.translate(R,R); x.font=font; x.fillStyle='#93b6da'; x.textAlign='center'; x.textBaseline='middle';
    const chars=[...text]; const widths=chars.map(ch=>x.measureText(ch).width+6*k);
    const total=widths.reduce((a,b)=>a+b,0); let a=center-(top?1:-1)*total/radius/2;
    chars.forEach((ch,i)=>{ const step=widths[i]/radius; a+=(top?1:-1)*step/2;
      x.save(); x.rotate(a); x.translate(0,(top?-1:1)*radius); x.fillText(ch,0,0); x.restore();
      a+=(top?1:-1)*step/2; });
    x.restore();
  };
  arc('DR. DAGNINO',R-118*k,0,true,`600 ${112*k}px Georgia,serif`);
  arc('MÉDICO PSIQUIATRA',R-110*k,0,false,`600 ${78*k}px Georgia,serif`);
  x.fillStyle='#93b6da'; x.fillRect(100*k,R-6*k,80*k,10*k); x.fillRect(size-180*k,R-6*k,80*k,10*k);
  x.fillStyle='#365d8a'; x.textAlign='center'; x.textBaseline='middle';
  let fs=150*k; do{ x.font=`700 ${fs}px "Arial Narrow","Roboto Condensed",Arial,sans-serif`; fs-=4*k; }while(x.measureText('CONSULTORIO').width>560*k);
  x.fillText('CONSULTORIO',R,R-4*k);
  return c;
}

// Logo volumétrico (disco con relieve) y cuadro con la foto, en el frente
// del consultorio. Se llama desde buildConsultorio().
function _consultorioIdentity(g,D){
  // Logo: disco con canto, la cara frontal lleva el logo
  const logoTex=new THREE.CanvasTexture(drawConsultorioLogo(1024)); logoTex.encoding=THREE.sRGBEncoding;
  logoTex.anisotropy=renderer.capabilities.getMaxAnisotropy();
  const disc=new THREE.Mesh(new THREE.CylinderGeometry(0.46,0.46,0.07,48),mkStd(0x3f5f8f,0.35,0.3));
  disc.rotation.z=Math.PI/2; disc.position.set(D+0.115,1.95,1.95); disc.castShadow=true; g.add(disc);
  const face=new THREE.Mesh(new THREE.CircleGeometry(0.44,48),new THREE.MeshBasicMaterial({map:logoTex,toneMapped:false}) /* colores fieles al logo (sin lavado de ACES) */);
  face.position.set(D+0.152,1.95,1.95); face.rotation.y=Math.PI/2; g.add(face);
  // Cuadro institucional con la foto (marco oscuro con filete dorado)
  const fr=new THREE.Mesh(new THREE.BoxGeometry(0.06,1.12,0.8),mkStd(0x1d2633,0.4,0.2)); fr.position.set(D+0.11,1.75,-1.85); g.add(fr);
  const fil=new THREE.Mesh(new THREE.BoxGeometry(0.065,1.02,0.7),mkStd(0xc8a35a,0.3,0.7)); fil.position.set(D+0.115,1.75,-1.85); g.add(fil);
  const photoMat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:0.55});
  new THREE.TextureLoader().load(DOCTOR_PHOTO,t=>{ t.encoding=THREE.sRGBEncoding; t.anisotropy=renderer.capabilities.getMaxAnisotropy(); photoMat.map=t; photoMat.needsUpdate=true; });
  const ph=new THREE.Mesh(new THREE.PlaneGeometry(0.62,0.93),photoMat); ph.position.set(D+0.15,1.78,-1.85); ph.rotation.y=Math.PI/2; g.add(ph);
  // Rótulo bajo la foto
  const lt=tex(512,96,(ctx)=>{ ctx.fillStyle='#1d2633'; ctx.fillRect(0,0,512,96); ctx.fillStyle='#e9d9a6'; ctx.textAlign='center'; ctx.font='bold 34px Georgia'; ctx.fillText('Dr. Pedro Nicolas Dagnino',256,44,490); ctx.fillStyle='#c9d6e6'; ctx.font='20px Georgia'; ctx.fillText('Médico especialista en Psiquiatría y Medicina Aeronáutica',256,80,496); });
  lt.encoding=THREE.sRGBEncoding;
  const lb=new THREE.Mesh(new THREE.PlaneGeometry(0.8,0.15),new THREE.MeshStandardMaterial({map:lt,roughness:0.5}));
  lb.position.set(D+0.15,1.1,-1.85); lb.rotation.y=Math.PI/2; g.add(lb);
}

// ── Mural de reseñas ─────────────────────────────────────────
let reviewsTexture=null;
function loadReviews(){ try{ const r=JSON.parse(localStorage.getItem(REVIEWS_KEY)); return Array.isArray(r)?r:[]; }catch(e){ return []; } }
function saveReviews(list){ try{ localStorage.setItem(REVIEWS_KEY,JSON.stringify(list.slice(-50))); }catch(e){} }
function _wrapLines(ctx,text,maxW,maxLines){
  const words=String(text).split(/\s+/); const lines=[]; let cur='';
  for(const w of words){ const t=cur?cur+' '+w:w; if(ctx.measureText(t).width>maxW&&cur){ lines.push(cur); cur=w; if(lines.length===maxLines) break; } else cur=t; }
  if(lines.length<maxLines&&cur) lines.push(cur);
  if(lines.length===maxLines&&words.join(' ').length>lines.join(' ').length) lines[maxLines-1]=lines[maxLines-1].replace(/.{0,2}$/,'…');
  return lines;
}
function drawReviewsMural(canvas){
  const x=canvas.getContext('2d'), W=canvas.width, H=canvas.height;
  const bg=x.createLinearGradient(0,0,0,H); bg.addColorStop(0,'#13304a'); bg.addColorStop(1,'#0d2236');
  x.fillStyle=bg; x.fillRect(0,0,W,H);
  x.fillStyle='#8fd3f0'; x.font='600 30px Arial'; x.textAlign='left'; x.fillText('MURAL DE RESEÑAS',48,62);
  x.fillStyle='#ffffff'; x.font='bold 46px Georgia'; x.fillText('Lo que cuentan quienes ya recorrieron AeroCalma',48,120);
  const list=loadReviews().slice(-3).reverse();
  if(!list.length){
    x.fillStyle='rgba(255,255,255,0.85)'; x.font='36px Georgia'; x.fillText('Todavía no hay reseñas en este dispositivo.',48,250);
    x.fillStyle='#9ef0cf'; x.font='600 34px Arial'; x.fillText('Acercate y dejá la tuya: tu experiencia puede ayudar a otra persona.',48,310);
  } else {
    const cw=(W-48*2-24*2)/3;
    list.forEach((r,i)=>{
      const cx=48+i*(cw+24), cy=160, ch=H-210;
      x.fillStyle='rgba(255,255,255,0.08)'; x.fillRect(cx,cy,cw,ch);
      x.fillStyle='#4ecdc4'; x.font='bold 60px Georgia'; x.fillText('“',cx+20,cy+66);
      x.fillStyle='#ffffff'; x.font='28px Georgia';
      _wrapLines(x,r.text,cw-44,7).forEach((l,k)=>x.fillText(l,cx+22,cy+100+k*38));
      x.fillStyle='#8fd3f0'; x.font='600 26px Arial'; x.fillText('— '+r.name,cx+22,cy+ch-28);
    });
  }
  x.fillStyle='rgba(255,255,255,0.45)'; x.font='22px Arial'; x.fillText('Las reseñas se guardan solo en este dispositivo.',48,H-22);
}
function buildReviewsMural(){
  scene.updateMatrixWorld(true);
  const spots=[{x:16.4,z:36},{x:-16.4,z:30},{x:16.4,z:16.5}];
  const spot=spots.find(p=>_floorIsFree(p.x-0.6,p.z,0.4)&&_floorIsFree(p.x-0.6,p.z-1.6,0.3)&&_floorIsFree(p.x-0.6,p.z+1.6,0.3))||spots[0];
  const face=spot.x>0?-1:1;
  const g=new THREE.Group(); g.name='reviewsMural';
  g.position.set(spot.x,0.09,spot.z); g.rotation.y=face*Math.PI/2;   // frente (+z local) hacia el pasillo
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.5:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  B(4.1,2.6,0.16,0x23384d,0,0.35,0,0.45,0.2);             // marco/panel
  [-1.7,1.7].forEach(px=>B(0.14,0.35,0.3,0x3a4a5a,px,0,0,0.5,0.3)); // patas
  B(1.3,0.08,0.4,0xd9dee4,0,1.05,0.28,0.4,0.1);            // repisa
  B(0.1,1.05,0.1,0x3a4a5a,0,0,0.28,0.5,0.3);
  _optimizeCharacter(parts);
  const cv=document.createElement('canvas'); cv.width=1600; cv.height=880; drawReviewsMural(cv);
  reviewsTexture=new THREE.CanvasTexture(cv); reviewsTexture.encoding=THREE.sRGBEncoding; reviewsTexture.anisotropy=renderer.capabilities.getMaxAnisotropy();
  const screen=new THREE.Mesh(new THREE.PlaneGeometry(3.9,2.14),new THREE.MeshStandardMaterial({map:reviewsTexture,emissive:0xffffff,emissiveMap:reviewsTexture,emissiveIntensity:0.55,roughness:0.5}));
  screen.position.set(0,1.67,0.085); g.add(screen);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(4.2,2.8,0.8),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1.5,0.2); g.add(hit);
  const mk=_markerSprite('💬','Dejá tu reseña','#4ecdc4'); mk.position.set(0,3.45,0.3); g.add(mk);
  scene.add(g);
  addInteractable({id:'reviews',x:spot.x+face*2.4,z:spot.z,radius:3.0,icon:'💬',label:'Leer y dejar reseñas',
    root:g,marker:mk,markerBaseY:3.45,onTrigger:openReviewsModal});
}
function _escapeHTML(s){ return String(s).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
function renderReviewsList(){
  const el=document.getElementById('reviews-list'); if(!el) return;
  const list=loadReviews().slice().reverse();
  el.innerHTML=list.length
    ? list.map(r=>`<li><p>“${_escapeHTML(r.text)}”</p><span>— ${_escapeHTML(r.name)} · ${_escapeHTML(r.date||'')}</span></li>`).join('')
    : '<li class="empty">Todavía no hay reseñas en este dispositivo. ¡Podés ser la primera persona!</li>';
}
function openReviewsModal(){
  renderReviewsList();
  document.getElementById('review-feedback').classList.add('hidden');
  openUiModal('reviews-modal');
}
function submitReview(e){
  e.preventDefault();
  const name=document.getElementById('review-name').value.trim().slice(0,40)||'Anónimo';
  const text=document.getElementById('review-text').value.trim().slice(0,280);
  const fb=document.getElementById('review-feedback');
  if(text.length<3){ fb.textContent='Escribí un comentario breve antes de enviar.'; fb.className='review-feedback warn'; return; }
  const list=loadReviews();
  list.push({name,text,date:new Date().toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'})});
  saveReviews(list);
  document.getElementById('review-text').value='';
  fb.textContent='¡Gracias! Tu reseña ya aparece en el mural.'; fb.className='review-feedback ok';
  renderReviewsList();
  if(reviewsTexture){ drawReviewsMural(reviewsTexture.image); reviewsTexture.needsUpdate=true; }
  playUiTone('success');
  logInteraction('reseña','enviada');
}

// ── Tótem de aporte voluntario (Mercado Pago) ───────────────
function buildDonationTotem(){
  if(window.AERO_PLAY_APP) return;   // FASE 137: sin aporte dentro de la app de Google Play
  // FASE 56: en la sala de equipajes, al lado de la puerta de salida: es el
  // final del recorrido, cuando la persona ya vivió lo que AeroCalma ofrece.
  const spot={x:18.4,z:HALL.z1+1.1};
  const g=new THREE.Group(); g.name='donationTotem';
  g.position.set(spot.x,0.07,spot.z); g.rotation.y=0;   // mira hacia la sala (+z)
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.4:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  B(0.8,0.06,0.5,0x5c6368,0,0,0,0.5,0.3);                 // base
  B(0.66,1.9,0.24,0xf4f7fa,0,0.06,0,0.35,0.05);           // cuerpo
  B(0.68,0.12,0.26,0x009ee3,0,1.96,0,0.4,0.1);            // remate celeste
  B(0.68,0.05,0.26,0x009ee3,0,0.5,0,0.4,0.1);             // franja
  _optimizeCharacter(parts);
  const st=tex(320,640,(ctx)=>{
    ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,320,640);
    ctx.fillStyle='#009ee3'; ctx.fillRect(0,0,320,120);
    ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 34px Arial'; ctx.fillText('APORTE',160,56); ctx.fillText('VOLUNTARIO',160,98);
    ctx.fillStyle='#e8f6fd'; ctx.beginPath(); ctx.arc(160,250,86,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='#009ee3'; ctx.beginPath(); ctx.moveTo(160,300); ctx.bezierCurveTo(90,250,110,190,160,222); ctx.bezierCurveTo(210,190,230,250,160,300); ctx.fill();
    ctx.fillStyle='#1a2e42'; ctx.font='bold 30px Arial'; ctx.fillText('Soporte del',160,392); ctx.fillText('proyecto',160,430);
    ctx.fillStyle='#607d9b'; ctx.font='24px Arial'; ctx.fillText('Ayudá a que AeroCalma',160,486); ctx.fillText('siga siendo gratuito',160,518);
    ctx.fillStyle='#009ee3'; ctx.font='bold 24px Arial'; ctx.fillText('Mercado Pago',160,590);
  });
  st.encoding=THREE.sRGBEncoding;
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(0.6,1.2),new THREE.MeshStandardMaterial({map:st,emissive:0xffffff,emissiveMap:st,emissiveIntensity:0.35,roughness:0.5}));
  scr.position.set(0,1.28,0.125); g.add(scr);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.9,2.1,0.6),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1.05,0); g.add(hit);
  const mk=_markerSprite('💙','Aporte voluntario','#009ee3'); mk.position.set(0,2.65,0.1); mk.scale.multiplyScalar(0.85); g.add(mk);
  scene.add(g);
  addInteractable({id:'donation',x:spot.x,z:spot.z+1.3,radius:2.4,icon:'💙',label:'Aporte voluntario',
    root:g,marker:mk,markerBaseY:2.65,onTrigger:openDonationModal});
}

// ─── FASE 64: TÓTEM "PROBÁ UN SIMULADOR DE VUELO" ───────────
// En el hall: invita a volar un Cessna 172 sobre la Ciudad de Buenos Aires en
// GeoFS (simulador gratuito en el navegador). Se abre en otra pestaña.
const FLIGHTSIM_URL='https://www.geo-fs.com/geofs.php?v=3.82&aircraft=2&lat=-34.56384&lon=-58.4075&alt=0&heading=313';
function buildFlightSimTotem(){
  scene.updateMatrixWorld(true);
  const spots=[{x:13.6,z:33},{x:13.6,z:40},{x:-13.6,z:46.5},{x:13.6,z:27}];
  const spot=spots.find(p=>_floorIsFree(p.x,p.z,0.6)&&_floorIsFree(p.x+(p.x<0?1:-1)*1.2,p.z,0.4))||spots[0];
  const face=spot.x<0?1:-1;
  const g=new THREE.Group(); g.name='flightSimTotem';
  g.position.set(spot.x,0.09,spot.z); g.rotation.y=face*Math.PI/2;
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.4:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  B(0.86,0.06,0.52,0x4a5058,0,0,0,0.5,0.3);              // base
  B(0.7,1.9,0.24,0x1d2a3a,0,0.06,0,0.4,0.1);             // cuerpo azul noche
  B(0.72,0.12,0.26,0xf2c230,0,1.96,0,0.4,0.1);           // remate amarillo
  B(0.72,0.05,0.26,0xf2c230,0,0.5,0,0.4,0.1);            // franja
  _optimizeCharacter(parts);
  const st=tex(320,640,(ctx)=>{
    const gr=ctx.createLinearGradient(0,0,0,640); gr.addColorStop(0,'#2f78c8'); gr.addColorStop(0.55,'#9fd0f2'); gr.addColorStop(1,'#e9f4fb');
    ctx.fillStyle=gr; ctx.fillRect(0,0,320,640);
    ctx.fillStyle='#f2c230'; ctx.fillRect(0,0,320,104);
    ctx.fillStyle='#14202c'; ctx.textAlign='center'; ctx.font='bold 30px Arial'; ctx.fillText('SIMULADOR',160,46); ctx.fillText('DE VUELO',160,84);
    // Avioneta de ala alta (silueta propia)
    ctx.save(); ctx.translate(160,228); ctx.fillStyle='#ffffff'; ctx.strokeStyle='#14202c'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.ellipse(0,0,92,15,0,0,Math.PI*2); ctx.fill(); ctx.stroke();                 // fuselaje
    ctx.fillRect(-120,-30,240,12); ctx.strokeRect(-120,-30,240,12);                                  // ala alta
    ctx.beginPath(); ctx.moveTo(70,-4); ctx.lineTo(96,-40); ctx.lineTo(108,-40); ctx.lineTo(96,2); ctx.closePath(); ctx.fill(); ctx.stroke(); // deriva
    ctx.fillStyle='#2f78c8'; ctx.fillRect(-60,-8,26,9); ctx.fillRect(-28,-8,26,9);                   // ventanillas
    ctx.fillStyle='#c62828'; ctx.fillRect(-92,4,184,4);                                              // franja
    ctx.fillStyle='#14202c'; ctx.fillRect(-100,-12,6,24);                                            // hélice
    ctx.restore();
    // Skyline porteño simple con el Obelisco
    ctx.fillStyle='#5d7891'; [[20,470,40,90],[64,500,30,60],[100,450,36,110],[200,480,34,80],[240,440,40,120],[284,495,30,65]].forEach(([x,y,w,h])=>ctx.fillRect(x,y,w,h));
    ctx.fillStyle='#e9eef2'; ctx.beginPath(); ctx.moveTo(160,360); ctx.lineTo(172,388); ctx.lineTo(176,560); ctx.lineTo(144,560); ctx.lineTo(148,388); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#3d566e'; ctx.fillRect(0,560,320,80);
    ctx.fillStyle='#ffffff'; ctx.font='bold 25px Arial'; ctx.fillText('Cessna 172',160,598); ctx.font='20px Arial'; ctx.fillText('sobre Buenos Aires',160,628);
    ctx.fillStyle='#14202c'; ctx.font='bold 22px Arial'; ctx.fillText('¡Probalo vos!',160,330);
  });
  st.encoding=THREE.sRGBEncoding;
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(0.62,1.24),new THREE.MeshStandardMaterial({map:st,emissive:0xffffff,emissiveMap:st,emissiveIntensity:0.35,roughness:0.5}));
  scr.position.set(0,1.28,0.125); g.add(scr);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.9,2.1,0.6),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1.05,0); g.add(hit);
  const mk=_markerSprite('🛩️','Simulador de vuelo','#f2c230'); mk.position.set(0,2.65,0.1); mk.scale.multiplyScalar(0.85); g.add(mk);
  scene.add(g);
  addInteractable({id:'flightsim',x:spot.x+face*1.3,z:spot.z,radius:2.4,icon:'🛩️',label:'Probar un simulador de vuelo',
    root:g,marker:mk,markerBaseY:2.65,onTrigger:openFlightSimModal});
}




// ─── FASE 70: LADO AIRE ─────────────────────────────────────
// La terminal termina en un ventanal de pared a pared en la puerta A7: el único
// paso es la puerta, que lleva a la manga. Del otro lado el hall ya no sigue:
// la plataforma está 3 m más abajo (como en los aeropuertos reales, donde se
// embarca desde el piso superior), con el avión completo por fuera (panza,
// alas, motores, cola y tren de aterrizaje) y equipos de handling trabajando.
const AIRSIDE={cutZ:GATE.z-0.15, ap:-3.0, x0:-45, x1:45, z1:-98};
let _air=null;
// Quita del hall todo lo que quedaba del otro lado del ventanal y recorta lo largo
function _airsideCut(){
  const A=AIRSIDE, C=A.cutZ, bb=new THREE.Box3(), sz=new THREE.Vector3(), ctr=new THREE.Vector3();
  const drop=[], cut=[];
  scene.updateMatrixWorld(true);
  scene.children.forEach(o=>{
    if(!(o.isMesh||o.isGroup)||o.isInstancedMesh) return;
    if(o.userData.arr||o.name==='jetway') return;
    bb.setFromObject(o); if(bb.isEmpty()) return;
    bb.getSize(sz); bb.getCenter(ctr);
    if(bb.max.z<=C+0.02){
      if(bb.min.z<A.z1-1||bb.min.x<A.x0-1||bb.max.x>A.x1+1) return;            // pista lejana, piezas enormes
      if(Math.abs(ctr.x)<=3.2&&sz.x<=6.5&&ctr.z>-63.5&&ctr.z<-25.5&&bb.max.y<3.7&&bb.min.y>-2.2) return;   // avión: fuselaje, nariz y cabina
      drop.push(o);
    } else if(bb.min.z<C-0.5&&sz.z>25&&sz.x<60&&o.isMesh&&Math.abs(ctr.x)<=21){   // (el cielo y el suelo no)
      cut.push(o);
    }
  });
  drop.forEach(o=>{ o.parent.remove(o); _staticProps.delete(o); });
  const e=o=>o.matrixWorld.elements;
  cut.forEach(o=>{
    bb.setFromObject(o); const oldC=(bb.min.z+bb.max.z)/2, f=(bb.max.z-C)/(bb.max.z-bb.min.z);
    const m=e(o); const dz=[Math.abs(m[2]),Math.abs(m[6]),Math.abs(m[10])];
    const k=dz.indexOf(Math.max(...dz));
    if(k===0) o.scale.x*=f; else if(k===1) o.scale.y*=f; else o.scale.z*=f;
    o.position.z+=((C+bb.max.z)/2-oldC);
    o.updateMatrixWorld(true);
  });
  return {dropped:drop.length,cut:cut.length};
}
// ¿Se puede estar acá? Del ventanal hacia el avión: solo manga, fuelle y cabina
function _airsideOK(x,z){
  const A=AIRSIDE;
  if(z>=A.cutZ+0.05) return true;
  for(let i=0;i<JETWAY.length-1;i++){
    const [ax,az]=JETWAY[i], [bx,bz]=JETWAY[i+1], vx=bx-ax, vz=bz-az, L2=vx*vx+vz*vz;
    const t=Math.max(0,Math.min(1,((x-ax)*vx+(z-az)*vz)/L2));
    if(Math.hypot(x-(ax+vx*t),z-(az+vz*t))<0.78) return true;
  }
  if(x>-2.95&&x<-2.0&&z<PLANE_DOOR.z0-0.1&&z>PLANE_DOOR.z1+0.1) return true;        // fuelle y puerta
  if(Math.abs(x)<2.05&&z<CABIN.zFront+3.2&&z>CABIN.zRear+0.3) return true;          // cabina y cockpit
  return false;
}
function _clampAirside(pos,px,pz){
  if(_airsideOK(pos.x,pos.z)) return;
  if(_airsideOK(px,pos.z)){ pos.x=px; return; }
  if(_airsideOK(pos.x,pz)){ pos.z=pz; return; }
  if(_airsideOK(px,pz)){ pos.x=px; pos.z=pz; }
}

// ─── FASE 99: LIBREA PROPIA "AERO CALMA AIRLINES" · LV-PND ──────────
// Aerolínea ficticia (sin marcas reales). Calcomanías finas pegadas por fuera
// del fuselaje: no tocan el forro interior de la cabina, que es la misma pieza.
// Una textura por lado para que el texto se lea bien de los dos costados.
const AC_LIVERY={name:'AERO CALMA AIRLINES', reg:'LV-PND', navy:'#16324a', teal:'#4ecdc4', z0:-29.6, z1:-60.6, phA:-10, phB:44};
function _acEmblemTex(){
  return _ckTex(256,256,(c)=>{ const C=128;
    c.fillStyle='#ffffff'; c.beginPath(); c.arc(C,C,118,0,Math.PI*2); c.fill();
    c.fillStyle=AC_LIVERY.navy; c.beginPath(); c.arc(C,C,104,0,Math.PI*2); c.fill();
    // Ola calma (turquesa) en la mitad de abajo
    c.strokeStyle=AC_LIVERY.teal; c.lineWidth=14; c.lineCap='round';
    c.beginPath(); c.moveTo(52,168); c.bezierCurveTo(92,138,120,198,160,168); c.bezierCurveTo(182,152,196,156,206,162); c.stroke();
    // Avioncito blanco subiendo suave (apunta a la izquierda = hacia la nariz)
    c.fillStyle='#ffffff'; c.save(); c.translate(C,104); c.rotate(0.22); c.beginPath();
    c.moveTo(-70,0); c.quadraticCurveTo(-62,-9,-46,-9); c.lineTo(52,-7); c.lineTo(68,-30); c.lineTo(78,-30); c.lineTo(72,-4); c.lineTo(74,4); c.lineTo(-46,9); c.quadraticCurveTo(-62,9,-70,0); c.fill();
    c.beginPath(); c.moveTo(-6,-4); c.lineTo(26,-52); c.lineTo(40,-52); c.lineTo(22,-2); c.fill();
    c.beginPath(); c.moveTo(-6,4); c.lineTo(20,40); c.lineTo(32,40); c.lineTo(20,4); c.fill(); c.restore(); });
}
// Una franja curva del fuselaje (de phA° a phB° sobre la horizontal) a radio r.
// UV: u avanza en el sentido de lectura de cada lado, v de abajo hacia arriba.
function _acDecalGeo(side,r,cx,cy){
  const L=AC_LIVERY, nz=64, np=12, pos=[], uv=[], idx=[];
  for(let j=0;j<=np;j++){ const ph=THREE.MathUtils.degToRad(L.phA+(L.phB-L.phA)*j/np);
    for(let i=0;i<=nz;i++){ const t=i/nz, z=L.z0+(L.z1-L.z0)*t;
      pos.push(cx+side*r*Math.cos(ph),cy+r*Math.sin(ph),z); uv.push(side>0?t:1-t,j/np); } }
  for(let j=0;j<np;j++) for(let i=0;i<nz;i++){ const a=j*(nz+1)+i,b=a+1,c=a+nz+1,d=c+1; idx.push(a,b,c,b,d,c); }
  const geo=new THREE.BufferGeometry(); geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(idx); geo.computeVertexNormals(); return geo;
}
function _acLiveryTex(side,Ro,cy){
  const L=AC_LIVERY, len=L.z0-L.z1, arc=Ro*THREE.MathUtils.degToRad(L.phB-L.phA);
  const W=2560, H=320, kx=W/len, ky=H/arc;
  // De metros (z del mundo, altura y) a píxeles del lienzo de este lado
  const X=z=>side>0?(L.z0-z)*kx:(z-L.z1)*kx;
  const Y=y=>{ const ph=Math.asin(Math.max(-1,Math.min(1,(y-cy)/Ro))); return H-(Ro*(ph-THREE.MathUtils.degToRad(L.phA)))*ky; };
  return _ckTex(W,H,(c)=>{
    c.clearRect(0,0,W,H);
    // Franja azul profunda abajo + línea turquesa (cheatline)
    c.fillStyle=L.navy; c.fillRect(0,Y(0.62),W,H-Y(0.62)); c.fillStyle=L.teal; c.fillRect(0,Y(0.80),W,Y(0.66)-Y(0.80));
    // Ventanillas a la altura de las de la cabina (una por fila)
    c.fillStyle='#22303d'; const wy0=Y(1.55), wy1=Y(1.15), ww=0.22*kx;
    _cabinRowsZ().forEach(z=>{ const x=X(z+0.25); c.beginPath(); if(c.roundRect) c.roundRect(x-ww/2,wy0,ww,wy1-wy0,ww*0.45); else c.rect(x-ww/2,wy0,ww,wy1-wy0); c.fill(); });
    // Nombre de la aerolínea arriba de las ventanillas (letras compensadas: el lienzo no es cuadrado)
    const txt=(t,zc,yb,hM,col,font)=>{ c.save(); c.translate(X(zc),Y(yb)); c.scale(1,ky/kx); c.fillStyle=col; c.textAlign='center'; c.textBaseline='alphabetic';
      c.font=font.replace('#',Math.round(hM*kx)+'px'); c.fillText(t,0,0); c.restore(); };
    txt(L.name,-42.5,1.85,0.72,L.navy,'bold # Arial');
    // Matrícula en la parte trasera
    txt(L.reg,-58.5,1.72,0.55,L.navy,'bold # Arial');
    // Lado izquierdo: hueco de la puerta delantera (no tapar el vano)
    if(side<0) c.clearRect(X(PLANE_DOOR.z1-0.12),Y(PLANE_DOOR.top+0.12),(PLANE_DOOR.z0-PLANE_DOOR.z1+0.24)*kx,H);
  });
}
function _acLivery(cx,cy,Ro){
  [-1,1].forEach(side=>{
    const m=new THREE.Mesh(_acDecalGeo(side,Ro+0.012,cx,cy),new THREE.MeshStandardMaterial({map:_acLiveryTex(side,Ro,cy),alphaTest:0.4,roughness:0.45,metalness:0.1,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
    m.name='acLivery'; m.receiveShadow=true; scene.add(m);
  });
}

function buildAirside(){
  const A=AIRSIDE, AP=A.ap, {cy,R,shell,zFront,zRear,x:cx}=CABIN, Ro=R+shell;
  const add=(geo,m,x,y,z,rx=0,ry=0,rz=0)=>{ const o=new THREE.Mesh(geo,m); o.position.set(x,y,z); o.rotation.set(rx,ry,rz); o.castShadow=true; o.receiveShadow=true; scene.add(o); return o; };
  const BX=(w,h,d,m,x,y,z,rx,ry,rz)=>add(new THREE.BoxGeometry(w,h,d),m,x,y,z,rx,ry,rz);
  // ── Ventanal de pared a pared (piso a techo) en la línea de la puerta A7
  // FASE 84: vidrio polarizado, como en los aeropuertos reales. Afuera el sol pega
  // de lleno y, con el vidrio claro, cielo, avión y plataforma se veían casi
  // blancos; el tinte oscuro uniforme devuelve los detalles sin tocar el interior.
  const glassM=_tintedGlassMat();
  const frameM=mkStd(0x5b6670,0.4,0.5), Z=GATE.z;
  [[-17,-GATE.half],[GATE.half,17]].forEach(([a,b])=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(b-a,12.9),glassM); p.position.set((a+b)/2,6.55,Z); p.renderOrder=2; scene.add(p); });
  { const p=new THREE.Mesh(new THREE.PlaneGeometry(GATE.half*2,9.75),glassM); p.position.set(0,3.25+9.75/2,Z); p.renderOrder=2; scene.add(p); }
  [-17,-14,-11,-8,8,11,14,17].forEach(x=>BX(0.14,12.9,0.2,frameM,x,6.55,Z));
  [-4,0,4].forEach(x=>BX(0.12,9.75,0.2,frameM,x,3.25+9.75/2,Z));
  [[3.17,34],[6.6,34],[10,34],[12.95,34]].forEach(([y,w])=>BX(w,0.14,0.22,frameM,0,y,Z));
  [-1,1].forEach(sd=>BX(9,0.12,0.18,frameM,sd*12.5,0.15,Z));
  // ── Plataforma (hormigón) y bordes
  const conc=_ckTex(256,256,(c)=>{ c.fillStyle='#9a9da1'; c.fillRect(0,0,256,256); c.strokeStyle='rgba(0,0,0,0.12)'; c.lineWidth=2; for(let i=0;i<=256;i+=64){ c.beginPath(); c.moveTo(i,0); c.lineTo(i,256); c.stroke(); c.beginPath(); c.moveTo(0,i); c.lineTo(256,i); c.stroke(); }
    c.fillStyle='rgba(0,0,0,0.04)'; for(let i=0;i<300;i++) c.fillRect(Math.random()*256,Math.random()*256,3,3); });
  conc.wrapS=conc.wrapT=THREE.RepeatWrapping; conc.repeat.set(18,15);
  const apron=new THREE.Mesh(new THREE.PlaneGeometry(A.x1-A.x0,A.cutZ-A.z1),new THREE.MeshStandardMaterial({map:conc,roughness:0.9}));
  apron.rotation.x=-Math.PI/2; apron.position.set(0,AP,(A.cutZ+A.z1)/2); apron.receiveShadow=true; scene.add(apron);
  // Rampa de rodaje hacia la pista (fondo) y frente de la terminal (abajo del ventanal)
  { const L=Math.hypot(12,-AP), r=new THREE.Mesh(new THREE.PlaneGeometry(A.x1-A.x0,L),mkMat(0x55585c)); r.rotation.x=-Math.PI/2-Math.atan2(-AP,12); r.position.set(0,AP/2,A.z1+6); scene.add(r); }
  BX(A.x1-A.x0,-AP+0.1,0.4,mkStd(0xb8b2a6,0.8,0),0,AP/2,A.cutZ-0.1);
  // Edificios laterales (muelles de la terminal) que cierran la plataforma
  const bldT=_ckTex(512,128,(c)=>{ c.fillStyle='#d8d2c6'; c.fillRect(0,0,512,128); c.fillStyle='#4f7090'; for(let i=0;i<16;i++) c.fillRect(8+i*32,40,24,46); c.fillStyle='#b8b2a6'; c.fillRect(0,110,512,18); });
  bldT.wrapS=THREE.RepeatWrapping; bldT.repeat.set(6,1);
  const bldM=new THREE.MeshStandardMaterial({map:bldT,roughness:0.8});
  [-1,1].forEach(sd=>{ BX(14,12-AP,70,bldM,sd*(A.x1+6),AP+(12-AP)/2,(A.cutZ+A.z1)/2+7);
    BX(25,13-0.1,14,mkStd(0xd8d2c6,0.8,0),sd*32.5,6.5,A.cutZ+7); });                 // alas de la terminal a los costados del hall
  // ── Marcas en la plataforma
  const yel=new THREE.MeshBasicMaterial({color:0xf2c230}), red=new THREE.MeshBasicMaterial({color:0xc62828}), wht=new THREE.MeshBasicMaterial({color:0xf2f2f2});
  const line=(x0,z0,x1,z1,w,m)=>{ const L=Math.hypot(x1-x0,z1-z0), p=new THREE.Mesh(new THREE.PlaneGeometry(w,L),m); p.rotation.x=-Math.PI/2; p.rotation.z=-Math.atan2(x1-x0,z1-z0); p.position.set((x0+x1)/2,AP+0.015,(z0+z1)/2); scene.add(p); };
  line(0,-23,0,-96,0.22,yel); line(-1.6,-25.2,1.6,-25.2,0.3,yel);
  [[-8,-23.5,-8,-70],[8,-23.5,8,-70],[-8,-70,8,-70]].forEach(([a,b,c2,d])=>line(a,b,c2,d,0.2,red));
  for(let z=-30;z>-90;z-=12){ line(-22,z,-12,z,0.15,wht); line(12,z,22,z,0.15,wht); }
  // ── Avión completo por fuera
  const skinM=new THREE.MeshStandardMaterial({color:0xf3f1ec,roughness:0.45,metalness:0.1,side:THREE.DoubleSide});
  const greyM=mkStd(0xd9dde2,0.5,0.3), darkM=mkStd(0x2a2f36,0.5,0.3), navyM=mkStd(0x16324a,0.5,0.1);
  const a=Math.acos(Math.min(0.99,(cy-CABIN.floorY+0.02)/Ro));                       // panza: desde el piso hacia abajo
  { const belly=new THREE.Mesh(new THREE.CylinderGeometry(Ro,Ro,zFront-zRear,48,1,true,-a,2*a),skinM); belly.rotation.x=Math.PI/2; belly.position.set(cx,cy,(zFront+zRear)/2); belly.castShadow=true; scene.add(belly);
  }
  // Cono de cola (sube hacia atrás) y tapa del mamparo trasero
  { const tc=new THREE.Mesh(new THREE.CylinderGeometry(0.45,Ro,8,40,1,false),skinM); tc.rotation.x=-Math.PI/2+0.12; tc.position.set(cx,cy+0.3,zRear-3.9); tc.castShadow=true; scene.add(tc); }
  // Alas (ala baja, con flecha) y estabilizadores
  const wingGeo=(span,root,tip,sweep,th)=>{ const sh=new THREE.Shape(); sh.moveTo(0,0); sh.lineTo(span,-sweep); sh.lineTo(span,-sweep-tip); sh.lineTo(0,-root); sh.closePath();
    const geo=new THREE.ExtrudeGeometry(sh,{depth:th,bevelEnabled:false}); geo.rotateX(Math.PI/2); return geo; };   // forma en el plano x–z (z hacia -)
  const wingM=mkStd(0xdfe3e8,0.45,0.35);
  [-1,1].forEach(sd=>{
    const w=new THREE.Mesh(wingGeo(14.5,7.8,2.2,6.5,0.32),wingM); w.position.set(cx+sd*1.9,cy-1.55,-39.2); w.scale.x=sd; w.rotation.z=sd*0.07; w.castShadow=true; scene.add(w);
    const hs=new THREE.Mesh(wingGeo(6.2,3.4,1.3,2.6,0.18),wingM); hs.position.set(cx+sd*0.5,cy+0.9,-64.2); hs.scale.x=sd; hs.rotation.z=sd*0.12; hs.castShadow=true; scene.add(hs);
    // Motor debajo del ala, con pilón y toma oscura
    const ex=cx+sd*6.0, ey=cy-2.45, ez=-41.6;
    add(new THREE.CylinderGeometry(0.92,0.8,3.6,28),greyM,ex,ey,ez,Math.PI/2);
    add(new THREE.CylinderGeometry(0.74,0.74,0.05,24),darkM,ex,ey,ez+1.81,Math.PI/2);
    add(new THREE.CylinderGeometry(0.2,0.12,0.25,12),greyM,ex,ey,ez+1.9,Math.PI/2);
    BX(0.28,0.8,2.4,greyM,ex,ey+0.95,ez-0.6);
    // Tren principal: patas y ruedas dobles
    const gx=cx+sd*2.6, gz=-47.6;
    add(new THREE.CylinderGeometry(0.12,0.12,1.6,10),greyM,gx,AP+1.25,gz);
    [-0.32,0.32].forEach(dz=>add(new THREE.CylinderGeometry(0.5,0.5,0.34,18),darkM,gx,AP+0.5,gz+dz,0,0,Math.PI/2));
  });
  // Deriva con franjas de color
  { const sh=new THREE.Shape(); sh.moveTo(0,0); sh.lineTo(-4.6,5.6); sh.lineTo(-6.8,5.6); sh.lineTo(-6.9,0); sh.closePath();
    const fg=new THREE.ExtrudeGeometry(sh,{depth:0.3,bevelEnabled:false}); fg.rotateY(-Math.PI/2);
    const fin=new THREE.Mesh(fg,navyM); fin.position.set(cx+0.15,cy+Ro-0.35,-59.6); fin.castShadow=true; scene.add(fin);
    // FASE 99: emblema propio de AeroCalma Airlines en los dos lados de la deriva
    const em=new THREE.Mesh(new THREE.PlaneGeometry(2.5,2.5),new THREE.MeshStandardMaterial({map:_acEmblemTex(),alphaTest:0.4,roughness:0.45,metalness:0.1,side:THREE.DoubleSide}));
    [-1,1].forEach(sd=>{ const e=em.clone(); e.position.set(cx+sd*0.18,cy+Ro-0.35+3.0,-64.2); e.rotation.y=Math.PI/2; scene.add(e); }); }
  _acLivery(cx,cy,Ro);   // FASE 99: librea AERO CALMA AIRLINES · LV-PND
  // Tren de nariz
  add(new THREE.CylinderGeometry(0.1,0.1,1.2,10),greyM,cx,AP+1.05,-28.4);
  [-0.18,0.18].forEach(dx=>add(new THREE.CylinderGeometry(0.34,0.34,0.22,16),darkM,cx+dx,AP+0.34,-28.4,0,0,Math.PI/2));
  // Puerta de bodega delantera (lado derecho) abierta
  BX(0.04,0.9,1.3,mkStd(0x1d2228,0.8,0),cx+Ro*0.93,cy-1.05,-36.8,0,0,0.38);
  // ── Manga: columna de apoyo con ruedas, rotonda y vigas bajo el piso
  add(new THREE.CylinderGeometry(0.65,0.75,-AP+0.1,20),mkStd(0xbfc4c9,0.5,0.3),0,AP/2,-23.0);
  [[-4.3,-30.6]].forEach(([x,z])=>{ [-0.5,0.5].forEach(dx=>BX(0.22,-AP,0.22,mkStd(0x8e959c,0.4,0.5),x+dx,AP/2,z));
    BX(1.6,0.3,0.9,mkStd(0x5b6168,0.5,0.4),x,AP+0.55,z); [-0.6,0.6].forEach(dx=>add(new THREE.CylinderGeometry(0.38,0.38,0.3,16),darkM,x+dx,AP+0.38,z,0,0,Math.PI/2)); });
  for(let i=0;i<JETWAY.length-1;i++){ const [ax,az]=JETWAY[i],[bx,bz]=JETWAY[i+1], L=Math.hypot(bx-ax,bz-az);
    BX(2.2,0.4,L+1.1,mkStd(0xaab1b8,0.6,0.2),(ax+bx)/2,-0.12,(az+bz)/2,0,Math.atan2(bx-ax,bz-az)); }
  // ── Equipos de handling
  const ylwM=mkStd(0xf2c230,0.5,0.2), orgM=mkStd(0xe8742a,0.5,0.1), whM=mkStd(0xf2f2f0,0.5,0.1);
  // Cinta elevadora a la bodega, con valijas que suben
  const bl=new THREE.Group(); bl.position.set(cx+4.4,AP,-36.8); scene.add(bl);
  { const B2=(w,h,d,m,x,y,z,rz)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); o.position.set(x,y,z); if(rz) o.rotation.z=rz; o.castShadow=true; bl.add(o); return o; };
    B2(3.4,0.6,1.5,ylwM,0.4,0.6,0); [-1.1,1.4].forEach(x=>[-0.6,0.6].forEach(z=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.3,0.3,0.22,14),darkM); w.rotation.x=Math.PI/2; w.position.set(x,0.3,z); bl.add(w); }));
    B2(0.8,0.8,0.9,darkM,1.6,1.2,0); }
  const bx0=cx+5.9, by0=AP+1.1, bx1=cx+2.75, by1=cy-1.05, bLen=Math.hypot(bx1-bx0,by1-by0), bAng=Math.atan2(by1-by0,bx1-bx0);
  BX(bLen,0.12,0.75,darkM,(bx0+bx1)/2,(by0+by1)/2,-36.8,0,0,bAng);
  const bags=[]; const bagCols=[0x2f4f7a,0x8d1f24,0x3a3d42,0x5a6b3a,0xd8b77c];
  for(let i=0;i<4;i++){ const b=BX(0.55,0.32,0.4,mkStd(bagCols[i%5],0.6,0.05),0,0,-36.8); bags.push(b); }
  // Tractor de equipajes con tres carros, dando vueltas despacio
  const train=[]; const mkTractor=()=>{ const t=new THREE.Group(); const B3=(w,h,d,m,x,y,z)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); o.position.set(x,y,z); o.castShadow=true; t.add(o); };
    B3(2.0,0.7,1.3,ylwM,0,0.65,0); B3(0.9,0.9,1.2,mkStd(0x1d2a35,0.2,0.5),-0.3,1.45,0); B3(1.1,0.08,1.3,ylwM,-0.3,1.92,0);
    [[0.7,0.5],[0.7,-0.5],[-0.7,0.5],[-0.7,-0.5]].forEach(([x,z])=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.3,0.3,0.22,14),darkM); w.rotation.x=Math.PI/2; w.position.set(x,0.3,z); t.add(w); }); return t; };
  const mkDolly=(k)=>{ const d=new THREE.Group(); const B3=(w,h,d2,m,x,y,z)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d2),m); o.position.set(x,y,z); o.castShadow=true; d.add(o); };
    B3(2.2,0.12,1.4,mkStd(0x8e959c,0.4,0.5),0,0.55,0); [-1.08,1.08].forEach(x=>B3(0.06,0.9,1.4,mkStd(0x8e959c,0.4,0.5),x,1.05,0)); B3(2.2,0.06,1.42,mkStd(0x8e959c,0.4,0.5),0,1.5,0);
    for(let i=0;i<3;i++) B3(0.55,0.35+((i+k)%2)*0.1,0.42,mkStd(bagCols[(i+k)%5],0.6,0.05),-0.7+i*0.7,0.8,0);
    [[0.75,0.55],[0.75,-0.55],[-0.75,0.55],[-0.75,-0.55]].forEach(([x,z])=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.2,0.2,0.16,12),darkM); w.rotation.x=Math.PI/2; w.position.set(x,0.2,z); d.add(w); }); return d; };
  train.push(mkTractor()); for(let k=0;k<3;k++) train.push(mkDolly(k));
  train.forEach(o=>{ o.position.y=AP; scene.add(o); });
  // Camión de combustible bajo el ala izquierda, con manguera
  { const ft=new THREE.Group(); ft.position.set(cx-11,AP,-45.5); scene.add(ft);
    const B4=(w,h,d,m,x,y,z)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); o.position.set(x,y,z); o.castShadow=true; ft.add(o); };
    B4(1.8,1.6,2.2,whM,0,1.2,2.4); B4(1.7,0.6,1.9,mkStd(0x1d2a35,0.2,0.5),0,1.55,3.0);
    const tk=new THREE.Mesh(new THREE.CylinderGeometry(1.05,1.05,4.6,24),whM); tk.rotation.x=Math.PI/2; tk.position.set(0,1.55,-0.8); tk.castShadow=true; ft.add(tk);
    const bandA=new THREE.Mesh(new THREE.CylinderGeometry(1.07,1.07,0.3,24),orgM); bandA.rotation.x=Math.PI/2; bandA.position.set(0,1.55,-0.8); ft.add(bandA);
    [[0.8,2.4],[-0.8,2.4],[0.8,-1.8],[-0.8,-1.8],[0.8,-0.6],[-0.8,-0.6]].forEach(([x,z])=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.42,0.42,0.3,16),darkM); w.rotation.z=Math.PI/2; w.position.set(x,0.42,z); ft.add(w); });
    const hose=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.05,3.2,8),darkM); hose.position.set(cx-9.6,AP+1.8,-44.2); hose.rotation.z=0.9; scene.add(hose); }
  // Equipo de energía (GPU) junto a la nariz, con cable
  { BX(1.4,1.0,0.9,ylwM,cx+2.9,AP+0.6,-26.6); const cb=new THREE.Mesh(new THREE.CylinderGeometry(0.035,0.035,2.6,6),darkM); cb.position.set(cx+1.7,AP+1.2,-27.2); cb.rotation.z=0.75; scene.add(cb); }
  // Conos de seguridad
  const coneM=mkStd(0xff6a1a,0.6,0), coneW=mkStd(0xffffff,0.6,0);
  [[0,-25.2],[6,-39],[-6,-39],[16.6,-46.5],[-16.6,-46.5],[0,-71]].forEach(([x,z])=>{ add(new THREE.ConeGeometry(0.2,0.6,10),coneM,cx+x,AP+0.3,z); add(new THREE.CylinderGeometry(0.135,0.165,0.1,10),coneW,cx+x,AP+0.33,z); });
  // Operarios con chaleco reflectivo y gorra
  [[cx+5.4,-35.6,-Math.PI/2],[cx+3.9,-26.0,-2.2],[cx+8.5,-29.5,2.6]].forEach(([x,z,ry],i)=>{
    const w=buildCharacter({skin:SKINS[(i+1)%SKINS.length],hair:HAIRS[i%HAIRS.length],top:0xd8ee3a,pants:0x23324a,shoes:0x111111,role:'civilian',female:i===1,hairStyle:'cap',glasses:false,seed:71+i});
    w.position.set(x,AP,z); w.rotation.y=ry; scene.add(w); _handlers.push(w);   // FASE 88
    BX(0.44,0.035,0.3,mkStd(0xeeeeee,0.3,0),x,AP+1.14,z,0,ry);                     // franja reflectiva
  });
  _air={bags,b0:{x:bx0,y:by0},b1:{x:bx1,y:by1},bAng,t:0,train,path:{cx:cx+14,cz:-31,rx:6.5,rz:4.6}};
}
let _handlers=[];   // FASE 88: operarios de la plataforma (para el modelo con esqueleto)
function updateAirside(delta){
  const S=_air; if(!S) return;
  const k=calmMode?0.6:1; S.t+=delta*k;
  // Valijas subiendo por la cinta elevadora
  S.bags.forEach((b,i)=>{ const u=((S.t*0.18+i/S.bags.length)%1);
    b.position.set(S.b0.x+(S.b1.x-S.b0.x)*u,S.b0.y+(S.b1.y-S.b0.y)*u+0.24,b.position.z); b.rotation.z=S.bAng; b.visible=u<0.96; });
  // Tren de equipajes en un circuito elíptico, cada carro sigue al anterior
  const P=S.path, w=0.085;
  S.train.forEach((o,i)=>{ const th=S.t*w-i*0.24, x=P.cx+Math.cos(th)*P.rx, z=P.cz+Math.sin(th)*P.rz;
    const dx=-Math.sin(th)*P.rx, dz=Math.cos(th)*P.rz; o.position.x=x; o.position.z=z; o.rotation.y=Math.atan2(dx,dz)-Math.PI/2; });
}

// ─── FASE 69: CINTAS DEL CONTROL DE SEGURIDAD EN MOVIMIENTO ─
// Banda de goma con listones que avanza hacia la sala de embarque (-z) en la
// mesa de entrada y en la de salida; bandejas con mochila, notebook, campera o
// bolsita de líquidos entran al escáner de rayos X, desaparecen en el túnel
// (con cortinas de tiras) y salen del otro lado. En Modo Calma, más lento.
let _secBelts=null;
function buildSecurityBelts(xs,z){
  const bt=_ckTex(64,256,(c)=>{ c.fillStyle='#24272c'; c.fillRect(0,0,64,256);
    for(let y=0;y<256;y+=32){ c.fillStyle='#3a3e45'; c.fillRect(0,y,64,5); c.fillStyle='#17191c'; c.fillRect(0,y+5,64,2); }
    c.fillStyle='rgba(255,255,255,0.05)'; c.fillRect(0,0,4,256); c.fillRect(60,0,4,256); });
  bt.wrapS=bt.wrapT=THREE.RepeatWrapping; bt.repeat.set(1,5);
  const beltM=new THREE.MeshStandardMaterial({map:bt,roughness:0.85,metalness:0.05});
  const rollM=mkStd(0xb9bec4,0.3,0.7), curtM=mkStd(0x1c1e22,0.8,0);
  const trayM=mkStd(0x8f969e,0.5,0.2);
  const items=[[0x2f4f7a,'bag'],[0x3a3d42,'laptop'],[0x8d1f24,'coat'],[0xcfe6f5,'liquids'],[0x5a6b3a,'bag'],[0x6b4a2f,'shoes']];
  const trays=[];
  xs.forEach((bx,li)=>{
    [z+4.1,z-4.1].forEach(tz=>{
      const b=new THREE.Mesh(new THREE.PlaneGeometry(1.36,3.2),beltM); b.rotation.x=-Math.PI/2; b.position.set(bx,0.953,tz); b.receiveShadow=true; scene.add(b);
      [tz-1.6,tz+1.6].forEach(rz=>{ const r=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.05,1.42,12),rollM); r.rotation.z=Math.PI/2; r.position.set(bx,0.92,rz); scene.add(r); });
    });
    // Cortinas de tiras en la boca del túnel del escáner
    [z+2.31,z-2.31].forEach(cz=>{ for(let i=0;i<7;i++){ const st=new THREE.Mesh(new THREE.BoxGeometry(0.17,0.5,0.01),curtM); st.position.set(bx-0.54+i*0.18,1.22,cz); scene.add(st); } });
    // Bandejas con objetos
    for(let k=0;k<3;k++){
      const g=new THREE.Group();
      const tr=new THREE.Mesh(new THREE.BoxGeometry(0.62,0.07,0.46),trayM); tr.position.y=0.035; tr.castShadow=true; g.add(tr);
      const [col,kind]=items[(li*3+k)%items.length], m=mkStd(col,0.6,0.05);
      let o;
      if(kind==='laptop'){ o=new THREE.Mesh(new THREE.BoxGeometry(0.42,0.03,0.3),m); o.position.y=0.085; }
      else if(kind==='liquids'){ o=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.14,0.16),new THREE.MeshStandardMaterial({color:col,transparent:true,opacity:0.6,roughness:0.1})); o.position.y=0.14; }
      else if(kind==='coat'){ o=new THREE.Mesh(new THREE.BoxGeometry(0.5,0.08,0.36),m); o.position.y=0.11; }
      else if(kind==='shoes'){ o=new THREE.Group(); [-0.08,0.08].forEach(dx=>{ const sh=new THREE.Mesh(new THREE.BoxGeometry(0.11,0.08,0.26),m); sh.position.set(dx,0.11,0); o.add(sh); }); }
      else { o=new THREE.Mesh(new THREE.BoxGeometry(0.36,0.22,0.24),m); o.position.y=0.18; }
      g.add(o); g.position.set(bx,0.953,z+5.6-k*3.75); scene.add(g);
      trays.push({g,z0:z+5.65,z1:z-5.65});
    }
  });
  _secBelts={tex:bt,trays,z};
}
function updateSecurityBelts(delta){
  const S=_secBelts; if(!S) return;
  const v=(calmMode?0.2:0.36)*delta;
  S.tex.offset.y-=v*5/3.2;                    // la textura avanza a la misma velocidad que las bandejas
  for(const T of S.trays){
    let nz=T.g.position.z-v;
    if(nz<T.z1) nz=T.z0;
    T.g.position.z=nz;
    T.g.visible=Math.abs(nz-S.z)>2.25;        // adentro del escáner no se ve
  }
}

// ─── FASE 66: FRENTE VIDRIADO, VEREDA Y CALLE CON TRÁNSITO ──
// Una gran pared de vidrio de piso a techo con tres puertas automáticas que se
// abren al acercarte. Afuera: vereda con toldos de lona tensada, cordón
// amarillo, barandas, calle de tres carriles con autos, taxis porteños (negro
// y amarillo) y combis que llegan, dejan pasajeros y se van; arboleda al fondo.
const FACADE_Z=55.6;
let _doors=[], _traffic=null;
function buildEntranceFacade(){
  const FZ=FACADE_Z, H=13;
  const glassM=new THREE.MeshStandardMaterial({color:0xcfe6f5,transparent:true,opacity:0.16,roughness:0.05,metalness:0.1,depthWrite:false,side:THREE.DoubleSide});
  const frameM=mkStd(0x3a3f47,0.4,0.5);
  const box3=(w,hh,d,m,x,y,z)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,hh,d),m); o.position.set(x,y,z); scene.add(o); return o; };
  const DOORS=[-6,0,6], DH=2.8, DW=2.6;
  // Vidrio: arriba de las puertas, de punta a punta; abajo, entre puertas
  { const up=new THREE.Mesh(new THREE.PlaneGeometry(34,H-DH),glassM); up.position.set(0,DH+(H-DH)/2,FZ); up.renderOrder=2; scene.add(up); }
  [[-17,-7.4],[-4.6,-1.4],[1.4,4.6],[7.4,17]].forEach(([a,b])=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(b-a,DH),glassM); p.position.set((a+b)/2,DH/2,FZ); p.renderOrder=2; scene.add(p); });
  // Parantes y travesaños
  [-17,-14,-11,-7.4,-4.6,-1.4,1.4,4.6,7.4,11,14,17].forEach(x=>box3(0.14,H,0.22,frameM,x,H/2,FZ));
  [DH,6.6,10,H-0.1].forEach(y=>box3(34,0.14,0.22,frameM,0,y,FZ));
  box3(34,0.18,0.3,frameM,0,0.1,FZ);
  // Puertas automáticas (dos hojas por puerta)
  const leafGlass=new THREE.MeshStandardMaterial({color:0xd9eef9,transparent:true,opacity:0.22,roughness:0.05,metalness:0.1,depthWrite:false,side:THREE.DoubleSide});
  const signT=_ckTex(512,96,(c)=>{ c.fillStyle='#16324a'; c.fillRect(0,0,512,96); c.fillStyle='#ffffff'; c.font='bold 40px Arial'; c.textAlign='center'; c.fillText('Salidas · Departures',256,62); });
  DOORS.forEach(dx=>{
    const leaves=[-1,1].map(sd=>{
      const g=new THREE.Group(); g.position.set(dx+sd*DW/4,0,FZ); scene.add(g);
      const gl=new THREE.Mesh(new THREE.PlaneGeometry(DW/2-0.06,DH-0.1),leafGlass); gl.position.y=DH/2; gl.renderOrder=3; g.add(gl);
      [[DW/2,0.06,0,0.05],[DW/2,0.06,0,DH-0.05],[0.06,DH,-DW/4+0.03,DH/2],[0.06,DH,DW/4-0.03,DH/2]].forEach(([w,hh,ox,oy])=>{ const f=new THREE.Mesh(new THREE.BoxGeometry(w,hh,0.07),frameM); f.position.set(ox,oy,0); g.add(f); });
      const hd=new THREE.Mesh(new THREE.BoxGeometry(0.04,0.5,0.06),mkStd(0xc9ced4,0.3,0.7)); hd.position.set(-sd*(DW/4-0.12),1.1,0.06); g.add(hd);
      return {g,sd,base:dx+sd*DW/4};
    });
    box3(DW+0.4,0.3,0.4,frameM,dx,DH+0.15,FZ);                 // cajón del motor
    [-1,1].forEach(face=>{ const sp=new THREE.Mesh(new THREE.PlaneGeometry(2.2,0.42),new THREE.MeshBasicMaterial({map:signT,toneMapped:false}));
      sp.position.set(dx,DH+0.62,FZ+face*0.13); if(face<0) sp.rotation.y=Math.PI; scene.add(sp); });
    _doors.push({x:dx,leaves,open:0});
  });
  // Vereda, cordón amarillo y barandas
  const pave=_ckTex(256,256,(c)=>{ c.fillStyle='#c9c4ba'; c.fillRect(0,0,256,256); c.strokeStyle='rgba(0,0,0,0.13)'; c.lineWidth=2; for(let i=0;i<=256;i+=32){ c.beginPath(); c.moveTo(i,0); c.lineTo(i,256); c.stroke(); c.beginPath(); c.moveTo(0,i); c.lineTo(256,i); c.stroke(); } });
  pave.wrapS=pave.wrapT=THREE.RepeatWrapping; pave.repeat.set(30,2.5);
  const side=new THREE.Mesh(new THREE.PlaneGeometry(120,5.6),new THREE.MeshStandardMaterial({map:pave,roughness:0.9}));
  side.rotation.x=-Math.PI/2; side.position.set(0,0.14,FZ+2.8); side.receiveShadow=true; scene.add(side);
  box3(120,0.16,0.3,mkStd(0xe7b928,0.6,0),0,0.08,FZ+5.6);
  const railM=mkStd(0xb7bcc2,0.35,0.7);
  [[-44,-9],[9,44]].forEach(([a,b])=>{ box3(b-a,0.05,0.05,railM,(a+b)/2,1.0,FZ+5.3); box3(b-a,0.04,0.04,railM,(a+b)/2,0.55,FZ+5.3);
    for(let x=a;x<=b;x+=2.5) box3(0.05,1.0,0.05,railM,x,0.5,FZ+5.3); });
  // Toldos de lona tensada sobre la vereda
  const sailM=new THREE.MeshStandardMaterial({color:0xf4f4f0,roughness:0.6,side:THREE.DoubleSide});
  [-14,-7,0,7,14].forEach(x=>{
    box3(0.18,5.2,0.18,mkStd(0x9aa1a8,0.35,0.6),x,2.6,FZ+3.2);
    const s=new THREE.Mesh(new THREE.ConeGeometry(3.7,1.2,4,1,true),sailM); s.position.set(x,5.4,FZ+3.2); s.rotation.y=Math.PI/4; s.scale.set(1,1,0.75); s.castShadow=true; scene.add(s);
  });
  // Calle: tres carriles, líneas, cantero con árboles
  const asp=_ckTex(512,128,(c)=>{ c.fillStyle='#3c3f44'; c.fillRect(0,0,512,128); c.fillStyle='rgba(255,255,255,0.05)'; for(let i=0;i<500;i++) c.fillRect(Math.random()*512,Math.random()*128,2,2); });
  asp.wrapS=asp.wrapT=THREE.RepeatWrapping; asp.repeat.set(24,2);
  const road=new THREE.Mesh(new THREE.PlaneGeometry(160,10),new THREE.MeshStandardMaterial({map:asp,roughness:0.95}));
  road.rotation.x=-Math.PI/2; road.position.set(0,0.12,FZ+10.8); scene.add(road);
  const lineM=new THREE.MeshBasicMaterial({color:0xe9e9e9});
  [FZ+9.1,FZ+12.4].forEach(z=>{ for(let x=-78;x<78;x+=6){ const l=new THREE.Mesh(new THREE.PlaneGeometry(3,0.14),lineM); l.rotation.x=-Math.PI/2; l.position.set(x,0.13,z); scene.add(l); } });
  { const med=new THREE.Mesh(new THREE.BoxGeometry(160,0.22,2.2),mkStd(0x6f9a52,0.9,0)); med.position.set(0,0.11,FZ+16.9); scene.add(med); }
  const trunkM=mkStd(0x5a4632,0.9,0), leafM=[mkStd(0x4f7d3e,0.85,0),mkStd(0x5f8f45,0.85,0),mkStd(0x456f37,0.85,0)];
  for(let x=-70;x<=70;x+=7.5){ const t=new THREE.Mesh(new THREE.CylinderGeometry(0.16,0.22,3.2,7),trunkM); t.position.set(x,1.6,FZ+16.9); scene.add(t);
    const crown=new THREE.Mesh(new THREE.IcosahedronGeometry(2.1+((x*7)%3+3)%3*0.25,0),leafM[Math.round(Math.abs(x)/7.5)%3]); crown.position.set(x,4.3,FZ+16.9); crown.scale.set(1.2,0.9,1.1); crown.castShadow=true; scene.add(crown); }
  // Fondo: arboleda del parque y la ciudad
  const bg=_ckTex(2048,512,(c)=>{
    const gr=c.createLinearGradient(0,0,0,512); gr.addColorStop(0,'#4f8fcf'); gr.addColorStop(0.7,'#b9dcf2'); gr.addColorStop(1,'#dcebf5'); c.fillStyle=gr; c.fillRect(0,0,2048,512);
    c.fillStyle='rgba(255,255,255,0.8)'; [[260,110,140,22],[900,80,200,26],[1600,130,160,20]].forEach(([a,b,w,hh])=>{ c.beginPath(); c.ellipse(a,b,w,hh,0,0,Math.PI*2); c.fill(); });
    c.fillStyle='#9fb0c0'; for(let i=0;i<40;i++){ const x=i*52+((i*37)%23), hh=60+((i*53)%110); c.fillRect(x,380-hh,40,hh); }
    for(let i=0;i<70;i++){ const x=i*30, r=36+((i*17)%22); c.fillStyle=['#3f6e3a','#4c7d43','#36602f'][i%3]; c.beginPath(); c.arc(x,400-((i*29)%26),r,0,Math.PI*2); c.fill(); }
    c.fillStyle='#3d5f35'; c.fillRect(0,400,2048,112); });
  const back=new THREE.Mesh(new THREE.PlaneGeometry(200,40),new THREE.MeshBasicMaterial({map:bg,toneMapped:false,color:0xdddddd}));
  back.position.set(0,17,FZ+46); back.rotation.y=Math.PI; scene.add(back);
  // Vehículos
  _traffic={cars:[],t:0};
  const kinds=['taxi','car','van','taxi','car','van','taxi','car'];
  kinds.forEach((k,i)=>{ const v=_makeVehicle(k,i); v.visible=false; scene.add(v); _traffic.cars.push({g:v,kind:k,on:false,wait:i*0.9,lane:0,x:0,v:0,dir:1,stopX:null,stopT:0,wheels:v.userData.wheels}); });
}
function _makeVehicle(kind,i){
  const g=new THREE.Group(); const wheels=[];
  const paint=kind==='taxi'?0x15171a:kind==='van'?0xf2f3f4:[0xb9bec5,0x8d1f24,0x2f4f7a,0x5b5f66][i%4];
  const bM=mkStd(paint,0.35,0.45), gM=mkStd(0x1d2a35,0.15,0.6), tM=mkStd(0x111111,0.8,0), rimM=mkStd(0xb0b5ba,0.3,0.7);
  const B=(w,hh,d,m,x,y,z)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,hh,d),m); o.position.set(x,y,z); o.castShadow=true; g.add(o); return o; };
  if(kind==='van'){
    B(5.4,1.75,2.0,bM,0,1.25,0); B(1.2,0.9,1.96,bM,2.55,0.82,0);
    B(4.2,0.55,2.02,gM,-0.4,1.6,0); B(0.06,0.7,1.7,gM,2.72,1.5,0);
    B(5.42,0.12,2.02,mkStd(0x2f6fc4,0.5,0.1),0,0.95,0);
  } else {
    B(4.3,0.62,1.8,bM,0,0.62,0);
    const cab=B(2.3,0.58,1.62,kind==='taxi'?mkStd(0xf1c232,0.4,0.3):bM,-0.2,1.2,0);
    B(2.0,0.46,1.66,gM,-0.2,1.18,0);                      // ventanillas
    if(kind==='taxi'){ B(0.6,0.18,0.3,mkStd(0xf7f7f7,0.4,0),-0.2,1.58,0); }
  }
  const wx=kind==='van'?1.9:1.4;
  [[wx,1],[wx,-1],[-wx,1],[-wx,-1]].forEach(([x,sd])=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.34,0.34,0.26,14),tM); w.rotation.x=Math.PI/2; w.position.set(x,0.34,sd*0.86); g.add(w);
    const r=new THREE.Mesh(new THREE.CylinderGeometry(0.18,0.18,0.27,10),rimM); r.rotation.x=Math.PI/2; r.position.copy(w.position); g.add(r); wheels.push(w,r); });
  [[1,0xfff6d8],[-1,0xd23a3a]].forEach(([sd,col])=>[-0.6,0.6].forEach(z=>B(0.05,0.14,0.32,new THREE.MeshBasicMaterial({color:col}),sd*(kind==='van'?3.16:2.16),kind==='van'?0.9:0.7,z)));
  g.userData.wheels=wheels;
  return g;
}
function updateStreetTraffic(delta){
  const T=_traffic; if(!T) return;
  const FZ=FACADE_Z, LANES=[FZ+7.4,FZ+10.8,FZ+14.1], DIRS=[1,1,-1];
  const cm=calmMode?0.6:1;
  T.t+=delta;
  for(const c of T.cars){
    if(!c.on){
      c.wait-=delta; if(c.wait>0) continue;
      c.lane=Math.random()<0.5?0:Math.random()<0.5?1:2; c.dir=DIRS[c.lane];
      c.x=-c.dir*(T.t<1?(10-Math.random()*45):52); c.v=(c.lane===0?6:9+Math.random()*3);
      // Evitar aparecer encima de otro
      if(T.cars.some(o=>o!==c&&o.on&&o.lane===c.lane&&Math.abs(o.x-c.x)<14)){ c.wait=1; continue; }
      c.stopX=(c.lane===0&&Math.random()<0.75)?(-11+Math.random()*22):null; c.stopT=0;
      c.on=true; c.g.visible=true; c.g.rotation.y=c.dir>0?0:Math.PI;
    }
    // Distancia al de adelante en el mismo carril
    let gap=Infinity; for(const o of T.cars){ if(o===c||!o.on||o.lane!==c.lane) continue; const d=(o.x-c.x)*c.dir; if(d>0&&d<gap) gap=d; }
    let target=(c.lane===0?7:11)*cm;
    if(c.stopX!=null){ const d=(c.stopX-c.x)*c.dir;
      if(d<=0.2&&c.stopT<(4+Math.random()*0.02)*1){ target=0; c.stopT+=delta; if(c.stopT>4.5) c.stopX=null; }
      else if(d>0&&d<14) target=Math.min(target,Math.max(0.6,d*0.55)); }
    if(gap<9) target=Math.min(target,Math.max(0,(gap-6)*1.2));
    c.v+=(target-c.v)*Math.min(1,delta*(target<c.v?2.2:0.9));
    c.x+=c.dir*c.v*delta;
    c.g.position.set(c.x,0.12,LANES[c.lane]);
    for(const w of c.wheels) w.rotation.y-=c.dir*c.v*delta/0.34;
    if(Math.abs(c.x)>56){ c.on=false; c.g.visible=false; c.wait=2+Math.random()*5; }
  }
}
function updateEntranceDoors(delta){
  if(!_doors.length) return;
  const p=camera.position;
  for(const d of _doors){
    const near=Math.abs(p.x-d.x)<3.2&&p.z>FACADE_Z-6;
    d.open+=((near?1:0)-d.open)*Math.min(1,delta*(near?3.5:2));
    for(const L of d.leaves) L.g.position.x=L.base+L.sd*d.open*1.2;
  }
}

// ─── FASE 66: CARTELES CON ENLACE (RENAPER, farmacia, medicina aeronáutica) ──
const LINK_INFO={
  renaper:{eyebrow:'🛂 Trámites',title:'Renovación de DNI y Pasaporte argentino',
    sub:'Antes de viajar, revisá que tus documentos estén vigentes. Los turnos y los requisitos se gestionan en el sitio oficial del RENAPER.',
    tips:['Si viajás al exterior, fijate con tiempo la vigencia del pasaporte: algunos destinos piden meses de validez extra.','Se abre el sitio oficial en otra pestaña; AeroCalma queda abierto acá.'],
    url:'https://www.argentina.gob.ar/interior/renaper',btn:'🛂 Ir al sitio del RENAPER'},
  farmacia:{eyebrow:'💊 Farmacia',title:'Información sobre psicofármacos',
    sub:'Material educativo del consultorio para entender mejor tu medicación.',
    tips:['No reemplaza la indicación de tu médico: no cambies ni suspendas la medicación por tu cuenta.','Si viajás, llevá la medicación en el equipaje de mano, junto con la receta.','Se abre en otra pestaña; AeroCalma queda abierto acá.'],
    url:'https://juegosconsultoriodagnino.netlify.app/psicofarmacos',btn:'💊 Leer sobre medicamentos'},
  medaero:{eyebrow:'🩺 Antes de volar',title:'Medicina Aeronáutica para pasajeros',
    sub:'Cómo cuidar tu salud antes y durante el vuelo: medicación, oídos, circulación, hidratación y más.',
    tips:['Material del Consultorio Dr. Pedro Nicolas Dagnino.','Se abre en otra pestaña; AeroCalma queda abierto acá.'],
    url:'https://juegosconsultoriodagnino.netlify.app/medicina-aeronautica',btn:'🩺 Leer más'},
  tepaso:{eyebrow:'🤝 Próximamente',title:'Te Paso a Buscar',
    sub:'Estás acompañado. Cuando lo necesites, un Operador de Apoyo Inmediato va a poder ir a encontrarte en la puerta de tu casa. Es un servicio complementario del consultorio que todavía está en preparación.',
    tips:['PRÓXIMAMENTE: el servicio todavía no está activo. Ya podés conocer cómo va a funcionar.','No reemplaza a los servicios de emergencia: ante una urgencia llamá al 911, o al 135 (línea de prevención del suicidio).','Se abre en otra pestaña; AeroCalma queda abierto acá.'],
    url:'https://tepasoabuscar.netlify.app/',btn:'🤝 Conocer Te Paso a Buscar'},
  // FASE 81 (F47): playlist oficial verificada el 26/11/2026 — canal de Aerolíneas Argentinas, 4 episodios
  aerolineas:{eyebrow:'▶️ Biblioteca audiovisual',title:'Animate a volar — Recursos audiovisuales de Aerolíneas Argentinas',
    sub:'Una serie de videos en la que personas que trabajan en la aviación, y un psicólogo, cuentan cómo es su tarea y qué hacen para que viajar sea más tranquilo. Puede ayudarte a conocer por dentro lo que pasa en un vuelo.',
    tips:['Episodios: un copiloto, un licenciado en psicología, una tripulante de cabina y una integrante del personal de tierra.','Es contenido de Aerolíneas Argentinas publicado en YouTube. AeroCalma sólo recomienda el enlace: no tiene patrocinio ni convenio con la aerolínea.','Se abre YouTube en otra pestaña; AeroCalma queda abierto acá.'],
    url:'https://www.youtube.com/playlist?list=PL9TgSYGZPjWANnpJELTBeEiHuoasN8rqJ',btn:'▶️ Ver la playlist en YouTube'}
};
let _linkCur=null;
function openLinkModal(id){
  const L=LINK_INFO[id]; if(!L) return; _linkCur=id;
  document.getElementById('link-eyebrow').textContent=L.eyebrow;
  document.getElementById('link-title').textContent=L.title;
  document.getElementById('link-sub').textContent=L.sub;
  const ul=document.getElementById('link-tips'); ul.innerHTML=''; L.tips.forEach(t=>{ const li=document.createElement('li'); li.textContent=t; ul.appendChild(li); });
  const a=document.getElementById('btn-link-go'); a.href=L.url; a.textContent=L.btn;
  openUiModal('link-modal');
  logInteraction(id,'ver');
}
// FASE 81 (F47): pantalla "Animate a volar" en la sala de embarque, frente a la
// puerta A7 (para mirar mientras se espera). Sin logos de la aerolínea: sólo
// el nombre de la serie y la atribución en texto.
function buildAerolineasScreen(){
  scene.updateMatrixWorld(true);
  const spots=[{x:-5.8,z:-12.2,ry:0.35},{x:-12.6,z:-6.5,ry:Math.PI/2},{x:12.6,z:-6.5,ry:-Math.PI/2}];
  const sp=spots.find(p=>_floorIsFree(p.x,p.z,1.1)&&_floorIsFree(p.x+Math.sin(p.ry)*1.4,p.z+Math.cos(p.ry)*1.4,0.6))||spots[0];
  _standSign({id:'aerolineas',x:sp.x,z:sp.z,ry:sp.ry,w:2.2,h:1.35,icon:'▶️',text:'Animate a volar · Videos',color:'#2f6fb5',label:'Ver la biblioteca audiovisual "Animate a volar"',onTrigger:()=>openLinkModal('aerolineas'),frame:0x10223a,radius:2.8,
    tex:_ckTex(1000,620,(c)=>{
      const gr=c.createLinearGradient(0,0,0,620); gr.addColorStop(0,'#123a66'); gr.addColorStop(1,'#0b2240'); c.fillStyle=gr; c.fillRect(0,0,1000,620);
      c.fillStyle='#9fd3ff'; c.font='26px Arial'; c.textAlign='center'; c.fillText('BIBLIOTECA AUDIOVISUAL',500,58);
      c.fillStyle='#ffffff'; c.font='bold 74px Georgia'; c.fillText('Animate a volar',500,140);
      c.fillStyle='#cfe3f7'; c.font='30px Arial'; c.fillText('Recursos audiovisuales de Aerolíneas Argentinas',500,188,940);
      // Botón de reproducir
      c.fillStyle='rgba(255,255,255,0.12)'; c.beginPath(); c.arc(500,300,70,0,Math.PI*2); c.fill();
      c.fillStyle='#ffffff'; c.beginPath(); c.moveTo(478,262); c.lineTo(478,338); c.lineTo(540,300); c.closePath(); c.fill();
      // Cuatro episodios (por rol)
      [['✈️','Copiloto'],['💬','Psicólogo'],['🧑‍✈️','Tripulante de cabina'],['🛄','Personal de tierra']].forEach(([ic,t],i)=>{ const x=40+i*235, y=400;
        c.fillStyle='#1c3f68'; c.fillRect(x,y,215,120); c.fillStyle='#fff'; c.font='40px Arial'; c.fillText(ic,x+107,y+52);
        c.font='bold 22px Arial'; c.fillStyle='#e6f1fb'; c.fillText('Episodio '+(i+1),x+107,y+86); c.font='19px Arial'; c.fillStyle='#9fc6e4'; c.fillText(t,x+107,y+110,205); });
      c.fillStyle='#9fc6e4'; c.font='20px Arial'; c.fillText('Contenido externo en YouTube · Tocá para ver  →',500,592); })});
}
// Cartel de pie genérico (marco, parantes, lámina dibujada, aviso flotante)
function _standSign(o){
  const g=new THREE.Group(); g.name=o.id+'Sign';
  g.position.set(o.x,0.09,o.z); g.rotation.y=o.ry||0;
  const W=o.w||1.44, Hh=o.h||1.66, top=0.6+Hh;
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,hh,d,col,px,py,pz,r,m)=>{ const q=new THREE.Mesh(new THREE.BoxGeometry(w,hh,d),mkStd(col,r==null?0.4:r,m||0)); q.position.set(px,py+hh/2,pz); q.castShadow=true; q.receiveShadow=true; parts.add(q); return q; };
  B(W+0.06,0.05,0.5,0x4a5058,0,0,0,0.5,0.3);
  [-(W/2-0.04),W/2-0.04].forEach(dx=>B(0.06,top+0.04,0.06,0x9aa3ab,dx,0.05,0,0.3,0.6));
  B(W,Hh,0.06,o.frame||0x1f3a56,0,0.6,-0.02,0.5,0.1);
  _optimizeCharacter(parts);
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(W-0.12,Hh-0.15),new THREE.MeshBasicMaterial({map:o.tex,color:0xd2d2d2}));
  scr.position.set(0,0.6+Hh/2,0.015); g.add(scr);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(W,top,0.5),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,top/2,0); g.add(hit);
  const my=top+0.55;
  const mk=_markerSprite(o.icon,o.text,o.color); mk.position.set(0,my,0.1); mk.scale.multiplyScalar(0.85); g.add(mk);
  scene.add(g);
  const ry=o.ry||0, ix=o.x+Math.sin(ry)*1.4, iz=o.z+Math.cos(ry)*1.4;
  addInteractable({id:o.id,x:ix,z:iz,radius:o.radius||2.5,icon:o.icon,label:o.label,root:g,marker:mk,markerBaseY:my,onTrigger:o.onTrigger});
  return g;
}
function _signHeader(c,W,col,l1,l2){ c.fillStyle=col; c.fillRect(0,0,W,116); c.fillStyle='#fff'; c.textAlign='center'; c.font='bold 40px Arial'; c.fillText(l1,W/2,l2?52:72,W-30); if(l2) c.fillText(l2,W/2,98,W-30); }
function buildInfoSigns(){
  // RENAPER: DNI y pasaporte
  _standSign({id:'renaper',x:13.6,z:51,ry:-Math.PI/2,icon:'🛂',text:'DNI y Pasaporte',color:'#2f8fd8',label:'Trámites de DNI y Pasaporte',onTrigger:()=>openLinkModal('renaper'),
    tex:_ckTex(560,640,(c)=>{ c.fillStyle='#f4f8fc'; c.fillRect(0,0,560,640); _signHeader(c,560,'#2f8fd8','Trámites de','DNI y Pasaporte');
      c.save(); c.translate(150,300); c.rotate(-0.08); c.fillStyle='#ffffff'; c.strokeStyle='#9fb6cc'; c.lineWidth=4; c.fillRect(-120,-75,240,150); c.strokeRect(-120,-75,240,150);
      c.fillStyle='#cfe0f0'; c.fillRect(-105,-55,70,90); c.fillStyle='#8aa6c0'; c.beginPath(); c.arc(-70,-22,17,0,Math.PI*2); c.fill(); c.fillRect(-92,2,44,26);
      c.fillStyle='#9fb6cc'; [-45,-20,5,30].forEach(y=>c.fillRect(-20,y,120,9)); c.restore();
      c.save(); c.translate(395,310); c.rotate(0.1); c.fillStyle='#1f3a6b'; c.fillRect(-80,-110,160,220); c.strokeStyle='#d6b24a'; c.lineWidth=4; c.beginPath(); c.arc(0,-10,38,0,Math.PI*2); c.stroke();
      c.fillStyle='#d6b24a'; c.font='bold 20px Arial'; c.textAlign='center'; c.fillText('PASAPORTE',0,72); c.restore();
      c.fillStyle='#1a2e42'; c.textAlign='center'; c.font='bold 30px Arial'; c.fillText('Renovación y turnos',280,500); c.font='24px Arial'; c.fillStyle='#4a6680'; c.fillText('en el sitio oficial',280,538);
      c.fillStyle='#2f8fd8'; c.font='bold 26px Arial'; c.fillText('RENAPER  →',280,600); })});
  // Mapa del aeropuerto (de pie, mirando a quien entra)
  const mapT=_ckTex(1200,700,(c)=>drawTerminalMap(c,1200,700,{x:-7,z:50}));
  _standSign({id:'map',x:-7,z:50,ry:0,w:2.5,h:1.5,icon:'🗺️',text:'Mapa del aeropuerto',color:'#3fc5e8',label:'Ver el mapa del aeropuerto',onTrigger:openMapModal,frame:0x0f2340,tex:mapT});
  // Farmacia: psicofármacos
  _standSign({id:'farmacia',x:12.4,z:19.8,ry:-Math.PI/2,w:1.0,h:1.4,icon:'💊',text:'Sobre medicamentos',color:'#1a9050',label:'Leer sobre medicamentos',onTrigger:()=>openLinkModal('farmacia'),frame:0x0e2018,
    tex:_ckTex(400,560,(c)=>{ c.fillStyle='#f3faf5'; c.fillRect(0,0,400,560); _signHeader(c,400,'#1a9050','Psicofármacos');
      c.fillStyle='#1a2e42'; c.textAlign='center'; c.font='bold 26px Arial'; c.fillText('Leé sobre',200,160); c.fillText('tu medicación',200,194);
      [[110,290,'#5fb3e8'],[200,270,'#f2c230'],[290,300,'#e0857a']].forEach(([x,y,col])=>{ c.save(); c.translate(x,y); c.rotate(-0.5); c.fillStyle=col; c.beginPath(); c.ellipse(0,0,46,20,0,0,Math.PI*2); c.fill(); c.fillStyle='rgba(255,255,255,0.6)'; c.fillRect(-1,-20,3,40); c.restore(); });
      c.fillStyle='#4a6680'; c.font='22px Arial'; c.fillText('Información educativa',200,400); c.fillText('del consultorio',200,430);
      c.fillStyle='#1a9050'; c.font='bold 24px Arial'; c.fillText('Tocá para leer  →',200,510); })});
  // Zona de embarque: Medicina Aeronáutica para pasajeros
  _standSign({id:'medaero',x:6,z:-16,ry:0,icon:'🩺',text:'Medicina Aeronáutica',color:'#16324a',label:'Medicina Aeronáutica para pasajeros',onTrigger:()=>openLinkModal('medaero'),frame:0x16324a,
    tex:_ckTex(560,640,(c)=>{ c.fillStyle='#f4f8fc'; c.fillRect(0,0,560,640); _signHeader(c,560,'#16324a','Medicina Aeronáutica','para pasajeros');
      c.save(); c.translate(280,250); c.fillStyle='#d9e8f5'; c.beginPath(); c.arc(0,0,92,0,Math.PI*2); c.fill();
      c.fillStyle='#16324a'; c.beginPath(); c.ellipse(0,0,74,12,-0.35,0,Math.PI*2); c.fill(); c.save(); c.rotate(-0.35); c.fillRect(-14,-50,22,100); c.fillRect(46,-26,12,52); c.restore();
      c.fillStyle='#e05a5a'; c.beginPath(); c.moveTo(40,70); c.bezierCurveTo(10,48,22,26,40,40); c.bezierCurveTo(58,26,70,48,40,70); c.fill(); c.restore();
      c.fillStyle='#1a2e42'; c.textAlign='left'; c.font='bold 26px Arial'; ['✓ Viajar con medicación','✓ Oídos y presión','✓ Circulación e hidratación'].forEach((t,i)=>c.fillText(t,70,420+i*42));
      c.fillStyle='#2f78c8'; c.textAlign='center'; c.font='bold 26px Arial'; c.fillText('Leé más  →',280,600); })});
  // FASE 71: Sala de equipajes, junto a la salida: "Te Paso a Buscar" (próximamente)
  _standSign({id:'tepaso',x:10.6,z:-190.4,ry:0,w:1.5,h:1.7,icon:'🤝',text:'Te Paso a Buscar · Próximamente',color:'#7a4fc8',label:'Conocer "Te Paso a Buscar"',onTrigger:()=>openLinkModal('tepaso'),frame:0x2a1d4a,
    tex:_ckTex(560,640,(c)=>{ c.fillStyle='#f6f3fc'; c.fillRect(0,0,560,640); _signHeader(c,560,'#7a4fc8','Te Paso a Buscar');
      c.fillStyle='#2a1d4a'; c.textAlign='center'; c.font='bold 34px Arial'; c.fillText('Estás acompañado.',280,172);
      c.fillStyle='#5a4a78'; c.font='23px Arial'; c.fillText('Un Operador de Apoyo Inmediato',280,214); c.fillText('puede ir a encontrarte',280,244);
      // Dos figuras que se encuentran en la vereda
      c.save(); c.translate(280,350); c.fillStyle='#e7defa'; c.beginPath(); c.arc(0,0,82,0,Math.PI*2); c.fill();
      [[-30,'#7a4fc8'],[30,'#2e9e7a']].forEach(([dx,col])=>{ c.fillStyle=col; c.beginPath(); c.arc(dx,-30,16,0,Math.PI*2); c.fill(); c.beginPath(); c.ellipse(dx,22,22,36,0,0,Math.PI*2); c.fill(); });
      c.fillStyle='#f2c230'; c.beginPath(); c.moveTo(0,4); c.bezierCurveTo(-16,-8,-10,-22,0,-14); c.bezierCurveTo(10,-22,16,-8,0,4); c.fill(); c.restore();
      // Franja PRÓXIMAMENTE
      c.save(); c.translate(280,500); c.rotate(-0.06); c.fillStyle='#f2c230'; c.fillRect(-250,-36,500,72);
      c.fillStyle='#2a1d4a'; c.font='bold 46px Arial'; c.fillText('PRÓXIMAMENTE',0,16); c.restore();
      c.fillStyle='#7a4fc8'; c.font='bold 24px Arial'; c.fillText('Tocá para conocerlo  →',280,604); })});
}


// ─── FASE 67: CENTRO VIRTUAL DE SALUD MENTAL ────────────────
// Cartel junto al consultorio con una vista previa dibujada del sitio de
// profesionales asociados; al tocarlo, un panel la muestra en grande y lleva
// al sitio (otra pestaña). La página no se puede embeber, por eso es un dibujo.
function drawSaludMentalPreview(c,W,H){
  const k=W/800;
  const RR=(x,y,w,h,r)=>{ c.beginPath(); if(c.roundRect) c.roundRect(x,y,w,h,r); else c.rect(x,y,w,h); };
  c.fillStyle='#0f2340'; c.fillRect(0,0,W,H);
  c.fillStyle='#0b1a30'; c.fillRect(0,0,W,46*k); c.fillStyle='#e9eef5'; c.font=`bold ${15*k}px Arial`; c.textAlign='left';
  c.fillText('Dr. Pedro Nicolas Dagnino | Consultorio de Psiquiatría y Medicina Aeronáutica',18*k,28*k,W*0.8);
  c.fillStyle='#1d3557'; RR(18*k,62*k,150*k,24*k,12*k); c.fill();
  c.fillStyle='#4ade80'; c.beginPath(); c.arc(32*k,74*k,4*k,0,Math.PI*2); c.fill();
  c.fillStyle='#e9eef5'; c.font=`${11*k}px Arial`; c.fillText('Equipo profesional asociado',42*k,78*k);
  c.fillStyle='#ffffff'; c.font=`bold ${44*k}px Arial`; c.fillText('Salud mental',18*k,138*k);
  c.fillStyle='#c9d6e6'; c.font=`${15*k}px Arial`;
  c.fillText('Red de profesionales con quienes se articulan derivaciones e',18*k,170*k); c.fillText('interconsultas, con un abordaje ético, humano e integral.',18*k,190*k);
  const cx=18*k, cy=220*k, cw=W-36*k, ch=H-cy-14*k;
  c.fillStyle='#f6f8fb'; c.fillRect(cx,cy,cw,ch);
  c.fillStyle='#16324a'; c.font=`bold ${19*k}px Arial`; c.fillText('Profesionales asociados',cx+18*k,cy+32*k);
  c.fillStyle='#6b7f95'; c.font=`${12*k}px Arial`; c.fillText('Seleccioná "Contacto" para acceder al canal oficial del profesional.',cx+18*k,cy+52*k);
  c.fillStyle='#fdf1d8'; c.fillRect(cx+16*k,cy+64*k,cw-32*k,26*k); c.fillStyle='#8a5a12'; c.font=`${11*k}px Arial`;
  c.fillText('Nota: el listado es informativo. La disponibilidad y los turnos dependen de cada profesional.',cx+26*k,cy+81*k,cw-50*k);
  const roles=['Licenciada en Psicología','Médica Especialista en Psiquiatría','Licenciado en Psicología','Médica Especialista en Psiquiatría'];
  roles.forEach((r,i)=>{ const y=cy+104*k+i*64*k; if(y+54*k>cy+ch) return;
    c.fillStyle='#ffffff'; c.fillRect(cx+16*k,y,cw-32*k,54*k); c.strokeStyle='#e3e9f0'; c.lineWidth=1; c.strokeRect(cx+16*k,y,cw-32*k,54*k);
    c.fillStyle=['#c7d7ea','#d9cfe8','#cfe3d6','#ecd9c9'][i]; c.beginPath(); c.arc(cx+46*k,y+27*k,19*k,0,Math.PI*2); c.fill();
    c.fillStyle='#8aa1b8'; c.beginPath(); c.arc(cx+46*k,y+22*k,7*k,0,Math.PI*2); c.fill(); c.fillRect(cx+35*k,y+31*k,22*k,9*k);
    c.fillStyle='#16324a'; c.fillRect(cx+76*k,y+15*k,150*k,9*k);
    c.fillStyle='#6b7f95'; c.font=`${12*k}px Arial`; c.fillText(r,cx+76*k,y+42*k);
    c.fillStyle='#0f2340'; c.fillRect(cx+cw-150*k,y+14*k,118*k,26*k); c.fillStyle='#fff'; c.font=`bold ${11*k}px Arial`; c.textAlign='center'; c.fillText('Contacto',cx+cw-91*k,y+31*k); c.textAlign='left'; });
}
function buildSaludMentalSign(){
  scene.updateMatrixWorld(true);
  const spots=[{x:-12,z:-2.2},{x:-12,z:-12.6},{x:-11,z:-13},{x:12,z:-12.6}];
  const sp=spots.find(p=>_floorIsFree(p.x,p.z,0.7)&&_floorIsFree(p.x+(p.x<0?1.4:-1.4),p.z,0.5))||spots[0];
  const ry=sp.x<0?Math.PI/2:-Math.PI/2;
  _standSign({id:'saludmental',x:sp.x,z:sp.z,ry,w:1.7,h:1.7,icon:'💚',text:'Centro virtual de Salud Mental',color:'#2e9e7a',label:'Ver el Centro virtual de Salud Mental',onTrigger:openSaludMentalModal,frame:0x0f2340,
    tex:_ckTex(600,600,(c)=>{ c.fillStyle='#eaf6f1'; c.fillRect(0,0,600,600);
      c.fillStyle='#2e9e7a'; c.fillRect(0,0,600,104); c.fillStyle='#fff'; c.textAlign='center'; c.font='bold 36px Arial'; c.fillText('Centro virtual de',300,46); c.fillText('Salud Mental',300,88);
      c.fillStyle='#1b2430'; c.fillRect(46,128,508,348);
      const pv=document.createElement('canvas'); pv.width=800; pv.height=540; drawSaludMentalPreview(pv.getContext('2d'),800,540);
      c.drawImage(pv,56,138,488,328);
      c.fillStyle='#16324a'; c.textAlign='center'; c.font='bold 26px Arial'; c.fillText('Psicólogos y psiquiatras asociados',300,522);
      c.fillStyle='#2e9e7a'; c.font='bold 26px Arial'; c.fillText('Tocá para ver  →',300,568); })});
}
function openSaludMentalModal(){
  const cv=document.createElement('canvas'); cv.width=800; cv.height=540; drawSaludMentalPreview(cv.getContext('2d'),800,540);
  document.getElementById('sm-preview').src=cv.toDataURL('image/png');
  openUiModal('sm-modal');
  logInteraction('saludmental','ver');
}

// ─── FASE 66: MAPA DE LA TERMINAL (estilo plano de aeropuerto, dibujo propio) ──
function drawTerminalMap(c,W,Hh,here){
  c.fillStyle='#0f2340'; c.fillRect(0,0,W,Hh);
  c.fillStyle='#e9eef5'; c.fillRect(0,0,W,96);
  c.fillStyle='#16324a'; c.textAlign='left'; c.font='bold 40px Arial'; c.fillText('Terminal AeroCalma',36,52); c.font='24px Arial'; c.fillStyle='#4a6680'; c.fillText('Mapa del aeropuerto · Airport map',36,84);
  // Proyección: entrada a la izquierda, puerta A7 a la derecha; -x arriba
  const X0=360, Y0=210, S=9.4, P=(x,z)=>[X0+(56-z)*S, Y0+(x+17)*S];
  const R=(x0,x1,z0,z1,col)=>{ const [a,b]=P(x0,z0), [cc,d]=P(x1,z1); c.fillStyle=col; c.fillRect(Math.min(a,cc),Math.min(b,d),Math.abs(cc-a),Math.abs(d-b)); };
  R(-17,17,56,14,'#8fb6de');        // área pública
  R(-17,17,14,-21.6,'#6b7fb8');     // sólo pasajeros
  R(-6,6,-15,-21.6,'#3fc5e8');      // pre embarque (puerta A7)
  [-1,1].forEach(side=>[-2,-1,1,2].forEach(i=>R(i*5.5-2.3,i*5.5+2.3,28+side*2.8+0.8,28+side*2.8-0.8,'#f2c230')));   // mostradores
  R(-5,5,9,7,'#f59e0b');            // control de seguridad
  // Manga y avión
  c.strokeStyle='#cfd8e3'; c.lineWidth=10; const [ja,jb]=P(0,-21.6), [jc,jd]=P(0,-27); c.beginPath(); c.moveTo(ja,jb); c.lineTo(jc,jd); c.stroke();
  const [pa,pb]=P(0,-30); c.fillStyle='#e9eef5'; c.beginPath(); c.ellipse(pa+60,pb,80,22,0,0,Math.PI*2); c.fill(); c.fillRect(pa+40,pb-80,30,160); c.fillStyle='#0f2340'; c.font='bold 18px Arial'; c.textAlign='center'; c.fillText('✈',pa+60,pb+6);
  // Contorno
  const [o1,o2]=P(-17,56), [o3,o4]=P(17,-21.6); c.strokeStyle='#e9eef5'; c.lineWidth=3; c.strokeRect(o1,o2,o3-o1,o4-o2);
  // Nombres de zonas
  c.fillStyle='#0f2340'; c.font='bold 17px Arial'; c.textAlign='center';
  [['ENTRADA',0,50],['CHECK-IN',0,33],['SEGURIDAD',0,12.5],['SALA DE|EMBARQUE',0,-6],['A7',0,-18.5]].forEach(([t,x,z])=>{ const [a,b]=P(x,z); t.split('|').forEach((ln,i,arr)=>c.fillText(ln,a,b+6+(i-(arr.length-1)/2)*20)); });
  // Íconos
  c.font='26px "Segoe UI Emoji",sans-serif';
  [['🚻',-15,32],['🛩️',-12,20],['☕',-7,-14.5],['💊',14.5,15],['🩺',-14.5,-7],['ℹ️',0,45],['🕹️',13.6,40],['🧳',-13.6,46.5],['🛂',13.6,46.5],['🍽️',14.5,-5],['📰',-14.5,-21]].forEach(([ic,x,z])=>{ const [a,b]=P(x,z); c.fillStyle='rgba(255,255,255,0.92)'; c.beginPath(); c.arc(a,b,17,0,Math.PI*2); c.fill(); c.fillStyle='#000'; c.fillText(ic,a,b+9); });
  // Leyenda
  c.textAlign='left'; c.font='bold 20px Arial';
  [['#8fb6de','Área pública','Public area'],['#6b7fb8','Sólo pasajeros','Passengers only'],['#f2c230','Check-in','Check-in counters'],['#f59e0b','Control de seguridad','Security'],['#3fc5e8','Pre embarque · A7','Boarding gate'],['#8bd35a','Llegadas (Madrid)','Arrivals']].forEach(([col,a,b],i)=>{
    const y=150+i*64; c.fillStyle=col; c.fillRect(36,y,30,30); c.fillStyle='#ffffff'; c.font='bold 20px Arial'; c.fillText(a,80,y+16); c.fillStyle='#a9bdd3'; c.font='16px Arial'; c.fillText(b,80,y+36); });
  c.fillStyle='#a9bdd3'; c.font='16px Arial'; c.fillText('🚻 Baños  🛩️ Info aeronáutica  ☕ Café  💊 Farmacia  🩺 Consultorio',36,560,W-60); c.fillText('🕹️ Simulador  🧳 Maleta  🛂 DNI/Pasaporte  ℹ️ Informes',36,588);
  // Estás acá
  if(here){ const [a,b]=P(here.x,here.z); c.fillStyle='#e53935'; c.beginPath(); c.arc(a,b,11,0,Math.PI*2); c.fill(); c.strokeStyle='#fff'; c.lineWidth=3; c.stroke();
    c.fillStyle='#ffffff'; c.font='bold 18px Arial'; c.textAlign='left'; c.fillText('Estás acá',a+16,b-12); }
  c.fillStyle='#6f87a3'; c.font='14px Arial'; c.textAlign='right'; c.fillText('Plano ilustrativo · AeroCalma',W-24,Hh-20);
}
function openMapModal(){
  const cv=document.createElement('canvas'); cv.width=1200; cv.height=700;
  const p=camera.position; drawTerminalMap(cv.getContext('2d'),1200,700,p.z>-22&&p.z<56?{x:p.x,z:p.z}:null);
  document.getElementById('map-img').src=cv.toDataURL('image/png');
  openUiModal('map-modal');
  logInteraction('mapa','ver');
}

// ─── FASE 65: CARTEL "CÓMO ARMAR UNA MALETA DE FORMA INTELIGENTE" ──
// Al inicio del hall: un cartel de pie con una valija abierta dibujada. Abre el
// juego 26 de los juegos del consultorio en otra pestaña.
const PACKING_URL='https://juegosconsultoriodagnino.netlify.app/juego26';
function buildPackingSign(){
  scene.updateMatrixWorld(true);
  const spots=[{x:-13.6,z:46.5},{x:13.6,z:46.5},{x:-6,z:46}];
  const spot=spots.find(p=>_floorIsFree(p.x,p.z,0.7))||spots[0];
  const face=spot.x<-8?1:spot.x>8?-1:0;
  const g=new THREE.Group(); g.name='packingSign';
  g.position.set(spot.x,0.09,spot.z); g.rotation.y=face*Math.PI/2;
  const parts=new THREE.Group(); g.add(parts);
  const B=(w,h,d,col,px,py,pz,r,m)=>{ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,r==null?0.4:r,m||0)); o.position.set(px,py+h/2,pz); o.castShadow=true; o.receiveShadow=true; parts.add(o); return o; };
  B(1.5,0.05,0.5,0x4a5058,0,0,0,0.5,0.3);                     // base
  [-0.68,0.68].forEach(dx=>B(0.06,2.3,0.06,0x9aa3ab,dx,0.05,0,0.3,0.6));   // parantes
  B(1.44,1.66,0.06,0x1f3a56,0,0.6,-0.02,0.5,0.1);             // marco
  _optimizeCharacter(parts);
  const st=tex(560,640,(ctx)=>{
    ctx.fillStyle='#fdf8ee'; ctx.fillRect(0,0,560,640);
    ctx.fillStyle='#e07a3a'; ctx.fillRect(0,0,560,116);
    ctx.fillStyle='#ffffff'; ctx.textAlign='center'; ctx.font='bold 40px Arial'; ctx.fillText('Cómo armar una maleta',280,52); ctx.fillText('de forma inteligente',280,98);
    // Valija abierta (dibujo propio)
    ctx.save(); ctx.translate(280,300);
    ctx.fillStyle='#2f5f8a'; ctx.fillRect(-170,-110,340,40);                              // tapa abierta
    ctx.fillStyle='#3f7cb3'; ctx.fillRect(-180,-70,360,190);                              // cuerpo
    ctx.fillStyle='#e9eef3'; ctx.fillRect(-164,-56,328,162);                              // interior
    [['#f2c230',-150,-44,90,40],['#7fb5b3',-52,-44,110,40],['#c98f8f',66,-44,84,40],      // ropa enrollada
     ['#8fb59a',-150,4,130,46],['#b2a2c9',-12,4,72,46],['#d8b77c',68,4,82,46],
     ['#9cc3e6',-150,58,300,36]].forEach(([col,x,y,w,hh])=>{ ctx.fillStyle=col; ctx.beginPath(); ctx.roundRect?ctx.roundRect(x,y,w,hh,14):ctx.rect(x,y,w,hh); ctx.fill(); });
    ctx.strokeStyle='rgba(0,0,0,0.12)'; ctx.lineWidth=3; for(let i=0;i<5;i++){ ctx.beginPath(); ctx.moveTo(-140+i*20,-40); ctx.lineTo(-140+i*20,-8); ctx.stroke(); }
    ctx.fillStyle='#24486b'; ctx.fillRect(-40,120,80,14); ctx.fillRect(-150,120,20,22); ctx.fillRect(130,120,20,22);
    ctx.restore();
    ctx.fillStyle='#1a2e42'; ctx.font='bold 28px Arial'; ctx.fillText('✓ Enrollá la ropa',280,488);
    ctx.fillText('✓ Lo pesado, abajo',280,526); ctx.fillText('✓ Líquidos de 100 ml',280,564);
    ctx.fillStyle='#e07a3a'; ctx.font='bold 26px Arial'; ctx.fillText('¡Jugá y aprendé!  →',280,614);
  });
  st.encoding=THREE.sRGBEncoding;
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(1.32,1.51),new THREE.MeshBasicMaterial({map:st,color:0xd2d2d2}));
  scr.position.set(0,1.48,0.015); g.add(scr);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(1.5,2.3,0.5),new THREE.MeshBasicMaterial({visible:false})); hit.position.set(0,1.2,0); g.add(hit);
  const mk=_markerSprite('🧳','Maleta inteligente','#e07a3a'); mk.position.set(0,2.85,0.1); mk.scale.multiplyScalar(0.85); g.add(mk);
  scene.add(g);
  const ix=face?spot.x+face*1.4:spot.x, iz=face?spot.z:spot.z+1.4;
  addInteractable({id:'packing',x:ix,z:iz,radius:2.5,icon:'🧳',label:'Cómo armar una maleta inteligente',
    root:g,marker:mk,markerBaseY:2.85,onTrigger:openPackingModal});
}
function openPackingModal(){
  openUiModal('packing-modal');
  logInteraction('maleta','ver');
}
function openFlightSimModal(){
  openUiModal('flightsim-modal');
  logInteraction('simulador','ver');
}
function openDonationModal(){
  if(window.AERO_PLAY_APP) return;   // FASE 137
  document.getElementById('donation-alias').textContent=MP_ALIAS;
  document.getElementById('donation-copied').classList.add('hidden');
  openUiModal('donation-modal');
  logInteraction('aporte','ver');
}
function copyDonationAlias(){
  const done=()=>{ document.getElementById('donation-copied').classList.remove('hidden'); playUiTone('success'); logInteraction('aporte','copiar-alias'); };
  if(navigator.clipboard&&window.isSecureContext){ navigator.clipboard.writeText(MP_ALIAS).then(done,()=>_legacyCopy(MP_ALIAS)&&done()); }
  else if(_legacyCopy(MP_ALIAS)) done();
}
function _legacyCopy(text){
  try{ const ta=document.createElement('textarea'); ta.value=text; ta.style.position='fixed'; ta.style.opacity='0'; document.body.appendChild(ta); ta.select(); const ok=document.execCommand('copy'); document.body.removeChild(ta); return ok; }catch(e){ return false; }
}

// ─── FASE 36: OPTIMIZACIÓN DE GEOMETRÍA Y MATERIALES ───────
// Objetivo: menos llamadas de dibujo y menos memoria de GPU, sin cambiar
// nada de lo que se ve. Caídas de FPS = tirones de cámara = mareo.
//  · Personajes: cada uno tenía ~75 mallas sueltas. Se fusionan las piezas
//    fijas de cada parte (torso, cada pierna, cada brazo, cabeza) por material.
//    Los grupos animados (isLeg/isArm/isHead) quedan intactos.
//  · Props hechos con box()/cyl(): nadie guarda la referencia → son fijos.
//    Se fusionan por material en franjas de 16 m (sigue habiendo frustum culling).
//  · Materiales y geometrías idénticos se comparten en toda la escena.
//  · Piezas < 5 cm no proyectan sombra (el texel de la sombra mide ~8 cm).
const _staticProps=new WeakSet();
const OPT_TINY_SHADOW=0.05;
const _baseOnBeforeCompile=THREE.Material.prototype.onBeforeCompile;

function _matKey(m){
  if(!m || Array.isArray(m)) return null;
  if(!(m.isMeshStandardMaterial||m.isMeshLambertMaterial||m.isMeshBasicMaterial)) return null;
  if(m.isMeshPhysicalMaterial||m.transparent||m.onBeforeCompile!==_baseOnBeforeCompile) return null;
  if(Object.keys(m.userData).length) return null;
  // Con brillo propio: los módulos de carteles los atenúan en modo calma → no tocar
  if(m.emissive && (m.emissive.r+m.emissive.g+m.emissive.b)>0 && m.emissiveIntensity>0) return null;
  const id=t=>t?t.uuid:'-';
  return [m.type,m.color.getHexString(),m.roughness,m.metalness,m.emissive?m.emissive.getHexString():'',
    id(m.map),id(m.normalMap),id(m.roughnessMap),id(m.envMap),m.envMapIntensity,m.side,m.flatShading,
    m.vertexColors,m.polygonOffset,m.polygonOffsetFactor,m.polygonOffsetUnits,m.depthWrite,m.depthTest,
    m.alphaTest,m.fog,m.toneMapped,m.visible,m.opacity].join('|');
}

// Une geometrías (posición/normal/uv) ya transformadas a un mismo espacio.
function _mergeParts(parts){
  const hasUV=parts.every(p=>p.geo.attributes.uv);
  let nv=0, ni=0;
  parts.forEach(p=>{ const g=p.geo; nv+=g.attributes.position.count; ni+=g.index?g.index.count:g.attributes.position.count; });
  const pos=new Float32Array(nv*3), nor=new Float32Array(nv*3), uv=hasUV?new Float32Array(nv*2):null;
  const col=parts[0].color?new Float32Array(nv*3):null;
  const idx=nv>65535?new Uint32Array(ni):new Uint16Array(ni);
  const v=new THREE.Vector3(), nm=new THREE.Matrix3();
  let vo=0, io=0;
  parts.forEach(({geo,matrix,color})=>{
    const P=geo.attributes.position, N=geo.attributes.normal, U=geo.attributes.uv;
    nm.getNormalMatrix(matrix);
    for(let i=0;i<P.count;i++){
      const j=(vo+i)*3;
      v.fromBufferAttribute(P,i).applyMatrix4(matrix); pos[j]=v.x; pos[j+1]=v.y; pos[j+2]=v.z;
      v.fromBufferAttribute(N,i).applyMatrix3(nm).normalize(); nor[j]=v.x; nor[j+1]=v.y; nor[j+2]=v.z;
      if(uv){ uv[(vo+i)*2]=U.getX(i); uv[(vo+i)*2+1]=U.getY(i); }
      if(col){ col[j]=color.r; col[j+1]=color.g; col[j+2]=color.b; }
    }
    if(geo.index){ const I=geo.index.array; for(let i=0;i<I.length;i++) idx[io+i]=I[i]+vo; io+=I.length; }
    else { for(let i=0;i<P.count;i++) idx[io+i]=vo+i; io+=P.count; }
    vo+=P.count;
  });
  const out=new THREE.BufferGeometry();
  out.setAttribute('position',new THREE.BufferAttribute(pos,3));
  out.setAttribute('normal',new THREE.BufferAttribute(nor,3));
  if(uv) out.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  if(col) out.setAttribute('color',new THREE.BufferAttribute(col,3));
  out.setIndex(new THREE.BufferAttribute(idx,1));
  out.computeBoundingSphere();
  return out;
}

function _canMerge(o){
  if(!o.isMesh||o.isInstancedMesh||o.isSkinnedMesh||o.children.length) return false;
  if(Object.keys(o.userData).length||o.name||!o.visible||o.morphTargetInfluences) return false;
  const g=o.geometry;
  // Los grupos (caras de Box/Cylinder) solo importan con material múltiple, que acá se excluye
  if(!g||!g.isBufferGeometry||Array.isArray(o.material)||!g.attributes.position||!g.attributes.normal) return false;
  if(g.attributes.position.isInterleavedBufferAttribute||g.attributes.normal.isInterleavedBufferAttribute) return false;
  if(g.morphAttributes.position) return false;
  o.updateMatrix();
  return o.matrix.determinant()>0 && _matKey(o.material)!==null;
}

// Fusiona los hijos directos fusionables de `parent`, agrupados por clave.
function _mergeChildren(parent,keyOf){
  const buckets=new Map();
  parent.children.slice().forEach(o=>{
    if(!_canMerge(o)) return;
    const k=keyOf(o); if(k==null) return;
    if(!buckets.has(k)) buckets.set(k,[]);
    buckets.get(k).push(o);
  });
  let removed=0;
  buckets.forEach(list=>{
    if(list.length<2) return;
    const geo=_mergeParts(list.map(o=>({geo:o.geometry,matrix:o.matrix})));
    const m=new THREE.Mesh(geo,list[0].material);
    m.castShadow=list.some(o=>o.castShadow); m.receiveShadow=list.some(o=>o.receiveShadow);
    list.forEach(o=>{ parent.remove(o); o.geometry.dispose(); });
    parent.add(m); removed+=list.length-1;
  });
  return removed;
}

function _meshRadius(o){
  const g=o.geometry; if(!g.boundingSphere) g.computeBoundingSphere();
  const s=o.scale; return g.boundingSphere.radius*Math.max(Math.abs(s.x),Math.abs(s.y),Math.abs(s.z));
}

// Personajes: casi todas las piezas tienen un color propio (piel, pelo, ojos,
// ropa), así que se fusionan con el color guardado en cada vértice y un
// material blanco compartido por nivel de terminación: brillante / satinado /
// mate / muy mate, y metal sí o no. A esta escala la diferencia no se percibe.
const _ROUGH_LEVELS=[0.15,0.45,0.7,0.9];
const _nearestRough=r=>_ROUGH_LEVELS.reduce((a,b)=>Math.abs(b-r)<Math.abs(a-r)?b:a);
const _vcMats=new Map();
function _vcMaterial(type,rough,metal){
  const k=type+rough+'|'+metal;
  if(!_vcMats.has(k)){
    const m=type==='MeshLambertMaterial'
      ? new THREE.MeshLambertMaterial({color:0xffffff,vertexColors:true})
      : new THREE.MeshStandardMaterial({color:0xffffff,vertexColors:true,roughness:rough,metalness:metal});
    m.userData.vcShared=true; // no entra en la deduplicación general
    _vcMats.set(k,m);
  }
  return _vcMats.get(k);
}
function _optimizeCharacter(g){
  const containers=[]; g.traverse(o=>{ if(!o.isMesh) containers.push(o); });
  containers.forEach(c=>{
    const buckets=new Map();
    c.children.slice().forEach(o=>{
      if(!_canMerge(o)) return;
      const m=o.material;
      if(m.map||m.isMeshBasicMaterial||m.side!==THREE.FrontSide||m.vertexColors) return;
      const r=m.isMeshStandardMaterial?_nearestRough(m.roughness):0;
      const mt=m.isMeshStandardMaterial&&m.metalness>=0.3?0.5:0;
      const k=m.type+'|'+r+'|'+mt+'|'+o.receiveShadow;
      if(!buckets.has(k)) buckets.set(k,{type:m.type,r,mt,list:[]});
      buckets.get(k).list.push(o);
    });
    buckets.forEach(({type,r,mt,list})=>{
      if(list.length<2) return;
      const geo=_mergeParts(list.map(o=>({geo:o.geometry,matrix:o.matrix,color:o.material.color})));
      const mesh=new THREE.Mesh(geo,_vcMaterial(type,r,mt));
      mesh.castShadow=list.some(o=>o.castShadow); mesh.receiveShadow=list[0].receiveShadow;
      list.forEach(o=>{ c.remove(o); o.geometry.dispose(); o.material.dispose(); });
      c.add(mesh);
    });
  });
}

// Huella de contenido para detectar geometrías idénticas.
function _geoKey(g){
  if(!g||!g.isBufferGeometry||g.morphAttributes.position) return null;
  let h=2166136261>>>0;
  const mix=a=>{
    const arr=a.array, step=Math.max(1,Math.floor(arr.length/512));
    for(let i=0;i<arr.length;i+=step){ h^=Math.round(arr[i]*1e4); h=Math.imul(h,16777619)>>>0; }
    h^=arr.length; h=Math.imul(h,16777619)>>>0;
  };
  const names=Object.keys(g.attributes).sort();
  for(const n of names){ const a=g.attributes[n]; if(a.isInterleavedBufferAttribute) return null; mix(a); }
  if(g.index) mix(g.index);
  return names.join(',')+':'+(g.index?g.index.count:0)+':'+g.attributes.position.count+':'+h;
}

function _sceneStats(){
  const g=new Set(), m=new Set(); let meshes=0, casters=0;
  scene.traverse(o=>{ if(!o.isMesh) return; meshes++; if(o.castShadow) casters++; g.add(o.geometry); [].concat(o.material).forEach(x=>m.add(x)); });
  return {meshes,casters,geometries:g.size,materials:m.size};
}

// ── Luces según la GPU del dispositivo ──────────────────────
// Cada luz puntual ocupa ~4 "uniforms" del shader de cada material. Muchos
// celulares Android solo admiten 224–256 (las PC y los iPhone, 1024): con las
// ~69 luces del hall el shader no compila y la escena se ve en blanco, con
// solo carteles. Se conservan las luces que entran (las más influyentes) y se
// compensa con un poco de luz ambiente. En celular, además, máximo 12 por
// rendimiento.
let _ambientExtra=0;
function fitLightsToGPU(){
  const maxU=renderer.capabilities.maxFragmentUniforms||224;
  const pls=[]; scene.traverse(o=>{ if(o.isPointLight) pls.push(o); });
  let budget=Math.max(0,Math.floor((maxU-60-48)/4)); // ~60 del material + margen
  if(isMobile) budget=Math.min(budget,12);
  // FASE 83-A: en computadora, como máximo 24. Cada luz agranda TODOS los
  // sombreados: con 58 la carga tardaba ~5 s más (compilación en Windows/ANGLE).
  else budget=Math.min(budget,24);
  if(pls.length<=budget) return {kept:pls.length,removed:0,maxU};
  pls.sort((a,b)=>b.intensity*(b.distance||30)-a.intensity*(a.distance||30));
  const drop=pls.slice(budget);
  drop.forEach(l=>{ if(l.parent) l.parent.remove(l); });
  _ambientExtra=Math.min(0.12,0.03+drop.length*0.0015);
  return {kept:budget,removed:drop.length,maxU};
}

function optimizeSceneResources(){
  const t0=performance.now();
  const before=_sceneStats();

  // 1) Props fijos de box()/cyl(): fusionar por material en franjas de 16 m
  const mergedProps=_mergeChildren(scene,o=>{
    if(!_staticProps.has(o)) return null;
    return _matKey(o.material)+'|'+o.castShadow+'|'+o.receiveShadow+'|'+Math.floor(o.position.z/16)+'|'+Math.sign(o.position.x);
  });

  // 2) Compartir materiales idénticos
  const matPool=new Map(), deadMats=new Set();
  scene.traverse(o=>{
    if(!o.isMesh||Array.isArray(o.material)) return;
    const k=_matKey(o.material); if(k==null) return;
    const shared=matPool.get(k);
    if(!shared){ matPool.set(k,o.material); return; }
    if(shared!==o.material){ deadMats.add(o.material); o.material=shared; }
  });
  deadMats.forEach(m=>m.dispose());

  // 3) Compartir geometrías idénticas
  const geoPool=new Map(), deadGeos=new Set();
  scene.traverse(o=>{
    if(!o.isMesh||o.isInstancedMesh||o.isSkinnedMesh||Array.isArray(o.material)) return;
    const k=_geoKey(o.geometry); if(k==null) return;
    const shared=geoPool.get(k);
    if(!shared){ geoPool.set(k,o.geometry); return; }
    if(shared!==o.geometry){ deadGeos.add(o.geometry); o.geometry=shared; }
  });
  deadGeos.forEach(g=>g.dispose());

  // 4) Sombras: las piezas mínimas no se ven en el mapa de sombras
  scene.traverse(o=>{ if(o.isMesh&&o.castShadow&&!o.isInstancedMesh&&_meshRadius(o)<OPT_TINY_SHADOW) o.castShadow=false; });

  const after=_sceneStats();
  window._optReport={ms:Math.round(performance.now()-t0),mergedProps,sharedMats:deadMats.size,sharedGeos:deadGeos.size,before,after};
  console.info('[AeroCalma] optimización',window._optReport);
}

// ─── FASE 33: SENDERO DE TRÁNSITO Y DELIMITADORES ──────────
// Orienta al usuario de zona en zona sin carteles extra:
//  1) Franja central en el piso (x=0) desde la entrada hasta la puerta de
//     embarque, apenas más oscura que el granito, con barras direccionales y
//     un chevron cada 4 m que apunta hacia la zona siguiente (-Z).
//  2) En los tramos ENTRE zonas: postes separadores con cinta a ambos lados
//     y jardineras bajas en los extremos, para que el pasillo tenga bordes
//     físicos y no se sienta "flotar en el vacío".
// Todo es decorativo (el juego no tiene colisiones). Postes y jardineras solo
// se colocan si el lugar está libre (raycast) y fuera de los anillos de zona,
// así no se superponen con mostradores ni alteran la lógica de zonas.
const TRANSIT={
  stripWidth:1.6,
  stripFromZ:50,        // frente a la entrada
  stripToZ:-21.4,       // hasta el gate A7 (desde ahí sigue la manga)
  corridorHalfWidth:2.4,// postes a ±2.4 m del eje → pasillo de 4.8 m
  postSpacing:2.2,
  ringClearance:5.4,    // sin postes dentro del radio de las zonas (anillo r=4.8)
  zonesInOrder:['entrance','checkin','security','lounge','boarding'],
};

// ¿Hay un objeto (entre 0.25 y 3.5 m de alto) en (x,z) o a radio r?
function _floorIsFree(x,z,r){
  const rc=new THREE.Raycaster(); rc.camera=camera; // los Sprite lo necesitan
  const down=new THREE.Vector3(0,-1,0);
  const pts=[[0,0],[r,0],[-r,0],[0,r],[0,-r]];
  for(const [dx,dz] of pts){
    rc.set(new THREE.Vector3(x+dx,4,z+dz),down); rc.far=3.9;
    const hits=rc.intersectObjects(scene.children,true);
    for(const h of hits){
      const o=h.object, m=o.material;
      if(!o.visible || h.point.y<0.25 || h.point.y>3.5) continue;
      if(o.userData&&o.userData.isRing) continue;
      if(m&&m.transparent&&m.opacity<0.6) continue;
      let p=o, skip=false; while(p){ if(p.name==='lightShafts'){skip=true;break;} p=p.parent; }
      if(skip) continue;
      return false;
    }
  }
  return true;
}

function _nearZone(z){
  // -0.05: tolerancia para que los extremos del tramo (justo en el borde) cuenten como fuera
  return ZONE_DATA.some(zd=>Math.hypot(zd.position.x,zd.position.z-z)<TRANSIT.ringClearance-0.05);
}

function buildTransitGuide(){
  const A=window.AeroAssets;
  if(!A||!A.makeGuideStripTexture) return;
  // Las posiciones finales de los objetos (matrixWorld) recién se calculan al
  // primer render: sin esto el raycast ve todo amontonado en el origen.
  scene.updateMatrixWorld(true);
  const root=new THREE.Group(); root.name='transitGuide';

  // 1) Franja guía en el piso
  const len=TRANSIT.stripFromZ-TRANSIT.stripToZ;
  const tex=A.makeGuideStripTexture();
  tex.repeat.set(1,len/4);                        // un módulo cada 4 m
  tex.anisotropy=renderer.capabilities.getMaxAnisotropy();
  const stripMat=new THREE.MeshStandardMaterial({
    map:tex, roughness:0.2, metalness:0.05,        // mismo pulido que el piso del hall
    // Oscurece la textura ~35%: bajo el sol el piso claro satura y con el tono
    // original la franja se perdía (medido: mismo brillo que el piso).
    color:new THREE.Color(0.62,0.66,0.72),
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1
  });
  reflectiveFloorMats.push(stripMat);
  const strip=new THREE.Mesh(new THREE.PlaneGeometry(TRANSIT.stripWidth,len),stripMat);
  strip.rotation.x=-Math.PI/2;
  strip.position.set(0,0.095,(TRANSIT.stripFromZ+TRANSIT.stripToZ)/2);
  strip.receiveShadow=true;
  root.add(strip);

  // 2) Delimitadores en los tramos entre zonas consecutivas
  const zs=TRANSIT.zonesInOrder.map(id=>ZONE_DATA.find(z=>z.id===id)).filter(Boolean);
  for(let i=0;i<zs.length-1;i++){
    const from=zs[i].position.z-TRANSIT.ringClearance;
    const to=zs[i+1].position.z+TRANSIT.ringClearance;
    if(from-to<3) continue;                       // tramo demasiado corto
    if(zs[i].id==='security') continue;           // FASE 108: al salir de seguridad confundían (parecían otra fila)
    const n=Math.max(2,Math.round((from-to)/TRANSIT.postSpacing)+1);
    const step=(from-to)/(n-1);
    [-1,1].forEach(side=>{
      const x=side*TRANSIT.corridorHalfWidth;
      const ok=[];
      for(let k=0;k<n;k++){
        const z=from-k*step;
        ok[k]=!_nearZone(z)&&_floorIsFree(x,z,0.25);
        if(ok[k]){ const p=A.makeStanchion(); p.position.set(x,0.09,z); root.add(p); }
      }
      // Cinta solo entre postes consecutivos presentes
      for(let k=0;k<n-1;k++){
        if(!ok[k]||!ok[k+1]) continue;
        const b=A.makeBarrierBelt(step-0.08);
        b.position.set(x,0.09+b.position.y,from-(k+0.5)*step);
        root.add(b);
      }
      // Jardineras en los extremos del tramo, por fuera de la línea de postes
      [from,to].forEach(z=>{
        const px=x+side*0.55;
        if(!_nearZone(z)&&_floorIsFree(px,z,0.5)){
          const pl=A.makePlanter(); pl.position.set(px,0.09,z); root.add(pl);
        }
      });
    });
  }
  scene.add(root);
  return root;
}

// ─── CEILING ── Techo moderno con luminarias ───────
function buildCeiling(){
  // Textura de techo con paneles acústicos y luminarias
  const t=tex(1024,512,(ctx)=>{
    ctx.fillStyle='#f2ede4'; ctx.fillRect(0,0,1024,512);
    // Paneles acústicos (rectángulos con textura de perforación)
    ctx.fillStyle='#ede8de';
    for(let px=0;px<1024;px+=128) for(let py=0;py<512;py+=128)
      ctx.fillRect(px+4,py+4,120,120);
    // Puntos de perforación acústica
    ctx.fillStyle='rgba(0,0,0,0.06)';
    for(let px=0;px<1024;px+=128) for(let py=0;py<512;py+=128)
      for(let dx=18;dx<120;dx+=12) for(let dy=18;dy<120;dy+=12)
        { ctx.beginPath(); ctx.arc(px+dx,py+dy,1.5,0,Math.PI*2); ctx.fill(); }
    // Vigas de techo
    ctx.strokeStyle='#d8d0c8'; ctx.lineWidth=5;
    [0,256,512,768,1024].forEach(x=>{ ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,512); ctx.stroke(); });
    // Luminarias embebidas (rectángulos blancos brillantes)
    ctx.fillStyle='rgba(255,252,240,0.95)';
    [128,384,640,896].forEach(lx=>{ ctx.fillRect(lx-50,196,100,50); });
    ctx.fillStyle='rgba(255,255,220,0.4)';
    [128,384,640,896].forEach(lx=>{ ctx.fillRect(lx-60,185,120,70); });
  });
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(5,12);
  // Paneles acústicos de fibra mineral: muy mates, sin componente metálica
  const ceilMat=new THREE.MeshStandardMaterial({map:t, roughness:0.92, metalness:0.0});
  const cm=new THREE.Mesh(new THREE.PlaneGeometry(38,142),ceilMat);
  cm.rotation.x=Math.PI/2; cm.position.set(0,13,-5); cm.receiveShadow=true; scene.add(cm);

  // Travesaños de techo con luminaria LED integrada
  // Chapa pintada (satinada): rugosidad media, metalness bajo -- sin envMap global,
  // un metalness alto se vería casi negro.
  const beamMat=mkStd(0xd0c8bc,0.55,0.1);
  [-8,-4,0,4,8].forEach(px=>{
    // Viga
    const beam=new THREE.Mesh(mkBox(1.4,0.22,138),beamMat);
    beam.position.set(px,12.9,-5); beam.receiveShadow=true; scene.add(beam);
    // LED strip en cada viga
    // 2.5 (era 0.95): una fuente de luz es mucho más intensa que una pared iluminada;
    // así supera el umbral del bloom y la pared al sol no.
    const ledMat=mkStd(0xfff8e8,0.1,0,{emissive:0xfff5cc,emissiveIntensity:2.5});
    const led=new THREE.Mesh(mkBox(0.55,0.06,135),ledMat);
    led.position.set(px,12.78,-5); scene.add(led);
  });
  // Claraboyas con vidrio traslúcido
  [20,0,-20,-40].forEach(cz=>{
    const skyGlass=new THREE.Mesh(mkBox(30,0.12,4),mkStd(0xaad8f8,0.05,0.0,{transparent:true,opacity:0.45}));
    skyGlass.position.set(0,13.06,cz); scene.add(skyGlass);
    // Marco de claraboya
    const frame=new THREE.Mesh(mkBox(30.5,0.1,4.5),mkStd(0x9a9a9e,0.35,0.4)); // aluminio anodizado
    frame.position.set(0,13.05,cz); scene.add(frame);
  });

  // Conductos de ventilacion del techo
  [10,0,-10,-20,-30].forEach(cz=>{
    const duct=new THREE.Mesh(mkBox(14,0.3,2),mkStd(0xc0b8a8,0.5,0.1));
    duct.position.set(0,12.7,cz); scene.add(duct);
    const grille=new THREE.Mesh(mkBox(13.5,0.05,1.2),mkStd(0x808080,0.3,0.4));
    grille.position.set(0,12.85,cz); scene.add(grille);
  });
}

// ─── WALLS ── Paredes modernas con paneles ─────────
function buildWalls(){
  // Textura de pared con paneles de MDF/aluminio
  const t=tex(512,512,(ctx)=>{
    // Base beige claro
    ctx.fillStyle='#f0ece4'; ctx.fillRect(0,0,512,512);
    // Paneles rectangulares con sombra
    for(let py=0;py<512;py+=128){
      ctx.fillStyle='rgba(0,0,0,0.04)'; ctx.fillRect(0,py,512,3);  // junta horizontal
      ctx.fillStyle='rgba(255,255,255,0.06)'; ctx.fillRect(0,py+3,512,2);
    }
    for(let px=0;px<512;px+=256){
      ctx.fillStyle='rgba(0,0,0,0.035)'; ctx.fillRect(px,0,3,512);
      ctx.fillStyle='rgba(255,255,255,0.05)'; ctx.fillRect(px+3,0,2,512);
    }
    // Textura sutil de pared -- pequeña variación de tono
    ctx.globalAlpha=0.04;
    for(let i=0;i<60;i++){
      ctx.fillStyle=i%2===0?'#000':'#fff';
      ctx.fillRect(Math.random()*512,Math.random()*512,Math.random()*40+10,Math.random()*2+1);
    }
    ctx.globalAlpha=1;
    // Zócalo inferior (madera oscura)
    ctx.fillStyle='#8a7a64'; ctx.fillRect(0,432,512,80);
    ctx.strokeStyle='#6a5a48'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(0,432); ctx.lineTo(512,432); ctx.stroke();
  });
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(3,1.5);
  const wm=new THREE.MeshStandardMaterial({map:t, roughness:0.72, metalness:0.02});

  [-17,17].forEach(wx=>{
    const wall=new THREE.Mesh(mkBox(0.3,13,131.6),wm);
    wall.position.set(wx,6.5,-10.2); wall.receiveShadow=true; scene.add(wall);
    // Zócalo de madera en cada pared
    const baseboard=new THREE.Mesh(mkBox(0.35,0.45,130.6),mkStd(0x7a6a54,0.55,0.05));
    baseboard.position.set(wx,0.23,-9.7); scene.add(baseboard);
    // Moldura de techo
    const crown=new THREE.Mesh(mkBox(0.35,0.3,130.6),mkStd(0xd8d0c0,0.6,0.02));
    crown.position.set(wx,13.15,-9.7); scene.add(crown);
  });
  // F28: vidrio diferenciado interior/exterior, mullions, clearcoat, renderOrder
  var reflCvs=document.createElement("canvas");reflCvs.width=64;reflCvs.height=512;
  var reflCtx=reflCvs.getContext("2d");reflCtx.fillStyle="rgba(0,0,0,0)";reflCtx.fillRect(0,0,64,512);
  var reflGrad=reflCtx.createLinearGradient(0,0,0,512);
  reflGrad.addColorStop(0,"rgba(255,255,255,0.10)");reflGrad.addColorStop(0.06,"rgba(200,220,240,0.05)");
  reflGrad.addColorStop(0.35,"rgba(180,210,235,0.02)");reflGrad.addColorStop(1,"rgba(0,0,0,0)");
  reflCtx.fillStyle=reflGrad;reflCtx.fillRect(0,0,64,512);
  var reflTex=new THREE.CanvasTexture(reflCvs);reflTex.wrapS=reflTex.wrapT=THREE.RepeatWrapping;reflTex.mapping=THREE.EquirectangularReflectionMapping;
  var interiorGlassMat=new THREE.MeshStandardMaterial({
    color:0xdde8f0,transparent:true,opacity:0.14,roughness:0.08,metalness:0.0,
    side:THREE.DoubleSide,depthWrite:false,envMap:reflTex,envMapIntensity:0.3
  });
  var exteriorGlassMat=new THREE.MeshPhysicalMaterial({
    color:0x88ccee,transparent:true,opacity:0.10,roughness:0.02,metalness:0.05,
    side:THREE.DoubleSide,depthWrite:false,clearcoat:1.0,clearcoatRoughness:0.05,
    envMap:reflTex,envMapIntensity:0.6
  });
  var metalFrameMat=mkStd(0x2a2e38,0.35,0.25);
  var subMullMat=mkStd(0x3a3e48,0.4,0.15);
  var paneW=36,paneH=9.9,paneY=5.55,paneZ=-73,paneDepth=0.12;
  var extPane=new THREE.Mesh(mkBox(paneW,paneH,paneDepth),exteriorGlassMat);
  extPane.position.set(0,paneY,paneZ);extPane.renderOrder=1;scene.add(extPane);
  var intPane=new THREE.Mesh(mkBox(paneW,paneH,0.06),interiorGlassMat);
  intPane.position.set(0,paneY,paneZ+0.08);intPane.renderOrder=1;scene.add(intPane);
  for(var mx=-18;mx<=18;mx+=4){
    var mull=new THREE.Mesh(mkBox(0.15,paneH+0.06,0.35),metalFrameMat);
    mull.position.set(mx,paneY,paneZ);mull.renderOrder=0;scene.add(mull);
  }
  for(var mx=-16.5;mx<=16.5;mx+=3){
    var subMull=new THREE.Mesh(mkBox(0.04,paneH,0.02),subMullMat);
    subMull.position.set(mx,paneY,paneZ+0.04);subMull.renderOrder=1;scene.add(subMull);
  }
  [4.2,10.5].forEach(function(my){
    var rail=new THREE.Mesh(mkBox(paneW,0.18,0.4),metalFrameMat);
    rail.position.set(0,my,paneZ);rail.renderOrder=0;scene.add(rail);
  });
  var topReflect=new THREE.Mesh(mkBox(paneW,0.5,paneDepth+0.02),exteriorGlassMat);
  topReflect.position.set(0,paneY+paneH/2-0.25,paneZ);topReflect.renderOrder=1;scene.add(topReflect);
  var topBand=new THREE.Mesh(mkBox(36,2.5,0.3),wm);
  topBand.position.set(0,11.75,-73);scene.add(topBand);
  var botBand=new THREE.Mesh(mkBox(36,0.6,0.3),mkStd(0x333844,0.5,0.1));
  botBand.position.set(0,0.3,-73);scene.add(botBand);
  var baseBk=new THREE.Mesh(mkBox(36,0.45,0.35),mkStd(0x7a6a54,0.55,0.05));
  baseBk.position.set(0,0.23,-73);scene.add(baseBk);
}

// ─── PILLARS ── Columnas de mármol con iluminación ─
function buildPillars(){
  // Textura mármol para columnas
  const colT=tex(256,512,(ctx)=>{
    const g=ctx.createLinearGradient(0,0,256,0);
    g.addColorStop(0,'#d8d0c8'); g.addColorStop(0.3,'#ece8e2'); g.addColorStop(0.7,'#f0ece6'); g.addColorStop(1,'#d0c8c0');
    ctx.fillStyle=g; ctx.fillRect(0,0,256,512);
    // Venas verticales del mármol
    ctx.globalAlpha=0.14;
    for(let i=0;i<6;i++){
      ctx.strokeStyle='#b8b0a8'; ctx.lineWidth=1+Math.random();
      ctx.beginPath(); ctx.moveTo(Math.random()*256,0); ctx.lineTo(Math.random()*256,512); ctx.stroke();
    }
    ctx.globalAlpha=1;
  });
  colT.wrapS=colT.wrapT=THREE.RepeatWrapping;
  const colMat=new THREE.MeshStandardMaterial({map:colT,roughness:0.3,metalness:0.05});

  [[-14,-10],[14,-10],[-14,12],[14,12],[-14,-32],[14,-32],[-14,-52],[14,-52],[-14,-66],[14,-66]].forEach(([px,pz])=>{
    // Columna principal -- mármol
    const col=new THREE.Mesh(new THREE.CylinderGeometry(0.7,0.72,13,12),colMat);
    col.position.set(px,6.5,pz); col.castShadow=true; col.receiveShadow=true; scene.add(col);
    // Base de columna
    const colBase=new THREE.Mesh(new THREE.CylinderGeometry(0.98,1.05,0.4,12),mkStd(0xb0a898,0.5,0.05));
    colBase.position.set(px,0.2,pz); scene.add(colBase);
    // Capitel
    const capital=new THREE.Mesh(new THREE.CylinderGeometry(1.1,0.75,0.6,12),mkStd(0xb8b0a4,0.45,0.05));
    capital.position.set(px,13.1,pz); scene.add(capital);
    // Luz indirecta en la columna
    const colLight=new THREE.PointLight(0xfff8e8,0.3,6);
    colLight.position.set(px,11,pz); scene.add(colLight);
    // Strip LED en base de columna
    const ledRing=new THREE.Mesh(new THREE.TorusGeometry(0.8,0.04,6,20),mkStd(0xfff5cc,0.1,0,{emissive:0xfff0aa,emissiveIntensity:0.6}));
    ledRing.rotation.x=Math.PI/2; ledRing.position.set(px,0.5,pz); scene.add(ledRing);
  });
}

// ─── ZONE RINGS ──────────────────────────────────
function buildZoneRings(){
  ZONE_DATA.forEach((zone,i)=>{
    const rg=new THREE.RingGeometry(4,4.8,64);
    const rm=new THREE.MeshBasicMaterial({color:zone.color,transparent:true,opacity:0.4,side:THREE.DoubleSide});
    const ring=new THREE.Mesh(rg,rm); ring.rotation.x=-Math.PI/2;
    ring.position.set(zone.position.x,0.16,zone.position.z);
    ring.userData={isRing:true}; scene.add(ring); ringMeshes.push(ring);
    const dg=new THREE.CircleGeometry(2,32);
    const dm=new THREE.MeshBasicMaterial({color:zone.color,transparent:true,opacity:0.12,side:THREE.DoubleSide});
    const dot=new THREE.Mesh(dg,dm); dot.rotation.x=-Math.PI/2;
    dot.position.set(zone.position.x,0.17,zone.position.z); scene.add(dot);
  });
}

// Hall Ambience - ambient detail objects in the hall
function buildHallAmbience(){
  // Plants in waiting areas
  // FASE 61: sin la planta de (-12,-5): tapaba la puerta del consultorio
  const plantPositions=[[-12,24],[12,24],[12,-5],[-12,-20],[12,-20]];
  plantPositions.forEach(([px,pz])=>{ addPlant(px,pz,0.8+Math.random()*0.4); });

  // Extra benches in lounge area
  const benchPositions=[[-8,-14],[8,-14],[-8,-10],[8,-10]];
  benchPositions.forEach(([px,pz])=>{ buildAirportBench(px,pz); });

  // FASE 102: se quitaron 6 valijas sueltas mal llamadas (posición NaN: invisibles pero dibujadas)

  // Vending machines near lounge
  // FASE 108: se quitó la expendedora (13,-6) que quedaba detrás del mostrador de información

  // Information monitors on side walls near check-in
  [[-17,20],[17,20],[-17,10],[17,10]].forEach(([wx,wz])=>{ addMonitor(wx,wz); });

  // Service carts near cafe
  addCart(-14,34); addCart(14,34);
}

// ══════════════════════════════════════════════════
// ZONE ENVIRONMENTS
// ══════════════════════════════════════════════════

function zoneHeader(x,z,txt,col){
  const ht=tex(1024,128,(ctx)=>{
    ctx.fillStyle='#0a1628'; ctx.fillRect(0,0,1024,128);
    ctx.fillStyle='#'+col.toString(16).padStart(6,'0');
    ctx.fillRect(0,0,1024,10); ctx.fillRect(0,118,1024,10);
    ctx.fillStyle='#fff'; ctx.font='bold 52px Arial'; ctx.textAlign='center';
    ctx.fillText(txt,512,80);
  });
  sign(x,9.5,z,15,1.5,0.15,ht,0,0x080e1a);
  // Fase 8: reducida a 0.40/8 -- suficiente para identificar la zona, no satura
  const al=new THREE.PointLight(col,0.40,8); al.position.set(x,10,z); scene.add(al);
}

// ─── ENTRANCE ────────────────────────────────────
function buildEntrance(){
  const x=0,z=48;
  // (FASE 66: las puertas ahora son parte del frente vidriado, ver buildEntranceFacade)
  // Welcome sign
  const wt=tex(1024,256,(ctx)=>{
    ctx.fillStyle='#1a2e42'; ctx.fillRect(0,0,1024,256);
    const g=ctx.createLinearGradient(0,0,1024,0); g.addColorStop(0,'#5ba4d4'); g.addColorStop(1,'#4ecdc4');
    ctx.fillStyle=g; ctx.fillRect(0,0,1024,12); ctx.fillRect(0,244,1024,12);
    ctx.fillStyle='#fff'; ctx.font='bold 76px Arial'; ctx.textAlign='center'; ctx.fillText('✈  AEROPUERTO INTERNACIONAL',512,120);
    ctx.fillStyle='#5ba4d4'; ctx.font='40px Arial'; ctx.fillText('BIENVENIDO · WELCOME · BIENVENUE',512,190);
  });
  sign(x,10,z+2.5,18,3,0.15,wt,0,0x0a1628);
  // FASE 119: el puesto de información (decorativo) se reemplazó por el Centro de Conocimiento Aeronáutico (buildKnowledgeCenter)
  // Luggage carts
  [-11,-9,-7,8,10,12].forEach(dx=>addCart(x+dx,z-1));
  // Plants
  [-15,15].forEach(dx=>{ addPlant(x+dx,z+5); addPlant(x+dx,z-6); });
  // Directory board (right wall)
  const drt=tex(512,768,(ctx)=>{
    ctx.fillStyle='#0d1e30'; ctx.fillRect(0,0,512,768);
    ctx.fillStyle='#4a9eff'; ctx.font='bold 34px Arial'; ctx.textAlign='center'; ctx.fillText('🗺 DIRECTORIO',256,50);
    ctx.strokeStyle='#4a9eff'; ctx.lineWidth=2; ctx.beginPath(); ctx.moveTo(40,65); ctx.lineTo(472,65); ctx.stroke();
    const dirs=[['↑','Check-in','🧳'],['↑','Seguridad','🔍'],['↑','Embarque','✈'],['↓','Llegadas','🏁'],['→','Cafetería','☕'],['→','Duty Free','✨'],['←','Farmacia','💊'],['←','Prensa','📰']];
    dirs.forEach(([arrow,name,icon],i)=>{ ctx.fillStyle='#fff'; ctx.font='28px Arial'; ctx.textAlign='left'; ctx.fillText(`${arrow} ${icon} ${name}`,50,115+i*80); });
  });
  sign(17.5,5.5,z-2,2.5,6,0.12,drt,Math.PI/2,0x080e1a);
}

// ─── CHECK-IN ────────────────────────────────────
function buildCheckIn(){
  const x=0,z=28;
  zoneHeader(x,z+7,'CHECK-IN · FACTURACIÓN',0x8b5cf6);
  // 10 counters in 2 rows
  [-1,1].forEach(side=>{
    for(let i=-2;i<=2;i++){
      if(i===0) continue;           // pasillo central libre hacia Seguridad
      const cx=x+i*5.5,cz=z+side*2.8;
      box(cx,0,cz,4.6,1.1,1.6,0x2d4a63);
      box(cx,1.1,cz,4.6,0.12,1.6,0x9fb3c8);
      addMonitor(cx-0.8,1.2,cz-0.6);
      const nt=tex(128,64,(ctx)=>{ ctx.fillStyle='#1a2e42'; ctx.fillRect(0,0,128,64); ctx.fillStyle='#5ba4d4'; ctx.font='bold 36px Arial'; ctx.textAlign='center'; ctx.fillText(`${i<0?'A':'B'}${Math.abs(i)+1}`,64,46); });
      sign(cx,2.62,cz-0.82,0.85,0.55,0.05,nt,0,0x111133);   // FASE 68: más arriba, ya no tapa la cara de la agente
    }
  });
  // Queue barrier
  // Barandas de la fila: dos tramos laterales (el centro queda abierto para pasar)
  [-1,1].forEach(sd=>{ for(let k=0;k<=3;k++){ const px=x+sd*(3.6+k*2.9); box(px,0,z+5.5,0.12,1.1,0.12,0xcc9933); if(k<3) box(px+sd*1.45,0.55,z+5.5,2.9,0.06,0.06,0xcc9933,false); } });
  // FASE 100: se quitaron las cintas de equipaje con valijas detrás de los mostradores
  // (parecían canteros sueltos en el hall)
  // Overhead open/closed signs
  for(let i=-2;i<=2;i++){
    if(i===0) continue;                 // el centro es el pasillo (cartel hacia Seguridad abajo)
    const open=true;
    const ot=tex(128,64,(ctx)=>{ ctx.fillStyle=open?'#1a4032':'#4a1a1a'; ctx.fillRect(0,0,128,64); ctx.fillStyle=open?'#52b788':'#ef4444'; ctx.font='bold 28px Arial'; ctx.textAlign='center'; ctx.fillText(open?'ABIERTO':'CERRADO',64,42); });
    sign(x+i*5.5,8.5,z-0.4,1.2,0.45,0.08,ot,0,0x113300);
    box(x+i*5.5,7.5,z-0.4,0.04,2.5,0.04,0x888888,false,false);
  }
  // FASE 124: se quitó el cartel colgante 'Control de Seguridad · Por el pasillo central'
  // FASE 101: cartel de la aerolínea propia (antes una marca real) en la pared izquierda
  const at=_ckTex(1024,512,(ctx)=>{ const g=ctx.createLinearGradient(0,0,0,512); g.addColorStop(0,'#1b4a78'); g.addColorStop(1,'#16324a'); ctx.fillStyle=g; ctx.fillRect(0,0,1024,512);
    ctx.fillStyle='#4ecdc4'; ctx.fillRect(0,440,1024,14);
    ctx.drawImage(_acEmblemTex().image,392,34,240,240);
    ctx.fillStyle='#fff'; ctx.textAlign='center'; ctx.font='bold 86px Arial'; ctx.fillText('AERO CALMA',512,360,960);
    ctx.fillStyle='#bfe6ff'; ctx.font='bold 44px Arial'; ctx.fillText('A I R L I N E S',512,420,960); });
  sign(-14.4,7,z,0.12,3,5,at,Math.PI/2,0x001022);   // cartel bandera: sale de la pared (x=-17) hacia el hall
}

// ─── SECURITY ────────────────────────────────────
function buildSecurity(){
  const x=0,z=8;
  // FASE 124: se quitó el cartel colgante 'CONTROL DE SEGURIDAD · SECURITY'
  // 3 lanes
  [-8,0,8].forEach(dx=>{
    // Carril: arco centrado (la franja guía pasa justo por el del medio) y,
    // a la izquierda, mesa de bandejas → rayos X → mesa de retiro.
    const lc=x+dx;
    box(lc-2.6,0,z,1.6,1.6,4.6,0x374151);
    box(lc-2.6,1.6,z,1.4,0.15,4.2,0x4a9eff,false);
    const xt=tex(256,128,(ctx)=>{ ctx.fillStyle='#001a33'; ctx.fillRect(0,0,256,128); ctx.fillStyle='rgba(0,200,255,0.25)'; ctx.fillRect(40,20,40,80); ctx.fillRect(100,30,30,60); ctx.fillStyle='rgba(0,255,150,0.4)'; ctx.fillRect(150,40,50,50); });
    sign(lc-3.45,1.4,z-1.4,1.0,0.7,0.05,xt,-Math.PI/2,0x002244);
    box(lc-1.1,0,z,0.25,2.6,0.3,0x607d8b); box(lc+1.1,0,z,0.25,2.6,0.3,0x607d8b);
    box(lc,2.6,z,2.45,0.28,0.3,0x607d8b);
    const ledM=mkMat(0x00cc44,{emissive:0x00aa33,emissiveIntensity:0.9});
    const led=new THREE.Mesh(mkBox(0.16,0.16,0.16),ledM); led.position.set(lc+1.1,2.05,z+0.2); scene.add(led);
    [[z+4.1,'in'],[z-4.1,'out']].forEach(([tz])=>{ box(lc-2.6,0,tz,1.6,0.85,3.4,0x607d8b); box(lc-2.6,0.85,tz,1.5,0.1,3.2,0x9fb3c8); });
  });
  buildSecurityBelts([-8,0,8].map(dx=>x+dx-2.6),z);   // FASE 69: cintas en movimiento con bandejas
  // Lane dividers
  [-4,4].forEach(dx=>box(x+dx,0,z,0.15,1.6,14,0x607d8b));
  // Rules board
  const rt=tex(512,512,(ctx)=>{
    ctx.fillStyle='#1a2e42'; ctx.fillRect(0,0,512,512);
    ctx.fillStyle='#f59e0b'; ctx.font='bold 32px Arial'; ctx.textAlign='center'; ctx.fillText('PREPARACIÓN PARA EL CONTROL',256,52);
    ctx.strokeStyle='#f59e0b'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(40,68); ctx.lineTo(472,68); ctx.stroke();
    ['🔵  Saca el portátil de la mochila','🔵  Líquidos en bolsa (100ml c/u)','🔵  Retira cinturón y monedas','🔵  Vacía los bolsillos','🔵  Zapatos en bandeja si es necesario','⚠️   Mantén la calma y sigue instrucciones'].forEach((r,i)=>{ ctx.fillStyle='#fff'; ctx.font='26px Arial'; ctx.textAlign='left'; ctx.fillText(r,50,130+i*62); });
  });
  sign(x+16,5,z,0.12,4,4,rt,Math.PI/2,0x110800);
}

// ─── LOUNGE ──────────────────────────────────────
function buildLounge(){
  const x=0,z=-10;
  // FASE 124: se quitó el cartel colgante 'SALA DE EMBARQUE · DEPARTURE LOUNGE'
  // Seating
  // (el grupo central se quitó: tapaba el paso hacia la puerta de embarque)
  [[-10,-6],[10,-6],[-10,-9],[10,-9]].forEach(([dx,dz])=>{
    for(let i=0;i<4;i++){
      const sx=x+dx+i*1.45,sz=z+dz;
      box(sx,0,sz,1.25,0.45,1.1,0x374151);
      box(sx,0.45,sz+0.5,1.25,0.95,0.12,0x2d3748);
      box(sx,0.45,sz-0.58,0.1,0.95,0.1,0x888899);
    }
    box(x+dx+2.1,0.85,z+dz,5.8,0.06,0.08,0x555566,false);
  });
  // Big windows with view of tarmac
  [-14,-6,2,10].forEach(dx=>{
    box(x+dx,0,z+6.6,5.8,5.5,0.2,0x1a2e42);
    const wm=mkMat(0x88c8e8,{transparent:true,opacity:0.5});
    const w=new THREE.Mesh(mkBox(5.4,5,0.1),wm); w.position.set(x+dx,5.6,z+6.6); scene.add(w);
    box(x+dx,3,z+6.8,5.8,0.15,0.4,0xd0c8bc);
    // Plane silhouette visible through window
    const wint=tex(256,256,(ctx)=>{ const g=ctx.createLinearGradient(0,0,0,256); g.addColorStop(0,'#87ceeb'); g.addColorStop(1,'#a8d5f0'); ctx.fillStyle=g; ctx.fillRect(0,0,256,256); ctx.fillStyle='#555566'; ctx.fillRect(0,200,256,56); ctx.fillStyle='#e0e0e0'; ctx.beginPath(); ctx.ellipse(200,180,60,18,0,0,Math.PI*2); ctx.fill(); ctx.fillRect(140,162,80,4); });
    sign(x+dx,5.6,z+6.5,5.4,5,0.08,wint,0,0x224466);
  });
  // Plants
  addPlantLarge(x+16,z);   // (FASE 70: las de z-5 quedaban dentro de los locales mudados)
  // Vending machines (FASE 56: corridas detrás del consultorio, que ocupa z -10…-4)
  addVending(x-16.5,z-1.1); addVending(x-16.5,z-2.4);
  // Charging station
  box(x+15.5,0,z-1.2,1.2,2.2,0.8,0x374151);   // FASE 70: corrida, la tienda de regalos ocupa z -21…-13
  const ct=tex(256,256,(ctx)=>{ ctx.fillStyle='#1a2e42'; ctx.fillRect(0,0,256,256); ctx.fillStyle='#4ecdc4'; ctx.font='bold 32px Arial'; ctx.textAlign='center'; ctx.fillText('⚡ CARGA',128,90); ctx.fillText('FREE WiFi',128,148); ctx.fillStyle='#aaa'; ctx.font='20px Arial'; ctx.fillText('AeroCalma_Free',128,200); });
  sign(x+15.5,1.6,z-1.62,1.0,1.8,0.05,ct,0,0x001122);
  // Central info kiosk
  cyl(x,0,z,0.6,0.8,1.1,12,0x2d4a63);
  const kt=tex(256,512,(ctx)=>{ ctx.fillStyle='#0d1e30'; ctx.fillRect(0,0,256,512); ctx.fillStyle='#10b981'; ctx.font='bold 26px Arial'; ctx.textAlign='center'; ctx.fillText('ℹ INFORMACIÓN',128,50); ['→ Gates A1-A20','→ Gates B1-B15','↑ Restaurantes','↓ Baños / WC','← WiFi: AeroCalma'].forEach((l,i)=>{ ctx.fillStyle='#fff'; ctx.font='22px Arial'; ctx.fillText(l,128,110+i*75); }); });
  sign(x,3,z+4,1.5,3.5,0.05,kt,0,0x001122);
}

// ─── BOARDING ────────────────────────────────────
// ─── PLANE ── Cabina realista con cockpit ─────────
// ══════════════════════════════════════════════════
// F34 -- CABINA DE PASAJEROS (Fase 2: "El Vuelo")
// ══════════════════════════════════════════════════
// Interior tubular realista y amplio (pensado para fobia a volar: se siente
// espacioso, luminoso y con cielo tranquilo en las ventanillas).
//  - Fuselaje: sección circular extruida (techo curvo real, piso plano).
//  - Portaequipajes continuos a ambos lados con puertas, cierres y luz cálida.
//  - Asientos 3+3 con respaldo ergonómico (lumbar + espalda + cabecera con
//    "alas"), apoyabrazos compartidos, bandeja y pantalla en el respaldo.
//  - Ventanillas con marco redondeado; el cielo es un canvas procedural que
//    se desplaza (las nubes pasan de una ventanilla a la siguiente).
// Todo lo repetido usa InstancedMesh: ~150 asientos en pocas llamadas de dibujo.
// La nariz del avión apunta a +Z (cockpit en z≈-28.5): los asientos miran a +Z.
const CABIN={
  x:0,
  zFront:-32.25,     // mamparo delantero (detrás de la pared del cockpit en z=-32)
  zRear:-61,         // mamparo trasero (salida hacia Llegadas)
  floorY:0.15,
  R:2.5,             // radio interior del fuselaje
  cy:0.65,           // centro del círculo: piso 0.5 m por debajo → piso de 4.9 m
  shell:0.14,        // espesor del fuselaje
  firstRowZ:-35.4,   // zona de entrada / galley delante de la fila 1
  seatPitch:0.92,
  exitRow:12,        // fila de salida de emergencia (más espacio para piernas)
  exitExtra:0.45,
  seatW:0.5,
  aisleHalf:0.56,    // pasillo de 1.12 m
  binZ0:-34.45, binZ1:-60.3,   // empiezan detrás de la puerta delantera
  winY:1.35,         // centro de ventanilla (≈ altura de ojos sentado)
};
let cabinSky=null;   // {left:Texture, right:Texture} -- se anima en animate()

// Semiancho interior del fuselaje a la altura y
function _cabinHalf(y){ const d=y-CABIN.cy; return Math.sqrt(Math.max(0,CABIN.R*CABIN.R-d*d)); }

const _m4=(px,py,pz,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1)=>new THREE.Matrix4().compose(
  new THREE.Vector3(px,py,pz),
  new THREE.Quaternion().setFromEuler(new THREE.Euler(rx,ry,rz)),
  new THREE.Vector3(sx,sy,sz));

// InstancedMesh con frustumCulled=false: el bounding sphere de la geometría
// está en el origen y no cubre las instancias (se ocultarían al mirar de lado).
function _cabinInstanced(geo,mat,matrices,recv=true){
  const im=new THREE.InstancedMesh(geo,mat,matrices.length);
  matrices.forEach((m,i)=>im.setMatrixAt(i,m));
  im.instanceMatrix.needsUpdate=true;
  im.frustumCulled=false;
  im.castShadow=false;          // el fuselaje ya tapa el sol: sombras inútiles adentro
  im.receiveShadow=recv;
  scene.add(im);
  return im;
}

function buildPlane(){
  const x=CABIN.x, z=-46;
  zoneHeader(x,z+9,'🛫  INTERIOR DEL AVIÓN  ·  ON BOARD',0x6366f1); // sobre la cabina, no sobre el gate
  const rows=_cabinRowsZ();
  _cabinShell();
  _cabinFloor();
  _cabinSeats(rows);
  _cabinBins(rows);
  _cabinWindows(rows);
  _cabinBulkheads();
  _cabinLighting();
  _cabinDoorFrame();     // FASE 43: puerta delantera izquierda
  buildAircraftNose();   // FASE 43: nariz real con cockpit compacto
}

function _cabinRowsZ(){
  const out=[]; let zr=CABIN.firstRowZ;
  for(let i=0; zr>CABIN.zRear+1.4; i++){
    out.push(zr);
    zr-=CABIN.seatPitch+(i===CABIN.exitRow-1?CABIN.exitExtra:0);
  }
  return out;
}

// ── 1. FUSELAJE: anillo (exterior + interior) extruido a lo largo de Z ──
function _cabinShell(){
  const {R,cy,shell,floorY,zFront,zRear,x}=CABIN, Ro=R+shell;
  const a0=Math.asin((floorY-cy)/R),  a1=Math.PI-a0;   // interior: corta en el piso
  const b0=Math.asin((floorY-cy)/Ro), b1=Math.PI-b0;   // exterior
  const s=new THREE.Shape();
  s.moveTo(Ro*Math.cos(b0), cy+Ro*Math.sin(b0));
  s.absarc(0,cy,Ro,b0,b1,false);                       // exterior por arriba
  s.lineTo(R*Math.cos(a1), cy+R*Math.sin(a1));
  s.absarc(0,cy,R,a1,a0,true);                         // interior de vuelta
  s.closePath();
  // Tramo con la puerta delantera izquierda: el anillo se corta desde el piso
  // hasta la altura del vano (del lado x<0)
  const top=PLANE_DOOR.top;
  const bo=Math.PI-Math.asin((top-cy)/Ro), bi=Math.PI-Math.asin((top-cy)/R);
  const sd=new THREE.Shape();
  sd.moveTo(Ro*Math.cos(b0), cy+Ro*Math.sin(b0));
  sd.absarc(0,cy,Ro,b0,bo,false);
  sd.lineTo(R*Math.cos(bi), cy+R*Math.sin(bi));
  sd.absarc(0,cy,R,bi,a0,true);
  sd.closePath();
  // Forro interior marfil cálido (mate) -- mismo tono por fuera
  const lining=mkStd(0xf1ece3,0.6,0.0);
  [[s,zRear,PLANE_DOOR.z1],[sd,PLANE_DOOR.z1,PLANE_DOOR.z0],[s,PLANE_DOOR.z0,zFront]].forEach(([shape,za,zb])=>{
    const geo=new THREE.ExtrudeGeometry(shape,{depth:zb-za,bevelEnabled:false,curveSegments:72});
    const m=new THREE.Mesh(geo,lining);
    m.position.set(x,0,za); m.castShadow=true; m.receiveShadow=true;
    scene.add(m);
  });

  // Zócalo inferior (panel de pared bajo las ventanillas, tono más cálido)
  const dadoH=0.55;
  const dado=new THREE.Shape();
  const ya=floorY, yb=floorY+dadoH;
  dado.moveTo(_cabinHalf(ya)-0.005,ya); dado.lineTo(_cabinHalf(yb)-0.005,yb);
  dado.lineTo(_cabinHalf(yb)-0.035,yb); dado.lineTo(_cabinHalf(ya)-0.035,ya); dado.closePath();
  const dm=mkStd(0xd9d0c2,0.75,0.0);
  // Lado derecho entero; el izquierdo se corta en el vano de la puerta
  [[1,zRear+0.1,zFront-0.1],[-1,zRear+0.1,PLANE_DOOR.z1],[-1,PLANE_DOOR.z0,zFront-0.1]].forEach(([sd,za,zb])=>{
    const dg=new THREE.ExtrudeGeometry(dado,{depth:zb-za,bevelEnabled:false});
    // Escala negativa = espejo: Three.js invierte el orden de caras solo
    const d=new THREE.Mesh(dg,dm); d.scale.x=sd; d.position.set(x,0,za);
    d.receiveShadow=true; scene.add(d);
  });
}

// ── 2. PISO: moqueta + alfombra de pasillo + luces guía de pasillo ──
function _cabinFloor(){
  const {floorY,zFront,zRear,x}=CABIN, L=zFront-zRear, zm=(zFront+zRear)/2;
  const carpetT=tex(256,256,(ctx)=>{
    ctx.fillStyle='#2f3a4f'; ctx.fillRect(0,0,256,256);          // azul pizarra suave
    ctx.fillStyle='rgba(255,255,255,0.035)';
    for(let i=0;i<256;i+=8) for(let j=(i/8)%2*4;j<256;j+=8) ctx.fillRect(i,j,4,4); // trama
    ctx.fillStyle='rgba(140,170,200,0.10)';
    for(let i=0;i<4;i++) for(let j=0;j<4;j++){ ctx.beginPath(); ctx.arc(32+i*64,32+j*64,7,0,Math.PI*2); ctx.fill(); }
  });
  carpetT.wrapS=carpetT.wrapT=THREE.RepeatWrapping; carpetT.repeat.set(5,L/1.6);
  const fw=_cabinHalf(floorY)*2-0.04;
  const carpet=new THREE.Mesh(new THREE.PlaneGeometry(fw,L),new THREE.MeshStandardMaterial({map:carpetT,roughness:0.95}));
  carpet.rotation.x=-Math.PI/2; carpet.position.set(x,floorY,zm); carpet.receiveShadow=true; scene.add(carpet);

  const runT=tex(128,256,(ctx)=>{
    ctx.fillStyle='#3d4a63'; ctx.fillRect(0,0,128,256);
    ctx.fillStyle='#55627c'; ctx.fillRect(0,0,8,256); ctx.fillRect(120,0,8,256);   // ribete
    ctx.fillStyle='rgba(255,255,255,0.05)'; for(let j=0;j<256;j+=16) ctx.fillRect(12,j,104,6);
  });
  runT.wrapS=runT.wrapT=THREE.RepeatWrapping; runT.repeat.set(1,L/1.2);
  const run=new THREE.Mesh(new THREE.PlaneGeometry(CABIN.aisleHalf*2-0.04,L),
    new THREE.MeshStandardMaterial({map:runT,roughness:0.92,polygonOffset:true,polygonOffsetFactor:-1}));
  run.rotation.x=-Math.PI/2; run.position.set(x,floorY+0.004,zm); run.receiveShadow=true; scene.add(run);

  // Luces guía de pasillo: puntos cálidos tenues (no la franja verde intensa)
  const dotM=new THREE.MeshBasicMaterial({color:new THREE.Color(1.0,0.82,0.55)});
  const mats=[];
  for(let zz=zFront-0.8; zz>zRear+0.5; zz-=0.9) [-1,1].forEach(sd=>mats.push(_m4(x+sd*(CABIN.aisleHalf-0.02),floorY+0.012,zz)));
  _cabinInstanced(new THREE.BoxGeometry(0.035,0.012,0.09),dotM,mats,false);
}

// ── 3. ASIENTOS 3+3 ergonómicos (InstancedMesh por pieza) ──
function _cabinSeats(rows){
  const {x,floorY,seatW,aisleHalf}=CABIN;
  // Tela: azul petróleo suave (calma) con trama fina
  const fabT=tex(128,128,(ctx)=>{
    ctx.fillStyle='#35566e'; ctx.fillRect(0,0,128,128);
    ctx.fillStyle='rgba(255,255,255,0.05)';
    for(let i=0;i<128;i+=4) ctx.fillRect(i,0,2,128);
    ctx.fillStyle='rgba(0,0,0,0.06)';
    for(let j=0;j<128;j+=4) ctx.fillRect(0,j,128,2);
  });
  fabT.wrapS=fabT.wrapT=THREE.RepeatWrapping;
  const fabric=new THREE.MeshStandardMaterial({map:fabT,roughness:0.92});
  const shellM=mkStd(0x8f949b,0.45,0.15);        // carcasa trasera gris cálido
  const darkM =mkStd(0x2c3036,0.55,0.1);          // estructura / apoyabrazos
  const padM  =mkStd(0x40454d,0.8,0.0);           // almohadilla apoyabrazos
  const trayM =mkStd(0xd9d6d0,0.5,0.02);
  const whiteM=mkStd(0xf6f4ef,0.85,0.0);          // funda de cabecera
  const metalM=mkStd(0xb4b8be,0.3,0.7);
  const scrT=tex(256,160,(ctx)=>{                 // mapa de vuelo tranquilo
    ctx.fillStyle='#0b1f33'; ctx.fillRect(0,0,256,160);
    ctx.fillStyle='#14324f'; ctx.beginPath(); ctx.ellipse(70,95,60,40,0.3,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(200,70,50,35,-0.2,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='#6fb3e8'; ctx.lineWidth=3; ctx.setLineDash([8,6]);
    ctx.beginPath(); ctx.moveTo(40,110); ctx.bezierCurveTo(100,30,160,40,220,70); ctx.stroke();
    ctx.setLineDash([]); ctx.fillStyle='#ffffff'; ctx.font='22px Arial'; ctx.textAlign='center';
    ctx.fillText('✈',128,55);
    ctx.fillStyle='#a8d4f5'; ctx.font='15px Arial'; ctx.fillText('Vuelo tranquilo · 2 h 10 min',128,148);
  });
  const scrM=new THREE.MeshBasicMaterial({map:scrT});

  // Piezas locales (asiento en el origen, mirando a +Z, respaldo hacia -Z)
  const seatParts=[
    {geo:new THREE.BoxGeometry(0.48,0.07,0.44), mat:darkM,  loc:[_m4(0,0.36,0.01)]},                 // bastidor
    {geo:new THREE.BoxGeometry(0.46,0.12,0.47), mat:fabric, loc:[_m4(0,0.465,0.03,-0.07)]},          // cojín (borde delantero elevado)
    {geo:new THREE.BoxGeometry(0.46,0.42,0.14), mat:fabric, loc:[_m4(0,0.75,-0.20,-0.16)]},          // apoyo lumbar
    {geo:new THREE.BoxGeometry(0.45,0.38,0.11), mat:fabric, loc:[_m4(0,1.11,-0.265,-0.2)]},          // espalda alta
    {geo:new THREE.BoxGeometry(0.40,0.21,0.13), mat:fabric, loc:[_m4(0,1.39,-0.30,-0.2)]},           // cabecera
    {geo:new THREE.BoxGeometry(0.06,0.19,0.11), mat:fabric, loc:[_m4(-0.2,1.39,-0.27,-0.2,-0.4),_m4(0.2,1.39,-0.27,-0.2,0.4)]}, // alas de cabecera
    {geo:new THREE.BoxGeometry(0.34,0.14,0.006),mat:whiteM, loc:[_m4(0,1.40,-0.232,-0.2)]},          // funda
    {geo:new THREE.BoxGeometry(0.48,0.95,0.035),mat:shellM, loc:[_m4(0,0.93,-0.34,-0.18)]},          // carcasa trasera
    {geo:new THREE.BoxGeometry(0.36,0.27,0.015),mat:trayM,  loc:[_m4(0,0.99,-0.362,-0.18)]},         // bandeja plegada
    {geo:new THREE.BoxGeometry(0.21,0.13,0.006),mat:scrM,   loc:[_m4(0,1.21,-0.333,-0.18,Math.PI)]}, // pantalla (mira a -Z)
    {geo:new THREE.BoxGeometry(0.04,0.33,0.04), mat:metalM, loc:[_m4(-0.17,0.17,0.05),_m4(0.17,0.17,0.05)]}, // patas
  ];
  // Apoyabrazos compartidos: 4 por bloque de 3 asientos
  const armParts=[
    {geo:new THREE.BoxGeometry(0.05,0.05,0.42), mat:darkM, loc:_m4(0,0.64,-0.02)},
    {geo:new THREE.BoxGeometry(0.055,0.02,0.32),mat:padM,  loc:_m4(0,0.672,0.0)},
    {geo:new THREE.BoxGeometry(0.04,0.22,0.05), mat:darkM, loc:_m4(0,0.52,-0.17)},
  ];

  const seatM=[], armM=[];
  rows.forEach(zr=>{
    [-1,1].forEach(sd=>{
      const cx=k=>sd*(aisleHalf+seatW*(k+0.5));
      for(let k=0;k<3;k++) seatM.push(_m4(x+cx(k),floorY,zr));
      [aisleHalf, aisleHalf+seatW, aisleHalf+2*seatW, aisleHalf+3*seatW]
        .forEach(ax=>armM.push(_m4(x+sd*ax,floorY,zr)));
    });
  });
  seatParts.forEach(p=>{
    const mats=[];
    seatM.forEach(sm=>p.loc.forEach(l=>mats.push(sm.clone().multiply(l))));
    _cabinInstanced(p.geo,p.mat,mats);
  });
  armParts.forEach(p=>_cabinInstanced(p.geo,p.mat,armM.map(am=>am.clone().multiply(p.loc))));
}

// ── 4. PORTAEQUIPAJES superiores continuos + PSU (luces de lectura) ──
function _cabinBins(rows){
  const {x,binZ0,binZ1}=CABIN, L=binZ0-binZ1;
  // Perfil (lado derecho): fondo plano, frente curvo, techo pegado al fuselaje.
  // Los puntos traseros quedan dentro del espesor del fuselaje (no se ven de afuera).
  const profile=sd=>{
    const pts=[[2.2,2.02],[1.22,2.02],[1.15,2.06],[1.12,2.2],[1.15,2.52],[1.2,2.62],[1.32,2.67],[1.55,2.67]];
    const s=new THREE.Shape();
    const P=sd>0?pts:pts.slice().reverse();
    P.forEach(([px,py],i)=>i?s.lineTo(sd*px,py):s.moveTo(sd*px,py));
    s.closePath(); return s;
  };
  const binM=mkStd(0xe9e5dd,0.45,0.03);
  [1,-1].forEach(sd=>{
    const g=new THREE.ExtrudeGeometry(profile(sd),{depth:L,bevelEnabled:false,curveSegments:8});
    const b=new THREE.Mesh(g,binM); b.position.set(x,0,binZ1); b.receiveShadow=true; scene.add(b);
  });

  // Uniones de puertas (cada 2 filas), cierres y luz de cortesía cálida (cove)
  const seamM=mkStd(0x9c978e,0.6,0.0), latchM=mkStd(0x6d7178,0.35,0.4);
  const seams=[], latches=[];
  for(let zz=binZ0; zz>binZ1; zz-=1.84) [-1,1].forEach(sd=>{
    seams.push(_m4(x+sd*1.128,2.37,zz));
    latches.push(_m4(x+sd*1.135,2.12,zz-0.92));
  });
  _cabinInstanced(new THREE.BoxGeometry(0.012,0.5,0.014),seamM,seams);
  _cabinInstanced(new THREE.BoxGeometry(0.02,0.045,0.2),latchM,latches);
  const coveM=new THREE.MeshBasicMaterial({color:new THREE.Color(1.15,1.0,0.82)});
  [-1,1].forEach(sd=>{
    const c=new THREE.Mesh(new THREE.BoxGeometry(0.03,0.02,L-0.2),coveM);
    c.position.set(x+sd*1.36,2.685,(binZ0+binZ1)/2); scene.add(c);
  });

  // PSU bajo el portaequipajes: panel + luz de lectura por asiento + aviso de cinturón
  const psuM=mkStd(0xdcd7ce,0.55,0.02);
  [-1,1].forEach(sd=>{
    const p=new THREE.Mesh(new THREE.BoxGeometry(0.86,0.03,L),psuM);
    p.position.set(x+sd*1.64,2.0,(binZ0+binZ1)/2); p.receiveShadow=true; scene.add(p);
  });
  const readM=new THREE.MeshBasicMaterial({color:new THREE.Color(1.1,1.0,0.85)});
  const signM=new THREE.MeshBasicMaterial({color:new THREE.Color(0.28,0.3,0.34)});
  cabinBeltSign=signM;   // FASE 47: se enciende en despegue, turbulencia y aterrizaje
  const reads=[], signs=[];
  rows.forEach(zr=>[-1,1].forEach(sd=>{
    for(let k=0;k<3;k++) reads.push(_m4(x+sd*(CABIN.aisleHalf+CABIN.seatW*(k+0.5)),1.98,zr+0.12));
    signs.push(_m4(x+sd*1.3,1.98,zr+0.3));
  }));
  _cabinInstanced(new THREE.CylinderGeometry(0.03,0.03,0.012,12),readM,reads,false);
  _cabinInstanced(new THREE.BoxGeometry(0.08,0.012,0.05),signM,signs,false);
}

// ── 5. VENTANILLAS con marco redondeado + cielo dinámico ──
function _roundedRect(w,h,r){
  const s=new THREE.Shape(), x0=-w/2, y0=-h/2;
  s.moveTo(x0+r,y0); s.lineTo(x0+w-r,y0); s.quadraticCurveTo(x0+w,y0,x0+w,y0+r);
  s.lineTo(x0+w,y0+h-r); s.quadraticCurveTo(x0+w,y0+h,x0+w-r,y0+h);
  s.lineTo(x0+r,y0+h); s.quadraticCurveTo(x0,y0+h,x0,y0+h-r);
  s.lineTo(x0,y0+r); s.quadraticCurveTo(x0,y0,x0+r,y0);
  return s;
}

// Cielo de crucero tileable: degradé, horizonte con bruma y "mar de nubes"
function _cabinSkyTexture(seed){
  let a=seed; const rnd=()=>{ a=(a*16807)%2147483647; return a/2147483647; };
  const t=tex(1024,256,(ctx,c)=>{
    const W=c.width,H=c.height;
    const g=ctx.createLinearGradient(0,0,0,H);
    // Arriba azul profundo → bruma clara en el horizonte → abajo azul grisáceo
    // (debajo del avión): así el "mar de nubes" blanco contrasta y se lo ve pasar.
    g.addColorStop(0,'#2f6fb6'); g.addColorStop(0.40,'#79b0e3');
    g.addColorStop(0.56,'#e1edf8'); g.addColorStop(0.66,'#b9d0e6'); g.addColorStop(1,'#93b2d2');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    const puff=(cx,cy,rx,ry,col,alpha)=>{
      [-W,0,W].forEach(off=>{                       // dibujar envuelto: textura continua
        const rg=ctx.createRadialGradient(cx+off,cy,0,cx+off,cy,rx);
        rg.addColorStop(0,`rgba(${col},${alpha})`); rg.addColorStop(0.6,`rgba(${col},${alpha*0.7})`); rg.addColorStop(1,`rgba(${col},0)`);
        ctx.save(); ctx.translate(cx+off,cy); ctx.scale(1,ry/rx); ctx.translate(-(cx+off),-cy);
        ctx.fillStyle=rg; ctx.beginPath(); ctx.arc(cx+off,cy,rx,0,Math.PI*2); ctx.fill(); ctx.restore();
      });
    };
    // Mar de nubes: base sombreada gris-azul + cuerpo blanco un poco más arriba
    for(let i=0;i<60;i++){
      const cx=rnd()*W, cy=H*(0.70+rnd()*0.28), rx=36+rnd()*60, ry=12+rnd()*14, a=0.7+rnd()*0.25;
      puff(cx,cy+ry*0.45,rx,ry,'150,170,195',a*0.6);
      puff(cx,cy,rx*0.92,ry,'255,255,255',a);
    }
    for(let i=0;i<9;i++) puff(rnd()*W, H*(0.28+rnd()*0.2), 30+rnd()*45, 9+rnd()*9, '255,255,255', 0.35+rnd()*0.3); // nubes altas sueltas
  });
  t.wrapS=THREE.RepeatWrapping; t.wrapT=THREE.ClampToEdgeWrapping;
  t.repeat.set(0.16,1);
  return t;
}

function _cabinWindows(rows){
  const {x,winY}=CABIN;
  const OW=0.6, OH=0.8, IW=0.42, IH=0.6;                 // marco exterior / vidrio
  const frameShape=_roundedRect(OW,OH,0.2);
  frameShape.holes.push(_roundedRect(IW,IH,0.15));
  // Profundidad 0.09: la pared es curva (cóncava) y un plano tangente queda detrás
  // de ella arriba y abajo (~2 cm a 30 cm del centro). El marco nace dentro de la
  // pared y el vidrio va adelantado, como un hueco empotrado real.
  const frameGeo=new THREE.ExtrudeGeometry(frameShape,{depth:0.09,bevelEnabled:true,bevelThickness:0.012,bevelSize:0.012,bevelSegments:2,curveSegments:10});
  const glassGeo=new THREE.ShapeGeometry(_roundedRect(IW,IH,0.15),10);
  // UV 0..1 sobre el vidrio (ShapeGeometry deja UV = coordenadas del contorno)
  const uv=glassGeo.attributes.uv, pos=glassGeo.attributes.position;
  for(let i=0;i<uv.count;i++) uv.setXY(i,(pos.getX(i)+IW/2)/IW,(pos.getY(i)+IH/2)/IH);
  const shadeGeo=new THREE.PlaneGeometry(IW-0.02,IH-0.02);

  const frameM=mkStd(0xf3efe8,0.4,0.0);
  const shadeM=mkStd(0xe8e2d6,0.9,0.0);
  cabinSky={ left:_cabinSkyTexture(12345), right:_cabinSkyTexture(67890) };

  // Material del vidrio: cada ventanilla muestra otro tramo del cielo según su Z,
  // así las nubes "pasan" de una ventanilla a la siguiente.
  const glassMat=(texture,k)=>{
    // color 0.88: el mar de nubes blanco saturaba con el bloom
    const m=new THREE.MeshBasicMaterial({map:texture,color:new THREE.Color(0.88,0.88,0.88)});
    // Clave propia: sin esto ambos lados compartirían el mismo programa (mismo k)
    m.customProgramCacheKey=()=>'cabinGlass'+k.toFixed(4);
    m.onBeforeCompile=sh=>{
      sh.vertexShader=sh.vertexShader.replace('#include <uv_vertex>',
        '#include <uv_vertex>\n#ifdef USE_INSTANCING\n  vUv.x += instanceMatrix[3].z * '+k.toFixed(4)+';\n#endif');
    };
    return m;
  };

  const phi=Math.asin((winY-CABIN.cy)/CABIN.R);           // inclinación de la pared
  const half=_cabinHalf(winY);
  const frames=[], shades=[], glassL=[], glassR=[];
  let seed=7; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
  rows.forEach((zr,i)=>{
    if(i===CABIN.exitRow-1) return;                      // la fila de salida tiene la puerta
    const wz=zr-0.05;
    [-1,1].forEach(sd=>{
      // Base: X a lo largo del fuselaje, Y tangente a la pared (hacia arriba), Z normal hacia adentro
      const X=new THREE.Vector3(0,0,sd>0?1:-1);
      const Y=new THREE.Vector3(-sd*Math.sin(phi),Math.cos(phi),0);
      const Z=new THREE.Vector3(-sd*Math.cos(phi),-Math.sin(phi),0);
      const base=new THREE.Matrix4().makeBasis(X,Y,Z);
      const p=new THREE.Vector3(x+sd*half,winY,wz);
      const at=(off)=>base.clone().setPosition(p.clone().addScaledVector(Z,off));
      frames.push(at(-0.005));
      (sd<0?glassL:glassR).push(at(0.025));
      // Persianas: casi todas abiertas (ver el cielo tranquiliza); algunas a medio bajar
      const f=[0,0,0,0,0,0.35,0.55][Math.floor(rnd()*7)];
      if(f>0){
        const m=at(0.045).multiply(new THREE.Matrix4().makeTranslation(0,(IH-0.02)*(1-f)/2,0))
                        .multiply(new THREE.Matrix4().makeScale(1,f,1));
        shades.push(m);
      }
    });
  });
  _cabinInstanced(frameGeo,frameM,frames);
  cabinSky.matL=_cabinInstanced(glassGeo,glassMat(cabinSky.left,-0.38),glassL,false).material;
  cabinSky.matR=_cabinInstanced(glassGeo,glassMat(cabinSky.right,0.38),glassR,false).material;
  // FASE 47: vistas por etapa del vuelo (el avión arranca estacionado en la puerta)
  cabinSky.views={
    sky:{left:cabinSky.left,right:cabinSky.right},
    ground:{left:_cabinGroundTexture(4242),right:_cabinGroundTexture(9191)},
    fog:{left:_cabinFogTexture(555),right:_cabinFogTexture(777)}
  };
  cabinSky.all=[].concat(...Object.values(cabinSky.views).map(v=>[v.left,v.right]));
  _setWindowView('ground',true);
  if(shades.length) cabinSky.shades=_cabinInstanced(shadeGeo,shadeM,shades);
}

// Desplazamiento continuo de las nubes (el avión avanza hacia +Z:
// las nubes se mueven hacia la cola en ambos lados). Más lento en Modo Calma.
function updateCabinSky(delta){
  if(!cabinSky) return;
  const v=(calmMode?0.006:0.015)*delta*_skyMul;
  if(!v) return;
  const views=cabinSky.views||{sky:{left:cabinSky.left,right:cabinSky.right}};
  Object.keys(views).forEach(k=>{
    const m=v*(WIN_VIEW_SPEED[k]||1);
    views[k].right.offset.x+=m; views[k].left.offset.x-=m;
  });
}

// ── 6. MAMPAROS delantero y trasero con puertas, galley y pantallas ──
function _cabinBulkheads(){
  const {x,floorY,R,cy,zFront,zRear}=CABIN;
  const a0=Math.asin((floorY-cy)/R), a1=Math.PI-a0;
  const make=()=>{
    const s=new THREE.Shape();
    s.moveTo(R*Math.cos(a0),floorY); s.absarc(0,cy,R,a0,a1,false); s.closePath();
    const door=new THREE.Path();                       // vano de puerta 0.95 × 2.0 m
    // El vano no toca el borde del piso (la triangulación falla si el hueco comparte arista)
    door.moveTo(-0.475,floorY+0.003); door.lineTo(0.475,floorY+0.003); door.lineTo(0.475,floorY+2.0);
    door.lineTo(-0.475,floorY+2.0); door.closePath();
    s.holes.push(door);
    return new THREE.ExtrudeGeometry(s,{depth:0.08,bevelEnabled:false,curveSegments:48});
  };
  const bhM=mkStd(0xe4ddd1,0.65,0.0);
  const front=new THREE.Mesh(make(),bhM); front.position.set(x,0,zFront-0.08); front.receiveShadow=true; scene.add(front);
  const rear =new THREE.Mesh(make(),bhM); rear.position.set(x,0,zRear);         rear.receiveShadow=true;  scene.add(rear);

  // Marcos de puerta + cartel SALIDA (verde suave, reglamentario y tranquilizador)
  const frameM=mkStd(0x8d9299,0.4,0.3);
  const exitT=tex(256,64,(ctx)=>{
    ctx.fillStyle='#0f5132'; ctx.fillRect(0,0,256,64);
    ctx.fillStyle='#d8ffe8'; ctx.font='bold 30px Arial'; ctx.textAlign='center';
    ctx.fillText('SALIDA · EXIT',128,43);
  });
  const exitM=new THREE.MeshBasicMaterial({map:exitT,color:new THREE.Color(1.1,1.1,1.1)});
  [[zFront-0.12,1],[zRear+0.12,-1]].forEach(([zz,dir])=>{
    [-0.5,0.5].forEach(dx=>{ const f=new THREE.Mesh(new THREE.BoxGeometry(0.06,2.02,0.1),frameM); f.position.set(x+dx,floorY+1.01,zz); scene.add(f); });
    const top=new THREE.Mesh(new THREE.BoxGeometry(1.06,0.06,0.1),frameM); top.position.set(x,floorY+2.03,zz); scene.add(top);
    const ex=new THREE.Mesh(new THREE.PlaneGeometry(0.62,0.16),exitM);
    ex.position.set(x,floorY+2.25,zz-dir*0.06); ex.rotation.y=dir>0?Math.PI:0; scene.add(ex);
  });

  // Galley delantero: dos módulos bajos a los lados de la puerta
  const galM=mkStd(0xcfc9bf,0.5,0.1), topM=mkStd(0x9aa3ad,0.35,0.4);
  [-1,1].forEach(sd=>{
    const g=new THREE.Mesh(new THREE.BoxGeometry(1.1,1.05,0.5),galM);
    g.position.set(x+sd*1.42,floorY+0.525,zFront-0.33); g.receiveShadow=true; scene.add(g);
    const t=new THREE.Mesh(new THREE.BoxGeometry(1.14,0.04,0.54),topM);
    t.position.set(x+sd*1.42,floorY+1.07,zFront-0.33); scene.add(t);
  });

  // Pantallas en el mamparo delantero: seguridad (izq) e info de vuelo (der)
  const safetyT=tex(512,300,(ctx)=>{
    ctx.fillStyle='#0d2238'; ctx.fillRect(0,0,512,300);
    ctx.fillStyle='#6fb3e8'; ctx.fillRect(0,0,512,6);
    ctx.fillStyle='#fff'; ctx.font='bold 30px Arial'; ctx.textAlign='center';
    ctx.fillText('SEGURIDAD · SAFETY',256,52);
    [['🚪','Salidas: adelante y atrás'],['💺','Cinturón abrochado'],['📱','Modo avión activado'],['🌬️','Respirá lento: 4 · 7 · 8']]
      .forEach(([ic,tx],i)=>{ ctx.fillStyle='rgba(255,255,255,0.08)'; ctx.fillRect(28,74+i*54,456,46);
        ctx.fillStyle='#e8f2fb'; ctx.font='24px Arial'; ctx.textAlign='left'; ctx.fillText(ic+'  '+tx,44,105+i*54); });
  });
  const infoT=tex(512,300,(ctx)=>{
    ctx.fillStyle='#0d2238'; ctx.fillRect(0,0,512,300);
    ctx.fillStyle='#6fb3e8'; ctx.fillRect(0,0,512,6);
    ctx.fillStyle='#fff'; ctx.font='bold 30px Arial'; ctx.textAlign='center';
    ctx.fillText('BIENVENIDO A BORDO',256,52);
    ctx.fillStyle='#a8d4f5'; ctx.font='24px Arial';
    ['Altitud de crucero  10.600 m','Velocidad  850 km/h','Cielo despejado · turbulencia leve','Tripulación disponible ante cualquier duda']
      .forEach((l,i)=>ctx.fillText(l,256,110+i*46));
  });
  [[-1,safetyT],[1,infoT]].forEach(([sd,t])=>{
    const bez=new THREE.Mesh(new THREE.BoxGeometry(1.08,0.66,0.04),mkStd(0x1d2128,0.4,0.2));
    bez.position.set(x+sd*1.3,1.85,zFront-0.1); scene.add(bez);
    const sc=new THREE.Mesh(new THREE.PlaneGeometry(1.0,0.585),new THREE.MeshBasicMaterial({map:t}));
    sc.position.set(x+sd*1.3,1.85,zFront-0.123); sc.rotation.y=Math.PI; scene.add(sc);
  });
}

// ── 7. ILUMINACIÓN de cabina: cálida y pareja, techo bañado desde las bins ──
function _cabinLighting(){
  const {x,floorY,zFront,zRear,R,cy}=CABIN, L=zFront-zRear, zm=(zFront+zRear)/2;
  // Franja de luz central en el techo
  const stripM=new THREE.MeshBasicMaterial({color:new THREE.Color(1.1,1.02,0.9)});
  const strip=new THREE.Mesh(new THREE.BoxGeometry(0.1,0.015,L-1.0),stripM);
  strip.position.set(x,cy+R-0.02,zm); scene.add(strip);
  // Luces puntuales dentro del tubo (antes estaban en y=5.5, fuera del fuselaje nuevo)
  for(let zz=zFront-2.2; zz>zRear+1; zz-=4.6){
    const l=new THREE.PointLight(0xffe7c8,0.55,6.5);
    l.position.set(x,2.75,zz); scene.add(l);
    l.userData.baseI=0.55; (cabinLights=cabinLights||{pts:[],strip:stripM}).pts.push(l);
  }
}

// ─── COCKPIT ─────────────────────────────────────
// ══════════════════════════════════════════════════
// SHOPS
// ══════════════════════════════════════════════════
// ══════════════════════════════════════════════════
// TIENDAS LATERALES DEL HALL -- Fase 6
// Seis locales con identidad visual diferenciada:
//   Cafetería · Kiosco Express · Librería & Prensa
//   Farmacia · Restaurante · Regalos & Souvenirs
// Estructura común via buildShopBase; cada local
// agrega cartelería y props propios.
// ══════════════════════════════════════════════════
function buildShops(){
  buildAeroInfoShop(-15.5,20);   // FASE 78: el local de AeroCafé es ahora el Centro de Información
  buildConvenienceStore(-15.5,40);   // FASE 56: pasa al lugar que dejó el consultorio
  buildNewsstand(-15.5,-17.2);   // FASE 70: entero dentro de la terminal
  buildPharmacy(15.5,15);
  buildRestaurant(15.5,-5);
  buildGiftShop(15.5,-17.2);     // FASE 70: entero dentro de la terminal
}

// ── FACHADA BASE ── pared trasera, laterales, fascia, vidrios, zócalo
// Retorna {inX, h, ry, s} para colocar props de cada local.
function buildShopBase(x,z,width,depth,wallCol,fasciaCol){
  const s=x<0?1:-1;
  const ry=x<0?-Math.PI/2:Math.PI/2;
  const bx=x+s*0.15;
  const inX=x+s*depth*0.52;
  const h=4.2;
  const wm=mkStd(wallCol,0.72,0.02);
  // Pared trasera
  const bw=new THREE.Mesh(mkBox(0.28,h,width),wm);
  bw.position.set(bx,h/2,z); bw.castShadow=true; scene.add(bw);
  // Paredes laterales
  [z-width/2,z+width/2].forEach(sz=>{   // (antes z+width: dejaba una pared suelta 4 m más allá del local)
    const sw=new THREE.Mesh(mkBox(depth,h,0.22),wm);
    sw.position.set(x+s*depth/2,h/2,sz); sw.castShadow=true; scene.add(sw);
  });
  // Fascia de color del local (proyecta al pasillo)
  const fascia=new THREE.Mesh(mkBox(depth+0.35,0.6,width+0.28),mkStd(fasciaCol,0.5,0.08));
  fascia.position.set(bx+s*(depth/2-0.02),h-0.3,z); scene.add(fascia);
  // Zócalo
  const sk=new THREE.Mesh(mkBox(depth,0.15,width-0.3),mkStd(0xb0a898,0.7,0.03));
  sk.position.set(x+s*depth/2,0.075,z); scene.add(sk);
  // Vitrinas de vidrio (dos paneles con hueco central de entrada)
  const gm=new THREE.MeshStandardMaterial({color:0xd0ecff,transparent:true,opacity:0.17,roughness:0.08,metalness:0.3});
  const pw=(width-2.2)/2;
  [z-width/2+0.15+pw/2,z+width/2-0.15-pw/2].forEach(gz=>{
    const gp=new THREE.Mesh(mkBox(0.08,h-0.82,pw-0.1),gm);
    gp.position.set(x+s*depth,h/2-0.41,gz); scene.add(gp);
  });
  return {inX,h,ry,s};
}

// ── 1. CAFETERÍA ─────────────────────────────────
function buildCafe(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,8.5,2.2,0x2c1a10,0xb06a28);
  // Mostrador con superficie
  const counter=new THREE.Mesh(mkBox(1.05,1.1,2.5),mkStd(0x3d2b1f,0.6,0.05));
  counter.position.set(inX,0.55,z); scene.add(counter);
  const ctop=new THREE.Mesh(mkBox(1.1,0.07,2.6),mkStd(0x5a3820,0.3,0.2));
  ctop.position.set(inX,1.135,z); scene.add(ctop);
  // Máquina de espresso + tubo de vapor
  cyl(inX,1.13,z-0.62,0.22,0.24,0.8,8,0x888888);
  cyl(inX,1.13,z-0.62,0.14,0.14,0.12,8,0x555555);
  const steam=new THREE.Mesh(mkBox(0.05,0.68,0.05),mkStd(0xdddddd,0.2,0.5));
  steam.position.set(inX+s*0.2,1.57,z-0.62); scene.add(steam);
  // Neón de tienda
  const nm=mkMat(0xf5c57a,{emissive:0xdd9900,emissiveIntensity:0.95});
  const neon=new THREE.Mesh(mkBox(3.6,0.055,0.055),nm);
  neon.position.set(inX,3.52,z); neon.rotation.y=ry; scene.add(neon);
  // Dos mesitas con sillas
  [[z-2.8],[z+2.8]].forEach(([tz])=>{
    box(x+s*1.8,0,tz,0.85,0.72,0.85,0x5d3a1a);
    const mt=new THREE.Mesh(mkBox(0.88,0.05,0.88),mkStd(0xfff8e0,0.35,0.05));
    mt.position.set(x+s*1.8,0.745,tz); scene.add(mt);
    [[-0.55,0],[0.55,0],[0,-0.55],[0,0.55]].forEach(([ddx,ddz])=>box(x+s*1.8+ddx,0,tz+ddz,0.36,0.44,0.36,0x3d2510));
  });
  // Cartel
  const ct=tex(480,220,(ctx)=>{
    ctx.fillStyle='#1e0e04'; ctx.fillRect(0,0,480,220);
    const g=ctx.createLinearGradient(0,170,0,220); g.addColorStop(0,'#9b4f12'); g.addColorStop(1,'#1e0e04');
    ctx.fillStyle=g; ctx.fillRect(0,168,480,52);
    ctx.fillStyle='#f5c57a'; ctx.font='bold 62px Georgia'; ctx.textAlign='center'; ctx.fillText('☕  AeroCafé',240,88);
    ctx.fillStyle='#d4944a'; ctx.font='25px Arial'; ctx.fillText('Espresso · Cappuccino · Pastries',240,140);
    ctx.fillStyle='rgba(255,255,255,0.55)'; ctx.font='19px Arial'; ctx.fillText('Abierto 24h  ·  Open 24h',240,192);
  });
  sign(inX,h-0.15,z,4.0,1.85,0.06,ct,ry,0x110800);
}

// ── FASE 78: CENTRO DE INFORMACIÓN AERONÁUTICA Y CALMA (ex AeroCafé) ──
// Mismo local del hall (antes de seguridad), con una pantalla grande en la
// pared del fondo y dos bancos para mirarla con calma.
function buildAeroInfoShop(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,8.5,2.2,0x0f2340,0x1f6fb0);
  const bx=x+s*0.15;
  // Pantalla grande en la pared del fondo (mira al pasillo)
  const frame=new THREE.Mesh(mkBox(0.12,2.0,3.9),mkStd(0x0b1a2c,0.5,0.2)); frame.position.set(bx+s*0.2,1.65,z); scene.add(frame);
  const scr=new THREE.Mesh(new THREE.PlaneGeometry(3.7,1.85),new THREE.MeshBasicMaterial({map:_aeroInfoScreenTex(),color:0xc8c8c8}));
  scr.position.set(bx+s*0.27,1.65,z); scr.rotation.y=s>0?Math.PI/2:-Math.PI/2; scene.add(scr);
  // Franja de luz azul bajo la pantalla y dos bancos
  const nm=mkMat(0x9fd3ff,{emissive:0x2f8fd8,emissiveIntensity:0.9});
  const neon=new THREE.Mesh(mkBox(0.05,0.05,3.8),nm); neon.position.set(bx+s*0.25,0.6,z); scene.add(neon);
  [z-1.6,z+1.6].forEach(tz=>{ box(x+s*1.75,0,tz,0.55,0.45,1.3,0x2f4f6e); box(x+s*1.75,0.45,tz,0.6,0.06,1.35,0xdfe8f0); });
  // FASE 98: cartel luminoso elevado, por encima de la fachada (el anterior quedaba tapado)
  const fx=x+s*2.35, ty=h+1.55, W=7.2, H=2.1, rot=s>0?Math.PI/2:-Math.PI/2;
  const ct=_ckTex(1440,420,(c)=>{
    const g=c.createLinearGradient(0,0,0,420); g.addColorStop(0,'#1b5fa8'); g.addColorStop(1,'#0c2c5a');
    c.fillStyle=g; c.fillRect(0,0,1440,420);
    c.strokeStyle='#bfe6ff'; c.lineWidth=14; c.strokeRect(10,10,1420,400);
    c.textAlign='center'; c.shadowColor='rgba(160,220,255,0.95)'; c.shadowBlur=26;
    c.fillStyle='#ffffff'; c.font='bold 92px Arial'; c.fillText('✈  CENTRO DE INFORMACIÓN',720,150,1360);
    c.fillText('AERONÁUTICA',720,262,1360);
    c.shadowColor='rgba(255,210,120,0.9)'; c.fillStyle='#ffd77a'; c.font='italic bold 64px Georgia';
    c.fillText('¿Querés saber cómo es un vuelo en avión?',720,365,1360);
  });
  const panel=new THREE.Mesh(new THREE.PlaneGeometry(W,H),new THREE.MeshBasicMaterial({map:ct,toneMapped:false}));
  panel.position.set(fx+s*0.07,ty,z); panel.rotation.y=rot; scene.add(panel);
  const back=new THREE.Mesh(mkBox(0.08,H+0.16,W+0.16),mkStd(0x0b1a2c,0.5,0.2)); back.position.set(fx,ty,z); scene.add(back);
  // Halo de luz alrededor (aditivo, sin luces extra)
  const halo=new THREE.Mesh(new THREE.PlaneGeometry(W+2.2,H+1.6),new THREE.MeshBasicMaterial({map:_ckTex(256,128,(c)=>{
      const r=c.createRadialGradient(128,64,10,128,64,128); r.addColorStop(0,'rgba(120,200,255,0.55)'); r.addColorStop(0.6,'rgba(80,170,255,0.18)'); r.addColorStop(1,'rgba(80,170,255,0)');
      c.fillStyle=r; c.fillRect(0,0,256,128); }),transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,toneMapped:false}));
  halo.position.set(fx+s*0.03,ty,z); halo.rotation.y=rot; scene.add(halo);
  // Soportes al techo del local
  [z-W/2+0.6,z+W/2-0.6].forEach(sz=>{ const p=new THREE.Mesh(mkBox(0.06,0.7,0.06),mkStd(0x9aa8b8,0.4,0.6)); p.position.set(fx,ty-H/2-0.3,sz); scene.add(p); });
}
function _aeroInfoScreenTex(){
  return _ckTex(1000,500,(c)=>{ c.fillStyle='#0f2340'; c.fillRect(0,0,1000,500);
    c.fillStyle='#2f8fd8'; c.fillRect(0,0,1000,74); c.fillStyle='#fff'; c.textAlign='center'; c.font='bold 40px Arial'; c.fillText('Entender el vuelo',500,51);
    AEROINFO.forEach((it,i)=>{ const col=i%4, row=Math.floor(i/4), x=24+col*242, y=96+row*178;
      c.fillStyle='#1c3a5c'; c.fillRect(x,y,226,162); c.font='58px Arial'; c.fillStyle='#fff'; c.fillText(it.ico,x+113,y+72);
      c.font='bold 21px Arial'; c.fillStyle='#e6f1fb'; const w=it.title.split(' '); let l1='',l2=''; w.forEach(t=>{ if((l1+' '+t).length<18&&!l2) l1=(l1?l1+' ':'')+t; else l2=(l2?l2+' ':'')+t; });
      c.fillText(l1,x+113,y+110,212); if(l2) c.fillText(l2,x+113,y+136,212); });
    c.fillStyle='#9fc6e4'; c.font='20px Arial'; c.fillText('Contenido educativo · Acercate y tocá para explorar',500,486); });
}

// ── 2. KIOSCO / TIENDA EXPRESS ───────────────────
function buildConvenienceStore(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,9.0,2.2,0x152535,0x1a7a3e);
  // Estantes de snacks y revistas contra la pared trasera
  box(x+s*0.4,0,z,0.55,2.8,8.4,0x1a3050);
  [0.55,1.1,1.75,2.35].forEach(dy=>{
    for(let i=-3;i<=3;i++){
      const cols=[0xee4444,0x44aa66,0xf5a623,0x4488cc,0xcc44aa,0x55ccaa,0xffcc22];
      const cm=new THREE.Mesh(mkBox(0.05,0.48,0.7),mkMat(cols[Math.abs(i+dy*3|0)%7]));
      cm.position.set(x+s*0.68,dy+0.24,z+i*1.1); scene.add(cm);
    }
  });
  // Frigorífico con vidrio emissivo (bebidas)
  const fridge=new THREE.Mesh(mkBox(0.72,2.1,1.2),mkStd(0x0a2840,0.3,0.1));
  fridge.position.set(x+s*0.4,1.05,z+3.8); scene.add(fridge);
  const fgm=new THREE.MeshStandardMaterial({color:0x88ccff,transparent:true,opacity:0.22,roughness:0.1,emissive:0x1a4466,emissiveIntensity:0.45});
  const fg=new THREE.Mesh(mkBox(0.06,1.82,1.0),fgm);
  fg.position.set(x+s*0.8,1.05,z+3.8); scene.add(fg);
  // Mostrador con registradora
  const counter=new THREE.Mesh(mkBox(1.0,1.05,1.8),mkStd(0x1a3050,0.6,0.05));
  counter.position.set(inX,0.525,z+3.2); scene.add(counter);
  const ctop=new THREE.Mesh(mkBox(1.05,0.06,1.85),mkStd(0x2a4870,0.3,0.12));
  ctop.position.set(inX,1.08,z+3.2); scene.add(ctop);
  addMonitor(inX,1.09,z+3.2);
  // Cartel
  const kt=tex(480,220,(ctx)=>{
    ctx.fillStyle='#0a1e30'; ctx.fillRect(0,0,480,220);
    ctx.fillStyle='#1a7a3e'; ctx.fillRect(0,166,480,54);
    ctx.fillStyle='#4ade80'; ctx.font='bold 60px Arial'; ctx.textAlign='center'; ctx.fillText('🛒  Tienda Express',240,85);
    ctx.fillStyle='#a3e8b8'; ctx.font='24px Arial'; ctx.fillText('Snacks · Bebidas · Revistas · Viaje',240,138);
    ctx.fillStyle='rgba(255,255,255,0.5)'; ctx.font='19px Arial'; ctx.fillText('Convenience Store  ·  24h',240,190);
  });
  sign(inX,h-0.15,z-0.8,4.2,1.85,0.06,kt,ry,0x001a08);
}

// ── 3. LIBRERÍA & PRENSA ─────────────────────────
function buildNewsstand(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,8.5,2.2,0x1c1c24,0x3a5a90);
  // Pared de libros (estante full-height)
  box(x+s*0.4,0,z,0.55,3.2,7.8,0x1a1a22);
  [0.38,0.98,1.58,2.18,2.78].forEach(dy=>{
    for(let i=-3;i<=3;i++){
      const cols=[0x3344aa,0xaa3344,0x44aa55,0xaa7722,0x664488,0x228899,0xcc5522];
      const bk=new THREE.Mesh(mkBox(0.06,0.52,0.66),mkMat(cols[((i+3)+Math.round(dy))%7]));
      bk.position.set(x+s*0.71,dy+0.26,z+i*1.02); scene.add(bk);
    }
  });
  // Expositor inclinado de revistas (frente)
  const rack=new THREE.Mesh(mkBox(0.52,2.0,2.2),mkStd(0x2a2a32,0.7,0.05));
  rack.position.set(x+s*1.5,1.0,z-2.8); scene.add(rack);
  [0xff4444,0x4466ff,0x44aa44,0xff9900,0xcc44cc,0x00cccc].forEach((c,i)=>{
    const mg=new THREE.Mesh(mkBox(0.05,0.52,0.75),mkMat(c));
    mg.position.set(x+s*1.8,0.68+(i%2)*0.6,z-3.5+(i%3)*0.72); scene.add(mg);
  });
  // Mesita de hojeado
  box(x+s*1.8,0,z+3.1,0.78,0.7,0.78,0x2a2832);
  const mt=new THREE.Mesh(mkBox(0.8,0.05,0.8),mkStd(0xddd8f0,0.4,0.05));
  mt.position.set(x+s*1.8,0.725,z+3.1); scene.add(mt);
  // Cartel
  const nt=tex(480,220,(ctx)=>{
    ctx.fillStyle='#10101a'; ctx.fillRect(0,0,480,220);
    ctx.fillStyle='#3a5a90'; ctx.fillRect(0,166,480,54);
    ctx.fillStyle='#7eb8ff'; ctx.font='bold 56px Georgia'; ctx.textAlign='center'; ctx.fillText('📚  Libros & Prensa',240,85);
    ctx.fillStyle='#aaccee'; ctx.font='24px Arial'; ctx.fillText('Libros · Revistas · Snacks',240,138);
    ctx.fillStyle='rgba(255,255,255,0.5)'; ctx.font='19px Arial'; ctx.fillText('Books · Magazines · Snacks',240,190);
  });
  sign(inX,h-0.15,z,4.0,1.85,0.06,nt,ry,0x040416);
}

// ── 4. FARMACIA ──────────────────────────────────
function buildPharmacy(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,8.5,2.2,0x0e2018,0x1a9050);
  // Estante de medicamentos (cajas ordenadas)
  box(x+s*0.4,0,z,0.55,3.0,7.8,0x0e2018);
  [0.48,1.08,1.68,2.28].forEach(dy=>{
    for(let i=-3;i<=3;i++){
      const c=(i+dy)%2===0?0xeeeef8:0xd0eedd;
      const bx2=new THREE.Mesh(mkBox(0.06,0.45,0.7),mkMat(c));
      bx2.position.set(x+s*0.7,dy+0.22,z+i*1.0); scene.add(bx2);
    }
  });
  // Cruz médica en pared trasera
  const crossT=tex(256,256,(ctx)=>{
    ctx.fillStyle='#0e2018'; ctx.fillRect(0,0,256,256);
    ctx.fillStyle='#22cc66';
    ctx.fillRect(98,30,60,196); ctx.fillRect(30,98,196,60);
  });
  sign(x+s*0.14,2.5,z,1.8,1.8,0.05,crossT,ry,0x002211);
  // Mostrador con superficie blanca
  const counter=new THREE.Mesh(mkBox(1.0,1.05,2.2),mkStd(0x1a4030,0.55,0.05));
  counter.position.set(inX,0.525,z+2.5); scene.add(counter);
  const ctop=new THREE.Mesh(mkBox(1.05,0.06,2.25),mkStd(0xf0f4f0,0.3,0.1));
  ctop.position.set(inX,1.08,z+2.5); scene.add(ctop);
  addMonitor(inX,1.09,z+2.5);
  // Cartel
  const pt=tex(480,220,(ctx)=>{
    ctx.fillStyle='#081410'; ctx.fillRect(0,0,480,220);
    ctx.fillStyle='#1a9050'; ctx.fillRect(0,166,480,54);
    ctx.fillStyle='#22cc66'; ctx.font='bold 60px Arial'; ctx.textAlign='center'; ctx.fillText('🏥  Farmacia',240,86);
    ctx.fillStyle='#88ddaa'; ctx.font='24px Arial'; ctx.fillText('Medicamentos · Primeros Auxilios',240,138);
    ctx.fillStyle='rgba(255,255,255,0.5)'; ctx.font='19px Arial'; ctx.fillText('Travel Essentials  ·  Pharmacy',240,190);
  });
  sign(inX,h-0.15,z-0.8,4.0,1.85,0.06,pt,ry,0x001108);
}

// ── 5. RESTAURANTE / BAR ─────────────────────────
function buildRestaurant(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,9.0,2.2,0x1e0e06,0xc86430);
  // Barra principal
  const bar=new THREE.Mesh(mkBox(1.0,1.2,4.6),mkStd(0x2a1a0a,0.6,0.05));
  bar.position.set(inX,0.6,z-1.0); scene.add(bar);
  const btop=new THREE.Mesh(mkBox(1.05,0.07,4.7),mkStd(0x4a2808,0.3,0.15));
  btop.position.set(inX,1.245,z-1.0); scene.add(btop);
  // Taburetes
  [z-2.8,z-1.2,z+0.3].forEach(tz=>{
    cyl(x+s*1.9,0,tz,0.16,0.18,0.95,8,0x3a2010);
    cyl(x+s*1.9,0.95,tz,0.22,0.22,0.07,8,0x5a3018);
  });
  // Botellero detrás de la barra
  box(x+s*0.38,0,z-1.0,0.42,2.8,4.0,0x1a0e04);
  [0.55,1.15,1.75,2.35].forEach(dy=>{
    for(let i=-1;i<=1;i++){
      const bcol=[0x8a4a10,0x225040,0xaa3333,0x334488][((dy*2+i+4)|0)%4];
      cyl(x+s*0.6,dy,z-1.0+i*1.2,0.07,0.09,0.42,8,bcol);
    }
  });
  // Mesa con sillas
  box(x+s*1.7,0,z+3.4,1.1,0.72,1.1,0x3d2a12);
  const mt=new THREE.Mesh(mkBox(1.12,0.05,1.12),mkStd(0xfff0d8,0.4,0.05));
  mt.position.set(x+s*1.7,0.745,z+3.4); scene.add(mt);
  [[-0.6,0],[0.6,0],[0,-0.6],[0,0.6]].forEach(([ddx,ddz])=>box(x+s*1.7+ddx,0,z+3.4+ddz,0.42,0.45,0.42,0x2a1a0a));
  // Cartel
  const rt=tex(480,220,(ctx)=>{
    ctx.fillStyle='#120804'; ctx.fillRect(0,0,480,220);
    ctx.fillStyle='#c86430'; ctx.fillRect(0,165,480,55);
    ctx.fillStyle='#f0a060'; ctx.font='bold 58px Georgia'; ctx.textAlign='center'; ctx.fillText('🍽  El Rincón',240,84);
    ctx.fillStyle='#cc7840'; ctx.font='24px Arial'; ctx.fillText('Cocina del Viajero · Todo el día',240,138);
    ctx.fillStyle='rgba(255,255,255,0.5)'; ctx.font='19px Arial'; ctx.fillText('Full Menu  ·  Coffee & Drinks',240,190);
  });
  sign(inX,h-0.15,z-1.5,4.5,1.85,0.06,rt,ry,0x110400);
}

// ── 6. REGALOS & SOUVENIRS ───────────────────────
function buildGiftShop(x,z){
  const {inX,h,ry,s}=buildShopBase(x,z,8.5,2.2,0x16102a,0x7040a0);
  // Estante de regalos con cajas de colores
  box(x+s*0.4,0,z,0.55,3.2,7.8,0x1a1030);
  [[0.4,0xe74c3c],[0.95,0x3498db],[1.5,0x2ecc71],[2.1,0xf39c12],[2.65,0x9b59b6]].forEach(([dy,c])=>{
    for(let i=-3;i<=2;i++){
      const bx2=new THREE.Mesh(mkBox(0.06,0.5,0.75),mkMat(c));
      bx2.position.set(x+s*0.7,dy+0.25,z+i*1.1); scene.add(bx2);
    }
  });
  // Peluches decorativos (cilindros con cabeza esférica)
  [[z-2.5,0xcc4488],[z,0x44aacc],[z+2.5,0xee8844]].forEach(([tz,c])=>{
    cyl(x+s*1.6,0,tz,0.22,0.28,0.65,8,c);
    const head=new THREE.Mesh(new THREE.SphereGeometry(0.3,8,8),mkMat(c));
    head.position.set(x+s*1.6,0.95,tz); scene.add(head);
  });
  // Mostrador con caja registradora
  const counter=new THREE.Mesh(mkBox(1.0,1.05,2.0),mkStd(0x2a2040,0.55,0.05));
  counter.position.set(inX,0.525,z+2.8); scene.add(counter);
  const ctop=new THREE.Mesh(mkBox(1.05,0.06,2.05),mkStd(0xc0a8e0,0.35,0.1));
  ctop.position.set(inX,1.08,z+2.8); scene.add(ctop);
  addMonitor(inX,1.09,z+2.8);
  // Cartel
  const gt=tex(480,220,(ctx)=>{
    ctx.fillStyle='#0e0818'; ctx.fillRect(0,0,480,220);
    const g=ctx.createLinearGradient(0,0,480,0); g.addColorStop(0,'#7040a0'); g.addColorStop(1,'#4a2870');
    ctx.fillStyle=g; ctx.fillRect(0,164,480,56);
    ctx.fillStyle='#c080f0'; ctx.font='bold 56px Arial'; ctx.textAlign='center'; ctx.fillText('🎁  Regalos & Souvenirs',240,84);
    ctx.fillStyle='#d0a0f8'; ctx.font='24px Arial'; ctx.fillText('Recuerdos · Regalos · Artesanías',240,138);
    ctx.fillStyle='rgba(255,255,255,0.5)'; ctx.font='19px Arial'; ctx.fillText('Gifts · Souvenirs · Handcraft',240,190);
  });
  sign(inX,h-0.15,z-0.5,4.2,1.85,0.06,gt,ry,0x080418);
}

// ══════════════════════════════════════════════════
// DIRECTION SIGNS
// ══════════════════════════════════════════════════
function buildDirectionSigns(){
  [
    {z:44,txt:'← CHECK-IN  🧳  |  🔍 SEGURIDAD →',bg:'#f5f0e8',fg:'#1a2e42'},
    {z:22,txt:'← SEGURIDAD  🔍  |  🛋 SALA ESPERA →',bg:'#f5f0e8',fg:'#1a2e42'},
    {z:2, txt:'← SALA ESPERA  |  ✈ EMBARQUE →',bg:'#1a3a55',fg:'#fff'},
    {z:-18,txt:'← EMBARQUE  ✈  |  🛫 AVIÓN →',bg:'#1a3a55',fg:'#fff'},
    {z:-38,txt:'← AVIÓN  🛫  |  🏁 LLEGADA →',bg:'#0d2235',fg:'#fff'},
  ].forEach(({z,txt,bg,fg})=>{
    const t=tex(1024,128,(ctx)=>{ ctx.fillStyle=bg; ctx.fillRect(0,0,1024,128); ctx.fillStyle=fg; ctx.font='bold 46px Arial'; ctx.textAlign='center'; ctx.fillText(txt,512,82); });
    sign(0,11,z,13,1.2,0.12,t,0,0x080e1a);
    [-4.5,4.5].forEach(dx=>box(dx,8.5,z,0.06,2.8,0.06,0x888888,false,false));
  });
}

// ══════════════════════════════════════════════════
// FLIGHT DEPARTURE BOARD
// ══════════════════════════════════════════════════
function buildFlightBoard(){
  flightBoardCanvas=document.createElement('canvas'); flightBoardCanvas.width=1024; flightBoardCanvas.height=512;
  flightBoardCtx=flightBoardCanvas.getContext('2d');
  flightBoardTexture=new THREE.CanvasTexture(flightBoardCanvas);
  drawFlightBoard();
  const bm=new THREE.MeshLambertMaterial({map:flightBoardTexture,emissive:0x111111,emissiveIntensity:0.3});
  const brd=new THREE.Mesh(mkBox(14,5.5,0.2),bm); brd.position.set(-4,8.5,36); scene.add(brd);
  box(-4,8.5,36.12,14.4,5.9,0.15,0x333344,false,false);
  [-6,6].forEach(dx=>box(-4+dx,8,36.05,0.3,5.8,0.3,0x555566,false,false));
}

function drawFlightBoard(){
  const ctx=flightBoardCtx,w=1024,h=512;
  ctx.fillStyle='#080e1a'; ctx.fillRect(0,0,w,h);
  const hg=ctx.createLinearGradient(0,0,w,0); hg.addColorStop(0,'#1a3a55'); hg.addColorStop(1,'#0d2235');
  ctx.fillStyle=hg; ctx.fillRect(0,0,w,72);
  ctx.fillStyle='#fff'; ctx.font='bold 34px Arial'; ctx.textAlign='center'; ctx.fillText('✈  SALIDAS · DEPARTURES',w/2,48);
  const cols=[20,160,420,560,760];
  ctx.fillStyle='#4a9eff'; ctx.font='bold 22px Arial'; ctx.textAlign='left';
  ['VUELO','DESTINO','HORA','PUERTA','ESTADO'].forEach((h2,i)=>ctx.fillText(h2,cols[i],96));
  ctx.strokeStyle='#4a9eff'; ctx.lineWidth=1; ctx.beginPath(); ctx.moveTo(10,102); ctx.lineTo(w-10,102); ctx.stroke();
  // F32: mismos datos dinámicos que las pantallas del techo (js/flight-schedule.js)
  const list=window.AeroFlights?AeroFlights.departures().slice(0,8):FLIGHTS;
  list.forEach((f,i)=>{
    const y=135+i*46;
    ctx.fillStyle=i%2===0?'rgba(255,255,255,0.04)':'transparent'; ctx.fillRect(10,y-28,w-20,44);
    ctx.fillStyle='#fff'; ctx.font='24px monospace';
    ctx.fillText(f.code,cols[0],y); ctx.fillText(f.dest,cols[1],y); ctx.fillText(f.time,cols[2],y); ctx.fillText(f.gate,cols[3],y);
    ctx.fillStyle=f.color||f.statusColor; ctx.font='bold 20px Arial'; ctx.fillText(f.status,cols[4],y);
  });
  const now=new Date();
  ctx.fillStyle='#555'; ctx.font='18px monospace'; ctx.textAlign='right';
  ctx.fillText(`${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`,w-15,h-12);
}

// ══════════════════════════════════════════════════
// EXTERIOR
// ══════════════════════════════════════════════════
// ══════════════════════════════════════════════════
// FASE 2 -- ESTRUCTURAS BASE DEL HALL
// Bancos · Postes info · Ventanales laterales
// Marcadores de corredor
// ══════════════════════════════════════════════════

// ─── BANCOS DE TRANSICIÓN ────────────────────────
// Pares de bancos entre zonas del recorrido.
// Posición lateral (x=±11) para no bloquear el corredor.
function buildTransitionBenches(){
  [{z:+38},{z:+16},{z:-2},{z:-20}].forEach(({z})=>{
    buildAirportBench(-11,z,-Math.PI/2); // izquierda, cara al centro
    buildAirportBench( 11,z, Math.PI/2); // derecha, cara al centro
  });
}

function buildAirportBench(x,z,ry){
  const g=new THREE.Group();
  // Fase 8: asientos → Lambert (sin especular, ahorra shader calls)
  const seatM=mkLamb(0x374558);             // azul pizarra
  const frameM=mkStd(0x8899aa,0.28,0.28);  // metal cepillado -- mantiene specular

  // 4 asientos conectados
  for(let i=0;i<4;i++){
    const sx=-1.6+i*1.08;
    const seat=new THREE.Mesh(mkBox(1.0,0.09,0.72),seatM);
    seat.position.set(sx,0.47,0); g.add(seat);
    const back=new THREE.Mesh(mkBox(1.0,0.55,0.07),seatM);
    back.position.set(sx,0.80,0.33); g.add(back);
  }
  // Apoyabrazos: extremos + central
  [-1.65,0,1.65].forEach(ax=>{
    const arm=new THREE.Mesh(mkBox(0.07,0.22,0.60),frameM);
    arm.position.set(ax,0.59,0.02); g.add(arm);
  });
  // Estructura metálica: 2 grupos de patas
  [-0.85,0.85].forEach(fx=>{
    const v=new THREE.Mesh(mkBox(0.06,0.47,0.06),frameM);
    v.position.set(fx,0.24,0); g.add(v);
    const h=new THREE.Mesh(mkBox(0.06,0.06,0.84),frameM);
    h.position.set(fx,0.06,0); g.add(h);
    const vb=new THREE.Mesh(mkBox(0.06,0.68,0.06),frameM);
    vb.position.set(fx,0.50,0.33); g.add(vb);
  });
  // Barra superior del respaldo
  const topBar=new THREE.Mesh(mkBox(3.58,0.06,0.06),frameM);
  topBar.position.set(0,1.02,0.33); g.add(topBar);

  g.position.set(x,0,z); g.rotation.y=ry;
  g.traverse(c=>{if(c.isMesh){c.castShadow=true;c.receiveShadow=true;}});
  scene.add(g);
}

// ─── POSTES DE INFORMACIÓN DIGITAL ───────────────
// 3 pares en zonas de transición (x=±7).
// No bloquean el corredor -- están en el área de tiendas.
function buildInfoPosts(){
  buildInfoPost(-7,+36,'ℹ INFORMACIÓN',0x5ba4d4);
  buildInfoPost(+7,+36,'ℹ INFORMACIÓN',0x5ba4d4);
  buildInfoPost(-7,+14,'⚡ CARGA · WiFi',0x4ecdc4);
  buildInfoPost(+7,+14,'⚡ CARGA · WiFi',0x4ecdc4);
  buildInfoPost(-7,-16,'🚻 SERVICIOS',0x52b788);
  buildInfoPost(+7,-16,'🚻 SERVICIOS',0x52b788);
}

function buildInfoPost(x,z,label,col){
  const g=new THREE.Group();
  const frameMat=mkStd(0x607d8b,0.35,0.18);
  const baseMat=mkStd(0x2d4a63,0.5,0.08);

  // Base hexagonal
  const base=new THREE.Mesh(new THREE.CylinderGeometry(0.30,0.34,0.11,6),baseMat);
  base.position.set(0,0.06,0); g.add(base);
  // Columna
  const col_=new THREE.Mesh(new THREE.CylinderGeometry(0.052,0.062,1.32,8),frameMat);
  col_.position.set(0,0.71,0); g.add(col_);
  // Cabezal
  const head=new THREE.Mesh(mkBox(0.48,0.36,0.09),mkStd(0x1a2230,0.4,0.1));
  head.position.set(0,1.55,0); g.add(head);
  // Pantalla con canvas
  const screenTex=tex(256,192,(ctx)=>{
    ctx.fillStyle='#06101e'; ctx.fillRect(0,0,256,192);
    const accent='#'+col.toString(16).padStart(6,'0');
    ctx.fillStyle=accent; ctx.fillRect(0,0,256,4);
    ctx.fillStyle='#fff'; ctx.font='bold 22px Arial'; ctx.textAlign='center';
    ctx.fillText(label,128,52);
    ctx.fillStyle='rgba(255,255,255,0.48)'; ctx.font='14px Arial';
    ctx.fillText('Toque para consultar',128,86);
    ctx.fillText('Touch to inquire',128,106);
    // QR decorativo
    ctx.fillStyle='#fff'; ctx.fillRect(96,128,64,46);
    ctx.fillStyle='#111';
    for(let qi=0;qi<4;qi++) for(let qj=0;qj<4;qj++)
      if((qi+qj+qi*qj)%2===0) ctx.fillRect(98+qi*13,130+qj*10,11,8);
  });
  const screenM=new THREE.MeshLambertMaterial({
    map:screenTex,
    emissive:new THREE.Color(col).multiplyScalar(0.10),
    emissiveIntensity:1
  });
  const screen=new THREE.Mesh(mkBox(0.42,0.30,0.04),screenM);
  screen.position.set(0,1.55,-0.05); g.add(screen);
  // Luz sutil
  const pl=new THREE.PointLight(col,0.16,3.2);
  pl.position.set(0,1.8,-0.7); g.add(pl);

  g.position.set(x,0,z);
  g.traverse(c=>{if(c.isMesh){c.castShadow=true;c.receiveShadow=true;}});
  scene.add(g);
}

// ══════════════════════════════════════════════════
// VENTANALES LATERALES -- Fase 7
// 5 ventanas por lado (vs. 3 anteriores), tamaño ampliado (7.5 × 5.5 u).
// 3 variantes de escena exterior: apron/plataforma, doble avión, jetway íntima.
// Las texturas se precomputan (3 canvas total) y se reusan para
// no generar 10 texturas distintas → rendimiento estable.
// ══════════════════════════════════════════════════
function buildSidewallWindows(){
  // Pre-renderizar las 3 variantes (reutilizadas entre ventanas)
  const extT=[0,1,2].map(v=>tex(768,384,(ctx)=>_drawExtScene(ctx,v)));

  // Posiciones en gaps libres de tiendas (verificado contra Fase 6)
  const pos=[
    {z:+44,vL:0,vR:1},
    {z:+28,vL:2,vR:0},
    {z: +6,vL:1,vR:2},
    {z:-14,vL:0,vR:1},
    {z:-38,vL:2,vR:0},
  ];
  pos.forEach(({z,vL,vR})=>{
    _buildSideWindow(-17,z,extT[vL]);
    _buildSideWindow(+17,z,extT[vR]);
  });

  // Ventanas adicionales laterales para mayor realismo (Fase 11)
  var extraWindows=tex(256,256,(ctx)=>{ctx.fillStyle='#c8dff0';ctx.fillRect(0,0,256,256);ctx.strokeStyle='#8ab4d0';ctx.lineWidth=3;ctx.strokeRect(10,10,236,236);ctx.strokeRect(16,16,224,224);});
  extraWindows.wrapS=extraWindows.wrapT=THREE.RepeatWrapping;
  var ewMat=new THREE.MeshStandardMaterial({map:extraWindows,roughness:0.1,metalness:0.3,transparent:true,opacity:0.7});
  [[-16,14],[-16,-2],[-16,-18],[16,14],[16,-2],[16,-18]].forEach(function(p){
    var ew=new THREE.Mesh(mkBox(0.2,3,5),ewMat);
    ew.position.set(p[0],2,p[1]);scene.add(ew);
  });
}

function _buildSideWindow(wx,wz,extTexture){
  const iw=wx<0?1:-1;
  const W=7.5, H=5.5, yc=5.5;
  const frameMat=mkStd(0xc8c8cc,0.28,0.35);

  // Marco de aluminio (4 barras perimetrales)
  [yc+H/2+0.08, yc-H/2-0.08].forEach(fy=>{
    const f=new THREE.Mesh(mkBox(0.22,0.14,W+0.3),frameMat);
    f.position.set(wx,fy,wz); scene.add(f);
  });
  [wz-W/2-0.08, wz+W/2+0.08].forEach(fz=>{
    const f=new THREE.Mesh(mkBox(0.22,H+0.3,0.14),frameMat);
    f.position.set(wx,yc,fz); scene.add(f);
  });
  // Barras divisorias interiores (patrón 2×2)
  const bH=new THREE.Mesh(mkBox(0.20,0.10,W-0.08),frameMat);
  bH.position.set(wx,yc,wz); scene.add(bH);
  const bV=new THREE.Mesh(mkBox(0.20,H-0.08,0.10),frameMat);
  bV.position.set(wx,yc,wz); scene.add(bV);
  // Antepecho destacado
  const sill=new THREE.Mesh(mkBox(0.34,0.12,W+0.5),mkStd(0xdad2c8,0.55,0.0));
  sill.position.set(wx+iw*0.10,yc-H/2+0.04,wz); scene.add(sill);

  // Panel de vista exterior (textura del apron)
  const glassMat=new THREE.MeshLambertMaterial({
    map:extTexture, transparent:true, opacity:0.93, side:THREE.DoubleSide
  });
  const glass=new THREE.Mesh(mkBox(0.09,H-0.14,W-0.14),glassMat);
  glass.position.set(wx+iw*0.10,yc,wz); scene.add(glass);

  // Tinte de vidrio (muy sutil, encima del panel)
  const tintM=new THREE.MeshStandardMaterial({
    color:0xd8f0ff,transparent:true,opacity:0.09,roughness:0.05,metalness:0.2
  });
  const tint=new THREE.Mesh(mkBox(0.05,H-0.14,W-0.14),tintM);
  tint.position.set(wx+iw*0.16,yc,wz); scene.add(tint);

  // Luz natural suave
  const wl=new THREE.PointLight(0xfff5e8,0.20,8);
  wl.position.set(wx+iw*2.8,5.8,wz); scene.add(wl);
}

// ── ESCENA EXTERIOR PROCEDURAL ──────────────────
// Dibuja cielo, nubes, plataforma de asfalto, marcas de rodaje,
// aeronaves y vehículos de apoyo tierra -- todo en canvas 2D.
function _drawExtScene(ctx,variant){
  const w=ctx.canvas.width, h=ctx.canvas.height;

  // Cielo degradado
  const sky=ctx.createLinearGradient(0,0,0,h*0.58);
  sky.addColorStop(0,'#3a7eb8'); sky.addColorStop(0.45,'#68aed6'); sky.addColorStop(1,'#bcd8f0');
  ctx.fillStyle=sky; ctx.fillRect(0,0,w,h*0.58);

  // Nubes sutiles
  ctx.globalAlpha=0.52; ctx.fillStyle='#f0f8ff';
  [[w*.12,h*.08,88,22],[w*.48,h*.04,130,18],[w*.78,h*.13,72,20]].forEach(([cx,cy,rx,ry])=>{
    ctx.beginPath(); ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2); ctx.fill();
  });
  ctx.globalAlpha=0.30;
  [[w*.30,h*.10,55,13],[w*.65,h*.08,82,14]].forEach(([cx,cy,rx,ry])=>{
    ctx.beginPath(); ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2); ctx.fill();
  });
  ctx.globalAlpha=1;

  // Neblina horizonte
  const haze=ctx.createLinearGradient(0,h*.52,0,h*.63);
  haze.addColorStop(0,'rgba(195,220,242,0)'); haze.addColorStop(1,'rgba(195,220,240,0.52)');
  ctx.fillStyle=haze; ctx.fillRect(0,h*.52,w,h*.12);

  // Hangares/edificios lejanos
  ctx.fillStyle='#8898aa';
  [[w*.06,30,44],[w*.28,18,34],[w*.62,24,50],[w*.85,34,58]].forEach(([bx,bh,bw])=>{
    ctx.fillRect(bx-bw/2,h*.58-bh,bw,bh);
    ctx.fillStyle='#707a86'; ctx.fillRect(bx-7,h*.58-bh+5,14,bh-5); ctx.fillStyle='#8898aa';
  });

  // Plataforma / tarmac
  const tarmac=ctx.createLinearGradient(0,h*.58,0,h);
  tarmac.addColorStop(0,'#586870'); tarmac.addColorStop(0.3,'#4a5a62'); tarmac.addColorStop(1,'#3a4a52');
  ctx.fillStyle=tarmac; ctx.fillRect(0,h*.58,w,h*.42);

  // Marcas de plataforma
  ctx.strokeStyle='rgba(255,255,255,0.28)'; ctx.lineWidth=2.5;
  ctx.setLineDash([22,16]);
  [h*.76,h*.89].forEach(my=>{ctx.beginPath();ctx.moveTo(0,my);ctx.lineTo(w,my);ctx.stroke();});
  ctx.setLineDash([]);
  ctx.strokeStyle='rgba(210,178,38,0.38)'; ctx.lineWidth=2; ctx.setLineDash([18,12]);
  ctx.beginPath(); ctx.moveTo(0,h*.70); ctx.lineTo(w,h*.70); ctx.stroke();
  ctx.setLineDash([]);

  // Escenas por variante
  if(variant===0){
    _drawPlane(ctx,w*.65,h*.44,1.05,'#d4d8e6');
    _drawPlane(ctx,w*.18,h*.52,0.52,'#dde0ea',true);
    _drawVehicle(ctx,w*.32,h*.73,'#e08030','fuel');
    // Pasarela de embarque
    ctx.fillStyle='#7888a0'; ctx.fillRect(w*.46,h*.60,100,11); ctx.fillRect(w*.46-12,h*.58,14,16);
  } else if(variant===1){
    _drawPlane(ctx,w*.35,h*.46,0.88,'#d6dae6');
    _drawPlane(ctx,w*.72,h*.50,0.64,'#e0e4ee',true);
    _drawVehicle(ctx,w*.55,h*.78,'#4488cc','luggage');
    ctx.fillStyle='#d04020'; ctx.fillRect(w*.18,h*.80,18,8); ctx.fillRect(w*.18-3,h*.81,5,7);
  } else {
    _drawPlane(ctx,w*.58,h*.41,1.18,'#d2d8e4');
    // Jetway detallada
    ctx.fillStyle='#78889a';
    ctx.fillRect(w*.22,h*.58,148,13); ctx.fillRect(w*.22-10,h*.56,14,18); ctx.fillRect(w*.22+146,h*.55,12,18);
    // Personal de tierra
    ctx.fillStyle='#f5a023'; [w*.38,w*.46].forEach(px=>{ctx.fillRect(px,h*.73,8,13);});
  }
}

// Perfil simplificado de aeronave comercial (fuselaje + alas + cola + motores + ventanas)
function _drawPlane(ctx,cx,cy,sc,color,flip=false){
  ctx.save(); ctx.translate(cx,cy); if(flip) ctx.scale(-1,1);
  ctx.fillStyle=color;
  // Fuselaje
  ctx.beginPath(); ctx.ellipse(0,0,68*sc,11*sc,0,0,Math.PI*2); ctx.fill();
  // Morro
  ctx.beginPath(); ctx.moveTo(60*sc,-3*sc); ctx.quadraticCurveTo(82*sc,0,60*sc,3*sc); ctx.fill();
  // Cola vertical
  ctx.beginPath();
  ctx.moveTo(-65*sc,-2*sc); ctx.lineTo(-55*sc,-22*sc); ctx.lineTo(-48*sc,-22*sc); ctx.lineTo(-44*sc,-2*sc);
  ctx.closePath(); ctx.fill();
  // Cola horizontal
  ctx.beginPath(); ctx.ellipse(-57*sc,2*sc,22*sc,5*sc,-0.12,0,Math.PI*2); ctx.fill();
  // Ala
  ctx.beginPath();
  ctx.moveTo(20*sc,-3*sc); ctx.lineTo(-32*sc,-3*sc); ctx.lineTo(-56*sc,-1*sc); ctx.lineTo(24*sc,3*sc);
  ctx.closePath(); ctx.fill();
  // Franja de aerolínea
  ctx.fillStyle='rgba(44,90,155,0.48)';
  ctx.fillRect(-62*sc,-4*sc,112*sc,5*sc);
  // Ventanas
  ctx.fillStyle='rgba(155,210,238,0.88)';
  for(let i=0;i<9;i++){ctx.beginPath();ctx.arc((-32+i*11)*sc,-4*sc,2.8*sc,0,Math.PI*2);ctx.fill();}
  // Motores
  ctx.fillStyle='#9aa0aa';
  ctx.beginPath(); ctx.ellipse(8*sc,9*sc,10*sc,5*sc,0,0,Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(-20*sc,10*sc,8*sc,4*sc,0,0,Math.PI*2); ctx.fill();
  // Aro motor
  ctx.fillStyle='#c0c5cc';
  ctx.beginPath(); ctx.arc(18*sc,9*sc,4*sc,0,Math.PI*2); ctx.fill();
  ctx.restore();
}

// Vehículo de plataforma: cabina + carrocería + ruedas + elemento del tipo
function _drawVehicle(ctx,x,y,color,type){
  ctx.fillStyle=color;
  ctx.fillRect(x-3,y-8,10,8);     // cabina
  ctx.fillRect(x-3,y,28,9);       // carrocería
  ctx.fillStyle='#222';
  [x+2,x+20].forEach(cx=>{ctx.beginPath();ctx.arc(cx,y+11,3.5,0,Math.PI*2);ctx.fill();});
  if(type==='fuel'){
    ctx.fillStyle='#e0e0e0';
    ctx.beginPath(); ctx.ellipse(x+22,y+4,15,6,0,0,Math.PI*2); ctx.fill();
  } else {
    ctx.fillStyle='rgba(0,0,0,0.3)';
    ctx.fillRect(x+10,y-1,14,7);  // carro de equipajes
  }
}

// ── VISTA DE PLATAFORMA DESDE LA ENTRADA -- Fase 7 ─
// Telón exterior visible desde el interior al mirar hacia la entrada
// (player empieza en z=52 mirando en +z; this plane is at z=62).
function buildEntranceTarmacView(){
  const extT=tex(1024,512,(ctx)=>{
    const w=1024,h=512;
    // Cielo
    const sky=ctx.createLinearGradient(0,0,0,h*.55);
    sky.addColorStop(0,'#3a7eb8'); sky.addColorStop(0.45,'#68b0d8'); sky.addColorStop(1,'#b8d8f0');
    ctx.fillStyle=sky; ctx.fillRect(0,0,w,h*.55);
    // Nubes
    ctx.globalAlpha=0.55; ctx.fillStyle='#f0f8ff';
    [[140,38,110,26],[480,22,170,22],[820,52,90,24]].forEach(([cx,cy,rx,ry])=>{
      ctx.beginPath(); ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2); ctx.fill();
    });
    ctx.globalAlpha=1;
    // Horizonte
    const haze=ctx.createLinearGradient(0,h*.48,0,h*.60);
    haze.addColorStop(0,'rgba(195,222,240,0)'); haze.addColorStop(1,'rgba(195,222,240,0.58)');
    ctx.fillStyle=haze; ctx.fillRect(0,h*.48,w,h*.13);
    // Edificios terminal
    ctx.fillStyle='#8898a8';
    [[130,55,280],[620,42,120],[820,70,160]].forEach(([bx,bh,bw])=>{
      ctx.fillRect(bx-bw/2,h*.55-bh,bw,bh);
    });
    // Tarmac
    const tarmac=ctx.createLinearGradient(0,h*.55,0,h);
    tarmac.addColorStop(0,'#566870'); tarmac.addColorStop(0.35,'#486058'); tarmac.addColorStop(1,'#3a4850');
    ctx.fillStyle=tarmac; ctx.fillRect(0,h*.55,w,h*.45);
    // Marcas
    ctx.strokeStyle='rgba(210,178,38,0.40)'; ctx.lineWidth=3; ctx.setLineDash([30,20]);
    [h*.72,h*.85].forEach(my=>{ctx.beginPath();ctx.moveTo(0,my);ctx.lineTo(w,my);ctx.stroke();});
    ctx.setLineDash([]);
    ctx.strokeStyle='rgba(255,255,255,0.25)'; ctx.lineWidth=2.5; ctx.setLineDash([18,14]);
    ctx.beginPath(); ctx.moveTo(w/2,h*.55); ctx.lineTo(w/2,h); ctx.stroke();
    ctx.setLineDash([]);
    // 3 aeronaves en plataforma
    _drawPlane(ctx,w*.58,h*.40,1.40,'#d0d8e6');
    _drawPlane(ctx,w*.16,h*.48,0.72,'#dde0ea',true);
    _drawPlane(ctx,w*.84,h*.50,0.60,'#d8dce8');
    // Pasarela central
    ctx.fillStyle='#778898';
    ctx.fillRect(w*.38,h*.56,165,14); ctx.fillRect(w*.38-12,h*.54,16,18);
    // Vehículos
    _drawVehicle(ctx,w*.43,h*.74,'#e08030','fuel');
    _drawVehicle(ctx,w*.22,h*.81,'#4488cc','luggage');
    // Personal (siluetas pequeñas)
    ctx.fillStyle='#f5a023';
    [w*.60,w*.67].forEach(px=>{ctx.fillRect(px,h*.74,8,13);});
    // Reflejo sutil
    const shine=ctx.createLinearGradient(0,0,w*.25,0);
    shine.addColorStop(0,'rgba(255,255,255,0.10)'); shine.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=shine; ctx.fillRect(0,0,w,h);
  });

  // Panel backdrop (visible al mirar hacia el exterior desde dentro del hall)
  const mat=new THREE.MeshLambertMaterial({map:extT,side:THREE.FrontSide});
  const backdrop=new THREE.Mesh(mkBox(38,12,0.12),mat);
  backdrop.position.set(0,7,62); scene.add(backdrop);

  // Piso de tarmac (continuación del suelo entre las puertas y el backdrop)
  const tarmacT=tex(512,512,(ctx)=>{
    const g=ctx.createLinearGradient(0,0,512,512);
    g.addColorStop(0,'#4a5860'); g.addColorStop(1,'#3a4850');
    ctx.fillStyle=g; ctx.fillRect(0,0,512,512);
    ctx.strokeStyle='rgba(200,170,35,0.38)'; ctx.lineWidth=4; ctx.setLineDash([32,22]);
    [128,256,384].forEach(l=>{
      ctx.beginPath(); ctx.moveTo(l,0); ctx.lineTo(l,512); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0,l); ctx.lineTo(512,l); ctx.stroke();
    });
    ctx.setLineDash([]);
  });
  tarmacT.wrapS=tarmacT.wrapT=THREE.RepeatWrapping; tarmacT.repeat.set(3,4);
  const tarmacFloor=new THREE.Mesh(
    new THREE.PlaneGeometry(38,14),
    new THREE.MeshLambertMaterial({map:tarmacT})
  );
  tarmacFloor.rotation.x=-Math.PI/2; tarmacFloor.position.set(0,0.01,56); scene.add(tarmacFloor);
}

// ─── MARCADORES DE BORDE DEL CORREDOR ────────────
// Jardineras/columnitas bajas en x=±10 a intervalos.
// Definen visualmente el límite corredor↔zona de tiendas.
// Altura 0.6 m -- no bloquean la vista. Alternadas: con/sin planta.
function buildCorridorEdgeMarkers(){
  const positions=[+44,+34,+22,+10,-1,-14,-25,-38];
  positions.forEach((mz,idx)=>{
    [-10,10].forEach(mx=>{
      const g=new THREE.Group();
      // Fase 8: macetas/postes decorativos → Lambert (no necesitan PBR)
      const stoneMat=mkLamb(0xd2cac0);

      // Base cuadrada
      const base=new THREE.Mesh(mkBox(0.60,0.50,0.60),stoneMat);
      base.position.set(0,0.25,0); g.add(base);
      // Moldura superior
      const top=new THREE.Mesh(mkBox(0.72,0.07,0.72),mkLamb(0xc8c0b4));
      top.position.set(0,0.54,0); g.add(top);

      // Alterna: jardinera con plantita vs. columna lisa
      if(idx%2===0){
        const soil=new THREE.Mesh(mkBox(0.56,0.16,0.56),mkLamb(0x2a3a2a));
        soil.position.set(0,0.66,0); g.add(soil);
        const lm=mkLamb(0x3d7a38);
        [[-0.11,0.08],[0.11,0.08],[0,-0.11],[0,0.11]].forEach(([dx,dz])=>{
          const leaf=new THREE.Mesh(new THREE.SphereGeometry(0.13,5,5),lm);
          leaf.position.set(dx,0.88,dz); leaf.scale.y=0.52; g.add(leaf);
        });
        // Centro de la planta
        const center=new THREE.Mesh(new THREE.SphereGeometry(0.10,5,5),lm);
        center.position.set(0,0.92,0); center.scale.y=0.5; g.add(center);
      }

      g.position.set(mx,0,mz);
      g.traverse(c=>{if(c.isMesh){c.castShadow=true;c.receiveShadow=true;}});
      scene.add(g);
    });
  });
}

// ─── FASE 3: PUESTOS FUNCIONALES DEL HALL ────────
// Mostradores modulares que dan identidad aeroportuaria
// sin invadir el corredor central (|x|>=9, lejos de
// los radios de activación de zona -- distancia > 9).
// Reutilizan el patrón Group + mkBox/mkStd ya usado
// en bancos, postes y ventanas (Fase 2).
function buildServicePosts(){
  buildServiceDesk(-9, 33, Math.PI/2,  {label:'CHECK-IN ADICIONAL', sub:'Aerolíneas asociadas · Partner counters', col:0x8b5cf6, icon:'🧳'});
  // FASE 108: se quitó el mostrador «Información y Orientación» (9,-5) a la salida de seguridad: confundía
  buildServiceDesk(-9,-33, Math.PI/2,  {label:'ASISTENCIA Y ACCESO', sub:'Movilidad reducida · Apoyo al pasajero', col:0x52b788, icon:'🤝'});
}

function buildServiceDesk(x,z,ry,cfg){
  const g=new THREE.Group();
  const bodyM=mkStd(0x2d4a63,0.6,0.15);
  const topM=mkStd(0x9fb3c8,0.4,0.25);
  const hexCol='#'+cfg.col.toString(16).padStart(6,'0');

  // Cuerpo del mostrador y superficie
  const front=new THREE.Mesh(mkBox(3.4,1.15,0.7),bodyM);
  front.position.set(0,0.575,0); g.add(front);
  const top=new THREE.Mesh(mkBox(3.7,0.1,0.85),topM);
  top.position.set(0,1.2,0); g.add(top);
  // Zócalo de color institucional (franja inferior)
  const stripe=new THREE.Mesh(mkBox(3.42,0.16,0.02),mkStd(cfg.col,0.5,0.1,{emissive:cfg.col,emissiveIntensity:0.18}));
  stripe.position.set(0,0.12,0.36); g.add(stripe);

  // Panel frontal con identificación (texto + ícono)
  const dt=tex(512,256,(ctx)=>{
    ctx.fillStyle='#16202c'; ctx.fillRect(0,0,512,256);
    const grad=ctx.createLinearGradient(0,0,512,256);
    grad.addColorStop(0,hexCol); grad.addColorStop(1,'#16202c');
    ctx.globalAlpha=0.30; ctx.fillStyle=grad; ctx.fillRect(0,0,512,256); ctx.globalAlpha=1;
    ctx.fillStyle='#fff'; ctx.font='bold 38px Arial'; ctx.textAlign='center';
    ctx.fillText(`${cfg.icon}  ${cfg.label}`,256,108);
    ctx.fillStyle='#cbd5e1'; ctx.font='21px Arial';
    ctx.fillText(cfg.sub,256,156);
  });
  const panel=new THREE.Mesh(mkBox(3.1,0.78,0.04),new THREE.MeshLambertMaterial({map:dt}));
  panel.position.set(0,0.62,0.37); g.add(panel);

  // Monitores sobre el mostrador (geometría simple, reutiliza estética de addMonitor)
  [-0.95,0.95].forEach(mx=>{
    const base=new THREE.Mesh(mkBox(0.1,0.22,0.06),mkStd(0x333344,0.6));
    base.position.set(mx,1.32,-0.18); g.add(base);
    const screen=new THREE.Mesh(mkBox(0.78,0.55,0.05),mkStd(0x1a1a2e,0.5));
    screen.position.set(mx,1.65,-0.2); g.add(screen);
    const glow=new THREE.Mesh(mkBox(0.7,0.46,0.02),new THREE.MeshLambertMaterial({color:0x1a4a7a,emissive:0x1a3355,emissiveIntensity:0.4}));
    glow.position.set(mx,1.65,-0.175); g.add(glow);
  });

  // Banderín colgante de identificación (visible desde lejos)
  const pt=tex(256,128,(ctx)=>{
    ctx.fillStyle=hexCol; ctx.fillRect(0,0,256,128);
    ctx.fillStyle='rgba(0,0,0,0.18)'; ctx.fillRect(0,98,256,30);
    ctx.fillStyle='#fff'; ctx.font='bold 30px Arial'; ctx.textAlign='center';
    ctx.fillText(`${cfg.icon}  ${cfg.label.split(' ')[0]}`,128,58);
    ctx.fillStyle='#fff'; ctx.font='16px Arial'; ctx.fillText(cfg.label.split(' ').slice(1).join(' '),128,86);
  });
  const flag=new THREE.Mesh(mkBox(1.7,0.85,0.05),new THREE.MeshLambertMaterial({map:pt,emissive:0x111111,emissiveIntensity:0.25}));
  flag.position.set(0,2.55,0); g.add(flag);
  const pole=new THREE.Mesh(mkBox(0.05,1.35,0.05),mkStd(0x8899aa,0.3,0.3));
  pole.position.set(0,1.95,0); g.add(pole);

  // Banqueta tras el mostrador (presencia funcional, sin NPC fijo)
  const stool=new THREE.Mesh(new THREE.CylinderGeometry(0.26,0.22,0.5,10),mkStd(0x374151,0.7,0.05));
  stool.position.set(0,0.25,-0.55); g.add(stool);
  const stoolTop=new THREE.Mesh(new THREE.CylinderGeometry(0.27,0.27,0.06,10),mkStd(0x4a5568,0.6,0.05));
  stoolTop.position.set(0,0.51,-0.55); g.add(stoolTop);

  g.position.set(x,0,z); g.rotation.y=ry;
  g.traverse(c=>{if(c.isMesh){c.castShadow=true; c.receiveShadow=true;}});
  scene.add(g);
}

function _keepOutsideHall(g){
  if(!g) return;
  const hall=new THREE.Box3(new THREE.Vector3(-18,-2,-73),new THREE.Vector3(18,15,57));
  const dir=g.position.x>=0?1:-1, bb=new THREE.Box3();
  g.updateMatrixWorld(true); bb.setFromObject(g);
  for(let i=0;i<40&&bb.intersectsBox(hall);i++){ g.position.x+=dir*2; g.updateMatrixWorld(true); bb.setFromObject(g); }
}
function buildExterior(){
  // Detailed planes at runway positions
  // Aviones estacionados afuera: si alguno toca el hall, se corre hacia afuera
  // (antes atravesaban la sala de espera y se veían como manchas blancas)
  [[-28,-44,0.12],[26,-30,-0.15],[-18,-12,0.05],[5,-55,Math.PI],[-35,-65,0.3]].forEach(([px,pz,ry])=>_keepOutsideHall(buildDetailedPlane(px,0,pz,ry)));
  // Ground service vehicles
  buildGroundVehicle(-10,0,-48,0.4,0xcccccc);
  buildGroundVehicle(15,0,-42,Math.PI*0.5,0xdd4400);
  buildGroundVehicle(-5,0,-38,-Math.PI*0.3,0xeeeeee);
  // Terminal approach lights (PAPI-style)
  const strobeMat=mkMat(0xffffff,{emissive:0xffffff,emissiveIntensity:1.0});
  for(let i=0;i<12;i++){
    const s=new THREE.Mesh(mkBox(0.3,0.5,0.3),strobeMat);
    s.position.set(0,0.3,-120-i*4); scene.add(s);
  }
  // Terminal directional signage (large signs visible from runway)
  const signMat=mkMat(0xffffff,{emissive:0xffffcc,emissiveIntensity:0.8});
  // "TERMINAL" sign above entrance
  const termSign=tex(512,128,(ctx)=>{
    ctx.fillStyle='#1a1a2e'; ctx.fillRect(0,0,512,128);
    ctx.fillStyle='#ffffff'; ctx.font='bold 60px Arial'; ctx.textAlign='center';
    ctx.fillText('AEROCALMA',256,75);
  });
  const termPanel=new THREE.Mesh(mkBox(20,3,0.5),new THREE.MeshLambertMaterial({map:termSign}));
  termPanel.position.set(0,10.5,35); scene.add(termPanel);
  // Perimeter fence posts along tarmac edges
  const fenceMat=mkMat(0x888888);
  for(let i=0;i<25;i++){
    const p=new THREE.Mesh(mkBox(0.2,2.5,0.2),fenceMat);
    p.position.set(-48,1.25,-55+i*12); scene.add(p); p.castShadow=true;
  }
  // Runway perimeter lights (faint white along runway edges visible from far)
  const periMat=mkMat(0xffffff,{emissive:0xffffff,emissiveIntensity:0.15});
  for(let i=0;i<40;i++){
    const pL=new THREE.Mesh(mkBox(0.15,0.15,0.15),periMat);
    pL.position.set(-15,0.1,-70+i*7); scene.add(pL);
    const pR=new THREE.Mesh(mkBox(0.15,0.15,0.15),periMat);
    pR.position.set(15,0.1,-70+i*7); scene.add(pR);
  }
  buildTower(55,0,0);
  addClouds();
}

function buildGroundVehicle(x,y,z,rot,color){
  const g=new THREE.Group(); g.position.set(x,y,z); g.rotation.y=rot;
  const body=new THREE.Mesh(mkBox(2.5,1.2,4),mkMat(color)); g.add(body);
  const cab=new THREE.Mesh(mkBox(1.2,1.0,1.5),mkMat(0x222233)); cab.position.set(0,0.7,-0.5); g.add(cab);
  [-1,1].forEach(sx=>{
    const w=new THREE.Mesh(mkBox(0.4,0.3,0.4),mkMat(0x111111));
    w.position.set(sx*0.8,0.15,1.2); g.add(w);
  });
  scene.add(g);
}

// ─── FASE 103: LIBREA EN EL AVIÓN DE LLEGADA (modelo simple) ─────────
// buildDetailedPlane: fuselaje a lo largo de x local (nariz en +x), radio 2.2.
// Franja + nombre + matrícula en los dos costados y una deriva propia con el emblema.
function _acSmallLivery(g){
  const L=AC_LIVERY, len=30, hM=1.7, W=3072, H=Math.round(W*hM/len*1.2), kx=W/len, ky=H/hM;
  const Y=y=>H-(y+0.15)*ky;                    // y local de -0.15 a 1.55
  const mk=sd=>{ const X=x=>(sd>0?x+15:15-x)*kx;  // en cada lado, la cola queda donde corresponde
   return _ckTex(W,H,(c)=>{ c.clearRect(0,0,W,H);
    c.fillStyle=L.navy; c.fillRect(0,Y(0.3),W,H-Y(0.3)); c.fillStyle=L.teal; c.fillRect(0,Y(0.48),W,Y(0.36)-Y(0.48));
    const t=(s,x,yb,hm)=>{ c.save(); c.translate(X(x),Y(yb)); c.scale(1,ky/kx); c.fillStyle=L.navy; c.textAlign='center'; c.font='bold '+Math.round(hm*kx)+'px Arial'; c.fillText(s,0,0); c.restore(); };
    t(L.name,1.5,0.72,0.62); t(L.reg,-11.5,0.72,0.42); }); };
  // Un plano por costado, mirando hacia afuera: el texto se lee bien de los dos lados
  [1,-1].forEach(sd=>{ const m=new THREE.Mesh(new THREE.PlaneGeometry(len,hM),new THREE.MeshStandardMaterial({map:mk(sd),alphaTest:0.4,roughness:0.45,metalness:0.1}));
    m.position.set(0,0.7,sd*2.24); m.rotation.y=sd>0?0:Math.PI; g.add(m); });
  // Deriva: reemplaza el poste fino por una aleta azul con el emblema
  g.children.forEach(c=>{ const p=c.geometry&&c.geometry.parameters; if(p&&p.width===0.5&&p.height===6) c.visible=false; });
  const sh=new THREE.Shape(); sh.moveTo(-15.2,1.9); sh.lineTo(-10.6,1.9); sh.lineTo(-13.4,7.4); sh.lineTo(-15.6,7.4); sh.closePath();
  const fg=new THREE.ExtrudeGeometry(sh,{depth:0.3,bevelEnabled:false}); fg.translate(0,0,-0.15);
  g.add(new THREE.Mesh(fg,mkStd(0x16324a,0.5,0.1)));
  const em=new THREE.MeshStandardMaterial({map:_acEmblemTex(),alphaTest:0.4,roughness:0.45,metalness:0.1,side:THREE.DoubleSide});
  [1,-1].forEach(sd=>{ const e=new THREE.Mesh(new THREE.PlaneGeometry(2.3,2.3),em); e.position.set(-13.6,4.8,sd*0.17); e.scale.x=-1; g.add(e); });   // el avioncito apunta a la nariz
}

function buildDetailedPlane(x,y,z,ry){
  const g=new THREE.Group(); g.position.set(x,y,z); g.rotation.y=ry;
  const fm=mkMat(0xf0f0f0); const bm=mkMat(0x2255aa);
  const fuse=new THREE.Mesh(new THREE.CylinderGeometry(2.2,2.2,30,14),fm); fuse.rotation.z=Math.PI/2; g.add(fuse);
  const nose=new THREE.Mesh(new THREE.ConeGeometry(2.2,6,14),fm); nose.rotation.z=Math.PI/2; nose.position.set(18,0,0); g.add(nose);
  [[0,-0.3,10],[0,-0.3,-10]].forEach(([ex,ey,ez])=>{ const w=new THREE.Mesh(mkBox(5,0.4,22),fm); w.position.set(ex,ey,ez); g.add(w); });
  [[-12,3,0]].forEach(([ex,ey,ez])=>{ const t=new THREE.Mesh(mkBox(0.5,6,0.5),fm); t.position.set(ex,ey,ez); g.add(t); });
  [[4,-2,7],[4,-2,-7]].forEach(([ex,ey,ez])=>{ const en=new THREE.Mesh(new THREE.CylinderGeometry(1.2,1.4,6,12),mkMat(0xaaaaaa)); en.rotation.z=Math.PI/2; en.position.set(ex,ey,ez); g.add(en); });
  const stripe=new THREE.Mesh(mkBox(30,0.4,1.2),bm); stripe.position.set(0,1.5,0); g.add(stripe);
  for(let wx=-8;wx<=10;wx+=2.2){ const wm=mkMat(0x88c8e8,{transparent:true,opacity:0.7}); [2.2,-2.2].forEach(wz=>{ const w=new THREE.Mesh(mkBox(0.1,0.9,1.1),wm); w.position.set(wx,1.8,wz); g.add(w); }); }
  scene.add(g);
  return g;
}

function buildTower(x,y,z){
  box(x,y,z,6,40,6,0xd8d0c8);
  box(x,40,z,10,5,10,0xc8c0b8,false,false);
  const gm=mkMat(0x88c8e8,{transparent:true,opacity:0.5}); const gl=new THREE.Mesh(mkBox(9.5,3.5,9.5),gm); gl.position.set(x,42.5,z); scene.add(gl);
  box(x,44.5,z,10.5,0.4,10.5,0xb0a898,false,false);
  box(x,45,z,0.3,8,0.3,0x888899,false,false);
  cyl(x+2,44.5,z,1.5,0.1,0.3,12,0x888899,false);
}

function addClouds(){
  const cm=mkMat(0xffffff,{transparent:true,opacity:0.88});
  for(let i=0;i<22;i++){
    const cx=(Math.random()-0.5)*500,cy=70+Math.random()*55,cz=(Math.random()-0.5)*500;
    const s=6+Math.random()*14;
    [0,1.5,-1.5,3,-3,0.8,-0.8].forEach(dx=>{ const c=new THREE.Mesh(new THREE.SphereGeometry(s*(0.5+Math.random()*0.5),7,7),cm); c.position.set(cx+dx*4,cy+(Math.random()-0.5)*5,cz+(Math.random()-0.5)*5); scene.add(c); });
  }
}

// ══════════════════════════════════════════════════
// PROP HELPERS
// ══════════════════════════════════════════════════
function addMonitor(x,y,z){
  box(x,y,z,0.9,0.65,0.06,0x1a1a2e);
  const sm=mkMat(0x1a4a7a,{emissive:0x1a3355,emissiveIntensity:0.4});
  const s=new THREE.Mesh(mkBox(0.82,0.55,0.02),sm); s.position.set(x,y+0.32,z-0.04); scene.add(s);
  box(x,y-0.05,z,0.1,0.25,0.06,0x333344); box(x,y-0.06,z,0.3,0.04,0.2,0x333344);
}

function addCart(x,z){
  [0,0.5,1.0].forEach(dy=>box(x,dy,z,0.8,0.06,1.5,0xaaaaaa));
  [-0.7,0.7].forEach(dz=>box(x,0,z+dz,0.06,1.1,0.06,0x888888,false));
  box(x,1.1,z,0.06,0.12,1.55,0x888888,false);
}

function addPlant(x,z){
  cyl(x,0,z,0.35,0.4,0.7,10,0x8b6344);
  cyl(x,0.7,z,0.05,0.05,1.2,6,0x556633);
  const lm=mkMat(0x3d7a3d);
  [[-0.3,0.5],[0.3,0.5],[0,0.8],[-0.4,0.3],[0.4,0.3]].forEach(([dx,dy])=>{ const l=new THREE.Mesh(new THREE.SphereGeometry(0.48,6,6),lm); l.position.set(x+dx,1.7+dy,z); l.scale.y=0.55; scene.add(l); });
}

function addPlantLarge(x,z){
  cyl(x,0,z,0.55,0.65,0.9,10,0x7a5a3a);
  cyl(x,0.9,z,0.08,0.08,1.8,6,0x556633);
  const lm=mkMat(0x2d6a2d);
  for(let i=0;i<8;i++){ const angle=(i/8)*Math.PI*2,r=0.5+(i%2)*0.3; const l=new THREE.Mesh(new THREE.SphereGeometry(0.62,6,6),lm); l.position.set(x+Math.cos(angle)*r,2.5+(i%3)*0.3,z+Math.sin(angle)*r); l.scale.y=0.55; scene.add(l); }
}

function addVending(x,z){
  box(x,0,z,1.1,2.3,0.75,0x2244aa);
  const vt=tex(128,256,(ctx)=>{ ctx.fillStyle='#0a1a44'; ctx.fillRect(0,0,128,256); ctx.fillStyle='#4488ff'; ctx.font='bold 16px Arial'; ctx.textAlign='center'; ctx.fillText('SNACKS & DRINKS',64,35); ['🥤','🍫','🥨','🍪','🥜','🍬'].forEach((e,i)=>{ctx.font='28px Arial'; ctx.fillText(e,32+(i%2)*60,80+Math.floor(i/2)*55);}); ctx.fillStyle='#223366'; ctx.fillRect(10,200,108,40); ctx.fillStyle='#88aaff'; ctx.font='13px Arial'; ctx.fillText('Introduce monedas',64,225); });
  sign(x,1.15,z-0.39,1.0,1.8,0.05,vt,0,0x000833);
}

function addSuitcase(x,y,z,color){
  box(x,y-0.4,z,0.72,0.58,0.32,color);
  box(x,y,z,0.62,0.06,0.27,0x888888,false);
}

// ══════════════════════════════════════════════════
// CHARACTER BUILDER V2 -- GTA-style realistic humanoids
// Proporciones reales 1:7.5, PBR materials, mayor detalle
// ══════════════════════════════════════════════════
const SKINS=[0xfde0bd,0xf5c8a0,0xe8b88a,0xc88a52,0x9a6438,0xfad6a5];
const HAIRS=[0x0f0b08,0x3b1f0f,0x6b4226,0xd4a832,0x888888,0xcc4400,0x1a0f08];
// FASE 55: paleta de ropa suave (pasteles y tonos corporativos apagados): baja estimulación visual
const TOPS =[0x7fa3c6,0xc98f8f,0x8fb59a,0xb2a2c9,0xd8b77c,0x7fb5b3,0x9c8572,0xc6a0b2,0x5f7a95,0xe2d8c6,0x8d9fb0,0xa7b98a];
const PANTS=[0x2f3a4a,0x4a4438,0x3b3f46,0x5a5f6a,0x6b6153,0x2e3440,0x7a7f88];

function buildCharacter(opts){
  const{skin=0xf5c8a0,hair=0x1a1008,top=0x1a4a99,pants=0x1a2a3a,shoes=0x0a0a0a,
        role='civilian',hatCol=0x0d1f3c,tieCol=0xbb1111}=opts;
  const g=new THREE.Group();

  // Materiales PBR por tipo de superficie
  const sM=mkStd(skin,0.62,0.0);                       // piel -- ligera especularidad
  const tM=mkStd(top,0.88,0.0);                        // tela ropa -- mate
  const pM=mkStd(pants,0.85,0.0);                      // pantalón
  const shM=mkStd(shoes,0.35,0.15);                    // zapatos -- cuero brillante
  const wM=mkStd(0xfafafa,0.1,0.0);                    // blanco ojos
  const dM=mkStd(0x050508,0.4,0.0);                    // pupilas
  const darkTop=mkStd(top,0.95,0.0,{color:new THREE.Color(top).multiplyScalar(0.6)});

  const BX=(w,h,d,m,px,py,pz,rx=0,ry=0)=>{
    const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
    o.position.set(px,py,pz); o.rotation.x=rx; o.rotation.y=ry;
    o.castShadow=true; o.receiveShadow=true; return o;
  };
  const SP=(r,segs,m,px,py,pz)=>{
    const o=new THREE.Mesh(new THREE.SphereGeometry(r,segs,Math.ceil(segs*0.7)),m);
    o.position.set(px,py,pz); o.castShadow=true; return o;
  };
  const CY=(rt,rb,h,s,m,px,py,pz)=>{
    const o=new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,s),m);
    o.position.set(px,py,pz); o.castShadow=true; return o;
  };
  const CO=(r,h,s,m,px,py,pz)=>{
    const o=new THREE.Mesh(new THREE.ConeGeometry(r,h,s),m);
    o.position.set(px,py,pz); o.castShadow=true; return o;
  };

  // ── FASE 55: rasgos variados por persona (semilla estable) ──
  // Silueta femenina/masculina, peinado y anteojos: deja de ser "la misma
  // persona repetida" sin texturas pesadas.
  const seed=(opts.seed!=null)?opts.seed:Math.floor(Math.random()*1e6);
  const rnd=(k)=>{ const x=Math.sin(seed*12.9898+k*78.233)*43758.5453; return x-Math.floor(x); };
  const female=(opts.female!=null)?opts.female:(role==='civilian'&&rnd(1)<0.5);
  const glasses=(opts.glasses!=null)?opts.glasses:(role==='civilian'&&rnd(2)<0.3);
  const HAIR_STYLES=female?['long','bob','bun','ponytail']:['short','short','side','bald','cap'];
  const hairStyle=opts.hairStyle||HAIR_STYLES[Math.floor(rnd(3)*HAIR_STYLES.length)];
  const shW=female?0.94:1.06;   // ancho de hombros
  const hipW=female?1.08:1.0;   // ancho de cadera

  // ── PIERNAS ARTICULADAS: cadera (muslo) → rodilla (pierna + zapato)
  // El zapato viaja con la pierna: antes quedaba "pegado" al piso al caminar.
  const legPivotY=0.85;
  const soleM=mkStd(0x050505,0.6,0.0);
  const shoeM=mkStd(shoes,0.32,0.18);
  const sockM=mkStd(0xdddddd,0.9,0);
  [-1,1].forEach(s=>{
    const lg=new THREE.Group(); lg.position.set(s*0.135*hipW,legPivotY,0);
    // Muslo cónico (más ancho arriba)
    lg.add(new THREE.Mesh(new THREE.CylinderGeometry(0.112*hipW,0.093,0.42,9),pM));
    lg.children[0].position.set(0,-0.21,0); lg.children[0].castShadow=true;
    // Rodilla -- pivote de la pierna inferior
    const kg=new THREE.Group(); kg.position.set(0,-0.42,0); lg.add(kg);   // lg.children[1] (ver _joint)
    const knee=SP(0.094,7,mkStd(pants,0.9,0),0,0,0.01); knee.scale.set(1,0.8,0.95); kg.add(knee);
    // Pantorrilla
    const calf=new THREE.Mesh(new THREE.CylinderGeometry(0.088,0.068,0.33,9),pM); calf.position.set(0,-0.19,0); calf.castShadow=true; kg.add(calf);
    // Calcetín, zapato (suela + cuerpo + puntera redondeada)
    const sx=s*0.01;
    kg.add(BX(0.15,0.07,0.17,sockM,sx,-0.31,-0.01));
    kg.add(BX(0.21,0.04,0.34,soleM,sx,-0.41,0.05));
    kg.add(BX(0.19,0.08,0.30,shoeM,sx,-0.36,0.04));
    const pt=new THREE.Mesh(new THREE.SphereGeometry(0.098,8,6),shoeM);
    pt.scale.set(1,0.55,1.2); pt.position.set(sx,-0.357,0.17); pt.castShadow=true; kg.add(pt);
    kg.userData.isJoint=true;
    lg.userData={isLeg:true,side:-s}; g.add(lg);
  });

  // ── CINTURA y cadera
  { const h=new THREE.Mesh(new THREE.CylinderGeometry(0.155*hipW,0.18*hipW,0.12,10),pM); h.position.set(0,0.88,0); h.castShadow=true; g.add(h); }

  // ── TORSO en cápsula: perfil de revolución (cintura → pecho → hombros
  // redondeados), aplanado en profundidad. Silueta en V (FASE 55): cintura
  // más fina y hombros más anchos; en la silueta femenina, cadera más marcada.
  { const prof=(female
        ?[[0,0.84],[0.165,0.845],[0.18,0.9],[0.165,1.0],[0.168,1.1],[0.2,1.24],[0.215,1.34],[0.215,1.42],[0.18,1.475],[0.105,1.505],[0,1.51]]
        :[[0,0.84],[0.15,0.845],[0.166,0.9],[0.17,1.0],[0.19,1.12],[0.232,1.26],[0.25,1.35],[0.244,1.42],[0.2,1.478],[0.11,1.507],[0,1.512]])
      .map(([r,y])=>new THREE.Vector2(r,y));
    const torso=new THREE.Mesh(new THREE.LatheGeometry(prof,16),tM);
    torso.scale.set(shW,1,0.6); torso.castShadow=true; torso.receiveShadow=true; g.add(torso); }
  // Cuello de la prenda (civiles): remate claro u oscuro según la prenda
  if(role==='civilian'){
    const col=new THREE.Mesh(new THREE.TorusGeometry(0.1,0.025,6,14),mkStd(rnd(4)<0.5?0xf2efe8:new THREE.Color(top).multiplyScalar(0.7).getHex(),0.8,0));
    col.rotation.x=Math.PI/2; col.position.set(0,1.5,0.005); col.scale.set(1,0.85,1); g.add(col);
    // Bandolera/mochila para algunos pasajeros
    if(!opts.doctorOutfit&&!opts.noBag&&rnd(5)<0.35){
      const strapM=mkStd([0x3b3a3a,0x6b4a2f,0x2f4a5e][Math.floor(rnd(6)*3)],0.7,0);
      const st=BX(0.05,0.62,0.02,strapM,0,1.2,0.142); st.rotation.z=0.62; g.add(st);
      const st2=BX(0.05,0.62,0.02,strapM,0,1.2,-0.142); st2.rotation.z=-0.62; g.add(st2);
      g.add(BX(0.08,0.24,0.30,strapM,0.215*hipW,0.9,0));   // bolso al costado
    }
  }
  // Hombros redondeados -- esferas
  [-0.28*shW,0.28*shW].forEach(sx=>{
    const sh=SP(0.112,8,tM,sx,1.43,0); sh.scale.set(1,0.8,0.9); g.add(sh);
  });

  // ── BRAZOS ARTICULADOS: hombro (brazo) → codo (antebrazo + mano)
  [-1,1].forEach(s=>{
    const ag=new THREE.Group(); ag.position.set(s*0.33*shW,1.43,0);
    ag.rotation.z=s*0.06;   // brazos apenas separados del cuerpo (postura relajada)
    // Brazo superior
    ag.add(new THREE.Mesh(new THREE.CylinderGeometry(female?0.082:0.092,0.078,0.34,8),tM));
    ag.children[0].position.set(0,-0.18,0); ag.children[0].castShadow=true;
    // Codo -- pivote del antebrazo
    const eg=new THREE.Group(); eg.position.set(0,-0.37,0); ag.add(eg);
    const elb=SP(0.078,7,mkStd(top,0.9,0),0,0,0); elb.scale.set(1,0.75,1); eg.add(elb);
    // Antebrazo (manga hasta el codo, piel después)
    const fa=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.058,0.30,8),sM); fa.position.set(0,-0.17,0); fa.castShadow=true; eg.add(fa);
    // Mano: forma simple y redondeada
    { const hand=SP(0.066,9,sM,0,-0.36,0.01); hand.scale.set(0.9,1.3,0.72); eg.add(hand); }
    eg.userData.isJoint=true;
    ag.userData={isArm:true,side:s}; g.add(ag);
  });

  // ── CUELLO con forma más natural
  const nk=CY(0.082,0.098,0.2,8,sM,0,1.58,0); g.add(nk);

  // ── CABEZA (proporción 1:7.5 -- más pequeña que antes)
  const hg=new THREE.Group(); hg.position.set(0,1.72,0);

  // Cráneo -- elipsoide
  const headSph=new THREE.Mesh(new THREE.SphereGeometry(0.195,14,12),sM);
  headSph.scale.set(1,1.08,0.95); hg.add(headSph);
  // FASE 55: rostro simplificado y limpio -- mandíbula redondeada (no caja),
  // ojos chicos y serenos, nariz simple, sonrisa suave y rubor apenas marcado.
  const shade=(hex,k)=>new THREE.Color(hex).multiplyScalar(k).getHex();
  const jaw=SP(0.175,12,sM,0,-0.1,0.015); jaw.scale.set(0.92,0.78,0.9); hg.add(jaw);
  const chin=SP(0.06,8,sM,0,-0.19,0.1); chin.scale.set(1.1,0.7,0.8); hg.add(chin);
  const blushM=mkStd(new THREE.Color(skin).lerp(new THREE.Color(0xe39a8c),0.35).getHex(),0.7,0);
  [-0.105,0.105].forEach(ex=>{ const ck=SP(0.036,6,blushM,ex,-0.045,0.158); ck.scale.set(1.2,0.7,0.6); hg.add(ck); });

  // Ojos -- pequeños, con iris, pupila y brillo
  const eyeWhiteM=mkStd(0xf6f4f0,0.2,0.0);
  const irisColors=[0x3a5a8a,0x3f6a45,0x5a3a20,0x4a4a55,0x2e3f66];
  const irisMat=mkStd(opts.iris!=null?opts.iris:irisColors[Math.floor(rnd(9)*irisColors.length)],0.3,0.05);
  const lidM=mkStd(shade(skin,0.9),0.8,0);
  [-0.075,0.075].forEach(ex=>{
    const ew=SP(0.036,8,eyeWhiteM,ex,0.02,0.168); ew.scale.set(1.15,0.85,0.7); hg.add(ew);  // blanco
    hg.add(SP(0.023,7,irisMat,ex,0.018,0.187));     // iris
    hg.add(SP(0.014,6,dM,ex,0.018,0.197));          // pupila
    hg.add(SP(0.006,4,wM,ex+0.008,0.026,0.206));    // brillo
    const lid=BX(0.085,0.016,0.02,lidM,ex,0.045,0.184); lid.rotation.x=-0.25; hg.add(lid); // párpado
  });

  // Cejas finas con leve ángulo
  const browM=mkStd(shade(hair,0.85),0.9,0);
  [[-0.075,0.084,0.19,0.07],[0.075,0.084,0.19,-0.07]].forEach(([ex,ey,ez,rz])=>{
    const br=BX(0.08,opts.lashes?0.01:0.016,0.016,browM,ex,ey+(opts.lashes?0.006:0),ez); br.rotation.z=rz; hg.add(br);
  });

  // Nariz -- tabique y punta
  const noseM=mkStd(shade(skin,0.94),0.7,0);
  hg.add(CO(0.024,0.07,6,noseM,0,-0.025,0.196));
  hg.add(SP(0.028,6,noseM,0,-0.056,0.2));

  // Boca -- sonrisa suave (medio toro)
  const lipM=mkStd(new THREE.Color(skin).multiply(new THREE.Color(0.82,0.5,0.46)).getHex(),0.6,0.02);
  const smile=new THREE.Mesh(new THREE.TorusGeometry(0.036,0.008,5,12,Math.PI),lipM);
  smile.rotation.z=Math.PI; smile.position.set(0,-0.092,0.176); smile.scale.set(1,0.55,1); smile.castShadow=false; hg.add(smile);

  // Orejas con hélix insinuado
  [-0.21,0.21].forEach(ex=>{
    const ear=SP(0.068,7,sM,ex,-0.01,0.01); ear.scale.set(0.55,0.9,1); hg.add(ear);
    hg.add(BX(0.02,0.04,0.04,mkStd(Math.max(skin-0x080404,0),0.7,0),ex,-0.04,0.01));
  });

  // PELO -- más volumen y detalle
  const hrM=mkStd(hair,0.85,0.02);
  const hShineM=mkStd(Math.min(hair+0x181008,0xffffff),0.4,0.05); // brillo de pelo

  if(!opts.noHat&&(role==='police'||role==='agent'||role==='pilot'||role==='attendant')){
    // Sombrero de uniforme
    const htM=mkStd(hatCol,0.6,0.05);
    hg.add(BX(0.50,0.05,0.48,htM,0,0.235,-0.025)); // ala/brim
    hg.add(BX(0.40,0.22,0.38,htM,0,0.355,0.01));   // copa
    // Costura del sombrero
    hg.add(BX(0.41,0.015,0.39,mkStd(Math.max(hatCol-0x101010,0),0.5,0.1),0,0.248,0.01));
    if(role==='pilot'){
      hg.add(BX(0.41,0.038,0.39,mkStd(0xd4a800,0.3,0.4),0,0.262,0.01)); // banda dorada
      hg.add(BX(0.095,0.075,0.035,mkStd(0xd4a800,0.2,0.5),0,0.445,0.185)); // insignia alas
    }
    if(role==='police'){
      hg.add(BX(0.085,0.065,0.028,mkStd(0xd4aa00,0.2,0.5),0,0.435,0.185));
    }
    if(role==='attendant'){
      hg.add(BX(0.41,0.028,0.39,mkStd(0xaa1111,0.4,0.1),0,0.262,0.01));
    }
    // Pelo lateral visible
    hg.add(BX(0.36,0.12,0.07,hrM,0,0.15,-0.175));
    hg.add(BX(0.09,0.20,0.36,hrM,-0.18,0.13,0));
    hg.add(BX(0.09,0.20,0.36,hrM, 0.18,0.13,0));
  } else {
    // FASE 55: peinados con casquete esférico + semicilindros (sin texturas)
    const hairDS=mkStd(hair,0.85,0.02,{side:THREE.DoubleSide});
    const cap=(m,r,tilt,y,thL)=>{ const o=new THREE.Mesh(new THREE.SphereGeometry(r,16,9,0,Math.PI*2,0,thL||Math.PI*0.5),m);
      o.position.set(0,y,0); o.rotation.x=tilt; o.castShadow=true; return o; };
    const back=(r0,r1,h,y,th0,thL)=>{ const o=new THREE.Mesh(new THREE.CylinderGeometry(r0,r1,h,14,1,true,th0,thL),hairDS);
      o.position.set(0,y,-0.005); o.castShadow=true; return o; };
    if(hairStyle==='slick'){
      // FASE 62: pelo tirante hacia atrás, raya al medio y rodete bajo (uniforme)
      hg.add(cap(hrM,0.214,-0.3,0.045));
      hg.add(back(0.212,0.214,0.15,0.03,Math.PI*0.6,Math.PI*0.8));                         // costados y nuca, tirantes
      const bun=SP(0.085,10,hrM,0,-0.02,-0.215); bun.scale.set(1.05,0.9,0.85); hg.add(bun); // rodete bajo
    } else if(hairStyle==='swept'){
      hg.add(cap(hrM,0.218,-0.36,0.055));                                        // casquete
      const top=SP(0.17,10,hrM,0,0.17,0.02); top.scale.set(1.12,0.42,1.12); top.rotation.x=-0.2; hg.add(top); // volumen peinado hacia atrás
      hg.add(BX(0.3,0.14,0.06,mkStd(shade(hair,0.75),0.85,0),0,0.0,-0.175));    // nuca más oscura
      [-1,1].forEach(sd=>hg.add(BX(0.03,0.12,0.12,mkStd(shade(hair,0.8),0.85,0),sd*0.2,0.03,0.07)));  // patillas cortas
      const sh=BX(0.18,0.02,0.2,hShineM,-0.04,0.245,0.0); sh.rotation.z=-0.1; hg.add(sh);         // brillo plateado
    } else if(hairStyle==='bald'){
      // Corona despejada: solo una franja de pelo corto atrás y a los costados
      hg.add(back(0.2,0.198,0.12,0.07,Math.PI*0.62,Math.PI*0.76));
    } else if(hairStyle==='cap'){
      const capCol=[0x2f4f6b,0xb9463c,0x3f6b4a,0xe8e2d4,0x1d1d22][Math.floor(rnd(7)*5)];
      const cM=mkStd(capCol,0.75,0);
      hg.add(back(0.2,0.198,0.1,0.04,Math.PI*0.62,Math.PI*0.76));     // pelo que asoma
      hg.add(cap(cM,0.214,-0.12,0.06));
      const vis=new THREE.Mesh(new THREE.CylinderGeometry(0.16,0.16,0.018,14,1,false,-Math.PI*0.42,Math.PI*0.84),cM);
      vis.position.set(0,0.075,0.12); vis.rotation.x=0.12; vis.castShadow=true; hg.add(vis);   // visera
      hg.add(SP(0.018,5,cM,0,0.272,0.0));                                                   // botón
    } else {
      hg.add(cap(hrM,0.216,-0.32,0.05));                                   // casquete
      if(hairStyle==='short'||hairStyle==='side') hg.add(BX(0.3,0.14,0.06,hrM,0,0.0,-0.175)); // nuca
      if(hairStyle==='side'){ const p=BX(0.2,0.05,0.09,hShineM,0.06,0.17,0.15); p.rotation.z=-0.25; hg.add(p); } // raya al costado
      if(hairStyle==='long') hg.add(back(0.215,0.235,0.5,-0.12,Math.PI*0.4,Math.PI*1.2));   // pelo largo atrás
      if(hairStyle==='bob')  hg.add(back(0.218,0.232,0.3,-0.02,Math.PI*0.32,Math.PI*1.36)); // carré a la mandíbula
      if(hairStyle==='bun'){ hg.add(SP(0.095,8,hrM,0,0.16,-0.2)); }
      if(hairStyle==='ponytail'){ hg.add(SP(0.06,6,hrM,0,0.1,-0.215));
        const tail=SP(0.07,7,hrM,0,-0.06,-0.25); tail.scale.set(0.7,1.9,0.7); tail.rotation.x=0.35; hg.add(tail); }
      // Brillo de pelo
      const shineStrip=BX(0.2,0.02,0.16,hShineM,0.05,0.255,0.02); shineStrip.rotation.z=0.12; if(!opts.psaUniform&&!opts.tcp&&role!=='pilot') hg.add(shineStrip);
    }
  }
  // Sienes canosas (opcional)
  if(opts.temples!=null){
    const tM=mkStd(opts.temples,0.9,0);
    [-1,1].forEach(sd=>{ const t=SP(0.07,8,tM,sd*0.196,0.06,0.03); t.scale.set(0.4,0.9,1.0); hg.add(t); });
  }
  // Pestañas y labios con color (opcional)
  if(opts.lashes){ const lM=mkStd(0x15100c,0.9,0); [-0.075,0.075].forEach(ex=>{ const l=BX(0.07,0.006,0.008,lM,ex,0.044,0.2); l.rotation.x=-0.3; hg.add(l); const w=BX(0.014,0.006,0.008,lM,ex+(ex>0?0.039:-0.039),0.05,0.194); w.rotation.z=ex>0?0.5:-0.5; hg.add(w); }); }
  if(opts.lipColor!=null){ const lp=new THREE.Mesh(new THREE.TorusGeometry(0.036,0.011,5,12,Math.PI),mkStd(opts.lipColor,0.5,0.05)); lp.rotation.z=Math.PI; lp.position.set(0,-0.092,0.178); lp.scale.set(1.05,0.6,1); hg.add(lp); }
  // Aros de perla (opcional)
  if(opts.earrings){ const pM=mkStd(0xf3eee4,0.25,0.15); [-0.215,0.215].forEach(ex=>hg.add(SP(0.016,6,pM,ex,-0.075,0.03))); }
  // Barba corta (opcional): casquete inferior apenas más grande que la mandíbula
  if(opts.stubble!=null){
    const bM=mkStd(opts.stubble,0.95,0);
    const bd=new THREE.Mesh(new THREE.SphereGeometry(0.18,14,8,0,Math.PI*2,Math.PI*0.56,Math.PI*0.44),bM);
    bd.position.set(0,-0.1,0.015); bd.scale.set(0.93,0.8,0.92); hg.add(bd);
    const ch=SP(0.062,8,bM,0,-0.19,0.103); ch.scale.set(1.12,0.7,0.8); hg.add(ch);
    const mu=BX(0.075,0.014,0.014,bM,0,-0.075,0.19); hg.add(mu);                       // bigote corto
  }
  // Anteojos rectangulares de marco fino (opción glassesStyle:'rect')
  if(glasses&&opts.glassesStyle==='rect'){
    const fM=mkStd(opts.glassesColor||0x1c1f26,0.35,0.3);
    const lensM=mkStd(0xbfd8e6,0.1,0.1,{transparent:true,opacity:0.18});
    [-0.075,0.075].forEach(ex=>{
      hg.add(BX(0.088,0.009,0.01,fM,ex,0.05,0.214)); hg.add(BX(0.088,0.007,0.01,fM,ex,-0.008,0.214));
      hg.add(BX(0.008,0.058,0.01,fM,ex-0.044,0.021,0.214)); hg.add(BX(0.008,0.058,0.01,fM,ex+0.044,0.021,0.214));
      const ln=new THREE.Mesh(new THREE.PlaneGeometry(0.084,0.054),lensM); ln.position.set(ex,0.021,0.212); hg.add(ln);
      hg.add(BX(0.008,0.01,0.2,fM,ex>0?0.192:-0.192,0.045,0.11));
    });
    hg.add(BX(0.035,0.008,0.01,fM,0,0.035,0.216));
  }
  // Anteojos sutiles: dos aros finos, puente y patillas
  else if(glasses){
    const fM=mkStd([0x1c1c20,0x5a3a22,0x8a8f96][Math.floor(rnd(8)*3)],0.4,0.2);
    [-0.075,0.075].forEach(ex=>{ const rim=new THREE.Mesh(new THREE.TorusGeometry(0.044,0.007,5,16),fM); rim.position.set(ex,0.02,0.214); rim.scale.set(1.1,0.85,1); hg.add(rim);
      const tp=BX(0.008,0.012,0.2,fM,ex>0?0.192:-0.192,0.03,0.11); hg.add(tp); });
    hg.add(BX(0.045,0.01,0.01,fM,0,0.028,0.218));
  }
  hg.userData={isHead:true}; g.add(hg);

  // FASE 63: TCP -- camisa blanca con cuello; ella con pañuelo azul, marino y amarillo
  if(opts.tcp){
    const wM=mkStd(0xfbfbf8,0.8,0);
    [-1,1].forEach(sd=>{ const cl=BX(0.075,0.11,0.02,wM,sd*0.06,1.47,0.13); cl.rotation.z=sd*0.5; cl.rotation.x=-0.2; g.add(cl); });  // cuello
    if(opts.scarf){
      const lb=mkStd(0x3f86d8,0.7,0), nv=mkStd(0x1c2a5e,0.7,0), yl=mkStd(0xe2b33c,0.6,0);
      const band=new THREE.Mesh(new THREE.TorusGeometry(0.098,0.022,6,16),lb); band.rotation.x=Math.PI/2; band.position.set(0,1.5,0.01); band.scale.set(1,0.85,1); g.add(band);
      const kn=SP(0.04,8,lb,0.035,1.44,0.13); kn.scale.set(1.2,0.9,0.8); g.add(kn);        // nudo
      const t1=BX(0.075,0.26,0.016,lb,0.0,1.31,0.15); t1.rotation.z=0.3; g.add(t1);         // punta celeste
      const t2=BX(0.07,0.24,0.016,nv,0.07,1.31,0.153); t2.rotation.z=-0.12; g.add(t2);      // punta marino
      const t3=BX(0.014,0.24,0.017,yl,0.105,1.31,0.154); t3.rotation.z=-0.12; g.add(t3);    // borde amarillo
    }
    g.add(BX(0.07,0.02,0.008,mkStd(0xcfa94a,0.25,0.75),-0.11,1.3,0.152));                 // alas doradas
  }
  if(opts.psaUniform){
    const shirtM=mkStd(0xf7f7f4,0.8,0), tieM=mkStd(0x1b1e25,0.6,0.05);
    const goldM=mkStd(0xcfa94a,0.25,0.75), silverM=mkStd(0xd5d8dc,0.25,0.8), dk=mkStd(shade(top,0.72),0.8,0);
    g.add(BX(0.13,0.3,0.02,shirtM,0,1.33,0.138));                                    // camisa
    [-1,1].forEach(sd=>{ const cl=BX(0.06,0.1,0.02,shirtM,sd*0.05,1.47,0.13); cl.rotation.z=sd*0.45; g.add(cl); }); // cuello
    g.add(BX(0.045,0.26,0.02,tieM,0,1.3,0.15));                                      // corbata
    [-1,1].forEach(sd=>{ const l=BX(0.055,0.34,0.02,dk,sd*0.085,1.3,0.145); l.rotation.z=sd*-0.2; g.add(l); }); // solapas
    [1.13,1.0].forEach(y=>g.add(SP(0.014,6,goldM,0.05,y,0.152)));                    // botones dorados
    [-1,1].forEach(sd=>{
      g.add(BX(0.12,0.022,0.16,dk,sd*0.22,1.465,0));                                 // hombrera
      [-0.03,0.03].forEach(dz=>g.add(SP(0.011,5,silverM,sd*0.22,1.478,dz+0.02)));    // insignias
    });
    g.add(BX(0.075,0.022,0.008,silverM,-0.115,1.27,0.152));                          // placa de nombre
    g.add(SP(0.016,6,goldM,-0.1,1.37,0.15));                                         // escudo en la solapa
  }
  if(opts.doctorOutfit){
    const shirtM=mkStd(0xf6f6f2,0.8,0);
    const v=BX(0.15,0.36,0.02,shirtM,0,1.3,0.138); g.add(v);                      // camisa en V
    [-1,1].forEach(sd=>{ const c=BX(0.07,0.13,0.02,shirtM,sd*0.07,1.46,0.13); c.rotation.z=sd*0.5; c.rotation.x=-0.25; g.add(c); }); // cuello abierto
    [-1,1].forEach(sd=>{ const l=BX(0.06,0.4,0.02,mkStd(shade(top,0.75),0.8,0),sd*0.1,1.27,0.142); l.rotation.z=sd*-0.22; g.add(l); }); // solapas
    const stM=mkStd(0x2b3440,0.5,0.1), metM=mkStd(0xc8ccd2,0.25,0.8);
    const neck=new THREE.Mesh(new THREE.TorusGeometry(0.13,0.012,6,20,Math.PI),stM); neck.position.set(0,1.5,0.0); neck.rotation.x=-Math.PI/2+0.35; neck.rotation.z=Math.PI; g.add(neck); // por detrás del cuello
    [[-1,0.32],[1,0.2]].forEach(([sd,len])=>{ const t=CY(0.012,0.012,len,6,stM,sd*0.14,1.5-len/2,0.1); t.rotation.z=sd*0.15; g.add(t); });
    const bell=CY(0.035,0.035,0.018,12,metM,0.15,1.29,0.15); bell.rotation.x=Math.PI/2; g.add(bell); // campana
    [-0.025,0.025].forEach(dx=>g.add(SP(0.014,6,metM,-0.17+dx,1.17,0.15)));        // olivas
  }

  // ── ACCESORIOS POR ROL
  if(role==='police'){
    g.add(BX(0.095,0.115,0.022,mkStd(0xd4a800,0.15,0.6),0.145,1.255,0.148)); // placa
    g.add(BX(0.50,0.07,0.28,mkStd(0x080808,0.4,0.3),0,0.86,0.01));            // cinturón
    g.add(BX(0.075,0.185,0.065,mkStd(0x111111,0.5,0.1),-0.295,0.82,0.01));    // funda
    g.add(BX(0.065,0.235,0.245,mkStd(0x0a1020,0.6,0.1),0,0.825,-0.02));       // placa cinturón
    g.add(BX(0.075,0.13,0.038,mkStd(0x111111,0.5,0.1),-0.255,1.35,-0.01));    // radio
    g.add(BX(0.013,0.095,0.013,mkStd(0x222222,0.8,0),-0.255,1.465,-0.01));    // antena
    // Reflectivos en hombros (no en el uniforme formal de la PSA)
    if(!opts.psaUniform) [-0.27,0.27].forEach(sx=>g.add(BX(0.06,0.02,0.14,mkStd(0xdd9900,0.1,0.3),sx,1.46,0)));
  }
  if(role==='agent'||role==='attendant'){
    const tieMatR=mkStd(tieCol,0.6,0.05);
    if(!opts.scarf) g.add(BX(0.055,0.21,0.022,tieMatR,0,1.225,0.148));              // corbata
    g.add(BX(0.022,0.135,0.022,mkStd(0xfafafa,0.5,0),-0.068,1.295,0.147)); // solapa L
    g.add(BX(0.022,0.135,0.022,mkStd(0xfafafa,0.5,0), 0.068,1.295,0.147)); // solapa R
    g.add(BX(0.135,0.038,0.018,mkStd(0xfafafa,0.3,0),0,1.062,0.148)); // gafete nombre
    // Detalle gafete -- letras insinuadas
    g.add(BX(0.12,0.012,0.002,mkStd(0x3355aa,0.6,0),0,1.065,0.152));
    if(role==='attendant'&&!opts.tcp){
      g.add(BX(0.075,0.075,0.055,mkStd(0xcc1111,0.5,0.05),0.162,1.345,0.10)); // pañuelo nudo
    }
  }
  if(role==='pilot'){
    // Hombreras con galones dorados reales
    [-0.255,0.255].forEach(dx=>{
      g.add(BX(0.195,0.048,0.155,mkStd(0x001030,0.6,0.1),dx,1.445,0.01));
      g.add(BX(0.195,0.022,0.155,mkStd(0xd4a800,0.2,0.5),dx,1.475,0.01));
      g.add(BX(0.12,0.018,0.095,mkStd(0xd4a800,0.2,0.5),dx,1.500,0.01));
    });
    g.add(BX(0.055,0.215,0.022,mkStd(0x000820,0.5,0.05),0,1.225,0.148)); // corbata
    g.add(BX(0.135,0.038,0.018,mkStd(0xd4a800,0.15,0.5),0.138,1.115,0.148)); // insignia alas
  }

  g.userData.headGroup=hg;
  g.userData.role=role;
  g.userData.female=!!female;
  _optimizeCharacter(g); // ~75 piezas -> pocas mallas (piernas/brazos/cabeza siguen animándose)
  return g;
}
// Alias para compatibilidad con llamadas existentes
const buildCharacterV2=buildCharacter;

// ══════════════════════════════════════════════════
// PILOTO DETALLADO -- sentado, con yoke y uniforme completo
// ══════════════════════════════════════════════════
function buildPilotDetailed(skinTone, hairCol){
  const skin=skinTone||SKINS[0];
  const hair=hairCol||HAIRS[6];
  const g=new THREE.Group();

  // Materiales PBR
  const sM=mkStd(skin,0.62,0.0);
  const uniM=mkStd(0x0d1f3c,0.75,0.0);       // uniforme azul marino oscuro
  const shirM=mkStd(0xf5f5f0,0.8,0.0);        // camisa blanca
  const hatM=mkStd(0x0a1828,0.55,0.05);       // gorra oscura
  const goldM=mkStd(0xd4a800,0.18,0.55);      // dorado epaulettes/insignia
  const shoeM=mkStd(0x080808,0.3,0.2);        // zapatos negros brillantes
  const yokeM=mkStd(0x222222,0.4,0.15);       // yoke

  const BX=(w,h,d,m,px,py,pz,rx=0,ry=0,rz=0)=>{
    const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
    o.position.set(px,py,pz); o.rotation.set(rx,ry,rz);
    o.castShadow=true; o.receiveShadow=true; return o;
  };
  const SP=(r,m,px,py,pz)=>{
    const o=new THREE.Mesh(new THREE.SphereGeometry(r,10,8),m);
    o.position.set(px,py,pz); o.castShadow=true; return o;
  };
  const CY=(rt,rb,h,s,m,px,py,pz,rx=0)=>{
    const o=new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,s),m);
    o.position.set(px,py,pz); o.rotation.x=rx; o.castShadow=true; return o;
  };

  // ── POSICIÓN SENTADO: cadera en y=0, torso inclinado ligeramente hacia adelante

  // Zapatos
  [-0.135,0.135].forEach(sx=>{
    g.add(BX(0.20,0.07,0.32,shoeM,sx,0.04,0.18));
    g.add(BX(0.18,0.10,0.28,shoeM,sx,0.10,0.16));
  });

  // Piernas (posición sentada -- dobladas 90°)
  [-0.13,0.13].forEach(sx=>{
    // Muslo (horizontal -- apuntando hacia adelante)
    g.add(BX(0.22,0.20,0.44,uniM,sx,0.20,-0.05));
    // Rodilla
    g.add(SP(0.11,mkStd(0x0a1828,0.8,0),sx,0.20,0.18));
    // Pantorrilla (vertical -- colgando)
    g.add(BX(0.18,0.36,0.19,uniM,sx,0.04,0.18));
  });

  // Cadera/pelvis
  g.add(BX(0.48,0.18,0.38,uniM,0,0.22,0));

  // Torso (ligeramente inclinado hacia el panel)
  const torso=new THREE.Group(); torso.position.set(0,0.38,0); torso.rotation.x=-0.08;
  // Cuerpo principal
  torso.add(BX(0.54,0.62,0.30,uniM,0,0.31,0));
  // Camisa visible en pecho
  torso.add(BX(0.18,0.40,0.05,shirM,0,0.38,0.155));
  // Corbata
  torso.add(BX(0.052,0.30,0.022,mkStd(0x001020,0.5,0.03),0,0.32,0.162));
  // Botones de camisa
  [0.42,0.34,0.26].forEach(by=>torso.add(BX(0.018,0.018,0.02,mkStd(0xdddddd,0.3,0.1),0,by,0.165)));
  // Epaulettes (hombreras) con 4 galones -- comandante
  [-0.285,0.285].forEach(dx=>{
    torso.add(BX(0.18,0.04,0.14,uniM,dx,0.62,0.02));
    // 4 galones dorados = comandante (4 rayas)
    [0,0.020,0.040,0.060].forEach(dy=>torso.add(BX(0.18,0.014,0.14,goldM,dx,0.635+dy,0.02)));
  });
  // Insignia alas en pecho izquierdo
  torso.add(BX(0.14,0.052,0.022,goldM,-0.14,0.50,0.158));
  torso.add(BX(0.08,0.025,0.018,mkStd(0xb8860b,0.2,0.5),-0.18,0.495,0.160)); // ala izquierda
  torso.add(BX(0.08,0.025,0.018,mkStd(0xb8860b,0.2,0.5),-0.10,0.495,0.160)); // ala derecha
  // Bolsillo pecho
  torso.add(BX(0.10,0.075,0.025,uniM,0.16,0.48,0.158));
  torso.add(BX(0.009,0.065,0.018,mkStd(0x4a90d9,0.6,0),0.175,0.478,0.160)); // bolígrafo azul
  g.add(torso);

  // Brazos (hacia adelante en posición de pilotaje)
  [[-0.30,0.28,0.28,-0.9,0,0.3], [0.30,0.28,0.28,-0.9,0,-0.3]].forEach(([ax,ay,az,rx,ry,rz],i)=>{
    const armG=new THREE.Group(); armG.position.set(ax,0.38+ay*0.1,az*0.2);
    armG.rotation.set(rx,ry,rz);
    // Brazo superior
    armG.add(new THREE.Mesh(new THREE.CylinderGeometry(0.085,0.075,0.28,8),uniM));
    // Codo
    const elbow=SP(0.08,uniM,0,0.14,0); armG.add(elbow);
    // Antebrazo -- extendido hacia el panel
    const forearm=new THREE.Mesh(new THREE.CylinderGeometry(0.072,0.065,0.26,8),uniM);
    forearm.position.set(0,0.14,0.13); forearm.rotation.x=-1.05; armG.add(forearm);
    // Mano en yoke
    armG.add(BX(0.09,0.095,0.06,sM, i===0?-0.01:0.01, 0.14+0.26*Math.sin(1.05), 0.13+0.26*Math.cos(1.05)));
    armG.castShadow=true;
    g.add(armG);
  });

  // Cuello
  g.add(CY(0.068,0.075,0.12,8,sM,0,1.00,0));

  // CABEZA
  const hg=new THREE.Group(); hg.position.set(0,1.08,0.04);

  // Cráneo
  const headM=mkStd(skin,0.65,0);
  hg.add(new THREE.Mesh(new THREE.SphereGeometry(0.175,12,10),headM));
  hg.children[0].scale.set(1,0.92,0.92);

  // Mandíbula
  hg.add(BX(0.30,0.095,0.28,headM,0,-0.085,0.02));

  // Cara: ojos, cejas, nariz, boca
  const wM=mkStd(0xfafafa,0.1,0);
  const dM=mkStd(0x050508,0.4,0);
  const iriM=mkStd(0x3a5a2a,0.3,0);
  [-0.073,0.073].forEach(ex=>{
    hg.add(SP(0.038,wM,ex,0.025,0.168));
    hg.add(SP(0.026,iriM,ex,0.025,0.177));
    hg.add(SP(0.016,dM,ex,0.025,0.182));
    hg.add(SP(0.008,wM,ex+0.01,0.033,0.184));
    // Párpado
    const lid=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.020,0.016),mkStd(Math.max(skin-0x090505,0x401010),0.8,0));
    lid.position.set(ex,0.037,0.162); lid.rotation.x=-0.18; hg.add(lid);
  });
  // Cejas
  const browM=mkStd(Math.max(hair-0x060606,0),0.9,0);
  [[-0.075,0.085,0.152,-0.10],[0.075,0.085,0.152,0.10]].forEach(([bx,by,bz,rz])=>{
    const br=new THREE.Mesh(new THREE.BoxGeometry(0.080,0.018,0.014),browM);
    br.position.set(bx,by,bz); br.rotation.z=rz; hg.add(br);
  });
  // Nariz
  hg.add(new THREE.Mesh(new THREE.ConeGeometry(0.028,0.078,6),mkStd(Math.max(skin-0x060404,0),0.7,0)));
  hg.children[hg.children.length-1].position.set(0,-0.022,0.175); hg.children[hg.children.length-1].rotation.x=Math.PI/2;
  // Boca
  hg.add(BX(0.085,0.018,0.010,mkStd(0x8a2a1a,0.5,0),0,-0.100,0.172));
  hg.add(BX(0.078,0.022,0.016,mkStd(Math.max(skin-0x200a0a,0),0.55,0.02),0,-0.092,0.174));
  hg.add(BX(0.074,0.026,0.018,mkStd(Math.max(skin-0x160606,0),0.55,0.02),0,-0.114,0.172));
  // Orejas
  [-0.188,0.188].forEach(ex=>{
    const ear=new THREE.Mesh(new THREE.SphereGeometry(0.062,7,6),sM);
    ear.scale.set(0.5,0.88,1); ear.position.set(ex,-0.008,0.008); hg.add(ear);
  });

  // ── GORRA DE COMANDANTE -- detallada
  const brim=BX(0.44,0.038,0.42,hatM,0,0.188,-0.012);  // ala
  hg.add(brim);
  hg.add(BX(0.36,0.19,0.34,hatM,0,0.295,0.010));        // copa
  hg.add(BX(0.37,0.012,0.35,mkStd(0x0a1520,0.4,0.1),0,0.202,0.010)); // costura copa
  // Banda dorada (4 galones = comandante)
  [0,0.016,0.032,0.048].forEach(dy=>hg.add(BX(0.37,0.010,0.35,goldM,0,0.210+dy,0.010)));
  // Insignia dorada frontal
  hg.add(BX(0.085,0.065,0.028,goldM,0,0.370,0.180));
  // Visera de la gorra -- semicírculo estilizado
  const visorM=mkStd(0x070c14,0.3,0.15);
  hg.add(BX(0.40,0.022,0.14,visorM,0,0.182,0.172));
  // Pelo lateral visible
  const hrM=mkStd(hair,0.85,0.02);
  hg.add(BX(0.33,0.10,0.06,hrM,0,0.12,-0.152));
  hg.add(BX(0.07,0.18,0.32,hrM,-0.165,0.10,0));
  hg.add(BX(0.07,0.18,0.32,hrM, 0.165,0.10,0));

  g.add(hg);

  // ── YOKE (control en U)
  const yokeG=new THREE.Group(); yokeG.position.set(0,0.48,0.30);
  // Columna central del yoke
  yokeG.add(new THREE.Mesh(new THREE.CylinderGeometry(0.025,0.028,0.22,8),yokeM));
  // Parte superior en U -- barra horizontal
  yokeG.add(BX(0.32,0.042,0.038,yokeM,0,0.11,0));
  // Mangos verticales
  [-0.155,0.155].forEach(hx=>{
    yokeG.add(new THREE.Mesh(new THREE.CylinderGeometry(0.022,0.022,0.12,8),yokeM));
    yokeG.children[yokeG.children.length-1].position.set(hx,0.17,0);
    // Botones en los mangos
    yokeG.add(new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.012,0.008,6),mkStd(0xcc2222,0.4,0)));
    yokeG.children[yokeG.children.length-1].position.set(hx,0.23,0.025); yokeG.children[yokeG.children.length-1].rotation.x=Math.PI/2;
    yokeG.add(new THREE.Mesh(new THREE.CylinderGeometry(0.010,0.010,0.008,6),mkStd(0x2266cc,0.4,0)));
    yokeG.children[yokeG.children.length-1].position.set(hx,0.22,-0.025); yokeG.children[yokeG.children.length-1].rotation.x=Math.PI/2;
  });
  yokeG.traverse(c=>{ if(c.isMesh){c.castShadow=true;} });
  g.add(yokeG);

  g.userData.role='pilot'; g.userData.isPilotDetailed=true;
  g.userData.idlePhase=Math.random()*Math.PI*2;
  return g;
}

// ══════════════════════════════════════════════════
// AUXILIAR DE VUELO DETALLADA -- de pie, con carrito
// ══════════════════════════════════════════════════
function buildAttendantDetailed(skinTone, hairCol, gender){
  const skin=skinTone||SKINS[3];
  const hair=hairCol||HAIRS[1];
  const g=new THREE.Group();
  const isFemale=(gender!=='male');

  // Materiales
  const sM=mkStd(skin,0.62,0.0);
  const uniM=mkStd(0x1a2e50,0.80,0.0);        // uniforme azul marino
  const scarfM=mkStd(0xcc1111,0.65,0.02);      // pañuelo rojo
  const shirM=mkStd(0xf5f5f2,0.78,0.0);        // blusa blanca
  const goldM=mkStd(0xd4a800,0.20,0.50);
  const shoeM=mkStd(0x0a0a0a,0.28,0.18);
  const skinDark=mkStd(Math.max(skin-0x060404,0),0.65,0);

  const BX=(w,h,d,m,px,py,pz,rx=0,ry=0,rz=0)=>{
    const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
    o.position.set(px,py,pz); o.rotation.set(rx,ry,rz);
    o.castShadow=true; o.receiveShadow=true; return o;
  };
  const SP=(r,m,px,py,pz,sx=1,sy=1,sz=1)=>{
    const o=new THREE.Mesh(new THREE.SphereGeometry(r,10,8),m);
    o.position.set(px,py,pz); o.scale.set(sx,sy,sz); o.castShadow=true; return o;
  };
  const CY=(rt,rb,h,s,m,px,py,pz,rx=0)=>{
    const o=new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,s),m);
    o.position.set(px,py,pz); o.rotation.x=rx; o.castShadow=true; return o;
  };

  // ── ZAPATOS -- tacón bajo para auxiliar femenina
  const heelH=isFemale?0.12:0.07;
  [-0.115,0.115].forEach(sx=>{
    g.add(BX(0.18,0.065,0.30,shoeM,sx,0.04,0.05));
    g.add(BX(0.16,heelH,0.10,shoeM,sx,heelH/2,-0.12)); // tacón/suela trasera
    const pt=SP(0.09,shoeM,sx,0.09,0.12,1,0.55,1.1); g.add(pt); // puntera
  });

  // MEDIAS/CALCETINES visibles
  [-0.115,0.115].forEach(sx=>g.add(BX(0.155,0.09,0.18,mkStd(isFemale?0xeecc99:0xdddddd,0.9,0),sx,0.16,-0.02)));

  // ── PIERNAS
  const legTone=isFemale?mkStd(0x0e1a2e,0.85,0):uniM; // falda o pantalón
  if(isFemale){
    // Falda cónica (skirt) -- más realista
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.24,0.28,0.52,10),uniM));
    g.children[g.children.length-1].position.set(0,0.30,0);
    // Piernas visibles bajo la falda
    [-0.095,0.095].forEach(sx=>g.add(CY(0.075,0.068,0.30,8,sM,sx,0.16,0)));
  } else {
    [-0.125,0.125].forEach(sx=>{
      g.add(CY(0.10,0.085,0.38,8,uniM,sx,0.19,0));
      g.add(CY(0.082,0.075,0.30,8,uniM,sx,0.04,0));
    });
  }

  // Cadera
  g.add(BX(0.44,0.16,0.32,uniM,0,0.54,0));

  // ── TORSO
  const torso=new THREE.Group(); torso.position.set(0,0.66,0);
  const torsoW=isFemale?0.48:0.52;
  torso.add(BX(torsoW,0.58,0.28,uniM,0,0.29,0));
  // Blusa/camisa visible en pecho
  torso.add(BX(0.16,0.35,0.045,shirM,0,0.34,0.145));
  // Solapa chaqueta
  torso.add(BX(0.020,0.28,0.040,uniM,-0.075,0.37,0.148));
  torso.add(BX(0.020,0.28,0.040,uniM, 0.075,0.37,0.148));
  // Pañuelo rojo al cuello (auxiliar)
  torso.add(BX(0.09,0.09,0.055,scarfM,0,0.56,0.10));
  // Nudo del pañuelo -- detalle
  torso.add(SP(0.038,scarfM,0,0.565,0.148,1,0.9,0.9));
  // Gafete nombre
  torso.add(BX(0.12,0.042,0.020,mkStd(0xf0e8cc,0.3,0.1),-0.145,0.44,0.148));
  torso.add(BX(0.095,0.010,0.006,mkStd(0x3355aa,0.6,0),-0.145,0.444,0.153));
  // Botones de chaqueta
  [0.52,0.44,0.36,0.28].forEach(by=>torso.add(BX(0.016,0.016,0.020,mkStd(0x888890,0.25,0.3),0.01,by,0.146)));

  // Epaulette (1 galón -- auxiliar estándar)
  [-0.26,0.26].forEach(dx=>{
    torso.add(BX(0.16,0.036,0.125,uniM,dx,0.575,0.01));
    torso.add(BX(0.16,0.010,0.125,goldM,dx,0.588,0.01));
  });
  g.add(torso);

  // ── BRAZO DERECHO -- extendido hacia el carrito (sosteniendo)
  const armRG=new THREE.Group(); armRG.position.set(-0.27,0.98,0);
  armRG.rotation.set(0.4,0,-0.2);
  armRG.add(CY(0.075,0.065,0.26,8,uniM,0,-0.13,0));
  armRG.add(SP(0.072,uniM,0,-0.27,0));
  // Antebrazo bajando al carrito
  const fgR=new THREE.Group(); fgR.position.set(0,-0.27,0);
  fgR.rotation.x=0.75;
  fgR.add(CY(0.063,0.055,0.24,8,uniM,0,-0.12,0));
  // Mano
  fgR.add(BX(0.085,0.082,0.055,sM,0,-0.26,0));
  armRG.add(fgR); g.add(armRG);

  // ── BRAZO IZQUIERDO -- natural colgando/sosteniendo
  const armLG=new THREE.Group(); armLG.position.set(0.27,0.98,0);
  armLG.rotation.set(0.1,0,0.18);
  armLG.add(CY(0.075,0.065,0.26,8,uniM,0,-0.13,0));
  armLG.add(SP(0.072,uniM,0,-0.27,0));
  const fgL=new THREE.Group(); fgL.position.set(0,-0.27,0);
  fgL.rotation.x=0.25;
  fgL.add(CY(0.063,0.055,0.24,8,uniM,0,-0.12,0));
  fgL.add(BX(0.085,0.082,0.055,sM,0,-0.26,0));
  armLG.add(fgL); g.add(armLG);

  // ── CUELLO
  g.add(CY(0.065,0.072,0.115,8,sM,0,1.24,0));

  // ── CABEZA
  const hg=new THREE.Group(); hg.position.set(0,1.37,0.03);
  hg.add(new THREE.Mesh(new THREE.SphereGeometry(0.168,12,10),mkStd(skin,0.65,0)));
  hg.children[0].scale.set(1,0.91,0.90);
  hg.add(BX(0.285,0.090,0.265,sM,0,-0.082,0.018));

  // Ojos
  const wE=mkStd(0xfafafa,0.1,0); const dE=mkStd(0x050508,0.4,0);
  const iriE=mkStd(isFemale?0x6b3a2a:0x2a4a6b,0.3,0);
  [-0.068,0.068].forEach(ex=>{
    hg.add(SP(0.035,wE,ex,0.026,0.162));
    hg.add(SP(0.024,iriE,ex,0.026,0.170));
    hg.add(SP(0.015,dE,ex,0.026,0.175));
    hg.add(SP(0.007,wE,ex+0.010,0.033,0.177));
    const lid=new THREE.Mesh(new THREE.BoxGeometry(0.082,0.018,0.015),mkStd(Math.max(skin-0x090505,0x3a1010),0.8,0));
    lid.position.set(ex,0.036,0.155); lid.rotation.x=-0.16; hg.add(lid);
    // Maquillaje -- línea de ojo más gruesa para auxiliar femenina
    if(isFemale){
      hg.add(BX(0.088,0.008,0.008,mkStd(0x111111,0.5,0.05),ex,0.037,0.155));
    }
  });
  // Cejas
  const browM2=mkStd(Math.max(hair-0x060606,0x0a0804),0.9,0);
  [[-0.070,0.088,0.145,-0.10],[0.070,0.088,0.145,0.10]].forEach(([bx,by,bz,rz])=>{
    const br=new THREE.Mesh(new THREE.BoxGeometry(0.075,0.015,0.012),browM2);
    br.position.set(bx,by,bz); br.rotation.z=rz; hg.add(br);
  });
  // Nariz
  hg.add(new THREE.Mesh(new THREE.ConeGeometry(0.025,0.070,6),skinDark));
  hg.children[hg.children.length-1].position.set(0,-0.020,0.168); hg.children[hg.children.length-1].rotation.x=Math.PI/2;
  // Boca con labial (auxiliar femenina)
  const lipCol=isFemale?0xcc3322:0x882818;
  hg.add(BX(0.078,0.015,0.010,mkStd(lipCol,0.45,0.05),0,-0.092,0.166));
  hg.add(BX(0.072,0.020,0.016,mkStd(Math.max(skin-0x1a0808,0),0.55,0.02),0,-0.082,0.168));
  hg.add(BX(0.068,0.024,0.018,mkStd(Math.max(skin-0x100606,0),0.55,0.02),0,-0.102,0.166));
  // Orejas
  [-0.180,0.180].forEach(ex=>{
    hg.add(SP(0.058,sM,ex,-0.008,0.010,0.52,0.88,1));
    if(isFemale){
      // Pendiente pequeño
      hg.add(new THREE.Mesh(new THREE.SphereGeometry(0.014,6,4),goldM));
      hg.children[hg.children.length-1].position.set(ex,-0.065,0.008);
    }
  });

  // ── PEINADO / SOMBRERO
  const hrM=mkStd(hair,0.82,0.03);
  if(isFemale){
    // Recogido -- moño profesional
    hg.add(BX(0.32,0.08,0.30,hrM,0,0.168,0.002));   // base
    hg.add(BX(0.30,0.10,0.08,hrM,0,0.105,-0.145));   // nuca
    hg.add(BX(0.28,0.06,0.10,hrM,0,0.082,0.155));    // flequillo bajo
    hg.add(BX(0.075,0.18,0.28,hrM,-0.178,0.065,0));  // lado L
    hg.add(BX(0.075,0.18,0.28,hrM, 0.178,0.065,0));  // lado R
    // Moño trasero
    const bun=SP(0.075,hrM,0,0.048,-0.160,0.85,1,0.85); hg.add(bun);
    // Pasadores dorados
    [-0.04,0.04].forEach(px=>hg.add(BX(0.005,0.005,0.10,goldM,px,0.045,-0.125)));
    // Gorra pequeña de auxiliar
    hg.add(BX(0.36,0.028,0.32,mkStd(0x1a2e50,0.6,0.05),0,0.185,0.002));
    hg.add(BX(0.28,0.12,0.26,mkStd(0x1a2e50,0.6,0.05),0,0.258,0.008));
    hg.add(BX(0.29,0.010,0.27,mkStd(0x0a1520,0.4,0.1),0,0.195,0.008));
    hg.add(BX(0.29,0.010,0.27,goldM,0,0.200,0.008)); // banda dorada
  } else {
    // Masculino -- pelo corto
    hg.add(BX(0.34,0.09,0.32,hrM,0,0.165,0.008));
    hg.add(BX(0.32,0.12,0.08,hrM,0,0.080,-0.148));
    hg.add(BX(0.08,0.18,0.30,hrM,-0.178,0.065,0));
    hg.add(BX(0.08,0.18,0.30,hrM, 0.178,0.065,0));
    // Gorra
    hg.add(BX(0.38,0.030,0.36,mkStd(0x1a2e50,0.55,0.05),0,0.180,0.002));
    hg.add(BX(0.30,0.175,0.29,mkStd(0x1a2e50,0.60,0.05),0,0.268,0.010));
    hg.add(BX(0.31,0.010,0.30,goldM,0,0.196,0.010));
  }
  g.add(hg);

  g.userData.role='attendant'; g.userData.isAttendantDetailed=true;
  g.userData.idlePhase=Math.random()*Math.PI*2;
  g.userData.isFemale=isFemale;
  return g;
}

// ══════════════════════════════════════════════════
// CARRITO DE SERVICIO DE VUELO -- detallado
// ══════════════════════════════════════════════════
function buildServiceCart(){
  const g=new THREE.Group();
  const bodyM=mkStd(0xdad6cc,0.55,0.05);
  const handleM=mkStd(0x555555,0.35,0.15);
  const wheelM=mkStd(0x111111,0.6,0.1);
  const logoM=mkStd(0x1a2e50,0.7,0.0);

  // Cuerpo principal del carrito
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.52,0.90,0.36),bodyM));
  g.children[0].position.set(0,0.48,0); g.children[0].castShadow=true;

  // Franja de la aerolínea
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.525,0.10,0.365),mkStd(0x1a2e50,0.7,0)));
  g.children[g.children.length-1].position.set(0,0.70,0);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.525,0.04,0.365),mkStd(0xd4a800,0.25,0.4)));
  g.children[g.children.length-1].position.set(0,0.752,0);

  // Estantes internos visibles (rendijas laterales)
  [0.26,0.50,0.74].forEach(sy=>{
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.54,0.010,0.38),mkStd(0xbbbbbb,0.4,0.1)));
    g.children[g.children.length-1].position.set(0,sy,0);
  });

  // Puerta delantera con bisagra
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.50,0.26,0.018),mkStd(0xcac6be,0.45,0.08)));
  g.children[g.children.length-1].position.set(0,0.35,0.185);
  // Tirador de puerta
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.12,0.012,0.025),handleM));
  g.children[g.children.length-1].position.set(0,0.35,0.197);

  // Bandeja superior con vasos/botellas
  const trayM=mkStd(0xc8c4bc,0.4,0.08);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.50,0.022,0.34),trayM));
  g.children[g.children.length-1].position.set(0,0.945,0);
  // Vasos en bandeja (4)
  [-0.14,-0.06,0.06,0.14].forEach(cx=>{
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.020,0.016,0.055,7),mkStd(0xddeeff,0.05,0.02,{transparent:true,opacity:0.7})));
    g.children[g.children.length-1].position.set(cx,0.985,0.04);
  });
  // Botella de agua/refresco
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.022,0.020,0.090,8),mkStd(0x4488cc,0.15,0.08,{transparent:true,opacity:0.8})));
  g.children[g.children.length-1].position.set(0.18,0.992,0.04);

  // Mango/asa trasero
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.46,0.022,0.028),handleM));
  g.children[g.children.length-1].position.set(0,0.88,-0.182);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.022,0.10,0.028),handleM));
  g.children[g.children.length-1].position.set(-0.21,0.84,-0.182);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.022,0.10,0.028),handleM));
  g.children[g.children.length-1].position.set( 0.21,0.84,-0.182);

  // Ruedas (4)
  [[-0.22,0.06,-0.17],[0.22,0.06,-0.17],[-0.22,0.06,0.17],[0.22,0.06,0.17]].forEach(([wx,wy,wz])=>{
    const wh=new THREE.Mesh(new THREE.CylinderGeometry(0.048,0.048,0.028,10),wheelM);
    wh.rotation.z=Math.PI/2; wh.position.set(wx,wy,wz); g.add(wh);
    // Aro de rueda
    g.add(new THREE.Mesh(new THREE.TorusGeometry(0.036,0.007,5,10),mkStd(0x444444,0.4,0.15)));
    g.children[g.children.length-1].rotation.z=Math.PI/2; g.children[g.children.length-1].position.set(wx,wy,wz);
  });

  g.traverse(c=>{ if(c.isMesh){c.castShadow=true; c.receiveShadow=true;} });
  return g;
}

// ══════════════════════════════════════════════════
// SPAWN WALKING NPCs  (civilians + attendants)
// ══════════════════════════════════════════════════
// ══════════════════════════════════════════════════
// PERFILES DE PERSONAS (Fase 4 -- Ambientación)
// ──────────────────────────────────────────────────
// 1) Pasajeros solos       -- caminan rutas civiles; alternan entre
//                            caminar, detenerse a esperar y mirar
//                            carteles/pantallas (ver POI_POINTS).
// 2) Parejas / grupos chicos-- 2 personas que caminan juntas, en
//                            paralelo, al mismo ritmo (ver "grupo").
// 3) Personal aeroportuario -- agentes de check-in/información y
//                            tripulación (spawnStaffNPCs / cabina).
// 4) Seguridad y asistencia -- oficiales del control (police) y
//                            agente del mostrador de información.
// Densidad moderada (≈ misma cantidad que antes, redistribuida).
// Sin movimientos bruscos. En Modo Calma: caminan más lento y
// permanecen quietos por más tiempo (menos estímulo visual).
// ══════════════════════════════════════════════════

// Puntos de interés donde los pasajeros en pausa pueden "mirar
// carteles": tablero de salidas y postes de información (Fase 2).
const POI_POINTS=[
  {x:-4,z:36},
  {x:7,z:36},{x:-7,z:36},
  {x:7,z:14},{x:-7,z:14},
  {x:7,z:-16},{x:-7,z:-16}
];

function spawnNPCs(lite){ // lite: celular -- menos personas, mismas rutas principales
  const civRoutes=[
    {x:-5,z:44,dx:-5,dz:25,spd:1.2},{x:3,z:42,dx:5,dz:20,spd:1.5},
    {x:-2,z:30,dx:-3,dz:45,spd:1.0},{x:7,z:15,dx:6,dz:-5,spd:1.3},
    {x:-6,z:5,dx:-5,dz:30,spd:1.1},{x:4,z:-8,dx:3,dz:-19.5,spd:1.4},
    {x:-3,z:-20,dx:-4,dz:-5,spd:0.9},{x:8,z:25,dx:7,dz:5,spd:1.6},
    {x:-8,z:-12,dx:-7,dz:10,spd:1.2},{x:3,z:32,dx:2,dz:48,spd:1.4}
    // (una ruta menos que antes: su lugar lo ocupa la pareja que camina junta, más abajo)
  ];
  (lite?civRoutes.slice(0,3):civRoutes).forEach(d=>{
    const skin=SKINS[Math.floor(Math.random()*SKINS.length)];
    const hair=HAIRS[Math.floor(Math.random()*HAIRS.length)];
    const top=TOPS[Math.floor(Math.random()*TOPS.length)];
    const pantsC=PANTS[Math.floor(Math.random()*PANTS.length)];
    const npc=buildCharacter({skin,hair,top,pants:pantsC,shoes:0x111111,role:'civilian'});
    npc.position.set(d.x,0,d.z);
    npc.userData.isNPC=true; npc.userData.isWalking=true;
    npc.userData.spd=d.spd; npc.userData.wt=Math.random()*Math.PI*2;
    npc.userData.progress=Math.random();
    npc.userData.start=new THREE.Vector3(d.x,0,d.z);
    npc.userData.dest=new THREE.Vector3(d.dx,0,d.dz);
    // Perfil "pasajero solo": alterna caminar / pausa (esperar o mirar carteles)
    npc.userData.behaviorState='walk';
    npc.userData.behaviorTimer=4+Math.random()*9;
    npc.userData.lookTarget=null;
    npc.userData.idlePhase=Math.random()*Math.PI*2;
    // Random luggage
    if(Math.random()>0.45){
      const bc=TOPS[Math.floor(Math.random()*TOPS.length)];
      // Fase 9: mkLamb para accesorios pequeños -- sin especular necesario
      const bag=new THREE.Mesh(new THREE.BoxGeometry(0.28,0.38,0.14),mkLamb(bc));
      bag.position.set(0.32,0.18,0); bag.userData.keep=true; npc.add(bag);
      const bh=new THREE.Mesh(new THREE.BoxGeometry(0.10,0.06,0.02),mkLamb(0x888888));
      bh.position.set(0.32,0.36,0); bh.userData.keep=true; npc.add(bh);
    }
    npcs.push(npc); scene.add(npc);
  });

  // ── Caminantes del pasillo central (Fase 37): trayectos largos de ida y
  // vuelta por el eje del hall; al llegar al extremo se detienen, giran
  // 180° despacio y regresan. Dan sensación de flujo hacia el embarque.
  [
    {x:-4.2,z:47,dx:-4.2,dz:14,spd:0.75},
    {x:4.2,z:3,dx:4.2,dz:-19.5,spd:0.7}
  ].forEach((d,i)=>{
    const npc=buildCharacter({skin:SKINS[(i+2)%SKINS.length],hair:HAIRS[(i+3)%HAIRS.length],top:TOPS[(i*3+1)%TOPS.length],pants:[0x2a3344,0x3a3428][i],shoes:0x111111,role:'civilian'});
    npc.userData.isNPC=true; npc.userData.isWalking=true;
    npc.userData.spd=d.spd; npc.userData.wt=Math.random()*Math.PI*2;
    npc.userData.progress=Math.random();
    npc.userData.start=new THREE.Vector3(d.x,0,d.z);
    npc.userData.dest=new THREE.Vector3(d.dx,0,d.dz);
    npc.position.copy(npc.userData.start).lerp(npc.userData.dest,npc.userData.progress);
    npc.userData.behaviorState='walk';
    npc.userData.behaviorTimer=14+Math.random()*10; // casi no se detienen
    npc.userData.lookTarget=null;
    npc.userData.idlePhase=Math.random()*Math.PI*2;
    npcs.push(npc); scene.add(npc);
  });

  // ── Perfil "pareja / grupo pequeño": dos personas que caminan
  // juntas, en paralelo y al mismo paso -- dan sensación de compañía
  // sin aumentar la densidad general (reemplaza, no suma, al conteo).
  if(!lite){
    const base={x:-6,z:5,dx:-5,dz:30,spd:1.0};
    const sharedProgress=Math.random();
    [-0.5,0.45].forEach((off,gi)=>{
      const skin=SKINS[Math.floor(Math.random()*SKINS.length)];
      const hair=HAIRS[Math.floor(Math.random()*HAIRS.length)];
      const top=TOPS[Math.floor(Math.random()*TOPS.length)];
      const npc=buildCharacter({skin,hair,top,pants:[0x223344,0x444422,0x333322][gi],shoes:0x111111,role:'civilian'});
      npc.userData.isNPC=true; npc.userData.isWalking=true; npc.userData.isCompanion=true;
      npc.userData.spd=base.spd; npc.userData.wt=Math.random()*Math.PI*2;
      npc.userData.progress=sharedProgress;
      npc.userData.start=new THREE.Vector3(base.x+off,0,base.z+off*0.6);
      npc.userData.dest=new THREE.Vector3(base.dx+off,0,base.dz+off*0.6);
      npc.position.copy(npc.userData.start);
      // Las parejas se detienen con menos frecuencia que los pasajeros solos
      npc.userData.behaviorState='walk';
      npc.userData.behaviorTimer=7+Math.random()*7;
      npc.userData.lookTarget=null;
      npc.userData.idlePhase=Math.random()*Math.PI*2;
      npcs.push(npc); scene.add(npc);
    });
  }

  // Cabin attendants walk in plane aisle
  [
    {x:0,z:-38,dx:0,dz:-56,spd:0.7},
    {x:0,z:-54,dx:0,dz:-36,spd:0.65}
  ].forEach((d,i)=>{
    const npc=buildCharacter(i===0?Object.assign({},TCP_F,{hair:0x3a2416,skin:0xe6bb9c,seed:41}):Object.assign({},TCP_M,{stubble:null,hair:0x241812,skin:0xd9a985,seed:42}));
    npc.position.set(d.x,0,d.z);
    npc.userData.isNPC=true; npc.userData.isWalking=true;
    npc.userData.spd=d.spd; npc.userData.wt=Math.random()*Math.PI*2;
    npc.userData.progress=i*0.5;
    npc.userData.start=new THREE.Vector3(d.x,0,d.z);
    npc.userData.dest=new THREE.Vector3(d.dx,0,d.dz);
    npcs.push(npc); scene.add(npc);
  });

  // ── FASE 25: NPCs de ambiente adicionales (15-25 total) ──
  var extraNPCdefs=[
    {x:5,z:40,dx:-3,dz:35,spd:0.8,role:'civilian',skin:0xfde0bd,hair:0xd4a832,top:0xbb7711,pants:0x444422},
    {x:-10,z:35,dx:-7,dz:40,spd:0.9,role:'civilian',skin:0xc88a52,hair:0x888888,top:0x6622aa,pants:0x223344},
    {x:2,z:50,dx:4,dz:48,spd:0.7,role:'civilian',skin:0x9a6438,hair:0x1a1008,top:0x1a7744,pants:0x334433},
    {x:-4,z:30,dx:-2,dz:20,spd:1.0,role:'civilian',skin:0xfad6a5,hair:0xcc4400,top:0x991144,pants:0x442233},
    {x:8,z:10,dx:6,dz:0,spd:1.2,role:'civilian',skin:0xf5c8a0,hair:0x0f0b08,top:0x1199bb,pants:0x444422},
    {x:-3,z:15,dx:-6,dz:5,spd:0.85,role:'civilian',skin:0xe8b88a,hair:0x3b1f0f,top:0xbb2211,pants:0x1a2a3a},
    // Familia con niño
    {x:-2,z:44,dx:3,dz:38,spd:0.7,role:'civilian',skin:0xfde0bd,hair:0x6b4226,top:0x1a4a99,pants:0x1a2a3a,isFamily:true},
    {x:4,z:46,dx:1,dz:40,spd:0.65,role:'civilian',skin:0xf5c8a0,hair:0x0f0b08,top:0x1a7744,pants:0x334433,isFamily:true},
    // Ejecutivo con traje
    {x:-8,z:38,dx:-4,dz:30,spd:0.9,role:'civilian',skin:0xf5c8a0,hair:0x1a0f08,top:0x222222,pants:0x1a1a1a},
    // Personal de limpieza
    {x:10,z:32,dx:6,dz:25,spd:0.6,role:'civilian',skin:0xe8b88a,hair:0x888888,top:0x1a3050,pants:0x1a3050},
    // Caminando hacia zona de check-in
    {x:-15,z:20,dx:-10,dz:10,spd:1.1,role:'civilian',skin:0xfad6a5,hair:0x3b1f0f,top:0xbb7711,pants:0x444422},
    // Gente en fila cerca de check-in (estática)
    {x:-6,z:26,dx:-6,dz:26,spd:0,role:'civilian',skin:0x9a6438,hair:0x1a1008,top:0xbb2211,pants:0x1a2a3a,behaviorState:'queue'},
    {x:-6,z:27,dx:-6,dz:27,spd:0,role:'civilian',skin:0xfde0bd,hair:0x6b4226,top:0x1a4a99,pants:0x1a2a3a,behaviorState:'queue'},
    {x:-6,z:28,dx:-6,dz:28,spd:0,role:'civilian',skin:0xc88a52,hair:0x3b1f0f,top:0x6622aa,pants:0x333322,behaviorState:'queue'},
  ];
  (lite?[]:extraNPCdefs).forEach(function(d){
    var npc=buildCharacter({skin:d.skin,hair:d.hair,top:d.top,pants:d.pants||0x1a2a3a,shoes:0x111111,role:d.role||'civilian'});
    npc.position.set(d.x,0,d.z);
    npc.userData.isNPC=true; npc.userData.isWalking=d.spd>0;
    npc.userData.spd=d.spd; npc.userData.wt=Math.random()*Math.PI*2;
    npc.userData.progress=Math.random();
    npc.userData.start=new THREE.Vector3(d.x,0,d.z);
    npc.userData.dest=new THREE.Vector3(d.dx,0,d.dz);
    npc.userData.behaviorState=d.behaviorState||(d.spd>0?'walk':'idle');
    npc.userData.behaviorTimer=3+Math.random()*6;
    npc.userData.lookTarget=null;
    npc.userData.idlePhase=Math.random()*Math.PI*2;
    if(d.isFamily){
      npc.scale.set(0.75,0.75,0.75);
      npc.position.set(d.x,0.5*(1-0.75),d.z);
    }
    npcs.push(npc); scene.add(npc);
  });
}

// ══════════════════════════════════════════════════
// SPAWN STAFF NPCs  (agents, police, pilot)
// ══════════════════════════════════════════════════
function spawnStaffNPCs(){
  // Fase 8: En móvil se reducen agentes de check-in (3 en vez de 5)
  // y se omite 1 policía -- mantiene presencia sin sobrecargar el render
  // ── CHECK-IN AGENTS (behind counters at z=24, facing player z+)
  const agentX=isMobile?[-11,5.5,11]:[-11,-5.5,5.5,11];   // (el centro es el pasillo) // 5.5 = mostrador B2 (práctica de check-in)
  const agentTops=[0x1a3060,0x1a3060,0x25408a,0x1a3060,0x25408a];
  agentX.forEach((ax,i)=>{
    const skin=SKINS[i%SKINS.length];
    const hair=HAIRS[i%HAIRS.length];
    // FASE 68: la agente del mostrador B2 (la de la práctica): pelo largo rubio y
    // lacio, ojos celestes con pestañas marcadas, piel clara, camisa celeste.
    const npc=ax===5.5
      ?buildCharacter({skin:0xf3d2bd,hair:0xe6cc86,top:0x1a3060,pants:0x1a2240,shoes:0x111111,role:'agent',tieCol:0xa9c8ea,
          female:true,hairStyle:'long',noHat:true,lashes:true,lipColor:0xc98a85,iris:0x6f9fc8,glasses:false,seed:61})
      :buildCharacter({skin,hair,top:agentTops[i],pants:0x1a2240,shoes:0x111111,role:'agent',tieCol:[0xcc2222,0x003399,0xcc7700,0x220099,0x009933][i]});
    npc.position.set(ax,0,24.2);
    npc.rotation.y=0; // faces player (z+)
    npc.userData.isNPC=true; npc.userData.isStaff=true;
    npc.userData.idlePhase=Math.random()*Math.PI*2;
    npc.userData.role='agent'; npc.userData.baseRotY=0;
    npcs.push(npc); scene.add(npc);
  });

  // ── POLICE at security (flanking the security zone, z=8)
  // FASE 62: el oficial junto al arco central es quien te para para el control
  const policeSlots=isMobile?[{x:-12,z:10,ry:Math.PI*0.15},{x: 3.0, z:12.6, ry:-Math.PI*0.35,arch:true}]:[
    {x:-12,z:10,ry: Math.PI*0.15},
    {x: 12,z:10,ry:-Math.PI*0.15},
    {x: 3.0, z:12.6, ry:-Math.PI*0.35,arch:true}   // al costado del arco central (no en el paso)
  ];
  const archFemale=Math.random()<0.5;                // a veces te para ella, a veces él
  policeSlots.forEach((d,i)=>{
    const fem=d.arch?archFemale:((i%2===0)!==archFemale);
    const npc=buildCharacter(fem?PSA_F:PSA_M);
    if(d.arch) psaArchOfficer=npc;
    psaOfficers.push(npc);
    npc.position.set(d.x,0,d.z); npc.rotation.y=d.ry;
    npc.userData.isNPC=true; npc.userData.isStaff=true;
    npc.userData.idlePhase=Math.random()*Math.PI*2;
    npc.userData.role='police'; npc.userData.baseRotY=d.ry;
    npcs.push(npc); scene.add(npc);
  });

  // ── PILOT at boarding gate (z=-28)
  const pilot=buildCharacter({skin:SKINS[0],hair:HAIRS[6],top:0xfafafa,pants:0x0d1f3c,shoes:0x0a0a0a,role:'pilot',hatCol:0x0d1f3c});
  pilot.position.set(-4,0,-31); pilot.rotation.y=Math.PI*0.5;
  pilot.userData.isNPC=true; pilot.userData.isStaff=true;
  pilot.userData.idlePhase=0; pilot.userData.role='pilot'; pilot.userData.baseRotY=Math.PI*0.5;
  npcs.push(pilot); scene.add(pilot);

  // ── INFO DESK agent at entrance
  const infoAgent=buildCharacter({skin:SKINS[2],hair:HAIRS[1],top:0x2a4a8a,pants:0x1a2240,shoes:0x111111,role:'agent',tieCol:0xcc7700});
  infoAgent.position.set(6,0,42.5); infoAgent.rotation.y=Math.PI;
  infoAgent.userData.isNPC=true; infoAgent.userData.isStaff=true;
  infoAgent.userData.idlePhase=1.2; infoAgent.userData.role='agent'; infoAgent.userData.baseRotY=Math.PI;
  npcs.push(infoAgent); scene.add(infoAgent);
}

// ══════════════════════════════════════════════════
// GLTF CABIN CREW LOADER
// Intenta cargar modelos de assets/ -- si no existen,
// usa buildCharacter() como fallback transparente
// ══════════════════════════════════════════════════
function loadCabinCrew(){
  // FASE 63: no hay archivos GLB en assets/ -- tripulación procedural directa (sin 404)
  if(true){
    spawnCabinCrewFallback(); return;
  }
  // Intentar cargar GLBs externos -- si fallan, spawnCabinCrewFallback ya creó la tripulación
  let fallbackSpawned=false;
  const tryLoad=(file, onSuccess)=>{
    gltfLoader.load(file,
      (gltf)=>{
        const model=gltf.scene;
        model.traverse(c=>{
          if(c.isMesh){
            c.castShadow=true; c.receiveShadow=true;
            if(c.material){
              c.material.roughness=Math.max(c.material.roughness||0.5,0.4);
              c.material.envMapIntensity=0.8;
            }
          }
        });
        scene.add(model);
        if(gltf.animations&&gltf.animations.length>0){
          const mixer=new THREE.AnimationMixer(model);
          const idle=gltf.animations.find(a=>a.name.toLowerCase().includes('idle'))||gltf.animations[0];
          mixer.clipAction(idle).play();
          cabinMixers.push(mixer);
        }
        console.log(`✅ Modelo GLB cargado: ${file}`);
        onSuccess(model);
      },
      undefined,
      ()=>{
        console.info(`ℹ️ ${file} no encontrado -- usando tripulación procedural detallada`);
        if(!fallbackSpawned){ fallbackSpawned=true; spawnCabinCrewFallback(); }
      }
    );
  };
  // Intentar cargar pilot.glb; en error -> fallback completo
  tryLoad('assets/pilot.glb', (model)=>{
    model.position.set(-3.8,0,-28.8); model.rotation.y=Math.PI;
    tryLoad('assets/attendant.glb', (m2)=>{ m2.position.set(-0.55,0,-32.85); m2.rotation.y=-Math.PI*0.42; });
  });
  // Si ningún archivo existe, spawnCabinCrewFallback se llama automáticamente
}

function spawnCabinCrewFallback(){
  // ── FASE 63: comandante y primera oficial, sentados en butacas giratorias
  spawnCockpitPilots();

  // ── TCP 1 (mujer) -- recibe en la puerta L1
  const att1=buildCharacter(TCP_F);
  att1.position.set(-0.55, 0, -32.85); // recibe a los pasajeros en la puerta L1
  att1.rotation.y=-Math.PI*0.42;      // mirando hacia la puerta (lado izquierdo)
  att1.userData.isNPC=true; att1.userData.isStaff=true;
  att1.userData.role='attendant'; att1.userData.baseRotY=att1.rotation.y; att1.userData.tcp=true;
  att1.userData.idlePhase=0.5;
  att1.traverse(c=>{ if(c.userData&&c.userData.isHead) att1.userData.headGroup=c; });
  npcs.push(att1); scene.add(att1);

  // Carrito de servicio junto a auxiliar 1
  const cart1=buildServiceCart(); serviceCart=cart1;
  cart1.position.set(1.2, 0, -33.0);   // galley derecho, fuera del paso de la puerta
  cart1.rotation.y=-Math.PI*0.08;
  scene.add(cart1);

  // ── AUXILIAR 2 (masculino) -- al fondo del pasillo
  const att2=buildCharacter(TCP_M);
  att2.position.set(-1.2, 0, -53);
  att2.rotation.y=Math.PI*0.05;
  att2.userData.isNPC=true; att2.userData.isStaff=true;
  att2.userData.role='attendant'; att2.userData.baseRotY=att2.rotation.y; att2.userData.tcp=true;
  att2.userData.idlePhase=2.1;
  att2.traverse(c=>{ if(c.userData&&c.userData.isHead) att2.userData.headGroup=c; });
  npcs.push(att2); scene.add(att2);

  // Carrito de servicio junto a auxiliar 2
  const cart2=buildServiceCart();
  cart2.position.set(-2.4, 0, -52.8);
  cart2.rotation.y=Math.PI*0.05;
  scene.add(cart2);
}

// ══════════════════════════════════════════════════
// UPDATE NPCs  (walk + look-at-player + idle)
// ══════════════════════════════════════════════════
// Fase 8: LOD frame counter para throttling de NPCs lejanos
let _npcFrame=0;
function _lerpAngle(a,b,t){ let d=((b-a+Math.PI)%(Math.PI*2)+Math.PI*2)%(Math.PI*2)-Math.PI; return a+d*t; }
// ── FASE 55: pose de caminata articulada ──
// Pierna: muslo oscila desde la cadera; la rodilla se flexiona sobre todo en
// el "vuelo" (cuando la pierna pasa hacia adelante). Brazo: opuesto a la
// pierna del mismo lado, con un pequeño retraso y el codo apenas doblado.
function _joint(c){ if(c._jt===undefined) c._jt=c.children.find(o=>o.userData&&o.userData.isJoint)||null; return c._jt; }
function _walkPose(npc,ph,k){
  const ud=npc.userData;
  if(ud.glb) return;                                   // FASE 86: lo anima su esqueleto
  if(ud.armLag==null){ ud.armLag=0.18+Math.random()*0.25; ud.armAmp=0.24+Math.random()*0.12; ud.strideAmp=0.36+Math.random()*0.08; }
  npc.children.forEach(c=>{
    const u=c.userData;
    if(u.isLeg){
      const lp=ph+(u.side>0?0:Math.PI);
      c.rotation.x=ud.strideAmp*k*Math.sin(lp);
      const j=_joint(c);
      if(j){ const sw=Math.max(0,-Math.cos(lp-0.35)); j.rotation.x=k*(0.05+0.7*sw*Math.sqrt(sw)+0.08*Math.max(0,Math.cos(lp))); }
    } else if(u.isArm){
      const ap=ph+(u.side<0?Math.PI:0)-ud.armLag;
      const a=Math.sin(ap);
      c.rotation.x=ud.armAmp*k*a;
      const j=_joint(c); if(j) j.rotation.x=-k*(0.16+0.24*Math.max(0,-a));
    }
  });
}
function _relaxPose(npc,f){
  if(npc.userData.glb) return;                         // FASE 86
  npc.children.forEach(c=>{
    if(c.userData.isLeg||c.userData.isArm){ c.rotation.x*=f; const j=_joint(c); if(j) j.rotation.x*=f; }
  });
}

function updateNPCs(delta, speedFactor){
  const playerPos=camera.position;
  const t=clock.getElapsedTime();
  _npcFrame++;

  npcs.forEach(npc=>{
    const ud=npc.userData;
    // ── Fase 8 LOD: NPCs no visibles o muy lejanos actualizan a menor cadencia
    if(!npc.visible) return;
    if(npc._psa) return;                             // FASE 62: lo maneja updateSecurityCheck
    if(npc._talk){                                   // FASE 60: conversando
      if(ud.isWalking){
        _relaxPose(npc,1-Math.min(1,delta*4)); npc.position.y=0; npc.rotation.z*=0.9;
        npc.rotation.y=_lerpAngle(npc.rotation.y,Math.atan2(playerPos.x-npc.position.x,playerPos.z-npc.position.z),Math.min(1,delta*4));
      }
      return;
    }
    const _dx=playerPos.x-npc.position.x, _dz=playerPos.z-npc.position.z;
    const _dist2=_dx*_dx+_dz*_dz;
    // >22u → skip animación cada 2 frames; >35u → skip animación 3 de cada 4
    if(_dist2>35*35 && (_npcFrame%4)!==0) return;
    if(_dist2>22*22 && (_npcFrame%2)!==0) return;

    // ── WALKING NPCs (perfiles civiles -- Fase 4: caminar / esperar / mirar carteles)
    if(ud.isWalking){
      const walkMult=calmMode?0.15:1.0; // muy lentos en modo calma

      // Pasajeros con perfil de comportamiento (no aplica a tripulación de cabina)
      if(ud.behaviorState){
        ud.behaviorTimer-=delta;
        if(ud.behaviorTimer<=0){
          if(ud.behaviorState==='walk'){
            ud.behaviorState='pause';
            // En Modo Calma las pausas son más largas → menos movimiento en pantalla
            ud.behaviorTimer=(calmMode?5:2.2)+Math.random()*(calmMode?5.5:3.5);
            // ¿Hay un cartel/pantalla cerca? a veces se detiene a mirarlo
            let nearest=null,nd=7.5;
            POI_POINTS.forEach(p=>{ const dd=Math.hypot(p.x-npc.position.x,p.z-npc.position.z); if(dd<nd){nd=dd;nearest=p;} });
            ud.lookTarget=(nearest&&Math.random()<0.65)?nearest:null;
          } else {
            ud.behaviorState='walk';
            ud.behaviorTimer=(calmMode?10:5)+Math.random()*(calmMode?8:9);
            ud.lookTarget=null;
          }
        }
      }

       if(ud.behaviorState!=='pause'){
         // ── FASE 93: ESQUIVE REAL DEL JUGADOR ── si estás en su camino se corre de
         // costado (el desvío se acumula y después vuelve solo a su trayecto) y baja el paso.
         var avoidX=0,avoidZ=0, avoidSlow=1;
         { const dv=_npcDir.copy(ud.dest).sub(ud.start); dv.y=0; const L=dv.length()||1; dv.multiplyScalar(1/L);
           const px=-dv.z, pz=dv.x;                                        // perpendicular al recorrido
           const pdx=camera.position.x-npc.position.x, pdz=camera.position.z-npc.position.z;
           const ahead=pdx*dv.x+pdz*dv.z, lat=pdx*px+pdz*pz, so=ud.sideOff||0;
           const maxOff=npc.position.z<GATE.z?0.12:1.3;                    // en el pasillo del avión casi no hay lugar
           let want=0;
           const latP=lat+so;                                              // tu posición respecto del trayecto (no de la persona ya corrida)
           if(ahead>-0.5&&ahead<3.4&&Math.abs(latP)<2.2){
             const side=Math.abs(so)>0.05?Math.sign(so):(latP>=0?-1:1);    // elige un lado y lo mantiene (sin dudar)
             want=side<0?Math.min(0,latP-1.15):Math.max(0,latP+1.15);       // dejar ~1,15 m entre vos y la persona
           }
           else if(Math.hypot(pdx,pdz)<2.2) want=so;                       // todavía cerca: mantiene el desvío
           want=Math.max(-maxOff,Math.min(maxOff,want));
           ud.sideOff=so+Math.max(-1.6*delta,Math.min(1.6*delta,want-so));
           avoidX=px*ud.sideOff; avoidZ=pz*ud.sideOff;
           if(ahead>0&&ahead<1.4&&Math.abs(lat)<0.9) avoidSlow=0.25;
           _maybeBump(npc,ud,pdx,pdz);
         }
        const dir=ud.dest.clone().sub(ud.start).normalize();
        if(ud.turnT>0){
          // Media vuelta: se detiene, apoya los pies y gira despacio (sin "saltos")
          ud.turnT-=delta;
          npc.position.y=0; npc.rotation.z*=0.9;
          _relaxPose(npc,1-Math.min(1,delta*5));
        } else {
          ud.progress+=delta*ud.spd*0.055*walkMult*(speedFactor||1.0)*(typeof avoidSlow==='number'?avoidSlow:1);
          if(ud.progress>=1){ ud.progress=0; const tmp=ud.start.clone(); ud.start.copy(ud.dest); ud.dest.copy(tmp); ud.turnT=1.3; }
          const pos=ud.start.clone().lerp(ud.dest,ud.progress);
          // Ciclo de paso (FASE 55): cadencia propia de cada persona, rodillas que
          // se flexionan al adelantar la pierna, brazos opuestos y algo desfasados
          if(!ud.cadence) ud.cadence=4.0+Math.random()*0.9;
          ud.wt+=delta*ud.spd*ud.cadence*(calmMode?0.85:1);
          _walkPose(npc,ud.wt,calmMode?0.8:1);
          const bob=calmMode?0.016:0.028;
          npc.position.set(pos.x+avoidX,Math.abs(Math.cos(ud.wt))*bob*npc.scale.y,pos.z+avoidZ);   // FASE 93: desvío lateral
          npc.rotation.z=Math.sin(ud.wt)*0.018;
        }
        // Orientación suave hacia la dirección de marcha (gira en ~1 s al dar la vuelta)
        if(dir.lengthSq()>0.0001) npc.rotation.y=_lerpAngle(npc.rotation.y,Math.atan2(dir.x,dir.z),Math.min(1,delta*(ud.turnT>0?3:8)));
      } else {
        // En pausa: de pie, quieto -- piernas/brazos vuelven a reposo suavemente
        _relaxPose(npc,1-Math.min(1,delta*3));
        npc.position.y=0;
        // Balanceo de peso muy sutil (persona quieta, no estatua)
        ud.idlePhase=(ud.idlePhase||0)+delta*0.6;
        npc.rotation.z=Math.sin(ud.idlePhase)*0.012;
        // Si eligió un cartel/pantalla cercano, gira la cabeza para "mirarlo"
        if(ud.lookTarget&&ud.headGroup){
          const dx=ud.lookTarget.x-npc.position.x, dz=ud.lookTarget.z-npc.position.z;
          const worldAngle=Math.atan2(dx,dz);
          let rel=((worldAngle-npc.rotation.y+Math.PI)%(Math.PI*2))-Math.PI;
          rel=Math.max(-1.3,Math.min(1.3,rel));
          ud.headGroup.rotation.y+=(rel-ud.headGroup.rotation.y)*Math.min(1,delta*2.2);
          ud.headGroup.rotation.x+=(0.12-ud.headGroup.rotation.x)*Math.min(1,delta*2.2);
        }
      }
    }

    // ── STAFF NPCs (idle animations + look-at)
    if(ud.isStaff){
      ud.idlePhase+=delta;
      // Subtle body sway
      npc.rotation.z=Math.sin(ud.idlePhase*0.8)*0.012;

      if(ud.role==='agent'){
        // Typing arm motion
        npc.children.forEach(c=>{
          if(c.userData.isArm&&c.userData.side===1){ c.rotation.x=-0.3-Math.abs(Math.sin(ud.idlePhase*2.5))*0.25; const j=_joint(c); if(j) j.rotation.x=-0.75; }
          if(c.userData.isArm&&c.userData.side===-1){ c.rotation.x=-0.1-Math.abs(Math.sin(ud.idlePhase*2.5+1))*0.18; const j=_joint(c); if(j) j.rotation.x=-0.85; }
        });
      }

      if(ud.role==='police'){
        // Occasional subtle head scan
        npc.children.forEach(c=>{
          if(c.userData&&c.userData.isHead) c.rotation.y=Math.sin(ud.idlePhase*0.5)*0.3;
        });
      }

      // ── PILOTO DETALLADO sentado -- respiración + manos en yoke
      if(ud.role==='pilot' && ud.isPilotDetailed){
        // Respiración sutil (torso sube/baja)
        npc.children.forEach(c=>{
          if(c.isGroup && c.position.y > 0.3 && c.position.y < 0.7){
            // torso group
            c.position.y = 0.38 + Math.sin(ud.idlePhase*0.9)*0.004;
          }
        });
        // Movimiento ocasional de cabeza mirando instrumentos
        if(ud.headGroup){
          const scanX=-0.05+Math.sin(ud.idlePhase*0.3)*0.06;  // mira ligeramente abajo
          const scanY=Math.sin(ud.idlePhase*0.22)*0.15;        // scan lateral suave
          ud.headGroup.rotation.x+=(scanX-ud.headGroup.rotation.x)*Math.min(1,delta*1.5);
          ud.headGroup.rotation.y+=(scanY-ud.headGroup.rotation.y)*Math.min(1,delta*1.5);
        }
        // Manos en yoke -- micro-ajuste de timón (realismo)
        npc.rotation.z=Math.sin(ud.idlePhase*0.4)*0.008;
      }

      // ── AUXILIAR DETALLADA -- balanceo natural + movimiento de cabeza
      if(ud.role==='attendant' && (ud.isAttendantDetailed||ud.isPilotDetailed===undefined)){
        // Balanceo de peso (shift weight)
        npc.rotation.z=Math.sin(ud.idlePhase*0.55)*0.018;
        // Cabeza mirando hacia los asientos ocasionalmente
        if(ud.headGroup){
          const hX=Math.sin(ud.idlePhase*0.28)*0.08;
          const hY=Math.sin(ud.idlePhase*0.40)*0.22;
          ud.headGroup.rotation.x+=(hX-ud.headGroup.rotation.x)*Math.min(1,delta*1.8);
          // Solo override look-at si el jugador está lejos
          const dx=playerPos.x-npc.position.x;
          const dz=playerPos.z-npc.position.z;
          if(Math.sqrt(dx*dx+dz*dz)>8){
            ud.headGroup.rotation.y+=(hY-ud.headGroup.rotation.y)*Math.min(1,delta*1.8);
          }
        }
        // Brazo derecho hacia carrito: pequeño movimiento
        if(!ud.tcp) npc.children.forEach(c=>{
          if(c.isGroup && c.position.x < -0.2 && c.position.y > 0.9){
            c.rotation.x = 0.4 + Math.sin(ud.idlePhase*0.7)*0.04;
          }
        });
      }
    }

    // ── LOOK-AT-PLAYER (all NPCs with head, within 8 units)
    // Si el pasajero está en pausa "mirando un cartel", ese gesto manda
    // sobre el look-at-player -- así no compiten por el control de la cabeza.
    if(ud.headGroup && !(ud.behaviorState==='pause' && ud.lookTarget)){
      const dx=playerPos.x-npc.position.x;
      const dz=playerPos.z-npc.position.z;
      const dist=Math.sqrt(dx*dx+dz*dz);
      if(dist<8 && dist>0.5){
        // World-space angle to player
        const worldAngle=Math.atan2(dx,dz);
        // Relative to NPC body rotation
        const relAngle=worldAngle-npc.rotation.y;
        // Normalize to -PI..PI
        let clamped=((relAngle+Math.PI)%(Math.PI*2))-Math.PI;
        // Clamp: can't look more than 80° left/right
        clamped=Math.max(-1.4,Math.min(1.4,clamped));
        // Smooth lerp
        ud.headGroup.rotation.y+=(clamped-ud.headGroup.rotation.y)*Math.min(1,delta*3.5);
        // Slight pitch toward player (if player is at different height)
        const pitchAngle=Math.atan2(1.6-playerPos.y,dist)*0.5;
        ud.headGroup.rotation.x+=(pitchAngle-ud.headGroup.rotation.x)*Math.min(1,delta*3);
      } else {
        // Return to neutral
        ud.headGroup.rotation.y*=(1-Math.min(1,delta*2));
        ud.headGroup.rotation.x*=(1-Math.min(1,delta*2));
      }
    }
  });
}

// ══════════════════════════════════════════════════
// FASE C -- EFECTOS VISUALES Y ATMÓSFERA
// ══════════════════════════════════════════════════

// Flash sutil de color al entrar a una zona
function flashZoneColor(hexColor){
  if(prefersReducedMotion()) return;
  const el=document.getElementById('zone-transition');
  if(!el) return;
  const r=(hexColor>>16)&255, g=(hexColor>>8)&255, b=hexColor&255;
  el.style.background=`rgba(${r},${g},${b},1)`;
  el.classList.remove('flash-active');
  void el.offsetWidth; // fuerza reflow para reiniciar la animación
  el.classList.add('flash-active');
}

// Animación de aviones flotantes en el menú
function startMenuAnimation(){
  if(menuAnimId||prefersReducedMotion()||isMobile) return;
  const canvas=document.getElementById('menu-bg-canvas');
  if(!canvas) return;
  const ctx=canvas.getContext('2d');
  canvas.width=canvas.offsetWidth||window.innerWidth;
  canvas.height=canvas.offsetHeight||window.innerHeight;
  const planes=Array.from({length:11},()=>({
    x:Math.random()*canvas.width,
    y:Math.random()*canvas.height,
    size:10+Math.random()*13,
    speed:0.10+Math.random()*0.20,
    alpha:0.038+Math.random()*0.065,
    rot:-0.18+Math.random()*0.36
  }));
  const loop=()=>{
    ctx.clearRect(0,0,canvas.width,canvas.height);
    planes.forEach(p=>{
      ctx.save();
      ctx.globalAlpha=p.alpha;
      ctx.translate(p.x,p.y);
      ctx.rotate(p.rot);
      ctx.font=`${p.size}px serif`;
      ctx.fillStyle='#ffffff';
      ctx.fillText('✈',0,0);
      ctx.restore();
      p.x+=p.speed;
      if(p.x>canvas.width+40){ p.x=-40; p.y=Math.random()*canvas.height; }
    });
    menuAnimId=requestAnimationFrame(loop);
  };
  loop();
}

// ══════════════════════════════════════════════════
// FASE F -- GAMIFICACIÓN SUAVE
// ══════════════════════════════════════════════════

// ── DIARIO LOCAL ──────────────────────────────────
function loadDiary(){
  try{
    const d=JSON.parse(localStorage.getItem(DIARY_KEY));
    return d&&typeof d==='object'?d:{completedCount:0,totalBreaths:0,totalSessions:0,lastDate:null,bestTime:null};
  }catch(e){ return {completedCount:0,totalBreaths:0,totalSessions:0,lastDate:null,bestTime:null}; }
}
function saveDiary(data){
  try{ localStorage.setItem(DIARY_KEY,JSON.stringify(data)); }catch(e){}
}
function updateDiaryDisplay(){
  const d=loadDiary();
  const el=document.getElementById('diary-display');
  if(!el) return;
  if(d.completedCount===0&&d.totalSessions===0){ el.classList.add('hidden'); return; }
  let txt='';
  if(d.completedCount>0){
    txt=`Recorridos completos: ${d.completedCount}`;
    if(d.lastDate) txt+=` · Última visita: ${d.lastDate}`;
    if(d.totalBreaths>0) txt+=` · Respiraciones totales: ${d.totalBreaths}`;
  } else {
    txt=`Recorridos iniciados: ${d.totalSessions}`;
  }
  el.textContent=txt;
  el.classList.remove('hidden');
}

// ── ESCALA DE ANSIEDAD 0-10 ──────────────────────
function renderAnxietyScale(containerId, onSelect){
  const el=document.getElementById(containerId);
  if(!el) return;
  el.innerHTML=Array.from({length:11},(_,i)=>
    `<button class="anxiety-btn" data-level="${i}" type="button" aria-label="${i} de 10">${i}</button>`
  ).join('');
  el.querySelectorAll('.anxiety-btn').forEach(btn=>{
    btn.addEventListener('click',()=>{
      el.querySelectorAll('.anxiety-btn').forEach(b=>b.classList.remove('selected'));
      btn.classList.add('selected');
      onSelect(parseInt(btn.dataset.level));
    });
  });
}

function initAnxietyScales(){
  if(!document.getElementById('anxiety-scale-pre')) return; // pantalla retirada del menú
  renderAnxietyScale('anxiety-scale-pre',(level)=>{
    anxietyPre=level;
    document.getElementById('btn-confirm-anxiety').disabled=false;
  });
}

// ── MODO GUIADO / LIBRE ───────────────────────────
function toggleGuidedMode(){
  guidedMode=!guidedMode;
  const btn=document.getElementById('btn-toggle-guided');
  if(btn){
    btn.setAttribute('aria-pressed',String(guidedMode));
    btn.firstChild.textContent=guidedMode?' 📍 Modo Guiado':' 🗺 Modo Libre';
  }
  const hint=btn?btn.parentElement.querySelector('.calm-hint'):null;
  if(hint) hint.textContent=guidedMode?'Flechas en el piso y paneles automáticos te guían':'Explorás libremente sin interrupciones';
}

// ── IR DIRECTO A UNA ZONA ─────────────────────────
function goToZone(i){
  startAtZone=i;
  startGame();
  if(isMobile){
    // En mobile no hay pointer lock, posicionamos directo
    const z=ZONE_DATA[i];
    camera.position.set(z.position.x,PLAYER_HEIGHT,z.position.z+z.radius+1.5);
    startAtZone=-1;
  }
}

// ── SELLO SEGÚN RECORRIDOS COMPLETADOS ───────────
function getCompletionMessage(count){
  if(count===1) return 'Completaste tu primer recorrido completo del aeropuerto.';
  if(count<=3)  return `Este es tu recorrido número ${count}. El aeropuerto ya es un lugar más familiar.`;
  if(count<=7)  return `${count} recorridos completos. Tu sistema nervioso sigue adaptándose.`;
  return `${count} recorridos. El aeropuerto ya no te es desconocido.`;
}

// Aplica estado visual/NPC del calmMode actual sin hacer toggle.
// Llamar desde startGame para que el estado persista entre partidas.
function applyCalmModeState(){
  document.body.classList.toggle('calm-mode',calmMode);
  renderer.domElement.style.transition='filter 0s'; // sin animación al iniciar
  renderer.domElement.style.filter=calmMode?'saturate(0.50) brightness(0.96)':'';
  // Calmar NPCs: reducir estimulacion visual en modo calm
  npcs.forEach(n=>{
    if(n.userData.role==='civilian'){ n.visible=!calmMode; n.userData._calmSpeed=calmMode?0.15:1.0; }
    else if(n.userData.role==='staff'){ n.userData._calmSpeed=calmMode?0.25:1.0; }
    else if(n.userData.role==='crew'){ n.visible=calmMode?false:true; n.userData._calmSpeed=calmMode?0:1.0; }
  });
  if(scene.fog) scene.fog.density=calmMode?0.010:_normalFogDensity;
}

// ── MODO CALMA ────────────────────────────────────
function toggleCalmMode(){
  calmMode=!calmMode;
  document.body.classList.toggle('calm-mode',calmMode);
  // Actualizar aria-pressed en ambos botones
  const pressed=String(calmMode);
  const btnMenu=document.getElementById('btn-toggle-calm');
  const btnPause=document.getElementById('btn-calm-pause');
  if(btnMenu) btnMenu.setAttribute('aria-pressed',pressed);
  if(btnPause) btnPause.setAttribute('aria-pressed',pressed);
  const label=document.getElementById('calm-status-label');
  if(label) label.textContent=calmMode?'ON':'OFF';
  if(isGameActive) showToast(calmMode?'🧘 Modo Calma activado':'⚡ Modo normal activado');

  // Fase 8 -- Visual: desaturación del canvas 3D + fogColor más apagado
  // Transición CSS suave para no ser abrupta
  renderer.domElement.style.transition='filter 1.4s ease';
  renderer.domElement.style.filter=calmMode?'saturate(0.50) brightness(0.96)':'';
  // F29 -- Señalética: menos brillo emisivo en calma
  if(window.AeroSignage) AeroSignage.setCalm(calmMode);
  if(window.AeroLightShafts) AeroLightShafts.setCalm(calmMode);

  // Fase 8 -- NPCs: ocultar peatones civiles caminantes en Modo Calma
  // (el personal fijo permanece -- da sensación de lugar habitado sin movimiento)
  npcs.forEach(n=>{
    if(n.userData.role==='civilian') n.visible=!calmMode;
  });

  // Fase 8 -- Niebla más densa en calma → perspectiva más íntima, menos distracción
  if(scene.fog){
    scene.fog.density=calmMode?0.010:_normalFogDensity;
  }

  // Audio: reducir ambiente sonoro (nunca aumenta)
  if(audioEnabled&&audioCtx){
    applyCalmAudioGains();
    setAmbientMasterTarget(calmMode?0.45:1.0,1.6);
  }
}

// ── TAMAÑO DE TEXTO EN EL PANEL ───────────────────
function setTextScale(delta){
  textScale=Math.max(0.85,Math.min(1.4,textScale+delta));
  document.documentElement.style.setProperty('--panel-text-scale',textScale);
}

function stopMenuAnimation(){
  if(menuAnimId){ cancelAnimationFrame(menuAnimId); menuAnimId=null; }
  const canvas=document.getElementById('menu-bg-canvas');
  if(canvas){ const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,canvas.width,canvas.height); }
}

// ══════════════════════════════════════════════════
// EVENTS & GAME LOGIC
// ══════════════════════════════════════════════════
function setupEvents(){
  // btn-start ahora muestra la pantalla de ansiedad antes de iniciar
  // Se quitó la pantalla "Antes de empezar": el recorrido arranca directo
  document.getElementById('btn-start').addEventListener('click',()=>{ stopIntroNarration(); startGame(); });
  document.getElementById('btn-listen-intro').addEventListener('click',toggleIntroNarration);
  document.getElementById('btn-toggle-calm').addEventListener('click',toggleCalmMode);
  document.getElementById('btn-toggle-guided').addEventListener('click',toggleGuidedMode);
  document.getElementById('btn-calm-pause').addEventListener('click',toggleCalmMode);
  document.getElementById('btn-toggle-sound').addEventListener('click',toggleAmbientSound);
  document.getElementById('btn-sound-pause').addEventListener('click',toggleAmbientSound);
  document.getElementById('btn-emergency-exit').addEventListener('click',returnToMenu);
  document.getElementById('btn-text-increase').addEventListener('click',()=>setTextScale(0.15));
  document.getElementById('btn-text-decrease').addEventListener('click',()=>setTextScale(-0.15));
  const _bInfo=document.getElementById('btn-info'); if(_bInfo) _bInfo.addEventListener('click',()=>showScreen('info-screen'));
  document.getElementById('btn-back-info').addEventListener('click',()=>showScreen('main-menu'));
  document.getElementById('btn-start-from-info').addEventListener('click',startGame);
  document.getElementById('btn-pause').addEventListener('click',pauseGame);
  document.getElementById('btn-resume').addEventListener('click',resumeGame);
  document.getElementById('btn-to-arrivals').addEventListener('click',goToArrivals);
  document.getElementById('btn-to-menu').addEventListener('click',returnToMenu);
  document.getElementById('btn-breathe').addEventListener('click',openBreathing);
  document.getElementById('btn-narrate').addEventListener('click',narrateCurrentZone);
  document.getElementById('btn-tips').addEventListener('click',openCurrentZonePanel);
  // FASE 114: acordeón de ayudas (cerrado por defecto; se recuerda la elección en este dispositivo)
  { const bar=document.getElementById('bottom-bar'), tg=document.getElementById('btn-tools-toggle');
    const setOpen=(on)=>{ bar.classList.toggle('open',on); document.body.classList.toggle('tools-open',on); tg.setAttribute('aria-expanded',on?'true':'false');
      try{ localStorage.setItem('aerocalma_tools',on?'1':'0'); }catch(e){} };
    let saved=null; try{ saved=localStorage.getItem('aerocalma_tools'); }catch(e){}
    setOpen(saved==='1');
    tg.addEventListener('click',(e)=>{ e.stopPropagation(); setOpen(!bar.classList.contains('open')); }); }
  document.getElementById('btn-close-zone').addEventListener('click',closeZonePanel);
  document.getElementById('btn-close-hint').addEventListener('click',()=>document.getElementById('controls-hint').classList.add('hidden'));

  // Overlay click-to-play
  // Click en toda la tarjeta → activar
  document.querySelector('.ctp-inner').addEventListener('click',()=>{ controls.lock(); });
  // Botón principal -- stopPropagation para no disparar dos veces
  document.getElementById('btn-ctp-activate').addEventListener('click',(e)=>{ e.stopPropagation(); controls.lock(); });
  // Botón secundario Volver -- no propagar al ctp-inner
  document.getElementById('btn-ctp-back').addEventListener('click',(e)=>{ e.stopPropagation(); returnToMenu(); });
  document.getElementById('btn-panel-breathe').addEventListener('click',openBreathing);
  document.getElementById('btn-panel-grounding').addEventListener('click',openGrounding);
  document.getElementById('btn-panel-narrate').addEventListener('click',()=>{ narrateZone(currentZoneIndex); closeZonePanel(); });
  document.getElementById('btn-close-breath').addEventListener('click',closeBreathing);
  document.getElementById('btn-start-breath').addEventListener('click',startBreathing);
  document.getElementById('btn-stop-breath').addEventListener('click',stopBreathing);
  document.getElementById('btn-restart').addEventListener('click',restartGame);
  document.getElementById('btn-share').addEventListener('click',shareWithTherapist);
  document.getElementById('btn-end-menu').addEventListener('click',returnToMenu);
  document.getElementById('btn-close-grounding').addEventListener('click',closeGrounding);
  document.getElementById('btn-grounding-next').addEventListener('click',advanceGrounding);
  document.getElementById('btn-grounding-restart').addEventListener('click',()=>{ groundingStep=0; renderGroundingStep(); document.getElementById('btn-grounding-restart').classList.add('hidden'); });
  document.querySelectorAll('.tab-btn').forEach(btn=>{ btn.addEventListener('click',()=>{ document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active')); document.querySelectorAll('.tab-content').forEach(t=>t.classList.remove('active')); btn.classList.add('active'); document.getElementById('tab-'+btn.dataset.tab).classList.add('active'); }); });
  renderer.domElement.addEventListener('click',()=>{ if(!isMobile&&isGameActive&&!isPaused) controls.lock(); });
  document.addEventListener('keydown',onKeyDown);
  // Mapa y orientacion -- tecla M
  document.addEventListener('keydown',(e)=>{
    if(e.key==='m' || e.key==='M'){
      if(!isGameActive||uiModalOpen) return;
      if(e.target&&(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA')) return;
      toggleMap();
    }
  });
  // Boton de mapa en pausa
  document.getElementById('btn-to-menu').addEventListener('click',returnToMenu);
  document.addEventListener('keyup',onKeyUp);
  // Si la ventana pierde el foco con una tecla apretada nunca llega el keyup:
  // sin esto, al volver el personaje seguía caminando solo.
  window.addEventListener('blur',releaseMovementKeys);
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) releaseMovementKeys(); });
  window.addEventListener('resize',()=>{
    camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth,innerHeight);
    if(composer) composer.setSize(innerWidth,innerHeight);
  });
  controls.addEventListener('lock',()=>{
    document.getElementById('click-to-play').classList.add('hidden');
    _applyStartAtZone();
  });
  controls.addEventListener('unlock',()=>{ releaseMovementKeys(); if(uiModalOpen) return; if(!isMobile&&isGameActive&&!isPaused){ isPaused=true; document.getElementById('pause-menu').classList.remove('hidden'); } });
  if(isMobile) setupMobileControls();
}

// Si se pidió ir directo a una zona (goToZone), posicionar al jugador ahí
function _applyStartAtZone(){
  if(startAtZone<0) return;
  const z=ZONE_DATA[startAtZone];
  camera.position.set(z.position.x,PLAYER_HEIGHT,z.position.z+z.radius+1.5);
  startAtZone=-1;
}
function onKeyDown(e){
  if(e.target&&(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA')) return; // escribiendo una reseña
  // ESC con juego pausado → reanudar (el pointer lock ya se liberó; este ESC es el segundo)
  if(e.code==='Escape'&&isGameActive&&isPaused){ resumeGame(); return; }
  if(!isGameActive) return;
  // FASE 129: con una ventana abierta, las teclas del juego no actúan. Antes Tab cambiaba la
  // cámara (y no dejaba recorrer los botones con el teclado) y B, P o E abrían otra ventana encima.
  if(uiModalOpen) return;
  if(_flight&&!isPaused&&!uiModalOpen){
    if(e.code==='KeyE'){ endFlight(false); return; }
    if(e.code==='KeyL'){ skipToLanding(); return; }
  }
  switch(e.code){
    case 'KeyW': case 'ArrowUp':    movement.forward=true;  break;
    case 'KeyS': case 'ArrowDown':  movement.backward=true; break;
    case 'KeyA': case 'ArrowLeft':  movement.left=true;     break;
    case 'KeyD': case 'ArrowRight': movement.right=true;    break;
    case 'KeyB': openBreathing();        break;
    case 'KeyP': openCare();             break;   // FASE 79: necesito una pausa
    case 'KeyE': if(!triggerInteraction()) openCurrentZonePanel(); break;
    case 'Tab': if(isPaused) break; e.preventDefault(); cycleCamMode(); break;   // FASE 75: tres cámaras (en pausa, Tab recorre el menú)
  }
}
function releaseMovementKeys(){
  movement.forward=movement.backward=movement.left=movement.right=false;
  velocity.set(0,0,0);
  rotateLeft=rotateRight=false;
}
function onKeyUp(e){ switch(e.code){ case 'KeyW': case 'ArrowUp': movement.forward=false; break; case 'KeyS': case 'ArrowDown': movement.backward=false; break; case 'KeyA': case 'ArrowLeft': movement.left=false; break; case 'KeyD': case 'ArrowRight': movement.right=false; break; } }

// ══════════════════════════════════════════════════
// MOBILE TOUCH CONTROLS
// ══════════════════════════════════════════════════
function setupMobileControls(){
  document.getElementById('mobile-joystick').classList.remove('hidden');
  document.getElementById('mobile-rotate-btns').classList.remove('hidden');
  const crosshair=document.getElementById('crosshair');
  if(crosshair) crosshair.style.display='none';
  const hint=document.getElementById('controls-hint');
  if(hint) hint.querySelector('span').textContent='⬤ Izquierda: moverse  ·  Derecha: mirar  ·  Botones: acciones';

  // Botones de rotación de cámara -- pointerdown/up para respuesta inmediata
  const btnRL=document.getElementById('btn-rotate-left');
  const btnRR=document.getElementById('btn-rotate-right');
  const setRL=(v)=>{ rotateLeft=v;  btnRL.classList.toggle('pressed',v); };
  const setRR=(v)=>{ rotateRight=v; btnRR.classList.toggle('pressed',v); };
  btnRL.addEventListener('pointerdown',(e)=>{ e.stopPropagation(); setRL(true);  });
  btnRR.addEventListener('pointerdown',(e)=>{ e.stopPropagation(); setRR(true);  });
  btnRL.addEventListener('pointerup',   ()=>setRL(false));
  btnRL.addEventListener('pointercancel',()=>setRL(false));
  btnRL.addEventListener('pointerleave', ()=>setRL(false));
  btnRR.addEventListener('pointerup',   ()=>setRR(false));
  btnRR.addEventListener('pointercancel',()=>setRR(false));
  btnRR.addEventListener('pointerleave', ()=>setRR(false));

  const jHandle=document.getElementById('joystick-handle');
  const JOY_R=46;

  // Joystick zone: bottom-left quadrant of screen
  const inJoyZone=(x,y)=> x < window.innerWidth*0.45 && y > window.innerHeight*0.52;

  // Check if the touch target is a UI button (should NOT be hijacked)
  const isUITarget=(e)=>{
    const tag=e.target.tagName;
    if(tag==='BUTTON'||tag==='A'||tag==='INPUT'||tag==='SELECT') return true;
    if(e.target.closest) return !!e.target.closest(
      'button, a, input, ' +
      '#bottom-bar .hud-action-btn, #btn-pause, .close-btn, .tab-btn, ' +
      '.zone-panel-actions, .breath-btns, ' +
      // Paneles con scroll -- no interceptar sus toques
      '#zone-panel, #breathing-modal, #pause-menu, ' +
      // Botones de rotación
      '#mobile-rotate-btns, #approach-hint.is-inside, #interact-prompt, .overlay-dark'
    );
    return false;
  };

  // ── Use document-level events so touches reach us even when HUD overlays canvas ──
  document.addEventListener('touchstart',(e)=>{
    if(!isGameActive||isPaused) return;
    if(isUITarget(e)) return;          // let buttons handle their own touches
    for(const t of e.changedTouches){
      if(!joystick.active && inJoyZone(t.clientX,t.clientY)){
        joystick.active=true; joystick.id=t.identifier;
        joystick.baseX=t.clientX; joystick.baseY=t.clientY;
        joystick.nx=0; joystick.ny=0;
      } else if(!lookTouch.active && t.clientX>window.innerWidth*0.28){
        lookTouch.active=true; lookTouch.id=t.identifier;
        lookTouch.lastX=t.clientX; lookTouch.lastY=t.clientY;
      }
    }
    e.preventDefault();
  },{passive:false});

  document.addEventListener('touchmove',(e)=>{
    if(!isGameActive||isPaused) return;
    if(isUITarget(e)) return;
    for(const t of e.changedTouches){
      if(joystick.active&&t.identifier===joystick.id){
        const dx=t.clientX-joystick.baseX, dy=t.clientY-joystick.baseY;
        const dist=Math.hypot(dx,dy), clamped=Math.min(dist,JOY_R);
        const ang=Math.atan2(dy,dx);
        const cx=Math.cos(ang)*clamped, cy=Math.sin(ang)*clamped;
        joystick.nx=cx/JOY_R; joystick.ny=cy/JOY_R;
        jHandle.style.transform=`translate(${cx}px,${cy}px)`;
      }
      if(lookTouch.active&&t.identifier===lookTouch.id){
        const dx=t.clientX-lookTouch.lastX, dy=t.clientY-lookTouch.lastY;
        mobileYaw-=dx*0.006;
        mobilePitch=Math.max(-0.5,Math.min(0.5,mobilePitch-dy*0.004));
        lookTouch.lastX=t.clientX; lookTouch.lastY=t.clientY;
      }
    }
    e.preventDefault();
  },{passive:false});

  const endT=(e)=>{
    for(const t of e.changedTouches){
      if(joystick.active&&t.identifier===joystick.id){
        joystick.active=false; joystick.id=null; joystick.nx=0; joystick.ny=0;
        jHandle.style.transform='translate(0px,0px)';
      }
      if(lookTouch.active&&t.identifier===lookTouch.id){
        lookTouch.active=false; lookTouch.id=null;
      }
    }
  };
  document.addEventListener('touchend',  endT,{passive:false});
  document.addEventListener('touchcancel',endT,{passive:false});
}


// ══════════════════════════════════════════════════
// FASE 14 -- MAPA MINIMAP Y ORIENTACION
// ══════════════════════════════════════════════════
function toggleMap(){
  const existing=document.getElementById('minimap-overlay');
  if(existing){ existing.classList.toggle('hidden'); return; }
  // Crear overlay de mapa simple
  const overlay=document.createElement('div');
  overlay.id='minimap-overlay';
  overlay.style.cssText='position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:50;background:rgba(26,46,66,0.92);border-radius:16px;padding:20px;pointer-events:all;max-width:400px;text-align:center;color:#c8e6f5;font-family:system-ui,sans-serif;';
  overlay.innerHTML='<h2 style="color:#5ba4d4;margin:0 0 12px">Mapa de Terminal</h2><div id="minimap-content" style="font-size:0.9rem;line-height:1.6"></div><p style="font-size:0.75rem;opacity:0.6;margin-top:12px">Presioná M para cerrar</p><button id="btn-close-minimap" style="margin-top:8px;padding:8px 20px;border-radius:50px;background:#5ba4d4;color:#fff;border:none;cursor:pointer">Cerrar</button>';
  document.body.appendChild(overlay);
  // Populate map content
  const content=document.getElementById('minimap-content');
  if(content){
    ZONE_DATA.forEach(function(z,i){
      var done=i<currentZoneIndex;
      var active=i===currentZoneIndex;
      var line=document.createElement('div');
      line.style.cssText='padding:4px 0;'+(active?'font-weight:bold;color:#fff;':'')+(done?'opacity:0.5;':'');
      line.textContent=(done?'✅ ':active?'👉 ':'  ')+z.emoji+' '+z.name;
      content.appendChild(line);
    });
  }
  document.getElementById('btn-close-minimap').addEventListener('click',function(){
    var el=document.getElementById('minimap-overlay');
    if(el) el.remove();
  });
  // Close on click outside
  overlay.addEventListener('click',function(e){
    if(e.target===overlay) overlay.remove();
  });
}

function showScreen(id){ document.querySelectorAll('.screen').forEach(s=>s.classList.add('hidden')); if(id) document.getElementById(id).classList.remove('hidden'); }
let _welcomeShown=false;
function startGame(){
  stopMenuAnimation();
  gameStartTime=Date.now();
  // Registrar sesión iniciada en el diario
  const d=loadDiary();
  d.totalSessions=(d.totalSessions||0)+1;
  saveDiary(d);
  showScreen(null);
  document.getElementById('game-hud').classList.remove('hidden');
  isGameActive=true; isPaused=false; currentZoneIndex=-1;
  visitedZones.clear(); breathCount=0;
  _unlockVoice();                                         // FASE 45: habilita la voz grabada (gesto del usuario)
  _resetBaggageHall();                                    // FASE 49: la cinta vuelve a empezar
  document.body.classList.toggle('is-touch',!!isMobile);
  _paNext=['AP01-bienvenida']; _paBag={}; _chimeTimer=12;  // primer anuncio: bienvenida
  document.getElementById('breath-count-stat').textContent='0';
  // Inicio: centro del pasillo, justo antes de la zona de check-in (entrega de
  // equipaje), mirando hacia los mostradores. La Entrada queda como etapa
  // cumplida para que el recorrido pueda completarse.
  const ci=ZONE_DATA.find(z=>z.id==='checkin');
  camera.position.set(ci.position.x,PLAYER_HEIGHT,ci.position.z+ci.radius+0.8); // más cerca del check-in que de la Entrada
  _welcomeShown=false;
  if(playerMesh) scene.remove(playerMesh);   // FASE 77: una sola instancia aunque se juegue de nuevo
  _glbAv=null;                               // FASE 85: el personaje GLB se vuelve a cargar al verse
  if(playerProfile.cam!=null) setCamMode(playerProfile.cam,true);   // FASE 76: cámara inicial elegida
  playerMesh=buildPlayerBody();
  playerMesh.visible=false;
  scene.add(playerMesh);
  if(isMobile){
    mobileYaw=0; mobilePitch=0;
    camera.rotation.order='YXZ';
    camera.rotation.y=mobileYaw; camera.rotation.x=mobilePitch;
    showToast('✈ Avanzá hacia el check-in. Usá 💡 Consejos, 🌬️ Respirar y 🔊 Escuchar.');
  } else {
    camera.rotation.set(0,0,0);
    // FASE 113: sin el cartel "Hacé click para comenzar". Se intenta tomar el mouse con el mismo
    // click de "Comenzar"; si el navegador no lo permite, el primer click en la escena lo toma.
    document.getElementById('controls-hint').classList.remove('hidden');
    _applyStartAtZone();
    try{ controls.lock(); }catch(e){}
    setTimeout(()=>{ if(isGameActive&&!isPaused&&!controls.isLocked&&!uiModalOpen) showToast('🖱 Hacé click en la escena para mirar alrededor con el mouse.'); },700);
  }
  resetProgressUI();
  const ei=ZONE_DATA.findIndex(z=>z.id==='entrance');
  if(ei>=0){ visitedZones.add(ei); updateProgress(ei); }
  applyCalmModeState(); // Fase 9: sincroniza visual/NPCs con calmMode al iniciar
  resumeAmbientAudioIfEnabled();
}
function pauseGame(){ isPaused=true; if(!isMobile)controls.unlock(); document.getElementById('pause-menu').classList.remove('hidden'); suspendAmbientAudio(); _voicePause(true); }
// FASE 57: atajo "Ir a Llegadas" (pausa): termina el vuelo o desembarca directo en Madrid
function goToArrivals(){
  resumeGame();
  if(_flight){ endFlight(true); return; }
  if(_breathOpen&&_breathOpen()) closeBreathing();
  deplaneToArrivals();
}
function resumeGame(){ isPaused=false; document.getElementById('pause-menu').classList.add('hidden'); if(!isMobile)controls.lock(); resumeAmbientAudioIfEnabled(); _voicePause(false); }
function returnToMenu(){ if(_care.open){ _care.open=false; _care.ret=false; document.getElementById('care-modal').classList.add('hidden'); } if(_flight) endFlight(false); _cabinSeq=null; isGameActive=false; isPaused=false; stopSpeech(); stopAmbientAudio(); if(!isMobile)controls.unlock(); closeZonePanel(); closeGrounding(); closeBreathing(); document.getElementById('game-hud').classList.add('hidden'); document.getElementById('pause-menu').classList.add('hidden'); document.getElementById('click-to-play').classList.add('hidden'); document.getElementById('controls-hint').classList.add('hidden'); showScreen('main-menu'); startMenuAnimation(); updateDiaryDisplay(); }
function restartGame(){ showScreen(null); startGame(); }
function resetProgressUI(){
  document.getElementById('progress-fill').style.width='0%';
  document.querySelectorAll('.step').forEach(s=>{
    s.classList.remove('done','active','step-pop');
    delete s.dataset.animated;
  });
}

function checkZones(){
  const pos=camera.position; let ni=0,nd=Infinity;
  ZONE_DATA.forEach((zone,i)=>{ const dx=pos.x-zone.position.x,dz=pos.z-zone.position.z,d=Math.sqrt(dx*dx+dz*dz); if(d<nd){nd=d;ni=i;} });
  const hintEl=document.getElementById('approach-hint'),badgeEl=document.getElementById('zone-badge');
  if(nd<18){ const zone=ZONE_DATA[ni]; const inside=nd<zone.radius;
    document.getElementById('approach-text').textContent=inside?`${zone.emoji} ${zone.name}`:`Avanza hacia: ${zone.name}`;
    if(hintEl.classList.contains('is-inside')!==inside){
      hintEl.classList.toggle('is-inside',inside);
      const cta=document.getElementById('approach-cta');
      if(cta){ cta.textContent=isMobile?'Ver info ›':'E · Ver info'; cta.classList.toggle('hidden',!inside); }
    }
    hintEl.classList.remove('hidden'); badgeEl.textContent=`${zone.emoji} ${zone.name}`; badgeEl.classList.add('visible'); } else { hintEl.classList.add('hidden'); badgeEl.classList.remove('visible'); }
  if(nd<ZONE_DATA[ni].radius&&ni!==currentZoneIndex) enterZone(ni);
}
function enterZone(i){
  currentZoneIndex=i;
  const zone=ZONE_DATA[i];
  if(zone.id==='boarding') _jetTimer=2.5; // al llegar al gate se oye un avión despegando a lo lejos
  if(!visitedZones.has(i)){                // FASE 45: anuncios que acompañan el recorrido
    if(zone.id==='plane') cabinBoardingWelcome();   // FASE 46: bienvenida de la tripulación
    if(zone.id==='lounge') queueAnnouncement('AP05-preembarque',16);
    else if(zone.id==='boarding') queueAnnouncement('AP06-embarque-grupo-2',14);
    else if(zone.id==='arrival') queueAnnouncement('AP11-llegada',12);
  }
  const first=!visitedZones.has(i);
  visitedZones.add(i);
  updateProgress(i);
  if(first){
    flashZoneColor(zone.color); // flash sutil del color de la zona
    const welcomeNow=!_welcomeShown;
    if(welcomeNow){
      _welcomeShown=true;
      // Bienvenida extendida en la primera zona
      const hi=playerProfile.name?('¡Hola, '+playerProfile.name+'! '):'';   // FASE 76
      const msg=isMobile
        ? '✈ '+hi+'¡Primera zona! Si querés más info, tocá el cartel de abajo. 🌬️ para respirar.'
        : '✈ '+hi+'Primera zona. Si querés más info, presioná E (o tocá el cartel de abajo). B para respirar.';
      showToast(msg);
    }
    if(guidedMode){
      // Igual en todas las zonas y dispositivos: la guía se escucha y la
      // información queda a mano en el cartel flotante (no se abre sola).
      narrateZone(i);
      if(!welcomeNow) showToast(`${zone.emoji} ${zone.name}`+(playerProfile.name?` · Vas muy bien, ${playerProfile.name}`:''));   // FASE 76
    } else {
      // Modo libre: solo toast suave, sin panel ni narración automática
      if(!welcomeNow) showToast(`${zone.emoji} ${zone.name}`+(playerProfile.name?` · Vas muy bien, ${playerProfile.name}`:''));   // FASE 76
    }
  }
  // FASE 49: el recorrido termina cuando retirás tu valija (y deja terminar la voz)
  if(visitedZones.size>=ZONE_DATA.length&&!_bh) _endWhenQuiet(); // FASE 50: con Llegadas, el final es el encuentro en el hall
}
function updateProgress(i){
  document.getElementById('progress-fill').style.width=((i+1)/ZONE_DATA.length*100)+'%';
  document.querySelectorAll('.step').forEach((s,j)=>{
    s.classList.remove('active','done');
    if(j<i){
      s.classList.add('done');
      // Animación suave solo la primera vez que se completa ese paso
      if(!s.dataset.animated){
        s.dataset.animated='1';
        if(!prefersReducedMotion()&&!calmMode){
          s.classList.add('step-pop');
          setTimeout(()=>s.classList.remove('step-pop'),500);
        }
      }
    } else if(j===i){
      s.classList.add('active');
    }
  });
}
function endGame(){
  isGameActive=false; stopSpeech(); stopAmbientAudio();
  if(!isMobile)controls.unlock();
  document.getElementById('click-to-play').classList.add('hidden');
  document.getElementById('controls-hint').classList.add('hidden');
  closeZonePanel();
  document.getElementById('game-hud').classList.add('hidden');
  document.getElementById('breath-count-stat').textContent=breathCount;
  // Tiempo total del recorrido
  const secs=Math.floor((Date.now()-gameStartTime)/1000);
  const m=Math.floor(secs/60), s=secs%60;
  document.getElementById('time-stat').textContent=`${m}:${String(s).padStart(2,'0')}`;

  // Actualizar diario en localStorage
  const d=loadDiary();
  d.completedCount=(d.completedCount||0)+1;
  d.totalBreaths=(d.totalBreaths||0)+breathCount;
  d.lastDate=new Date().toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'});
  if(!d.bestTime||secs<d.bestTime) d.bestTime=secs;
  saveDiary(d);

  // Mensaje personalizado según recorridos completados (sello discreto)
  const endH=document.querySelector('#end-screen .end-inner h1');   // FASE 76
  if(endH) endH.textContent=playerProfile.name?('¡Lo lograste, '+playerProfile.name+'!'):'¡Lo lograste!';
  const subEl=document.getElementById('end-subtitle');
  if(subEl) subEl.textContent=getCompletionMessage(d.completedCount);

  // Ansiedad post-juego
  anxietyPost=-1;
  const anxResult=document.getElementById('anxiety-result');
  if(anxietyPre>=0&&anxResult){
    document.getElementById('anxiety-pre-display').textContent=
      `Empezaste el recorrido con ansiedad: ${anxietyPre}/10`;
    anxResult.classList.remove('hidden');
    document.getElementById('anxiety-comparison').classList.add('hidden');
    renderAnxietyScale('anxiety-scale-post',(level)=>{
      anxietyPost=level;
      const diff=anxietyPre-level;
      let msg=`${anxietyPre}/10 → ${level}/10`;
      if(diff>0)      msg+=` · Bajó ${diff} ${diff===1?'punto':'puntos'} 🌿`;
      else if(diff<0) msg+=` · Subió ${Math.abs(diff)} ${Math.abs(diff)===1?'punto':'puntos'} -- es normal después del esfuerzo.`;
      else            msg+=` · Se mantuvo igual.`;
      const compEl=document.getElementById('anxiety-comparison');
      compEl.textContent=msg; compEl.classList.remove('hidden');
    });
  } else if(anxResult){
    anxResult.classList.add('hidden');
  }

  // Generar botones de zona para "Practicar zona"
  const grid=document.getElementById('zone-repeat-grid');
  if(grid){
    grid.innerHTML=ZONE_DATA.map((z,i)=>
      `<button class="btn-zone-repeat" data-zone="${i}" type="button">${z.emoji} ${z.name}</button>`
    ).join('');
    grid.querySelectorAll('.btn-zone-repeat').forEach(btn=>{
      btn.addEventListener('click',()=>goToZone(parseInt(btn.dataset.zone)));
    });
  }

  showScreen('end-screen');
  speak('¡Felicitaciones! Completaste todo el recorrido del aeropuerto. Cada paso que diste hoy te prepara para tu próximo vuelo.','felicitaciones');
}

function openZonePanel(i){
  if(i<0||i>=ZONE_DATA.length) return;
  const z=ZONE_DATA[i];
  document.getElementById('zone-icon-big').textContent=z.emoji;
  document.getElementById('zone-panel-title').textContent=z.name;
  document.getElementById('zone-panel-subtitle').textContent=z.subtitle;
  document.getElementById('zone-expect-list').innerHTML=z.expect.map(e=>`<li>${e}</li>`).join('');
  document.getElementById('zone-health-content').innerHTML=z.health.map(h=>`<div class="health-tip">${h.text}</div>`).join('');
  document.getElementById('zone-panic-content').innerHTML=z.panic.map(p=>`<div class="panic-tip"><div class="panic-title">${p.title}</div>${p.text}</div>`).join('');
  // 4° tab: Para el día real
  const prepHTML=z.prepare?z.prepare.map(t=>`<div class="prepare-tip">${t}</div>`).join(''):'<p style="color:var(--text-light);padding:12px">Información no disponible para esta zona.</p>';
  document.getElementById('zone-prepare-content').innerHTML=prepHTML;
  // Botón grounding solo en zona del avión
  const isPlane=z.id==='plane';
  document.getElementById('btn-panel-grounding').classList.toggle('hidden',!isPlane);
  // Resetear tabs al primero
  document.querySelectorAll('.tab-btn').forEach((b,j)=>b.classList.toggle('active',j===0));
  document.querySelectorAll('.tab-content').forEach((t,j)=>t.classList.toggle('active',j===0));
  if(isGameActive){ uiModalOpen=true; releaseMovementKeys(); if(!isMobile&&controls.isLocked) controls.unlock(); }
  document.getElementById('zone-panel').classList.remove('hidden');
}
function closeZonePanel(){
  const zp=document.getElementById('zone-panel');
  const wasOpen=!zp.classList.contains('hidden');
  zp.classList.add('hidden');
  if(wasOpen&&uiModalOpen){ uiModalOpen=false; if(!isMobile&&isGameActive&&!isPaused) controls.lock(); }
}
function openCurrentZonePanel(){ if(currentZoneIndex>=0) openZonePanel(currentZoneIndex); else showToast('Acércate a una zona del aeropuerto primero.'); }

// ── GROUNDING MODAL ───────────────────────────────
let groundingStep=0;   // FASE 79: se había perdido al mover GROUNDING_STEPS a js/data.js (Fase 5) y el grounding no abría
function openGrounding(){
  groundingStep=0;
  closeZonePanel();
  if(!isMobile) controls.unlock();
  document.getElementById('grounding-modal').classList.remove('hidden');
  renderGroundingStep();
}
function closeGrounding(){
  document.getElementById('grounding-modal').classList.add('hidden');
  if(_care.ret){ _careBack(); return; }   // FASE 79: vuelve al menú de la pausa
  if(!isMobile&&isGameActive&&!isPaused) controls.lock();
}
function renderGroundingStep(){
  const s=GROUNDING_STEPS[groundingStep];
  document.getElementById('grounding-num').textContent=s.num;
  document.getElementById('grounding-sense').textContent=s.sense;
  document.getElementById('grounding-instruction').innerHTML=s.instruction.replace('\n','<br>');
  // Dots
  document.querySelectorAll('.grounding-dot').forEach((d,i)=>{
    d.classList.remove('active','done');
    if(i<groundingStep) d.classList.add('done');
    else if(i===groundingStep) d.classList.add('active');
  });
  const isLast=groundingStep===GROUNDING_STEPS.length-1;
  document.getElementById('btn-grounding-next').textContent=isLast?'✓ Terminado':'Siguiente →';
  document.getElementById('btn-grounding-restart').classList.toggle('hidden',!isLast);
}
function advanceGrounding(){
  if(groundingStep<GROUNDING_STEPS.length-1){ groundingStep++; renderGroundingStep(); }
  else closeGrounding();
}

// ── COMPARTIR CON TERAPEUTA ───────────────────────
function generateShareText(){
  const secs=Math.floor((Date.now()-gameStartTime)/1000);
  const m=Math.floor(secs/60), s=secs%60;
  const date=new Date().toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit',year:'numeric'});
  const zonas=Array.from(visitedZones).sort((a,b)=>a-b).map(i=>`✓ ${ZONE_DATA[i].emoji} ${ZONE_DATA[i].name}`).join('\n');
  let txt=`AeroCalma – Resumen del recorrido\n` +
    `Fecha: ${date}\n` +
    `Tiempo total: ${m}:${String(s).padStart(2,'0')}\n` +
    `Zonas recorridas: ${visitedZones.size}/7\n` +
    `Ejercicios de respiración: ${breathCount}\n`;
  if(anxietyPre>=0)  txt+=`Ansiedad inicial: ${anxietyPre}/10\n`;
  if(anxietyPost>=0) txt+=`Ansiedad final:   ${anxietyPost}/10\n`;
  txt+=`\nZonas visitadas:\n${zonas}\n\n` +
    `Consultorio Dr. Pedro Nicolas Dagnino – Psiquiatría y Medicina Aeronáutica\nhttps://aerocalma.com.ar/`;
  return txt;
}
function shareWithTherapist(){
  const text=generateShareText();
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(()=>showShareFeedback()).catch(()=>fallbackCopy(text));
  } else { fallbackCopy(text); }
}
function fallbackCopy(text){
  const ta=document.createElement('textarea');
  ta.value=text; ta.style.cssText='position:fixed;top:-9999px';
  document.body.appendChild(ta); ta.select();
  try{ document.execCommand('copy'); showShareFeedback(); }catch(e){ alert(text); }
  document.body.removeChild(ta);
}
function showShareFeedback(){
  const el=document.getElementById('share-feedback');
  el.classList.remove('hidden');
  setTimeout(()=>el.classList.add('hidden'),4000);
}

// ════════════════════════════════════════════════════════════
// AMBIENTE SONORO DEL HALL -- Fase 5
// Música suave tipo "pad" generada con osciladores + filtro,
// más un murmullo de hall muy tenue generado con ruido filtrado.
// Todo es procedural (Web Audio API): no requiere archivos de audio.
// Apagado por defecto -- el usuario lo activa desde el menú o pausa.
// ════════════════════════════════════════════════════════════
function ensureAmbientAudio(){
  if(audioCtx) return true;
  try{
    const Ctx=window.AudioContext||window.webkitAudioContext;
    if(!Ctx) return false;
    audioCtx=new Ctx();

    ambientMaster=audioCtx.createGain();
    ambientMaster.gain.value=0; // arranca en silencio; sube al activar
    ambientMaster.connect(audioCtx.destination);

    musicGainNode=audioCtx.createGain();
    musicGainNode.gain.value=AMBIENT_MUSIC_BASE;
    musicGainNode.connect(ambientMaster);

    hallGainNode=audioCtx.createGain();
    hallGainNode.gain.value=AMBIENT_HALL_BASE;
    hallGainNode.connect(ambientMaster);

    ambientNodes={ osc:[], lfo:[], noise:null };

    buildAmbientPad();
    buildHallMurmur();
    return true;
  }catch(e){ audioCtx=null; return false; }
}

// Pad armónico suave: 3 osciladores tipo seno/triángulo, ligeramente
// desafinados entre sí, pasando por un filtro pasa-bajos con un LFO
// lento que lo "respira" -- evoca música instrumental ambiental de
// salas de espera, sin melodía marcada ni ritmo perceptible.
function buildAmbientPad(){
  const now=audioCtx.currentTime;
  const filter=audioCtx.createBiquadFilter();
  filter.type='lowpass';
  filter.frequency.value=900;
  filter.Q.value=0.4;
  filter.connect(musicGainNode);

  // LFO que mueve suavemente la frecuencia de corte (sensación de "respiración")
  const lfo=audioCtx.createOscillator();
  lfo.type='sine';
  lfo.frequency.value=0.045; // muy lento
  const lfoGain=audioCtx.createGain();
  lfoGain.gain.value=220;
  lfo.connect(lfoGain);
  lfoGain.connect(filter.frequency);
  lfo.start(now);
  ambientNodes.lfo.push(lfo);

  // Acorde abierto y cálido (fundamental + quinta + octava + ligera disonancia suave)
  const freqs=[110.0, 164.81, 220.0, 277.18];
  const types=['sine','triangle','sine','triangle'];
  const detunes=[0,-4,3,-2];
  freqs.forEach((f,i)=>{
    const osc=audioCtx.createOscillator();
    osc.type=types[i];
    osc.frequency.value=f;
    osc.detune.value=detunes[i];

    const voiceGain=audioCtx.createGain();
    voiceGain.gain.value=0.22 - i*0.035; // las voces más agudas suenan más tenues

    // leve trémolo individual para que el conjunto se sienta vivo, no estático
    const trem=audioCtx.createOscillator();
    trem.type='sine';
    trem.frequency.value=0.07+i*0.015;
    const tremGain=audioCtx.createGain();
    tremGain.gain.value=0.05;
    trem.connect(tremGain);
    tremGain.connect(voiceGain.gain);
    trem.start(now);

    osc.connect(voiceGain);
    voiceGain.connect(filter);
    osc.start(now);
    ambientNodes.osc.push(osc);
    ambientNodes.lfo.push(trem);
  });
}

// FASE 72: sonido de hall en bucle: audios/ambiente/hall-aeropuerto.mp3.
// FASE 117: el archivo es propio (murmullo armado con las grabaciones del Dr.,
// ver herramientas/generar-ambiente-hall.py). Pasa por un filtro que
// recorta los graves profundos (<100 Hz) para que no retumbe. Si el archivo
// no está, el hall queda sólo con la música suave.
const HALL_REC_URL='audios/ambiente/hall-aeropuerto.mp3';
function buildHallMurmur(){
  const ctx=audioCtx;
  fetch(HALL_REC_URL).then(r=>{ if(!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
    .then(ab=>new Promise((ok,ko)=>ctx.decodeAudioData(ab,ok,ko)))
    .then(buf=>{
      if(audioCtx!==ctx||!hallGainNode) return;   // se cerró el audio mientras cargaba
      const src=ctx.createBufferSource(); src.buffer=buf; src.loop=true;
      const hp=ctx.createBiquadFilter(); hp.type='highpass'; hp.frequency.value=100; hp.Q.value=0.6;
      src.connect(hp); hp.connect(hallGainNode);
      src.start(ctx.currentTime, Math.random()*Math.max(0,buf.duration-1));   // arranca en un punto al azar
      ambientNodes.noise=src;
    })
    .catch(()=>{ /* sin grabación: hall sólo con música */ });
}

// ── Sonidos de interfaz y avisos sutiles (Fase 37) ─────────────
// Tonos cortos con osciladores: sin archivos de audio. Solo suenan si el
// usuario activó el sonido (mismo botón que el ambiente) y son más suaves
// en Modo Calma.
let uiBus=null;
function _uiOut(){
  if(!audioEnabled||!audioCtx) return null;
  if(audioCtx.state==='suspended') audioCtx.resume();
  if(!uiBus||uiBus.context!==audioCtx){
    uiBus=audioCtx.createGain();
    const lp=audioCtx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=3200; // sin agudos punzantes
    uiBus.connect(lp); lp.connect(audioCtx.destination);
  }
  uiBus.gain.value=calmMode?0.55:1.0;
  return uiBus;
}
// Una nota con ataque y caída suaves (sin clics)
function _tone(out,freq,start,dur,peak,type){
  const o=audioCtx.createOscillator(), g=audioCtx.createGain();
  o.type=type||'sine'; o.frequency.value=freq;
  g.gain.setValueAtTime(0.0001,start);
  g.gain.exponentialRampToValueAtTime(peak,start+0.015);
  g.gain.exponentialRampToValueAtTime(0.0001,start+dur);
  o.connect(g); g.connect(out); o.start(start); o.stop(start+dur+0.05);
}
// kind: 'tap' (botón común) · 'confirm' (acción principal) · 'success' (logro)
function playUiTone(kind){
  const out=_uiOut(); if(!out) return;
  const t=audioCtx.currentTime+0.005;
  if(kind==='confirm'){
    _tone(out,523.25,t,0.16,0.045); _tone(out,783.99,t+0.09,0.22,0.04);
  } else if(kind==='success'){
    [523.25,659.25,783.99].forEach((f,i)=>_tone(out,f,t+i*0.13,0.5,0.04));
  } else {
    _tone(out,880,t,0.07,0.03); _tone(out,660,t+0.035,0.08,0.02,'triangle');
  }
}
// Aviso de megafonía sin voz: "ding-dong" suave, cada 1,5–2 min (más
// espaciado en Modo Calma). Va por el canal del ambiente, así respeta el
// apagado, la pausa y el volumen de calma.
let _chimeTimer=25;
function playAirportChime(){
  if(!audioEnabled||!audioCtx||!ambientMaster) return;
  const out=audioCtx.createGain(); out.gain.value=calmMode?0.35:0.6;
  const lp=audioCtx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=2400;
  out.connect(lp); lp.connect(ambientMaster);
  const t=audioCtx.currentTime+0.02;
  _tone(out,659.25,t,1.6,0.09); _tone(out,1318.5,t,0.9,0.012);   // "ding" + brillo tenue
  _tone(out,523.25,t+0.62,2.0,0.09); _tone(out,1046.5,t+0.62,1.0,0.010); // "dong"
  setTimeout(()=>{ try{ out.disconnect(); lp.disconnect(); }catch(e){} },3500);
}
function updateAmbientChimes(delta){
  if(!audioEnabled||!isGameActive||isPaused) return;
  _chimeTimer-=delta;
  if(_chimeTimer>0) return;
  if(_paBlocked()){ _chimeTimer=6; return; }      // espera a que termine la voz o el ejercicio
  const ctx=_paContext();
  if(!ctx){ _paNext=[]; _chimeTimer=20; return; }
  playAnnouncement(_paPick(ctx));
  _chimeTimer=calmMode?120+Math.random()*60:55+Math.random()*35;
}

// Sube/baja suavemente el volumen maestro (evita "clics" perceptibles)
function setAmbientMasterTarget(target,rampSeconds){
  if(!audioCtx||!ambientMaster) return;
  const now=audioCtx.currentTime;
  ambientMaster.gain.cancelScheduledValues(now);
  ambientMaster.gain.setValueAtTime(ambientMaster.gain.value,now);
  ambientMaster.gain.linearRampToValueAtTime(target,now+(rampSeconds||1.5));
}

// Aplica el factor de Modo Calma a los volúmenes base de música y murmullo
// (en baja estimulación, el ambiente sonoro se reduce -- nunca se vuelve más intenso)
function applyCalmAudioGains(){
  if(!audioCtx||!musicGainNode||!hallGainNode) return;
  const now=audioCtx.currentTime;
  const calmFactor=calmMode?0.45:1.0;
  musicGainNode.gain.cancelScheduledValues(now);
  musicGainNode.gain.setValueAtTime(musicGainNode.gain.value,now);
  musicGainNode.gain.linearRampToValueAtTime(AMBIENT_MUSIC_BASE*calmFactor,now+1.2);
  hallGainNode.gain.cancelScheduledValues(now);
  hallGainNode.gain.setValueAtTime(hallGainNode.gain.value,now);
  hallGainNode.gain.linearRampToValueAtTime(AMBIENT_HALL_BASE*calmFactor,now+1.2);
}

// Sincroniza ambos botones de sonido (menú principal y pausa)
function syncSoundButtons(){
  const mainBtn=document.getElementById('btn-toggle-sound');
  const pauseBtn=document.getElementById('btn-sound-pause');
  const label=document.getElementById('sound-status-label');
  if(mainBtn) mainBtn.setAttribute('aria-pressed', audioEnabled?'true':'false');
  if(pauseBtn) pauseBtn.setAttribute('aria-pressed', audioEnabled?'true':'false');
  if(label) label.textContent=audioEnabled?'ON':'OFF';
  const hud=document.getElementById('btn-hud-sound');
  if(hud){ hud.textContent=audioEnabled?'🔊':'🔇'; hud.setAttribute('aria-pressed',audioEnabled?'true':'false'); hud.setAttribute('aria-label',audioEnabled?'Silenciar el sonido ambiente':'Activar el sonido ambiente'); }
}

// Activa/desactiva el ambiente sonoro -- debe llamarse desde un gesto del
// usuario (click) por la política de autoplay de los navegadores.
function toggleAmbientSound(){
  audioEnabled=!audioEnabled;
  try{ localStorage.setItem('aerocalma_sound',audioEnabled?'on':'off'); }catch(e){}
  if(audioEnabled){
    const ok=ensureAmbientAudio();
    if(!ok){ audioEnabled=false; syncSoundButtons(); return; }
    if(audioCtx.state==='suspended') audioCtx.resume();
    applyCalmAudioGains();
    const calmFactor=calmMode?0.45:1.0;
    setAmbientMasterTarget(calmFactor,2.2);
  }else{
    setAmbientMasterTarget(0,1.2);
  }
  syncSoundButtons();
}

// Silencia el ambiente sin apagar la preferencia del usuario (p.ej. al pausar
// o volver al menú) -- se reanuda suavemente si corresponde.
function suspendAmbientAudio(){
  if(audioCtx&&ambientMaster) setAmbientMasterTarget(0,0.8);
}
function resumeAmbientAudioIfEnabled(){
  if(!audioEnabled) return;
  if(!audioCtx||!ambientMaster){ if(!ensureAmbientAudio()) return; }
  if(audioCtx.state==='suspended') audioCtx.resume();
  applyCalmAudioGains();
  const calmFactor=calmMode?0.45:1.0;
  setAmbientMasterTarget(calmFactor,1.8);
}
// Detiene y libera todos los nodos -- usar al finalizar el recorrido.
function stopAmbientAudio(){
  if(!audioCtx) return;
  try{
    setAmbientMasterTarget(0,0.6);
    setTimeout(()=>{
      try{
        if(ambientNodes){
          ambientNodes.osc.forEach(o=>{ try{o.stop();}catch(e){} });
          ambientNodes.lfo.forEach(o=>{ try{o.stop();}catch(e){} });
          if(ambientNodes.noise){ try{ambientNodes.noise.stop();}catch(e){} }
        }
        audioCtx.close();
      }catch(e){}
      audioCtx=null; ambientMaster=null; musicGainNode=null; hallGainNode=null; ambientNodes=null;
      uiBus=null; _eng=null; _paSrc=null; _paGain=null; // nodos del contexto cerrado
    },700);
  }catch(e){}
}

// ─── FASE 45: VOZ GRABADA DEL DR. DAGNINO Y ALTOPARLANTES ───
// Cada texto hablado tiene su grabación en audios/voz/. Si un archivo falta
// o el navegador no lo puede reproducir, se usa la voz sintética de siempre.
const VOICE_DIR='audios/voz/';
const VOICE_CLIPS={
  intro:'01-intro',
  entrance:'02-zona-entrada', checkin:'03-zona-facturacion', security:'04-zona-seguridad',
  lounge:'05-zona-sala-espera', boarding:'06-zona-embarque', plane:'07-zona-avion', arrival:'08-zona-llegada',
  felicitaciones:'09-felicitaciones', 'sin-zona':'10-sin-zona', consultorio:'11-consultorio',
  inhale:'12-respiracion-inhala', hold:'13-respiracion-reten', exhale:'14-respiracion-exhala',
  'agua-fria':'15-agua-fria', cafe:'16-cafe',
  // FASE 51: sala de equipajes, salida y encuentro
  'bag-entrada':'17-equipaje-entrada', 'bag-espera':'18-equipaje-espera', 'bag-espera-larga':'19-equipaje-espera-larga',
  'bag-aparece':'20-equipaje-aparece', 'bag-vuelta':'21-equipaje-vuelta', 'bag-retirada':'22-equipaje-retirada',
  'salida-aduana':'23-salida-aduana', encuentro:'24-encuentro-final',
  // FASE 54: píldoras de salud mental (tótems de mate y café)
  'pildora-1':'25-pildora-ansiedad', 'pildora-2':'26-pildora-ansiedad-pensamientos', 'pildora-3':'27-pildora-angustia',
  'pildora-4':'28-pildora-depresion', 'pildora-5':'29-pildora-pasos-pequenos'
};
// Un solo elemento de audio: se "desbloquea" con el clic de Iniciar
// (iOS solo deja reproducir después de un gesto) y se reutiliza.
const _voiceEl=(typeof Audio!=='undefined')?new Audio():null;
if(_voiceEl){ _voiceEl.preload='auto'; }
let _voiceToken=0;
function _unlockVoice(){
  if(!_voiceEl||_voiceEl._unlocked) return;
  _voiceEl._unlocked=true;
  try{
    _voiceEl.src=VOICE_DIR+VOICE_CLIPS['sin-zona']+'.mp3'; _voiceEl.muted=true;
    const p=_voiceEl.play(); if(p&&p.then) p.then(()=>{ if(_voiceEl.muted){ _voiceEl.pause(); _voiceEl.muted=false; } }).catch(()=>{ _voiceEl.muted=false; });
  }catch(e){ _voiceEl.muted=false; }
}
// Reproduce la grabación `key`. Si falla, lee `fallbackText` con la voz sintética.
function playVoice(key,fallbackText){
  const clip=VOICE_CLIPS[key];
  if(!_voiceEl||!clip){ if(fallbackText) _speakTTS(fallbackText); return; }
  _playSrc(VOICE_DIR+clip+'.mp3',fallbackText);
}
function _playSrc(url,fallbackText){
  if(!_voiceEl){ if(fallbackText) _speakTTS(fallbackText); return; }
  stopSpeech();
  const token=++_voiceToken;
  let failed=false;
  const fail=()=>{ if(failed||token!==_voiceToken) return; failed=true; isSpeaking=false; _duckPA(false); if(fallbackText) _speakTTS(fallbackText); };
  _voiceEl.onended=()=>{ if(token===_voiceToken){ isSpeaking=false; _duckPA(false); } };
  _voiceEl.onerror=fail;
  _voiceEl.muted=false; _voiceEl.volume=1;
  _voiceEl.src=url;
  isSpeaking=true; _duckPA(true);
  try{ const p=_voiceEl.play(); if(p&&p.catch) p.catch(fail); }catch(e){ fail(); }
}
function _stopVoiceClip(){
  _voiceToken++;
  if(_voiceEl&&!_voiceEl.paused){ try{ _voiceEl.pause(); }catch(e){} }
  _duckPA(false);
}
// En pausa la voz se detiene donde estaba y sigue al volver
function _voicePause(on){
  if(!_voiceEl||!isSpeaking||!_voiceEl.src) return;
  try{ if(on) _voiceEl.pause(); else _voiceEl.play().catch(()=>{}); }catch(e){}
}

// ── Altoparlantes: anuncios tranquilos de fondo, precedidos por el "ding-dong" ──
// Ya vienen con el efecto de parlante y eco; suenan por el mismo canal que el
// ambiente (respetan el botón 🔊, la pausa y el Modo Calma).
const PA_DIR='audios/altoparlantes/';
const PA_LEVEL=0.32, PA_DUCK=0.07;  // muy por debajo de la voz del doctor
const PA_SETS={
  terminal:['AP01-bienvenida','AP02-facturacion-abierta','AP03-documentos','AP04-vuelo-en-horario','AP07-otros-vuelos','AP08-servicios','AP09-consultorio','AP10-calma'],
  gate:['AP04-vuelo-en-horario','AP06-embarque-grupo-2','AP07-otros-vuelos','AP08-servicios','AP09-consultorio','AP10-calma'],
  arrival:['AP11-llegada','AP12-cinta-2']
};
const _paBuffers={};
let _paSrc=null, _paGain=null, _paNext=[], _paBag={}, _paLast='';
function _paContext(){
  if(_inArrivals()) return 'arrival';
  const id=currentZoneIndex>=0?ZONE_DATA[currentZoneIndex].id:'entrance';
  if(id==='plane') return null;                 // dentro del avión no se oyen los anuncios del aeropuerto
  if(id==='arrival') return 'arrival';
  if(id==='lounge'||id==='boarding') return 'gate';
  return 'terminal';
}
function _paPick(ctx){
  while(_paNext.length){ const n=_paNext.shift(); if(n) return n; }
  if(!_paBag[ctx]||!_paBag[ctx].length){
    _paBag[ctx]=PA_SETS[ctx].slice().sort(()=>Math.random()-0.5);
    if(_paBag[ctx].length>1&&_paBag[ctx][0]===_paLast) _paBag[ctx].push(_paBag[ctx].shift());
  }
  return _paBag[ctx].shift();
}
function _loadPA(name){
  if(!_paBuffers[name]){
    _paBuffers[name]=fetch(PA_DIR+name+'.mp3')
      .then(r=>{ if(!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(b=>new Promise((res,rej)=>audioCtx.decodeAudioData(b,res,rej)))
      .catch(()=>null);
  }
  return _paBuffers[name];
}
function playAnnouncement(name){
  if(!audioEnabled||!audioCtx||!ambientMaster||_paSrc) return;
  playAirportChime();
  const startAt=audioCtx.currentTime+2.5;      // después del "dong"
  _paLast=name;
  _paSrc='loading';
  _loadPA(name).then(buf=>{
    if(!buf||!audioEnabled||!audioCtx||!isGameActive){ _paSrc=null; return; }
    const src=audioCtx.createBufferSource(); src.buffer=buf;
    const g=audioCtx.createGain(); g.gain.value=isSpeaking?PA_DUCK:PA_LEVEL;
    src.connect(g); g.connect(ambientMaster);
    src.onended=()=>{ try{ src.disconnect(); g.disconnect(); }catch(e){} if(_paSrc===src){ _paSrc=null; _paGain=null; } };
    _paSrc=src; _paGain=g;
    src.start(Math.max(audioCtx.currentTime+0.05,startAt));
  });
}
// Mientras habla el doctor, el anuncio baja casi del todo
function _duckPA(on){
  if(!_paGain||!audioCtx) return;
  const now=audioCtx.currentTime;
  _paGain.gain.cancelScheduledValues(now);
  _paGain.gain.setValueAtTime(_paGain.gain.value,now);
  _paGain.gain.linearRampToValueAtTime(on?PA_DUCK:PA_LEVEL,now+(on?0.4:1.2));
}
// Anuncio a pedido según la zona (preembarque, embarque, llegada)
function queueAnnouncement(name,inSeconds){
  _paNext=[name];
  _chimeTimer=Math.min(_chimeTimer,inSeconds);
}
function _paBlocked(){
  if(isSpeaking||_paSrc||_flight||_cabinSeq||_reelOpen) return true;
  const quiet=['breathing-modal','cold-water'];
  return quiet.some(id=>{ const el=document.getElementById(id); return el&&!el.classList.contains('hidden'); });
}

// ─── FASE 46: VUELO SIMULADO DESDE EL ASIENTO 14C ───────────
// Al sentarse: demostración de seguridad, el comandante, despegue, crucero,
// turbulencia leve (no en Modo Calma), descenso y aterrizaje en Madrid.
// Las voces son las grabaciones de audios/tripulacion y audios/comandante;
// motores, vibración y cielo los genera el juego. Se puede saltear o
// levantarse en cualquier momento.
const CREW_DIR='audios/tripulacion/', CAPT_DIR='audios/comandante/';
let _flight=null;            // vuelo en curso
let _cabinSeq=null;          // secuencia de audios (bienvenida a bordo o vuelo)
let _seat14C=null;           // {x,z}
let _skyMul=0;               // velocidad de lo que pasa por la ventanilla (0 = estacionado)
let _eng=null;               // nodos del sonido de motores
// ── FASE 80 (F46): asiento, intensidad, movimiento y sonido del vuelo ──
// Antes de sentarse se elige dónde y cómo volar. Intensidad: 0 baja (sin
// turbulencia ni sacudidas), 1 moderada, 2 mayor familiarización (turbulencia
// leve un poco más larga; nunca sacudidas fuertes). Movimiento y sonido de
// motores se pueden apagar por separado, también durante el vuelo.
const FLIGHT_SEATS={
  '14C':{row:14,col:'C',name:'Pasillo · 14C',tip:'Sensación de espacio y salida fácil al pasillo. Es el asiento de tu tarjeta de embarque.'},
  '14A':{row:14,col:'A',name:'Ventanilla · 14A',tip:'Ver afuera ayuda a entender lo que pasa. Si en algún momento preferís no mirar, se puede bajar la persiana.'},
  '4C': {row:4, col:'C',name:'Adelante · 4C',tip:'Adelante suele oírse menos el motor y sentirse un poco menos el movimiento.'},
  '24C':{row:24,col:'C',name:'Atrás · 24C',tip:'Atrás suele sentirse un poco más el movimiento. Puede servir para familiarizarse más.'}
};
let _flightPrefs={seat:'14C',level:1,motion:true,engine:true};
try{ const p=JSON.parse(localStorage.getItem('aerocalma_flight')||'null'); if(p){ if(FLIGHT_SEATS[p.seat]) _flightPrefs.seat=p.seat; if(p.level>=0&&p.level<=2) _flightPrefs.level=p.level|0; _flightPrefs.motion=p.motion!==false; _flightPrefs.engine=p.engine!==false; } }catch(e){}
let _seatNow=null;           // asiento del vuelo en curso {x,z,id}
function _saveFlightPrefs(){ try{ localStorage.setItem('aerocalma_flight',JSON.stringify(_flightPrefs)); }catch(e){} }
function _fl(a,b,c){ const L=_flightPrefs.level; return L===0?a:(L===1?b:c); }
function _seatPos(id){
  const S=FLIGHT_SEATS[id]||FLIGHT_SEATS['14C'], rows=_cabinRowsZ(); const z=rows[Math.min(rows.length-1,S.row-1)];
  const k={A:2.5,B:1.5,C:0.5}[S.col]; return {id, x:CABIN.x-(CABIN.aisleHalf+CABIN.seatW*k), z, col:S.col};
}
function openFlightSetup(){
  if(_flight||!_seat14C) return;
  if(!_flightPrefs._init){ _flightPrefs._init=true; if(calmMode) _flightPrefs.level=0; }
  _fsSync(); openUiModal('flight-setup');
}
function _fsSync(){
  const P=_flightPrefs;
  document.querySelectorAll('#flight-setup [data-seat]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.seat===P.seat?'true':'false'));
  document.querySelectorAll('#flight-setup [data-level]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.level===P.level?'true':'false'));
  document.getElementById('fs-seat-tip').textContent=FLIGHT_SEATS[P.seat].tip;
  document.getElementById('fs-level-tip').textContent=['Sin turbulencia y con vibración mínima. Ideal para empezar.','El vuelo típico: despegue, un rato de turbulencia leve y aterrizaje.','Turbulencia leve un poco más larga y algo de movimiento en el descenso. Nunca sacudidas fuertes.'][P.level];
  const m=document.getElementById('fs-motion'), e=document.getElementById('fs-engine');
  m.setAttribute('aria-pressed',P.motion?'true':'false'); m.querySelector('b').textContent=P.motion?'Sí':'No';
  e.setAttribute('aria-pressed',P.engine?'true':'false'); e.querySelector('b').textContent=P.engine?'Sí':'No';
}
function _fsStart(){ _saveFlightPrefs(); closeUiModal('flight-setup'); startFlight(); }
function toggleFlightMotion(){ _flightPrefs.motion=!_flightPrefs.motion; _saveFlightPrefs(); _syncFlightToggles(); if(document.getElementById('flight-setup')&&!document.getElementById('flight-setup').classList.contains('hidden')) _fsSync(); }
function toggleFlightEngine(){
  _flightPrefs.engine=!_flightPrefs.engine; _saveFlightPrefs(); _syncFlightToggles();
  if(_flight){ if(!_flightPrefs.engine) _engineSet(0,300,1.2); else _engineSet(_flight.engLevel||0.075,_flight.engFreq||480,1.5); }
  if(!document.getElementById('flight-setup').classList.contains('hidden')) _fsSync();
}
function _syncFlightToggles(){
  const m=document.getElementById('btn-flight-motion'), e=document.getElementById('btn-flight-engine');
  if(m){ m.textContent='〰️ Movimiento: '+(_flightPrefs.motion?'sí':'no'); m.setAttribute('aria-pressed',_flightPrefs.motion?'true':'false'); }
  if(e){ e.textContent='🔊 Motores: '+(_flightPrefs.engine?'sí':'no'); e.setAttribute('aria-pressed',_flightPrefs.engine?'true':'false'); }
}

function buildSeatSpot(){
  const rows=_cabinRowsZ(); if(rows.length<14) return;
  _seat14C={ x:CABIN.x-(CABIN.aisleHalf+CABIN.seatW*0.5), z:rows[13] };
  const hit=new THREE.Mesh(new THREE.BoxGeometry(0.5,1.2,0.6),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(_seat14C.x,0.75,_seat14C.z); scene.add(hit);
  addInteractable({id:'seat-14c',x:_seat14C.x+0.35,z:_seat14C.z,radius:1.3,icon:'💺',label:'Sentarte: elegí asiento e intensidad del vuelo',
    root:hit,onTrigger:openFlightSetup});   // FASE 80
}

// ══════════════════════════════════════════════════════════════
// FASE 138: PASAJEROS EN LA CABINA Y EMBARCANDO
// ══════════════════════════════════════════════════════════════
// El vuelo se siente acompañado: personas sentadas en distintas filas, con
// ropa, edades y posturas variadas (con las manos en el regazo, leyendo, con
// el celular o la tableta, durmiendo, mirando por la ventanilla,
// conversando) y movimientos mínimos y lentos de la cabeza.
// Mientras estás en la sala de embarque, algunos pasajeros recorren la manga
// con su equipaje, caminan por el pasillo y se sientan en su lugar.
//  - Rendimiento: cada modelo (aspecto + postura) se arma una sola vez y se
//    hornea en dos geometrías (cuerpo fijo y cabeza móvil) que se repiten con
//    InstancedMesh: unas 50 llamadas de dibujo para toda la cabina.
//  - Nunca se ocupan los asientos que la persona puede elegir (4C, 14A, 14C,
//    24C) ni el del medio de esas filas: nadie queda pegado al avatar.
//  - Durante el vuelo nadie está en el pasillo: al empezar, quien todavía
//    caminaba ya aparece sentado.
const PAX={ slots:[], protos:[], walkers:[], boardSlots:[], group:null,
  started:false, closed:false, spawnT:1.5, spawned:0 };
const _paxM=new THREE.Matrix4(), _paxQ=new THREE.Quaternion(), _paxE=new THREE.Euler(),
      _paxP=new THREE.Vector3(), _paxOne=new THREE.Vector3(1,1,1), _paxZero=new THREE.Matrix4().makeScale(0,0,0);
const _paxSmooth=x=>x*x*(3-2*x);
let _paxMatV=null;
function _paxMat(){ return _paxMatV||(_paxMatV=new THREE.MeshStandardMaterial({color:0xffffff,vertexColors:true,roughness:0.85,metalness:0})); }

// Asientos que se dejan libres (los que se pueden elegir y el de al lado)
function _paxReserved(row,col){
  if(row===14&&(col==='A'||col==='B'||col==='C')) return true;
  if((row===4||row===24)&&(col==='B'||col==='C')) return true;
  return false;
}

// Aspecto: piel, pelo, ropa, edad y accesorios (semilla fija → siempre igual)
function _paxOpts(rnd,idx,kid){
  const pick=a=>a[Math.floor(rnd()*a.length)];
  const female=rnd()<0.5, older=!kid&&rnd()<0.24;
  const hair=older?pick([0x8d8d8d,0xbdbdbd,0x6e6a66,0xa9a49c]):pick(HAIRS);
  const o={ role:'civilian', seed:2000+idx*53, female, skin:pick(SKINS), hair,
    top:pick(TOPS), pants:pick(PANTS), shoes:pick([0x1a1a1a,0x3b2a1e,0xe9e6df,0x2b3440,0x6b4a2f]), glasses:false };
  if(older){ o.hairStyle=female?pick(['bob','bun']):pick(['swept','bald','short']); o.glasses=rnd()<0.6; }
  else if(!kid) o.glasses=rnd()<0.25;
  if(!female&&!kid&&rnd()<0.3) o.stubble=new THREE.Color(hair).multiplyScalar(0.8).getHex();
  if(female&&!kid&&rnd()<0.35) o.earrings=true;
  if(kid){ o.hairStyle=female?'ponytail':'short'; o.top=pick([0xe8a3a3,0x9fc7e8,0xf2d27c,0xa8d5a2]); }
  o.extra=kid?'':pick(['','','jacket','jacket','hoodie','scarf','vest']);
  o.extraCol=pick([0x3d4f63,0x6b5544,0x7a3b3b,0x2f5b52,0x8a8f96,0xc9b48a,0x4a3f6b]);
  return o;
}
// Prendas sobre el torso (también para quienes embarcan, así coinciden)
function _paxDress(g,o){
  const B=(w,h,d,col,x,y,z,rz=0,rx=0)=>{ const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mkStd(col,0.85,0)); m.position.set(x,y,z); m.rotation.z=rz; m.rotation.x=rx; g.add(m); return m; };
  const dark=new THREE.Color(o.top).multiplyScalar(0.72).getHex();
  if(o.extra==='jacket'){                                     // saco abierto sobre camisa
    B(0.13,0.36,0.02,0xf1eee6,0,1.29,0.142);
    [-1,1].forEach(sd=>B(0.07,0.42,0.022,dark,sd*0.1,1.27,0.146,sd*-0.2));
  } else if(o.extra==='hoodie'){                              // buzo con capucha
    const hood=new THREE.Mesh(new THREE.TorusGeometry(0.13,0.055,6,14),mkStd(dark,0.9,0));
    hood.position.set(0,1.49,-0.06); hood.rotation.x=Math.PI/2.3; g.add(hood);
    [-1,1].forEach(sd=>B(0.012,0.16,0.012,0xeeeeee,sd*0.045,1.36,0.15));
  } else if(o.extra==='scarf'){                               // bufanda
    const sc=new THREE.Mesh(new THREE.TorusGeometry(0.11,0.042,6,14),mkStd(o.extraCol,0.95,0));
    sc.position.set(0,1.5,0.01); sc.rotation.x=Math.PI/2; sc.scale.set(1,0.9,1); g.add(sc);
    B(0.08,0.24,0.03,o.extraCol,-0.07,1.34,0.15,0.08);
  } else if(o.extra==='vest'){                                // chaleco inflable
    [-1,1].forEach(sd=>B(0.17,0.42,0.035,o.extraCol,sd*0.09,1.22,0.135));
  }
}
// Posturas sentadas (brazos y objetos en las manos). Lado -1 = mano derecha.
function _paxArms(g,f){ g.children.forEach(c=>{ if(c.userData.isArm) f(c,c.userData.side,_joint(c)); }); }
function _paxHand(j,mesh,x,y,z,rx){ mesh.position.set(x,y,z); if(rx) mesh.rotation.x=rx; j.add(mesh); }
function _paxPosture(g,posture,o){
  const M=(geo,col,r=0.6)=>new THREE.Mesh(geo,mkStd(col,r,0));
  const lap=(c,s,j)=>{ c.rotation.x=-0.42; c.rotation.z=-s*0.17; if(j) j.rotation.x=-1.05; };
  if(posture==='armrest') _paxArms(g,(c,s,j)=>{ c.rotation.x=-0.2; c.rotation.z=s*0.1; if(j) j.rotation.x=-1.3; });
  else if(posture==='crossed') _paxArms(g,(c,s,j)=>{ c.rotation.x=-0.5; c.rotation.z=-s*0.42; if(j) j.rotation.x=-1.85; });
  else if(posture==='phone') _paxArms(g,(c,s,j)=>{
    if(s<0){ c.rotation.x=-0.42; c.rotation.z=-s*0.3; if(j){ j.rotation.x=-1.6;
      const ph=new THREE.Group(); ph.add(M(new THREE.BoxGeometry(0.075,0.15,0.012),0x1b1d22,0.4));
      const sc=M(new THREE.BoxGeometry(0.064,0.13,0.004),0x6f9cc9,0.3); sc.position.z=0.008; ph.add(sc);
      _paxHand(j,ph,0.01,-0.42,0.05); } }
    else lap(c,s,j);
  });
  else if(posture==='book'||posture==='tablet') _paxArms(g,(c,s,j)=>{
    c.rotation.x=-0.38; c.rotation.z=-s*0.32; if(j) j.rotation.x=-1.62;
    if(s<0&&j){
      const it=new THREE.Group();
      if(posture==='book'){
        const cov=[0x7a3b3b,0x2f5b52,0x3d4f63,0xc9a24a][o.seed%4];
        [-1,1].forEach(sd=>{ const p=M(new THREE.BoxGeometry(0.14,0.2,0.016),0xf4efe2,0.9); p.position.set(sd*0.07,0,0.004); p.rotation.y=-sd*0.22; it.add(p);
          const cv=M(new THREE.BoxGeometry(0.15,0.21,0.008),cov,0.7); cv.position.set(sd*0.075,0,-0.008); cv.rotation.y=-sd*0.22; it.add(cv); });
      } else {
        it.add(M(new THREE.BoxGeometry(0.24,0.17,0.012),0x1b1d22,0.4));
        const sc=M(new THREE.BoxGeometry(0.22,0.15,0.004),0x7fb0d6,0.3); sc.position.z=0.008; it.add(sc);
      }
      it.scale.setScalar(1.25); _paxHand(j,it,0.14,-0.4,0.07,-0.5);   // inclinado hacia la cara
    }
  });
  else _paxArms(g,lap);   // 'lap' y 'sleep'
  if(posture==='sleep'){
    const hg=g.userData.headGroup, sk=mkStd(new THREE.Color(o.skin).multiplyScalar(0.93).getHex(),0.7,0);
    [-0.075,0.075].forEach(ex=>{ const l=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.045,0.03),sk); l.position.set(ex,0.022,0.188); hg.add(l); });   // ojos cerrados
    if(o.seed%2===0){ const pw=new THREE.Mesh(new THREE.TorusGeometry(0.13,0.055,6,14),mkStd(o.extraCol,0.95,0)); pw.position.set(0,1.52,-0.02); pw.rotation.x=Math.PI/2; g.add(pw); }   // almohada de viaje
  }
  if(o.headphones){
    const hg=g.userData.headGroup, hm=mkStd(o.seed%3?0x22252b:0xeeeeee,0.4,0.1);
    const band=new THREE.Mesh(new THREE.TorusGeometry(0.218,0.016,6,18,Math.PI),hm); band.position.set(0,0.03,0); hg.add(band);
    [-1,1].forEach(sd=>{ const cup=new THREE.Mesh(new THREE.CylinderGeometry(0.062,0.062,0.045,12),hm); cup.rotation.z=Math.PI/2; cup.position.set(sd*0.218,-0.01,0); hg.add(cup); });
  }
}
// Sentado: muslos hacia adelante y apenas hacia abajo, piernas casi verticales
function _paxSit(g,lean){
  g.children.forEach(c=>{
    if(!c.userData.isLeg) return;
    c.rotation.x=-Math.PI/2+0.3-lean; c.rotation.z=c.userData.side*0.05;
    const j=_joint(c); if(j) j.rotation.x=Math.PI/2-0.3-0.12;
  });
}
// Hornea mallas en una sola geometría con color por vértice
function _paxBake(meshes,pre){
  const pos=[],nor=[],col=[], v=new THREE.Vector3(), n=new THREE.Vector3(), nm=new THREE.Matrix3(), m=new THREE.Matrix4(), w=new THREE.Color(1,1,1);
  meshes.forEach(o=>{
    const mat=o.material; if(!mat||Array.isArray(mat)||(mat.transparent&&mat.opacity<0.6)) return;
    let g=o.geometry; if(!g||!g.attributes.position) return;
    if(g.index) g=g.toNonIndexed();
    m.multiplyMatrices(pre,o.matrixWorld); nm.getNormalMatrix(m);
    const P=g.attributes.position, N=g.attributes.normal, C=(mat.vertexColors&&g.attributes.color)?g.attributes.color:null, b=mat.color||w;
    for(let i=0;i<P.count;i++){
      v.fromBufferAttribute(P,i).applyMatrix4(m); pos.push(v.x,v.y,v.z);
      if(N){ n.fromBufferAttribute(N,i).applyMatrix3(nm).normalize(); nor.push(n.x,n.y,n.z); } else nor.push(0,1,0);
      if(C) col.push(C.getX(i)*b.r,C.getY(i)*b.g,C.getZ(i)*b.b); else col.push(b.r,b.g,b.b);
    }
    if(g!==o.geometry) g.dispose();
  });
  const out=new THREE.BufferGeometry();
  out.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  out.setAttribute('normal',new THREE.Float32BufferAttribute(nor,3));
  out.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
  out.computeBoundingSphere();
  return out;
}
function _paxDispose(root){
  root.traverse(o=>{ if(!o.isMesh) return; o.geometry.dispose(); [].concat(o.material).forEach(m=>{ if(m&&!(m.userData&&m.userData.vcShared)) m.dispose(); }); });
}
// Proporciones para que entren en asientos de 50 cm
const PAX_SCALE={adult:[0.78,0.95,0.9], kid:[0.64,0.68,0.66]};
function _paxProto(o,posture,kid){
  const g=buildCharacter({...o,noBag:true});
  _paxDress(g,o); _paxPosture(g,posture,o);
  const lean=-0.1, S=kid?PAX_SCALE.kid:PAX_SCALE.adult, hipY=CABIN.floorY+0.56;
  _paxSit(g,lean);
  const pivot=new THREE.Group(); pivot.position.set(0,hipY,0.05); pivot.rotation.x=lean;
  g.scale.set(S[0],S[1],S[2]); g.position.set(0,-0.85*S[1],0); pivot.add(g);
  pivot.updateMatrixWorld(true);
  const hg=g.userData.headGroup, headSet=new Set(); hg.traverse(x=>headSet.add(x));
  const body=[], head=[]; pivot.traverse(x=>{ if(x.isMesh) (headSet.has(x)?head:body).push(x); });
  const pv=hg.localToWorld(new THREE.Vector3(0,-0.17,-0.02));
  const proto={ opts:o, posture, kid, pivot:pv,
    bodyGeo:_paxBake(body,new THREE.Matrix4()),
    headGeo:_paxBake(head,new THREE.Matrix4().makeTranslation(-pv.x,-pv.y,-pv.z)), n:0 };
  _paxDispose(pivot);
  return proto;
}

// ─── FASE 140: LOS PASAJEROS USAN LOS PERSONAJES NUEVOS (CON ESQUELETO) ───
// Mismos modelos de Quaternius que el hall. Los sentados se "hornean" en su pose
// (piernas dobladas, brazos según la postura, objetos en las manos) y se dibujan
// por instancias, igual que antes: muchos pasajeros sin costo de animación.
// La cabeza queda aparte para sus movimientos suaves. Quienes caminan usan el
// modelo animado (caminar / quieto). Si los modelos no cargan, quedan los de antes.
const PAXG_MODELS=['M_Casual_2','M_Casual_Hoodie','M_Suit','W_Casual','W_Formal','W_Suit'];
const PAXG_HIP={y:0.5,z:-0.2};       // cadera respecto del piso de la cabina y del asiento
let _paxGL=null;                       // modelos cargados (los usan también quienes caminan)
function _getGlbRetry(m,tries=3){ return _getGlb(m).catch(e=>{ delete _glbCache[m]; if(tries<=1) throw e; return new Promise(r=>setTimeout(r,900)).then(()=>_getGlbRetry(m,tries-1)); }); }
function _paxGlbCol(model,rnd,older){
  const S=NPC_GLB_SLOTS[model], col={}, pick=a=>a[Math.floor(rnd()*a.length)];
  (S.top||[]).forEach(n=>col[n]=pick(NPC_GLB_TOPS)); (S.pants||[]).forEach(n=>col[n]=pick(NPC_GLB_PANTS));
  const sk=pick(SKINS); col.Skin=sk; col.Skin_Darker=sk;
  const hr=older?pick([0x8d8d8d,0xbdbdbd,0x6e6a66,0xa9a49c]):pick(HAIRS); col.Hair=hr; col.Hair_Brown=hr; col.Hair_Blond=hr;
  return col;
}
function _paxGlbRoot(gl,model,col,kid){
  const root=THREE.SkeletonUtils.clone(gl.scene), own={};
  root.traverse(o=>{ if(!o.isMesh) return;
    const fix=m=>{ if(col[m.name]==null) return m; if(!own[m.name]){ own[m.name]=m.clone(); own[m.name].color.set(col[m.name]); } return own[m.name]; };
    o.material=Array.isArray(o.material)?o.material.map(fix):fix(o.material); });
  const S=NPC_GLB_SLOTS[model]; root.updateMatrixWorld(true);
  const bb=new THREE.Box3().setFromObject(root), k=GLB_HEIGHT*(S.h||1)*(kid?0.66:1)/(bb.max.y-bb.min.y);
  root.scale.setScalar(k); root.position.y=-bb.min.y*k;
  const holder=new THREE.Group(); holder.add(root); holder.updateMatrixWorld(true);
  return { holder, root, own:Object.values(own) };
}
// Caja de la cabeza (respecto del hueso Head), medida en la pose de reposo
function _paxGlbHeadBox(holder,headBone){
  holder.updateMatrixWorld(true);
  const set=new Set(); headBone.traverse(o=>set.add(o));
  const hp=new THREE.Vector3(); headBone.getWorldPosition(hp);
  const box=new THREE.Box3(), v=new THREE.Vector3();
  holder.traverse(o=>{ if(!o.isSkinnedMesh) return;
    const P=o.geometry.attributes.position, SI=o.geometry.attributes.skinIndex, SW=o.geometry.attributes.skinWeight, B=o.skeleton.bones;
    for(let i=0;i<P.count;i++){ let bw=-1,bi=0; for(let k=0;k<4;k++){ const w=_attrC(SW,i,k); if(w>bw){bw=w;bi=_attrC(SI,i,k);} }
      if(set.has(B[bi])){ v.fromBufferAttribute(P,i).applyMatrix4(o.matrixWorld); box.expandByPoint(v); } } });
  box.min.sub(hp); box.max.sub(hp); return box;
}
function _attrC(A,i,k){ const v=k===0?A.getX(i):k===1?A.getY(i):k===2?A.getZ(i):A.getW(i);
  if(!A.normalized) return v; const a=A.array; return a instanceof Uint8Array?v/255:a instanceof Uint16Array?v/65535:v; }
const _pd=new THREE.Vector3();
function _paxGlbPose(G,posture){
  _glbSit(G);
  const arm=(sd,u,l)=>{ const out=sd==='L'?1:-1; _aimBone(G,'UpperArm'+sd,_pd.set(out*u[0],u[1],u[2])); _aimBone(G,'LowerArm'+sd,_pd.set(out*l[0],l[1],l[2])); };
  const LAP=[[0.1,-0.93,0.36],[-0.32,-0.32,0.89]], REST=[[0.2,-0.96,0.14],[0.05,-0.16,1]];
  const P={ lap:[LAP,LAP], sleep:[LAP,LAP], armrest:[REST,REST],
    crossed:[[[0.1,-0.86,0.45],[-0.95,0.1,0.3]],[[0.1,-0.86,0.45],[-0.95,0.16,0.26]]],
    phone:[LAP,[[0.12,-0.82,0.5],[-0.3,0.55,0.78]]],
    book:[[[0.14,-0.82,0.5],[-0.42,0.42,0.8]],[[0.14,-0.82,0.5],[-0.42,0.42,0.8]]] };
  P.tablet=P.book;
  const q=P[posture]||P.lap; arm('L',...q[0]); arm('R',...q[1]);
}
function _paxGlbProps(G,holder,posture,o,hb){
  holder.updateMatrixWorld(true);
  const M=(geo,col,r=0.6)=>new THREE.Mesh(geo,mkStd(col,r,0));
  const W=n=>{ const v=new THREE.Vector3(); G.root.getObjectByName(n).getWorldPosition(v); return v; };
  const hp=W('Head'), c=new THREE.Vector3().addVectors(hb.min,hb.max).multiplyScalar(0.5).add(hp);
  const hx=(hb.max.x-hb.min.x)/2, hy=(hb.max.y-hb.min.y)/2;
  const place=(m,wp,head)=>{ holder.add(m); m.position.copy(holder.worldToLocal(wp.clone())); if(head) m.traverse(x=>x.userData.paxHead=true); return m; };
  const face=c.clone().add(new THREE.Vector3(0,0,0.05));
  if(posture==='phone'){
    const w=W('WristR'), d=w.clone().sub(W('LowerArmR')).normalize(), ph=new THREE.Group();
    ph.add(M(new THREE.BoxGeometry(0.08,0.16,0.012),0x1b1d22,0.4));
    const sc=M(new THREE.BoxGeometry(0.068,0.14,0.004),0x6f9cc9,0.3); sc.position.z=0.008; ph.add(sc);
    place(ph,w.addScaledVector(d,0.07)); ph.lookAt(face);
  } else if(posture==='book'||posture==='tablet'){
    const m=W('WristL').add(W('WristR')).multiplyScalar(0.5), it=new THREE.Group();
    m.add(new THREE.Vector3(0,0.03,0.07));
    if(posture==='book'){
      const cov=[0x7a3b3b,0x2f5b52,0x3d4f63,0xc9a24a][o.seed%4];
      [-1,1].forEach(sd=>{ const pg=M(new THREE.BoxGeometry(0.15,0.21,0.016),0xf4efe2,0.9); pg.position.set(sd*0.075,0,0.004); pg.rotation.y=-sd*0.22; it.add(pg);
        const cv=M(new THREE.BoxGeometry(0.16,0.22,0.008),cov,0.7); cv.position.set(sd*0.08,0,-0.008); cv.rotation.y=-sd*0.22; it.add(cv); });
    } else {
      it.add(M(new THREE.BoxGeometry(0.26,0.18,0.012),0x1b1d22,0.4));
      const sc=M(new THREE.BoxGeometry(0.24,0.16,0.004),0x7fb0d6,0.3); sc.position.z=0.008; it.add(sc);
    }
    place(it,m); it.lookAt(face);
  }
  if(posture==='sleep'&&o.seed%2===0){                                 // almohada de viaje
    const pw=M(new THREE.TorusGeometry(hx*0.8,hx*0.28,6,14),o.extraCol,0.95); pw.rotation.x=Math.PI/2;
    place(pw,new THREE.Vector3(c.x,hp.y+hb.min.y+hx*0.1,c.z-0.02));
  }
  if(o.headphones){
    const hm=mkStd(o.seed%3?0x22252b:0xeeeeee,0.4,0.1);
    const r=hx*0.98, cy=hp.y+hb.max.y-r*1.02, cz=c.z-0.01;              // arco apoyado en la coronilla
    const band=new THREE.Mesh(new THREE.TorusGeometry(r,hx*0.08,6,18,Math.PI),hm);
    place(band,new THREE.Vector3(c.x,cy,cz),true);
    [-1,1].forEach(sd=>{ const cup=new THREE.Mesh(new THREE.CylinderGeometry(hx*0.3,hx*0.3,hx*0.22,12),hm); cup.rotation.z=Math.PI/2;
      place(cup,new THREE.Vector3(c.x+sd*r,cy-hx*0.05,cz),true); });
  }
}
// Hornea las mallas con esqueleto en la pose actual: cuerpo y cabeza (respecto de su pivote)
function _paxGlbBake(holder,headBone){
  holder.updateMatrixWorld(true);
  const headSet=new Set(); headBone.traverse(o=>headSet.add(o));
  const pv=new THREE.Vector3(); headBone.getWorldPosition(pv);
  const parts=[{pos:[],nor:[],col:[],idx:[],n:0},{pos:[],nor:[],col:[],idx:[],n:0}];   // 0 cuerpo · 1 cabeza
  const v=new THREE.Vector3(), nn=new THREE.Vector3(), M=new THREE.Matrix4(), T=new THREE.Matrix4(), nm=new THREE.Matrix3(), white=new THREE.Color(1,1,1);
  holder.traverse(o=>{
    if(!o.isMesh||!o.visible) return;
    const mat=Array.isArray(o.material)?o.material[0]:o.material, cl=(mat&&mat.color)||white;
    const geo=o.geometry, P=geo.attributes.position, N=geo.attributes.normal, cnt=P.count;
    const wp=new Float32Array(cnt*3), wn=new Float32Array(cnt*3), hd=new Uint8Array(cnt);
    if(o.isSkinnedMesh){
      const sk=o.skeleton, SI=geo.attributes.skinIndex, SW=geo.attributes.skinWeight;
      const bm=sk.bones.map((b,i)=>new THREE.Matrix4().multiplyMatrices(b.matrixWorld,sk.boneInverses[i]).elements);
      const hb=sk.bones.map(b=>headSet.has(b));
      const pre=new THREE.Matrix4().multiplyMatrices(o.matrixWorld,o.bindMatrixInverse), me=M.elements;
      for(let i=0;i<cnt;i++){
        me.fill(0); let bw=-1,best=0;
        for(let k=0;k<4;k++){ const w=_attrC(SW,i,k); if(!w) continue; const bi=_attrC(SI,i,k), e=bm[bi]; for(let q=0;q<16;q++) me[q]+=e[q]*w; if(w>bw){bw=w;best=bi;} }
        T.multiplyMatrices(pre,M).multiply(o.bindMatrix);
        v.fromBufferAttribute(P,i).applyMatrix4(T); wp[i*3]=v.x; wp[i*3+1]=v.y; wp[i*3+2]=v.z;
        nm.getNormalMatrix(T); nn.fromBufferAttribute(N,i).applyMatrix3(nm).normalize(); wn[i*3]=nn.x; wn[i*3+1]=nn.y; wn[i*3+2]=nn.z;
        hd[i]=hb[best]?1:0;
      }
    } else {
      const isH=o.userData.paxHead?1:0; nm.getNormalMatrix(o.matrixWorld);
      for(let i=0;i<cnt;i++){ v.fromBufferAttribute(P,i).applyMatrix4(o.matrixWorld); wp[i*3]=v.x; wp[i*3+1]=v.y; wp[i*3+2]=v.z;
        if(N) nn.fromBufferAttribute(N,i).applyMatrix3(nm).normalize(); else nn.set(0,1,0); wn[i*3]=nn.x; wn[i*3+1]=nn.y; wn[i*3+2]=nn.z; hd[i]=isH; }
    }
    const idx=geo.index?geo.index.array:null, nt=(idx?idx.length:cnt)/3, remap=[new Int32Array(cnt).fill(-1),new Int32Array(cnt).fill(-1)];
    for(let t=0;t<nt;t++){
      const a=idx?idx[t*3]:t*3, b=idx?idx[t*3+1]:t*3+1, cc=idx?idx[t*3+2]:t*3+2;
      const part=(hd[a]+hd[b]+hd[cc])>=2?1:0, Pt=parts[part], R=remap[part], ox=part?pv.x:0, oy=part?pv.y:0, oz=part?pv.z:0;
      for(const vi of [a,b,cc]){
        if(R[vi]<0){ R[vi]=Pt.n++; Pt.pos.push(wp[vi*3]-ox,wp[vi*3+1]-oy,wp[vi*3+2]-oz); Pt.nor.push(wn[vi*3],wn[vi*3+1],wn[vi*3+2]); Pt.col.push(cl.r,cl.g,cl.b); }
        Pt.idx.push(R[vi]);
      }
    }
  });
  const mk=Pt=>{ const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(Pt.pos,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(Pt.nor,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(Pt.col,3));
    g.setIndex(Pt.n>65535?new THREE.Uint32BufferAttribute(Pt.idx,1):new THREE.Uint16BufferAttribute(Pt.idx,1)); g.computeBoundingSphere(); return g; };
  return { bodyGeo:mk(parts[0]), headGeo:mk(parts[1]), pivot:pv.clone() };
}
function _paxGlbProto(o,posture,kid){
  const gl=_paxGL[o.glb.model], col={...o.glb.col};
  if(posture==='sleep'){ const e=new THREE.Color(col.Skin).multiplyScalar(0.8).getHex(); col.Eye=e; }   // ojos cerrados
  const {holder,root,own}=_paxGlbRoot(gl,o.glb.model,col,kid);
  const G={root,head:root.getObjectByName('Head')}; _glbCaptureRest(G);
  const hb=_paxGlbHeadBox(holder,G.head);
  _paxGlbPose(G,posture); holder.updateMatrixWorld(true);
  const a=new THREE.Vector3(), b=new THREE.Vector3(); G.bn.UpperLegL.getWorldPosition(a); G.bn.UpperLegR.getWorldPosition(b); a.add(b).multiplyScalar(0.5);
  holder.position.set(-a.x,CABIN.floorY+PAXG_HIP.y*(kid?0.86:1)-a.y,PAXG_HIP.z-a.z); holder.updateMatrixWorld(true);
  _paxGlbProps(G,holder,posture,o,hb);
  const B=_paxGlbBake(holder,G.head);
  holder.traverse(x=>{ if(x.isMesh&&!x.isSkinnedMesh){ x.geometry.dispose(); [].concat(x.material).forEach(m=>m.dispose()); } });
  own.forEach(m=>m.dispose());
  return { opts:o, posture, kid, pivot:B.pivot, bodyGeo:B.bodyGeo, headGeo:B.headGeo, n:0 };
}
// Opciones de un pasajero con modelo nuevo (y las de siempre, por si hiciera falta el muñeco)
function _paxGlbOpts(rnd,idx,kid){
  const o=_paxOpts(rnd,idx,kid);
  const model=kid?(o.female?'W_Casual':'M_Casual_2'):PAXG_MODELS[Math.floor(rnd()*PAXG_MODELS.length)];
  o.female=model[0]==='W'; o.glb={ model, col:_paxGlbCol(model,rnd,!kid&&rnd()<0.24) };
  return o;
}
function _paxGlbLoad(){
  if(!gltfLoader||!THREE.SkeletonUtils){ buildCabinPassengers(); return; }
  Promise.all(PAXG_MODELS.map(m=>_getGlbRetry(m).then(gl=>[m,gl])))
    .then(list=>{ _paxGL={}; list.forEach(([m,gl])=>_paxGL[m]=gl); buildCabinPassengers(); _arrpUpgrade(); })
    .catch(e=>{ console.warn('[F140] modelos de pasajeros',e); _paxGL=null; buildCabinPassengers(); });
}
// Persona que camina con el modelo animado (mismos colores que su versión sentada)
function _paxGlbWalker(g,o,i,kid){
  if(!_paxGL||!o.glb) return false;
  _attachGlbNPC(g,_paxGL[o.glb.model],o.glb.model,700+i,o.glb.col);
  if(!g.userData.glb) return false;
  g.scale.setScalar(kid?0.66:1);
  return true;
}

function buildCabinPassengers(){
  const rows=_cabinRowsZ(); if(rows.length<14) return;
  let seed=138; const rnd=()=>{ seed=(seed*16807)%2147483647; return (seed-1)/2147483646; };
  const lite=isMobile, occ=lite?(_paxGL?0.3:0.36):0.72;   // F140: los modelos nuevos pesan más
  // 1) Modelos: aspecto + postura
  const POST=['lap','phone','book','sleep','armrest','tablet','lap','phone','crossed','sleep','lap','book','armrest','phone','sleep','lap','tablet','crossed','lap','phone','sleep','armrest'];
  const nAdults=lite?10:22;
  const G=!!_paxGL, mkOpts=G?_paxGlbOpts:_paxOpts, mkProto=G?_paxGlbProto:_paxProto;   // FASE 140
  for(let i=0;i<nAdults;i++){ const o=mkOpts(rnd,i,false); o.headphones=POST[i]!=='phone'&&rnd()<0.28; PAX.protos.push(mkProto(o,POST[i],false)); }
  const kidPost=lite?['tablet']:['tablet','lap'];
  kidPost.forEach((p,i)=>{ const o=mkOpts(rnd,100+i,true); PAX.protos.push(mkProto(o,p,true)); });
  const adults=PAX.protos.filter(p=>!p.kid), kids=PAX.protos.filter(p=>p.kid);
  // 2) Asientos ocupados
  const seatAt={};
  rows.forEach((zr,ri)=>{ const row=ri+1;
    [-1,1].forEach(sd=>{ for(let k=0;k<3;k++){
      const col=sd<0?'CBA'[k]:'DEF'[k];
      if(_paxReserved(row,col)||rnd()>occ) continue;
      const s={row,col,k,sd,x:CABIN.x+sd*(CABIN.aisleHalf+CABIN.seatW*(k+0.5)),z:zr,hidden:false};
      PAX.slots.push(s); seatAt[row+col]=s;
    }});
  });
  // 3) Un modelo por asiento, distinto del vecino y del de adelante
  const prevOf=s=>[seatAt[s.row+(s.sd<0?'CBA':'DEF')[s.k-1]], seatAt[(s.row-1)+s.col]];
  let kidsLeft=kids.length?(lite?1:3):0;
  PAX.slots.forEach(s=>{
    const near=prevOf(s).filter(Boolean).map(x=>x.proto);
    const adultNext=near[0]&&!near[0].kid;
    let p=null;
    if(kidsLeft>0&&s.k>0&&adultNext&&s.row>3&&rnd()<0.25){ p=kids[Math.floor(rnd()*kids.length)]; kidsLeft--; }
    for(let tries=0;!p||(near.includes(p)&&tries<6);tries++) p=adults[Math.floor(rnd()*adults.length)];
    s.proto=p; s.i=p.n++;
  });
  // 4) Cómo se mueve cada cabeza
  PAX.slots.forEach(s=>{
    const P=s.proto.posture, h={yaw:0,pitch:0,roll:0,ph:rnd()*Math.PI*2,dir:0,type:'idle'};
    if(P==='phone'||P==='book'||P==='tablet'){ h.type='read'; h.pitch=0.34; }
    else if(P==='sleep'){ h.type='sleep'; h.pitch=0.14; h.roll=(rnd()<0.5?-1:1)*0.24; }
    else {
      const side=s.sd<0?'CBA':'DEF', inN=seatAt[s.row+side[s.k+1]], outN=seatAt[s.row+side[s.k-1]];
      if(s.k===2&&rnd()<0.6){ h.type='window'; h.dir=s.sd; }
      else if((inN||outN)&&rnd()<0.4){ h.type='chat'; h.dir=inN?s.sd:-s.sd; }
    }
    s.head=h;
  });
  // 5) Quienes embarcan: filas 2 a 12 (adelante de tu asiento), sin chicos
  const cand=PAX.slots.filter(s=>s.row>=2&&s.row<=12&&!s.proto.kid);
  const nBoard=Math.min(cand.length,lite?4:8);
  for(let i=0;i<nBoard;i++){ const s=cand[Math.floor((i+0.5)*cand.length/nBoard)]; s.hidden=true; s.board=true; PAX.boardSlots.push(s); }
  PAX.boardSlots.sort((a,b)=>a.row-b.row);   // primero los de adelante
  // 6) Instancias
  PAX.group=new THREE.Group(); PAX.group.name='cabinPassengers'; PAX.group.visible=false; scene.add(PAX.group);
  PAX.protos.forEach(p=>{
    if(!p.n){ p.bodyGeo.dispose(); p.headGeo.dispose(); return; }
    const mk=geo=>{ const im=new THREE.InstancedMesh(geo,_paxMat(),p.n); im.frustumCulled=false; im.castShadow=false; im.receiveShadow=false; PAX.group.add(im); return im; };
    p.body=mk(p.bodyGeo); p.head=mk(p.headGeo);
  });
  PAX.slots.forEach(s=>_paxPlace(s));
  PAX.protos.forEach(p=>{ if(p.body){ p.body.instanceMatrix.needsUpdate=true; p.head.instanceMatrix.needsUpdate=true; } });
  // 7) Personas que embarcan (armadas de antemano: sin tirones al aparecer)
  PAX.boardSlots.forEach((s,i)=>PAX.walkers.push(_paxWalker(s,i)));
}
function _paxPlace(s){
  const p=s.proto;
  if(s.hidden){ p.body.setMatrixAt(s.i,_paxZero); p.head.setMatrixAt(s.i,_paxZero); return; }
  p.body.setMatrixAt(s.i,_paxM.makeTranslation(s.x,0,s.z));
  _paxHeadMatrix(s,0);
}
function _paxHeadMatrix(s,t){
  const h=s.head, ph=h.ph, a=calmMode?0.5:1;
  let yaw=h.yaw, pitch=h.pitch, roll=h.roll;
  if(h.type==='read'){ pitch+=0.03*Math.sin(t*0.5+ph)*a; yaw+=0.05*Math.sin(t*0.19+ph)*a; }
  else if(h.type==='sleep'){ pitch+=0.05*(0.5+0.5*Math.sin(t*0.33+ph))*a; roll+=0.02*Math.sin(t*0.15+ph)*a; }
  else if(h.type==='window'){ const w=_paxSmooth(Math.max(0,Math.sin(t*0.085+ph))); yaw+=h.dir*0.75*w; pitch+=0.02*Math.sin(t*0.3+ph)*a; }
  else if(h.type==='chat'){ const w=_paxSmooth(Math.max(0,Math.sin(t*0.12+ph))); yaw+=h.dir*0.42*w; pitch+=0.03*w*Math.sin(t*0.9+ph)*a; }
  else { yaw+=0.07*Math.sin(t*0.11+ph)*a; pitch+=0.025*Math.sin(t*0.27+ph*1.7)*a; }
  _paxE.set(pitch,yaw,roll,'YXZ'); _paxQ.setFromEuler(_paxE);
  const pv=s.proto.pivot; _paxP.set(s.x+pv.x,pv.y,s.z+pv.z);
  s.proto.head.setMatrixAt(s.i,_paxM.compose(_paxP,_paxQ,_paxOne));
}

// ── Embarque: manga → puerta → pasillo → asiento ──
function _paxCarry(g,kind,i){   // 0: valija con rueditas · 1: mochila · 2: sólo el bolso
  if(kind===0){
    const bag=new THREE.Group(), col=[0x2f4a5e,0x7a3b3b,0x3b3a3a,0x8a8f96][i%4];
    const body=new THREE.Mesh(new THREE.BoxGeometry(0.36,0.5,0.22),mkStd(col,0.5,0.05)); body.position.y=0.31; bag.add(body);
    [-0.12,0.12].forEach(x=>{ const w=new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,0.03,8),mkStd(0x111111,0.5,0)); w.rotation.z=Math.PI/2; w.position.set(x,0.03,-0.08); bag.add(w); });
    const hd=new THREE.Mesh(new THREE.BoxGeometry(0.02,0.42,0.02),mkStd(0x9aa0a6,0.3,0.6)); hd.position.set(0,0.75,-0.08); bag.add(hd);
    bag.position.set(-0.36,0,-0.42); bag.rotation.x=0.42; bag.userData.keep=true; g.add(bag);
    g.children.forEach(c=>{ if(c.userData.isArm&&c.userData.side<0){ c.userData.isArm=false; c.rotation.x=0.3; c.rotation.z=-0.08; } });   // la mano derecha tira de la valija
  } else if(kind===1){
    const col=[0x3d4f63,0x6b5544,0x2f5b52][i%3];
    const bp=new THREE.Mesh(new THREE.BoxGeometry(0.32,0.42,0.16),mkStd(col,0.8,0)); bp.position.set(0,1.18,-0.22); bp.userData.keep=true; g.add(bp);
  }
}
function _paxWalker(s,i){
  const o=s.proto.opts, g=buildCharacter({...o});
  _paxDress(g,o);
  _paxCarry(g,i%3,i);
  g.scale.set(PAX_SCALE.adult[0],PAX_SCALE.adult[1],PAX_SCALE.adult[2]);
  g.visible=false; scene.add(g);
  if(_paxGlbWalker(g,o,i,false)) g.userData.glbPose=(G)=>{ if(g.userData.sitK>0.5) _glbSit(G); };   // FASE 140
  const P=[[0,-22.3],[0,-24.6],[-4.3,-24.6],[-4.3,-33.6],[-2.72,-33.6],[-1.3,-33.6],[-0.15,-34.3],[0,-35.0],[0,s.z+0.42]];
  return { g, s, path:P.map(([x,z])=>new THREE.Vector2(x,z)), seg:0, ph:0, state:'idle', t:0, active:false };
}
function _paxFinish(w){
  if(w.state==='seated') return;
  w.state='seated'; w.active=false; w.g.visible=false;
  w.s.hidden=false; _paxPlace(w.s);
  w.s.proto.body.instanceMatrix.needsUpdate=true; w.s.proto.head.instanceMatrix.needsUpdate=true;
}
// Al empezar el vuelo (o si ya cruzaste la puerta): todos en su asiento
function _paxSeatAll(){
  PAX.closed=true;
  PAX.walkers.forEach(w=>_paxFinish(w));
}
function _paxUpdateBoarding(delta){
  if(!PAX.walkers.length) return;
  const cam=camera.position;
  if(!PAX.closed){
    const zid=(ZONE_DATA[currentZoneIndex]||{}).id;
    if(_flight){ _paxSeatAll(); return; }
    if(!PAX.started&&(zid==='lounge'||zid==='boarding')&&cam.z>GATE.z) PAX.started=true;
    if(cam.z<GATE.z-0.6){
      // Ya pasaste la puerta A7: los que no llegaron a salir ya están a bordo
      PAX.closed=true;
      PAX.walkers.forEach(w=>{ if(w.state==='idle') _paxFinish(w); });
    } else if(PAX.started&&PAX.spawned<PAX.walkers.length&&!isPaused){
      PAX.spawnT-=delta;
      const walking=PAX.walkers.filter(w=>w.active).length;
      if(PAX.spawnT<=0&&walking<3){
        const w=PAX.walkers[PAX.spawned++]; w.state='walk'; w.active=true; w.seg=0;
        w.g.position.set(w.path[0].x,0.09,w.path[0].y); w.g.rotation.y=Math.PI; w.g.visible=true;
        PAX.spawnT=calmMode?9:6.5;
      }
    }
  }
  if(isPaused) return;
  PAX.walkers.forEach(w=>{ if(w.active) _paxStep(w,delta); });
}
function _paxStep(w,delta){
  const g=w.g, cam=camera.position, s=w.s;
  if(w.state==='walk'){
    const tgt=w.path[w.seg+1];
    const dx=tgt.x-g.position.x, dz=tgt.y-g.position.z, d=Math.hypot(dx,dz);
    const hx=dx/(d||1), hz=dz/(d||1);
    // Si venís atrás, apura el paso; si estás adelante en el camino, espera
    const px=cam.x-g.position.x, pz=cam.z-g.position.z, along=px*hx+pz*hz, lat=Math.abs(px*hz-pz*hx), pd=Math.hypot(px,pz);
    let spd=calmMode?0.85:1.05;
    if(along<0&&pd<2.6) spd=1.9;
    if(along>0&&along<1.3&&lat<0.7) spd=0;
    const step=Math.min(d,spd*delta);
    g.position.x+=hx*step; g.position.z+=hz*step;
    g.position.y=g.position.z<-34.2?CABIN.floorY:0.09;   // piso de la manga / de la cabina
    if(d>0.02) g.rotation.y=_lerpAngle(g.rotation.y,Math.atan2(hx,hz),Math.min(1,delta*6));
    if(step>0){ w.ph+=step*4.2; _walkPose(g,w.ph,1); } else _relaxPose(g,0.85);
    if(d-step<0.02){ w.seg++; if(w.seg>=w.path.length-1){ w.state='turn'; w.t=0; } }
  } else if(w.state==='turn'){        // gira hacia su fila
    w.t+=delta; _relaxPose(g,0.8);
    g.rotation.y=_lerpAngle(g.rotation.y,s.sd*Math.PI/2,Math.min(1,delta*5));
    if(w.t>0.6){ w.state='enter'; w.t=0; w.x0=g.position.x; }
  } else if(w.state==='enter'){       // entra a la fila y se sienta
    w.t+=delta; const k=Math.min(1,w.t/1.1);
    g.position.x=w.x0+(s.x-w.x0)*_paxSmooth(k)*0.85;
    g.position.z=s.z+0.42-0.3*_paxSmooth(k);
    g.userData.sitK=k;
    if(k<0.6){ w.ph+=delta*4; _walkPose(g,w.ph,0.6); } else { g.rotation.y=_lerpAngle(g.rotation.y,0,Math.min(1,delta*6)); g.position.y=CABIN.floorY-0.25*_paxSmooth((k-0.6)/0.4); }
    if(k>=1) _paxFinish(w);
  }
}
// No se atraviesa a quien camina por la manga o el pasillo
function _paxCollide(pos){
  if(_flight||_autoWalk) return;
  for(const w of PAX.walkers){
    if(!w.active||w.state==='seated') continue;
    const dx=pos.x-w.g.position.x, dz=pos.z-w.g.position.z, d=Math.hypot(dx,dz)||0.001, R=0.42;
    if(d<R){ pos.x=w.g.position.x+dx/d*R; pos.z=w.g.position.z+dz/d*R; }
  }
}
function updateCabinPassengers(delta,t){
  if(!PAX.group) return;
  _paxUpdateBoarding(delta);
  const near=camera.position.z<-19;
  PAX.group.visible=near;
  if(!near) return;
  const dirty=new Set();
  for(const s of PAX.slots){ if(s.hidden) continue; _paxHeadMatrix(s,t); dirty.add(s.proto); }
  dirty.forEach(p=>{ p.head.instanceMatrix.needsUpdate=true; });
}

// ── Secuenciador: reproduce clips, esperas y acciones en orden ──
function _runCabinSeq(items){
  _cabinSeq={items,i:0,state:'idle',wait:0};
}
function _seqJump(label){
  if(!_cabinSeq) return;
  const k=_cabinSeq.items.findIndex(it=>it.label===label);
  if(k>=0&&k>_cabinSeq.i){ stopSpeech(); _cabinSeq.i=k; _cabinSeq.state='idle'; _cabinSeq.wait=0; }
}
function updateCabinSeq(delta){
  const s=_cabinSeq; if(!s||isPaused) return;
  // Respirando: el anuncio en curso se repite al volver
  if(_breathOpen()){ if(s.state==='playing') s.state='idle'; return; }
  if(s.wait>0){ s.wait-=delta; return; }
  if(s.state==='playing'){
    if(isSpeaking) return;
    s.state='idle'; s.i++; s.wait=0.9;            // respiro entre anuncios
    return;
  }
  if(s.i>=s.items.length){ _cabinSeq=null; return; }
  const it=s.items[s.i];
  if(it.skipIf&&it.skipIf()){ s.i++; return; }
  if(it.cap) _flightCaption(it.cap);
  if(it.tag) _flightTag(it.tag[0],it.tag[1]);   // FASE 80
  if(it.f) it.f();
  if(it.a){
    if(isSpeaking) return;                         // espera a que termine otra voz (p. ej. la del doctor)
    _playSrc(it.a,null); s.state='playing'; return;
  }
  s.i++; if(it.w) s.wait=it.w;
}

// ── Bienvenida a bordo al entrar a la cabina ──
function cabinBoardingWelcome(){
  if(_flight) return;
  _runCabinSeq([
    {a:CREW_DIR+'TC01-bienvenida-a-bordo.mp3'},
    {a:CREW_DIR+'TC02-equipaje.mp3'},
    {f:()=>{ if(!_flight) showToast('💺 Tu asiento es el 14C: fila 14, del lado del pasillo.'); }}
  ]);
}

// ── Inicio del vuelo ──
function startFlight(){
  if(_flight||!_seat14C) return;
  _paxSeatAll();   // FASE 138: durante el vuelo, todos sentados
  stopSpeech(); releaseMovementKeys();
  _autoWalk=null;
  // Asomado apenas al pasillo: así se ve adelante (y a la azafata) por sobre el respaldo
  _seatNow=_seatPos(_flightPrefs.seat);   // FASE 80: el asiento elegido
  const _aisle=_seatNow.col==='C';
  _flight={ seat:new THREE.Vector3(_seatNow.x+(_aisle?0.21:0.12),CABIN.floorY+1.2,_seatNow.z+(_aisle?0.05:-0.1)),
            shake:0, shakeTarget:0, bump:0, tilt:0, tiltTarget:0, skyTarget:0, t:0 };
  const fhf=document.querySelector('#flight-hud .fh-flight'); if(fhf) fhf.textContent='✈ Vuelo 3421 · Madrid · '+_seatNow.id;
  _syncFlightToggles();
  _crewWalkers(false); _setWindowView('ground');
  if(cabinSky&&cabinSky.shades) cabinSky.shades.visible=false; // persianas arriba, como pide la tripulación
  // Mirando hacia adelante (la nariz está hacia +Z)
  camera.rotation.order='YXZ';
  // En pantallas angostas (celular vertical) se gira un poco más hacia el pasillo
  const yaw=_seatNow.col==='A'?Math.PI-(camera.aspect<1?0.9:0.75):Math.PI+(camera.aspect<1?0.42:0.18);   // ventanilla: mira hacia afuera
  if(isMobile){ mobileYaw=yaw; mobilePitch=-0.04; } else camera.rotation.set(-0.04,yaw,0);
  camera.position.copy(_flight.seat);
  document.getElementById('flight-hud').classList.remove('hidden');
  document.body.classList.add('in-flight'); document.body.classList.toggle('is-touch',!!isMobile);
  _flightAudio(true);
  _engineSet(0.05,300,1.5);
  _skyMul=0;
  _beltSign(true,false);
  logInteraction('vuelo','inicio');
  const T=CREW_DIR, C=CAPT_DIR;
  _runCabinSeq([
    {cap:['💺','Asiento '+_seatNow.id,'Abrochate el cinturón. El avión todavía está en la puerta.','a','Para vos: cartel de cinturón encendido → abrochado'],f:()=>_beltSign(true,true),w:2.5},
    {f:()=>_attendantDemo(true)},
    // Mientras la tripulación muestra la seguridad, el avión carretea despacio hacia la pista
    {cap:['👋','Demostración de seguridad','Miremos juntos las indicaciones de la tripulación.'],f:()=>{ _flight.skyTarget=0.12; _engineSet(0.07,340,4); },a:T+'TC03-seguridad-intro.mp3'},
    {cap:['🔒','Cinturón','Hebilla adentro hasta escuchar el clic. Bajo, sobre la cadera.'],a:T+'TC04-seguridad-cinturon.mp3'},
    {cap:['🚪','Salidas de emergencia','Dos adelante, cuatro sobre las alas, dos atrás. Las luces del piso te guían.'],a:T+'TC05-seguridad-salidas.mp3'},
    {cap:['😷','Máscaras de oxígeno','Caen solas del panel de arriba. Primero la tuya y respirá normal.'],a:T+'TC06-seguridad-oxigeno.mp3'},
    {cap:['🦺','Chaleco salvavidas','Está debajo del asiento. Se infla recién al salir del avión.'],a:T+'TC07-seguridad-chaleco.mp3'},
    {cap:['📄','Tarjeta de seguridad','En el bolsillo del asiento de adelante.'],a:T+'TC08-seguridad-tarjeta.mp3'},
    {cap:['📱','Modo avión','Respaldo derecho, mesita cerrada. No se fuma a bordo.'],a:T+'TC09-seguridad-electronicos.mp3'},
    {f:()=>_attendantDemo(false),w:1},
    {cap:['🛞','Rodaje hacia la pista','El avión avanza despacio por las calles de rodaje del aeropuerto. Puede frenar, girar y esperar su turno.','n','Normal: frenadas suaves y giros lentos'],w:4},
    {cap:['🎙️','El comandante','Bienvenida, tiempo de vuelo y clima en la ruta.'],a:C+'CM01-antes-del-despegue.mp3'},
    {cap:['🔊','Ruidos normales','Motores fuertes, un golpe al guardar las ruedas, menos potencia al subir: todo normal.','n','Si hay que hacer algo, la tripulación lo dice en voz clara'],a:C+'CM02-ruidos-normales.mp3'},
    {cap:['🛫','En la cabecera de la pista','La tripulación se sienta y las luces bajan, como en todo despegue.'],
     f:()=>{ _cabinDim(true); _flight.skyTarget=0; _engineSet(0.06,320,2); },a:C+'CM03-tripulacion-despegue.mp3'},
    // Carrera de despegue
    {cap:['🛫','Carrera de despegue','Vas a sentir el empuje en la espalda. Si querés, tocá 🌬️ y respiramos juntos.','n','Normal: ruido fuerte y empuje en la espalda'],
     f:()=>{ _engineSet(0.17,950,4); _flight.shakeTarget=_fl(0.0015,0.005,0.006); _flight.skyTarget=_fl(2.2,3.2,3.2); },w:7},
    {cap:['🛫','Despegando','Las ruedas dejan la pista. Inhalá en 4… soltá el aire en 6.','n','Normal: un pequeño vacío en el estómago'],
     f:()=>{ _flight.tiltTarget=_fl(0.05,0.1,0.11); _flight.shakeTarget=_fl(0.001,0.003,0.004); },w:4},
    {cap:['⬇️','Un golpe debajo del piso','Es el tren de aterrizaje que se guarda.','n','Normal: se oye y se siente, y es esperado'],f:()=>{ _thump(0.5); _flight.skyTarget=1.2; },w:3},
    {cap:['☁️','Atravesando las nubes','Afuera se ve todo blanco un momento. Es normal.'],f:()=>_setWindowView('fog'),w:6},
    {cap:['⬆️','Sobre las nubes','La potencia baja un poco: es lo previsto.'],
     f:()=>{ _setWindowView('sky'); _flight.skyTarget=1; _engineSet(0.11,650,5); },w:7,tag:['n','Normal: menos ruido = menos potencia, planificado']},
    {f:()=>{ _flight.tiltTarget=0; _flight.shakeTarget=0.0006; _engineSet(0.075,480,6); _cabinDim(false); },w:3},
    // Crucero
    {label:'cruise',cap:['☁️','En crucero','Diez mil metros. El vuelo avanza tranquilo.'],a:C+'CM04-en-crucero.mp3'},
    {cap:['💺','Cinturón apagado','Podés aflojarte. Igual conviene llevarlo puesto sentado.'],f:()=>_beltSign(false,true),w:2.5},
    {cap:['🥤','Servicio a bordo','Bebidas y algo para comer. Podés llamar con el botón de asistencia. Tomar algo ayuda a mantenerse hidratado.'],f:()=>_startService(),a:T+'TC10-servicio.mp3'},
    {w:14},
    // Turbulencia leve (se omite en Modo Calma)
    {skipIf:()=>_flightPrefs.level===0,cap:['〰️','Un poco de movimiento','Como pozos en el camino: incómodo, y el avión está preparado para esto.','a','Para vos: cartel encendido → cinturón abrochado y quedate sentado'],f:()=>{ _beltSign(true,true); if(_svc) _svc.phase='back'; },a:C+'CM05-turbulencia.mp3'},
    {skipIf:()=>_flightPrefs.level===0,f:()=>{ _flight.shakeTarget=_fl(0,0.014,0.017); },w:6},
    {skipIf:()=>_flightPrefs.level===0,a:T+'TC11-turbulencia.mp3'},
    {skipIf:()=>_flightPrefs.level<2,cap:['〰️','Sigue un poco movido','Dura un rato más y pasa. Soltá el aire despacio; el avión sigue su ruta normal.','n','Normal: subidas y bajadas de pocos metros'],w:6},
    {skipIf:()=>_flightPrefs.level===0,f:()=>{ _flight.shakeTarget=0.0006; _beltSign(false,true); },w:3},
    // Descenso
    {cap:['🛬','Descenso','Faltan unos minutos para llegar a Madrid.'],
     f:()=>{ _stopService(); _beltSign(true,true); _flight.tiltTarget=-0.035; _engineSet(0.06,420,5); },a:C+'CM06-inicio-descenso.mp3',tag:['n','Normal: oídos tapados → tragá, bostezá o masticá']},
    {a:T+'TC12-descenso.mp3'},
    {w:3},
    {skipIf:()=>_flightPrefs.level<2,cap:['☁️','Aire movido al bajar','Al atravesar nubes en el descenso es habitual que se mueva un poco.','n','Normal: el cinturón ya está abrochado'],f:()=>{ _flight.shakeTarget=0.008; },w:5},
    {skipIf:()=>_flightPrefs.level<2,f:()=>{ _flight.shakeTarget=0.0006; },w:1},
    // Aproximación y aterrizaje
    {label:'landing',cap:['🛬','Aproximación','Atravesamos las nubes. Las luces bajan para aterrizar.'],
     f:()=>{ _cabinDim(true); _setWindowView('fog'); _flight.skyTarget=1.2; _flight.tiltTarget=0.02; _engineSet(0.07,450,3); _flight.shakeTarget=_fl(0.001,0.002,0.003); },w:5,tag:['n','Normal: zumbidos de flaps y el golpe del tren al bajar']},
    {cap:['🛬','Aterrizando','Ya se ve la pista. Falta muy poco.'],f:()=>{ _setWindowView('ground'); _flight.skyTarget=3.2; },w:4},
    {cap:['🛬','Toque en la pista','Puede ser suave o firme. Después, un rugido y un empuje hacia adelante: es para frenar.','n','Normal: reversores y frenos'],f:()=>{ _thump(1); _flight.bump=_fl(0.008,0.025,0.03); _flight.tiltTarget=0; _engineSet(0.15,820,0.8); _flight.skyTarget=0.8; },w:4},
    {f:()=>{ _engineSet(0.045,300,4); _flight.skyTarget=0.12; _flight.shakeTarget=0.001; },w:2},
    {cap:['🏁','¡Llegaste a Madrid!','Nuestro vuelo ha llegado a su fin.'],f:()=>_cabinDim(false),a:C+'CM07-fin-del-vuelo.mp3'},
    {a:T+'TC13-aterrizaje.mp3'},
    {cap:['🏁','En la puerta','El avión se detuvo. Ya podés desabrocharte.'],
     f:()=>{ _flight.skyTarget=0; _flight.shakeTarget=0; _engineSet(0,300,6); _beltSign(false,true); },a:C+'CM08-puertas.mp3',tag:['a','Para vos: esperá a que se apague el cartel de cinturón']},
    {a:T+'TC14-despedida.mp3'},
    {f:()=>endFlight(true)}
  ]);
}
// "Ir al aterrizaje": salta lo que falte (ya en crucero, sin despegue brusco)
function skipToLanding(){
  if(!_flight) return;
  _attendantDemo(false); _stopService();
  _flight.tiltTarget=0; _flight.shakeTarget=0.0006; _engineSet(0.07,480,1.5);
  _setWindowView('sky'); _flight.skyTarget=1; _skyMul=1; _cabinDim(false); _beltSign(true,true);
  _seqJump('landing');
}
function endFlight(completed){
  if(!_flight) return;
  if(!completed) stopSpeech();
  _cabinSeq=null;
  _applyTilt(-_flight.tilt);
  const seatZ=_flight.seat.z;
  _flight=null; _skyMul=0;
  _attendantDemo(false); _stopService(); _crewWalkers(true);
  _setWindowView('ground'); _cabinDimTarget=1; _beltSign(false,false);
  if(cabinSky&&cabinSky.shades) cabinSky.shades.visible=true;
  _engineSet(0,300,completed?1:0.6);
  _flightAudio(false);
  document.getElementById('flight-hud').classList.add('hidden');
  document.body.classList.remove('in-flight');
  // De pie en el pasillo, mirando hacia la salida trasera
  camera.position.set(CABIN.x,PLAYER_HEIGHT,seatZ);
  camera.rotation.order='YXZ';
  if(isMobile){ mobileYaw=0; mobilePitch=0; } else camera.rotation.set(0,0,0);
  if(_breathOpen()) closeBreathing();
  if(completed){
    logInteraction('vuelo','completo');
    deplaneToArrivals();          // FASE 48: fundido y desembarco en Madrid
  } else showToast('💺 Te levantaste. Podés volver a sentarte cuando quieras (en la fila 14).');
}

// La azafata se ubica en el pasillo, frente a los pasajeros, para la demostración
function _attendantDemo(on){
  const a=npcs.find(n=>n.userData.role==='attendant'&&n.userData.isStaff);
  if(!a||!_seat14C) return;
  if(on){
    if(!a.userData._home) a.userData._home={x:a.position.x,z:a.position.z,r:a.rotation.y,b:a.userData.baseRotY};
    a.position.set(CABIN.x,0,(_seatNow||_seat14C).z+2.6);
    a.rotation.y=Math.PI; a.userData.baseRotY=Math.PI;       // mirando a la cola (a los pasajeros)
  } else if(a.userData._home){
    const h=a.userData._home; a.position.set(h.x,0,h.z); a.rotation.y=h.r; a.userData.baseRotY=h.b;
  }
}

// FASE 80: etiqueta que distingue lo normal (✓) de lo que te pide algo (👂)
function _flightTag(kind,tag){
  const el=document.querySelector('#flight-hud .fh-tag'); if(!el) return;
  if(!tag){ el.classList.add('hidden'); return; }
  el.classList.remove('hidden'); el.classList.toggle('fh-tag-a',kind==='a');
  el.textContent=(kind==='a'?'👂 ':'✓ ')+tag;
}
// Cartel del vuelo (icono + título + texto corto)
function _flightCaption([ico,title,text,kind,tag]){
  const hud=document.getElementById('flight-hud'); if(!hud) return;
  _flightTag(kind,tag);   // FASE 80
  hud.querySelector('.fh-ico').textContent=ico;
  hud.querySelector('.fh-title').textContent=title;
  hud.querySelector('.fh-text').textContent=text;
  hud.classList.remove('fh-swap'); void hud.offsetWidth; hud.classList.add('fh-swap');
}

// Cámara en el asiento: vibración suave, golpe del aterrizaje e inclinación al subir
function _applyTilt(d){
  if(!d) return;
  if(isMobile) mobilePitch=Math.max(-0.5,Math.min(0.5,mobilePitch+d));
  else { camera.rotation.order='YXZ'; camera.rotation.x+=d; }
}
function updateFlight(delta,t){
  if(!_flight||isPaused) return;
  const f=_flight;
  f.t+=delta;
  f.shake+=(f.shakeTarget-f.shake)*Math.min(1,delta*1.5);
  f.bump*=Math.pow(0.02,delta);
  _skyMul+=(f.skyTarget-_skyMul)*Math.min(1,delta*0.6);
  const mot=_flightPrefs.motion;                       // FASE 80: sin movimiento simulado si se apagó
  const tt=mot?f.tiltTarget:0;
  const k=Math.min(1,delta*(tt>f.tilt?0.35:0.5));
  const nt=f.tilt+(tt-f.tilt)*k; _applyTilt(nt-f.tilt); f.tilt=nt;
  const a=mot?f.shake:0, b=mot?f.bump:0;
  camera.position.set(
    f.seat.x+(Math.sin(t*23.1)*0.6+Math.sin(t*37.7)*0.4)*a,
    f.seat.y+(Math.sin(t*29.3)*0.5+Math.sin(t*17.9)*0.5)*a*1.4+Math.sin(t*40)*b,
    f.seat.z);
  velocity.set(0,0,0);
}

// ── Sonido de motores (Web Audio): ruido grave filtrado + zumbido ──
function _engineSet(level,freq,ramp){
  if(!audioCtx||!ambientMaster){ return; }
  if(_flight){ if(level>0){ _flight.engLevel=level; _flight.engFreq=freq; } if(!_flightPrefs.engine) level=0; }   // FASE 80
  if(_eng&&_eng.g.context!==audioCtx) _eng=null;
  if(!_eng){
    if(level<=0) return;
    const len=audioCtx.sampleRate*4, buf=audioCtx.createBuffer(1,len,audioCtx.sampleRate), d=buf.getChannelData(0);
    let last=0; for(let i=0;i<len;i++){ last=(last+0.02*(Math.random()*2-1))/1.02; d[i]=last*3.2; } // ruido marrón
    const src=audioCtx.createBufferSource(); src.buffer=buf; src.loop=true;
    const lp=audioCtx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=300; lp.Q.value=0.6;
    const hum=audioCtx.createOscillator(); hum.type='sine'; hum.frequency.value=96;
    const hg=audioCtx.createGain(); hg.gain.value=0.12;
    const g=audioCtx.createGain(); g.gain.value=0;
    src.connect(lp); lp.connect(g); hum.connect(hg); hg.connect(g); g.connect(ambientMaster);
    src.start(); hum.start();
    _eng={src,lp,hum,g};
  }
  const now=audioCtx.currentTime, r=ramp||2;
  _eng.g.gain.cancelScheduledValues(now); _eng.g.gain.setValueAtTime(_eng.g.gain.value,now);
  _eng.g.gain.linearRampToValueAtTime(level,now+r);
  _eng.lp.frequency.cancelScheduledValues(now); _eng.lp.frequency.setValueAtTime(_eng.lp.frequency.value,now);
  _eng.lp.frequency.linearRampToValueAtTime(freq,now+r);
  _eng.hum.frequency.linearRampToValueAtTime(70+freq*0.06,now+r);
  if(level<=0){
    const e=_eng; _eng=null;
    setTimeout(()=>{ try{ e.src.stop(); e.hum.stop(); e.g.disconnect(); }catch(err){} },r*1000+200);
  }
}
// Golpe grave (tren de aterrizaje que se guarda / ruedas tocando la pista)
function _thump(strength){
  if(!audioEnabled||!audioCtx||!ambientMaster) return;
  const t=audioCtx.currentTime, o=audioCtx.createOscillator(), g=audioCtx.createGain();
  o.type='sine'; o.frequency.setValueAtTime(70,t); o.frequency.exponentialRampToValueAtTime(38,t+0.5);
  g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(0.35*strength,t+0.03); g.gain.exponentialRampToValueAtTime(0.0001,t+0.7);
  o.connect(g); g.connect(ambientMaster); o.start(t); o.stop(t+0.8);
}
// En vuelo se apaga el murmullo del hall y baja la música
function _flightAudio(on){
  if(!audioCtx||!hallGainNode||!musicGainNode) return;
  if(!on){ applyCalmAudioGains(); return; }
  const now=audioCtx.currentTime;
  [[hallGainNode,0],[musicGainNode,AMBIENT_MUSIC_BASE*0.35]].forEach(([n,v])=>{
    n.gain.cancelScheduledValues(now); n.gain.setValueAtTime(n.gain.value,now); n.gain.linearRampToValueAtTime(v,now+2);
  });
}

// ─── FASE 47: VUELO QUE SE VE ───────────────────────────────
// Ventanilla por etapas (plataforma → pista → nubes → cielo → pista de Madrid),
// cartel luminoso del cinturón con su "ding", luces de cabina atenuadas en
// despegue y aterrizaje, y el carrito de servicio por el pasillo.
var cabinLights=null, cabinBeltSign=null, serviceCart=null;
let _winFade=null, _cabinDimK=1, _cabinDimTarget=1, _svc=null;
const WIN_VIEW_SPEED={ ground:6, fog:3, sky:1 };   // lo cercano pasa más rápido

// Vista desde la ventanilla en tierra: cielo, terminal y torre a lo lejos,
// pasto, pista con su eje y balizas. Continua en horizontal (se repite).
function _cabinGroundTexture(seed){
  let a=seed; const rnd=()=>{ a=(a*16807)%2147483647; return a/2147483647; };
  const t=tex(1024,256,(ctx,c)=>{
    const W=c.width,H=c.height;
    const sky=ctx.createLinearGradient(0,0,0,H*0.46);
    sky.addColorStop(0,'#3a76b4'); sky.addColorStop(1,'#9fbfdc');
    ctx.fillStyle=sky; ctx.fillRect(0,0,W,H*0.46);
    // Edificios bajos y torre de control (siluetas suaves, gris azulado)
    for(let x=0;x<W;){
      const w=40+rnd()*110, h=10+rnd()*26;
      ctx.fillStyle=`rgb(${96+rnd()*30|0},${106+rnd()*28|0},${122+rnd()*25|0})`;
      ctx.fillRect(x,H*0.46-h,w,h);
      ctx.fillStyle='rgba(30,60,95,0.55)'; ctx.fillRect(x,H*0.46-h*0.62,w,h*0.18);   // franja vidriada
      x+=w+6+rnd()*40;
    }
    [[W*0.22],[W*0.71]].forEach(([tx])=>{
      ctx.fillStyle='#7d8a99'; ctx.fillRect(tx,H*0.46-58,9,58);
      ctx.fillStyle='#4e6277'; ctx.fillRect(tx-9,H*0.46-70,27,13);
    });
    // Colas de aviones estacionados
    [W*0.4,W*0.88].forEach(px=>{
      ctx.fillStyle='#d4dbe2'; ctx.beginPath(); ctx.moveTo(px,H*0.46); ctx.lineTo(px+30,H*0.46); ctx.lineTo(px+22,H*0.46-34); ctx.lineTo(px+12,H*0.46-34); ctx.closePath(); ctx.fill();
      ctx.fillStyle='#3d7fc2'; ctx.fillRect(px+13,H*0.46-30,10,8);
    });
    // Pasto y pista
    ctx.fillStyle='#62803f'; ctx.fillRect(0,H*0.46,W,H*0.12);
    ctx.fillStyle='rgba(255,255,255,0.08)'; for(let i=0;i<40;i++) ctx.fillRect(rnd()*W,H*(0.47+rnd()*0.1),20+rnd()*60,2);
    const tar=ctx.createLinearGradient(0,H*0.58,0,H); tar.addColorStop(0,'#767b81'); tar.addColorStop(1,'#4f5459');
    ctx.fillStyle=tar; ctx.fillRect(0,H*0.58,W,H*0.42);
    ctx.fillStyle='rgba(255,255,255,0.75)'; ctx.fillRect(0,H*0.6,W,2);              // borde de pista
    ctx.fillStyle='#e8c33a'; for(let x=0;x<W;x+=64) ctx.fillRect(x,H*0.8,34,4);    // eje (amarillo)
    for(let x=10;x<W;x+=48){                                                      // balizas
      ctx.fillStyle='#bcd7ff'; ctx.beginPath(); ctx.arc(x,H*0.595,2.4,0,Math.PI*2); ctx.fill();
    }
    ctx.fillStyle='rgba(0,0,0,0.12)'; for(let i=0;i<70;i++) ctx.fillRect(rnd()*W,H*(0.62+rnd()*0.36),8+rnd()*40,1.5); // marcas de neumáticos
  });
  t.wrapS=THREE.RepeatWrapping; t.wrapT=THREE.ClampToEdgeWrapping; t.repeat.set(0.16,1);
  return t;
}
// Dentro de la nube: blanco grisáceo con jirones que pasan rápido
function _cabinFogTexture(seed){
  let a=seed; const rnd=()=>{ a=(a*16807)%2147483647; return a/2147483647; };
  const t=tex(1024,256,(ctx,c)=>{
    const W=c.width,H=c.height;
    const g=ctx.createLinearGradient(0,0,0,H); g.addColorStop(0,'#e9eef3'); g.addColorStop(1,'#c9d3dd');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    for(let i=0;i<70;i++){
      const cx=rnd()*W, cy=rnd()*H, r=30+rnd()*90;
      [-W,0,W].forEach(off=>{
        const rg=ctx.createRadialGradient(cx+off,cy,0,cx+off,cy,r);
        const v=rnd()<0.5?'255,255,255':'185,197,210';
        rg.addColorStop(0,`rgba(${v},0.55)`); rg.addColorStop(1,`rgba(${v},0)`);
        ctx.fillStyle=rg; ctx.fillRect(cx+off-r,cy-r,r*2,r*2);
      });
    }
  });
  t.wrapS=THREE.RepeatWrapping; t.wrapT=THREE.ClampToEdgeWrapping; t.repeat.set(0.16,1);
  return t;
}
// Cambia lo que se ve por las ventanillas (con un breve fundido)
function _setWindowView(kind,instant){
  if(!cabinSky||!cabinSky.views||!cabinSky.views[kind]) return;
  if(instant||!cabinSky.matL){ _applyWindowView(kind); return; }
  if(cabinSky.view===kind&&!_winFade) return;
  _winFade={to:kind,t:0};
}
function _applyWindowView(kind){
  cabinSky.view=kind;
  if(cabinSky.matL) cabinSky.matL.map=cabinSky.views[kind].left;
  if(cabinSky.matR) cabinSky.matR.map=cabinSky.views[kind].right;
}
function _updateWindowFade(delta){
  if(!_winFade||!cabinSky.matL) return;
  const f=_winFade; f.t+=delta;
  const D=0.45;                                      // bajar → cambiar → subir
  if(f.t>=D&&!f.done){ _applyWindowView(f.to); f.done=true; }
  const k=f.t<D?1-f.t/D*0.65:Math.min(1,0.35+(f.t-D)/D*0.65);
  [cabinSky.matL,cabinSky.matR].forEach(m=>m.color.setScalar(0.88*k));
  if(f.t>=D*2){ [cabinSky.matL,cabinSky.matR].forEach(m=>m.color.setScalar(0.88)); _winFade=null; }
}

// Luces de cabina: se atenúan en despegue y aterrizaje (menos en Modo Calma)
function _cabinDim(on){ _cabinDimTarget=on?(calmMode?0.75:0.5):1; }
function _updateCabinDim(delta){
  if(!cabinLights) return;
  if(Math.abs(_cabinDimK-_cabinDimTarget)<0.002) return;
  _cabinDimK+=(_cabinDimTarget-_cabinDimK)*Math.min(1,delta*0.8);
  cabinLights.pts.forEach(l=>{ l.intensity=l.userData.baseI*_cabinDimK; });
  cabinLights.strip.color.setRGB(1.1*_cabinDimK,1.02*_cabinDimK,0.9*_cabinDimK);
}

// Cartel luminoso del cinturón (en cada fila y en el cartel del vuelo)
function _beltSign(on,ding){
  if(cabinBeltSign) on?cabinBeltSign.color.setRGB(1.5,1.2,0.55):cabinBeltSign.color.setRGB(0.28,0.3,0.34);
  const b=document.querySelector('#flight-hud .fh-belt'); if(b) b.classList.toggle('on',!!on);
  if(ding) _cabinDing();
}
function _cabinDing(){
  const out=_uiOut(); if(!out) return;
  const t=audioCtx.currentTime+0.02;
  _tone(out,1174.7,t,1.6,0.06); _tone(out,2349.3,t,0.7,0.008);
}

// Tripulantes que caminan el pasillo: se sientan durante el vuelo
function _crewWalkers(visible){
  npcs.forEach(n=>{ if(n.userData.role==='attendant'&&n.userData.isWalking) n.visible=visible; });
}

// Carrito de servicio: sale del galley delantero, llega hasta tu fila y vuelve
function _att(){ return npcs.find(n=>n.userData.role==='attendant'&&n.userData.isStaff); }
function _startService(){
  if(_svc||!serviceCart||!_seat14C) return;
  const a=_att();
  _svc={phase:'go',z:-35.3,stopZ:(_seatNow||_seat14C).z+1.35,wait:0,
        cartHome:{x:serviceCart.position.x,z:serviceCart.position.z,r:serviceCart.rotation.y},
        attHome:a?{x:a.position.x,z:a.position.z,r:a.rotation.y,b:a.userData.baseRotY}:null};
}
function _stopService(){
  if(!_svc) return;
  const h=_svc.cartHome; serviceCart.position.set(h.x,0,h.z); serviceCart.rotation.y=h.r;
  const a=_att(), ah=_svc.attHome;
  if(a&&ah){ a.position.set(ah.x,0,ah.z); a.rotation.y=ah.r; a.userData.baseRotY=ah.b; }
  _svc=null;
}
function _updateService(delta){
  const s=_svc; if(!s) return;
  const v=0.8*delta;
  if(s.phase==='go'){ s.z=Math.max(s.stopZ,s.z-v); if(s.z<=s.stopZ) s.phase='wait'; }
  else if(s.phase==='wait'){ s.wait+=delta; if(s.wait>9) s.phase='back'; }
  else { s.z=Math.min(-35.3,s.z+v); if(s.z>=-35.3){ _stopService(); return; } }
  serviceCart.position.set(CABIN.x,0,s.z); serviceCart.rotation.y=0;
  const a=_att();
  if(a){ a.position.set(CABIN.x,0,s.z+0.8); const r=s.phase==='back'?0:Math.PI; a.rotation.y=r; a.userData.baseRotY=r; }
}
function _breathOpen(){ const el=document.getElementById('breathing-modal'); return el&&!el.classList.contains('hidden'); }

// ─── FASE 48: DESEMBARCO EN MADRID ──────────────────────────
// Al terminar el vuelo, fundido a negro y aparecés en la puerta del avión ya
// en Madrid: manga con ventanales (se ve el avión en el que llegaste) y un
// pasillo de llegadas con cinta caminadora y carteles hacia Recogida de
// equipajes. Es un edificio aparte (z < -100), sin luces puntuales nuevas
// (en celular sumarían uniforms → pantalla blanca); los paneles del techo
// brillan por sí mismos.
const ARR={
  regionZ:-100,                 // al sur de esto, estás en Llegadas
  jetZ:-128, jetX0:-1.6, jetX1:12.5, jetW:2.2, jetH:2.4,
  corX0:12.5, corX1:17.5, corZ0:-125, corZ1:-162, corH:3.8,
  walkX0:15.4, walkX1:17.1, walkZ0:-131, walkZ1:-157,
  startX:-0.9
};
let _arrWalkTex=null, _deplaning=false;

function _arrTex(w,h,draw){ const t=tex(w,h,draw); t.anisotropy=4; t.encoding=THREE.sRGBEncoding; return t; } // colores tal cual se dibujan
// Cartel aeroportuario: fondo oscuro, texto amarillo (como en los aeropuertos reales)
function _arrSignTex(lines,opt={}){
  return _arrTex(1024,opt.h||256,(ctx,c)=>{
    ctx.fillStyle=opt.bg||'#1d2733'; ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle=opt.bar||'#f2c230'; ctx.fillRect(0,0,c.width,8); ctx.fillRect(0,c.height-8,c.width,8);
    const n=lines.length;
    lines.forEach((ln,i)=>{
      const [txt,size,col]=ln;
      let fs=size; ctx.font=`700 ${fs}px Arial`;
      while(ctx.measureText(txt).width>c.width-60&&fs>18){ fs-=2; ctx.font=`700 ${fs}px Arial`; }
      ctx.fillStyle=col||'#f2c230'; ctx.textAlign='center'; ctx.textBaseline='middle';
      ctx.fillText(txt,c.width/2,c.height*(i+1)/(n+1));
    });
  });
}
function _arrPanel(x,y,z,w,h,texture,ry){
  const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({map:texture,toneMapped:false,color:new THREE.Color(0.92,0.92,0.92)}));
  m.position.set(x,y,z); m.rotation.y=ry||0; scene.add(m); return m;
}
function _arrBox(x0,x1,y0,y1,z0,z1,mat){
  const m=new THREE.Mesh(new THREE.BoxGeometry(Math.abs(x1-x0),Math.abs(y1-y0),Math.abs(z1-z0)),mat);
  m.position.set((x0+x1)/2,(y0+y1)/2,(z0+z1)/2); m.receiveShadow=true; scene.add(m); _staticProps.add(m); return m;
}

function buildArrivals(){
  const A=ARR, jz=A.jetZ, hw=A.jetW/2;
  const before=new Set(scene.children);
  // Interior sin iluminación (MeshBasic): este edificio queda fuera del mapa de
  // sombras y el sol lo atravesaría. Tonos fijos, livianos para el celular.
  // Tono exacto en pantalla: el color se pasa a lineal (la salida lo vuelve a sRGB)
  const B=(c,o={})=>{ const m=new THREE.MeshBasicMaterial({toneMapped:false,...o}); m.color.set(c).convertSRGBToLinear(); return m; };
  const tileT=_arrTex(256,256,(ctx)=>{ ctx.fillStyle='#868d95'; ctx.fillRect(0,0,256,256); ctx.strokeStyle='rgba(60,70,80,0.25)'; ctx.lineWidth=3; ctx.strokeRect(0,0,256,256);
    ctx.fillStyle='rgba(255,255,255,0.05)'; for(let i=0;i<40;i++) ctx.fillRect(Math.random()*256,Math.random()*256,30,2); });
  tileT.wrapS=tileT.wrapT=THREE.RepeatWrapping; tileT.repeat.set(3,24);
  const wallM=B(0x9aa1a9), ceilM=B(0xaeb4bb), trimM=B(0x5b636c), carpetM=B(0x2c3742);
  const floorM=B(0xffffff,{map:tileT}), glassM=B(0x7fa9c4,{transparent:true,opacity:0.32,depthWrite:false}); // vidrio con tinte: el exterior no satura
  const lightM=new THREE.MeshBasicMaterial({color:new THREE.Color(0.97,0.95,0.9)});
  const darkM=B(0x31373e), railM=B(0xa9b0b8);

  // ── Plataforma (pista) y el avión en el que llegaste ──
  const apT=_arrTex(512,512,(ctx,c)=>{ ctx.fillStyle='#6d7277'; ctx.fillRect(0,0,512,512);
    ctx.fillStyle='rgba(0,0,0,0.08)'; for(let i=0;i<300;i++) ctx.fillRect(Math.random()*512,Math.random()*512,2+Math.random()*30,1.5);
    ctx.fillStyle='#e8c33a'; ctx.fillRect(250,0,8,512); ctx.fillStyle='rgba(255,255,255,0.7)'; ctx.fillRect(0,250,512,5); });
  apT.wrapS=apT.wrapT=THREE.RepeatWrapping; apT.repeat.set(8,8);
  const ap=new THREE.Mesh(new THREE.PlaneGeometry(160,160),new THREE.MeshStandardMaterial({map:apT,roughness:0.9}));
  ap.rotation.x=-Math.PI/2; ap.position.set(-10,-4.2,-140); ap.receiveShadow=true; scene.add(ap);
  // Avión estacionado: mirando a +Z, su lado izquierdo (con la puerta) contra la manga
  const myPlane=buildDetailedPlane(-4,0.9,-140,-Math.PI/2);
  // Alas más cortas: la del lado de la terminal no debe atravesar el pasillo
  myPlane.children.forEach(c=>{ if(c.geometry&&c.geometry.parameters&&c.geometry.parameters.depth===22){ c.scale.z=0.55; c.position.z=Math.sign(c.position.z)*7.5; } });
  _acSmallLivery(myPlane);   // FASE 103: el avión en el que llegaste lleva la librea de AeroCalma
  [[-4,-131],[-6.2,-141],[-1.8,-141]].forEach(([gx,gz])=>{ cyl(gx,-4.2,gz,0.12,0.12,3.6,8,0x9aa3ab); cyl(gx,-4.2,gz,0.45,0.45,0.35,12,0x222222); });
  // Puerta abierta del avión: marco oscuro y un vistazo cálido a la cabina
  _arrBox(-1.95,-1.8,-0.05,2.05,jz-0.55,jz+0.55,darkM);
  const doorIn=new THREE.Mesh(new THREE.PlaneGeometry(0.95,1.9),new THREE.MeshBasicMaterial({color:new THREE.Color(1.0,0.93,0.8)}));
  doorIn.position.set(-1.78,0.98,jz); doorIn.rotation.y=Math.PI/2; scene.add(doorIn);
  // Otro avión más lejos y un tractor de equipaje
  buildDetailedPlane(-34,0.9,-170,-Math.PI/2+0.25);
  _arrBox(4,7,-4.2,-3.0,-150,-148.5,mkStd(0xe0a419,0.6,0.1));
  _arrBox(7.6,11,-4.2,-3.3,-150.2,-148.3,mkStd(0x4a5560,0.7,0.2));

  // ── Manga (jetway) ──
  _arrBox(A.jetX0,A.jetX1,-0.12,0.07,jz-hw,jz+hw,carpetM);                  // piso (sobre la pista vieja y sus marcas)
  _arrBox(A.jetX0,A.jetX1,A.jetH,A.jetH+0.12,jz-hw,jz+hw,ceilM);              // techo
  cyl(6,-4.2,jz,0.35,0.45,4.1,10,0x8d96a0);                                   // columna de apoyo
  [-1,1].forEach(sd=>{
    const zw=jz+sd*hw;
    _arrBox(A.jetX0,A.jetX1,0,0.9,zw-0.05,zw+0.05,wallM);
    _arrBox(A.jetX0,A.jetX1,2.0,A.jetH,zw-0.05,zw+0.05,wallM);
    const g=new THREE.Mesh(new THREE.PlaneGeometry(A.jetX1-A.jetX0,1.1),glassM); g.position.set((A.jetX0+A.jetX1)/2,1.45,zw); scene.add(g);
    for(let x=A.jetX0+0.4;x<A.jetX1;x+=2.2) _arrBox(x-0.05,x+0.05,0.9,2.0,zw-0.06,zw+0.06,trimM);
  });
  // Fuelle de la unión con el avión: pliegues como marcos (dejan libre el paso)
  for(let x=A.jetX0+0.2;x<A.jetX0+1.6;x+=0.28){
    [-1,1].forEach(sd=>_arrBox(x,x+0.08,0,A.jetH+0.1,jz+sd*hw-0.1,jz+sd*hw+0.1,darkM));
    _arrBox(x,x+0.08,A.jetH-0.02,A.jetH+0.1,jz-hw,jz+hw,darkM);
  }
  _arrBox(A.jetX0+0.3,A.jetX1-0.3,A.jetH-0.02,A.jetH-0.01,jz-0.06,jz+0.06,lightM);
  // Cartel de bienvenida al final de la manga
  _arrPanel(A.jetX1-0.08,2.17,jz,1.9,0.42,_arrSignTex([['Bienvenidos a Madrid',92,'#ffffff'],['Welcome to Madrid',64,'#f2c230']],{h:256}),-Math.PI/2);

  // ── Pasillo de llegadas ──
  const cx=(A.corX0+A.corX1)/2, cz=(A.corZ0+A.corZ1)/2, L=Math.abs(A.corZ1-A.corZ0);
  _arrBox(A.corX0,A.corX1,-4.2,0.07,A.corZ1,A.corZ0,floorM);
  _arrBox(A.corX0,A.corX1,A.corH,A.corH+0.15,A.corZ1,A.corZ0,ceilM);
  for(let z=A.corZ0-2;z>A.corZ1+1;z-=3) _arrBox(cx-1.4,cx+1.4,A.corH-0.03,A.corH-0.01,z-0.3,z+0.3,lightM);
  // Franja guía en el piso hacia las puertas
  _arrBox(13.75,13.95,0.07,0.082,A.corZ1+1.2,A.corZ0-0.6,B(0x2bb8ae));
  // Pared oeste: ventanal hacia el avión (con el vano de la manga)
  _arrBox(A.corX0-0.1,A.corX0,0,A.corH,jz+hw+0.05,A.corZ0,wallM);
  _arrBox(A.corX0-0.1,A.corX0,A.jetH+0.1,A.corH,jz-hw-0.05,jz+hw+0.05,wallM);
  const wz0=jz-hw-0.05;
  _arrBox(A.corX0-0.1,A.corX0,0,0.6,A.corZ1,wz0,wallM);
  _arrBox(A.corX0-0.1,A.corX0,3.3,A.corH,A.corZ1,wz0,wallM);
  const gw=new THREE.Mesh(new THREE.PlaneGeometry(Math.abs(A.corZ1-wz0),2.7),glassM);
  gw.position.set(A.corX0-0.05,1.95,(A.corZ1+wz0)/2); gw.rotation.y=Math.PI/2; scene.add(gw);
  for(let z=wz0-0.1;z>A.corZ1;z-=3) _arrBox(A.corX0-0.12,A.corX0+0.02,0.6,3.3,z-0.06,z+0.06,trimM);
  // Pared este, extremos sur y norte
  _arrBox(A.corX1,A.corX1+0.1,0,A.corH,A.corZ1,A.corZ0,wallM);
  _arrBox(A.corX0,A.corX1,0,A.corH,A.corZ0,A.corZ0+0.1,wallM);
  _arrBox(A.corX0,13.4,0,A.corH,A.corZ1-0.1,A.corZ1,wallM);
  _arrBox(16.6,A.corX1,0,A.corH,A.corZ1-0.1,A.corZ1,wallM);
  _arrBox(13.4,16.6,2.6,A.corH,A.corZ1-0.1,A.corZ1,wallM);
  // Puertas esmeriladas hacia Recogida de equipajes
  // (las puertas esmeriladas son automáticas: ver buildBaggageHall)
  _arrPanel(15,3.15,A.corZ1+0.02,3.3,0.8,_arrSignTex([['🧳  Recogida de equipajes',84],['Baggage claim',60,'#ffffff']]),0);
  // Carteles colgantes (doble faz) hacia equipajes y salida
  [-136,-149].forEach(z=>{
    const t=_arrSignTex([['🧳 Recogida de equipajes  ↑',76],['🚪 Salida · Exit  ↑',62,'#ffffff']]);
    _arrPanel(cx,3.1,z,3.6,0.9,t,0); _arrPanel(cx,3.1,z-0.01,3.6,0.9,t,Math.PI);
    [-1.5,1.5].forEach(dx=>_arrBox(cx+dx-0.02,cx+dx+0.02,3.55,A.corH,z-0.02,z+0.02,trimM));
  });
  // Pared este: bienvenida enfrente de la manga y mensajes de calma
  _arrPanel(A.corX1-0.02,2.1,jz,5.2,1.5,_arrSignTex([['¡Bienvenidos a Madrid!',96,'#ffffff'],['Welcome · Bienvenue · Willkommen',52,'#9fe3dc']],{bg:'#17465e',bar:'#2bb8ae'}),-Math.PI/2);
  _arrPanel(A.corX1-0.02,2.0,-141,2.6,1.3,_arrSignTex([['Ya llegaste.',88,'#ffffff'],['Respirá hondo y caminá a tu ritmo.',48,'#cfe9f5']],{bg:'#24506b',bar:'#7cc4e8',h:320}),-Math.PI/2);
  _arrPanel(A.corX1-0.02,2.0,-153,2.6,1.3,_arrSignTex([['Tu valija te espera',72,'#ffffff'],['en la cinta 2 · Vuelo 3421',52,'#f2c230']],{h:320}),-Math.PI/2);
  // Cinta caminadora (lado este)
  _arrWalkTex=_arrTex(128,512,(ctx,c)=>{ ctx.fillStyle='#2a2f35'; ctx.fillRect(0,0,128,512);
    ctx.strokeStyle='#d7dbe0'; ctx.lineWidth=7; for(let y=20;y<512;y+=64){ ctx.beginPath(); ctx.moveTo(30,y+26); ctx.lineTo(64,y); ctx.lineTo(98,y+26); ctx.stroke(); }
    ctx.fillStyle='rgba(255,255,255,0.05)'; for(let x=0;x<128;x+=6) ctx.fillRect(x,0,2,512); });
  _arrWalkTex.wrapS=_arrWalkTex.wrapT=THREE.RepeatWrapping; _arrWalkTex.repeat.set(1,Math.abs(A.walkZ1-A.walkZ0)/2.2);
  const belt=new THREE.Mesh(new THREE.PlaneGeometry(A.walkX1-A.walkX0-0.2,Math.abs(A.walkZ1-A.walkZ0)),new THREE.MeshBasicMaterial({map:_arrWalkTex}));
  belt.rotation.x=-Math.PI/2; belt.position.set((A.walkX0+A.walkX1)/2,0.085,(A.walkZ0+A.walkZ1)/2); scene.add(belt);
  [A.walkX0,A.walkX1].forEach(x=>{
    _arrBox(x-0.06,x+0.06,0,0.85,A.walkZ1,A.walkZ0,railM);
    _arrBox(x-0.05,x+0.05,0.85,0.95,A.walkZ1,A.walkZ0,darkM);
  });
  _arrPanel((A.walkX0+A.walkX1)/2,1.2,A.walkZ0+0.05,1.4,0.35,_arrSignTex([['Cinta caminadora  ↑',80,'#ffffff']],{h:200}),0);
  buildBaggageHall();   // FASE 49
  buildExitHall();      // FASE 50
  scene.children.forEach(o=>{ if(!before.has(o)) o.traverse(c=>{ c.userData.arr=true; }); });
}
// Oculta restos del mundo viejo (balizas de la pista, etc.) dentro de la manga y el pasillo
function _arrHideIntruders(){
  const A=ARR;
  const vols=[new THREE.Box3(new THREE.Vector3(A.jetX0-0.4,0.09,A.jetZ-A.jetW/2),new THREE.Vector3(A.jetX1,A.jetH,A.jetZ+A.jetW/2)),
              new THREE.Box3(new THREE.Vector3(A.corX0,0.09,A.corZ1),new THREE.Vector3(A.corX1,A.corH,A.corZ0)),
              new THREE.Box3(new THREE.Vector3(HALL.x0,0.09,HALL.z1),new THREE.Vector3(HALL.x1,HALL.H,HALL.z0)),
              new THREE.Box3(new THREE.Vector3(EXITH.x0,0.09,EXITH.z1),new THREE.Vector3(EXITH.x1,EXITH.H,EXITH.cz0))];
  const bb=new THREE.Box3(), sz=new THREE.Vector3(); let n=0;
  const drop=[];
  scene.traverse(o=>{
    if(!o.isMesh||o.userData.arr||o.isInstancedMesh) return;
    bb.setFromObject(o); if(bb.isEmpty()||bb.getSize(sz).length()>40) return;
    if(vols.some(v=>v.intersectsBox(bb))) drop.push(o);
  });
  // Se quitan (no solo se ocultan): la fusión de geometría posterior no los revive
  drop.forEach(o=>{ if(o.parent) o.parent.remove(o); _staticProps.delete(o); n++; });
  return n;
}

// Pasillo: límites (manga + pasillo) y la cinta que acompaña el paso
function _clampArrivals(pos,delta){
  const A=ARR, m=0.35;
  const rects=[
    [A.jetX0+0.4, A.jetX1+0.4, A.jetZ-A.jetW/2+m, A.jetZ+A.jetW/2-m],
    [A.corX0+m, A.corX1-m, A.corZ1+m+0.1, A.corZ0-m],
    [13.7, 16.3, HALL.z0-0.7, HALL.z0+0.7],                       // vano de las puertas
    [HALL.x0+0.45, HALL.x1-0.45, HALL.z1+0.45, HALL.z0-0.45],      // sala de equipajes
    [EXITH.x0+0.45, EXITH.x1-0.45, EXITH.z1+0.6, EXITH.z0-0.45]    // hall de llegadas
  ];
  if(_hasBag()) rects.push([13.7, 16.3, EXITH.cz1-0.4, EXITH.cz0+0.7]); // aduana: solo con la valija
  if(!rects.some(r=>pos.x>=r[0]&&pos.x<=r[1]&&pos.z>=r[2]&&pos.z<=r[3])){
    let best=null,bd=Infinity;
    rects.forEach(r=>{ const x=Math.max(r[0],Math.min(r[1],pos.x)), z=Math.max(r[2],Math.min(r[3],pos.z)); const d=(x-pos.x)**2+(z-pos.z)**2; if(d<bd){bd=d;best=[x,z];} });
    pos.x=best[0]; pos.z=best[1];
  }
  if(pos.x>A.walkX0+0.1&&pos.x<A.walkX1-0.1&&pos.z<A.walkZ0&&pos.z>A.walkZ1) pos.z-=(calmMode?0.6:0.9)*delta;
  if(pos.z<HALL.z0) _bagHallBlock(pos);   // las cintas no se atraviesan
  if(pos.z<HALL.z0) _wcBlock(pos);        // FASE 141: paredes del baño
  pos.y=PLAYER_HEIGHT;
}
function _inArrivals(){ return camera.position.z<ARR.regionZ; }

// ─── FASE 105: MADRID SE DIBUJA SÓLO CUANDO ESTÁS AHÍ ─────────
// Llegadas es un edificio aparte (z < -100). Mientras recorrés Buenos Aires no se
// ve, pero igual se dibujaba (~600 llamadas de dibujo más por cuadro, también en
// las sombras). Se oculta y aparece sola al llegar (fundido, menú o salto de zona).
// Las personas de la lista npcs quedan afuera: el Modo Calma maneja su visibilidad.
let _madridObjs=[], _madridOn=true;
function _collectMadrid(){
  const bb=new THREE.Box3(), inNpcs=new Set(npcs);
  _madridObjs=scene.children.filter(o=>{ if(!(o.isMesh||o.isGroup)||inNpcs.has(o)||!o.visible) return false; bb.setFromObject(o); return !bb.isEmpty()&&bb.max.z<ARR.regionZ-0.5; });
  updateMadridVisibility();
  return _madridObjs.length;
}
function updateMadridVisibility(){
  const on=camera.position.z<ARR.regionZ+2;
  if(on===_madridOn) return; _madridOn=on;
  _madridObjs.forEach(o=>{ if(on) o.visible=o.userData._madV!==false; else { o.userData._madV=o.visible; o.visible=false; } });
}

// Fundido a negro → Madrid, en la puerta del avión
function deplaneToArrivals(){
  if(_deplaning) return;
  _deplaning=true;
  const ov=document.getElementById('fade-overlay');
  uiModalOpen=true; releaseMovementKeys();
  ov.classList.remove('hidden'); setTimeout(()=>ov.classList.add('show'),30);
  setTimeout(()=>{
    camera.position.set(ARR.startX,PLAYER_HEIGHT,ARR.jetZ);
    camera.rotation.order='YXZ';
    if(isMobile){ mobileYaw=-Math.PI/2; mobilePitch=0; } else camera.rotation.set(0,-Math.PI/2,0); // mirando por la manga (+X)
    queueAnnouncement('AP11-llegada',8);
  },1100);
  setTimeout(()=>{
    ov.classList.remove('show'); uiModalOpen=false; _deplaning=false;
    showToast('🧳 Bienvenido a Madrid. Seguí los carteles amarillos hacia Recogida de equipajes.');
    setTimeout(()=>ov.classList.add('hidden'),900);
  },3400);
}

// ─── FASE 58: FLECHAS GUÍA ──────────────────────────────────
// Cuatro chevrones luminosos en el piso, delante de la persona, que siguen la
// ruta del recorrido (terminal → puerta A7 → manga → asiento 14C · Madrid →
// cinta 2 → tu valija → salida → encuentro). Destellan en ola hacia adelante.
// Solo en Modo Guiado; se ocultan con paneles abiertos, en vuelo y en pausa.
// En Modo Calma destellan más lento y suave.
const GUIDE_STEPS=[1.5,2.5,3.5,4.5];
let _guide=null;
function buildGuideArrows(){
  const sh=new THREE.Shape();
  sh.moveTo(0,0.24); sh.lineTo(0.38,-0.13); sh.lineTo(0.24,-0.25); sh.lineTo(0,-0.02); sh.lineTo(-0.24,-0.25); sh.lineTo(-0.38,-0.13); sh.closePath();
  const geo=new THREE.ExtrudeGeometry(sh,{depth:0.05,bevelEnabled:true,bevelThickness:0.012,bevelSize:0.012,bevelSegments:1});
  geo.rotateX(-Math.PI/2);                       // acostada; la punta mira a -Z
  const arrows=GUIDE_STEPS.map(()=>{
    const m=new THREE.MeshBasicMaterial({color:0x5ef2ff,transparent:true,opacity:0.8,depthWrite:false,toneMapped:false});
    m.userData.guide=true;                       // material propio: no se comparte al optimizar
    const a=new THREE.Mesh(geo,m); a.visible=false; a.renderOrder=5; a.frustumCulled=false;
    // Borde oscuro debajo: contraste sobre el piso claro de la terminal
    const om=new THREE.MeshBasicMaterial({color:0x0b2e4a,transparent:true,opacity:0.55,depthWrite:false,toneMapped:false}); om.userData.guide=true;
    const ol=new THREE.Mesh(geo,om); ol.scale.set(1.28,0.5,1.28); ol.position.set(0,-0.02,0.03); ol.renderOrder=4; a.add(ol);
    a.userData.arr=true; scene.add(a); return a;
  });
  _guide={arrows,t:0};
}
// Altura del piso según la región (terminal, cabina, Madrid)
function _guideFloor(z){ return z<ARR.regionZ?0.07:(z<CABIN.zFront+0.5&&z>CABIN.zRear-1)?CABIN.floorY:0.09; }
// Ruta completa de la etapa actual (lista de puntos {x,z})
function _guideNodes(){
  const p=camera.position, P=(x,z)=>({x,z});
  if(_talkGuideOn()) return _talkGuide.nodes;            // FASE 60: indicación pedida
  if(p.z<ARR.regionZ){                                   // Madrid
    const r=[P(ARR.jetX0+1.2,ARR.jetZ),P(ARR.jetX1-0.4,ARR.jetZ),P(16.2,ARR.walkZ0),P(16.2,ARR.walkZ1),P(HALL.doorX,HALL.z0+1.2),P(HALL.doorX,HALL.z0-2)];
    if(!_hasBag()){
      const mine=_bh&&_bh.state==='mine'&&_bh.mine;
      r.push(mine?P(mine.g.position.x,mine.g.position.z):P(BELTS[1].cx,BELTS[1].cz+BELTS[1].r+2.0));
      return r;
    }
    r.push(P(HALL.doorX,HALL.z1+2),P(HALL.doorX,EXITH.cz1-1),P(EXITH.meet.x,EXITH.meet.z+0.9));
    return r;
  }
  const seat=_seat14C?[P(0,CABIN.firstRowZ),P(0,_seat14C.z+0.6),P(_seat14C.x+0.4,_seat14C.z)]:[];
  const cabin=[P(0,GATE.z+1.1),...JETWAY.map(([x,z])=>P(x,z)),P(0,-35.0),...seat];
  if(p.z<GATE.z) return cabin;                           // manga y avión
  // Por el pasillo central; en la sala de embarque se esquiva el kiosco de información (0,-10)
  // FASE 120: mientras no se hizo el check-in, las flechas llevan primero al
  // mostrador B2 (5.5, 25.2). Al pasar hacia seguridad sin hacerlo, siguen solas.
  if(checkinState!=='ok'&&p.z>24.6){
    const ze=ZONE_DATA.find(d=>d.id==='entrance').position.z;
    return [P(0,ze),P(0,29.4),P(3.4,27.6),P(5.5,26.9)];
  }
  const hall=['entrance','checkin','security','lounge'].map(id=>{ const z=ZONE_DATA.find(d=>d.id===id); return P(id==='lounge'?1.8:0,z.position.z); });
  hall.push(P(0.4,GATE.z+2.1));                           // tótem de escaneo
  // FASE 120: desde el mostrador B2 se vuelve primero al pasillo (no cruza el mesón)
  if(p.z>23.6&&p.z<29&&p.x>1.6) hall.splice(1,1,P(p.x,27.4),P(0,27.4));
  return gateFlapTarget?hall.concat(cabin):hall;
}
// Recorta la ruta desde el tramo más cercano a la persona
function _guideRoute(){
  const n=_guideNodes(), p=camera.position;
  if(n.length<2) return n;
  let best=0, bd=Infinity;
  for(let i=0;i<n.length-1;i++){
    const a=n[i], b=n[i+1], vx=b.x-a.x, vz=b.z-a.z, L2=vx*vx+vz*vz||1e-6;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*vx+(p.z-a.z)*vz)/L2));
    const d=Math.hypot(p.x-(a.x+vx*t),p.z-(a.z+vz*t));
    if(d<=bd+0.25){ bd=Math.min(bd,d); best=i; }
  }
  return n.slice(best+1);
}
function _talkGuideOn(){
  if(!_talkGuide) return false;
  const p=camera.position, L=_talkGuide.nodes[_talkGuide.nodes.length-1];
  if(clock.getElapsedTime()>_talkGuide.until||p.z<GATE.z||Math.hypot(L.x-p.x,L.z-p.z)<1.5){ _talkGuide=null; return false; }
  return true;
}
function updateGuideArrows(delta){
  if(!_guide) return;
  const show=isGameActive&&(guidedMode||_talkGuideOn())&&!isPaused&&!uiModalOpen&&!_flight&&!_autoWalk&&!_deplaning&&!_endPending;
  const A=_guide.arrows;
  if(!show){ A.forEach(a=>a.visible=false); return; }
  _guide.t+=delta;
  const p=camera.position, route=_guideRoute();
  // Recorrido como polilínea desde la persona
  const pts=[{x:p.x,z:p.z},...route];
  const last=route[route.length-1];
  const nearEnd=!last||Math.hypot(last.x-p.x,last.z-p.z)<1.3;
  const t=_guide.t, sp=calmMode?2.2:4.0, amp=calmMode?0.45:0.7;
  GUIDE_STEPS.forEach((d,i)=>{
    const a=A[i];
    if(nearEnd){ a.visible=false; return; }
    let rem=d, k=0, pos=null, dir=null;
    while(k<pts.length-1){
      const s0=pts[k], s1=pts[k+1], L=Math.hypot(s1.x-s0.x,s1.z-s0.z);
      if(L>1e-4&&rem<=L){ const f=rem/L; pos={x:s0.x+(s1.x-s0.x)*f,z:s0.z+(s1.z-s0.z)*f}; dir={x:(s1.x-s0.x)/L,z:(s1.z-s0.z)/L}; break; }
      rem-=L; k++;
    }
    if(!pos){ a.visible=false; return; }               // la ruta termina antes
    a.visible=true;
    const y=_guideFloor(pos.z)+0.05+Math.sin(t*2.4+i*0.7)*0.025;
    a.position.set(pos.x,y,pos.z);
    a.rotation.y=Math.atan2(-dir.x,-dir.z);
    // Destello en ola hacia adelante (de la flecha cercana a la lejana)
    const w=Math.max(0,Math.sin(t*sp-i*0.9));
    const glow=0.35+amp*w*w;
    a.material.opacity=0.45+0.5*w;
    a.material.color.setRGB(0.02,0.5*glow+0.1,0.92*glow+0.15);   // azul saturado; en el pico apenas pasa 1 → destello suave (bloom)
    const sc=1+0.12*w; a.scale.set(sc,1,sc);
  });
}

// El final del recorrido espera a que termine la voz (no la corta)
let _endPending=false;
function _endWhenQuiet(){
  if(_endPending) return; _endPending=true;
  const tryEnd=()=>{
    if(!isGameActive){ _endPending=false; return; }
    if(isSpeaking||uiModalOpen){ setTimeout(tryEnd,600); return; }
    _endPending=false; endGame();
  };
  setTimeout(tryEnd,2000);
}

// ─── FASE 49: SALA DE RECOGIDA DE EQUIPAJES ─────────────────
// Detrás de las puertas esmeriladas: dos cintas (la 1 ya terminó; la 2 es la
// de tu vuelo). Al entrar, la cinta 2 arranca con luz y aviso; salen valijas
// de a una y, después de una espera breve, aparece la tuya (azul con cinta
// naranja). Practica la espera con incertidumbre: consejos en pantalla y
// botón para respirar. Si no la agarrás, da la vuelta y vuelve a pasar.
const HALL={ x0:0, x1:30, z0:-162, z1:-192, H:5, doorX:15 };
const BELTS=[ {cx:7, cz:-177, Ls:6, r:1.55, rOut:2.1, rIn:1.0},     // Cinta 1 (Londres, terminada)
              {cx:21,cz:-177, Ls:6, r:1.55, rOut:2.1, rIn:1.0} ];    // Cinta 2 (tu vuelo)
const MY_BAG={ color:0x2457a6, ribbon:0xf08a24, label:'Azul con cinta naranja' };
let _bh=null;    // estado de la sala

function _beltPerim(b){ return 2*b.Ls+2*Math.PI*b.r; }
// Punto del recorrido a la distancia s (x, z y ángulo de avance)
function _beltPoint(b,s){
  const P=_beltPerim(b); s=((s%P)+P)%P;
  const L=b.Ls, h=L/2, arc=Math.PI*b.r;
  if(s<L) return {x:b.cx-h+s, z:b.cz+b.r, a:0};                                   // tramo cercano (hacia +x)
  s-=L; if(s<arc){ const t=s/b.r; return {x:b.cx+h+Math.sin(t)*b.r, z:b.cz+Math.cos(t)*b.r, a:-t}; }
  s-=arc; if(s<L) return {x:b.cx+h-s, z:b.cz-b.r, a:Math.PI};                      // tramo lejano (hacia -x)
  s-=L; const t=s/b.r; return {x:b.cx-h-Math.sin(t)*b.r, z:b.cz-Math.cos(t)*b.r, a:Math.PI-t};
}
function _stadiumShape(L,r){
  const sh=new THREE.Shape(), h=L/2;
  sh.moveTo(-h,-r); sh.lineTo(h,-r); sh.absarc(h,0,r,-Math.PI/2,Math.PI/2,false);
  sh.lineTo(-h,r); sh.absarc(-h,0,r,Math.PI/2,Math.PI*1.5,false);
  return sh;
}
function _stadiumPath(L,r){ const p=new THREE.Path(), h=L/2;
  p.moveTo(-h,-r); p.lineTo(h,-r); p.absarc(h,0,r,-Math.PI/2,Math.PI/2,false); p.lineTo(-h,r); p.absarc(-h,0,r,Math.PI/2,Math.PI*1.5,false); return p; }

function _buildCarousel(b,B,num,active){
  const g=new THREE.Group(); g.position.set(b.cx,0,b.cz); scene.add(g);
  // Base (borde de acero) y cinta de goma en anillo
  const ring=_stadiumShape(b.Ls,b.rOut+0.12); ring.holes.push(_stadiumPath(b.Ls,b.rIn-0.05));
  const base=new THREE.Mesh(new THREE.ExtrudeGeometry(ring,{depth:0.42,bevelEnabled:false}),B(0x8f979f));
  base.rotation.x=-Math.PI/2; base.position.y=0.07; g.add(base);
  const beltT=_arrTex(512,64,(ctx)=>{ ctx.fillStyle='#1f2328'; ctx.fillRect(0,0,512,64); ctx.fillStyle='#3a4048'; for(let x=0;x<512;x+=32) ctx.fillRect(x,0,3,64); });
  beltT.wrapS=beltT.wrapT=THREE.RepeatWrapping; beltT.repeat.set(0.25,0.25);
  const bring=_stadiumShape(b.Ls,b.rOut); bring.holes.push(_stadiumPath(b.Ls,b.rIn));
  const belt=new THREE.Mesh(new THREE.ShapeGeometry(bring,24),B(0xffffff,{map:beltT}));
  belt.rotation.x=-Math.PI/2; belt.position.y=0.5; g.add(belt);
  // Isla central de acero y la boca con cortina de goma por donde salen las valijas
  const isl=new THREE.Mesh(new THREE.ExtrudeGeometry(_stadiumShape(b.Ls,b.rIn),{depth:0.75,bevelEnabled:false}),B(0xb3bac1));
  isl.rotation.x=-Math.PI/2; isl.position.y=0.07; g.add(isl);
  const mouth=new THREE.Mesh(new THREE.BoxGeometry(1.4,1.2,1.0),B(0x3a4149)); mouth.position.set(-b.Ls/2+0.4,1.3,0); g.add(mouth);
  for(let i=0;i<7;i++){ const f=new THREE.Mesh(new THREE.BoxGeometry(0.17,0.62,0.02),B(0x15181c)); f.position.set(-b.Ls/2-0.2+i*0.19,0.92,0.51); g.add(f); }
  // Baliza ámbar (parpadea al arrancar)
  const bea=new THREE.Mesh(new THREE.CylinderGeometry(0.11,0.11,0.2,12),new THREE.MeshBasicMaterial({color:new THREE.Color(0.35,0.22,0.05)}));
  bea.material.userData.dyn=true;   // material propio: no se comparte al optimizar
  bea.position.set(-b.Ls/2+0.4,2.0,0); g.add(bea);
  // Pantalla colgante doble
  const scr=_arrTex(512,192,()=>{}); const sm=new THREE.MeshBasicMaterial({map:scr,toneMapped:false});
  [0,Math.PI].forEach(ry=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(2.4,0.9),sm); p.position.set(0,3.6,0); p.rotation.y=ry; g.add(p); });
  _arrBox(b.cx-0.03,b.cx+0.03,4.05,HALL.H,b.cz-0.03,b.cz+0.03,B(0x5b636c));
  return {g,belt,beltT,bea,scr,num,active,b};
}
function _drawBeltScreen(c,state){
  const ctx=c.scr.image.getContext('2d'), W=512,H=192;
  ctx.fillStyle='#0d1a26'; ctx.fillRect(0,0,W,H);
  ctx.fillStyle='#f2c230'; ctx.font='bold 92px Arial'; ctx.textAlign='left'; ctx.textBaseline='middle'; ctx.fillText(String(c.num),26,H/2);
  ctx.fillStyle='#ffffff'; ctx.font='bold 38px Arial';
  if(c.num===1){ ctx.fillText('BRS 1022 · LONDRES',120,64); ctx.fillStyle='#9fb3c4'; ctx.font='30px Arial'; ctx.fillText('Finalizado · Completed',120,128); }
  else {
    ctx.fillText('3421 · BUENOS AIRES',120,64);
    const txt={wait:['Equipaje en breve','#9fb3c4'],run:['● En cinta · On belt','#5fe08a'],done:['Tu valija: retirada ✓','#5fe08a']}[state]||['','#fff'];
    ctx.fillStyle=txt[1]; ctx.font='bold 32px Arial'; ctx.fillText(txt[0],120,128);
  }
  c.scr.needsUpdate=true;
}
function _buildBag(color,ribbon){
  const g=new THREE.Group();
  const body=new THREE.Mesh(new THREE.BoxGeometry(0.62,0.28,0.44),mkStd(color,0.55,0.05)); body.position.y=0.14; g.add(body);
  const hd=new THREE.Mesh(new THREE.BoxGeometry(0.22,0.04,0.04),mkStd(0x222222,0.6,0)); hd.position.set(0,0.3,0); g.add(hd);
  if(ribbon!=null){ const rb=new THREE.Mesh(new THREE.BoxGeometry(0.07,0.29,0.45),mkStd(ribbon,0.5,0)); rb.position.set(0.12,0.14,0); g.add(rb);
    const tag=new THREE.Mesh(new THREE.BoxGeometry(0.1,0.06,0.01),mkStd(0xffffff,0.6,0)); tag.position.set(-0.24,0.26,0.225); g.add(tag); }
  g.traverse(c=>{ c.userData.arr=true; });
  scene.add(g); return g;
}

function buildBaggageHall(){
  const Hh=HALL, B=(c,o={})=>{ const m=new THREE.MeshBasicMaterial({toneMapped:false,...o}); m.color.set(c).convertSRGBToLinear(); return m; };
  const wallM=B(0xa4abb3), ceilM=B(0xb4bac1), trimM=B(0x5b636c), darkM=B(0x30363d);
  const tileT=_arrTex(256,256,(ctx)=>{ ctx.fillStyle='#8f969e'; ctx.fillRect(0,0,256,256); ctx.strokeStyle='rgba(50,60,70,0.25)'; ctx.lineWidth=3; ctx.strokeRect(0,0,256,256); });
  tileT.wrapS=tileT.wrapT=THREE.RepeatWrapping; tileT.repeat.set(15,15);
  const cxH=(Hh.x0+Hh.x1)/2, czH=(Hh.z0+Hh.z1)/2;
  _arrBox(Hh.x0,Hh.x1,-4.2,0.07,Hh.z1,Hh.z0,B(0xffffff,{map:tileT}));
  _arrBox(Hh.x0,Hh.x1,Hh.H,Hh.H+0.2,Hh.z1,Hh.z0,ceilM);
  const lightM=new THREE.MeshBasicMaterial({color:new THREE.Color(0.95,0.93,0.88)});
  for(let x=Hh.x0+3;x<Hh.x1;x+=6) for(let z=Hh.z0-3;z>Hh.z1;z-=5) _arrBox(x-1.2,x+1.2,Hh.H-0.03,Hh.H-0.01,z-0.5,z+0.5,lightM);
  // Paredes (la sur deja el vano de las puertas que vienen del pasillo)
  _arrBox(Hh.x0-0.15,Hh.x0,0,Hh.H,Hh.z1,Hh.z0,wallM);
  _arrBox(Hh.x1,Hh.x1+0.15,0,Hh.H,Hh.z1,Hh.z0,wallM);
  _arrBox(Hh.x0,13.4,0,Hh.H,Hh.z1-0.15,Hh.z1,wallM); _arrBox(16.6,Hh.x1,0,Hh.H,Hh.z1-0.15,Hh.z1,wallM); _arrBox(13.4,16.6,2.6,Hh.H,Hh.z1-0.15,Hh.z1,wallM); // vano de la salida
  _arrBox(Hh.x0,13.4,0,Hh.H,Hh.z0-0.05,Hh.z0+0.1,wallM);
  _arrBox(16.6,Hh.x1,0,Hh.H,Hh.z0-0.05,Hh.z0+0.1,wallM);
  _arrBox(13.4,16.6,2.6,Hh.H,Hh.z0-0.05,Hh.z0+0.1,wallM);
  _arrBox(Hh.x0,Hh.x1,0,0.12,Hh.z0-0.2,Hh.z0-0.05,trimM);   // zócalo
  // Puertas esmeriladas automáticas (dos hojas que se corren)
  const frost=B(0xdfe9ef,{transparent:true,opacity:0.88});
  const leaves=[-1,1].map(sd=>{ const m=new THREE.Mesh(new THREE.BoxGeometry(1.58,2.58,0.05),frost); m.position.set(Hh.doorX+sd*0.8,1.36,Hh.z0); m.userData.home=m.position.x; m.userData.sd=sd; scene.add(m); return m; });
  _arrPanel(Hh.doorX,3.15,Hh.z0-0.08,3.3,0.8,_arrSignTex([['🧳  Recogida de equipajes',84],['Baggage claim',60,'#ffffff']]),Math.PI);
  // Cintas
  const carousels=BELTS.map((b,i)=>_buildCarousel(b,B,i+1,i===1));
  carousels.forEach(c=>_drawBeltScreen(c,'wait'));
  // Cinta 1: algunas valijas que nadie retiró todavía (quietas)
  [[0.15,0xcc3333],[0.42,0x33aa44],[0.71,0x777777]].forEach(([f,col])=>{ const p=_beltPoint(BELTS[0],_beltPerim(BELTS[0])*f); const bg=_buildBag(col); bg.position.set(p.x,0.5,p.z); bg.rotation.y=p.a; });
  // Tablero de llegadas → cinta (colgante, frente a la entrada)
  const fids=_arrTex(1024,512,(ctx,c)=>{
    ctx.fillStyle='#0d1a26'; ctx.fillRect(0,0,1024,512);
    ctx.fillStyle='#f2c230'; ctx.font='bold 44px Arial'; ctx.textAlign='left'; ctx.fillText('🧳 RECOGIDA DE EQUIPAJES · BAGGAGE CLAIM',30,64);
    ctx.fillStyle='#5b6b7c'; ctx.fillRect(30,88,964,3);
    [['3421','BUENOS AIRES','2','En cinta','#5fe08a'],['1022','LONDRES','1','Finalizado','#9fb3c4'],['0577','LISBOA','3','En breve','#f2c230'],['6203','ROMA','4','En breve','#f2c230']].forEach((r,i)=>{
      const y=150+i*86; ctx.font='bold 40px Arial'; ctx.fillStyle='#ffffff'; ctx.fillText(r[0],30,y); ctx.fillText(r[1],190,y);
      ctx.fillStyle='#f2c230'; ctx.fillText(r[2],620,y); ctx.fillStyle=r[4]; ctx.font='36px Arial'; ctx.fillText(r[3],720,y); });
  });
  [0,Math.PI].forEach(ry=>_arrPanel(8.5,3.5,-165.5+(ry?-0.01:0),4.2,2.1,fids,ry));
  _arrBox(8.5-1.8,8.5-1.76,4.55,Hh.H,-165.52,-165.48,trimM); _arrBox(8.5+1.76,8.5+1.8,4.55,Hh.H,-165.52,-165.48,trimM);
  // Mostrador de asistencia / equipaje perdido (pared este): tranquiliza saber que existe.
  // FASE 55: atendido por Lucía; detrás queda espacio para ella.
  _arrBox(26.9,27.9,0,1.05,-187.5,-184.5,B(0x3d6b8c)); _arrBox(26.8,28.0,1.05,1.12,-187.6,-184.4,B(0xd9dde1));
  _arrBox(26.86,26.9,0.2,0.95,-187.4,-184.6,B(0x7cc4e8));                                  // filete claro del frente
  _arrBox(27.35,27.4,1.12,1.5,-186.6,-186.0,darkM); _arrBox(27.3,27.6,1.12,1.14,-186.45,-186.15,darkM); // monitor
  _arrBox(27.4,27.42,1.16,1.46,-186.57,-186.03,B(0x9fd0f0));
  _arrPanel(Hh.x1-0.03,2.75,-186,3.6,1.2,_arrSignTex([['🛄 Asistencia de equipaje',66,'#ffffff'],['Baggage service · Lost & found',44,'#cfe9f5']],{bg:'#24506b',bar:'#7cc4e8',h:300}),-Math.PI/2);
  const deskAgent=buildCharacter({skin:SKINS[3],hair:HAIRS[1],top:0x3d6b8c,pants:0x2a3442,shoes:0x111111,role:'agent',hatCol:0x24506b,tieCol:0xf08a24,female:true});
  deskAgent.position.set(28.85,0.07,-186); deskAgent.rotation.y=-Math.PI/2;
  deskAgent.userData.isNPC=true; deskAgent.userData.isStaff=true; deskAgent.userData.idlePhase=0.7;
  deskAgent.userData.role='agent'; deskAgent.userData.baseRotY=-Math.PI/2;
  npcs.push(deskAgent); scene.add(deskAgent);
  addInteractable({id:'bag-desk',x:25.9,z:-186,radius:2.2,icon:'🛄',label:'Hablar con Asistencia de equipaje',root:deskAgent,onTrigger:openBagDesk});
  // Carritos portaequipajes (pared oeste) y bancos (pared este)
  for(let i=0;i<5;i++){ const z=-168-i*0.55;
    _arrBox(0.5,1.5,0.15,0.2,z-0.22,z+0.22,trimM); _arrBox(0.5,0.56,0.2,1.0,z-0.22,z+0.22,trimM); _arrBox(1.44,1.5,0.2,0.7,z-0.2,z+0.2,darkM); }
  _arrPanel(Hh.x0+0.03,2.2,-169.2,1.8,0.6,_arrSignTex([['🛒 Carritos · Trolleys',80,'#ffffff']],{h:200}),Math.PI/2);
  [-170,-174].forEach(z=>{ _arrBox(28.6,29.5,0.42,0.5,z-1.2,z+1.2,B(0x6f7d8a)); _arrBox(29.4,29.55,0.5,1.0,z-1.2,z+1.2,B(0x6f7d8a)); [-1,1].forEach(d=>_arrBox(28.7,29.4,0.07,0.42,z+d*1.0-0.04,z+d*1.0+0.04,trimM)); });
  // Salida (Fase 4): puertas cerradas al norte
  // FASE 50: puertas de salida automáticas (se abren con la valija)
  const exitLeaves=[-1,1].map(sd=>{ const m=new THREE.Mesh(new THREE.BoxGeometry(1.58,2.58,0.06),B(0x8796a3)); m.position.set(Hh.doorX+sd*0.8,1.36,Hh.z1-0.07); m.userData.home=m.position.x; m.userData.sd=sd; scene.add(m); return m; });
  _arrPanel(15,3.2,Hh.z1+0.18,4.4,0.9,_arrSignTex([['🚪 Salida · Exit',86],['Nada que declarar · Nothing to declare',46,'#ffffff']]),0);
  // Personas esperando en la cinta 2 (de pie, mirando la cinta)
  const people=[];
  [[18.2,-173.9,0.2],[22.6,-173.8,-0.3],[25.6,-176.4,-1.3],[17.6,-180.3,2.9]].forEach(([x,z,ry],i)=>{
    const p=buildCharacter({skin:SKINS[(i*2)%SKINS.length],hair:HAIRS[(i+2)%HAIRS.length],top:TOPS[(i*5+2)%TOPS.length],pants:PANTS[(i*2)%PANTS.length],role:'civilian'});
    p.position.set(x,0.07,z); p.rotation.y=ry; scene.add(p); people.push(p);
  });
  buildBagRestroom(B);   // FASE 141: baño en la sala de equipajes
  const it=addInteractable({id:'my-bag',x:9999,z:9999,radius:1.9,icon:'🧳',label:'Retirar tu valija',root:null,onTrigger:pickMyBag});
  _bh={ exitLeaves, state:'idle', t:0, leaves, carousels, belt:carousels[1], bags:[], spawned:0, mine:null, mineIdx:0, it, tipT:0, tipI:0, people, beep:0 };
}

// ─── FASE 141: BAÑO EN LA SALA DE EQUIPAJES ─────────────────
// En la esquina suroeste (detrás de la cinta 1), con la entrada mirando a la
// sala: mesada con dos lavabos y espejos, dos boxes y secador de manos. Abre la
// misma pausa de regulación que el baño de Buenos Aires (agua fría, respiración).
// Como el resto de Madrid: materiales sin iluminación y sin luces nuevas.
const WC_M={ x0:0, x1:3.8, z0:-184.6, z1:-192, H:2.9, d0:-187.2, d1:-185.4 };
const WC_BLOCKS=[ [0,3.8,-184.75,-184.45], [3.7,3.9,-192,-187.2], [3.7,3.9,-185.4,-184.45], [0,0.66,-188.95,-185.75], [0,3.3,-192,-190.3] ];
function _wcBlock(pos){
  const r=0.3;
  WC_BLOCKS.forEach(([x0,x1,z0,z1])=>{
    const a=x0-r, b=x1+r, c=z0-r, d=z1+r;
    if(pos.x>a&&pos.x<b&&pos.z>c&&pos.z<d){
      const m=[pos.x-a,b-pos.x,pos.z-c,d-pos.z], k=m.indexOf(Math.min(...m));
      if(k===0) pos.x=a; else if(k===1) pos.x=b; else if(k===2) pos.z=c; else pos.z=d;
    }
  });
}
function buildBagRestroom(B){
  const W=WC_M, cx=(W.x0+W.x1)/2, cz=(W.z0+W.z1)/2;
  const tileT=_arrTex(256,256,(ctx)=>{ ctx.fillStyle='#c9d2d8'; ctx.fillRect(0,0,256,256);
    for(let i=0;i<6;i++) for(let j=0;j<6;j++){ ctx.fillStyle='#eef2f4'; ctx.fillRect(i*42.7+2,j*42.7+2,38.7,38.7); } });
  tileT.wrapS=tileT.wrapT=THREE.RepeatWrapping; tileT.repeat.set(3,2);
  const floorT=_arrTex(256,256,(ctx)=>{ ctx.fillStyle='#8d9aa5'; ctx.fillRect(0,0,256,256);
    for(let i=0;i<4;i++) for(let j=0;j<4;j++){ ctx.fillStyle='#b7c3cc'; ctx.fillRect(i*64+2,j*64+2,60,60); } });
  floorT.wrapS=floorT.wrapT=THREE.RepeatWrapping; floorT.repeat.set(3,6);
  const inM=B(0xffffff,{map:tileT}), outM=B(0x9aa1a9), frontM=B(0x2c4a63), stone=B(0xf3f1ec), chrome=B(0xc5ccd2), white=B(0xffffff), partM=B(0x8fa7b8);
  // Piso, techo y paredes (por dentro, azulejos; por fuera, el gris de la sala)
  _arrBox(W.x0,W.x1,0.07,0.085,W.z1,W.z0,B(0xffffff,{map:floorT}));
  _arrBox(W.x0,W.x1+0.1,W.H,W.H+0.12,W.z1,W.z0+0.1,B(0xeef1f3));
  _arrBox(W.x0+0.02,W.x1-0.1,W.H-0.02,W.H,cz-1.9,cz-0.9,B(0xfbfcff)); _arrBox(W.x0+0.6,W.x1-0.6,W.H-0.02,W.H,cz+0.9,cz+1.9,B(0xfbfcff)); // paneles de luz
  _arrBox(W.x0,W.x1,0,W.H,W.z0-0.06,W.z0,inM); _arrBox(W.x0,W.x1+0.1,0,W.H,W.z0,W.z0+0.1,outM);                 // pared norte
  _arrBox(W.x0+0.01,W.x0+0.05,0,W.H,W.z1,W.z0,inM); _arrBox(W.x0,W.x1,0,W.H,W.z1+0.01,W.z1+0.05,inM);           // oeste y sur (de la sala)
  _arrBox(W.x1-0.06,W.x1,0,W.H,W.z1,W.d0,inM); _arrBox(W.x1-0.06,W.x1,0,W.H,W.d1,W.z0,inM);                     // este por dentro
  _arrBox(W.x1,W.x1+0.1,0,W.H,W.z1,W.d0,frontM); _arrBox(W.x1,W.x1+0.1,0,W.H,W.d1,W.z0+0.1,frontM);             // frente azul
  _arrBox(W.x1-0.06,W.x1+0.1,2.3,W.H,W.d0,W.d1,frontM);                                                        // dintel
  // Carteles: sobre la entrada y en la cara norte (se ve al entrar a la sala)
  const pt=_pictoTex(); pt.encoding=THREE.sRGBEncoding;
  _arrPanel(W.x1+0.11,2.6,(W.d0+W.d1)/2,1.6,0.62,pt,Math.PI/2);
  _arrPanel(cx,2.35,W.z0+0.11,2.2,0.86,pt,0);
  // Mesada con dos lavabos y espejos (pared oeste)
  _arrBox(W.x0,W.x0+0.64,0.85,0.93,-188.9,-185.8,stone);
  _arrBox(W.x0,W.x0+0.58,0.07,0.85,-188.85,-185.85,B(0x7b8a96));
  [-186.6,-188.1].forEach(z=>{
    const bowl=new THREE.Mesh(new THREE.SphereGeometry(0.2,16,10,0,Math.PI*2,0,Math.PI/2),white); bowl.scale.set(1,0.45,1.2); bowl.rotation.x=Math.PI; bowl.position.set(W.x0+0.36,0.99,z); scene.add(bowl);
    _arrBox(W.x0+0.1,W.x0+0.14,0.93,1.15,z-0.02,z+0.02,chrome); _arrBox(W.x0+0.1,W.x0+0.26,1.12,1.15,z-0.015,z+0.015,chrome);   // grifo
    _arrBox(W.x0+0.05,W.x0+0.08,1.3,2.35,z-0.5,z+0.5,chrome); _arrBox(W.x0+0.08,W.x0+0.09,1.35,2.3,z-0.45,z+0.45,B(0xcfdce4));   // espejo
  });
  _arrBox(W.x1-0.38,W.x1-0.12,1.1,1.45,W.z0-0.28,W.z0-0.06,chrome);                                           // secador de manos
  // Dos boxes al fondo, con puerta y luz verde de "libre"
  const doorM=B(0x6f8ea3), freeM=new THREE.MeshBasicMaterial({color:new THREE.Color(0.18,0.9,0.6)});
  [[W.x0,1.62],[1.62,3.24]].forEach(([a,b])=>{
    _arrBox(b-0.03,b+0.02,0.25,2.2,W.z1,-190.35,partM);                                                       // tabique
    _arrBox(a+0.05,a+0.5,0.25,2.2,-190.38,-190.32,partM);                                                     // panel al lado de la puerta
    _arrBox(a+0.52,b-0.04,0.27,2.18,-190.4,-190.34,doorM);                                                    // puerta
    _arrBox(b-0.2,b-0.1,1.18,1.23,-190.43,-190.4,freeM);                                                     // indicador
    const wc=new THREE.Mesh(new THREE.CylinderGeometry(0.19,0.16,0.4,14),white); wc.position.set((a+b)/2,0.27,W.z1+0.45); scene.add(wc);
    _arrBox((a+b)/2-0.2,(a+b)/2+0.2,0.47,0.85,W.z1+0.06,W.z1+0.24,white);
  });
  addInteractable({id:'mad-restroom-sink',x:1.25,z:-187.35,radius:1.3,icon:'💧',label:'Pausa en el lavabo',root:null,onTrigger:openRestroomModal});
  addInteractable({id:'mad-restroom-box',x:1.6,z:-189.7,radius:1.0,icon:'🚪',label:'Entrar a un box',root:null,onTrigger:openRestroomModal});
}

// ── Lógica de la sala ──
const BAG_TIPS=[
  'Es normal que tarde: las valijas salen de a una.',
  'Probá nombrar 5 cosas que ves y 4 que escuchás.',
  'Respirá lento: inhalá en 4… exhalá en 8.',
  'Si no aparece, el mostrador de Equipaje perdido te ayuda.',
  'Nadie se va a llevar tu valija: tiene tu etiqueta 3421-14C.'
];
function _inBagHall(){ const p=camera.position; return p.z<HALL.z0-0.3&&p.z>HALL.z1&&p.x>HALL.x0&&p.x<HALL.x1; }
function _bagHud(ico,title,text,showBreath){
  const h=document.getElementById('bag-hud'); if(!h) return;
  h.classList.remove('hidden');
  h.querySelector('.bh-ico').textContent=ico; h.querySelector('.bh-title').textContent=title; h.querySelector('.bh-text').textContent=text;
  h.querySelector('#btn-bag-breath').classList.toggle('hidden',!showBreath);
}
function _startBelt(){
  const s=_bh; s.state='beacon'; s.t=0;
  // Aviso sonoro corto (tres tonos suaves) y luz ámbar
  const out=_uiOut(); if(out){ const t=audioCtx.currentTime+0.05; [0,0.55,1.1].forEach(d=>_tone(out,523.25,t+d,0.35,0.05,'triangle')); }
  _bagHud('🟠','La cinta 2 arranca','Fijate la luz ámbar: ya empiezan a salir las valijas.',false);
  if(audioEnabled&&audioCtx&&!_paSrc) playAnnouncement('AP12-cinta-2'); else queueAnnouncement('AP12-cinta-2',3);
  s.voice=0; s.readyMine=false;
}
function _spawnBag(isMine){
  const s=_bh, b=s.belt.b;
  const cols=[0xcc3333,0x33aa44,0x999999,0x222222,0x7a3fa0,0xd4a017,0x1e8c8c,0x8b5a2b,0xb03060,0x3355cc];
  const g=isMine?_buildBag(MY_BAG.color,MY_BAG.ribbon):_buildBag(cols[(s.spawned*3)%cols.length]);
  const startS=_beltPerim(b)-0.9;  // sale por la boca de la isla
  g.scale.setScalar(0.2);
  const bag={g,s:startS,age:0,mine:!!isMine,laps:0};
  s.bags.push(bag); s.spawned++;
  if(isMine) s.mine=bag;
}
function updateBaggageHall(delta,t){
  const s=_bh; if(!s) return;
  const p=camera.position;
  // Puertas automáticas
  const near=Math.hypot(p.x-HALL.doorX,p.z-HALL.z0)<4.2;
  s.leaves.forEach(l=>{ const tx=l.userData.home+(near?l.userData.sd*1.5:0); l.position.x+=(tx-l.position.x)*Math.min(1,delta*3); });
  // Cintas: textura que corre
  const running=s.state==='run'||s.state==='mine'||s.state==='done';
  const speed=calmMode?0.35:0.45;
  if(running) s.belt.beltT.offset.x-=delta*speed*0.25;
  const inHall=_inBagHall();
  if(s.state==='idle'&&inHall){ s.state='wait'; s.t=0; _bagHud('🧳','Cinta 2 · Vuelo 3421','Tu valija: '+MY_BAG.label.toLowerCase()+'. La cinta arranca en unos segundos.',false); }
  if(isPaused) return;
  s.t+=delta;
  if(s.state==='wait'){
    const arrIdx=ZONE_DATA.findIndex(z=>z.id==='arrival');
    if(!s.entrada&&s.t>2&&!isSpeaking&&visitedZones.has(arrIdx)){ s.entrada=true; s.tEntrada=s.t; playVoice('bag-entrada'); }
    if(s.entrada&&!isSpeaking&&s.t>s.tEntrada+(calmMode?2:3)) _startBelt();
    if(!s.entrada&&s.t>14) s.entrada=true, s.tEntrada=s.t;   // por si no se activó la zona: igual avanza
  }
  if(s.state==='beacon'){
    s.belt.bea.material.color.setRGB(...(Math.sin(t*9)>0?[1.6,0.9,0.15]:[0.35,0.22,0.05]));
    if(s.t>3.5){ s.state='run'; s.t=0; s.nextSpawn=0; _drawBeltScreen(s.belt,'run'); s.mineIdx=calmMode?3:6;
      _bagHud('⏳','La espera de la valija',BAG_TIPS[0],true); s.tipT=0; s.tipI=0; }
  }
  if(running){
    if(s.state==='run'){
      s.belt.bea.material.color.setRGB(1.4,0.8,0.12);
      s.nextSpawn-=delta;
      // Voz durante la espera: 5-4-3, luego (no en Modo Calma) respiración; recién después sale tu valija
      if(s.voice===0&&s.t>4&&!_paSrc&&!isSpeaking){ s.voice=1; playVoice('bag-espera'); }
      else if(s.voice===1&&!isSpeaking){ if(calmMode){ s.voice=3; s.readyMine=true; } else { s.voice=2; playVoice('bag-espera-larga'); } }
      else if(s.voice===2&&!isSpeaking){ s.voice=3; s.readyMine=true; }
      if(s.voice===0&&s.t>24) s.voice=1;            // si el anuncio no terminó, no esperar más
      if(s.nextSpawn<=0&&s.bags.length<10&&(s.mine?s.spawned<s.mineSpawn+4:true)){
        const mineNow=!s.mine&&s.readyMine;
        _spawnBag(mineNow); if(mineNow) s.mineSpawn=s.spawned;
        s.nextSpawn=calmMode?2.6:3.4;
      }
      s.tipT+=delta; if(s.tipT>8&&!s.mine){ s.tipT=0; s.tipI=(s.tipI+1)%BAG_TIPS.length; _bagHud('⏳','La espera de la valija',BAG_TIPS[s.tipI],true); }
    }
    const b=s.belt.b, P=_beltPerim(b);
    s.bags.forEach(bag=>{
      bag.age+=delta; const prev=bag.s; bag.s+=delta*speed; if(bag.s>=P){ bag.s-=P; bag.laps++; }
      const k=Math.min(1,0.2+bag.age*1.6); bag.g.scale.setScalar(k);
      const q=_beltPoint(b,bag.s); bag.g.position.set(q.x,0.5,q.z); bag.g.rotation.y=q.a;
    });
    // Otros pasajeros retiran valijas de vez en cuando (la cinta no se llena)
    if(s.bags.length>5&&Math.random()<delta*0.12){ const k=s.bags.findIndex(x=>!x.mine&&x.age>12); if(k>=0){ scene.remove(s.bags[k].g); s.bags.splice(k,1); } }
    // Tu valija: aviso al aparecer, interacción mientras pasa cerca
    if(s.mine&&s.state==='run'&&s.mine.age>1.2){ s.state='mine'; playUiTone('success');
      playVoice('bag-aparece');
      _bagHud('👀','¡Ahí viene tu valija!',MY_BAG.label+'. Acercate a la cinta y '+(isMobile?'tocá el aviso 🧳.':'presioná E.'),false); }
    if(s.state==='mine'&&s.mine){ s.it.x=s.mine.g.position.x; s.it.z=s.mine.g.position.z;
      if(s.mine.laps>0&&!s.mine._lapMsg){ s.mine._lapMsg=true; showToast('🔄 No pasa nada: la cinta da la vuelta y tu valija vuelve a pasar.'); if(!isSpeaking) playVoice('bag-vuelta'); } }
  }
  // Fuera de la sala, el cartel se oculta
  const hud=document.getElementById('bag-hud');
  if(hud&&!inHall&&!hud.classList.contains('hidden')) hud.classList.add('hidden');
  else if(hud&&inHall&&s.state!=='idle'&&s.state!=='done'&&hud.classList.contains('hidden')) hud.classList.remove('hidden');
}
function pickMyBag(){
  const s=_bh; if(!s||!s.mine||s.state!=='mine') return;
  _collectBag(false);
}
// Retirada de la valija: desde la cinta (viaDesk=false) o entregada en Asistencia
function _collectBag(viaDesk){
  const s=_bh; if(!s||s.state==='done') return;
  if(s.mine){ scene.remove(s.mine.g); s.bags.splice(s.bags.indexOf(s.mine),1); s.mine=null; }
  s.state='done'; s.it.x=s.it.z=9999;
  playUiTone('success'); logInteraction('equipaje',viaDesk?'entregada en asistencia':'retirada');
  if(!viaDesk) playVoice('bag-retirada');
  _drawBeltScreen(s.belt,'done');
  if(viaDesk) _bagHud('✅','¡Valija entregada!','Lucía verificó tu etiqueta y te la entregó. Ahora, la salida.',false);
  else _bagHud('✅','¡Valija retirada!','Lo lograste: esperaste con calma y la reconociste. Ahora, la salida.',false);
  setTimeout(()=>{ const h=document.getElementById('bag-hud'); if(h&&_bh.state==='done') h.classList.add('hidden'); },6000);
  document.body.classList.add('has-bag');
  setTimeout(()=>{ if(_bh&&_bh.state==='done'&&isGameActive) showToast('🚪 Seguí hacia la Salida: con tu valija, la puerta se abre.'); },6500);
  setTimeout(()=>{ if(!window.AERO_PLAY_APP&&_bh&&_bh.state==='done'&&isGameActive&&_inBagHall()&&!uiModalOpen) showToast('💙 Si AeroCalma te ayudó, junto a la salida podés hacer un aporte voluntario.'); },13000);
}
// ── FASE 55: Asistencia de equipaje (modal guiado) ──
// Verifica la etiqueta contra el ticket. Si la valija todavía no salió,
// tranquiliza y propone esperarla en la cinta (la práctica de la espera),
// pero deja elegir que te la entreguen en el mostrador.
let _bdTimer=null;
function _bdEl(id){ return document.getElementById(id); }
function _bdShow(ids){ ['btn-bagdesk-verify','btn-bagdesk-give','btn-bagdesk-done'].forEach(id=>_bdEl(id).classList.toggle('hidden',!ids.includes(id))); }
function openBagDesk(){
  clearInterval(_bdTimer); clearTimeout(_bdTimer);
  const box=_bdEl('bagdesk-modal').querySelector('.interact-box');
  box.classList.remove('bagdesk-checking','bagdesk-ok');
  _bdEl('bd-fill').style.width='0%';
  _bdEl('bagdesk-title').textContent='Hola, soy Lucía';
  _bdEl('bagdesk-note').classList.add('hidden');
  _bdEl('bagdesk-step').textContent=_hasBag()
    ?'¿Querés que confirmemos que esa valija es la tuya? Comparo la etiqueta con tu ticket de vuelo.'
    :'Te ayudo con tu equipaje. Primero comparo la etiqueta de tu valija con tu ticket de vuelo.';
  _bdShow(['btn-bagdesk-verify']);
  openUiModal('bagdesk-modal');
}
function verifyBagDesk(){
  const box=_bdEl('bagdesk-modal').querySelector('.interact-box');
  _bdShow([]); box.classList.add('bagdesk-checking');
  _bdEl('bagdesk-step').textContent='Verificando etiqueta de equipaje con el ticket de vuelo…';
  const dur=calmMode?3200:2600, t0=performance.now();
  clearInterval(_bdTimer);
  _bdTimer=setInterval(()=>{
    const pct=Math.min(100,(performance.now()-t0)/dur*100); _bdEl('bd-fill').style.width=pct+'%';
    if(pct<100) return;
    clearInterval(_bdTimer);
    box.classList.remove('bagdesk-checking'); box.classList.add('bagdesk-ok'); playUiTone('success');
    _bdEl('bagdesk-step').textContent='✓ La etiqueta 3421-14C coincide con tu ticket: vuelo 3421, asiento 14C.';
    _bdTimer=setTimeout(_bagDeskResult,1300);
  },100);
}
function _bagDeskResult(){
  if(_hasBag()){ _bagDeskSuccess(); return; }
  const onBelt=_bh&&_bh.state==='mine';
  _bdEl('bagdesk-title').textContent=onBelt?'Tu valija ya está en la cinta':'Tu valija está en camino';
  _bdEl('bagdesk-step').textContent=onBelt
    ?'Está dando vueltas en la cinta 2: azul, con la cinta naranja. Podés retirarla ahí o, si preferís, te la acerco yo.'
    :'Está registrada y sale por la cinta 2. Todo está en orden: solo hay que esperar un poco. Si preferís no esperar, te la acerco yo.';
  _bdEl('bagdesk-note').textContent='Esperar sin saber exactamente cuándo es incómodo, y está bien sentirlo. Respirá lento mientras mirás la cinta.';
  _bdEl('bagdesk-note').classList.remove('hidden');
  _bdEl('btn-bagdesk-done').textContent=onBelt?'Voy a la cinta':'Espero en la cinta';
  _bdShow(['btn-bagdesk-done','btn-bagdesk-give']);
}
function _bagDeskSuccess(){
  const had=_hasBag();
  if(!had) _collectBag(true);
  _bdEl('bagdesk-title').textContent=had?'Equipaje verificado':'¡Equipaje entregado!';
  _bdEl('bagdesk-step').textContent=(had?'Equipaje verificado con éxito: es tuyo. ':'Equipaje entregado con éxito. ')+'Completaste todo el recorrido del viaje de forma segura. ¡Felicitaciones!';
  _bdEl('bagdesk-note').textContent='Solo queda cruzar la salida «Nada que declarar»: del otro lado te esperan.';
  _bdEl('bagdesk-note').classList.remove('hidden');
  _bdEl('btn-bagdesk-done').textContent='Ir a la salida';
  _bdShow(['btn-bagdesk-done']);
  logInteraction('asistencia equipaje',had?'verificado':'entregado');
}
function closeBagDesk(){ clearInterval(_bdTimer); clearTimeout(_bdTimer); closeUiModal('bagdesk-modal'); }

function _resetBaggageHall(){
  _arrpReset();   // FASE 139
  const s=_bh; if(!s) return;
  s.bags.forEach(b=>scene.remove(b.g)); s.bags=[]; s.mine=null; s.spawned=0; s.state='idle'; s.t=0;
  s.entrada=false; s.voice=0; s.readyMine=false; s.mineSpawn=0;
  s.it.x=s.it.z=9999; _drawBeltScreen(s.belt,'wait'); s.belt.bea.material.color.setRGB(0.35,0.22,0.05);
  const h=document.getElementById('bag-hud'); if(h) h.classList.add('hidden');
  document.body.classList.remove('has-bag');
  if(_ex){ _ex.final=false; _ex.aduana=false; }
}
// Sala: límites (rectángulo) y las cintas como obstáculos
function _bagHallBlock(pos){
  BELTS.forEach(b=>{
    const qx=Math.max(b.cx-b.Ls/2,Math.min(b.cx+b.Ls/2,pos.x)), dx=pos.x-qx, dz=pos.z-b.cz, d=Math.hypot(dx,dz), R=b.rOut+0.42;
    if(d<R){ const k=d>1e-4?R/d:0; pos.x=qx+(d>1e-4?dx*k:0); pos.z=b.cz+(d>1e-4?dz*k:R); }
  });
}

// ─── FASE 139: DESEMBARQUE Y SALA DE EQUIPAJES ACOMPAÑADOS ────
// Otros pasajeros del vuelo 3421 bajan con vos: algunos ya van adelante por la
// manga y otros salen del avión detrás. Por el pasillo caminan (o se quedan
// parados en la cinta caminadora), entran a la sala y esperan alrededor de la
// cinta 2. Cuando salen las valijas, de a uno retiran la suya y se van por la
// salida. Si venís atrás, se corren a un costado para dejarte pasar; si estás
// adelante, esperan. Hasta que retirás tu valija siempre queda gente esperando.
const ARRP={ list:[], active:[], queue:[], group:null, started:false, spots:[], spawnT:0, pickT:8, exitNear:false };
const ARRP_LANE=-172.3, ARRP_EXIT=[[15,-191.4],[15,-196.6]];
function _arrpMain(ride){
  const P=[[-1.3,-128],[13.9,-128.35]];
  if(ride) P.push([16.25,-130.6],[16.25,-157.2]); else P.push([14.0,-130.2],[14.0,-158.6]);
  P.push([15,-160.6],[15,-164.2]);
  return P;
}
// Lugares para esperar alrededor de la cinta 2 (sin pisar a quienes ya están)
function _arrpSpots(){
  const b=BELTS[1], h=b.Ls/2, ring={cx:b.cx,cz:b.cz,Ls:b.Ls,r:b.rOut+0.62};
  const per=_beltPerim(ring), taken=((_bh&&_bh.people)||[]).map(p=>[p.position.x,p.position.z]), out=[];
  for(let d=0.25;d<per;d+=0.45){
    const q=_beltPoint(ring,d);
    if(q.x<16.7) continue;                                         // el paso entre las cintas queda libre
    if(taken.some(([x,z])=>Math.hypot(x-q.x,z-q.z)<0.95)) continue;
    taken.push([q.x,q.z]);
    const side=q.z>b.cz+0.4?0:(q.x>b.cx+h-0.1?1:2);                // 0 frente a la entrada · 1 este · 2 fondo
    const qx=Math.max(b.cx-h,Math.min(b.cx+h,q.x));
    out.push({x:q.x,z:q.z,side,ry:Math.atan2(qx-q.x,b.cz-q.z)});
  }
  // Repartidos: frente a la entrada, fondo y extremo este, alternando (del centro hacia afuera)
  const bySide=[0,1,2].map(sd=>out.filter(o=>o.side===sd).sort((a,c)=>Math.abs(a.x-21.3)-Math.abs(c.x-21.3)));
  const mix=[]; for(let i=0;mix.length<out.length;i++) [0,0,2,1].forEach(sd=>{ const o=bySide[sd].shift(); if(o) mix.push(o); });
  return mix;
}
function _arrpToSpot(sp){
  if(sp.side===0) return [[sp.x,ARRP_LANE],[sp.x,sp.z]];
  if(sp.side===1) return [[27.3,ARRP_LANE],[27.3,sp.z],[sp.x,sp.z]];
  return [[15.2,-168],[15.2,-180.9],[sp.x,-180.9],[sp.x,sp.z]];
}
function _arrpToExit(sp){
  if(sp.side===0) return [[sp.x,ARRP_LANE],[15.2,ARRP_LANE],[15.2,-189.3],...ARRP_EXIT];
  if(sp.side===1) return [[27.3,sp.z],[27.3,-181.6],[16.2,-189.3],...ARRP_EXIT];
  return [[sp.x,-181.2],[16.2,-189.3],...ARRP_EXIT];
}
function buildArrivalPax(){
  let seed=139; const rnd=()=>{ seed=(seed*16807)%2147483647; return (seed-1)/2147483646; };
  const n=isMobile?5:10;
  ARRP.group=new THREE.Group(); ARRP.group.visible=false; scene.add(ARRP.group);   // oculto: Madrid lo maneja esta sección
  for(let i=0;i<n;i++){
    const kid=!isMobile&&i===4;                                    // una nena que viaja con su mamá (va detrás)
    const o=_paxGlbOpts(rnd,300+i,kid);   // FASE 140: también el modelo nuevo y sus colores
    if(kid){ o.female=true; o.hairStyle='ponytail'; o.glb={model:'W_Casual',col:_paxGlbCol('W_Casual',rnd,false)}; }
    if(i===3){ o.female=true; o.extra='scarf'; if(o.glb.model[0]!=='W') o.glb={model:'W_Formal',col:_paxGlbCol('W_Formal',rnd,false)}; }
    const g=buildCharacter({...o,noBag:kid});
    _paxDress(g,o);
    const carry=kid?(i%2?1:2):[0,1,2,0,2,1,0,2,0,1][i];
    if(!kid) _paxCarry(g,carry,i+7); else { const bp=new THREE.Mesh(new THREE.BoxGeometry(0.24,0.3,0.12),mkStd(0xe0a3b8,0.8,0)); bp.position.set(0,1.12,-0.2); bp.userData.keep=true; g.add(bp); }
    const S=kid?PAX_SCALE.kid:PAX_SCALE.adult; g.scale.set(S[0],S[1],S[2]);
    g.visible=false; ARRP.group.add(g);
    ARRP.list.push({ g, o, kid, carry:kid?1:carry, ride:!kid&&i!==3&&i%3===1, pace:kid?1:0.92+rnd()*0.18,
      latBase:(rnd()-0.5)*0.3, phase:rnd()*6.28, state:'idle', pts:[], seg:0, u:0, D:0, lat:0, ph:0, t:0, spot:null, bag:null, fixed:[] });
  }
}
// FASE 140: cuando cargan los modelos nuevos, quienes bajan con vos los usan
function _arrpUpgrade(){
  ARRP.list.forEach((w,i)=>{
    if(w.g.userData.glb||!_paxGlbWalker(w.g,w.o,50+i,w.kid)) return;
    w.g.userData.glbPose=(G)=>{ const k=w.reachK||0; if(k<0.05) return;
      const sd=w.hand<0?'R':'L', out=sd==='L'?1:-1; _aimBone(G,'UpperArm'+sd,_pd.set(out*0.15,-1+0.55*k,0.1+0.75*k)); };
  });
  // Las 4 personas que ya esperaban en la cinta 2 también pasan al modelo nuevo
  ((_bh&&_bh.people)||[]).forEach((p,i)=>{ if(p.userData.glb) return; const m=PAXG_MODELS[(i*4+1)%PAXG_MODELS.length];
    _attachGlbNPC(p,_paxGL[m],m,90+i); if(p.userData.glb) p.scale.setScalar(1); });
}
function _arrpSetPath(w,P){ w.pts=P.map(([x,z])=>new THREE.Vector2(x,z)); w.seg=0; w.u=0; }
function _arrpAdvance(w,dist){
  while(dist>0&&w.seg<w.pts.length-1){
    const L=w.pts[w.seg].distanceTo(w.pts[w.seg+1]), rem=L-w.u;
    if(dist<rem){ w.u+=dist; dist=0; } else { dist-=rem; w.seg++; w.u=0; }
  }
}
function _arrpBase(w){
  const i=Math.min(w.seg,w.pts.length-2), A=w.pts[i], B=w.pts[i+1], L=A.distanceTo(B)||1;
  const hx=(B.x-A.x)/L, hz=(B.y-A.y)/L, u=w.seg>=w.pts.length-1?L:w.u;
  return { x:A.x+hx*u, z:A.y+hz*u, hx, hz };
}
function _arrpShow(w){ const b=_arrpBase(w); w.g.position.set(b.x,0.07,b.z); w.g.rotation.y=Math.atan2(b.hx,b.hz); w.g.visible=true; }
function _arrpStart(){
  ARRP.started=true; ARRP.spots=_arrpSpots(); ARRP.pickT=calmMode?10:7; ARRP.spawnT=2.5;
  const cam=camera.position, atDoor=cam.x<4&&Math.abs(cam.z-ARR.jetZ)<2;
  const lim=calmMode?(isMobile?3:5):ARRP.list.length;
  ARRP.active=ARRP.list.slice(0,Math.min(lim,ARRP.spots.length));
  ARRP.active.forEach((w,i)=>{
    w.spot=ARRP.spots[i]; w.lat=w.latBase; w.D=0; w.ph=0; w.t=0; w.follow=null;
    const M=_arrpMain(w.ride); w.mainSegs=M.length-1;
    _arrpSetPath(w,[...M,..._arrpToSpot(w.spot)]);
  });
  if(atDoor){
    // Algunos ya van adelante por la manga; el resto sale del avión detrás tuyo
    const nAhead=Math.ceil(ARRP.active.length*0.4), D0=[3.3,5.7,8.4,11.2,14.2];
    ARRP.active.forEach((w,i)=>{ if(i<nAhead){ _arrpAdvance(w,D0[i]); w.D=D0[i]; w.state='walk'; _arrpShow(w); } });
    ARRP.queue=ARRP.active.slice(nAhead);
  } else {
    // Llegaste por otro camino (menú): ya están esperando en la cinta
    ARRP.active.forEach(w=>{ w.state='wait'; w.g.position.set(w.spot.x,0.07,w.spot.z); w.g.rotation.y=w.spot.ry; w.g.visible=true; });
    ARRP.queue=[];
  }
}
function _arrpReset(){
  ARRP.list.forEach(w=>{
    if(w.bag){ w.g.remove(w.bag.g); w.bag=null; }
    w.fixed.forEach(c=>{ c.userData.isArm=true; c.rotation.set(0,0,0); }); w.fixed=[];
    w.state='idle'; w.g.visible=false; w.follow=null;
    const hg=w.g.userData.headGroup; if(hg) hg.rotation.set(0,0,0);
  });
  ARRP.active=[]; ARRP.queue=[]; ARRP.started=false; ARRP.exitNear=false;
  if(ARRP.group) ARRP.group.visible=false;
}
// Retira su valija de la cinta 2
function _arrpTryPick(){
  const s=_bh; if(!s) return false;
  const waiting=ARRP.active.filter(w=>w.state==='wait'&&!w.kid);
  if(!_hasBag()&&waiting.length<=Math.ceil(ARRP.active.length*0.5)) return false;   // hasta que retirás la tuya, queda al menos la mitad
  let best=null,bd=1.4;
  waiting.forEach(w=>{ s.bags.forEach(bag=>{ if(bag.mine||bag.age<4) return;
    const d=Math.hypot(bag.g.position.x-w.g.position.x,bag.g.position.z-w.g.position.z); if(d<bd){ bd=d; best=[w,bag]; } }); });
  if(!best) return false;
  const [w,bag]=best;
  s.bags.splice(s.bags.indexOf(bag),1);
  w.bag=bag; w.state='grab'; w.t=0; w.hand=w.carry===0?1:-1;      // con valija de mano, usa la otra mano
  const kid=ARRP.active[ARRP.active.indexOf(w)+1];                // la nena se va con su mamá
  if(kid&&kid.kid&&kid.state==='wait') kid.follow=w;
  return true;
}
function _arrpAttachBag(w){
  const bg=w.bag.g, S=w.g.scale, sd=w.hand;
  w.g.add(bg);
  bg.position.set(sd*0.42+0.15/S.x,0.33/S.y,-0.06); bg.rotation.set(0,0,Math.PI/2);
  bg.scale.set(1/S.x,1/S.y,1/S.z);
  w.g.children.forEach(c=>{ if(c.userData.isArm&&c.userData.side===sd){ c.userData.isArm=false; c.rotation.set(0.12,0,-sd*0.12); w.fixed.push(c); } });
}
function _arrpStep(w,delta,t,cam){
  const g=w.g, hg=g.userData.headGroup;
  if(w.state==='walk'||w.state==='leave'){
    const b=_arrpBase(w);
    const px=cam.x-b.x, pz=cam.z-b.z, along=px*b.hx+pz*b.hz, side=-px*b.hz+pz*b.hx;
    const onBelt=w.ride&&w.state==='walk'&&w.seg===2;            // parado en la cinta caminadora
    let spd=onBelt?0.9:(calmMode?0.9:1.12)*w.pace;
    let latT=(w.state==='walk'&&w.seg<w.mainSegs)?w.latBase:0;
    if(!onBelt&&along<0&&along>-3.2&&Math.abs(side)<1.3){ latT=(side>0?-1:1)*0.55; spd*=0.75; }   // venís atrás: se corre
    if(!onBelt&&along>-0.5&&along<1.8&&Math.abs(side-latT)<0.62){                                 // estás adelante: te esquiva o espera
      const lim=(w.state==='walk'&&w.seg===0)?0.6:0.9, alt=side+(side>0?-0.72:0.72);
      if(Math.abs(alt)<=lim) latT=alt; else if(along>0) spd=0;
    }
    if(!onBelt&&along>0&&along<1.25&&Math.abs(side-w.lat)<0.55) spd=Math.min(spd,0.25);
    if(w.state==='walk'&&w.seg<w.mainSegs) for(const o of ARRP.active){
      if(o===w||o.state!=='walk'||!o.g.visible||o.seg>=o.mainSegs) continue;
      const gap=o.D-w.D; if(gap>0&&gap<1.25&&Math.abs(o.lat-w.lat)<0.5) spd=Math.min(spd,Math.max(0,(gap-0.75)*2.2));
    }
    if(w.follow&&w.state==='leave'){ const f=w.follow.g.position, d=Math.hypot(f.x-g.position.x,f.z-g.position.z); if(d<1.0) spd=Math.min(spd,Math.max(0,(d-0.7)*3)); }
    const step=spd*delta; _arrpAdvance(w,step); w.D+=step;
    w.lat+=(latT-w.lat)*Math.min(1,delta*2.5);
    const nb=_arrpBase(w), tx=nb.x-nb.hz*w.lat, tz=nb.z+nb.hx*w.lat, k=Math.min(1,delta*7);
    g.position.x+=(tx-g.position.x)*k; g.position.z+=(tz-g.position.z)*k;
    g.rotation.y=_lerpAngle(g.rotation.y,Math.atan2(nb.hx,nb.hz),Math.min(1,delta*5));
    if(step>0.0005&&!onBelt){ w.ph+=step*4.2; _walkPose(g,w.ph,1); } else _relaxPose(g,0.85);
    g.userData.glbStill=onBelt;
    if(hg){ hg.rotation.y*=0.92; hg.rotation.x*=0.92; }
    if(w.seg>=w.pts.length-1&&Math.hypot(tx-g.position.x,tz-g.position.z)<0.04){
      if(w.state==='walk'){ w.state='wait'; w.t=0; }
      else { w.state='gone'; g.visible=false; }
    }
  } else if(w.state==='wait'){
    w.t+=delta;
    g.rotation.y=_lerpAngle(g.rotation.y,w.spot.ry+Math.sin(t*0.21+w.phase)*0.12,Math.min(1,delta*2));
    _relaxPose(g,0.9);
    if(hg){ const a=calmMode?0.5:1;                                 // mira la cinta, a los costados, a la boca de salida
      hg.rotation.y+=((Math.sin(t*0.33+w.phase*2)*0.42+Math.sin(t*0.11+w.phase)*0.2)*a-hg.rotation.y)*Math.min(1,delta*2);
      hg.rotation.x+=((0.1+Math.sin(t*0.23+w.phase)*0.05)-hg.rotation.x)*Math.min(1,delta*2); }
    if(w.follow&&w.follow.state==='leave'&&w.t>0.5){ w.state='leave'; _arrpSetPath(w,[[g.position.x,g.position.z],..._arrpToExit(w.spot)]); }
  } else if(w.state==='grab'){                                      // se acerca, se inclina y toma la valija
    w.t+=delta; const bp=w.bag.g.position;
    if(!w.bag.held) g.rotation.y=_lerpAngle(g.rotation.y,Math.atan2(bp.x-g.position.x,bp.z-g.position.z),Math.min(1,delta*5));
    const k=Math.sin(Math.min(1,w.t/1.3)*Math.PI); w.reachK=k;
    g.children.forEach(c=>{ if(c.userData.isArm&&c.userData.side===w.hand){ c.rotation.x=-0.9*k; const j=_joint(c); if(j) j.rotation.x=-0.3*k; } });
    if(w.t>0.65&&!w.bag.held){ w.bag.held=true; _arrpAttachBag(w); }
    if(w.t>1.3){ w.state='leave'; w.t=0; w.reachK=0; _arrpSetPath(w,[[g.position.x,g.position.z],..._arrpToExit(w.spot)]); }
  }
}
function updateArrivalPax(delta,t){
  if(!ARRP.group) return;
  const cam=camera.position;
  if(!ARRP.started){ if(isGameActive&&cam.z<ARR.regionZ) _arrpStart(); else return; }
  else if(cam.z>ARR.regionZ+8){ _arrpReset(); return; }              // volviste al inicio
  ARRP.group.visible=cam.z<ARR.regionZ+2;
  if(isPaused) return;
  // Los que salen del avión detrás tuyo (cuando ya te alejaste de la puerta)
  if(ARRP.queue.length){
    ARRP.spawnT-=delta;
    const d0=Math.hypot(cam.x+1.3,cam.z-ARR.jetZ);
    const free=!ARRP.active.some(w=>w.g.visible&&w.state==='walk'&&w.D<1.3);
    if(ARRP.spawnT<=0&&d0>2.2&&free){ const w=ARRP.queue.shift(); w.state='walk'; _arrpShow(w); ARRP.spawnT=calmMode?6.5:4.2; }
    if(ARRP.queue.length&&ARRP.queue[0].kid) ARRP.spawnT=Math.min(ARRP.spawnT,0.9);   // la nena sale enseguida detrás de su mamá
  }
  // En la cinta: de a uno retiran su valija
  const s=_bh;
  if(s&&(s.state==='run'||s.state==='mine'||s.state==='done')){
    ARRP.pickT-=delta;
    if(ARRP.pickT<=0){ ARRP.pickT=_arrpTryPick()?(_hasBag()?4+Math.random()*3:(calmMode?15:11)+Math.random()*5):1.5; }
  }
  let exitNear=false;
  ARRP.active.forEach(w=>{ if(w.state==='idle'||w.state==='gone') return; _arrpStep(w,delta,t,cam);
    if(w.state==='leave'&&Math.hypot(w.g.position.x-HALL.doorX,w.g.position.z-HALL.z1)<3.4) exitNear=true; });
  ARRP.exitNear=exitNear;
}
// No se atraviesa a quienes bajan con vos
function _arrpCollide(pos){
  if(!ARRP.started||pos.z>ARR.regionZ) return;
  for(const w of ARRP.active){
    if(!w.g.visible||w.state==='idle'||w.state==='gone') continue;
    const dx=pos.x-w.g.position.x, dz=pos.z-w.g.position.z, d=Math.hypot(dx,dz)||0.001, R=w.kid?0.36:0.42;
    if(d<R){ pos.x=w.g.position.x+dx/d*R; pos.z=w.g.position.z+dz/d*R; }
  }
}

// ─── FASE 50: SALIDA Y HALL DE LLEGADAS ─────────────────────
// Con la valija retirada se abre la puerta "Nada que declarar": un pasillo
// corto de aduana (canal verde) lleva al hall de llegadas, con gente que
// espera detrás de las barandas y alguien con un cartel "VIAJERO/A AEROCALMA".
// Al llegar hasta esa persona termina el recorrido.
const EXITH={ cz0:-192, cz1:-198, x0:0, x1:30, z0:-198, z1:-224, H:6, cx0:12.9, cx1:17.1, meet:{x:15,z:-209.6} };
let _ex=null;

// FASE 76: quien espera en Madrid sostiene un cartel con el nombre elegido
function _updateGreeterName(){
  const m=_ex&&_ex.greeter&&_ex.greeter.userData.signMesh; if(!m) return;
  const n=playerProfile.name?playerProfile.name.toUpperCase():'VIAJERO/A AEROCALMA';
  const old=m.material.map; m.material.map=_greeterSign(n,'¡Bienvenido/a! · Dr. Dagnino',1.1,0.6); m.material.needsUpdate=true; if(old) old.dispose();
}
function _greeterSign(text,sub,w,h){
  return _arrTex(512,Math.round(512*h/w),(ctx,c)=>{
    ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,c.width,c.height);
    ctx.strokeStyle='#2457a6'; ctx.lineWidth=10; ctx.strokeRect(5,5,c.width-10,c.height-10);
    ctx.fillStyle='#14304f'; ctx.textAlign='center'; ctx.textBaseline='middle';
    let fs=Math.round(c.height*(sub?0.36:0.5)); ctx.font=`900 ${fs}px Arial`;
    while(ctx.measureText(text).width>c.width-40&&fs>14){ fs-=2; ctx.font=`900 ${fs}px Arial`; }
    ctx.fillText(text,c.width/2,c.height*(sub?0.4:0.52));
    if(sub){ let fz=Math.round(c.height*0.2); ctx.font=`700 ${fz}px Arial`; while(ctx.measureText(sub).width>c.width-50&&fz>12){ fz-=2; ctx.font=`700 ${fz}px Arial`; } ctx.fillStyle='#f08a24'; ctx.fillText(sub,c.width/2,c.height*0.76); }
  });
}
function _cityBackdrop(){
  return _arrTex(2048,512,(ctx,c)=>{
    const W=c.width,H=c.height;
    const g=ctx.createLinearGradient(0,0,0,H); g.addColorStop(0,'#5b9bd8'); g.addColorStop(0.7,'#cfe3f2'); g.addColorStop(1,'#e8eef2');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    // Silueta de ciudad: edificios, torres y una cúpula
    let x=0; while(x<W){ const w=50+Math.random()*120, h=60+Math.random()*170; ctx.fillStyle=`rgb(${120+Math.random()*40|0},${130+Math.random()*40|0},${150+Math.random()*35|0})`; ctx.fillRect(x,H*0.78-h,w,h);
      ctx.fillStyle='rgba(255,255,255,0.18)'; for(let yy=H*0.78-h+12;yy<H*0.76;yy+=18) for(let xx=x+8;xx<x+w-8;xx+=16) ctx.fillRect(xx,yy,7,9); x+=w+4; }
    [[W*0.3,250],[W*0.33,230],[W*0.36,265],[W*0.39,240]].forEach(([tx,th])=>{ ctx.fillStyle='#7d8da3'; ctx.fillRect(tx,H*0.78-th,46,th); });
    ctx.fillStyle='#a08f76'; ctx.beginPath(); ctx.arc(W*0.7,H*0.78-110,60,Math.PI,0); ctx.fill(); ctx.fillRect(W*0.7-70,H*0.78-110,140,110);
    // Calle con taxis blancos
    ctx.fillStyle='#62666b'; ctx.fillRect(0,H*0.78,W,H*0.22);
    for(let i=0;i<9;i++){ const tx=80+i*230; ctx.fillStyle='#f4f4f4'; ctx.fillRect(tx,H*0.84,120,34); ctx.fillStyle='#c0392b'; ctx.fillRect(tx+10,H*0.84+12,100,5); ctx.fillStyle='#222'; ctx.fillRect(tx+15,H*0.84+32,22,10); ctx.fillRect(tx+83,H*0.84+32,22,10); }
  });
}

function buildExitHall(){
  const E=EXITH, B=(c,o={})=>{ const m=new THREE.MeshBasicMaterial({toneMapped:false,...o}); m.color.set(c).convertSRGBToLinear(); return m; };
  const wallM=B(0xa9b0b7), ceilM=B(0xbac0c6), trimM=B(0x5b636c), darkM=B(0x30363d);
  const lightM=new THREE.MeshBasicMaterial({color:new THREE.Color(0.95,0.93,0.88)});
  const tileT=_arrTex(256,256,(ctx)=>{ ctx.fillStyle='#9aa1a8'; ctx.fillRect(0,0,256,256); ctx.strokeStyle='rgba(50,60,70,0.22)'; ctx.lineWidth=3; ctx.strokeRect(0,0,256,256); });
  tileT.wrapS=tileT.wrapT=THREE.RepeatWrapping; tileT.repeat.set(15,13);
  const corT=tileT.clone(); corT.needsUpdate=true; corT.repeat.set(2,3);

  // ── Pasillo de aduana (canal verde) ──
  _arrBox(E.cx0,E.cx1,-4.2,0.07,E.cz1,E.cz0,B(0xffffff,{map:corT}));
  _arrBox(E.cx0,E.cx1,3.0,3.15,E.cz1,E.cz0,ceilM);
  _arrBox(E.cx0-0.12,E.cx0,0,3.0,E.cz1,E.cz0,wallM); _arrBox(E.cx1,E.cx1+0.12,0,3.0,E.cz1,E.cz0,wallM);
  _arrBox(14.4,15.6,2.98,2.99,-195.5,-194.5,lightM);
  _arrBox(14.6,15.4,0.07,0.08,E.cz1+0.3,E.cz0-0.3,B(0x2fae5f));             // franja verde en el piso
  _arrPanel(E.cx0+0.02,1.9,-195,2.4,0.9,_arrSignTex([['● Nada que declarar',72,'#ffffff'],['Nothing to declare',52,'#d8f5e2']],{bg:'#1f7a45',bar:'#5fe08a'}),Math.PI/2);
  _arrPanel(E.cx1-0.02,1.9,-195,2.4,0.9,_arrSignTex([['Aduana · Customs',72,'#ffffff'],['Control aleatorio · Random check',46,'#cfe9f5']],{bg:'#24506b',bar:'#7cc4e8'}),-Math.PI/2);
  const officer=buildCharacter({skin:SKINS[2],hair:HAIRS[0],top:0x1f2f4a,pants:0x1a2233,role:'police'});
  officer.position.set(E.cx0+0.45,0.07,-196.6); officer.rotation.y=Math.PI*0.5; scene.add(officer);

  // ── Hall de llegadas ──
  _arrBox(E.x0,E.x1,-4.2,0.07,E.z1,E.z0,B(0xffffff,{map:tileT}));
  _arrBox(E.x0,E.x1,E.H,E.H+0.2,E.z1,E.z0,ceilM);
  for(let x=E.x0+3;x<E.x1;x+=6) for(let z=E.z0-3;z>E.z1+1;z-=5) _arrBox(x-1.3,x+1.3,E.H-0.03,E.H-0.01,z-0.55,z+0.55,lightM);
  _arrBox(E.x0-0.15,E.x0,0,E.H,E.z1,E.z0,wallM); _arrBox(E.x1,E.x1+0.15,0,E.H,E.z1,E.z0,wallM);
  _arrBox(E.x0,E.cx0,0,E.H,E.z0-0.05,E.z0+0.1,wallM); _arrBox(E.cx1,E.x1,0,E.H,E.z0-0.05,E.z0+0.1,wallM); _arrBox(E.cx0,E.cx1,3.0,E.H,E.z0-0.05,E.z0+0.1,wallM);
  // Fachada vidriada al norte y la ciudad detrás
  _arrBox(E.x0,E.x1,0,0.4,E.z1-0.1,E.z1,trimM); _arrBox(E.x0,E.x1,E.H-0.5,E.H,E.z1-0.1,E.z1,trimM);
  const glass=B(0x9cc3da,{transparent:true,opacity:0.22,depthWrite:false});
  const gl=new THREE.Mesh(new THREE.PlaneGeometry(E.x1-E.x0,E.H-0.9),glass); gl.position.set((E.x0+E.x1)/2,0.4+(E.H-0.9)/2,E.z1-0.05); scene.add(gl);
  for(let x=E.x0+2.5;x<E.x1;x+=2.5) _arrBox(x-0.06,x+0.06,0.4,E.H-0.5,E.z1-0.12,E.z1+0.02,trimM);
  const city=new THREE.Mesh(new THREE.PlaneGeometry(90,22),new THREE.MeshBasicMaterial({map:_cityBackdrop(),toneMapped:false,fog:false}));
  city.position.set(15,7,E.z1-24); scene.add(city);
  _arrBox(-20,50,-0.3,0.05,E.z1-24,E.z1-0.2,B(0x8a8f95));                  // vereda exterior
  // Carteles: bienvenida, transporte, café
  _arrPanel(15,4.6,E.z0-0.2,8,1.6,_arrSignTex([['¡Bienvenidos a Madrid!',100,'#ffffff'],['Llegadas · Arrivals',56,'#f2c230']],{bg:'#17465e',bar:'#2bb8ae'}),Math.PI);
  _arrPanel(15,4.4,E.z1+0.3,9,1.3,_arrSignTex([['🚕 Taxis   🚆 Tren   🚇 Metro   🚌 Bus  →',80]]),0);
  _arrPanel(E.x0+0.03,2.6,-214,3.2,1.2,_arrSignTex([['☕ Café · Coffee',84,'#ffffff'],['Un momento para festejar',46,'#cfe9f5']],{bg:'#5a3b2a',bar:'#d9a066',h:300}),Math.PI/2);
  _arrBox(E.x0,2.2,0,1.05,-216,-212,B(0x6b4a35)); _arrBox(E.x0,2.3,1.05,1.12,-216.1,-211.9,B(0xd9d2c8));
  _arrPanel(E.x1-0.03,2.6,-214,3.2,1.2,_arrSignTex([['ℹ Información',84,'#ffffff'],['Information · Tourist info',46,'#cfe9f5']],{bg:'#24506b',bar:'#7cc4e8',h:300}),-Math.PI/2);
  _arrBox(27.8,E.x1,0,1.05,-216,-212,B(0x3d6b8c)); _arrBox(27.7,E.x1,1.05,1.12,-216.1,-211.9,B(0xd9dde1));
  // Barandas del pasillo de salida (la gente espera detrás)
  const railM=B(0xb9c0c7);
  [12.6,17.4].forEach(x=>{ _arrBox(x-0.04,x+0.04,0.95,1.02,-207.5,E.z0-0.4,railM); for(let z=E.z0-0.4;z>-207.6;z-=1.8) _arrBox(x-0.05,x+0.05,0.07,1.0,z-0.05,z+0.05,railM); });
  // Personas esperando, algunas con carteles; una espera a quien recorrió AeroCalma
  const people=[];
  const add=(x,z,ry,i,sign)=>{
    const p=buildCharacter({skin:SKINS[i%SKINS.length],hair:HAIRS[(i*3)%HAIRS.length],top:TOPS[(i*7+3)%TOPS.length],pants:PANTS[(i*3+1)%PANTS.length],role:'civilian'});
    p.position.set(x,0.07,z); p.rotation.y=ry; scene.add(p); people.push(p);
    if(sign){ const t=_greeterSign(sign[0],sign[1],sign[2]||0.7,sign[3]||0.4); const m=p.userData.signMesh=new THREE.Mesh(new THREE.PlaneGeometry(sign[2]||0.7,sign[3]||0.4),new THREE.MeshBasicMaterial({map:t,toneMapped:false,side:THREE.DoubleSide}));
      m.position.set(x+Math.sin(ry)*0.42,1.3,z+Math.cos(ry)*0.42); m.rotation.y=ry; scene.add(m); }
    return p;
  };
  add(11.7,-200.5,Math.PI/2,0,['GARCÍA']); add(11.6,-203.2,Math.PI/2,1); add(11.8,-205.8,Math.PI/2,2,['HOTEL PRADO']);
  add(18.3,-201.2,-Math.PI/2,3,['¡Bienvenida, Sofi!']); add(18.2,-204.4,-Math.PI/2,4); add(18.4,-206.6,-Math.PI/2,5,['M. LÓPEZ']);
  const greeter=add(E.meet.x,E.meet.z,0,6,['VIAJERO/A AEROCALMA','¡Bienvenido/a! · Dr. Dagnino',1.1,0.6]);
  // Brillo suave en el piso donde te esperan
  const ring=new THREE.Mesh(new THREE.RingGeometry(0.9,1.15,40),new THREE.MeshBasicMaterial({color:0x2bb8ae,transparent:true,opacity:0.55,side:THREE.DoubleSide}));
  ring.rotation.x=-Math.PI/2; ring.position.set(E.meet.x,0.09,E.meet.z+1.1); scene.add(ring);
  _ex={ greeter, ring, final:false, warnT:0, waveT:9, waveCd:0, waveA:0 };
  // FASE 104: cuando te ve venir, te saluda con la mano (brazo con esqueleto)
  greeter.userData.glbPose=(G)=>{ if(_ex.waveA>0.01) _glbArms(G,0,_ex.waveA,_ex.waveT); };
  _updateGreeterName();
}

// Puerta de salida: se abre solo con la valija retirada
function _hasBag(){ return !!(_bh&&_bh.state==='done'); }
function updateExitHall(delta,t){
  if(!_ex||!_bh) return;
  const p=camera.position, near=Math.hypot(p.x-HALL.doorX,p.z-HALL.z1)<4;
  const open=(near&&_hasBag())||ARRP.exitNear;   // FASE 139: también se abre para quien sale con su valija
  (_bh.exitLeaves||[]).forEach(l=>{ const tx=l.userData.home+(open?l.userData.sd*1.5:0); l.position.x+=(tx-l.position.x)*Math.min(1,delta*3); });
  _ex.warnT=Math.max(0,_ex.warnT-delta);
  if(near&&!_hasBag()&&_ex.warnT<=0&&p.z<HALL.z1+2.2){ _ex.warnT=8; showToast('🧳 Primero retirá tu valija en la cinta 2. La salida te espera.'); }
  _ex.ring.material.opacity=0.35+Math.abs(Math.sin(t*2))*(calmMode?0.15:0.35);
  { const g=_ex.greeter.position, d=Math.hypot(p.x-g.x,p.z-g.z);   // FASE 104: saludo cada tanto mientras te acercás
    _ex.waveCd-=delta; _ex.waveT+=delta;
    if(d<14&&d>1.4&&_ex.waveCd<=0&&!(calmMode&&prefersReducedMotion())){ _ex.waveT=0; _ex.waveCd=7.5; }
    const w=_ex.waveT; _ex.waveA=w<2.8?Math.min(1,w*3)*(w>2.3?Math.max(0,(2.8-w)/0.5):1):0; }
  if(!_ex.aduana&&_hasBag()&&p.z<EXITH.cz0-0.6&&p.z>EXITH.cz1){ _ex.aduana=true; playVoice('salida-aduana'); }
  if(!_ex.final&&_hasBag()&&Math.hypot(p.x-EXITH.meet.x,p.z-(EXITH.meet.z+1.1))<1.8){
    _ex.final=true;
    logInteraction('llegada','encuentro');
    playUiTone('success');
    showToast('🤗 ¡Llegaste! Hiciste todo el viaje, paso a paso.');
    playVoice('encuentro');                 // FASE 51: cierre con tu voz
    _endWhenQuiet();                        // felicitación final del doctor y resumen
  }
}

function narrateZone(i){ if(i>=0&&i<ZONE_DATA.length) speak(ZONE_DATA[i].narration,ZONE_DATA[i].id); }
function narrateCurrentZone(){ if(currentZoneIndex>=0) narrateZone(currentZoneIndex); else speak('Caminá hacia la entrada del aeropuerto para comenzar tu recorrido.','sin-zona'); }
// Con `key` se usa la grabación del doctor; sin ella (o si falla), voz sintética
function speak(text,key){
  if(key&&VOICE_CLIPS[key]){ playVoice(key,text); return; }
  _speakTTS(text);
}
function _speakTTS(text){
  if(!speechSynth) return;
  stopSpeech();
  const u=new SpeechSynthesisUtterance(text);
  u.lang='es-ES';
  u.rate=calmMode?0.72:0.88; // más lento en modo calma
  u.pitch=1.0; u.volume=1.0;
  const voices=cachedVoices.length?cachedVoices:speechSynth.getVoices();
  const v=voices.find(v=>v.lang.startsWith('es')&&!v.name.includes('Google'))||voices.find(v=>v.lang.startsWith('es'));
  if(v) u.voice=v;
  isSpeaking=true; _duckPA(true);
  // El texto hablado ya no se muestra en pantalla (tapaba el centro en celular);
  // la misma información está en el panel 💡 Consejos de cada zona.
  u.onend=()=>{ isSpeaking=false; _duckPA(false); };
  speechSynth.speak(u);
}
// ── Explicación hablada del menú (reemplaza los textos largos) ──
const INTRO_NARRATION='Bienvenido a AeroCalma. Vas a recorrer un aeropuerto virtual, paso a paso, '+
  'desde la entrada hasta el avión y la llegada. En cada zona vas a encontrar qué esperar y consejos para manejar la ansiedad. '+
  'Podés moverte a tu ritmo y detenerte cuando quieras. '+
  'Modo Calma reduce el movimiento y los estímulos. Modo Guiado te cuenta cada zona en voz alta al llegar; si querés más detalle, tocá el cartel de la zona. '+
  'Sonido activa un ambiente suave de fondo. '+
  'En computadora te movés con las teclas W, A, S y D y mirás con el mouse; en el celular, con el joystick y deslizando el dedo. '+
  'Este material es orientativo y no reemplaza la atención médica. Cuando quieras, tocá Iniciar Recorrido.';
function toggleIntroNarration(){
  const btn=document.getElementById('btn-listen-intro');
  if(btn&&btn.getAttribute('aria-pressed')==='true'){ stopIntroNarration(); return; }
  _unlockVoice();
  speak(INTRO_NARRATION,'intro');
  if(btn){ btn.setAttribute('aria-pressed','true'); btn.querySelector('span').textContent='Detener explicación'; }
  const poll=setInterval(()=>{ if(!isSpeaking&&!(speechSynth&&speechSynth.speaking)){ clearInterval(poll); _resetIntroBtn(); } },500);
}
function _resetIntroBtn(){
  const btn=document.getElementById('btn-listen-intro');
  if(btn){ btn.setAttribute('aria-pressed','false'); btn.querySelector('span').textContent='Escuchar explicativo'; }
}
function stopIntroNarration(){ const btn=document.getElementById('btn-listen-intro'); if(btn&&btn.getAttribute('aria-pressed')==='true') stopSpeech(); _resetIntroBtn(); }
function stopSpeech(){
  _stopVoiceClip();
  if(speechSynth){ speechSynth.cancel(); }
  isSpeaking=false;
  const sub=document.getElementById('tts-subtitle');
  if(sub) sub.classList.add('hidden');
}

function openBreathing(){ closeZonePanel(); uiModalOpen=true; if(!isMobile)controls.unlock(); document.getElementById('breathing-modal').classList.remove('hidden'); resetBreathUI(); }
function closeBreathing(){ document.getElementById('breathing-modal').classList.add('hidden'); stopBreathing(); uiModalOpen=false; _syncBreathUI(); if(_care.ret){ _careBack(); return; } if(!isMobile&&isGameActive&&!isPaused)controls.lock(); }
function resetBreathUI(){ document.getElementById('breath-phase').textContent='LISTO'; document.getElementById('breath-count').textContent='--'; document.getElementById('breath-instruction').textContent='Presiona "Iniciar" cuando estés preparado'; document.getElementById('btn-start-breath').classList.remove('hidden'); document.getElementById('btn-stop-breath').classList.add('hidden'); const el=document.getElementById('breath-ring-progress'); if(el){el.style.transition='none';el.style.strokeDashoffset='502';} }
function startBreathing(){ breathCycles=0; breathCount++; document.getElementById('btn-start-breath').classList.add('hidden'); document.getElementById('btn-stop-breath').classList.remove('hidden'); runBreathPhase('inhale'); }
function stopBreathing(){ if(breathPhaseTimer||breathInterval) _stopVoiceClip(); if(breathInterval){clearInterval(breathInterval);breathInterval=null;} if(breathPhaseTimer){clearTimeout(breathPhaseTimer);breathPhaseTimer=null;} }
// FASE 79: dos patrones. Por defecto "suave" (inhalá 4, soltá 6, sin retener);
// el 4-7-8 queda como opción. Sin promesas de resultado al terminar.
const BREATH_PATTERNS={
  suave:{title:'Respiración suave',sub:'Inhalá 4 seg · Soltá el aire 6 seg · Sin retener',inhale:4,hold:0,exhale:6},
  '478':{title:'Técnica 4 · 7 · 8',sub:'Inhalá 4 seg · Retené 7 seg · Exhalá 8 seg',inhale:4,hold:7,exhale:8}
};
let breathPattern='suave';
try{ if(localStorage.getItem('aerocalma_breath')==='478') breathPattern='478'; }catch(e){}
function setBreathPattern(p){
  if(!BREATH_PATTERNS[p]) return; stopBreathing(); breathPattern=p;
  try{ localStorage.setItem('aerocalma_breath',p); }catch(e){}
  _syncBreathUI(); resetBreathUI();
}
function _syncBreathUI(){
  const P=BREATH_PATTERNS[breathPattern];
  const t=document.querySelector('#breathing-modal h2'); if(t) t.textContent=P.title;
  const sub=document.querySelector('#breathing-modal .breath-subtitle'); if(sub) sub.textContent=P.sub;
  document.querySelectorAll('#breathing-modal [data-breath]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.breath===breathPattern?'true':'false'));
}
function runBreathPhase(phase){ stopBreathing(); const P=BREATH_PATTERNS[breathPattern]; const phases={inhale:{label:'INHALÁ',instruction:'Tomá aire por la nariz, sin forzar',seconds:P.inhale,next:P.hold?'hold':'exhale'},hold:{label:'RETENÉ',instruction:'Sostené el aire, sólo si te resulta cómodo',seconds:P.hold,next:'exhale'},exhale:{label:'SOLTÁ',instruction:'Soltá el aire despacio por la boca',seconds:P.exhale,next:'inhale'}}; const p=phases[phase]; playVoice(phase); document.getElementById('breath-phase').textContent=p.label; document.getElementById('breath-instruction').textContent=p.instruction; let sec=p.seconds; document.getElementById('breath-count').textContent=sec; animBreathRing(phase); breathInterval=setInterval(()=>{ sec--; document.getElementById('breath-count').textContent=sec>0?sec:''; if(sec<=0){ clearInterval(breathInterval); breathInterval=null; if(phase==='exhale')breathCycles++; if(breathCycles>=3){ document.getElementById('breath-phase').textContent='✓'; document.getElementById('breath-count').textContent=''; document.getElementById('breath-instruction').textContent='Bien hecho. Si querés, podés repetirlo o seguir a tu ritmo.'; document.getElementById('btn-start-breath').classList.remove('hidden'); document.getElementById('btn-stop-breath').classList.add('hidden'); } else breathPhaseTimer=setTimeout(()=>runBreathPhase(p.next),300); } },1000); }
function animBreathRing(phase){ const el=document.getElementById('breath-ring-progress'); if(!el)return; const P=BREATH_PATTERNS[breathPattern]; const targets={inhale:0,hold:0,exhale:502}; const durs={inhale:P.inhale,hold:0.3,exhale:P.exhale}; el.style.transition=`stroke-dashoffset ${durs[phase]}s linear`; el.style.strokeDashoffset=targets[phase]; }

function showToast(text){ const t=document.getElementById('toast'); t.textContent=text; t.classList.remove('hidden'); t.classList.add('show'); setTimeout(()=>{t.classList.remove('show');setTimeout(()=>t.classList.add('hidden'),300);},3200); }

// ══════════════════════════════════════════════════
// RENDER LOOP
// ══════════════════════════════════════════════════
let ringTime=0;



// ─── FASE 76 (F42): PANTALLA "PERSONALIZAR MI EXPERIENCIA" ──
// Vista previa 3D con un renderizador propio y chico que existe sólo mientras
// la pantalla está abierta (se libera al cerrar).
let _pf=null;   // estado de la pantalla abierta
function openProfileModal(){
  const draft=Object.assign({},playerProfile);
  if(draft.cam==null) draft.cam=camMode;
  _pf={draft,raf:0,renderer:null,scene:null,cam:null,char:null};
  document.getElementById('profile-name').value=draft.name;
  _pfSync();
  openUiModal('profile-modal');
  _pfStartPreview();
  setTimeout(()=>{ const i=document.getElementById('profile-name'); if(i&&!isMobile) i.focus(); },60);
}
function _pfSync(){
  const d=_pf.draft;
  document.querySelectorAll('#profile-modal [data-model]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.model===d.model?'true':'false'));
  const cl=document.getElementById('pf-colors'); if(cl) cl.classList.toggle('hidden',d.model!=='clasico');   // colores: sólo el clásico
  document.querySelectorAll('#profile-modal [data-cam]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.cam===d.cam?'true':'false'));
  document.querySelectorAll('#profile-modal [data-top]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.top===d.top?'true':'false'));
  document.querySelectorAll('#profile-modal [data-hair]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.hair===d.hair?'true':'false'));
  const nm=document.getElementById('profile-preview-name'); if(nm) nm.textContent=d.name||'Tu personaje';
  document.getElementById('profile-count').textContent=(d.name.length)+'/24';
  _pfRebuild();
}
function _pfBuildSwatches(){
  const tops=document.getElementById('profile-tops'), hairs=document.getElementById('profile-hairs');
  if(tops&&!tops.children.length) PROFILE_TOPS.forEach((col,i)=>{ const b=document.createElement('button'); b.type='button'; b.className='pf-swatch'; b.dataset.top=i; b.style.background='#'+col.toString(16).padStart(6,'0'); b.setAttribute('aria-label','Color de ropa '+(i+1)); tops.appendChild(b); });
  if(hairs&&!hairs.children.length) PROFILE_HAIRS.forEach((col,i)=>{ const b=document.createElement('button'); b.type='button'; b.className='pf-swatch'+(col==null?' pf-auto':''); b.dataset.hair=i;
    if(col!=null) b.style.background='#'+col.toString(16).padStart(6,'0'); else b.textContent='A';
    b.setAttribute('aria-label',col==null?'Color de pelo del aspecto elegido':'Color de pelo '+i); hairs.appendChild(b); });
}
function _pfStartPreview(){
  const old=document.getElementById('profile-preview'); if(!old) return;
  // FASE 85: lienzo nuevo cada vez. Al cerrar se libera el contexto WebGL
  // (forceContextLoss) y ese lienzo ya no sirve: la 2ª apertura quedaba sin vista previa.
  const cv=old.cloneNode(false); cv.classList.remove('hidden'); old.replaceWith(cv);
  try{
    const r=new THREE.WebGLRenderer({canvas:cv,antialias:true,alpha:true});
    r.setPixelRatio(Math.min(devicePixelRatio,2)); r.setSize(cv.clientWidth||220,cv.clientHeight||280,false);
    r.outputEncoding=THREE.sRGBEncoding; r.toneMapping=THREE.ACESFilmicToneMapping; r.toneMappingExposure=1.1;
    const sc=new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xffffff,0x8a9aa8,1.0));
    const dl=new THREE.DirectionalLight(0xffffff,1.1); dl.position.set(1.5,3,2.5); sc.add(dl);
    const floor=new THREE.Mesh(new THREE.CircleGeometry(0.7,40),new THREE.MeshBasicMaterial({color:0xdfe8f0})); floor.rotation.x=-Math.PI/2; sc.add(floor);
    const cam=new THREE.PerspectiveCamera(30,(cv.clientWidth||220)/(cv.clientHeight||280),0.1,20); cam.position.set(0,1.1,4.1); cam.lookAt(0,0.92,0);
    Object.assign(_pf,{renderer:r,scene:sc,cam});
    _pfRebuild();
    const still=prefersReducedMotion();
    let last=performance.now();
    const loop=()=>{ if(!_pf||!_pf.renderer) return; const now=performance.now(), dt=Math.min(0.05,(now-last)/1000); last=now;
      if(_pf.char&&!still) _pf.char.rotation.y+=0.012;
      const av=_pf.char&&_pf.char.userData.av; if(av){ av.idle.setEffectiveWeight(av.waving?0:1); av.mixer.update(dt); }   // FASE 85
      _pf.renderer.render(_pf.scene,_pf.cam); _pf.raf=requestAnimationFrame(loop); };
    loop();
  }catch(e){ cv.classList.add('hidden'); }
}
function _pfRebuild(){
  if(!_pf||!_pf.scene) return;
  const ry=_pf.char?_pf.char.rotation.y:0.5;
  if(_pf.char) _pf.scene.remove(_pf.char);
  if(_pf.char&&_pf.char.userData.glbModel===_pf.draft.model&&_pf.draft.model!=='clasico'){ _pf.scene.add(_pf.char); return; }   // mismo modelo: no recargar
  _pf.char=buildPlayerBody(_pf.draft); _pf.char.rotation.y=ry; _pf.scene.add(_pf.char);
}
function _pfStopPreview(){
  if(!_pf) return;
  cancelAnimationFrame(_pf.raf);
  if(_pf.renderer){ _pf.renderer.dispose(); if(_pf.renderer.forceContextLoss) _pf.renderer.forceContextLoss(); }
  _pf=null;
}
function closeProfileModal(){ _pfStopPreview(); closeUiModal('profile-modal'); }
function saveProfileModal(){
  if(!_pf) return;
  const d=_pf.draft; d.name=_cleanName(document.getElementById('profile-name').value);
  playerProfile=Object.assign({},d); playerLook=d.look;
  const ok=saveProfile();
  setCamMode(d.cam,true);
  _updateGreeterName(); _updateProfileButton();
  closeProfileModal();
  showToast(ok?('✓ Listo'+(d.name?', '+d.name:'')+'. Tus preferencias quedan guardadas en este dispositivo.'):'No se pudieron guardar las preferencias en este navegador.');
}
function resetProfileModal(){
  clearProfile(); setCamMode(0,true);
  _updateGreeterName(); _updateProfileButton();
  if(_pf){ _pf.draft=Object.assign({},playerProfile,{cam:0}); document.getElementById('profile-name').value=''; _pfSync(); }
  showToast('Se borraron tus preferencias de este dispositivo.');
}
function _updateProfileButton(){
  const b=document.getElementById('btn-profile'); if(!b) return;
  b.querySelector('span').textContent=playerProfile.name?('Personaje: '+playerProfile.name):'Personalizar mi experiencia';
}
function setupProfileUI(){
  loadProfile(); _pfBuildSwatches(); _updateProfileButton();
  const m=document.getElementById('profile-modal'); if(!m) return;
  m.addEventListener('click',(e)=>{
    const b=e.target.closest('button'); if(!b||!_pf) return;
    const d=_pf.draft;
    if(b.dataset.model){ d.model=b.dataset.model; if(d.model==='clasico') d.look='neutro'; _pfSync(); }
    else if(b.dataset.cam!=null&&b.dataset.cam!==''){ d.cam=+b.dataset.cam; _pfSync(); }
    else if(b.dataset.top!=null&&b.dataset.top!==''){ d.top=+b.dataset.top; _pfSync(); }
    else if(b.dataset.hair!=null&&b.dataset.hair!==''){ d.hair=+b.dataset.hair; _pfSync(); }
  });
  document.getElementById('profile-name').addEventListener('input',(e)=>{ if(!_pf) return; _pf.draft.name=_cleanName(e.target.value); const nm=document.getElementById('profile-preview-name'); if(nm) nm.textContent=_pf.draft.name||'Tu personaje'; document.getElementById('profile-count').textContent=e.target.value.length+'/24'; });
  document.getElementById('profile-name').addEventListener('keydown',(e)=>{ if(e.key==='Enter'){ e.preventDefault(); saveProfileModal(); } });
}


// ─── FASE 86: PERSONAS DEL HALL CON ESQUELETO ────────────────
// Los pasajeros que caminan o esperan en el hall (antes de seguridad) usan los
// mismos personajes de Quaternius que el avatar (CC0). Cada modelo se descarga
// una sola vez y se copia (SkeletonUtils) para varias personas, con ropa, piel y
// pelo de otro color. La animación se actualiza sólo si la persona está cerca o
// a la vista. La lógica de recorrido (rutas, pausas, conversación) no cambia.
const NPC_GLB_SLOTS={
  M_Casual_2:{top:['LightBrown'],pants:['LightBlue']},
  M_Casual_Hoodie:{top:['Purple'],pants:['LightBlue']},
  M_Suit:{top:['Suit'],h:1.04},
  W_Casual:{top:['White'],pants:['Orange'],h:0.96},
  W_Formal:{top:['LimeGreen'],h:0.96},
  W_Suit:{top:['Black'],h:0.96},
  M_Worker:{}, W_Worker:{h:0.96}
};
// Ropa: colores de viaje reales y bien distintos de la piel (la paleta pastel de
// los muñecos por código a veces daba beige "color piel")
const NPC_GLB_TOPS=[0x1f3a5f,0x2a6f8f,0x7a1f2b,0x2e5e3e,0xb8862b,0x3b3f46,0x5a3b6e,0xe9e9e6,0x9b3a26,0x1d5c63,0x222327,0x4d6b8a];
const NPC_GLB_PANTS=[0x1c2a44,0x2b3a55,0x222327,0x3b3f46,0x4a3b2a,0x5b5048,0x203248];
// Altura de los personajes con esqueleto. El aeropuerto está construido a la
// escala de los muñecos por código (~2 m): con 1,72 m parecían "mini personas"
// frente a mostradores y asientos. Los accesorios se agrandan en la misma proporción.
const GLB_HEIGHT=1.96, GLB_HF=GLB_HEIGHT/1.72;
const _glbCache={};
function _getGlb(model){ return _glbCache[model]||(_glbCache[model]=new Promise((ok,ko)=>gltfLoader.load('assets/avatar/'+model+'.glb?v='+AVATAR_VER,ok,undefined,ko))); }
const _glbNPCs=[];
function upgradeHallWalkers(){
  if(!gltfLoader||!THREE.SkeletonUtils) return;
  // En celular, sólo 2 modelos (menos descarga); en computadora, los 6
  const models=['M_Casual_2','M_Casual_Hoodie','M_Suit','W_Casual','W_Formal','W_Suit'];   // sólo ropa de viajero · F95: también en celular (probado en teléfonos reales)
  // F86: hall (z>6). F87: también la sala de embarque, hasta el ventanal de la puerta A7
  // (no la cabina ni Madrid); incluye los trayectos que cruzan el control de seguridad.
  const hall=npcs.filter(n=>{ const u=n.userData; return u.isNPC&&!u.isStaff&&u.role==='civilian'&&n.scale.x>0.9&&u.start&&u.dest&&u.start.z>GATE.z&&u.dest.z>GATE.z; });
  hall.forEach((npc,i)=>{ const model=models[(i*5+3)%models.length]; _getGlb(model).then(gl=>_attachGlbNPC(npc,gl,model,i)).catch(e=>console.warn('[F86] modelo',model,e)); });
  return hall.length;
}
function _attachGlbNPC(npc,gl,model,i,fixed,acc){
  if(npc.userData.glb||!npc.parent) return;
  const root=THREE.SkeletonUtils.clone(gl.scene), S=NPC_GLB_SLOTS[model];
  const rnd=k=>{ const x=Math.sin((i+7)*12.9898+k*78.233)*43758.5453; return x-Math.floor(x); };
  const col={};
  (S.top||[]).forEach(n=>col[n]=NPC_GLB_TOPS[Math.floor(rnd(1)*NPC_GLB_TOPS.length)]);
  (S.pants||[]).forEach(n=>col[n]=NPC_GLB_PANTS[Math.floor(rnd(2)*NPC_GLB_PANTS.length)]);
  const sk=SKINS[Math.floor(rnd(3)*SKINS.length)]; col.Skin=sk; col.Skin_Darker=sk;
  const hr=HAIRS[Math.floor(rnd(4)*HAIRS.length)]; col.Hair=hr; col.Hair_Brown=hr; col.Hair_Blond=hr;
  if(fixed) Object.assign(col,fixed);                   // FASE 88: uniforme
  const own={}, shadows=!isMobile&&currentQuality!=='low';
  root.traverse(o=>{
    if(!o.isMesh) return;
    o.castShadow=shadows; o.receiveShadow=false;
    const fix=m=>{ if(col[m.name]==null) return m; if(!own[m.name]){ own[m.name]=m.clone(); own[m.name].color.set(col[m.name]); } return own[m.name]; };
    o.material=Array.isArray(o.material)?o.material.map(fix):fix(o.material);
  });
  const bb=new THREE.Box3().setFromObject(root), k=GLB_HEIGHT*(S.h||1)*(0.96+rnd(5)*0.08)/(bb.max.y-bb.min.y);
  root.scale.setScalar(k); root.position.y=-bb.min.y*k;
  npc.children.forEach(c=>{ if(!c.userData.keep) c.visible=false; });          // oculta el muñeco por código
  npc.add(root);
  if(acc){ npc.updateMatrixWorld(true); acc(root); }                 // FASE 89: accesorios (en pose de reposo)
  const mixer=new THREE.AnimationMixer(root), clip=(...ns)=>ns.map(n=>gl.animations.find(a=>a.name===n)).find(Boolean);
  const idle=mixer.clipAction(clip('Idle_Neutral','Idle')), walk=mixer.clipAction(clip('Walk'));
  idle.play(); walk.play(); idle.time=rnd(6)*2; walk.time=rnd(7)*1.2;
  npc.userData.glb={mixer,idle,walk,speed:0,k:0,last:new THREE.Vector3().copy(npc.position),acc:0,head:root.getObjectByName('Head'),root};
  _glbCaptureRest(npc.userData.glb);                                  // FASE 90: pose de reposo de los huesos
  _glbNPCs.push(npc);
}

// ─── FASE 88: PERSONAL SIN ROSTRO PROPIO ────────────────────
// Agentes de check-in (menos la del B2), agente de la puerta A7, agente de
// informes y operarios de handling pasan a personajes con esqueleto, con
// uniforme: traje azul marino con corbata de color o chaleco reflectivo. Los
// personajes inspirados en personas reales (PSA, TCP, pilotos, B2, doctor) y
// el personal de Madrid no se tocan acá. Desde F95 también en celular
// (probado en teléfonos reales).
const STAFF_NAVY=0x1a2a4a;
function upgradeStaff(){
  if(!gltfLoader||!THREE.SkeletonUtils) return 0;   // F95: también en celular
  const ties=[0x003399,0xcc7700,0xb3262e,0x0d6e5a];
  const jobs=[];
  npcs.forEach((n,i)=>{
    const u=n.userData; if(!u.isStaff||u.role!=='agent'||u.glb) return;
    if(Math.abs(n.position.x-5.5)<0.1&&Math.abs(n.position.z-24.2)<0.3) return;   // B2: rostro propio
    if(n.position.z<ARR.regionZ) return;                                         // Madrid: otra fase
    const gate=Math.abs(n.position.z-(GATE.z+0.55))<0.3;
    const fem=!gate&&(jobs.length%2===1);
    jobs.push([n,fem?'W_Suit':'M_Suit',fem?{Black:STAFF_NAVY}:{Suit:STAFF_NAVY,Tie:gate?0xb3262e:ties[jobs.length%ties.length]}]);
  });
  _handlers.forEach((w,i)=>jobs.push([w,i===1?'W_Worker':'M_Worker',
    {Worker_Vest:0xd8ee3a,Worker_Yellow:0xf2f2ee,LightBrown:0x2a3a55,White:0x2a3a55,Brown:0x23324a,Brown2:0x1c2a44,Brown_02:0x23324a}]));
  jobs.forEach(([n,m,c],k)=>_getGlb(m).then(gl=>_attachGlbNPC(n,gl,m,100+k,c)).catch(e=>console.warn('[F88] modelo',m,e)));
  return jobs.length;
}

// ─── FASE 89: MADRID Y PERSONAJES CON ROL (PSA, B2, DOCTOR) ──
// Accesorios enganchados a los huesos: se ubican en coordenadas del personaje
// (x a su izquierda, y arriba, z adelante) en la pose de reposo y después
// acompañan cada movimiento del hueso.
const _av3=new THREE.Vector3(), _aq=new THREE.Quaternion(), _aq2=new THREE.Quaternion(), _as=new THREE.Vector3();
function _glbAcc(root,boneName,obj,off,rot){
  const b=root.getObjectByName(boneName); if(!b) return;
  const holder=root.parent; holder.getWorldQuaternion(_aq);
  const wp=new THREE.Vector3(); b.getWorldPosition(wp);
  wp.add(_av3.copy(off).multiplyScalar(GLB_HF).applyQuaternion(_aq));
  const wq=_aq.clone().multiply(_aq2.setFromEuler(rot||new THREE.Euler()));
  b.add(obj); b.updateMatrixWorld(true);
  obj.position.copy(b.worldToLocal(wp.clone()));
  const bq=new THREE.Quaternion(); b.getWorldQuaternion(bq);
  obj.quaternion.copy(bq.invert().multiply(wq));
  b.getWorldScale(_as); obj.scale.set(GLB_HF/_as.x,GLB_HF/_as.y,GLB_HF/_as.z);
}
const _accM=(c,r=0.55,m=0.1)=>new THREE.MeshStandardMaterial({color:c,roughness:r,metalness:m});
function _accGroup(parts){ const g=new THREE.Group(); parts.forEach(([geo,mat,x,y,z,rx,ry,rz])=>{ const o=new THREE.Mesh(geo,mat); o.position.set(x||0,y||0,z||0); o.rotation.set(rx||0,ry||0,rz||0); g.add(o); }); return g; }
function _accPoliceCap(){ const n=_accM(0x141c2c,0.6), gold=_accM(0xd4a832,0.3,0.6), blk=_accM(0x0a0a0a,0.3,0.2);
  return _accGroup([[new THREE.CylinderGeometry(0.128,0.122,0.075,20),n,0,0.035,0],[new THREE.CylinderGeometry(0.145,0.128,0.03,20),n,0,0.085,0.005],
    [new THREE.CylinderGeometry(0.129,0.129,0.022,20),blk,0,0.012,0],[new THREE.CylinderGeometry(0.11,0.11,0.012,20,1,false,-Math.PI/2,Math.PI),blk,0,0.002,0.06,0.25],
    [new THREE.BoxGeometry(0.035,0.028,0.006),gold,0,0.05,0.118]]); }
function _accEpaulette(stripes,col){ const base=_accM(col||0x141c2c,0.6), gold=_accM(0xd4a832,0.3,0.6), parts=[[new THREE.BoxGeometry(0.06,0.012,0.13),base,0,0,0]];
  for(let i=0;i<(stripes||1);i++) parts.push([new THREE.BoxGeometry(0.062,0.004,0.01),gold,0,0.008,-0.04+i*0.022]);
  parts.push([new THREE.SphereGeometry(0.008,6,4),gold,0,0.009,0.055]); return _accGroup(parts); }
function _accHolster(){ const l=_accM(0x1a1410,0.5), m=_accM(0x222428,0.4,0.6);
  return _accGroup([[new THREE.BoxGeometry(0.05,0.16,0.1),l,0,0,0],[new THREE.BoxGeometry(0.035,0.07,0.04),m,0,0.1,-0.02,-0.25,0,0]]); }
function _accTonfa(){ const m=_accM(0x111111,0.45,0.1);
  return _accGroup([[new THREE.CylinderGeometry(0.016,0.016,0.5,10),m,0,-0.06,0],[new THREE.CylinderGeometry(0.014,0.014,0.12,8),m,0,0.12,0.06,Math.PI/2,0,0]]); }
function _accBadge(){ return _accGroup([[new THREE.BoxGeometry(0.05,0.06,0.006),_accM(0xd4a832,0.3,0.7),0,0,0]]); }
function _accGlasses(){ const f=_accM(0x050506,0.4,0.2), parts=[];
  [-1,1].forEach(sd=>{ const cx=sd*0.042;
    parts.push([new THREE.BoxGeometry(0.06,0.006,0.006),f,cx,0.018,0],[new THREE.BoxGeometry(0.06,0.006,0.006),f,cx,-0.018,0],
               [new THREE.BoxGeometry(0.006,0.042,0.006),f,cx-0.03*sd*-1,0,0],[new THREE.BoxGeometry(0.006,0.042,0.006),f,cx+0.03*sd*-1,0,0],
               [new THREE.BoxGeometry(0.005,0.005,0.11),f,sd*0.073,0.012,-0.055]); });
  parts.push([new THREE.BoxGeometry(0.024,0.005,0.006),f,0,0.012,0]); return _accGroup(parts); }
// Policía (PSA en Buenos Aires, policía de aduana en Madrid)
function _policeKit(root){
  _glbAcc(root,'Head',_accPoliceCap(),new THREE.Vector3(0,0.122,0.005));
  _glbAcc(root,'UpperArmL',_accEpaulette(1),new THREE.Vector3(0,0.055,0));
  _glbAcc(root,'UpperArmR',_accEpaulette(1),new THREE.Vector3(0,0.055,0));
  _glbAcc(root,'Hips',_accHolster(),new THREE.Vector3(-0.17,-0.02,0.0));
  _glbAcc(root,'Hips',_accTonfa(),new THREE.Vector3(0.17,-0.02,0.0));
  _glbAcc(root,'Chest',_accBadge(),new THREE.Vector3(0.07,0.06,0.13));
}
const POLICE_COLS_M={Suit:0x070b14,White:0x0e1626,Tie:0x05070c}, POLICE_COLS_W={Black:0x070b14,White:0x0e1626};   // azul noche (los colores de estos modelos se ven más claros)
const DOCTOR_COLS={Suit:0x070c1a,White:0xe8e8e6,Tie:0x05123a,Hair:0x4a4743,Skin:0xb98762,Eyebrows:0x2a2622};   // como en su foto: canoso, traje azul noche, corbata azul
function upgradeRoles(){
  if(!gltfLoader||!THREE.SkeletonUtils) return 0;
  const jobs=[];
  // Madrid: pasajeros de la sala de equipajes y gente que espera en el hall de llegadas
  const models=['M_Casual_2','M_Casual_Hoodie','M_Suit','W_Casual','W_Formal','W_Suit'];   // F95: igual en celular
  scene.children.forEach((o,i)=>{ const u=o.userData; if(u&&u.role==='civilian'&&!u.glb&&o!==officeDoctor&&o.position.z<ARR.regionZ&&o.scale.x>0.9&&u.headGroup) jobs.push([o,models[(jobs.length*5+1)%models.length],null,null]); });
  {   // F95: también en celular
    // Policía: uniforme azul oscuro con gorra, charreteras, placa, arma enfundada y tonfa
    scene.children.forEach(o=>{ const u=o.userData; if(u&&u.role==='police'&&!u.glb) jobs.push([o,u.female?'W_Suit':'M_Suit',u.female?POLICE_COLS_W:POLICE_COLS_M,_policeKit]); });
    // Agentes que quedaban: B2 (práctica de check-in) y equipaje perdido en Madrid
    npcs.forEach(n=>{ const u=n.userData; if(u.isStaff&&u.role==='agent'&&!u.glb){ const madrid=n.position.z<ARR.regionZ; jobs.push([n,'W_Suit',{Black:madrid?0x2f5a78:STAFF_NAVY},null]); } });
    // El doctor: pelo canoso, anteojos rectangulares oscuros, traje azul, camisa blanca y corbata azul
    if(officeDoctor&&!officeDoctor.userData.glb){
      // F90: sentado en su silla, con las manos hacia el escritorio (misma pose que los pilotos)
      officeDoctor.userData.glbPose=(G)=>{ if(!G.seatAdj){ G.root.position.y-=0.12; G.seatAdj=true; } _glbSit(G); _glbArms(G,0.8,0,0); };
      jobs.push([officeDoctor,'M_Suit',DOCTOR_COLS,(r)=>_glbAcc(r,'Head',_accGlasses(),new THREE.Vector3(0,0.075,0.115))]);
    }
  }
  jobs.forEach(([n,m,c,a],k)=>_getGlb(m).then(gl=>_attachGlbNPC(n,gl,m,200+k,c,a)).catch(e=>console.warn('[F89] modelo',m,e)));
  return jobs.length;
}

// ─── FASE 90: TRIPULACIÓN (TCP Y PILOTOS) CON ESQUELETO ─────
// Poses armadas sobre los huesos (el paquete no trae "sentado"): muslos hacia
// adelante, rodillas dobladas y pies apoyados (los pies del modelo son huesos
// sueltos, por eso se reubican debajo de cada rodilla); manos a los comandos y
// saludo con el brazo cuando el piloto se da vuelta.
const _GB=['Root','UpperLegL','UpperLegR','LowerLegL','LowerLegR','FootL','FootR','UpperArmL','UpperArmR','LowerArmL','LowerArmR'];
function _glbCaptureRest(G){
  G.bn={}; G.rest={}; G.restPos={};
  if(G.head) G.headRest=G.head.quaternion.clone();
  _GB.forEach(n=>{ const b=G.root.getObjectByName(n); if(b){ G.bn[n]=b; G.rest[n]=b.quaternion.clone(); G.restPos[n]=b.position.clone(); } });
  if(G.bn.LowerLegL&&G.bn.FootL){ G.root.updateMatrixWorld(true); const a=new THREE.Vector3(), b=new THREE.Vector3(); G.bn.LowerLegL.getWorldPosition(a); G.bn.FootL.getWorldPosition(b); G.shin=a.distanceTo(b); }
}
const _kp=new THREE.Vector3(), _kd=new THREE.Vector3(), _kq=new THREE.Quaternion();
const _q1=new THREE.Quaternion(), _q2=new THREE.Quaternion(), _q3=new THREE.Quaternion(), _v1=new THREE.Vector3(), _v2=new THREE.Vector3();
// Apunta un hueso (su eje Y) hacia una dirección dada en coordenadas del personaje
// (x a su izquierda, y arriba, z adelante). Sirve para cualquier modelo, sin
// depender de cómo esté orientado cada hueso por dentro.
function _aimBone(G,name,dir){
  const b=G.bn[name]; if(!b) return;
  b.quaternion.copy(G.rest[name]); b.updateMatrixWorld(true);
  b.getWorldQuaternion(_q1); _v1.set(0,1,0).applyQuaternion(_q1);
  G.root.parent.getWorldQuaternion(_q2); _v2.copy(dir).normalize().applyQuaternion(_q2);
  _q3.setFromUnitVectors(_v1,_v2).multiply(_q1);
  b.parent.getWorldQuaternion(_q2); b.quaternion.copy(_q2.invert().multiply(_q3)); b.updateMatrixWorld(true);
}
const _DIR={thigh:new THREE.Vector3(0,0.06,1), shin:new THREE.Vector3(0,-1,0.12)};
function _glbSit(G){
  G.root.updateMatrixWorld(true);
  ['L','R'].forEach(sd=>{ _aimBone(G,'UpperLeg'+sd,_DIR.thigh); _aimBone(G,'LowerLeg'+sd,_DIR.shin);
    const ll=G.bn['LowerLeg'+sd], ft=G.bn['Foot'+sd]; if(!ll||!ft||!G.shin) return;
    ll.getWorldPosition(_kp); ll.getWorldQuaternion(_kq); _kd.set(0,1,0).applyQuaternion(_kq);
    _kp.addScaledVector(_kd,G.shin); ft.position.copy(ft.parent.worldToLocal(_kp)); ft.updateMatrixWorld(true); });
}
// Manos a los comandos y, si saluda, el brazo de afuera arriba moviendo la mano
const _aD=new THREE.Vector3();
function _glbArms(G,k,wave,t){
  G.root.updateMatrixWorld(true);
  // brazo de afuera: el más lejos del centro de la cabina
  if(G.outer==null&&G.bn.UpperArmL&&G.bn.UpperArmR){ const a=new THREE.Vector3(), b=new THREE.Vector3(); G.bn.UpperArmL.getWorldPosition(a); G.bn.UpperArmR.getWorldPosition(b); G.outer=Math.abs(a.x-CABIN.x)>Math.abs(b.x-CABIN.x)?'L':'R'; }
  ['L','R'].forEach(sd=>{ const out=sd==='L'?1:-1;
    if(sd===G.outer&&wave>0.01){
      _aimBone(G,'UpperArm'+sd,_aD.set(out*(0.45+0.3*(1-wave)),0.85*wave-0.6*(1-wave),0.15));
      _aimBone(G,'LowerArm'+sd,_aD.set(out*(0.15+Math.sin(t*11)*0.35*wave),1*wave-0.3*(1-wave),0.2));
    } else if(k>0.05){
      _aimBone(G,'UpperArm'+sd,_aD.set(out*0.28,-0.75+0.3*k,0.35+0.5*k));
      _aimBone(G,'LowerArm'+sd,_aD.set(-out*0.1,-0.45+0.25*k,0.4+0.6*k));
    }
  });
}
// Accesorios de tripulación
function _accPilotCap(){ const c=_accPoliceCap(); c.children[4].material=_accM(0xd4a832,0.25,0.7); c.children[4].scale.set(1.5,1.0,1); return c; }
function _accSunglasses(){ const g=_accGlasses(); const lens=new THREE.MeshStandardMaterial({color:0x101418,roughness:0.15,metalness:0.4,transparent:true,opacity:0.85});
  [-1,1].forEach(sd=>{ const l=new THREE.Mesh(new THREE.BoxGeometry(0.056,0.034,0.004),lens); l.position.set(sd*0.042,0,0.002); g.add(l); }); return g; }
function _accWings(){ const gold=_accM(0xd4a832,0.25,0.7); return _accGroup([[new THREE.BoxGeometry(0.09,0.014,0.005),gold,0,0,0],[new THREE.SphereGeometry(0.012,8,6),gold,0,0,0.003]]); }
function _accScarf(col){ const m=_accM(col,0.6,0); return _accGroup([[new THREE.TorusGeometry(0.075,0.018,6,18,Math.PI*1.2),m,0,0,0,Math.PI/2,0,Math.PI*0.9],[new THREE.ConeGeometry(0.035,0.09,4),m,0.03,-0.06,0.02,0.3,0,Math.PI]]); }
function _accTcpHat(col){ const m=_accM(col,0.55,0.05), b=_accM(0xd4a832,0.3,0.6); return _accGroup([[new THREE.CylinderGeometry(0.075,0.08,0.07,18),m,0,0.035,0],[new THREE.CylinderGeometry(0.081,0.081,0.012,18),b,0,0.006,0]]); }
const CREW_NAVY=0x0b1630, TCP_SCARF=0x4fa8e0;
function _pilotKit(stripes){ return (r)=>{
  _glbAcc(r,'Head',_accPilotCap(),new THREE.Vector3(0,0.125,0.005));
  _glbAcc(r,'Head',_accSunglasses(),new THREE.Vector3(0,0.075,0.115));
  _glbAcc(r,'UpperArmL',_accEpaulette(stripes,0x0b1630),new THREE.Vector3(0,0.055,0));
  _glbAcc(r,'UpperArmR',_accEpaulette(stripes,0x0b1630),new THREE.Vector3(0,0.055,0));
  _glbAcc(r,'Chest',_accWings(),new THREE.Vector3(0.07,0.075,0.13)); }; }
function _tcpKit(fem){ return (r)=>{
  _glbAcc(r,'Chest',_accWings(),new THREE.Vector3(0.07,0.075,0.13));
  if(fem){ _glbAcc(r,'Neck',_accScarf(TCP_SCARF),new THREE.Vector3(0,0.0,0.06)); _glbAcc(r,'Head',_accTcpHat(CREW_NAVY),new THREE.Vector3(0.02,0.13,-0.01),new THREE.Euler(0,0,-0.18)); } }; }
function upgradeCrew(){
  if(!gltfLoader||!THREE.SkeletonUtils) return 0;   // F95: también en celular
  const jobs=[];
  // TCP (en la puerta, en la demostración y caminando por el pasillo)
  npcs.forEach(n=>{ const u=n.userData; if(u.role!=='attendant'||u.glb) return;
    const fem=!!u.female; jobs.push([n,fem?'W_Suit':'M_Suit',fem?{Black:CREW_NAVY,White:0xf2f2f0}:{Suit:CREW_NAVY,White:0xf2f2f0,Tie:TCP_SCARF},_tcpKit(fem)]); });
  // Piloto que camina por el hall
  npcs.forEach(n=>{ const u=n.userData; if(u.role!=='pilot'||u.glb) return; jobs.push([n,'M_Suit',{Suit:CREW_NAVY,White:0xf2f2f0,Tie:0x0a0a0a},_pilotKit(4)]); });
  // Pilotos sentados en la cabina de mando: se dan vuelta y saludan
  _pilots.forEach((P,i)=>{ if(P.n.userData.glb) return;
    const fem=!!P.n.userData.female;
    P.n.userData.glbPose=(G)=>{ if(!G.seatAdj){ G.root.position.y-=0.26; G.seatAdj=true; } _glbSit(G);
      const k=1-Math.min(1,Math.abs(P.turn)/1.3);
      const a=P.state==='wave'?Math.min(1,P.t*3)*(P.t>2.3?Math.max(0,(2.8-P.t)/0.5):1):0;
      _glbArms(G,Math.max(0.15,k),a,P.t); };
    jobs.push([P.n,fem?'W_Suit':'M_Suit',fem?{Black:CREW_NAVY,White:0xf2f2f0}:{Suit:CREW_NAVY,White:0xf2f2f0,Tie:0x0a0a0a},_pilotKit(i===0?4:3)]); });
  jobs.forEach(([n,m,c,a],k)=>_getGlb(m).then(gl=>_attachGlbNPC(n,gl,m,300+k,c,a)).catch(e=>console.warn('[F90] modelo',m,e)));
  return jobs.length;
}
const _gv=new THREE.Vector3(), _gf=new THREE.Vector3(), _gw=new THREE.Vector3();
function updateGlbNPCs(delta){
  if(!_glbNPCs.length) return;
  camera.getWorldDirection(_gf);
  const cp=camera.position;
  for(const n of _glbNPCs){
    const G=n.userData.glb; if(!G||!n.visible) continue;
    n.getWorldPosition(_gw);                                          // FASE 90: posición real (algunos están dentro de otro grupo)
    const d=Math.hypot(_gw.x-G.last.x,_gw.z-G.last.z); G.last.copy(_gw);
    const sp=delta>0&&d<2&&!n.userData.glbStill?d/delta:0; G.speed+=(sp-G.speed)*Math.min(1,delta*6);
    const kT=Math.min(1,G.speed/0.6); G.k+=(kT-G.k)*Math.min(1,delta*4);
    G.acc+=delta;
    // Sólo se anima si está cerca o a la vista (las de atrás o muy lejos esperan)
    _gv.set(_gw.x-cp.x,0,_gw.z-cp.z); const dist=_gv.length();
    if(dist>45||(dist>6&&(_gv.x*_gf.x+_gv.z*_gf.z)<0)) continue;
    if(dist>22&&G.acc<1/15) continue;                    // lejos: 15 cuadros por segundo alcanzan
    G.idle.setEffectiveWeight(1-G.k); G.walk.setEffectiveWeight(G.k);
    G.walk.timeScale=Math.max(0.6,Math.min(1.5,G.speed/1.25));
    if(G.head&&G.headRest) G.head.quaternion.copy(G.headRest);      // FASE 90: la animación no mueve la cabeza: sin esto el giro se acumulaba
    G.mixer.update(G.acc); G.acc=0;
    // FASE 89: el giro de cabeza que calcula la lógica de siempre (mirar al visitante) pasa al hueso
    const hg=n.userData.headGroup; if(G.head&&hg&&(hg.rotation.y||hg.rotation.x)){ G.head.rotateY(hg.rotation.y); G.head.rotateX(-hg.rotation.x*0.6); }
    if(n.userData.glbPose) n.userData.glbPose(G);                     // FASE 90: sentado / saludo
  }
}



// ─── FASE 94: NO TRASPASAR A LAS PERSONAS ───────────────────
// El jugador choca con las personas (un círculo de ~0,5 m alrededor de cada una)
// y, si las empuja un rato desde atrás o de costado, la persona se da vuelta
// molesta y se lo dice; el jugador se detiene un momento.
const NPC_RADIUS=0.5;
const BACK_LINES=['¡Ey! No me empuje, por favor.','¡Disculpe! Un poquito de espacio, por favor.','¡Uy! Cuidado, que me pisa los talones.'];
const _push={t:0,npc:null,cool:4};
function collidePlayerNPCs(pos,delta){
  if(_flight||_autoWalk||_deplaning) return;
  let touching=null;
  for(const n of npcs){
    if(!n.visible||!n.parent||n.parent!==scene) continue;
    const dx=pos.x-n.position.x, dz=pos.z-n.position.z;
    if(Math.abs(dx)>NPC_RADIUS+0.1||Math.abs(dz)>NPC_RADIUS+0.1) continue;
    const d=Math.hypot(dx,dz)||0.001, R=NPC_RADIUS*(n.scale.x||1);
    if(d<R){ pos.x=n.position.x+dx/d*R; pos.z=n.position.z+dz/d*R; touching=n; }   // te empuja hacia afuera
  }
  if(touching!==_psaWarn.last){ if(touching&&touching.userData.role==='civilian') _psaWarnHit(); _psaWarn.last=touching; }   // FASE 123
  if(_push.cool>0) _push.cool-=delta;
  if(touching&&touching===_push.npc&&_pav.speed>0.4) _push.t+=delta; else { _push.t=Math.max(0,_push.t-delta*2); if(touching) _push.npc=touching; }
  if(_push.t>0.35&&_push.cool<=0&&!uiModalOpen&&isGameActive&&_push.npc.userData.role==='civilian'){   // sólo pasajeros (no la PSA ni el personal)
    const n=_push.npc, ud=n.userData;
    _push.t=0; _push.cool=20+Math.random()*10;
    _bump.freeze=Math.max(_bump.freeze,1.2); releaseMovementKeys(); joystick.nx=joystick.ny=0; velocity.set(0,0,0);
    if(ud.behaviorState){ ud.behaviorState='pause'; ud.behaviorTimer=3; }
    ud.lookTarget={x:pos.x,z:pos.z};
    n.rotation.y=Math.atan2(pos.x-n.position.x,pos.z-n.position.z);          // se da vuelta hacia vos
    const line=BACK_LINES[Math.floor(Math.random()*BACK_LINES.length)];
    showToast('😠 «'+line+'»');
    if(audioEnabled&&!isSpeaking) _speakTTS(line);
    logInteraction('npc','empujon');
  }
}

// ─── FASE 123: LA PSA SE ACERCA SI CHOCÁS VARIAS VECES ──────
// Si chocás a 3 pasajeros en menos de un minuto, el oficial de la PSA más
// cercano camina hasta vos, te mira y te dice «Tenga cuidado, por favor».
// Después vuelve a su lugar. No interrumpe el control de seguridad y no se
// repite antes de 2 minutos.
const PSA_WARN={hits:3,window:60,cool:120,lines:['Tenga cuidado, por favor.','Tenga cuidado, por favor. Vamos con calma.']};
const _psaWarn={times:[],last:null,cool:0,state:'idle',o:null,home:null,t:0,ph:0};
function _psaWarnHit(){
  const now=clock.getElapsedTime(); _psaWarn.times=_psaWarn.times.filter(t=>now-t<PSA_WARN.window); _psaWarn.times.push(now);
  if(_psaWarn.times.length<PSA_WARN.hits||_psaWarn.cool>0||_psaWarn.state!=='idle') return;
  if(['approach','talk','return'].includes(_psa.state)) return;           // ya está el control de seguridad
  const p=camera.position; let o=null, bd=Infinity;
  for(const n of npcs){ if(!n.visible||n._psa||n.userData.role!=='police') continue; const d=Math.hypot(n.position.x-p.x,n.position.z-p.z); if(d<bd){bd=d;o=n;} }
  if(!o||bd>40) return;
  _psaWarn.times=[]; _psaWarn.o=o; _psaWarn.state='approach'; _psaWarn.t=0; o._psa=true;
  _psaWarn.home={x:o.position.x,z:o.position.z,ry:o.rotation.y};
}
function updatePsaWarn(delta){
  const S=_psaWarn; if(S.cool>0) S.cool-=delta;
  if(S.state==='idle') return;
  const o=S.o, p=camera.position;
  const step=(tx,tz,sp)=>{ const dx=tx-o.position.x, dz=tz-o.position.z, d=Math.hypot(dx,dz);
    if(d<0.1){ o.position.y=0; return true; }
    const st=Math.min(d,sp*delta*(calmMode?0.75:1)); o.position.x+=dx/d*st; o.position.z+=dz/d*st;
    o.rotation.y=_lerpAngle(o.rotation.y,Math.atan2(dx,dz),Math.min(1,delta*8));
    S.ph+=delta*sp*4.2; _walkPose(o,S.ph,1); o.position.y=Math.abs(Math.cos(S.ph))*0.025; return false; };
  if(S.state==='approach'){
    if(!isGameActive||_flight||_autoWalk||_deplaning){ S.state='return'; return; }
    S.t+=delta;
    const dx=p.x-o.position.x, dz=p.z-o.position.z, d=Math.hypot(dx,dz)||1;
    if(d>1.3&&S.t<10){ step(p.x-dx/d*1.2,p.z-dz/d*1.2,2.3); return; }
    o.rotation.y=Math.atan2(p.x-o.position.x,p.z-o.position.z); _relaxPose(o,0);
    _bump.freeze=Math.max(_bump.freeze,1.8); releaseMovementKeys(); joystick.nx=joystick.ny=0; velocity.set(0,0,0);
    const line=PSA_WARN.lines[Math.floor(Math.random()*PSA_WARN.lines.length)];
    showToast((o.userData.female?'👮‍♀️':'👮‍♂️')+' «'+line+'»');
    if(audioEnabled&&!isSpeaking) _speakTTS(line);
    logInteraction('npc','psa_cuidado');
    S.state='talk'; S.t=0; return;
  }
  if(S.state==='talk'){
    S.t+=delta; o.rotation.y=_lerpAngle(o.rotation.y,Math.atan2(p.x-o.position.x,p.z-o.position.z),Math.min(1,delta*4));
    if(S.t>2.6) S.state='return'; return;
  }
  if(S.state==='return'&&step(S.home.x,S.home.z,1.5)){
    o.rotation.y=S.home.ry; _relaxPose(o,0); o._psa=false; S.state='idle'; S.o=null; S.cool=PSA_WARN.cool;
  }
}

// ─── FASE 93: "¡TENGA CUIDADO EN SU PASO, POR FAVOR!" ───────
// Si vas rápido directo hacia alguien y casi lo chocás, esa persona se frena,
// te mira y te lo dice; vos te detenés solo un momento. Cada tanto, no siempre.
const _npcDir=new THREE.Vector3();
const _bump={cool:6,freeze:0};
const BUMP_LINES=['¡Tenga cuidado en su paso, por favor!','¡Cuidado, por favor! Vamos con calma.','¡Epa! Con cuidado, por favor.'];
function _maybeBump(npc,ud,pdx,pdz){
  if(_bump.cool>0||_bump.freeze>0||uiModalOpen||_flight||!isGameActive) return;
  const d=Math.hypot(pdx,pdz); if(d>1.6||d<0.05) return;            // aunque se corra, si vas directo y rápido te frena
  if(_pav.speed<1.6||!_pav.mdx&&!_pav.mdz) return;
  // ¿Te movés hacia esa persona?
  const toward=-(pdx*_pav.mdx+pdz*_pav.mdz)/d; if(toward<0.65) return;
  _bump.cool=28+Math.random()*12; _bump.freeze=1.5;
  releaseMovementKeys(); joystick.nx=joystick.ny=0; velocity.set(0,0,0);
  ud.behaviorState='pause'; ud.behaviorTimer=3.2; ud.lookTarget={x:camera.position.x,z:camera.position.z};
  npc.rotation.y=Math.atan2(pdx,pdz);                                 // se da vuelta hacia vos
  const line=BUMP_LINES[Math.floor(Math.random()*BUMP_LINES.length)];
  showToast('🙋 «'+line+'»');
  if(audioEnabled&&!isSpeaking) _speakTTS(line);
  logInteraction('npc','cuidado');
}

// ─── FASE 75 (F41): CÁMARAS INTERCAMBIABLES ─────────────────
// Tres vistas: primera persona, tercera cercana y tercera panorámica. La vista
// externa sigue a la persona por detrás, se acerca si hay una pared o una
// columna en el medio (un rayo contra la geometría fija, 20 veces por segundo)
// y vuelve sola a primera persona donde el espacio es angosto: manga, cabina,
// vuelo, desembarque y pasillo de llegadas. Suavizado corto (no deja la imagen
// "flotando"); con Modo Calma, movimiento reducido o "cambio instantáneo", sin
// animación.
const _vc={ active:false, pos:new THREE.Vector3(), dist:0, hit:99, rayT:0, list:null, near:false,
            fw:new THREE.Vector3(), head:new THREE.Vector3(), dir:new THREE.Vector3(), rc:new THREE.Raycaster() };
function _camColliders(){
  if(_vc.list) return _vc.list;
  const L=[]; scene.updateMatrixWorld(true);
  scene.traverse(o=>{
    if(!o.isMesh||o.isInstancedMesh) return;
    for(let a=o;a;a=a.parent){ if(!a.visible) return; const u=a.userData; if(u&&(u.isNPC||u.isPlayer||u.isStaff)) return; }
    const m=Array.isArray(o.material)?o.material[0]:o.material;
    if(!m||m.visible===false||(m.transparent&&m.opacity<0.15)) return;   // cajas de interacción invisibles
    L.push(o);
  });
  return (_vc.list=L);
}
function _camForcedFirst(){
  const p=camera.position;
  if(_flight||_autoWalk||_deplaning) return true;
  if(p.z<ARR.regionZ) return !_inBagHall();           // Madrid: sólo la sala de equipajes es amplia
  return p.z<AIRSIDE.cutZ;                             // manga y cabina
}
function _camSmooth(){ return !(_camInstant||calmMode||prefersReducedMotion()); }
function updateViewCam(delta){
  const mode=CAM_MODES[camMode];
  if(!isGameActive||camMode===0||_camForcedFirst()){ _vc.active=false; _vc.dist=0; return camera; }
  if(!viewCam) viewCam=new THREE.PerspectiveCamera(camera.fov,camera.aspect,0.05,camera.far);
  if(viewCam.fov!==camera.fov||viewCam.aspect!==camera.aspect){ viewCam.fov=camera.fov; viewCam.aspect=camera.aspect; viewCam.updateProjectionMatrix(); }
  const p=camera.position, fw=_vc.fw; camera.getWorldDirection(fw);
  const head=_vc.head.set(p.x,p.y-0.1,p.z);
  let fx=fw.x, fz=fw.z; const fl=Math.hypot(fx,fz)||1; fx/=fl; fz/=fl;
  const pitch=Math.asin(Math.max(-1,Math.min(1,fw.y)));
  // Mirar hacia arriba baja la cámara; mirar hacia abajo la sube (como una órbita suave)
  const elev=Math.max(-0.2,Math.min(1.0,Math.atan2(mode.up,mode.back)-pitch*0.55));
  // Atrás y un poco a la derecha ("sobre el hombro"): el centro de la pantalla
  // queda libre para la mira y los avisos de interacción
  // Pantalla vertical (celular): menos corrimiento lateral y un poco más lejos
  const narrow=Math.min(1,camera.aspect*1.15);
  const rx=-fz, rz=fx, sd=(mode.side||0)*narrow*narrow;
  const L0=Math.hypot(mode.back+(1-narrow)*1.6,mode.up);
  const dir=_vc.dir.set(-fx*Math.cos(elev)*L0+rx*sd,Math.sin(elev)*L0,-fz*Math.cos(elev)*L0+rz*sd);
  const L=dir.length(); dir.multiplyScalar(1/L);
  // Rayo contra paredes, techo y estructuras (no contra personas)
  _vc.rayT-=delta;
  if(_vc.rayT<=0||!_vc.active){ _vc.rayT=0.05;
    _vc.rc.set(head,dir); _vc.rc.near=0.1; _vc.rc.far=L+0.35;
    const hit=_vc.rc.intersectObjects(_camColliders(),false)[0];
    _vc.hit=hit?Math.max(0.3,hit.distance-0.35):L;
  }
  const want=Math.min(L,_vc.hit);
  const smooth=_camSmooth();
  if(!_vc.active) _vc.dist=smooth?0.6:want;           // al entrar en tercera persona se aleja de a poco
  // Acercarse es inmediato (no atraviesa nada); alejarse es gradual
  if(want<_vc.dist||!smooth) _vc.dist=want; else _vc.dist+=(want-_vc.dist)*Math.min(1,delta*3);
  const tx=head.x+dir.x*_vc.dist, ty=Math.max(0.35,head.y+dir.y*_vc.dist), tz=head.z+dir.z*_vc.dist;
  if(!_vc.active||!smooth) _vc.pos.set(tx,ty,tz);
  else { const k=1-Math.exp(-delta*14); _vc.pos.x+=(tx-_vc.pos.x)*k; _vc.pos.y+=(ty-_vc.pos.y)*k; _vc.pos.z+=(tz-_vc.pos.z)*k; }
  // Demasiado cerca de una pared: la vista externa no aporta, se usa la de los ojos
  _vc.near=_vc.near?_vc.dist<1.6:_vc.dist<1.3;   // con margen, para que no parpadee
  _vc.active=true; _vc.eye=_vc.near;
  if(_vc.near) return camera;                          // se dibuja desde los ojos y el avatar se oculta
  viewCam.position.copy(_vc.pos);
  viewCam.lookAt(head.x+fw.x*3+rx*sd,head.y+fw.y*3+(mode.lift||0),head.z+fw.z*3+rz*sd);
  return viewCam;
}
function setCamMode(m,silent){
  camMode=((m%3)+3)%3; isThirdPerson=camMode>0;
  try{ localStorage.setItem('aerocalma_cam',String(camMode)); }catch(e){}
  _syncCamUI();
  if(!silent){
    const M=CAM_MODES[camMode];
    showToast(M.ico+' '+M.name+(camMode>0&&isGameActive&&_camForcedFirst()?' · acá se ve en primera persona (espacio angosto)':''));
  }
}
function cycleCamMode(){ setCamMode(camMode+1); }
function toggleCamInstant(){
  _camInstant=!_camInstant;
  try{ localStorage.setItem('aerocalma_cam_instant',_camInstant?'1':'0'); }catch(e){}
  _syncCamUI();
}
function _syncCamUI(){
  const M=CAM_MODES[camMode];
  const b=document.getElementById('btn-hud-cam');
  if(b){ b.textContent='🎥 '+M.ico; b.setAttribute('aria-label','Cambiar cámara. Ahora: '+M.name); b.title='Cámara: '+M.name+' (Tab)'; }
  const l=document.getElementById('cam-status-label'); if(l) l.textContent=M.name;
  const i=document.getElementById('cam-instant-label'); if(i) i.textContent=_camInstant?'Instantáneo':'Suave';
  const ib=document.getElementById('btn-cam-instant'); if(ib) ib.setAttribute('aria-pressed',_camInstant?'true':'false');
}



// ─── FASE 79 (F45): "NECESITO UNA PAUSA" ────────────────────
// Botón siempre visible durante el recorrido (y tecla P). Detiene el
// recorrido, baja el sonido y el movimiento de la escena, y ofrece
// herramientas de regulación. Nada es obligatorio: se puede volver al
// recorrido o terminar por hoy en cualquier momento. No reemplaza un
// tratamiento ni es un servicio de urgencias.
const CARE_PRESENT=[
  'Mirá a tu alrededor, fuera de la pantalla. Nombrá en voz baja dónde estás, qué día es y más o menos qué hora.',
  'Sentí el apoyo: los pies en el piso, la espalda en el respaldo, las manos sobre algo firme.',
  'Esto es una simulación. Lo que tu cuerpo siente es real, y también es real que ahora estás en tu lugar, a salvo.',
  'Mové despacio los dedos de las manos y de los pies. Cuando quieras, volvé a mirar la pantalla.'
];
const CARE_MUSCLE=[
  {zona:'Manos',tensa:'Cerrá los puños con fuerza moderada',suelta:'Abrí las manos y dejalas pesadas'},
  {zona:'Hombros',tensa:'Subí los hombros hacia las orejas',suelta:'Dejalos caer y alejarse de las orejas'},
  {zona:'Cara',tensa:'Apretá suavemente los dientes y los ojos',suelta:'Aflojá la mandíbula y la frente'},
  {zona:'Piernas',tensa:'Empujá los pies contra el piso',suelta:'Soltá y sentí el peso de las piernas'}
];
const CARE_THOUGHTS=[
  {q:'¿Y si me agarra un ataque de pánico y no puedo salir?',a:'Un ataque de pánico es muy incómodo, pero no es peligroso, y siempre termina: sube, llega a un pico y baja. Aunque no puedas bajarte, sí podés hacer cosas: soltar el aire lento, avisar a la tripulación, usar esta pausa. La crisis de pánico muchas veces aparece porque nuestro cerebro interpreta que no puede controlar la situación, que no puede dirigir el avión y a su vez, siente un encierro y lo interpreta como una situación de riesgo de vida, ello es un error de percepción y se le atribuye a nuestro cerebro primitivo, por eso, la exposición paulatina al vuelo, es curativa en muchas de las veces, porque nuestro cerebro necesita aprender que es un medio seguro de transporte.'},   // FASE 110: texto del Dr.
  {q:'¿Y si el avión se cae?',a:'Es un pensamiento que aparece con mucha fuerza cuando hay miedo, pero es un pensamiento, no un pronóstico. Volar en avión comercial es una de las formas más seguras de viajar y cada vuelo tiene muchas capas de control.'},
  {q:'¿Y si hay turbulencia y no lo soporto?',a:'La turbulencia es incómoda y dura un rato. El avión está preparado para ella; tu parte es el cinturón y respirar. Lo incómodo se puede atravesar aunque no te guste. Las turbulencias estimulan la incertidumbre, y la sensación de que nadie está intentando controlarla, para los pilotos, en cambio, las turbulencias le generan una curiosidad y una actitud de corrección de parámetros, para ellos es entretenido solucionarlas y llevar el avión a destino, ya sea corrigiendo altura o desviando un poco del tramo pre seleccionado.'},   // FASE 110: texto del Dr.
  {q:'¿Y si me descompongo o me mareo?',a:'La tripulación está entrenada para ayudar y hay elementos a bordo. Avisar no es molestar: es para lo que están.'},
  {q:'¿Y si los demás notan que tengo miedo?',a:'Mucha gente siente miedo al volar: es más común de lo que parece. Lo que te pasa por dentro se ve mucho menos de lo que lo sentís. Es muy común tener miedo, puede pasar que alguien experimentado en volar, también lo sienta, pero en los aviones siempre viajan personas muy predispuestas a ayudar y son entusiastas de la aviación y del volar.'}   // FASE 110: texto del Dr.
];
let _care={ open:false, ret:false, step:0, timer:null };
function openCare(){
  if(!isGameActive||_care.open) return;
  if(isPaused) return;
  _care.open=true; _care.ret=false;
  stopSpeech(); if(typeof _voicePause==='function') _voicePause(true);
  if(audioCtx&&ambientMaster) setAmbientMasterTarget(0.3,1.0);
  _careMenu();
  openUiModal('care-modal');
  logInteraction('pausa','abrir');
}
function _careRestoreAudio(){ if(audioCtx&&ambientMaster&&audioEnabled) setAmbientMasterTarget(calmMode?0.45:1.0,1.6); if(typeof _voicePause==='function') _voicePause(false); }
function closeCare(){
  clearInterval(_care.timer); _care.timer=null;
  _care.open=false; _care.ret=false;
  _careRestoreAudio();
  closeUiModal('care-modal');
  showToast('🌿 Seguimos cuando quieras. La pausa está siempre arriba a la izquierda.');
}
function endForToday(){
  clearInterval(_care.timer); _care.open=false; _care.ret=false;
  document.getElementById('care-modal').classList.add('hidden'); uiModalOpen=false;
  logInteraction('pausa','terminar');
  returnToMenu();
}
function _careMenu(){
  clearInterval(_care.timer); _care.timer=null;
  document.getElementById('care-menu').classList.remove('hidden');
  document.getElementById('care-detail').classList.add('hidden');
  const cl=document.getElementById('care-calm-label'); if(cl) cl.textContent=calmMode?'activado':'desactivado';
}
function _careDetail(title,html){
  document.getElementById('care-menu').classList.add('hidden');
  document.getElementById('care-detail').classList.remove('hidden');
  document.getElementById('care-dt').textContent=title;
  const b=document.getElementById('care-body'); b.innerHTML=''; if(html) b.appendChild(html);
  const box=document.querySelector('#care-modal .interact-box'); if(box) box.scrollTop=0;
}
function _el(tag,cls,txt){ const e=document.createElement(tag); if(cls) e.className=cls; if(txt!=null) e.textContent=txt; return e; }
function _careSteps(list,render){
  const wrap=_el('div','care-steps'); let i=0;
  const body=_el('div','care-step'); const nav=_el('div','care-nav');
  const prev=_el('button','btn-ghost','←'), next=_el('button','btn-primary','Siguiente');
  prev.type=next.type='button'; prev.setAttribute('aria-label','Paso anterior');
  const draw=()=>{ body.innerHTML=''; render(body,list[i],i); prev.disabled=i===0; next.textContent=i===list.length-1?'Listo ✓':'Siguiente'; };
  prev.onclick=()=>{ if(i>0){ i--; clearInterval(_care.timer); draw(); } };
  next.onclick=()=>{ clearInterval(_care.timer); if(i<list.length-1){ i++; draw(); } else _careMenu(); };
  nav.append(prev,next); wrap.append(body,nav); draw(); return wrap;
}
function careOpenTool(id){
  logInteraction('pausa',id);
  if(id==='present'){
    _careDetail('🌍 Volver al presente',_careSteps(CARE_PRESENT,(b,t,i)=>{ b.append(_el('p','care-n',(i+1)+' de '+CARE_PRESENT.length),_el('p','care-big',t)); }));
  } else if(id==='muscle'){
    const intro=_el('p','care-note','Tensá sin llegar al dolor. Si alguna zona duele o tenés una lesión, salteala o sólo soltá, sin tensar.');
    const steps=_careSteps(CARE_MUSCLE,(b,m,i)=>{
      const cnt=_el('div','care-count','');
      const go=_el('button','btn-ghost','▶ Guiarme con tiempos'); go.type='button';
      go.onclick=()=>{ clearInterval(_care.timer); let ph='tensa', n=5; cnt.textContent='Tensá… '+n; go.disabled=true;
        _care.timer=setInterval(()=>{ n--; if(n>0){ cnt.textContent=(ph==='tensa'?'Tensá… ':'Soltá y notá la diferencia… ')+n; return; }
          if(ph==='tensa'){ ph='suelta'; n=10; cnt.textContent='Soltá y notá la diferencia… '+n; }
          else { clearInterval(_care.timer); cnt.textContent='✓ Bien. Cuando quieras, pasá a la siguiente.'; go.disabled=false; } },1000); };
      b.append(_el('p','care-n',(i+1)+' de '+CARE_MUSCLE.length+' · '+m.zona),_el('p','care-big',m.tensa+' durante 5 segundos…'),_el('p','care-big care-soft','…y '+m.suelta.charAt(0).toLowerCase()+m.suelta.slice(1)+' durante 10 segundos.'),go,cnt);
    });
    const w=_el('div'); w.append(intro,steps); _careDetail('💪 Relajación muscular breve',w);
  } else if(id==='body'){
    const it=AEROINFO.find(a=>a.id==='cuerpo'); const ul=_el('ul','care-list');
    (it?it.points:[]).forEach(p=>ul.appendChild(_el('li',null,p)));
    const w=_el('div'); w.append(_el('p','care-note','Lo que sentís es real y es la respuesta de alarma del cuerpo. No significa que algo malo esté pasando.'),ul);
    _careDetail('💓 Sensaciones de ansiedad',w);
  } else if(id==='thoughts'){
    const w=_el('div'); w.append(_el('p','care-note','Elegí el pensamiento que más se parece al tuyo:'));
    const list=_el('div','care-thoughts'); const ans=_el('div','care-answer hidden');
    CARE_THOUGHTS.forEach(t=>{ const b=_el('button','care-thought',t.q); b.type='button';
      b.onclick=()=>{ list.querySelectorAll('.care-thought').forEach(x=>x.setAttribute('aria-pressed','false')); b.setAttribute('aria-pressed','true');
        ans.innerHTML=''; ans.append(_el('p','care-big',t.a),_el('p','care-n','Preguntas que ayudan:'));
        const q=_el('ul','care-list'); ['¿Qué tan probable es, de verdad, comparado con lo que siento?','¿Qué le diría a una persona querida que piensa esto?','Si pasara algo incómodo, ¿qué podría hacer yo?'].forEach(x=>q.appendChild(_el('li',null,x)));
        ans.append(q); ans.classList.remove('hidden'); ans.scrollIntoView({block:'nearest'}); };
      list.appendChild(b); });
    w.append(list,ans); _careDetail('💭 Pensamientos que se adelantan',w);
  } else if(id==='breath'||id==='ground'){
    _care.ret=true;
    document.getElementById('care-modal').classList.add('hidden');
    if(id==='breath') openBreathing(); else { uiModalOpen=true; openGrounding(); }
  } else if(id==='calm'){
    toggleCalmMode(); if(audioCtx&&ambientMaster) setAmbientMasterTarget(0.3,0.6);
    _careMenu();
  }
}
// Al cerrar respiración o grounding abiertos desde la pausa, se vuelve al menú de la pausa
function _careBack(){
  if(!_care.ret||!_care.open) return;
  _care.ret=false;
  setTimeout(()=>{ _careMenu(); openUiModal('care-modal'); },60);
}

// ─── FASE 78 (F44): CENTRO DE INFORMACIÓN AERONÁUTICA Y CALMA ───
// Pantalla en la sala de embarque con 9 tarjetas educativas (FASE 111: +comer y tomar): explicación
// sencilla, ilustración animada (quieta con movimiento reducido o Modo Calma)
// y lectura en voz alta. Todo es material educativo: no hay pronósticos ni
// datos de vuelos reales. Textos originales del consultorio, para revisión.
const AEROINFO=[
  {id:'vuela',ico:'✈️',title:'Cómo vuela un avión',short:'Alas, aire y motores',anim:'wing',points:[
    'Las alas tienen una forma y un ángulo que desvían el aire hacia abajo. El aire, a cambio, empuja el ala hacia arriba: eso es la sustentación.',
    'Los motores no "sostienen" el avión: lo empujan hacia adelante para que el aire siga pasando por las alas.',
    'Los aviones de dos motores están diseñados y certificados para poder seguir volando y aterrizar con uno solo.',
    'Aunque no lo veas, el aire es un medio muy firme a esa velocidad: el avión se apoya en él como un barco en el agua.']},
  {id:'turb',ico:'〰️',title:'Qué es la turbulencia',short:'Aire en movimiento',anim:'turb',points:[
    'Es aire que se mueve de forma desigual: por el sol que calienta el suelo, las montañas, las nubes o los cambios de viento. Se parece a los pozos de un camino o a las olas para un barco.',
    'Los aviones se diseñan y prueban para soportar cargas mayores que las de la turbulencia habitual.',
    'Las tripulaciones la anticipan con pronósticos y reportes de otros aviones, y muchas veces cambian de altura para buscar aire más tranquilo.',
    'Lo que sí te toca a vos: el cinturón abrochado mientras estés sentado. Las sacudidas se sienten más grandes de lo que realmente son.']},
  {id:'sonidos',ico:'🔊',title:'Los sonidos del vuelo',short:'Normales y esperables',anim:'sound',points:[
    'Cambios en el ruido de los motores: después del despegue y al empezar a bajar se reduce la potencia. Es planificado, no es una falla.',
    'Un golpe seco debajo del piso: el tren de aterrizaje que se guarda o se baja.',
    'Zumbidos o chirridos en las alas: los flaps, que se extienden para volar más lento en el despegue y el aterrizaje. En algunos aviones Airbus, además, se oye un sonido parecido a un ladrido: es parte del sistema hidráulico.',
    'Las campanitas ("ding") son avisos entre tripulantes o para los carteles del cinturón.',
    'Cuando algo requiere que hagas algo, la tripulación te lo dice en voz clara por los altavoces. Si nadie te pide nada, lo que escuchás es parte del funcionamiento normal.']},
  {id:'despegue',ico:'🛫',title:'El despegue',short:'Paso a paso',anim:'takeoff',points:[
    'Los motores suben la potencia y el avión acelera por la pista: vas a sentir que el asiento te empuja la espalda. La carrera dura menos de un minuto.',
    'El piloto levanta la nariz y el avión se separa del suelo. Es común sentir un pequeño "vacío" en el estómago.',
    'Se escucha el golpe del tren que se guarda. Al rato bajan un poco la potencia y el ruido: es normal.',
    'De noche apagan o atenúan las luces de la cabina para que los ojos se acostumbren a la oscuridad de afuera.']},
  {id:'aterrizaje',ico:'🛬',title:'El aterrizaje',short:'Descenso y llegada',anim:'landing',points:[
    'El descenso empieza bastante antes de llegar y es gradual. Para los oídos ayuda tragar, bostezar o masticar.',
    'Vas a oír los flaps y el tren de aterrizaje que baja, con un golpe y más ruido de aire.',
    'El contacto con la pista puede ser suave o firme. En pista mojada a veces se apoya con firmeza a propósito, para frenar mejor.',
    'Después se escucha un rugido fuerte y se siente un empuje hacia adelante: son los frenos y los reversores de los motores ayudando a frenar.']},
  {id:'goaround',ico:'🔁',title:'Aproximación frustrada (go-around)',short:'Volver a intentar',anim:'goaround',points:[
    'A veces, en lugar de aterrizar, el avión vuelve a subir y da una vuelta para intentarlo de nuevo.',
    'Se hace cuando algo no está ideal: la pista todavía ocupada, viento cambiante o una aproximación que no quedó prolija.',
    'Es una maniobra normal, entrenada y prevista: es una decisión de seguridad, no una emergencia.',
    'Se siente así: los motores aceleran de golpe, la nariz sube y se guarda el tren. A los pocos minutos se vuelve a aproximar y se aterriza.']},
  {id:'seguridad',ico:'🛡️',title:'Cómo funciona la seguridad',short:'Capas que se cuidan',anim:'checks',points:[
    'Dos pilotos que se controlan entre sí y siguen listas de verificación en cada etapa del vuelo.',
    'Controladores de tránsito aéreo que separan a los aviones y los guían desde tierra.',
    'Mantenimiento programado y sistemas importantes duplicados: si uno falla, hay otro.',
    'La demostración de seguridad es obligatoria en todos los vuelos. Que te la expliquen no significa que algo vaya a pasar: es parte de la rutina.']},
  {id:'cuerpo',ico:'💓',title:'Sensaciones en el cuerpo',short:'Qué puede aparecer',anim:'body',points:[
    'Con ansiedad pueden aparecer: corazón rápido, falta de aire, manos que transpiran, tensión, mareo o "nudo" en el estómago.',
    'Son la respuesta de alarma del cuerpo (adrenalina). Son molestas, pero no son peligrosas, y bajan solas con el tiempo.',
    'Ayuda: soltar el aire lento, apoyar los pies en el piso, nombrar lo que ves y escuchar, y recordar que la sensación sube y después baja.',
    'Si aparece algo distinto a lo habitual o un síntoma que te preocupa, avisale a la tripulación: está para ayudarte.']},
  // FASE 111: novena tarjeta, texto del Dr. Dagnino (audio 38).
  // Marcas en los puntos: '§' = título de sección, '¶' = subtítulo, '~' = texto suelto sin viñeta, '·' = nota al pie.
  {id:'comer',ico:'🍽️',title:'Alimentación e hidratación durante el viaje',short:'Comer bien e hidratarse',anim:'food',points:[
    '~Comer bien, hidratarse y viajar con mayor bienestar.',
    '~Viajar en avión implica cambios de horarios, rutinas y condiciones ambientales. Una alimentación adecuada puede ayudarte a sentirte más cómodo durante el viaje y a reducir algunas molestias físicas.',
    '§1. Antes del vuelo',
    '~Lo recomendable es comer con tranquilidad, preferentemente alimentos que ya conocés y tolerás bien.',
    '¶¿Qué podés comer?',
    'Una comida liviana con arroz, pastas, pollo, pescado o verduras cocidas.',
    'Frutas, yogur o tostadas, según tu tolerancia habitual.',
    'Porciones moderadas a incluso menores, evitando llegar al aeropuerto con demasiada hambre o excesivamente lleno con pesadez.',
    '¶¿Qué conviene tomar?',
    'Agua, distribuida a lo largo del día.',
    'Infusiones suaves, si las tolerás.',
    '~Evitá el exceso de café, bebidas energizantes y ALCOHOL, especialmente si sos propenso a la ansiedad, las palpitaciones o las molestias digestivas.',
    '~No es conveniente realizar ayunos prolongados sin indicación médica.',
    '§2. Durante el vuelo',
    '~En la cabina, el aire suele tener poca humedad. Esto puede producir sequedad en la boca, los ojos y las vías respiratorias.',
    '¶¿Qué podés comer?',
    'Comidas livianas y porciones moderadas, es preferible comer continuamente pequeñas porciones que mucha cantidad de una sola vez.',
    'Frutas o pequeños refrigerios.',
    'Galletitas, tostadas o alimentos sencillos si sentís náuseas.',
    'Los alimentos habituales que mejor tolere tu organismo.',
    '~Si tenés tendencia a la distensión abdominal, moderá las comidas muy abundantes, grasas o los alimentos que habitualmente te producen gases. POR ELLO, ¡EVITAR GASIFICADOS!',
    '¶¿Qué conviene tomar?',
    'Agua de manera regular, según la sed y tus necesidades.',
    'Evitá consumir alcohol para intentar dormir o controlar el miedo.',
    'Moderá las bebidas con mucha cafeína si aumentan tu nerviosismo.',
    '§3. Después del vuelo',
    '~Al llegar, el organismo necesita adaptarse nuevamente a la actividad, la alimentación y, en algunos casos, a un nuevo horario.',
    '¶¿Qué podés comer?',
    'Una comida equilibrada con proteínas, verduras y cereales.',
    'Frutas frescas.',
    'Alimentos habituales, respetando tu apetito.',
    '¶¿Qué conviene tomar?',
    'Agua para mantener una hidratación adecuada.',
    'Evitá compensar el cansancio con cantidades excesivas de café o bebidas energizantes.',
    '~En viajes largos, intentá retomar progresivamente los horarios locales de alimentación y descanso.',
    '§Un consejo de AeroCalma',
    '~No necesitás controlar cada detalle del viaje para sentirte mejor.',
    '~Comer sin apuro, beber agua y escuchar las necesidades de tu cuerpo son pequeñas conductas de autocuidado que pueden acompañarte desde que salís de casa hasta que llegás a destino.',
    '·AeroCalma — Consultorio de Psiquiatría Dagnino.',
    '·Información general orientativa. Las personas con diabetes, enfermedades renales o cardíacas, restricciones de líquidos, alergias alimentarias u otras condiciones médicas deben seguir sus indicaciones particulares.']}
];
// FASE 111: puntos con marca de formato (ver tarjeta 'comer'); los demás son viñetas comunes
function _aiPointText(p){ return /^[§¶~·]/.test(p)?p.slice(1):p; }
let _ai={ idx:-1, raf:0, t0:0 };
function _aiDraw(kind,ctx,W,H,t){
  ctx.clearRect(0,0,W,H);
  const g=ctx.createLinearGradient(0,0,0,H); g.addColorStop(0,'#dff0fb'); g.addColorStop(1,'#f5fafd'); ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
  const navy='#16324a', acc='#2f8fd8', soft='#9fc6e4';
  const plane=(x,y,a,sc)=>{ ctx.save(); ctx.translate(x,y); ctx.rotate(a); ctx.scale(sc,sc); ctx.fillStyle=navy;
    ctx.beginPath(); ctx.ellipse(0,0,46,8,0,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-6,0); ctx.lineTo(-20,26); ctx.lineTo(-10,26); ctx.lineTo(10,0); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-34,-2); ctx.lineTo(-46,-20); ctx.lineTo(-38,-20); ctx.lineTo(-26,-2); ctx.fill(); ctx.restore(); };
  ctx.lineCap='round';
  if(kind==='wing'){
    ctx.strokeStyle=soft; ctx.lineWidth=3;
    for(let i=0;i<6;i++){ const y=H*0.28+i*H*0.09; ctx.setLineDash([18,14]); ctx.lineDashOffset=-t*60; ctx.beginPath(); ctx.moveTo(20,y); ctx.bezierCurveTo(W*0.4,y-(i<3?24:-6),W*0.6,y+(i<3?6:22),W-20,y+(i<3?24:30)); ctx.stroke(); }
    ctx.setLineDash([]);
    ctx.fillStyle=navy; ctx.beginPath(); ctx.moveTo(W*0.3,H*0.52); ctx.bezierCurveTo(W*0.38,H*0.36,W*0.62,H*0.4,W*0.72,H*0.56); ctx.bezierCurveTo(W*0.6,H*0.55,W*0.42,H*0.56,W*0.3,H*0.52); ctx.fill();
    const up=Math.sin(t*2)*4; ctx.strokeStyle='#1a9050'; ctx.lineWidth=6; ctx.beginPath(); ctx.moveTo(W*0.5,H*0.42); ctx.lineTo(W*0.5,H*0.16+up); ctx.stroke();
    ctx.fillStyle='#1a9050'; ctx.beginPath(); ctx.moveTo(W*0.5-12,H*0.2+up); ctx.lineTo(W*0.5+12,H*0.2+up); ctx.lineTo(W*0.5,H*0.1+up); ctx.fill();
    ctx.font='bold 16px Arial'; ctx.fillText('Sustentación',W*0.5+18,H*0.2);
    ctx.fillStyle=acc; ctx.fillText('Aire',24,H*0.24);
  } else if(kind==='turb'){
    ctx.strokeStyle=soft; ctx.lineWidth=3;
    for(let i=0;i<4;i++){ const y=H*0.3+i*H*0.15; ctx.beginPath(); for(let x=0;x<=W;x+=8){ const yy=y+Math.sin(x*0.03+t*1.5+i)*7; x?ctx.lineTo(x,yy):ctx.moveTo(x,yy); } ctx.stroke(); }
    plane(W*0.5,H*0.5+Math.sin(t*2.2)*4,Math.sin(t*1.7)*0.03,1.4);
    ctx.fillStyle=navy; ctx.font='bold 15px Arial'; ctx.textAlign='center'; ctx.fillText('Movimientos de pocos metros: se sienten más grandes',W/2,H-16); ctx.textAlign='left';
  } else if(kind==='sound'){
    const items=[['Motores','⚙️'],['Tren','⬇️'],['Flaps','〰️'],['Ding','🔔']];
    items.forEach((it,i)=>{ const x=W*(0.14+i*0.24), y=H*0.48;
      for(let k=0;k<3;k++){ const r=((t*0.6+k/3+i*0.2)%1); ctx.strokeStyle=`rgba(47,143,216,${(1-r)*0.6})`; ctx.lineWidth=3; ctx.beginPath(); ctx.arc(x,y,18+r*40,0,Math.PI*2); ctx.stroke(); }
      ctx.font='30px Arial'; ctx.textAlign='center'; ctx.fillText(it[1],x,y+10); ctx.fillStyle=navy; ctx.font='bold 15px Arial'; ctx.fillText(it[0],x,y+76); });
    ctx.textAlign='left';
  } else if(kind==='takeoff'||kind==='landing'){
    ctx.fillStyle='#5d6b78'; ctx.fillRect(0,H*0.8,W,H*0.2); ctx.fillStyle='#fff'; for(let x=0;x<W;x+=60) ctx.fillRect((x-(t*90)%60)+0,H*0.89,30,4);
    const p=(t*0.18)%1;
    if(kind==='takeoff'){ const x=W*0.1+p*W*0.85, lift=p<0.45?0:(p-0.45)*1.6; plane(x,H*0.74-lift*H*0.55,-Math.min(0.28,lift*0.6),1.2); }
    else { const x=W*0.05+p*W*0.85, dn=Math.min(1,p/0.6); plane(x,H*0.2+dn*(H*0.54),dn<1?0.06:0,1.2); }
  } else if(kind==='goaround'){
    ctx.fillStyle='#5d6b78'; ctx.fillRect(W*0.55,H*0.84,W*0.4,10);
    ctx.strokeStyle=soft; ctx.lineWidth=3; ctx.setLineDash([10,10]);
    ctx.beginPath(); ctx.moveTo(W*0.05,H*0.25); ctx.lineTo(W*0.55,H*0.72); ctx.bezierCurveTo(W*0.72,H*0.85,W*0.9,H*0.5,W*0.85,H*0.25); ctx.bezierCurveTo(W*0.8,H*0.05,W*0.3,H*0.05,W*0.12,H*0.2); ctx.stroke(); ctx.setLineDash([]);
    const p=(t*0.12)%1; let x,y,a;
    if(p<0.45){ const k=p/0.45; x=W*0.05+k*W*0.5; y=H*0.25+k*H*0.47; a=0.12; }
    else { const k=(p-0.45)/0.55, ang=Math.PI*0.9*k; x=W*0.55+Math.sin(ang)*W*0.3; y=H*0.72-(1-Math.cos(ang))*H*0.3; a=-0.25; }
    plane(x,y,a,1.1); ctx.fillStyle=navy; ctx.font='bold 15px Arial'; ctx.fillText('Sube, da la vuelta y vuelve a aproximar',W*0.05,H-12);
  } else if(kind==='checks'){
    const L=['Dos pilotos','Listas de verificación','Control de tránsito aéreo','Sistemas duplicados','Mantenimiento'];
    const n=Math.floor((t*0.8)%(L.length+2));
    L.forEach((txt,i)=>{ const y=H*0.16+i*H*0.15; ctx.fillStyle='#fff'; ctx.fillRect(W*0.12,y,W*0.76,H*0.11); ctx.strokeStyle='#cfe0ee'; ctx.strokeRect(W*0.12,y,W*0.76,H*0.11);
      const on=i<n; ctx.fillStyle=on?'#1a9050':'#cfe0ee'; ctx.beginPath(); ctx.arc(W*0.17,y+H*0.055,10,0,Math.PI*2); ctx.fill();
      if(on){ ctx.strokeStyle='#fff'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(W*0.17-5,y+H*0.055); ctx.lineTo(W*0.17-1,y+H*0.055+4); ctx.lineTo(W*0.17+6,y+H*0.055-4); ctx.stroke(); }
      ctx.fillStyle=navy; ctx.font='bold 16px Arial'; ctx.fillText(txt,W*0.21,y+H*0.07); });
  } else if(kind==='body'){
    ctx.strokeStyle='#e05a5a'; ctx.lineWidth=3; ctx.beginPath();
    for(let x=0;x<=W*0.55;x+=4){ const ph=(x/W*6-t*1.2)%1, k=(ph+1)%1; const y=H*0.4+(k>0.45&&k<0.5?-30:k>0.5&&k<0.55?20:0); x?ctx.lineTo(x,y):ctx.moveTo(x,y); } ctx.stroke();
    const br=0.5+0.5*Math.sin(t*0.9); ctx.fillStyle='rgba(47,143,216,0.18)'; ctx.beginPath(); ctx.arc(W*0.77,H*0.45,30+br*34,0,Math.PI*2); ctx.fill();
    ctx.fillStyle=navy; ctx.font='bold 15px Arial'; ctx.textAlign='center'; ctx.fillText(br>0.5?'Inhalá…':'Soltá lento…',W*0.77,H*0.47);
    ctx.fillText('La sensación sube… y baja',W*0.28,H*0.78); ctx.textAlign='left';
  } else if(kind==='food'){   // FASE 111: vaso de agua que se toma de a sorbos + recordatorios
    const gx=W*0.2, gy=H*0.2, gw=W*0.16, gh=H*0.56, lvl=0.35+0.25*(0.5+0.5*Math.sin(t*0.7));
    ctx.fillStyle='rgba(47,143,216,0.35)'; ctx.beginPath(); const wy=gy+gh*(1-lvl);
    ctx.moveTo(gx+gw*0.06,wy); for(let x=0;x<=gw*0.88;x+=4) ctx.lineTo(gx+gw*0.06+x,wy+Math.sin(x*0.15+t*2.5)*2.5);
    ctx.lineTo(gx+gw*0.9,gy+gh); ctx.lineTo(gx+gw*0.1,gy+gh); ctx.closePath(); ctx.fill();
    ctx.strokeStyle=navy; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(gx,gy); ctx.lineTo(gx+gw*0.1,gy+gh); ctx.lineTo(gx+gw*0.9,gy+gh); ctx.lineTo(gx+gw,gy); ctx.stroke();
    ctx.fillStyle=navy; ctx.font='bold 16px Arial'; ctx.textAlign='center'; ctx.fillText('Agua, de manera regular',gx+gw/2,gy+gh+26);
    const L=[['🥗','Comidas livianas'],['☕','Moderar la cafeína'],['🍷','Evitar el alcohol'],['🥤','Evitar gasificados']];
    ctx.textAlign='left';
    L.forEach((it,i)=>{ const y=H*0.2+i*H*0.18, on=((t*0.5)%L.length)>=i; ctx.globalAlpha=on?1:0.45;
      ctx.font='28px Arial'; ctx.fillText(it[0],W*0.5,y+18); ctx.fillStyle=navy; ctx.font='bold 16px Arial'; ctx.fillText(it[1],W*0.5+44,y+12); ctx.globalAlpha=1; });
  }
  ctx.fillStyle='rgba(22,50,74,0.55)'; ctx.font='11px Arial'; ctx.textAlign='right'; ctx.fillText('Ilustración educativa',W-8,14); ctx.textAlign='left';
}
function _aiStill(){ return calmMode||prefersReducedMotion(); }
function _aiLoop(){
  const cv=document.getElementById('aeroinfo-canvas'); if(!cv||_ai.idx<0) return;
  const ctx=cv.getContext('2d'), it=AEROINFO[_ai.idx];
  const t=_aiStill()?2.2:(performance.now()-_ai.t0)/1000;
  _aiDraw(it.anim,ctx,cv.width,cv.height,t);
  if(!_aiStill()) _ai.raf=requestAnimationFrame(_aiLoop);
}
function openAeroInfo(){
  const grid=document.getElementById('aeroinfo-grid');
  if(grid&&!grid.children.length) AEROINFO.forEach((it,i)=>{ const b=document.createElement('button'); b.type='button'; b.className='ai-card'; b.dataset.ai=i;
    const ic=document.createElement('span'); ic.className='ai-ico'; ic.textContent=it.ico;
    const tt=document.createElement('span'); tt.className='ai-t'; tt.textContent=it.title;
    const sh=document.createElement('span'); sh.className='ai-s'; sh.textContent=it.short;
    b.append(ic,tt,sh); grid.appendChild(b); });
  _aiShowList();
  openUiModal('aeroinfo-modal');
  logInteraction('aeroinfo','ver');
}
function _aiShowList(){
  cancelAnimationFrame(_ai.raf); _ai.idx=-1; stopSpeech();
  document.getElementById('aeroinfo-list').classList.remove('hidden');
  document.getElementById('aeroinfo-detail').classList.add('hidden');
}
function _aiShowCard(i){
  const it=AEROINFO[i]; if(!it) return;
  _ai.idx=i; _ai.t0=performance.now(); stopSpeech();
  document.getElementById('aeroinfo-list').classList.add('hidden');
  document.getElementById('aeroinfo-detail').classList.remove('hidden');
  document.getElementById('aeroinfo-dt').textContent=it.ico+' '+it.title;
  const ul=document.getElementById('aeroinfo-points'); ul.innerHTML=''; it.points.forEach(p=>{ const li=document.createElement('li'); li.textContent=_aiPointText(p);
    const k={'§':'ai-sec','¶':'ai-sub','~':'ai-txt','·':'ai-foot'}[p[0]]; if(k) li.className=k; ul.appendChild(li); });   // FASE 111
  document.getElementById('btn-ai-prev').disabled=i===0; document.getElementById('btn-ai-next').disabled=i===AEROINFO.length-1;
  cancelAnimationFrame(_ai.raf); _aiLoop();
  logInteraction('aeroinfo',it.id);
  const box=document.querySelector('#aeroinfo-modal .interact-box'); if(box) box.scrollTop=0;
  if(audioEnabled) _aiSpeak();   // FASE 97: al elegir la tarjeta suena directo la voz (si el sonido está activado)
}
// FASE 95: tu voz grabada (audios/voz/30–37-info-*.mp3); si todavía falta, voz genérica
const AEROINFO_VOZ={vuela:'30-info-como-vuela',turb:'31-info-turbulencia',sonidos:'32-info-sonidos',despegue:'33-info-despegue',
  aterrizaje:'34-info-aterrizaje',goaround:'35-info-go-around',seguridad:'36-info-seguridad',cuerpo:'37-info-sensaciones',comer:'38-info-comer-tomar'};   // FASE 111: 38 pendiente de grabar (mientras, voz genérica)
function _aiSpeak(){ const it=AEROINFO[_ai.idx]; if(!it) return; const txt=it.title+'. '+it.points.map(p=>{ const s=_aiPointText(p); return /[.!?:]$/.test(s)?s:s+'.'; }).join(' ');
  const v=AEROINFO_VOZ[it.id]; if(v) _playSrc(VOICE_DIR+v+'.mp3',txt); else _speakTTS(txt); }
function closeAeroInfo(){ cancelAnimationFrame(_ai.raf); _ai.idx=-1; stopSpeech(); closeUiModal('aeroinfo-modal'); }
// ─── FASE 119: CENTRO DE CONOCIMIENTO AERONÁUTICO ─────────────
// Isla redonda justo al entrar (donde estaba el puesto de información):
// mostrador, tótem con dos pantallas (se ve desde la puerta y desde el
// check-in), cartel colgante de doble cara y cuatro maquetas a escala hechas
// por código. Sin luces nuevas: brillo con materiales emisivos.
const KC={x:0,z:44.6,r:2.5};
function _kcSignTex(){
  return _ckTex(1600,400,(c)=>{
    const g=c.createLinearGradient(0,0,0,400); g.addColorStop(0,'#173a5e'); g.addColorStop(1,'#0d2440');
    c.fillStyle=g; c.fillRect(0,0,1600,400);
    c.fillStyle='#4ecdc4'; c.fillRect(0,0,1600,12); c.fillRect(0,388,1600,12);
    c.textAlign='center'; c.shadowColor='rgba(120,230,220,0.8)'; c.shadowBlur=22;
    c.fillStyle='#ffffff'; c.font='bold 104px Arial'; c.fillText('CENTRO DE CONOCIMIENTO',800,170,1520);
    c.fillText('AERONÁUTICO',800,288,1520);
    c.shadowBlur=0; c.fillStyle='#9fe6df'; c.font='italic 52px Georgia'; c.fillText('¿En qué avión vas a viajar?',800,362,1520);
  });
}
function _kcScreenTex(){
  return _ckTex(800,500,(c)=>{
    c.fillStyle='#0f2340'; c.fillRect(0,0,800,500);
    c.fillStyle='#4ecdc4'; c.fillRect(0,0,800,70); c.fillStyle='#06201e'; c.textAlign='center'; c.font='bold 38px Arial'; c.fillText('¿En qué avión vas a viajar?',400,48);
    const it=[['✈️','Reactores'],['💼','Ejecutivos'],['🛩️','Aviación general'],['🌀','Turbohélices'],['🚁','Helicópteros'],['🛬','Regionales']];
    it.forEach(([ic,t],i)=>{ const col=i%3,row=Math.floor(i/3),x=30+col*250,y=96+row*170;
      c.fillStyle='#1c3a5c'; c.fillRect(x,y,240,154); c.font='62px "Segoe UI Emoji",Arial'; c.fillStyle='#fff'; c.fillText(ic,x+120,y+82);
      c.font='bold 26px Arial'; c.fillStyle='#e6f1fb'; c.fillText(t,x+120,y+132,224); });
    c.fillStyle='#9fc6e4'; c.font='22px Arial'; c.fillText('Acercate y tocá la pantalla para consultar',400,480);
  });
}
// Maquetas a escala (≈1,2 m), colores de la aerolínea ficticia
function _kcModel(kind){
  const g=new THREE.Group(), W=mkStd(0xc4d0dc,0.35,0.25), N=mkStd(0x16324a,0.5,0.2), T=mkMat(0x4ecdc4,{emissive:0x1f8f88,emissiveIntensity:0.5}), D=mkStd(0x2a3440,0.6,0.3);   // gris acero: se despega del hall blanco
  const add=(geo,mat,x,y,z,rx=0,ry=0,rz=0)=>{ const m=new THREE.Mesh(geo,mat); m.position.set(x,y,z); m.rotation.set(rx,ry,rz); g.add(m); return m; };
  const fus=(r,len,mat)=>{ add(new THREE.CylinderGeometry(r,r,len,16),mat,0,0,0,0,0,Math.PI/2); add(new THREE.SphereGeometry(r,16,10),mat,len/2,0,0).scale.set(1.6,1,1); add(new THREE.ConeGeometry(r,r*3,16),mat,-len/2-r*1.5,r*0.25,0,0,0,Math.PI/2); };
  if(kind==='jet'){
    fus(0.085,1.0,W); add(mkBox(0.9,0.012,0.13),N,-0.02,0,0.26,0,0.55,0); add(mkBox(0.9,0.012,0.13),N,-0.02,0,-0.26,0,-0.55,0);
    [0.24,-0.24].forEach(z=>add(new THREE.CylinderGeometry(0.035,0.035,0.16,12),D,0.09,-0.07,z,0,0,Math.PI/2));
    add(mkBox(0.18,0.2,0.012),T,-0.6,0.15,0,0,0,-0.35); add(mkBox(0.12,0.01,0.34),N,-0.62,0.02,0);
    add(mkBox(0.8,0.04,0.006),T,0.05,0.03,0.084); add(mkBox(0.8,0.04,0.006),T,0.05,0.03,-0.084);
  } else if(kind==='cessna'){
    fus(0.07,0.55,W); add(mkBox(0.13,0.012,1.0),N,0.08,0.085,0); add(mkBox(0.12,0.14,0.012),N,-0.47,0.09,0,0,0,-0.3); add(mkBox(0.09,0.01,0.3),W,-0.48,0.02,0);
    add(mkBox(0.012,0.2,0.03),D,0.42,0,0); [0.1,-0.1].forEach(z=>add(new THREE.CylinderGeometry(0.004,0.004,0.14,6),D,0.1,-0.11,z,z>0?0.35:-0.35,0,0));
    add(mkBox(0.55,0.015,0.005),T,0,0.0,0.07); add(mkBox(0.55,0.015,0.005),T,0,0.0,-0.07);
  } else if(kind==='turboprop'){
    fus(0.075,0.95,W); add(mkBox(0.15,0.012,1.15),N,0.1,0.08,0);
    [0.26,-0.26].forEach(z=>{ add(new THREE.CylinderGeometry(0.035,0.03,0.22,12),N,0.16,0.05,z,0,0,Math.PI/2); add(mkBox(0.008,0.2,0.025),D,0.28,0.05,z); });
    add(mkBox(0.14,0.22,0.012),N,-0.62,0.17,0,0,0,-0.25); add(mkBox(0.09,0.01,0.32),W,-0.66,0.28,0);
    add(mkBox(0.75,0.018,0.006),T,0,0.0,0.077); add(mkBox(0.75,0.018,0.006),T,0,0.0,-0.077);
  } else {   // helicóptero
    add(new THREE.SphereGeometry(0.12,18,12),W,0.08,0,0).scale.set(1.4,1,0.95);
    add(new THREE.SphereGeometry(0.085,14,10),mkStd(0x3c6e8f,0.2,0.4,{transparent:true,opacity:0.85}),0.2,0.02,0).scale.set(1,0.8,0.9);
    add(new THREE.CylinderGeometry(0.025,0.04,0.55,10),W,-0.32,0.03,0,0,0,Math.PI/2); add(mkBox(0.1,0.12,0.01),N,-0.6,0.08,0);
    add(new THREE.CylinderGeometry(0.012,0.012,0.08,8),D,0.06,0.15,0); add(mkBox(0.9,0.006,0.035),D,0.06,0.19,0,0,0.6,0); add(mkBox(0.9,0.006,0.035),D,0.06,0.19,0,0,-0.95,0);
    [0.09,-0.09].forEach(z=>{ add(mkBox(0.42,0.012,0.014),D,0.08,-0.17,z); add(mkBox(0.012,0.07,0.012),D,0.0,-0.13,z); add(mkBox(0.012,0.07,0.012),D,0.18,-0.13,z); });
    add(mkBox(0.3,0.03,0.006),T,0.05,0,0.112); add(mkBox(0.3,0.03,0.006),T,0.05,0,-0.112);
  }
  return g;
}
function buildKnowledgeCenter(){
  const {x,z,r}=KC, grp=new THREE.Group(); grp.name='knowledgeCenter';
  // Mostrador redondo con banda de luz turquesa
  const base=new THREE.Mesh(new THREE.CylinderGeometry(r,r,1.02,48),mkStd(0x1d3a57,0.55,0.1)); base.position.set(x,0.51,z); grp.add(base);
  const top=new THREE.Mesh(new THREE.CylinderGeometry(r+0.08,r+0.08,0.07,48),mkStd(0xe8eef3,0.35,0.05)); top.position.set(x,1.055,z); grp.add(top);
  const band=new THREE.Mesh(new THREE.CylinderGeometry(r+0.01,r+0.01,0.06,48,1,true),mkMat(0x9ff0e8,{emissive:0x2fb8ad,emissiveIntensity:0.9})); band.position.set(x,0.86,z); grp.add(band);
  // Tótem central con una pantalla a cada lado (puerta y check-in)
  const tot=new THREE.Mesh(mkBox(1.9,2.3,0.34),mkStd(0x0d2034,0.5,0.25)); tot.position.set(x,2.2,z); grp.add(tot);
  const st=_kcScreenTex();
  [1,-1].forEach(sd=>{ const s=new THREE.Mesh(new THREE.PlaneGeometry(1.7,1.06),new THREE.MeshBasicMaterial({map:st,toneMapped:false}));
    s.position.set(x,2.45,z+sd*0.175); if(sd<0) s.rotation.y=Math.PI; grp.add(s); });
  // Cartel colgante de doble cara
  const sy=5.4, sW=8.0, sH=2.0, stx=_kcSignTex();
  const sb=new THREE.Mesh(mkBox(sW+0.2,sH+0.2,0.12),mkStd(0x0b1a2c,0.5,0.2)); sb.position.set(x,sy,z); grp.add(sb);
  [1,-1].forEach(sd=>{ const p=new THREE.Mesh(new THREE.PlaneGeometry(sW,sH),new THREE.MeshBasicMaterial({map:stx,toneMapped:false}));
    p.position.set(x,sy,z+sd*0.065); if(sd<0) p.rotation.y=Math.PI; grp.add(p); });
  [-sW/2+0.5,sW/2-0.5].forEach(dx=>{ const c=new THREE.Mesh(mkBox(0.03,13-sy-sH/2,0.03),mkStd(0x9aa8b8,0.4,0.6)); c.position.set(x+dx,(13+sy+sH/2)/2,z); grp.add(c); });
  // Luz suave en el piso (aditiva, sin luces)
  const glow=new THREE.Mesh(new THREE.CircleGeometry(4.4,48),new THREE.MeshBasicMaterial({map:_ckTex(256,256,(c)=>{
      const rg=c.createRadialGradient(128,128,40,128,128,128); rg.addColorStop(0,'rgba(78,205,196,0.30)'); rg.addColorStop(0.7,'rgba(78,205,196,0.10)'); rg.addColorStop(1,'rgba(78,205,196,0)');
      c.fillStyle=rg; c.fillRect(0,0,256,256); }),transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false}));
  glow.rotation.x=-Math.PI/2; glow.position.set(x,0.02,z); grp.add(glow);
  // Exposición: cuatro maquetas sobre pedestales, con su plaqueta
  const ex=[['jet','Reactor comercial',-4.4,z-2.4,0.5],['cessna','Aviación general',4.4,z-2.4,-0.5],['turboprop','Turbohélice',-4.4,z+2.6,2.6],['helo','Helicóptero',4.4,z+2.6,-2.6]];
  ex.forEach(([k,label,px,pz,ry])=>{
    const ped=new THREE.Mesh(new THREE.CylinderGeometry(0.42,0.5,1.0,24),mkStd(0x1d3a57,0.55,0.1)); ped.position.set(px,0.5,pz); grp.add(ped);
    const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.46,0.46,0.04,24),mkMat(0x9ff0e8,{emissive:0x2fb8ad,emissiveIntensity:0.6})); cap.position.set(px,1.02,pz); grp.add(cap);
    const m=_kcModel(k); m.scale.setScalar(1.7); m.position.set(px,1.72,pz); m.rotation.y=ry; grp.add(m);
    const rod=new THREE.Mesh(new THREE.CylinderGeometry(0.018,0.018,0.42,8),mkStd(0x9aa8b8,0.35,0.7)); rod.position.set(px,1.25,pz); grp.add(rod);
    const pt=_ckTex(512,128,(c)=>{ c.fillStyle='#0d2034'; c.fillRect(0,0,512,128); c.fillStyle='#4ecdc4'; c.fillRect(0,0,10,128);
      c.fillStyle='#fff'; c.textAlign='center'; c.font='bold 48px Arial'; c.fillText(label,266,80,470); });
    const pl=new THREE.Mesh(new THREE.PlaneGeometry(0.8,0.2),new THREE.MeshBasicMaterial({map:pt,toneMapped:false}));
    const a=Math.atan2(x-px,z-pz); pl.position.set(px+Math.sin(a)*0.47,0.82,pz+Math.cos(a)*0.47); pl.rotation.y=a; grp.add(pl);
  });
  scene.add(grp);
  const mk=_markerSprite('✈️','Centro de Conocimiento Aeronáutico','#4ecdc4'); mk.position.set(x,3.85,z); grp.add(mk);
  addInteractable({id:'conocimiento',x,z,radius:r+1.6,icon:'✈️',label:'Abrir el Centro de Conocimiento Aeronáutico',
    root:grp,marker:mk,markerBaseY:3.85,onTrigger:openKnowledge});
}
// Pantalla de consulta (FASE 119: estructura; las fichas llegan en las fases siguientes)
const KC_SECTIONS=[
  {id:'reactores',ico:'✈️',title:'Reactores comerciales',short:'A320 · 737 · 777 · A380 · 747'},
  {id:'ejecutivos',ico:'💼',title:'Jets ejecutivos',short:'Learjet 35 · 60 · CJ3 · Phenom 300'},
  {id:'general',ico:'🛩️',title:'Aviación general',short:'Cessna 172 · 182 · Piper PA-28'},
  {id:'turbohelices',ico:'🌀',title:'Turbohélices',short:'Twin Otter · ATR 42/72 · Caravan'},
  {id:'helicopteros',ico:'🚁',title:'Helicópteros',short:'Bell 206 · 407 · R44 · H125'},
  {id:'regionales',ico:'🛬',title:'Regionales de pequeño porte',short:'ERJ 145 · CRJ200 · Saab 340 · 1900D'},
  {id:'sensaciones',ico:'💓',title:'Sensaciones en el vuelo',short:'Qué se puede sentir y por qué'},
  {id:'comparador',ico:'⚖️',title:'Comparador',short:'Dos aeronaves, lado a lado'}
];
// FASE 125: las seis categorías de aeronaves ya tienen fichas (js/aeronaves.js)
const _kcHasData=()=>typeof KC_AIRCRAFT!=='undefined';
function _kcEl(tag,cls,txt){ const e=document.createElement(tag); if(cls) e.className=cls; if(txt!=null) e.textContent=txt; return e; }
function _kcShow(view){   // view: null = inicio
  const home=document.getElementById('kc-home'), v=document.getElementById('kc-view'), intro=document.querySelector('#kc-modal .kc-intro');
  if(!view){ v.classList.add('hidden'); v.replaceChildren(); home.classList.remove('hidden'); if(intro) intro.classList.remove('hidden'); return; }
  home.classList.add('hidden'); if(intro) intro.classList.add('hidden');
  v.replaceChildren(...view); v.classList.remove('hidden');
  const box=document.querySelector('#kc-modal .interact-box'); if(box) box.scrollTop=0;
  const f=v.querySelector('.kc-h'); if(f){ f.tabIndex=-1; f.focus({preventScroll:true}); }
}
function _kcBack(label,fn){ const b=_kcEl('button','kc-back','← '+label); b.type='button'; b.addEventListener('click',fn); return b; }
function _kcOpenCat(id,focusAc){
  const sec=KC_SECTIONS.find(s=>s.id===id), cat=KC_CATS[id]; if(!sec||!cat) return;
  const out=[_kcBack('Todas las categorías',()=>{ _kcShow(null); const c=document.querySelector('#kc-grid [data-kc="'+id+'"]'); if(c) c.focus(); }),
    _kcEl('h3','kc-h',sec.ico+'  '+sec.title), _kcEl('p','kc-p',cat.intro)];
  const g=_kcEl('div','kc-ac-grid');
  KC_AIRCRAFT.filter(a=>a.cat===id).forEach(a=>{ const b=_kcEl('button','kc-ac'); b.type='button'; b.dataset.ac=a.id;
    const cr=KC_CREDITS[a.id]; if(cr){ const im=document.createElement('img'); im.src=cr.src; im.alt=''; im.loading='lazy'; b.appendChild(im); }
    b.appendChild(_kcEl('span',null,a.name)); b.setAttribute('aria-label','Ver ficha: '+a.name);
    b.addEventListener('click',()=>_kcOpenAc(a.id)); g.appendChild(b); });
  out.push(g);
  const d=_kcEl('details','kc-block'); d.appendChild(_kcEl('summary',null,'Lo que se siente en esta categoría'));
  cat.block.forEach(([t,p])=>{ d.appendChild(_kcEl('h4',null,t)); d.appendChild(_kcEl('p',null,p)); });
  out.push(d, _kcEl('p','kc-alert',KC_ALERT));
  _kcShow(out);
  if(focusAc){ const b=document.querySelector('#kc-view [data-ac="'+focusAc+'"]'); if(b) b.focus(); }
  logInteraction('conocimiento','cat_'+id);
}
function _kcOpenAc(acId){
  const a=KC_AIRCRAFT.find(x=>x.id===acId); if(!a) return;
  const sec=KC_SECTIONS.find(s=>s.id===a.cat), cr=KC_CREDITS[a.id];
  const out=[_kcBack(sec.title,()=>_kcOpenCat(a.cat,a.id)), _kcEl('h3','kc-h',a.name)];
  if(cr){ const fig=_kcEl('figure','kc-fig'); const im=document.createElement('img'); im.src=cr.src; im.alt='Foto de un '+a.name; fig.appendChild(im);
    const cap=_kcEl('figcaption',null,'Foto: '+cr.author+' · ');
    const l=_kcEl('a',null,cr.license); l.href=cr.page; l.target='_blank'; l.rel='noopener'; cap.appendChild(l); cap.append(' · Wikimedia Commons');
    cap.append('. Foto documental: los colores y marcas que se ven son los del avión fotografiado.');
    fig.appendChild(cap); out.push(fig); }
  const dl=_kcEl('dl','kc-dl');
  KC_FIELDS.forEach(([k,lab])=>{ const v=a.f[k]; if(!v) return; dl.appendChild(_kcEl('dt',null,lab));
    const dd=_kcEl('dd',v===KC_PEND?'kc-pend':null,v); dl.appendChild(dd); });
  out.push(dl);
  if(a.notes.length){ const s=_kcEl('div','kc-sec'); a.notes.forEach(([t,p])=>{ s.appendChild(_kcEl('h4',null,t)); s.appendChild(_kcEl('p',null,p)); }); out.push(s); }
  out.push(_kcEl('p','kc-src','La altitud habitual es orientativa: la deciden la tripulación y el control de tránsito según el peso, el viento y la ruta. La altitud máxima es el límite certificado.'));
  out.push(_kcEl('p','kc-src','Fuentes: '+a.src));
  _kcShow(out);
  logInteraction('conocimiento','ficha_'+a.id);
}
// FASE 126: Sensaciones en el vuelo (14 tarjetas, js/aeronaves.js)
function _kcOpenSens(focusId){
  const sec=KC_SECTIONS.find(s=>s.id==='sensaciones');
  const out=[_kcBack('Todas las categorías',()=>{ _kcShow(null); const c=document.querySelector('#kc-grid [data-kc="sensaciones"]'); if(c) c.focus(); }),
    _kcEl('h3','kc-h',sec.ico+'  '+sec.title),
    _kcEl('p','kc-p','Lo que el cuerpo puede sentir durante un vuelo, por qué pasa y qué ayuda. Cada tarjeta indica también cuándo una sensación no es lo esperable y conviene avisar o consultar.')];
  KC_SENS_GROUPS.forEach(([g,lab])=>{
    out.push(_kcEl('h4','kc-gh',lab));
    const ul=_kcEl('div','kc-sens-list');
    KC_SENS.filter(c=>c.g===g).forEach(c=>{ const b=_kcEl('button','kc-sens'); b.type='button'; b.dataset.sens=c.id;
      b.append(_kcEl('span','kc-sens-ico',c.ico),_kcEl('span',null,c.t)); b.addEventListener('click',()=>_kcOpenSensCard(c.id)); ul.appendChild(b); });
    out.push(ul); });
  out.push(_kcEl('p','kc-src','Información general y educativa: no reemplaza la consulta médica. Fuentes: '+KC_SENS_SRC));
  _kcShow(out);
  if(focusId){ const b=document.querySelector('#kc-view [data-sens="'+focusId+'"]'); if(b) b.focus(); }
  logInteraction('conocimiento','cat_sensaciones');
}
function _kcOpenSensCard(id){
  const i=KC_SENS.findIndex(c=>c.id===id); if(i<0) return; const c=KC_SENS[i];
  const out=[_kcBack('Sensaciones en el vuelo',()=>_kcOpenSens(c.id)), _kcEl('h3','kc-h',c.ico+'  '+c.t)];
  const sec=_kcEl('div','kc-sec');
  [['Qué se siente',c.s],['Por qué pasa',c.p],['Qué ayuda',c.a]].forEach(([t,x])=>{ sec.appendChild(_kcEl('h4',null,t)); sec.appendChild(_kcEl('p',null,x)); });
  out.push(sec);
  const w=_kcEl('div','kc-alert'); w.appendChild(_kcEl('strong',null,'Cuándo no es lo esperable. ')); w.append(c.w); out.push(w);
  const nav=_kcEl('div','ai-nav'), prev=KC_SENS[i-1], next=KC_SENS[i+1];
  const mk=(lab,tgt)=>{ const b=_kcEl('button','btn-ghost',lab); b.type='button'; if(tgt) b.addEventListener('click',()=>_kcOpenSensCard(tgt.id)); else b.disabled=true; return b; };
  nav.append(mk('← Anterior',prev),mk('Siguiente →',next)); out.push(nav);
  out.push(_kcEl('p','kc-src','Información general y educativa: no reemplaza la consulta médica. Fuentes: '+KC_SENS_SRC));
  _kcShow(out);
  logInteraction('conocimiento','sens_'+c.id);
}
// FASE 128: Comparador de dos aeronaves (mismos datos verificados de las fichas)
const _kcCmpSel={a:'A320',b:'AT72'};
function _kcCmpSelect(id,label,val){
  const w=_kcEl('div','kc-cmp-pick'); const l=_kcEl('label',null,label); l.htmlFor=id;
  const sel=document.createElement('select'); sel.id=id; sel.className='kc-cmp-sel';
  KC_SECTIONS.filter(s=>KC_CATS[s.id]).forEach(s=>{ const og=document.createElement('optgroup'); og.label=s.title;
    KC_AIRCRAFT.filter(a=>a.cat===s.id).forEach(a=>{ const o=document.createElement('option'); o.value=a.id; o.textContent=a.name; if(a.id===val) o.selected=true; og.appendChild(o); });
    sel.appendChild(og); });
  w.append(l,sel); return [w,sel];
}
function _kcCmpRender(box){
  const A=KC_AIRCRAFT.find(x=>x.id===_kcCmpSel.a), B=KC_AIRCRAFT.find(x=>x.id===_kcCmpSel.b);
  box.replaceChildren();
  const head=_kcEl('div','kc-cmp-row kc-cmp-head'); head.appendChild(_kcEl('span','kc-cmp-lab',''));
  [A,B].forEach(a=>{ const c=_kcEl('div','kc-cmp-cell'); const cr=KC_CREDITS[a.id];
    if(cr){ const im=document.createElement('img'); im.src=cr.src; im.alt='Foto de un '+a.name; c.appendChild(im); }
    c.appendChild(_kcEl('strong',null,a.name));
    const sec=KC_SECTIONS.find(s=>s.id===a.cat); c.appendChild(_kcEl('span','kc-cmp-cat',sec.ico+' '+sec.title));
    const v=_kcEl('button','kc-back','Ver ficha →'); v.type='button'; v.addEventListener('click',()=>_kcOpenAc(a.id)); c.appendChild(v);
    head.appendChild(c); });
  box.appendChild(head);
  KC_FIELDS.forEach(([k,lab])=>{ if(k==='modelo') return; const r=_kcEl('div','kc-cmp-row');
    r.appendChild(_kcEl('span','kc-cmp-lab',lab));
    [A,B].forEach(a=>{ const v=a.f[k]||KC_PEND; r.appendChild(_kcEl('span','kc-cmp-cell'+(v===KC_PEND?' kc-pend':''),v)); });
    box.appendChild(r); });
  // Lectura guiada: sólo diferencias que se deducen de los datos, sin juicios de seguridad
  const notes=[], pa=/^Sí/.test(A.f.presu), pb=/^Sí/.test(B.f.presu);
  if(pa!==pb){ const [P,N]=pa?[A,B]:[B,A]; notes.push('El '+P.name+' tiene cabina presurizada y el '+N.name+' no: en el '+N.name+' los oídos acompañan cada subida y bajada, y por eso vuela más bajo.'); }
  if(A.cat!==B.cat){ const ca=KC_SECTIONS.find(s=>s.id===A.cat).title, cb=KC_SECTIONS.find(s=>s.id===B.cat).title;
    notes.push('Son de categorías distintas ('+ca.toLowerCase()+' y '+cb.toLowerCase()+'): en cada una, «Lo que se siente en esta categoría» explica sonidos, vibraciones y sensaciones.'); }
  if(A.id===B.id) notes.push('Elegiste la misma aeronave en los dos lados.');
  if(notes.length){ const n=_kcEl('div','kc-sec'); n.appendChild(_kcEl('h4',null,'Para leer la comparación')); notes.forEach(t=>n.appendChild(_kcEl('p',null,t))); box.appendChild(n); }
  box.appendChild(_kcEl('p','kc-src','La altitud habitual es orientativa; la máxima es el límite certificado. Un avión más grande o más chico no es más ni menos seguro: cambia cómo se siente el vuelo. Fuentes: las de cada ficha (EASA, FAA, EUROCONTROL).'));
}
function _kcOpenCmp(){
  const sec=KC_SECTIONS.find(s=>s.id==='comparador');
  const out=[_kcBack('Todas las categorías',()=>{ _kcShow(null); const c=document.querySelector('#kc-grid [data-kc="comparador"]'); if(c) c.focus(); }),
    _kcEl('h3','kc-h',sec.ico+'  '+sec.title),
    _kcEl('p','kc-p','Elegí dos aeronaves para verlas lado a lado: por ejemplo, el avión de tu próximo vuelo y uno que ya conozcas.')];
  const picks=_kcEl('div','kc-cmp-picks');
  const [wa,sa]=_kcCmpSelect('kc-cmp-a','Aeronave 1',_kcCmpSel.a), [wb,sb]=_kcCmpSelect('kc-cmp-b','Aeronave 2',_kcCmpSel.b);
  const sw=_kcEl('button','btn-ghost kc-cmp-swap','⇄'); sw.type='button'; sw.setAttribute('aria-label','Intercambiar las dos aeronaves');
  picks.append(wa,sw,wb); out.push(picks);
  const st=_kcEl('p','kc-sr'); st.setAttribute('role','status'); out.push(st);
  const box=_kcEl('div','kc-cmp'); out.push(box);
  const nm=id=>KC_AIRCRAFT.find(x=>x.id===id).name;
  const upd=()=>{ _kcCmpSel.a=sa.value; _kcCmpSel.b=sb.value; _kcCmpRender(box); st.textContent='Comparando '+nm(sa.value)+' con '+nm(sb.value)+'.'; logInteraction('conocimiento','cmp_'+sa.value+'_'+sb.value); };
  sa.addEventListener('change',upd); sb.addEventListener('change',upd);
  sw.addEventListener('click',()=>{ const t=sa.value; sa.value=sb.value; sb.value=t; upd(); });
  _kcCmpRender(box);
  _kcShow(out);
  logInteraction('conocimiento','cat_comparador');
}
function openKnowledge(){
  const grid=document.getElementById('kc-grid');
  if(grid&&!grid.children.length) KC_SECTIONS.forEach(s=>{ const b=document.createElement('button'); b.type='button'; b.className='ai-card kc-card'; b.dataset.kc=s.id;
    const ready=_kcHasData()&&(!!KC_CATS[s.id]||(s.id==='sensaciones'&&typeof KC_SENS!=='undefined')||s.id==='comparador');
    const ic=document.createElement('span'); ic.className='ai-ico'; ic.textContent=s.ico;
    const tt=document.createElement('span'); tt.className='ai-t'; tt.textContent=s.title;
    const sh=document.createElement('span'); sh.className='ai-s'; sh.textContent=s.short;
    b.append(ic,tt,sh);
    if(ready){ b.setAttribute('aria-label',s.title+': '+s.short); b.addEventListener('click',()=>s.id==='sensaciones'?_kcOpenSens():s.id==='comparador'?_kcOpenCmp():_kcOpenCat(s.id)); }
    else { b.disabled=true; b.setAttribute('aria-label',s.title+': próximamente');
      const soon=document.createElement('span'); soon.className='kc-soon'; soon.textContent='Próximamente'; b.appendChild(soon); }
    grid.appendChild(b); });
  _kcShow(null);
  openUiModal('kc-modal');
  logInteraction('conocimiento','ver');
  setTimeout(()=>{ const c=document.getElementById('btn-close-kc'); if(c) c.focus(); },60);
}
function closeKnowledge(){ closeUiModal('kc-modal'); }
// FASE 129: el foco del teclado queda dentro de la ventana mientras está abierta
document.addEventListener('keydown',e=>{
  if(e.key!=='Tab') return; const m=document.getElementById('kc-modal'); if(!m||m.classList.contains('hidden')) return;
  const f=[...m.querySelectorAll('button,select,a[href],summary,[tabindex]:not([tabindex="-1"])')].filter(x=>!x.disabled&&x.offsetParent!==null);
  if(!f.length) return; const first=f[0], last=f[f.length-1];
  if(!m.contains(document.activeElement)){ e.preventDefault(); first.focus(); }
  else if(e.shiftKey&&document.activeElement===first){ e.preventDefault(); last.focus(); }
  else if(!e.shiftKey&&document.activeElement===last){ e.preventDefault(); first.focus(); }
});
function buildAeroInfoCenter(){
  // Frente del local (buildAeroInfoShop(-15.5,20): fachada en x≈-13.3), donde antes estaba la pausa de café
  const g=new THREE.Group(); g.name='aeroinfoSpot';
  const mk=_markerSprite('🛩️','Centro de Información Aeronáutica','#2f8fd8');
  mk.position.set(-12.8,2.9,20); g.add(mk);
  const hit=new THREE.Mesh(new THREE.BoxGeometry(2.4,3,8.5),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.set(-14.4,1.5,20); g.add(hit);
  scene.add(g);
  addInteractable({id:'aeroinfo',x:-12.0,z:20,radius:3.0,icon:'🛩️',label:'Abrir el Centro de Información Aeronáutica y Calma',
    root:g,marker:mk,markerBaseY:2.9,onTrigger:openAeroInfo});
}

// ─── FASE 77 (F43): AVATAR DEL JUGADOR ──────────────────────
// El cuerpo de cajas se reemplaza por el mismo sistema de personajes que usan
// las personas del aeropuerto (buildCharacter): proporciones humanas, pelo,
// ropa, calzado y articulaciones. Tres aspectos base (F76 los hará elegibles).
// Estados: espera (balanceo de peso), caminar (paso articulado según la
// velocidad real), girar en el lugar (pasitos cortos) y detenerse (vuelve a
// reposo suave). Sólo se anima cuando se ve (tercera persona, F75).
const PLAYER_LOOKS={
  femenino:{skin:0xf1c7a3,hair:0x3b1f0f,top:0x2a6f8f,pants:0x2f3a4a,shoes:0x2b2b2b,female:true, hairStyle:'long',lashes:true,lipColor:0xc98a85,seed:771},
  masculino:{skin:0xe8b88a,hair:0x2a1a10,top:0x2a6f8f,pants:0x2f3a4a,shoes:0x2b2b2b,female:false,hairStyle:'short',seed:772},
  neutro:{skin:0xe9bf98,hair:0x6b4a2e,top:0x2a6f8f,pants:0x3b3f46,shoes:0x2b2b2b,female:false,hairStyle:'swept',seed:773}
};
let playerLook='neutro';
// ─── FASE 85: PERSONAJES CON ESQUELETO (GLB) ────────────────
// Quaternius "Ultimate Modular Men/Women" (CC0), vestidos, con animaciones
// Idle / Walk / Run / Wave, reducidos a ~0,9 MB en assets/avatar/. "Clásico" es
// el muñeco por código de F77 (neutro, con colores elegibles).
const PLAYER_MODELS={
  W_Casual:{group:'Mujer',label:'Casual',female:true},
  W_Formal:{group:'Mujer',label:'Vestido',female:true},
  W_Suit:{group:'Mujer',label:'Traje',female:true},
  M_Casual_2:{group:'Hombre',label:'Casual'},
  M_Casual_Hoodie:{group:'Hombre',label:'Buzo'},
  M_Suit:{group:'Hombre',label:'Traje'},
  clasico:{group:'Neutro',label:'Clásico'}
};
const DEFAULT_MODEL='M_Casual_Hoodie';
// ─── FASE 76 (F42): PERFIL LOCAL DEL VISITANTE ──────────────
// Nombre (hasta 24 caracteres), aspecto, colores y cámara inicial. Se guarda
// sólo en este navegador (localStorage 'aerocalma_profile'); no se envía a
// ningún servicio ni se agrega al resumen que se comparte.
const PROFILE_KEY='aerocalma_profile';
const PROFILE_TOPS=[0x2a6f8f,0x7a4fc8,0xb5483f,0x2e8b57,0x3b3f46,0xd9a441];
const PROFILE_HAIRS=[null,0x0f0b08,0x3b1f0f,0x6b4a2e,0xd4a832,0x9a9a9a];   // null: el del aspecto elegido
let playerProfile={name:'',model:DEFAULT_MODEL,look:'neutro',top:0,hair:0,cam:null};
function _cleanName(n){ return String(n==null?'':n).replace(/[\u0000-\u001f\u007f<>]/g,'').replace(/\s+/g,' ').trim().slice(0,24); }
function loadProfile(){
  try{
    const p=JSON.parse(localStorage.getItem(PROFILE_KEY)||'null');
    if(p&&typeof p==='object'){
      playerProfile.name=_cleanName(p.name);
      if(PLAYER_LOOKS[p.look]) playerProfile.look=p.look;
      if(p.top>=0&&p.top<PROFILE_TOPS.length) playerProfile.top=p.top|0;
      if(p.hair>=0&&p.hair<PROFILE_HAIRS.length) playerProfile.hair=p.hair|0;
      playerProfile.cam=(p.cam>=0&&p.cam<3)?(p.cam|0):null;
      // FASE 85: perfiles anteriores (sin modelo) conservan su muñeco clásico
      playerProfile.model=PLAYER_MODELS[p.model]?p.model:(p.look?'clasico':DEFAULT_MODEL);
    }
  }catch(e){}
  playerLook=playerProfile.look;
}
function saveProfile(){ try{ localStorage.setItem(PROFILE_KEY,JSON.stringify(playerProfile)); return true; }catch(e){ return false; } }
function clearProfile(){
  try{ localStorage.removeItem(PROFILE_KEY); localStorage.removeItem('aerocalma_cam'); }catch(e){}
  playerProfile={name:'',model:DEFAULT_MODEL,look:'neutro',top:0,hair:0,cam:null}; playerLook='neutro';
}
function _profileLook(prof){
  const P=prof||playerProfile;
  const L=Object.assign({},PLAYER_LOOKS[P.look]||PLAYER_LOOKS.neutro);
  L.top=PROFILE_TOPS[P.top]||L.top;
  if(PROFILE_HAIRS[P.hair]!=null) L.hair=PROFILE_HAIRS[P.hair];
  return L;
}
// Cartelito con el nombre sobre el avatar (sólo se ve en tercera persona)
function _nameTag(name){
  const t=tex(512,128,(ctx)=>{ ctx.clearRect(0,0,512,128); ctx.font='bold 54px Arial';
    const w=Math.min(500,ctx.measureText(name).width+64);
    ctx.fillStyle='rgba(16,32,48,0.72)'; ctx.beginPath(); if(ctx.roundRect) ctx.roundRect(256-w/2,20,w,88,44); else ctx.rect(256-w/2,20,w,88); ctx.fill();
    ctx.fillStyle='#ffffff'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText(name,256,66,480); });
  t.encoding=THREE.sRGBEncoding;
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,depthWrite:false,toneMapped:false}));
  sp.scale.set(0.9,0.225,1); sp.position.set(0,2.32,0); sp.renderOrder=5; sp.name='nameTag';
  return sp;
}
const _pav={ last:null, speed:0, k:0, ph:0, heading:0, yawPrev:null, turnRate:0, idle:0 };
function buildPlayerBody(look){
  // FASE 76: sin argumento usa el perfil guardado (aspecto, ropa y pelo)
  const base=look?(typeof look==='object'?_profileLook(look):PLAYER_LOOKS[look]):_profileLook();
  const L=Object.assign({role:'civilian',glasses:false,noHat:true},base||PLAYER_LOOKS.neutro);
  const g=buildCharacter(L);
  if(!look&&playerProfile.name) g.add(_nameTag(playerProfile.name));
  // FASE 85: personaje con esqueleto. En la vista previa se carga enseguida; en el
  // juego, recién la primera vez que se ve (tercera persona): quien juega en
  // primera persona no descarga nada.
  const model=(look&&typeof look==='object')?look.model:(look?null:playerProfile.model);
  if(model&&model!=='clasico'&&PLAYER_MODELS[model]){
    g.userData.glbModel=model;
    if(look) _loadGlbAvatar(g,model,(av)=>{ g.userData.av=av; _glbWave(av); });
    else g.userData.glbPending=true;
  }
  g.name='playerAvatar'; g.userData.isPlayer=true;
  g.userData.armLag=0.22; g.userData.armAmp=0.28; g.userData.strideAmp=0.4;   // paso fijo (sin azar)
  _pav.last=null; _pav.k=0; _pav.speed=0; _pav.yawPrev=null;
  return g;
}
let _glbAv=null;           // personaje GLB del jugador, ya cargado
const AVATAR_VER=1;        // subir si se reemplazan los .glb (evita copias viejas en caché)
function _loadGlbAvatar(wrapper,model,onReady){
  if(!gltfLoader) return;
  const t0=performance.now();
  gltfLoader.load('assets/avatar/'+model+'.glb?v='+AVATAR_VER,(g)=>{
    const root=g.scene;
    root.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.frustumCulled=false; } });
    const bb=new THREE.Box3().setFromObject(root), h=bb.max.y-bb.min.y, k=GLB_HEIGHT/h;   // misma escala que el resto
    root.scale.setScalar(k); root.position.y=-bb.min.y*k;
    wrapper.children.forEach(c=>{ if(c.name!=='nameTag') c.visible=false; });       // oculta el muñeco clásico
    wrapper.add(root);
    const mixer=new THREE.AnimationMixer(root), clip=(...ns)=>ns.map(n=>g.animations.find(a=>a.name===n)).find(Boolean);
    const idle=mixer.clipAction(clip('Idle_Neutral','Idle')), walk=mixer.clipAction(clip('Walk')), jog=mixer.clipAction(clip('Run'));
    [idle,walk,jog].forEach(a=>{ a.play(); a.setEffectiveWeight(0); }); idle.setEffectiveWeight(1);
    const wc=clip('Wave'), wave=wc?mixer.clipAction(wc):null;
    if(wave){ wave.setLoop(THREE.LoopOnce,1); wave.clampWhenFinished=false; }
    const av={mixer,idle,walk,jog,wave,root,wrapper,ms:Math.round(performance.now()-t0)};
    mixer.addEventListener('finished',(e)=>{ if(e.action===wave){ wave.stop(); av.waving=false; } });
    onReady(av);
  },undefined,(e)=>console.warn('[F85] no se pudo cargar el personaje',model,e));
}
// Saludo con la mano (una vez) y vuelta a estar parado
function _glbWave(av){ if(!av||!av.wave||calmMode&&prefersReducedMotion()) return; av.wave.reset(); av.wave.setEffectiveWeight(1); av.wave.play(); av.waving=true; }
// El avatar sólo se ve cuando la imagen se dibuja desde una cámara distinta de
// la del jugador (tercera persona de F75). Hasta entonces queda oculto, como antes.
function _playerViewCam(){ return (_vc.active&&!_vc.eye)?viewCam:camera; }   // FASE 75
function updatePlayerAvatar(delta){
  const m=playerMesh; if(!m||delta<=0) return;
  const p=camera.position;
  // Velocidad real (teclado, joystick, caminata automática): sale del desplazamiento
  if(!_pav.last){ _pav.last=new THREE.Vector3(p.x,0,p.z); }
  const dx=p.x-_pav.last.x, dz=p.z-_pav.last.z; _pav.last.set(p.x,0,p.z);
  const dist=Math.hypot(dx,dz);
  const inst=dist>2?0:dist/delta;                        // un salto (teletransporte) no es caminar
  if(dist>1e-4&&dist<2){ _pav.mdx=dx/dist; _pav.mdz=dz/dist; }   // FASE 93: hacia dónde te movés
  _pav.speed+=(inst-_pav.speed)*Math.min(1,delta*8);
  // Hacia dónde mira la persona (dirección de la cámara en el plano)
  const fw=new THREE.Vector3(); camera.getWorldDirection(fw);
  const yaw=Math.atan2(fw.x,fw.z);
  if(_pav.yawPrev==null) _pav.yawPrev=yaw;
  let dy=((yaw-_pav.yawPrev+Math.PI)%(Math.PI*2)+Math.PI*2)%(Math.PI*2)-Math.PI; _pav.yawPrev=yaw;
  _pav.turnRate+=(Math.abs(dy)/delta-_pav.turnRate)*Math.min(1,delta*6);
  const moving=_pav.speed>0.25;
  // Rumbo: al caminar, hacia donde avanza; quieto, hacia donde mira
  const target=moving&&dist>1e-4?Math.atan2(dx,dz):yaw;
  _pav.heading=_lerpAngle(_pav.heading,target,Math.min(1,delta*(moving?9:5)));
  m.position.set(p.x,p.y-PLAYER_HEIGHT,p.z);
  m.rotation.y=_pav.heading;
  const vis=_playerViewCam()!==camera&&!_flight;
  m.visible=vis;
  if(!vis) return;                                       // oculto: no se anima (rendimiento)
  if(m.userData.glbPending){ m.userData.glbPending=false; _loadGlbAvatar(m,m.userData.glbModel,(av)=>{ if(playerMesh===m){ _glbAv=av; _glbWave(av); } }); }   // FASE 85
  const turning=!moving&&_pav.turnRate>0.9;
  const kT=moving?Math.min(1,_pav.speed/PLAYER_SPEED):(turning?0.3:0);
  _pav.k+=(kT-_pav.k)*Math.min(1,delta*(kT>_pav.k?6:4)); // arranca y frena con transición
  // FASE 85: con el avatar GLB, las animaciones del modelo reemplazan a la pose calculada
  if(_glbAv&&_glbAv.wrapper===m){
    const j=Math.max(0,Math.min(1,(_pav.speed-1.8)/1.2));      // caminar → trotar según la velocidad
    _glbAv.idle.setEffectiveWeight(_glbAv.waving?0:1-_pav.k);
    _glbAv.walk.setEffectiveWeight(_pav.k*(1-j)); _glbAv.jog.setEffectiveWeight(_pav.k*j);
    _glbAv.walk.timeScale=Math.max(0.8,Math.min(1.6,_pav.speed/1.4)); _glbAv.jog.timeScale=Math.max(0.8,Math.min(1.3,_pav.speed/3.2));
    _glbAv.mixer.update(delta*(calmMode?0.9:1));
    return;
  }
  const calm=calmMode?0.8:1;
  if(_pav.k>0.02){
    const rate=moving?(Math.PI*2/1.5)*_pav.speed:5.5;     // un ciclo cada ~1,5 m; pasitos al girar
    _pav.ph+=delta*rate*(calmMode?0.9:1);
    _walkPose(m,_pav.ph,_pav.k*calm);
    m.position.y+=Math.abs(Math.cos(_pav.ph))*(calmMode?0.012:0.022)*_pav.k;
    m.rotation.z=Math.sin(_pav.ph)*0.014*_pav.k;
    _pav.idle=0;
  } else {
    _relaxPose(m,1-Math.min(1,delta*4));
    _pav.idle+=delta;
    m.rotation.z=Math.sin(_pav.idle*0.9)*0.006;           // balanceo de peso, casi imperceptible
    const hg=m.userData.headGroup; if(hg&&!calmMode) hg.rotation.y=Math.sin(_pav.idle*0.35)*0.12;
  }
}

// ══════════════════════════════════════════════════
// FASE 25: CALIDAD MÁXIMA DEL HALL
// ══════════════════════════════════════════════════

// ── CONSTRUIR ESCENA DE CALLE TRAS VIDRIERA ──
// Textura canvas del exterior urbano: vereda, taxi, autos, señalética, árboles, farolas, siluetas de gente, fondo de edificios.
function _drawStreetScene(ctx){
  const w=ctx.canvas.width, h=ctx.canvas.height;
  const sky=ctx.createLinearGradient(0,0,0,h*0.45);
  sky.addColorStop(0,'#e8c8a0'); sky.addColorStop(0.5,'#f0d8b8'); sky.addColorStop(1,'#f5e8d0');
  ctx.fillStyle=sky; ctx.fillRect(0,0,w,h*0.45);
  ctx.fillStyle='#fff8e0'; ctx.globalAlpha=0.25;
  ctx.beginPath(); ctx.arc(w*0.7,h*0.15,60,0,Math.PI*2); ctx.fill();
  ctx.globalAlpha=1;
  ctx.globalAlpha=0.4; ctx.fillStyle='#fff';
  [[w*0.1,h*0.12,90,18],[w*0.4,h*0.08,110,14],[w*0.65,h*0.15,80,16]].forEach(function(p){
    ctx.beginPath(); ctx.ellipse(p[0],p[1],p[2],p[3],0,0,Math.PI*2); ctx.fill();
  });
  ctx.globalAlpha=1;
  ctx.fillStyle='#c8b8a0';
  [[w*0.02,70,90],[w*0.18,55,70],[w*0.55,80,100],[w*0.78,50,65],[w*0.92,65,85]].forEach(function(b){
    var bx=b[0],bh=b[1],bw=b[2];
    ctx.fillRect(bx-bw/2,h*0.42-bh,bw,bh);
    ctx.fillStyle='#ffe8c0';
    for(var wy=h*0.42-bh+8;wy<h*0.42-8;wy+=18){
      for(var wx=bx-bw/2+6;wx<bx+bw/2-6;wx+=14){
        ctx.fillRect(wx,wy,10,12);
      }
    }
    ctx.fillStyle='#c8b8a0';
  });
  var street=ctx.createLinearGradient(0,h*0.42,0,h);
  street.addColorStop(0,'#908878'); street.addColorStop(0.3,'#a09888'); street.addColorStop(1,'#888070');
  ctx.fillStyle=street; ctx.fillRect(0,h*0.42,w,h*0.58);
  ctx.strokeStyle='rgba(0,0,0,0.08)'; ctx.lineWidth=1;
  for(var bx=0;bx<w;bx+=32){ctx.beginPath();ctx.moveTo(bx,h*0.42);ctx.lineTo(bx,h);ctx.stroke();}
  for(var by=h*0.42;by<h;by+=32){ctx.beginPath();ctx.moveTo(0,by);ctx.lineTo(w,by);ctx.stroke();}
  ctx.fillStyle='#d0c8b8'; ctx.fillRect(w*0.15,h*0.58,w*0.45,h*0.42);
  ctx.strokeStyle='rgba(0,0,0,0.15)'; ctx.lineWidth=2; ctx.strokeRect(w*0.15,h*0.58,w*0.45,h*0.42);
  ctx.strokeStyle='rgba(0,0,0,0.25)'; ctx.lineWidth=2; ctx.setLineDash([12,8]);
  ctx.beginPath(); ctx.moveTo(w*0.18,h*0.72); ctx.lineTo(w*0.58,h*0.72); ctx.stroke();
  ctx.setLineDash([]);
  var taxiX=w*0.22, taxiY=h*0.62;
  ctx.fillStyle='#f5c518';
  ctx.beginPath(); ctx.moveTo(taxiX-20,taxiY+8); ctx.lineTo(taxiX+20,taxiY+8); ctx.lineTo(taxiX+22,taxiY-6); ctx.lineTo(taxiX-18,taxiY-6); ctx.closePath(); ctx.fill();
  ctx.fillStyle='#333';
  ctx.beginPath(); ctx.arc(taxiX-8,taxiY+10,6,0,Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc(taxiX+8,taxiY+10,6,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#ff2222'; ctx.fillRect(taxiX+16,taxiY-2,3,3); ctx.fillRect(taxiX+16,taxiY+4,3,3);
  ctx.fillStyle='#a0d0f0'; ctx.fillRect(taxiX-10,taxiY-4,12,5);
  var ax1=w*0.72, ay1=h*0.66;
  ctx.fillStyle='#e0e0e0'; ctx.fillRect(ax1-22,ay1+6,44,10);
  ctx.fillStyle='#aaa'; ctx.fillRect(ax1-20,ay1+8,36,3);
  ctx.fillStyle='#333';
  ctx.beginPath(); ctx.arc(ax1-12,ay1+10,4,0,Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc(ax1+12,ay1+10,4,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#ff3333'; ctx.fillRect(ax1+18,ay1,2,3);
  ctx.fillStyle='#a0d0f0'; ctx.fillRect(ax1-12,ay1-2,10,4);
  var ax2=w*0.82, ay2=h*0.68;
  ctx.fillStyle='#2255aa'; ctx.fillRect(ax2-18,ay2+6,36,9);
  ctx.fillStyle='#1a4a8a'; ctx.fillRect(ax2-16,ay2+8,32,3);
  ctx.fillStyle='#333';
  ctx.beginPath(); ctx.arc(ax2-10,ay2+10,3.5,0,Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc(ax2+10,ay2+10,3.5,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#a0d0f0'; ctx.fillRect(ax2-10,ay2-2,9,4);
  ctx.fillStyle='#1a2a4a'; ctx.fillRect(w*0.68,h*0.46,55,28);
  ctx.fillStyle='#ffcc00'; ctx.fillRect(w*0.68,h*0.46,55,3);
  ctx.fillStyle='#ffffff'; ctx.font='bold 11px Arial'; ctx.textAlign='center';
  ctx.fillText('SALIDAS',w*0.68+27.5,h*0.46+18);
  ctx.fillStyle='#00aa00'; ctx.fillRect(w*0.68,h*0.46+31,55,2);
  ctx.fillStyle='#ffffff'; ctx.font='bold 11px Arial'; ctx.fillText('LLEGADAS',w*0.68+27.5,h*0.46+42);
  ctx.fillStyle='#ff6600'; ctx.beginPath(); ctx.arc(w*0.25,h*0.55,10,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#fff'; ctx.font='bold 8px Arial'; ctx.fillText('NO',w*0.25,h*0.55+3);
  ctx.fillStyle='#555'; ctx.fillRect(w*0.12,h*0.38,3,20);
  ctx.fillStyle='#ffe880'; ctx.beginPath(); ctx.arc(w*0.12+1.5,h*0.36,8,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#555'; ctx.fillRect(w*0.85,h*0.40,3,18);
  ctx.fillStyle='#ffe880'; ctx.beginPath(); ctx.arc(w*0.85+1.5,h*0.38,7,0,Math.PI*2); ctx.fill();
  [[w*0.08,h*0.78],[w*0.55,h*0.72],[w*0.92,h*0.75]].forEach(function(tp){
    var tx=tp[0],ty=tp[1];
    ctx.fillStyle='#8a7a64'; ctx.fillRect(tx-3,ty,6,10);
    ctx.fillStyle='#2a5a2a'; ctx.beginPath(); ctx.arc(tx,ty-5,9,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='#3a7a3a'; ctx.beginPath(); ctx.arc(tx-2,ty-7,6,0,Math.PI*2); ctx.fill();
  });
  ctx.fillStyle='#3a3028';
  var people=[[w*0.35,h*0.66],[w*0.42,h*0.64],[w*0.38,h*0.63],[w*0.7,h*0.72],[w*0.75,h*0.71],[w*0.5,h*0.56]];
  people.forEach(function(pp){
    var px=pp[0],py=pp[1];
    ctx.fillRect(px-1.5,py-6,3,6); ctx.fillRect(px-2,py-6,4,10);
    ctx.fillRect(px-2.5,py+4,2,6); ctx.fillRect(px+0.5,py+4,2,6);
  });
  ctx.globalAlpha=0.08; ctx.fillStyle='#888'; ctx.fillRect(0,h*0.44,w,4);
  ctx.globalAlpha=1;
}

function buildStreetScene(){
  var streetTex=tex(1024,512,function(ctx){_drawStreetScene(ctx);});
  var mat=new THREE.MeshStandardMaterial({map:streetTex,roughness:0.6,metalness:0.05});
  var backdrop=new THREE.Mesh(mkBox(38,12,0.15),mat);
  backdrop.position.set(0,7,68); scene.add(backdrop);
  var sidewalkTex=tex(512,512,function(ctx){
    ctx.fillStyle='#b0a898'; ctx.fillRect(0,0,512,512);
    ctx.strokeStyle='rgba(0,0,0,0.12)'; ctx.lineWidth=2;
    for(var i=0;i<=512;i+=64){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,512);ctx.stroke();ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(512,i);ctx.stroke();}
  });
  sidewalkTex.wrapS=sidewalkTex.wrapT=THREE.RepeatWrapping; sidewalkTex.repeat.set(4,2);
  var sidewalk=new THREE.Mesh(new THREE.PlaneGeometry(38,12),new THREE.MeshStandardMaterial({map:sidewalkTex,roughness:0.8,metalness:0}));
  sidewalk.rotation.x=-Math.PI/2; sidewalk.position.set(0,0.02,68); scene.add(sidewalk);
}

// ── VIDRIERA DE FACHADA DE ENTRADA (F25) ──
function buildEntranceFacadeWindows(){
  var reflCvs2=document.createElement("canvas");reflCvs2.width=64;reflCvs2.height=512;
  var reflCtx2=reflCvs2.getContext("2d");reflCtx2.fillStyle="rgba(0,0,0,0)";reflCtx2.fillRect(0,0,64,512);
  var reflGrad2=reflCtx2.createLinearGradient(0,0,0,512);
  reflGrad2.addColorStop(0,"rgba(255,255,255,0.08)");reflGrad2.addColorStop(0.06,"rgba(180,210,235,0.04)");
  reflGrad2.addColorStop(0.4,"rgba(160,200,230,0.02)");reflGrad2.addColorStop(1,"rgba(0,0,0,0)");
  reflCtx2.fillStyle=reflGrad2;reflCtx2.fillRect(0,0,64,512);
  var reflTex2=new THREE.CanvasTexture(reflCvs2);reflTex2.wrapS=reflTex2.wrapT=THREE.RepeatWrapping;reflTex2.mapping=THREE.EquirectangularReflectionMapping;
  var interiorGlassMat=new THREE.MeshStandardMaterial({
    color:0xdde8f0,transparent:true,opacity:0.14,roughness:0.08,metalness:0.0,
    side:THREE.DoubleSide,depthWrite:false,envMap:reflTex2,envMapIntensity:0.3
  });
  var exteriorGlassMat=new THREE.MeshPhysicalMaterial({
    color:0x88ccee,transparent:true,opacity:0.10,roughness:0.02,metalness:0.05,
    side:THREE.DoubleSide,depthWrite:false,clearcoat:1.0,clearcoatRoughness:0.05,
    envMap:reflTex2,envMapIntensity:0.6
  });
  var frameMat=mkStd(0x2a2e38,0.35,0.25);
  var railMat=mkStd(0x333844,0.5,0.1);
  [{z:40,w:10},{z:52,w:10},{z:64,w:10}].forEach(function(cfg){
    var paneW=cfg.w,paneH=10,paneY=5.5,paneDepth=0.12;
    var extPane=new THREE.Mesh(mkBox(paneW,paneH,paneDepth),exteriorGlassMat);
    extPane.position.set(0,paneY,cfg.z);extPane.renderOrder=1;scene.add(extPane);
    var intPane=new THREE.Mesh(mkBox(paneW,paneH,0.06),interiorGlassMat);
    intPane.position.set(0,paneY,cfg.z+0.06);intPane.renderOrder=1;scene.add(intPane);
    for(var mx=-8;mx<=8;mx+=3.3){
      var mull=new THREE.Mesh(mkBox(0.12,paneH+0.06,0.3),frameMat);
      mull.position.set(mx,paneY,cfg.z);mull.renderOrder=0;scene.add(mull);
    }
    [1,9.5].forEach(function(my){
      var rail=new THREE.Mesh(mkBox(paneW,0.12,0.22),railMat);
      rail.position.set(0,my,cfg.z);rail.renderOrder=0;scene.add(rail);
    });
    var tintM=new THREE.MeshStandardMaterial({color:0xd8f0ff,transparent:true,opacity:0.08,roughness:0.05,metalness:0.2,envMap:reflTex2,envMapIntensity:0.4});
    var tint=new THREE.Mesh(mkBox(0.04,9.5,cfg.w-0.1),tintM);
    tint.position.set(0.1,paneY,cfg.z);tint.renderOrder=1;scene.add(tint);
  });
  var topBand=new THREE.Mesh(mkBox(36,2.5,0.3),mkStd(0xe0d8cc,0.6,0.02));
  topBand.position.set(0,12,52);scene.add(topBand);
  var botBand=new THREE.Mesh(mkBox(36,0.6,0.35),mkStd(0x333844,0.5,0.1));
  botBand.position.set(0,0.3,52);scene.add(botBand);
  var baseBand=new THREE.Mesh(mkBox(36,0.45,0.4),mkStd(0x7a6a54,0.55,0.05));
  baseBand.position.set(0,0.23,52);scene.add(baseBand);
  var windowLight=new THREE.PointLight(0xffecd0,0.5,20);
  windowLight.position.set(0,6,52);scene.add(windowLight);
}

// ── VIDRIERAS LATERALES DE ENTRADA (F25) ──
function buildEntranceSideWindows(){
  var frameMat=mkStd(0xc8c8cc,0.28,0.35);
  var frameMat2=mkStd(0x2a2e38,0.4,0.25);
  var reflCvs3=document.createElement("canvas");reflCvs3.width=32;reflCvs3.height=512;
  var reflCtx3=reflCvs3.getContext("2d");reflCtx3.fillStyle="rgba(0,0,0,0)";reflCtx3.fillRect(0,0,32,512);
  var reflGrad3=reflCtx3.createLinearGradient(0,0,0,512);
  reflGrad3.addColorStop(0,"rgba(255,255,255,0.06)");reflGrad3.addColorStop(0.08,"rgba(180,210,235,0.03)");
  reflGrad3.addColorStop(0.5,"rgba(150,190,220,0.01)");reflGrad3.addColorStop(1,"rgba(0,0,0,0)");
  reflCtx3.fillStyle=reflGrad3;reflCtx3.fillRect(0,0,32,512);
  var reflTex3=new THREE.CanvasTexture(reflCvs3);reflTex3.wrapS=reflTex3.wrapT=THREE.RepeatWrapping;reflTex3.mapping=THREE.EquirectangularReflectionMapping;
  var exteriorGlassMat=new THREE.MeshPhysicalMaterial({
    color:0x88ccee,transparent:true,opacity:0.12,roughness:0.02,metalness:0.05,
    side:THREE.DoubleSide,depthWrite:false,clearcoat:1.0,clearcoatRoughness:0.05,
    envMap:reflTex3,envMapIntensity:0.5
  });
  var interiorGlassMat=new THREE.MeshStandardMaterial({
    color:0xdde8f0,transparent:true,opacity:0.15,roughness:0.08,metalness:0.0,
    side:THREE.DoubleSide,depthWrite:false,envMap:reflTex3,envMapIntensity:0.2
  });
  [{x:-17,z:38},{x:17,z:38},{x:-17,z:48},{x:17,z:48}].forEach(function(pos){
    var W=5,H=4,yc=5;
    var f=new THREE.Mesh(mkBox(0.22,0.14,W+0.3),frameMat);
    f.position.set(pos.x,yc+H/2+0.08,pos.z);scene.add(f);
    var f2=new THREE.Mesh(mkBox(0.22,0.14,W+0.3),frameMat);
    f2.position.set(pos.x,yc-H/2-0.08,pos.z);scene.add(f2);
    var fz1=new THREE.Mesh(mkBox(0.22,H+0.3,0.14),frameMat);
    fz1.position.set(pos.x,yc,pos.z-W/2-0.08);scene.add(fz1);
    var fz2=new THREE.Mesh(mkBox(0.22,H+0.3,0.14),frameMat);
    fz2.position.set(pos.x,yc,pos.z+W/2+0.08);scene.add(fz2);
    var bH=new THREE.Mesh(mkBox(0.20,0.10,W-0.08),frameMat);
    bH.position.set(pos.x,yc,pos.z);scene.add(bH);
    var bV=new THREE.Mesh(mkBox(0.20,H-0.08,0.10),frameMat);
    bV.position.set(pos.x,yc,pos.z);scene.add(bV);
    var extGlass=new THREE.Mesh(mkBox(0.06,H-0.14,W-0.14),exteriorGlassMat);
    extGlass.position.set(pos.x<0?pos.x+0.14:pos.x-0.14,yc,pos.z-0.02);extGlass.renderOrder=1;scene.add(extGlass);
    var intGlass=new THREE.Mesh(mkBox(0.06,H-0.14,W-0.14),interiorGlassMat);
    intGlass.position.set(pos.x<0?pos.x+0.14:pos.x-0.14,yc,pos.z+0.02);intGlass.renderOrder=1;scene.add(intGlass);
    var wl=new THREE.PointLight(0xffecd0,0.18,6);
    wl.position.set(pos.x<0?pos.x-2:pos.x+2,5.5,pos.z);scene.add(wl);
  });
}

// ── CALIDAD PERCIBIDA DEL HALL (F25) ──
function buildHallQuality(){
  // (La capa translúcida de 'brillo' sobre el piso se quitó: el piso ahora tiene
  //  reflejos reales con envMap, ver captureFloorReflections.)
  var signEmissiveData=[
    {text:'EMBARQUE',x:0,z:-19,color:0x4a9eff},{text:'SALIDAS',x:-2,z:44,color:0x4ecdc4},
    {text:'LLEGADAS',x:3,z:44,color:0x4ecdc4}
  ];
  signEmissiveData.forEach(function(s){
    var st=tex(512,128,function(ctx){
      ctx.fillStyle='#'+s.color.toString(16).padStart(6,'0'); ctx.fillRect(0,0,512,128);
      ctx.fillStyle='#fff'; ctx.font='bold 42px Arial'; ctx.textAlign='center';
      ctx.fillText(s.text,256,80);
    });
    var sm=new THREE.MeshLambertMaterial({map:st,emissive:s.color,emissiveIntensity:0.4});
    var sign=new THREE.Mesh(mkBox(4,1.2,0.1),sm);
    sign.position.set(s.x,8,s.z); scene.add(sign);
  });
  // FASE 59: se quitaron las cintas amarillas a 1,8 m frente a los mostradores:
  // parecían cerrar el paso al check-in.
  // (-16,38) y (-16,30) quedaban dentro del consultorio y de los baños
  [[16,38],[16,30],[-16,22],[16,22]].forEach(function(pp){ addPlant(pp[0],pp[1],1.0+Math.random()*0.5); });
  var binColors=[0x44aa44,0x4488cc,0xcccc44];
  var binPos=[[-12,31.4],[12,32],[14,32],[-8,36],[8,36]]; // sin el de (-14,32): era la entrada de los baños
  binPos.forEach(function(bp,bi){
    var bin=new THREE.Mesh(mkBox(0.5,0.8,0.5),mkStd(binColors[bi%3],0.7,0.05));
    bin.position.set(bp[0],0.4,bp[1]); bin.castShadow=true; scene.add(bin);
    var lid=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.30,0.06,8),mkStd(0xaaaaaa,0.4,0.1));
    lid.position.set(bp[0],0.84,bp[1]); scene.add(lid);
  });
}

function animate(){
  requestAnimationFrame(animate);
  const delta=Math.min(clock.getDelta(),0.05);
  const t=clock.getElapsedTime();

  // Suavizado de movimiento: sin sacudidas, transiciones graduales
  // Modo calma activa menor velocidad y FOV reducido
  if(isGameActive && !isPaused && !uiModalOpen){   // FASE 113: en compu se camina con el teclado aunque el mouse todavía no esté tomado
    const _px=camera.position.x, _pz=camera.position.z;   // FASE 70: para frenar en el ventanal
    if(_bump.cool>0) _bump.cool-=delta;
    if(_bump.freeze>0){ _bump.freeze-=delta; velocity.set(0,0,0); releaseMovementKeys(); joystick.nx=joystick.ny=0; }   // FASE 93: te detenés un momento
    else if(isMobile){
      // Botones de rotación: velocidad 1.8 rad/s
      if(rotateLeft)  mobileYaw+=1.8*delta;
      if(rotateRight) mobileYaw-=1.8*delta;
      // Apply camera rotation from touch look + rotation buttons
      camera.rotation.order='YXZ';
      camera.rotation.y=mobileYaw;
      camera.rotation.x=mobilePitch;
      // Move along camera facing direction using joystick
      if(Math.abs(joystick.nx)>0.06 || Math.abs(joystick.ny)>0.06){
        const sinY=Math.sin(mobileYaw), cosY=Math.cos(mobileYaw);
        const fwd=-joystick.ny, right=joystick.nx; // ny<0 = thumb up = forward
        const spd=(calmMode?PLAYER_SPEED_CALM:PLAYER_SPEED)*delta; // igual que en computadora
        camera.position.x+=(-sinY*fwd + cosY*right)*spd;
        camera.position.z+=(-cosY*fwd - sinY*right)*spd;
      }
    } else {
      velocity.x-=velocity.x*10*delta; velocity.z-=velocity.z*10*delta;
      // Aceleración = 10×velocidad con freno 10/s → velocidad final = PLAYER_SPEED (arranque y frenado suaves, ~0,3 s)
      const spd=(calmMode?PLAYER_SPEED_CALM:PLAYER_SPEED)*delta*10;
      if(movement.forward)  velocity.z-=spd;
      if(movement.backward) velocity.z+=spd;
      // moveRight(-velocity.x): velocidad x negativa = a la derecha (antes A/D estaban invertidas)
      if(movement.left)     velocity.x+=spd;
      if(movement.right)    velocity.x-=spd;
      controls.moveRight(-velocity.x*delta); controls.moveForward(-velocity.z*delta);
    }
    const pos=camera.position;
    const inWC=pos.z>RESTROOM.z0+0.3&&pos.z<RESTROOM.z1-0.3&&pos.x<-15.5;
    if(pos.z<ARR.regionZ) _clampArrivals(pos,delta); // FASE 48: manga y pasillo de llegadas
    else { pos.x=Math.max(inWC?RESTROOM.x0+0.75:-16,Math.min(16,pos.x)); pos.z=Math.max(-60.6,Math.min(54,pos.z)); pos.y=PLAYER_HEIGHT; } // -60.6: fondo de la cabina (a Madrid se llega volando)
    if(pos.z>=ARR.regionZ&&!_flight&&!_autoWalk&&!_deplaning) _clampAirside(pos,_px,_pz);   // FASE 70
    collidePlayerNPCs(pos,delta);   // FASE 94: no traspasar a las personas
    _paxCollide(pos);               // FASE 138: ni a quienes embarcan
    _arrpCollide(pos);              // FASE 139: ni a quienes bajan con vos
    if(_flight) updateFlight(delta,t); // FASE 46: sentado en el 14C
    checkZones();
  }

    // Fase 9: parametrizar NPCs para calmMode - reduccion de velocidad y actividad
  updateNPCs(delta * (_care.open ? 0.08 : (calmMode ? 0.2 : 1.0)));
  updateGlbNPCs(delta);   // FASE 86
  updateArrivalPax(delta,t);        // FASE 139
  updateCabinPassengers(delta,t);   // FASE 138   // FASE 79: casi quietos durante la pausa // calm=0.2x, normal=1x (mas lento que antes)

  // Ciclo sutil de luz ambiental -- simula variación de iluminación del aeropuerto
  // Período ~52 s, amplitud ±0.03 → imperceptible pero da vida al espacio
  if(ambientLight) ambientLight.intensity=AMBIENT_BASE+_ambientExtra+Math.sin(t*0.12)*0.03;

  // Rings pulse -- más suave en modo calma
  ringTime+=delta;
  ringMeshes.forEach((ring,i)=>{
    const amp=calmMode?0.06:0.2, rotSpd=calmMode?0.08:0.2;
    ring.material.opacity=0.25+Math.sin(ringTime*1.5+i*0.8)*amp;
    ring.rotation.z+=delta*(rotSpd+i*0.02);
    const s=1+Math.sin(ringTime*2+i)*(calmMode?0.015:0.05);
    ring.scale.set(s,1,s);
  });

  // Luggage belt rotate

  // Flight board refresh every 30s
  boardTimer+=delta;
  if(window.AeroSignage) AeroSignage.update(delta); // reloj de las pantallas FIDS
  updateCabinSky(delta); // nubes que pasan por las ventanillas del avión
  updateInteractables(delta,t); // FASE 37: avisos de interacción cercana
  updateConsultorio(delta,t);   // FASE 38: puerta y doctor del consultorio
  updateGate(delta);            // FASE 43: hojas de las puertas automáticas
  updateJetSounds(delta);       // FASE 44: aviones a lo lejos en Embarque
  if(chargeLeds.length){ const k=0.6+Math.abs(Math.sin(t*1.6))*0.9; chargeLeds.forEach(l=>l.material.emissiveIntensity=k); }
  updateAutoWalk(delta);        // FASE 43: caminata guiada por la manga
  updateGuideArrows(delta);     // FASE 58: flechas guía en el piso
  updateSecurityCheck(delta);   // FASE 62: control de la PSA en el arco
  updatePsaWarn(delta);         // FASE 123: la PSA se acerca si chocás varias veces
  updateCockpitPilots(delta,t);   // FASE 63: los pilotos saludan
  updateEntranceDoors(delta);     // FASE 66: puertas automáticas
  updateSecurityBelts(delta);     // FASE 69: cintas del control de seguridad
  updateAirside(delta);           // FASE 70: tractor de equipajes y cinta elevadora
  updateStreetTraffic(delta);     // FASE 66: autos, taxis y combis
  updateCabinSeq(delta);        // FASE 46: anuncios de a bordo
  if(_arrWalkTex) _arrWalkTex.offset.y-=delta*(calmMode?0.22:0.33); // FASE 48: cinta caminadora
  updateBaggageHall(delta,t);   // FASE 49: sala de equipajes
  updateExitHall(delta,t);      // FASE 50: salida y encuentro
  updateMadridVisibility();     // FASE 105
  _updateWindowFade(delta); _updateCabinDim(delta); if(!isPaused) _updateService(delta); // FASE 47
  updateAmbientChimes(delta);   // avisos sonoros suaves (si el sonido está activo)
  // Tablero de salidas: redibujar cuando cambia algún vuelo o cada 30 s (reloj)
  if(window.AeroFlights && flightBoardTexture && AeroFlights.version()!==_boardVersion){ _boardVersion=AeroFlights.version(); boardTimer=31; }
  if(boardTimer>30&&flightBoardTexture){ boardTimer=0; drawFlightBoard(); flightBoardTexture.needsUpdate=true; }

  // Actualizar animaciones de modelos GLTF (Mixamo)
  if(cabinMixers.length>0) cabinMixers.forEach(m=>m.update(delta));

  // Transicion suave de FOV para reducir estimulacion visual en modo calma
  const targetFov = calmMode ? 58 : 72;
  camera.fov += (targetFov - camera.fov) * 0.03;
  camera.updateProjectionMatrix();

  // FASE 75: cámara de dibujo (primera persona o detrás del avatar)
  const _view=updateViewCam(delta);
  // FASE 77: avatar del jugador en su posición real, con rumbo y animación
  updatePlayerAvatar(delta);

  // Render: sin bloom en móvil o en modo calma
  if(composer && !calmMode){ if(_renderPass) _renderPass.camera=_view; composer.render(delta); }
  else renderer.render(scene,_view);
}

// ══════════════════════════════════════════════════

// ══════════════════════════════════════════════════
// FASE 19 -- CHECKS INTEGRALES DE TESTING
// ══════════════════════════════════════════════════
function runChecks(){
  var results=[];
  results.push({name:'Three.js', ok:typeof THREE!=='undefined', detail:THREE?THREE.REVISION:'NOT LOADED'});
  var canvas=document.createElement('canvas');
  results.push({name:'WebGL', ok:!!(canvas.getContext('webgl')||canvas.getContext('experimental-webgl')), detail:'browser support'});
  results.push({name:'TTS', ok:typeof speechSynthesis!=='undefined', detail:speechSynthesis?'available':'NOT AVAILABLE'});
  try{localStorage.setItem('_test','1');localStorage.removeItem('_test');results.push({name:'localStorage',ok:true,detail:'writable'});}catch(e){results.push({name:'localStorage',ok:false,detail:e.message});}
  results.push({name:'Zones (7)', ok:ZONE_DATA&&ZONE_DATA.length===7, detail:ZONE_DATA?ZONE_DATA.length+' zones loaded':'NONE'});
  var fns=['init','setupEvents','startGame','endGame','toggleCalmMode','openBreathing','openGrounding','narrateCurrentZone','checkZones','enterZone','returnToMenu',
           // FASE 82: funciones de F75–F81
           'setCamMode','updateViewCam','updatePlayerAvatar','openProfileModal','saveProfileModal','openAeroInfo','openCare','careOpenTool','openFlightSetup','startFlight','openLinkModal'];
  fns.forEach(function(fn){results.push({name:'fn:'+fn, ok:typeof window[fn]==='function', detail:typeof window[fn]});});
  // FASE 82: paneles, puntos de interacción y datos nuevos
  ['profile-modal','aeroinfo-modal','care-modal','flight-setup','link-modal','btn-hud-cam','btn-care','btn-profile','btn-flight-motion','btn-flight-engine'].forEach(function(id){ results.push({name:'dom:'+id, ok:!!document.getElementById(id), detail:document.getElementById(id)?'ok':'FALTA'}); });
  ['aeroinfo','aerolineas','seat-14c','kiosk','tepaso','saludmental'].forEach(function(id){ var ok=typeof interactables!=='undefined'&&interactables.some(function(i){return i.id===id;}); results.push({name:'spot:'+id, ok:ok, detail:ok?'ok':'FALTA'}); });
  results.push({name:'AEROINFO (9)', ok:typeof AEROINFO!=='undefined'&&AEROINFO.length===9, detail:typeof AEROINFO!=='undefined'?AEROINFO.length+' tarjetas':'NONE'});
  results.push({name:'GROUNDING_STEPS', ok:typeof GROUNDING_STEPS!=='undefined'&&GROUNDING_STEPS.length>0, detail:typeof GROUNDING_STEPS!=='undefined'?GROUNDING_STEPS.length+' pasos':'NONE'});
  results.push({name:'Avatar', ok:!!playerMesh||!isGameActive, detail:playerMesh?playerMesh.name:'(se crea al empezar)'});
  var allOk=results.every(function(r){return r.ok;});
  var okCount=results.filter(function(r){return r.ok;}).length;
  // FASE 82: el resultado va a la consola; el aviso en pantalla sólo con ?debug (antes lo veían todos)
  if(/[?&]debug/.test(location.search)) showToast('Tests: '+okCount+'/'+results.length+(allOk?' -- OK':' -- FALLAS'));
  console.table(results);
  return {ok:allOk, total:results.length, passed:okCount, results:results};
}
setTimeout(function(){if(typeof runChecks==='function')runChecks();},3000);

// BOOT
// ══════════════════════════════════════════════════
window.addEventListener('load',()=>{
  if(speechSynth){
    const loadVoices=()=>{ cachedVoices=speechSynth.getVoices(); };
    if(speechSynth.onvoiceschanged!==undefined) speechSynth.onvoiceschanged=loadVoices;
    loadVoices();
  }
  // Inicializar escalas de ansiedad 0-10
  initAnxietyScales();
  // Auto-activar modo calma si el sistema tiene prefers-reduced-motion
  if(prefersReducedMotion()){
    calmMode=true;
    document.body.classList.add('calm-mode');
    const btn=document.getElementById('btn-toggle-calm');
    if(btn) btn.setAttribute('aria-pressed','true');
    const lbl=document.getElementById('calm-status-label');
    if(lbl) lbl.textContent='ON';
  }
  init();
});