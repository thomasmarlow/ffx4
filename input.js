// FFx4 — input + UI: volante (Gamepad API), teclado, calibración, menú y ajustes. Ver CONTRATO.md.
//
// El menú se maneja entero con el volante:
//   levas = subir / bajar en la lista · girar el volante = cambiar el valor · acelerador = arrancar (o entrar)
//   freno = volver al principio · cualquier otro botón = accionar lo enfocado · cruceta = flechas
// Todo vive en el 42 % izquierdo de la pantalla: el centro y la derecha son del auto.
(() => {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  const SETTINGS_KEY = 'estela.settings';
  const CAL_PREFIX = 'estela.cal.';
  const HALF_LOCK_DEG = 450;          // eje crudo ±1 = 900° físicos de tope a tope
  const DEG = Math.PI / 180;
  const HOLD_MS = 400;
  const DEFAULTS = { auto: false, rangeDeg: 360, ffbGain: 0.5, volume: 0.6, music: 0.5, fov: 62, ffbInvert: false, rivals: 0.86, density: 24, speedFx: true,
    filter: 'filamento', audioFilter: 'auto', nextCarBtn: -1, v: 3 };      // nextCarBtn: botón del volante para pasar de auto (-1 = ninguno) · v: versión de los ajustes
  const CAPTURE_MS = 10000;                     // cuánto espera el botón a asignar
  const STRONG_WHEEL = /g923|g920|g29|driving force|wheel/i;
  const WEAK_WHEEL = /logitech|046d/i;

  // menú con el volante (perillas)
  const DIAL_ON = 22, DIAL_OFF = 12;            // grados: desde dónde cambia y dónde vuelve a neutro
  const DIAL_BACK = 0.6, DIAL_AGAIN = 15;       // aflojar al 60 % del giro frena la repetición; +15° la retoma
  const DIAL_REST_MS = 150;                     // pausa mínima al cruzar el centro (rebote)
  const PEDAL_ON = 0.6, PEDAL_OFF = 0.15, PEDAL_MS = 40;
  const REP_FIRST = 420, REP_NEXT = 130;        // leva o cruceta mantenida
  const CANCEL_MS = 1500;                       // botón mantenido = cancelar la calibración

  const STEPS = [
    { id: 'rest', title: 'Release wheel and pedals',
      hint: 'First press and release each pedal once. Then let go of everything and press a wheel button (or Enter).' },
    { id: 'steer', title: 'Turn left', hint: 'A quarter turn, then hold the wheel still for a moment.' },
    { id: 'thr', title: 'Full throttle', hint: 'Keep it pressed.' },
    { id: 'brk', title: 'Full brake', hint: 'Keep it pressed.' },
    { id: 'up', title: 'Upshift paddle', hint: 'Press it once.' },
    { id: 'down', title: 'Downshift paddle', hint: 'Press it once.' },
    { id: 'reset', title: 'Back to track button', hint: 'Optional.', optional: true },
    { id: 'camera', title: 'Change camera button', hint: 'Optional.', optional: true },
    { id: 'pause', title: 'Pause button', hint: 'Optional.', optional: true },
  ];
  // Embrague y palanca en H: opcionales. Van al final de la calibración completa y solos en "Shifter & clutch".
  // gear: 0 = reversa, 1..6. Con 1ª y R alcanza si coinciden con el mapa conocido; si no, se piden las demás.
  const EXTRA = [
    { id: 'clu', title: 'Full clutch', hint: 'Left pedal, keep it pressed. Skip it if you have none.', optional: true },
    { id: 'h1', gear: 1, title: 'Shifter in 1st', hint: 'From neutral, push the lever into first. Skip it if you have none.', optional: true },
    { id: 'h0', gear: 0, title: 'Shifter in reverse', hint: 'Back to neutral, then push down and into reverse.', optional: true },
  ];
  const GEARS = ['2nd', '3rd', '4th', '5th', '6th'].map((n, i) => ({ id: 'h' + (i + 2), gear: i + 2, title: 'Shifter in ' + n,
    hint: 'Through neutral. Skip it if there is no such gear.', optional: true }));
  // Driving Force Shifter en una base tipo G29 / G923 de PlayStation: botones por posición [R, 1ª … 6ª]
  const H_KNOWN = [18, 12, 13, 14, 15, 16, 17];
  const H_WHEEL = /c24f|c266|c267|g29|g923[^(]*playstation/i;
  const SOUND_NOTICE = 'press any key once to enable sound';
  const BUTTON_KEYS = ['up', 'down', 'reset', 'camera', 'pause'];

  const CSS = `
/* Solo blanco y naranja (el de los pianos) sobre placas casi negras; rojo de freno para los avisos. Todo se mide en --p: un píxel de la letra. */
.ng-ov{position:fixed;inset:0;overflow:hidden;z-index:10;cursor:default;--p:2px;--hair:1px;
  --orange:#ff8e34;--red:#ff271d;--ice:#f7f4ee;--dim:#b9b3aa;
  --night:#080605;--plate:#0c0a09;--plate2:#17120f;--off:#352a22;color:var(--ice);
  --grid:linear-gradient(270deg,rgba(3,7,13,.3) var(--hair),transparent var(--hair)),linear-gradient(0deg,rgba(3,7,13,.3) var(--hair),transparent var(--hair));
  --lit:linear-gradient(270deg,rgba(3,7,13,.13) var(--hair),transparent var(--hair)),linear-gradient(0deg,rgba(3,7,13,.13) var(--hair),transparent var(--hair));
  font:700 15px/1.2 "Helvetica Neue","Arial Narrow",sans-serif;font-stretch:condensed;text-transform:uppercase;
  -webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;
  background:linear-gradient(90deg,rgba(3,7,13,.5) 0%,rgba(3,7,13,.28) 28%,rgba(3,7,13,0) 45%)}
.ng-ov.ng-ext{background:none}
.ng-pkg{position:absolute;left:0;top:0;bottom:0;width:46vw;filter:url(#ng-tv)}
.ng-pkg>*{position:absolute;left:calc(var(--p)*14)}
.ng-cut{background-color:var(--plate);background-image:var(--grid);background-size:var(--p) var(--p)}
.ng-card{top:calc(var(--p)*9);width:calc(var(--p)*250);height:calc(var(--p)*36);display:flex;gap:calc(var(--p)*10)}
.ng-title{margin:calc(var(--p)*-12) 0 0;color:var(--ice)}
.ng-wake{flex:1;display:flex;flex-direction:column;justify-content:space-between}
.ng-wake i{height:calc(var(--p)*9);background-color:var(--orange)}
.ng-wake i+i{opacity:.62;width:80%}
.ng-wake i+i+i{opacity:.34;width:60%}
.ng-strip{top:calc(var(--p)*48);width:calc(var(--p)*250);height:calc(var(--p)*12);overflow:hidden;white-space:nowrap}
.ng-strip>div{position:absolute;inset:0;display:flex;gap:calc(var(--p)*8);padding-left:calc(var(--p)*6)}
.ng-strip b{color:var(--ice)}
.ng-strip .ng-snd{background-color:var(--orange);background-image:var(--grid);background-size:var(--p) var(--p);color:var(--night);
  clip-path:inset(0 0 0 0);transition:clip-path .4s cubic-bezier(.4,0,.2,1)}
.ng-strip .ng-snd.off{clip-path:inset(0 0 0 100%)}
.ng-list{top:calc(var(--p)*61);width:calc(var(--p)*250);outline:none;overflow:hidden;scroll-behavior:smooth}
.ng-bg,.ng-hi,.ng-item{position:absolute;left:0;top:0;width:100%;display:flex;gap:calc(var(--p)*1);white-space:nowrap}
.ng-c1,.ng-c2,.ng-c3{flex:none;box-sizing:border-box;height:100%;padding-left:calc(var(--p)*5);overflow:hidden}
.ng-c1{width:calc(var(--p)*20)}
.ng-c2{flex:1}
.ng-c3{width:calc(var(--p)*111)}
.ng-bg .ng-c2{background-color:var(--plate2)}
.ng-hi{transition:transform .24s cubic-bezier(.3,.7,.2,1)}
.ng-hi .ng-c1,.ng-hi .ng-c2{background-color:var(--orange)}
.ng-hi .ng-c3{background-color:var(--night);transition:width .24s cubic-bezier(.3,.7,.2,1),margin .24s;padding:0}
.ng-hi.wide .ng-c3{width:0;margin-left:calc(var(--p)*-1)}
.ng-item{cursor:pointer}
.ng-item>div{padding-top:var(--top);transition:color .18s ease}
.ng-item .ng-c1{color:var(--dim);padding-top:calc(var(--top) + var(--p)*2)}
.ng-item .ng-c3{color:var(--ice)}
.ng-item:hover .ng-c2{color:#fff}
.ng-item.off{opacity:.4}
.ng-item.off.on{opacity:.65}
.ng-item.on .ng-c1,.ng-item.on .ng-c2{color:var(--night)}
.ng-item.on .ng-c3{color:var(--orange)}
.ng-low{width:calc(var(--p)*250);white-space:nowrap}
.ng-cap{display:flex;gap:calc(var(--p)*1);height:calc(var(--p)*13)}
.ng-cap>*{padding:0 calc(var(--p)*7) 0 calc(var(--p)*6)}
.ng-cap .ng-tag{padding-top:calc(var(--p)*1);background-color:var(--ice);color:var(--night)}
.ng-line,.ng-big{background-color:var(--plate2);color:var(--ice);
  box-shadow:inset 0 calc(var(--p)*1) 0 var(--ice),inset 0 calc(var(--p)*2) 0 var(--plate2),inset 0 calc(var(--p)*3) 0 var(--ice)}
.ng-line{height:calc(var(--p)*30);margin-top:calc(var(--p)*1);overflow:hidden}
.ng-val{padding:calc(var(--p)*3) 0 0 calc(var(--p)*7)}
.ng-line.set .ng-val{color:var(--orange)}
.ng-sub{display:flex;height:calc(var(--p)*13);padding-left:calc(var(--p)*3);color:var(--ice)}
.ng-opt{cursor:pointer;height:100%;padding:calc(var(--p)*1) calc(var(--p)*2) 0;box-sizing:border-box;transition:color .15s ease,background-color .15s ease}
.ng-opt:hover{color:var(--orange)}
.ng-opt.on{background-color:var(--orange);color:var(--night)}
.ng-note{padding:calc(var(--p)*1) calc(var(--p)*4) 0;color:var(--dim)}
.ng-track{position:relative;width:calc(var(--p)*240);margin-left:calc(var(--p)*3);height:100%;cursor:pointer;touch-action:none}
.ng-seg{position:absolute;inset:calc(var(--p)*3) 0;background:var(--off);
  -webkit-mask-image:repeating-linear-gradient(90deg,#000 0 calc(var(--p)*9),transparent calc(var(--p)*9) calc(var(--p)*10));
  mask-image:repeating-linear-gradient(90deg,#000 0 calc(var(--p)*9),transparent calc(var(--p)*9) calc(var(--p)*10))}
.ng-seg i,.ng-fill{position:absolute;left:0;top:0;bottom:0;background-color:var(--orange);background-image:var(--grid);background-size:var(--p) var(--p)}
.ng-foot{bottom:calc(var(--p)*8);width:calc(var(--p)*250)}
.ng-hints{display:grid;grid-template-columns:max-content max-content;gap:0 calc(var(--p)*8);align-content:start;box-sizing:border-box;
  height:calc(var(--p)*26);padding:calc(var(--p)*1) 0 0 calc(var(--p)*6);color:var(--ice)}
.ng-hints>span{display:flex;gap:calc(var(--p)*4);height:calc(var(--p)*12)}
.ng-hints .ng-wide{grid-column:1 / 3}
.ng-hints b{color:var(--orange)}
.ng-dial{position:relative;width:calc(var(--p)*21);height:calc(var(--p)*7);margin-top:calc(var(--p)*3);background:var(--off)}
.ng-dial i{position:absolute;left:calc(var(--p)*9);top:0;bottom:0;width:calc(var(--p)*3);background:var(--ice);transition:background-color .2s ease}
.ng-dial i.on{background:var(--orange)}
.ng-wiz{top:calc(var(--p)*30);width:calc(var(--p)*250)}
.ng-big{margin-top:calc(var(--p)*1);padding:calc(var(--p)*4) 0 calc(var(--p)*4) calc(var(--p)*7)}
.ng-hint{padding:calc(var(--p)*1) 0 calc(var(--p)*3) calc(var(--p)*7);color:var(--ice)}
.ng-gauge{margin-top:calc(var(--p)*5);padding:calc(var(--p)*5) calc(var(--p)*5) calc(var(--p)*2)}
.ng-bar{position:relative;height:calc(var(--p)*10);width:calc(var(--p)*240);background:var(--off);
  -webkit-mask-image:repeating-linear-gradient(90deg,#000 0 calc(var(--p)*5),transparent calc(var(--p)*5) calc(var(--p)*6));
  mask-image:repeating-linear-gradient(90deg,#000 0 calc(var(--p)*5),transparent calc(var(--p)*5) calc(var(--p)*6))}
.ng-fill{left:50%;width:0}
.ng-scale{display:flex;justify-content:space-between;color:var(--dim)}
.ng-holdw{height:calc(var(--p)*2);margin:calc(var(--p)*4) 0 calc(var(--p)*1);background:var(--off)}
.ng-hold{height:100%;width:0;background:var(--ice)}
.ng-read{min-height:calc(var(--p)*12);color:var(--orange)}
.ng-warn{min-height:calc(var(--p)*12);color:var(--ice)}
.ng-warn.bad{color:var(--red)}
.ng-row{display:flex;flex-wrap:wrap;gap:calc(var(--p)*2) calc(var(--p)*1);margin-top:calc(var(--p)*5)}
.ng-ov button{font:inherit;color:var(--ice);background-color:var(--plate2);border:0;height:calc(var(--p)*14);
  padding:0 calc(var(--p)*7);margin:0;cursor:pointer;text-transform:inherit;display:flex;outline:none;transition:color .15s ease,background-color .15s ease}
.ng-ov button:hover{color:#fff}
.ng-ov button:focus{color:var(--night);background-color:var(--orange)}
.ng-ov button:disabled{color:var(--dim);cursor:default}
.ng-meter{display:grid;grid-template-columns:calc(var(--p)*66) 1fr;margin-bottom:calc(var(--p)*4)}
.ng-meter .ng-bar{width:calc(var(--p)*174)}
/* placas encendidas: la grilla apenas se nota y la letra oscura va sin huecos, para que se lea */
.ng-hi .ng-c1,.ng-hi .ng-c2,.ng-cap .ng-tag,.ng-strip .ng-snd,.ng-wake i,.ng-opt.on,.ng-seg i,.ng-fill,.ng-ov button:focus{
  background-image:var(--lit);background-size:var(--p) var(--p)}
.ng-item.on .ng-c1 path,.ng-item.on .ng-c2 path,.ng-tag path,.ng-snd path,.ng-opt.on path,.ng-ov button:focus path{stroke:currentColor;stroke-width:.4}
.ng-still *{transition:none!important}
.ng-title,.ng-wake i,.ng-list{animation:ng-wipe .34s cubic-bezier(.4,0,.2,1) backwards}
.ng-strip,.ng-foot{animation:ng-wipe .3s cubic-bezier(.4,0,.2,1) backwards}
.ng-low,.ng-wiz.first{animation:ng-slide .36s cubic-bezier(.2,.7,.2,1) backwards}
.ng-intro .ng-wake i{animation-delay:.1s}.ng-intro .ng-wake i+i{animation-delay:.17s}.ng-intro .ng-wake i+i+i{animation-delay:.24s}
.ng-intro .ng-strip{animation-delay:.3s}.ng-intro .ng-list{animation-delay:.42s}
.ng-intro .ng-low{animation-delay:.62s}.ng-intro .ng-foot{animation-delay:.8s}
@keyframes ng-wipe{from{clip-path:inset(-10% 110% -10% -10%)}to{clip-path:inset(-10% -10% -10% -10%)}}
@keyframes ng-slide{from{transform:translate3d(-115%,0,0)}to{transform:none}}
@media (prefers-reduced-motion:reduce){.ng-ov *{transition:none!important;animation:none!important}}
`;

  // Halo de fósforo: la luz de los píxeles prendidos se derrama un poco. Los píxeles quedan intactos. Fijo, sin parpadeo.
  const SIGNAL = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true">
<filter id="ng-tv" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
<feGaussianBlur in="SourceGraphic" stdDeviation="5"/><feColorMatrix values=".34 0 0 0 0 0 .34 0 0 0 0 0 .34 0 0 0 0 0 .34 0" result="halo"/>
<feBlend in="halo" in2="SourceGraphic" mode="screen"/></filter></svg>`;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const approach = (v, to, step) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
  };

  function loadSettings() {
    const s = Object.assign({}, DEFAULTS);
    const o = store.get(SETTINGS_KEY) || {};
    if (typeof o.auto === 'boolean') s.auto = o.auto;
    if (typeof o.ffbInvert === 'boolean') s.ffbInvert = o.ffbInvert;
    if (o.rangeDeg === 360 || o.rangeDeg === 540 || o.rangeDeg === 900) s.rangeDeg = o.rangeDeg;
    if (Number.isFinite(o.ffbGain)) s.ffbGain = clamp(o.ffbGain, 0, 1);
    if (Number.isFinite(o.volume)) s.volume = clamp(o.volume, 0, 1);
    if (Number.isFinite(o.music)) s.music = clamp(o.music, 0, 1);
    if (Number.isFinite(o.fov)) s.fov = clamp(o.fov, 40, 90);
    if ([0.78, 0.86, 0.94, 1.02, 1.1, 1.16].indexOf(o.rivals) >= 0) s.rivals = o.rivals;
    if ([0, 8, 16, 24, 36, 48].indexOf(o.density) >= 0) s.density = o.density;
    // v2: el filtro pasa a ser Broadcast '89 una sola vez; desde ahí manda lo que se elija
    const migrated = o.v >= 2;
    if (migrated && typeof o.filter === 'string') s.filter = o.filter;
    // v3: el modo de sonido pasa a CLEAN una sola vez (el anterior por defecto sonaba apagado)
    if (o.v >= 3 && typeof o.audioFilter === 'string') s.audioFilter = o.audioFilter;      // se valida contra NG.AUDIO_FILTERS
    if (Number.isInteger(o.nextCarBtn) && o.nextCarBtn >= 0) s.nextCarBtn = o.nextCarBtn;
    if (typeof o.speedFx === 'boolean') s.speedFx = o.speedFx;
    if (typeof o.body === 'string') s.body = o.body;   // se valida contra NG.BODIES al armar el menú
    if (!(o.v >= 3)) store.set(SETTINGS_KEY, s);
    return s;
  }

  function validCal(c) {
    const axis = (p) => p && Number.isInteger(p.a) && p.a >= 0;
    return !!c && axis(c.steer) && axis(c.thr) && axis(c.brk) &&
      Number.isFinite(c.steer.c) && Math.abs(c.steer.s) === 1 &&
      Math.abs(c.thr.full - c.thr.rest) > 0.1 && Math.abs(c.brk.full - c.brk.rest) > 0.1 &&
      Number.isInteger(c.up) && Number.isInteger(c.down);
  }
  // Agregados de la calibración (las viejas no los traen): clu = { a, rest, full } | null · h = [R, 1ª … 6ª] botones, -1 = no hay | null
  function extrasOf(c) {
    const k = c.clu, h = c.h;
    c.clu = k && Number.isInteger(k.a) && k.a >= 0 && Math.abs(k.full - k.rest) > 0.1 ? k : null;
    c.h = Array.isArray(h) && h.length === 7 && h.every((b) => Number.isInteger(b)) && h[1] >= 0 ? h : null;
    return c;
  }

  function padName(id) {
    if (/g923|c266|c267|c26d|c26e/i.test(id)) return 'Logitech G923';
    const n = id.replace(/\(.*?\)/g, '').replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').trim();
    return n || 'unnamed';
  }

  const btnDown = (b) => !!b && (b.pressed || b.value > 0.5);

  // acciones de navegación
  const UP = 0, DOWN = 1, LEFT = 2, RIGHT = 3;

  NG.createInput = function createInput({ overlay }) {
    const settings = loadSettings();
    const out = {
      steer: 0, throttle: 0, brake: 0, shiftUp: false, shiftDown: false,
      clutch: 0, hGear: undefined,      // clutch: 1 = a fondo · hGear: -1 = R, 0 = punto muerto, 1..6; undefined = sin palanca calibrada
      wheelRad: 0, reset: false, camera: false, pause: false, connected: false, source: 'keys',
    };
    // onGesture: una sola vez, dentro del primer toque de teclado/mouse (el volante no habilita audio en el navegador).
    // onMenu: opcional; si el integrador lo define, la pausa ofrece "Volver al menú".
    // menuFocus: id de lo enfocado ('start', 'body', 'filter'…), '' al manejar.
    // external: true = el menú lo dibuja el renderer a partir de `view`; acá no se muestra nada (ni hay mouse).
    // view: lo que tiene que verse (ver syncView); null al manejar.
    const api = { state: 'menu', settings, poll, onStart: null, onChange: null, onPause: null,
      onGesture: null, onMenu: null, onUi: null, menuFocus: '', view: null, quick: null,
      // palanca en H y embrague calibrados y con el volante conectado. shifterSeen: la palanca ya entró en alguna marcha desde
      // que apareció el volante (desenchufada, el navegador no la distingue de "en punto muerto")
      hasShifter: false, hasClutch: false, shifterSeen: false };
    // onUi(kind, dir): opcional, en cada interacción del menú, la pausa y la calibración (para los sonidos).
    //   'move' | 'change' (dir = +1 | -1) | 'select' | 'back' | 'open'. Cada tipo, a lo sumo 12 veces por segundo.
    const uiLast = {};
    function uiEvent(kind, dir) {
      const now = performance.now();
      if (!api.onUi || now - uiLast[kind] < 83) return;
      uiLast[kind] = now;
      api.onUi(kind, dir);
    }
    // Pantalla de entrada (state 'intro'): espera el primer gesto (click, tecla o botón del volante) y a los `dur` segundos
    // pasa sola al menú. Entre el gesto y la apertura hay una espera (NG.INTRO_HOLD).
    // intro = { t: s desde la carga, hold: 0..1 de la espera (1 una vez arrancada), tc: s desde que arrancó (-1 = todavía no), dur }.
    // onIntro: opcional, una vez, en el gesto (sincrónico si vino de teclado o mouse), después de onGesture.
    // onIntroStart: opcional, una vez, al terminar la espera. pointer: el puntero, de -1 a 1, con y hacia arriba.
    const born = performance.now();
    let introAt = -1, introPad = false;      // cuándo fue el gesto; botón que ya venía apretado al aparecer el volante
    const introDur = () => (Number.isFinite(NG.INTRO_DUR) ? NG.INTRO_DUR : 11);
    let introRun = -1;                       // cuándo terminó la espera y arrancó la apertura
    const introHold = () => (Number.isFinite(NG.INTRO_HOLD) ? NG.INTRO_HOLD : 1.3);
    api.intro = { t: 0, tc: -1, hold: 0, dur: introDur() };
    api.onIntroStart = null;
    api.onIntro = null;
    api.pointer = { x: 0, y: 0, inside: false };
    let external = false;
    Object.defineProperty(api, 'external', { enumerable: true, get: () => external, set(v) {
      if (!!v === external) return;
      external = !!v;
      overlay.classList.toggle('ng-ext', external);
      if (api.state !== 'driving' && api.state !== 'intro') { overlay.style.pointerEvents = external ? 'none' : 'auto'; redraw(); syncView(); }
    } });

    // ---------- gamepad ----------
    let pad = null;                 // snapshot del frame actual
    let padKey = '';                // index + id del pad elegido
    let cal = null;
    let firstRaw = [], moved = [], prevBtn = [], edge = [];
    let anyEdge = -1;               // primer botón recién apretado en este frame (los de la palanca no cuentan)
    let rawEdge = -1;               // lo mismo, contándolos
    let lever = [];                 // lever[i] = el botón i es una posición de la palanca: no dispara nada más
    const hKnown = () => (pad && H_WHEEL.test(pad.id) && pad.buttons.length > 18 ? H_KNOWN : null);

    // Botones reservados. Sin palanca calibrada se reservan igual los del mapa conocido, salvo los que ya tengan otro uso.
    function refreshLever() {
      lever = [];
      const mine = cal && cal.h, h = mine || hKnown() || [];
      for (const b of h) {
        if (b < 0) continue;
        const used = (cal && BUTTON_KEYS.some((k) => cal[k] === b)) || settings.nextCarBtn === b;
        if (mine || !used) lever[b] = true;
      }
      api.hasShifter = !!(pad && cal && cal.h);
      api.hasClutch = !!(pad && cal && cal.clu && cal.clu.a < pad.axes.length);
      api.shifterSeen = false;
    }

    function choosePad() {
      let list = null;
      try { list = navigator.getGamepads ? navigator.getGamepads() : null; } catch { list = null; }
      if (!list) return null;
      let best = null, bestScore = 0;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (!p || p.connected === false) continue;
        const score = STRONG_WHEEL.test(p.id) ? 3 : WEAK_WHEEL.test(p.id) ? 2 : 1;
        if (score > bestScore) { best = p; bestScore = score; }
      }
      return best;
    }

    function readPad() {
      const p = choosePad();
      const key = p ? p.index + '|' + p.id : '';
      anyEdge = rawEdge = -1;
      if (key !== padKey) {
        const had = padKey !== '';
        padKey = key;
        pad = p;
        cal = null;
        firstRaw = p ? Array.from(p.axes) : [];
        moved = firstRaw.map(() => false);
        prevBtn = p ? Array.from(p.buttons, btnDown) : [];
        edge = prevBtn.map(() => false);
        if (p) {
          const c = store.get(CAL_PREFIX + p.id);
          if (validCal(c)) { cal = extrasOf(c); out.source = 'wheel'; }
        } else if (had) {
          out.source = 'keys';
        }
        refreshLever();
        introPad = prevBtn.some((d, i) => d && !lever[i]);       // el navegador muestra el volante recién con el primer botón
        out.connected = !!p;
        hand = p ? 'wheel' : 'keys';
        disarm();
        if (had && api.state === 'driving') pauseGame();
        if (wiz && !wiz.done) restartWizard();
        else refreshStatus();
        return;
      }
      pad = p;
      if (!p) return;
      for (let i = 0; i < p.axes.length; i++) {
        if (!moved[i] && Math.abs(p.axes[i] - firstRaw[i]) > 0.001) moved[i] = true;
      }
      for (let i = 0; i < p.buttons.length; i++) {
        const d = btnDown(p.buttons[i]);
        const fresh = d && !prevBtn[i];
        if (fresh && rawEdge < 0) rawEdge = i;
        edge[i] = fresh && !lever[i];
        if (edge[i] && anyEdge < 0) anyEdge = i;
        prevBtn[i] = d;
      }
    }

    function pedal(c) {
      if (!moved[c.a]) return 0;
      const t = (pad.axes[c.a] - c.rest) / (c.full - c.rest);
      return clamp((t - 0.02) / 0.96, 0, 1) || 0;
    }

    // ---------- teclado ----------
    const held = new Set();
    let kSteer = 0, kThr = 0, kBrk = 0;
    let qUp = false, qDown = false, qReset = false, qCam = false, qPause = false;
    let lastT = performance.now();

    const K_LEFT = ['ArrowLeft', 'KeyA'], K_RIGHT = ['ArrowRight', 'KeyD'];
    const K_THR = ['ArrowUp', 'KeyW'], K_BRK = ['ArrowDown', 'KeyS'];
    const DRIVE_KEYS = new Set([...K_LEFT, ...K_RIGHT, ...K_THR, ...K_BRK, 'KeyV']);      // V = embrague
    const down = (list) => held.has(list[0]) || held.has(list[1]);
    const clearQueued = () => { qUp = qDown = qReset = qCam = false; };

    const stale = new Set();        // teclas que vienen apretadas desde la entrada: su repetición no cuenta en el menú
    function onKeyDown(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const code = e.code;
      if (api.state === 'intro') {
        stale.add(code);
        if (DRIVE_KEYS.has(code) || code === 'Space' || code === 'Enter' || code === 'Tab') e.preventDefault();
        return;
      }
      if (e.repeat && stale.has(code)) { e.preventDefault(); return; }
      if (api.state === 'driving') {
        if (DRIVE_KEYS.has(code) && isH(settings.body)) { e.preventDefault(); return; }      // de palanca: el teclado no maneja
        if (DRIVE_KEYS.has(code)) { held.add(code); out.source = 'keys'; e.preventDefault(); return; }
        const once = !e.repeat;
        if (code === 'KeyE' || code === 'KeyX' || code === 'PageUp') { if (once) qUp = true; }
        else if (code === 'KeyQ' || code === 'KeyZ' || code === 'PageDown') { if (once) qDown = true; }
        else if (code === 'KeyR') { if (once) qReset = true; }
        else if (code === 'KeyC') { if (once) qCam = true; }
        else if (code === 'KeyB') { if (once) nextCar(); }
        else if (code in K_QUICK) { if (once) quickKey = quickTap = K_QUICK[code]; }
        else if (code === 'Escape' || code === 'KeyP') { if (once) pauseGame(); }
        else if (code !== 'Space' && code !== 'Enter') return;
        e.preventDefault();
        return;
      }
      const isEnter = code === 'Enter' || code === 'NumpadEnter' || code === 'Space';
      if (e.repeat && (isEnter || code === 'Escape' || code === 'KeyP')) { e.preventDefault(); return; }
      const dir = K_THR.includes(code) ? UP : K_BRK.includes(code) ? DOWN
        : K_LEFT.includes(code) ? LEFT : K_RIGHT.includes(code) ? RIGHT : -1;

      if (api.state === 'calibrating') {
        if (code === 'Escape') { e.preventDefault(); cancelWizard(); return; }
        if (isEnter) {
          e.preventDefault();
          setHand('keys');
          pressButton();
          return;
        }
        if (dir >= 0) { e.preventDefault(); setHand('keys'); moveButton(dir === UP || dir === LEFT ? -1 : 1); }
        return;
      }

      if (code === 'KeyB') { e.preventDefault(); if (!e.repeat) { setHand('keys'); nextCar(); } return; }
      if (dir < 0 && !isEnter && code !== 'Escape' && code !== 'KeyP' && code !== 'Tab' && code !== 'Home') return;
      if (code === 'KeyP' && api.state !== 'paused') return;
      e.preventDefault();
      setHand('keys');
      if (capture.on && (isEnter || code === 'Escape')) { endCapture(); uiEvent('back'); }      // dejar de esperar el botón
      else if (dir >= 0) nav(dir);
      else if (code === 'Tab') nav(e.shiftKey ? UP : DOWN);
      else if (isEnter) go('keys');
      else if (code === 'Home') toTop();
      else if (api.state === 'paused') resumeRace();      // Esc / P
      else toTop();                                         // Esc en el menú: al principio
    }

    // calibración: botones (con o sin DOM). bi = el elegido
    function selectButton(b) {
      const i = btns.indexOf(b);
      if (i < 0) return;
      const was = bi;
      bi = i;
      if (b.el && document.activeElement !== b.el) focus(b.el);
      if (was !== i) hints();
    }
    function moveButton(dir) {
      for (let k = 1, n = btns.length; k <= n; k++) {
        const b = btns[(bi + dir * k + n * k) % n];
        if (!b.off) { if (b !== btns[bi]) uiEvent('move'); selectButton(b); return; }
      }
    }
    function runButton(b) {
      if (b.id !== 'back' && b.id !== 'cancel' && b.id !== 'exit') uiEvent('select');      // esos avisan solos: 'back'
      b.fn();
    }
    function pressButton() { const b = btns[bi]; if (b && !b.off) runButton(b); }

    // ---------- estados ----------
    function setState(s) {
      api.state = s;
      held.clear();
      clearQueued();
      disarm();
      closeQuick();
      if (s === 'driving' || s === 'intro') {
        if (document.activeElement && overlay.contains(document.activeElement)) document.activeElement.blur();
        overlay.style.display = 'none';
        overlay.style.pointerEvents = 'none';
        api.view = null;
      } else {
        overlay.style.display = 'block';
        overlay.style.pointerEvents = external ? 'none' : 'auto';
      }
    }

    function startDriving() {
      if (blocked()) { denied(); return; }
      if (isH(settings.body)) out.source = 'wheel';      // aunque se haya arrancado con Enter
      wiz = null;
      qPause = false;
      kThr = kBrk = 0;
      setState('driving');
      clearScreen();
      api.menuFocus = '';
      if (api.onStart) api.onStart();
    }

    function pauseGame() {
      qPause = true;
      kSteer = kThr = kBrk = 0;
      setState('paused');
      showPaused();
      if (api.onPause) api.onPause();
      uiEvent('open');
    }

    // Sin calibrar, arrancar pasa primero por la calibración. Si la cancelaste, con teclado se puede correr igual.
    let calDeclined = false;
    function pressStart(src) {
      if (pad && !cal && !(calDeclined && src === 'keys')) startWizard('menu');
      else startDriving();
    }

    // Volver al menú por código (el regreso al garage). No llama a onMenu: del auto se ocupa quien llama.
    // Lo que venga apretado no cuenta hasta soltarlo: pedales, volante (disarm) y repetición de teclas (stale).
    api.toMenu = () => {
      if (api.state !== 'driving' && api.state !== 'paused') return false;
      held.forEach((k) => stale.add(k));
      qPause = false;
      kSteer = kThr = kBrk = kClu = 0;
      out.throttle = out.brake = out.clutch = 0;
      out.shiftUp = out.shiftDown = out.reset = out.camera = out.pause = false;
      setState('menu');
      showMenu();
      syncView();
      return true;
    };
    function backToMenu() {
      setState('menu');
      showMenu();
      if (api.onMenu) api.onMenu();
    }

    // ---------- DOM ----------
    const styleEl = document.createElement('style');
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
    overlay.classList.add('ng-ov');
    document.body.insertAdjacentHTML('beforeend', SIGNAL);

    let ui = {};
    let wiz = null;
    let items = [], fi = 0;         // lista del menú y foco
    let btns = [], bi = 0;          // botones de la calibración y el elegido
    let hintText = '';              // la leyenda de controles, en un renglón (para view)
    let hand = 'keys';              // con qué se tocó el menú por última vez: 'wheel' | 'keys'
    let gestured = false;
    const capture = { on: false, msg: '', until: 0 };      // esperando el botón de "next car"

    function el(tag, cls, text, parent) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      if (parent) parent.appendChild(n);
      return n;
    }
    // Texto de píxeles (NG.PIX): s = píxeles de la grilla por celda; small = la angosta; wrap = ancho máximo en píxeles
    // de la grilla. Sin fuente.js cae en una tipografía del sistema.
    let P = 2;
    function put(n, text, s, small, wrap, opts) {
      if (n._t === text) return n;
      n._t = text;
      const F = NG.PIX && (small ? NG.PIX.small : NG.PIX);
      if (!F) {
        n.textContent = text;
        n.style.fontSize = P * s * (small ? 8 : 9) + 'px';
        n.style.whiteSpace = wrap ? 'normal' : 'pre';
        return n;
      }
      let lines = [text];
      if (wrap) {
        lines = [];
        for (const w of text.split(' ')) {
          const k = lines.length - 1, join = k < 0 ? w : lines[k] + ' ' + w;
          if (k >= 0 && F.measure(join, s) <= wrap) lines[k] = join; else lines.push(w);
        }
      }
      n.innerHTML = lines.map((l) => F.toSVG(l, P * s, 'currentColor', opts)).join('');
      return n;
    }
    // Puntas en escalera: las placas se inclinan un píxel cada tres, como la letra. Las muy altas, solo las esquinas.
    function cut(root) {
      const L = Array.from(root.querySelectorAll('.ng-cut')), H = L.map((n) => n.offsetHeight);
      L.forEach((n, i) => {
        const h = Math.round(H[i] / P), k = h > 30 ? 5 : Math.max(0, Math.ceil(h / 3) - 1), a = [], b = [];
        for (let j = 0; j <= k; j++) {                     // izquierda: el escalón más ancho arriba; derecha, abajo
          const y0 = (j * 3) * P + 'px', y1 = (j === k ? 0 : (j + 1) * 3) * P, x = (k - j) * P + 'px';
          const end = j === k ? '100%' : y1 + 'px';
          a.unshift(x + ' ' + end, x + ' ' + y0);
          const e = j === k ? '0' : 'calc(100% - ' + y1 + 'px)', f = 'calc(100% - ' + (k - j) * P + 'px)';
          b.unshift(f + ' ' + e, f + ' calc(100% - ' + y0 + ')');
        }
        n.style.clipPath = 'polygon(' + b.concat(a).join(',') + ')';
      });
    }
    function button(parent, id, label, fn) {       // parent null = sin DOM (external)
      const b = { id, label, fn, off: false, el: null };
      btns.push(b);
      if (parent) {
        b.el = put(el('button', 'ng-cut', null, parent), label, 1);
        b.el.type = 'button';
        b.el.addEventListener('click', () => runButton(b));
        b.el.addEventListener('focus', () => selectButton(b));
      }
      return b;
    }
    function enable(b, on) { b.off = !on; if (b.el) b.el.disabled = !on; }
    function clearScreen() {
      overlay.textContent = '';
      ui = {};
      items = [];
      btns = [];
      bi = 0;
      capture.on = false;
    }
    const focus = (b) => b.focus({ preventScroll: true });

    function changed() {
      store.set(SETTINGS_KEY, settings);
      if (api.onChange) api.onChange(settings);
    }

    // carrocerías y filtros los define render.js; si lo guardado ya no existe, cae en el default
    function checkLists() {
      const b = NG.BODIES, f = NG.FILTERS, s = NG.AUDIO_FILTERS;
      if (Array.isArray(s) && s.length && !s.some((x) => x.id === settings.audioFilter)) {
        settings.audioFilter = (s.find((x) => x.id === DEFAULTS.audioFilter) || s[0]).id;
      }
      if (!Array.isArray(b) || !b.length) delete settings.body;
      else if (!b.some((x) => x.id === settings.body)) settings.body = b[0].id;
      if (Array.isArray(f) && f.length && !f.some((x) => x.id === settings.filter)) {
        settings.filter = (f.find((x) => x.id === DEFAULTS.filter) || f[0]).id;
      }
    }

    // ---------- lista ----------
    const pick = (sec, id, label, options, note) => ({ sec, id, label, options, note });
    const slide = (sec, id, label, min, max, step, scale, unit) => ({ sec, id, label, min, max, step, scale, unit });

    const nameOf = (x) => x.name || x.nombre || x.id;
    // si render.js no trae filtros, los de siempre
    const FILTERS = [{ id: 'limpio', name: 'Clean' }, { id: 'casco', name: 'Helmet' }, { id: 'retro', name: "Broadcast '89" }, { id: 'fosforo', name: 'Phosphor' }];

    // NG.GEARBOXES[id del auto] = { type: 'auto' | 'seq' | 'h', gears } (physics.js)
    const BOX = { auto: 'Automatic', seq: 'Sequential', h: 'H-pattern' };
    const boxOf = () => (NG.GEARBOXES && NG.GEARBOXES[settings.body]) || null;
    function boxText() { const g = boxOf(); return g ? (BOX[g.type] || g.type) + (g.gears ? ' · ' + g.gears : '') : '-'; }
    // Un auto de palanca se maneja con palanca y embrague, o no se maneja: ni levas ni teclado en su lugar.
    // Se lo puede elegir y mirar igual en el menú. (La palanca en punto muerto vale: shifterSeen no bloquea.)
    const isH = (id) => !!(NG.GEARBOXES && NG.GEARBOXES[id] && NG.GEARBOXES[id].type === 'h');
    api.canDrive = (id) => !isH(id) || (api.hasShifter && api.hasClutch && !(api.state === 'driving' && out.source !== 'wheel'));
    const blocked = () => !api.canDrive(settings.body);
    function needs() {               // qué falta para manejar el auto elegido, o ''
      return !blocked() ? '' : 'needs ' + (api.hasShifter ? 'clutch' : api.hasClutch ? 'shifter' : 'shifter and clutch');
    }
    const needsText = () => (blocked() ? 'H-pattern car · ' + needs() : '');
    // Intento de arrancar uno bloqueado: con el volante a mano, lleva a SHIFTER & CLUTCH
    function denied() {
      const i = items.findIndex((it) => it.id === 'extras');
      if (pad && i >= 0 && i !== fi) { setFocus(i); uiEvent('move'); } else uiEvent('back');
    }
    function resumeRace() {          // Esc, P o el botón de pausa
      if (blocked()) { denied(); return; }
      uiEvent('back');
      startDriving();
    }
    const extrasText = () => (api.hasShifter ? (api.hasClutch ? 'Set' : 'Shifter only') : api.hasClutch ? 'Clutch only' : 'Not set');

    function settingItems() {       // las listas se leen cada vez: carrocerías y filtros nuevos aparecen solos
      checkLists();
      const L = [];
      const bodies = NG.BODIES, filters = NG.FILTERS || FILTERS;
      if (Array.isArray(bodies) && bodies.length) {
        L.push(pick('car', 'body', 'Body', bodies.map((b) => [nameOf(b), b.id]),
          () => needs() || ((bodies.find((b) => b.id === settings.body) || {}).clase === 'lmp' ? 'LMP class' : 'Formula class')));
        // la caja es del auto: se muestra, no se elige (el foco la saltea)
        if (NG.GEARBOXES) L.push({ sec: 'car', id: 'gearbox', label: 'Gearbox', info: true, text: boxText });
      }
      L.push(pick('rivals', 'rivals', 'Level', [['Easy', 0.78], ['Normal', 0.86], ['Hard', 0.94], ['Fierce', 1.02], ['Brutal', 1.1], ['Impossible', 1.16]]));
      L.push(pick('rivals', 'density', 'Count', [['None', 0], ['Few', 8], ['Some', 16], ['Normal', 24], ['Many', 36], ['Swarm', 48]]));
      if (Array.isArray(filters) && filters.length) {
        L.push(pick('image', 'filter', 'Filter', filters.map((x) => [nameOf(x), x.id])));
        L.push(pick('image', 'speedFx', 'Speed FX', [['Off', false], ['On', true]]));
      }
      L.push(slide('image', 'fov', 'Field of view', 40, 90, 1, 1, '°'));
      L.push(slide('sound', 'volume', 'Volume', 0, 100, 5, 100, ' %'));
      L.push(slide('sound', 'music', 'Music', 0, 100, 5, 100, ' %'));
      const sounds = NG.AUDIO_FILTERS;
      if (Array.isArray(sounds) && sounds.length) L.push(pick('sound', 'audioFilter', 'Mode', sounds.map((x) => [nameOf(x), x.id])));
      L.push(slide('wheel', 'ffbGain', 'Force', 0, 100, 5, 100, ' %'));
      L.push(pick('wheel', 'ffbInvert', 'Invert force', [['Off', false], ['On', true]], () => 'only if it pulls the wrong way'));
      L.push(pick('wheel', 'rangeDeg', 'Rotation', [['360°', 360], ['540°', 540], ['900°', 900]], () => 'lock to lock'));
      L.push({ sec: 'wheel', id: 'nextCar', label: 'Next car button', verb: 'assign', run: startCapture, text: captureText,
        note: () => (capture.on ? 'same button again to clear it' : 'switch cars on the fly, or key B') });
      L.push({ sec: 'wheel', id: 'calibrate', label: 'Calibrate', verb: 'calibrate', run: () => startWizard(api.state),
        note: () => (pad ? 'about twenty seconds' : 'first, press a wheel button') });
      L.push({ sec: 'wheel', id: 'extras', label: 'Shifter & clutch', verb: 'calibrate', text: extrasText,
        run: () => startWizard(api.state, !!cal), note: () => (cal ? 'the rest of the calibration stays' : 'the wheel comes first') });
      return L;
    }

    function buildScreen(title, list, focusId) {
      clearScreen();
      items = list;
      if (external) {
        fi = Math.max(0, items.findIndex((it) => it.id === focusId));
        place();
        hints();
        return;
      }
      setUnit();
      const p = ui.pkg = el('div', 'ng-pkg', null, overlay);
      // placa de título: el nombre y su estela de tres franjas
      const card = el('div', 'ng-card', null, p);
      const h1 = put(el('h1', 'ng-title', null, card), title, 4, false, 0, { bold: true, shadow: '#3a2413' });
      h1.style.textTransform = 'none';
      const wake = el('div', 'ng-wake', null, card);
      for (let i = 0; i < 3; i++) el('i', 'ng-cut', null, wake);
      const strip = el('div', 'ng-strip ng-cut', null, p), info = el('div', null, null, strip);
      ui.caption = el('b', null, null, info);
      ui.captionText = api.state === 'paused' ? 'Race paused' : 'Onboard camera';
      ui.status = el('span', null, null, info);
      ui.snd = put(el('div', 'ng-snd' + (gestured ? ' off' : ''), null, strip), SOUND_NOTICE, 1, true);
      // torre: fondos, barra de foco y textos, en ese orden
      ui.list = el('div', 'ng-list', null, p);
      ui.list.tabIndex = -1;
      ui.list.setAttribute('role', 'listbox');
      ui.list.setAttribute('aria-label', title);
      for (const it of items) it.bg = cells('ng-bg', !it.run || it.text, ' ng-cut');
      ui.hi = cells('ng-hi', true, ' ng-cut');
      items.forEach((it, i) => buildItem(it, i));
      ui.low = el('div', 'ng-low', null, p);
      ui.foot = el('div', 'ng-foot', null, p);
      ui.hints = el('div', 'ng-hints ng-cut', null, ui.foot);
      fi = Math.max(0, items.findIndex((it) => it.id === focusId));
      lower(false);
      refreshStatus();
      overlay.classList.add('ng-still');      // la barra nace en su lugar; las transiciones son solo para moverse
      layout();
      void overlay.offsetWidth;
      overlay.classList.remove('ng-still');
      focus(ui.list);
    }

    // en la torre no se ve la sección: estos llevan un nombre que se entiende solo
    const TOWER = { audioFilter: 'Sound mode', rivals: 'Rival level', density: 'Rival count', ffbGain: 'Wheel force', rangeDeg: 'Wheel rotation',
      calibrate: 'Calibrate wheel' };

    // renglón de tres celdas: número, nombre y (si es un ajuste) valor
    function cells(cls, val, plate) {
      const r = el('div', cls, null, ui.list), c = plate || '';
      el('div', 'ng-c1' + c, null, r);
      el('div', 'ng-c2' + c, null, r);
      if (val) el('div', 'ng-c3' + c, null, r);
      return r;
    }

    function buildItem(it, i) {
      const row = it.row = cells('ng-item', !it.run || it.text);
      row.id = 'ng-' + it.id;
      row.setAttribute('role', 'option');
      put(row.children[0], String(i + 1).padStart(2, '0'), 1, true);
      put(row.children[1], TOWER[it.id] || it.label, 1);
      if (!it.run || it.text) it.val = put(el('div', null, null, row.children[2]), valueText(it), 1);
      row.addEventListener('click', () => {
        setHand('keys');
        if (it.info) return;
        const was = fi === i;
        setFocus(i);
        if (it.run) runItem(it, 'keys');
        else if (was) cycle(it);
        else uiEvent('move');
      });
    }

    // Zócalo: lo enfocado en grande, con todas sus opciones a la vista.
    function lower(wipe) {
      const it = items[fi], box = ui.low;
      if (!box) return;
      box.textContent = '';
      ui.lowVal = ui.lowFill = ui.lowOpts = ui.lowNote = null;
      // ajuste: el nombre va en la solapa y el valor en grande; acción: el nombre en grande
      const cap = el('div', 'ng-cap', null, box);
      put(el('div', 'ng-tag ng-cut', null, cap), it.sec || 'race', 1, true);
      if (!it.run) put(el('div', 'ng-cut', null, cap), it.label, 1);
      const line = el('div', 'ng-line ng-cut' + (it.run ? '' : ' set'), null, box), lab = el('div', 'ng-val', null, line);
      if (it.run) put(lab, it.label, 2); else ui.lowVal = lab;
      const sub = el('div', 'ng-sub ng-cut', null, box);
      if (it.options) {
        ui.lowOpts = it.options.map(([text, value]) => {
          const o = put(el('div', 'ng-opt', null, sub), text, 1, true);
          o.addEventListener('click', () => { setHand('keys'); setValue(it, value, 0); });
          return o;
        });
      } else if (it.scale) {
        const tr = el('div', 'ng-track', null, sub);
        ui.lowFill = el('i', null, null, el('div', 'ng-seg', null, tr));
        const at = (e) => {
          const r = tr.getBoundingClientRect();
          const u = clamp((e.clientX - r.left) / r.width, 0, 1) * (it.max - it.min) + it.min;
          setValue(it, clamp(Math.round(u / it.step) * it.step, it.min, it.max) / it.scale, 0);
        };
        let drag = false;
        tr.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          setHand('keys'); drag = true; at(e);
          try { tr.setPointerCapture(e.pointerId); } catch { /* puntero sintético */ }
        });
        tr.addEventListener('pointermove', (e) => { if (drag) at(e); });
        tr.addEventListener('pointerup', () => { drag = false; });
        tr.addEventListener('pointercancel', () => { drag = false; });
      }
      if (it.note) ui.lowNote = it.id === 'body' ? el('div', 'ng-note ng-cut', null, cap) : el('div', 'ng-note', null, sub);   // las carrocerías llenan su renglón
      syncLower();
      cut(box);
      if (wipe && lab.animate) {
        const o = { duration: 200, easing: 'cubic-bezier(.4,0,.2,1)' };
        const k = [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }];
        lab.animate(k, o);
        sub.animate(k, o);
      }
    }

    const optIndex = (it) => it.options.findIndex((o) => o[1] === settings[it.id]);
    function valueText(it) {
      if (it.text) return it.text();
      if (it.scale) return Math.round(settings[it.id] * it.scale) + it.unit;
      const o = it.options[optIndex(it)];
      return o ? o[0] : '';
    }
    function syncLower() {
      const it = items[fi];
      if (ui.lowVal) { const t = valueText(it); put(ui.lowVal, t, t.length > 15 ? 1 : 2); }
      if (ui.lowOpts) {
        const n = optIndex(it), w = it.options.map((o) => (NG.PIX ? NG.PIX.small.measure(o[0], 1) : o[0].length * 6) + 4);
        // si no entran todas, las que quepan alrededor de la elegida
        let a = Math.max(0, n), b = a, sum = w[a];
        for (let more = true; more;) {
          more = false;
          if (b + 1 < w.length && sum + w[b + 1] <= 242) { sum += w[++b]; more = true; }
          if (a > 0 && sum + w[a - 1] <= 242) { sum += w[--a]; more = true; }
        }
        ui.lowOpts.forEach((o, i) => { o.classList.toggle('on', i === n); o.style.display = i < a || i > b ? 'none' : ''; });
      }
      if (ui.lowFill) ui.lowFill.style.width = ((settings[it.id] * it.scale - it.min) / (it.max - it.min)) * 100 + '%';
      if (ui.lowNote) put(ui.lowNote, it.note(), 1, true);
    }

    // El píxel de la grilla (P): 2 px de pantalla a 1280×720 y de ahí para arriba, siempre en píxeles físicos enteros.
    // El paquete mide 264 × 360 de esos píxeles: entra en el 42 % izquierdo.
    function setUnit() {
      const H = overlay.clientHeight || innerHeight, W = overlay.clientWidth || innerWidth, dpr = window.devicePixelRatio || 1;
      P = Math.max(1, Math.floor(Math.min(H / 360, W / 640) * dpr + 0.001)) / dpr;
      overlay.style.setProperty('--p', P + 'px');
      overlay.style.setProperty('--hair', Math.max(1, Math.round(P * dpr * 0.25)) / dpr + 'px');
      return P;
    }
    function resized() {
      const was = P;
      if (setUnit() === was) layout(); else if (!external) redraw();
    }
    function redraw() {
      if (api.state === 'menu') showMenu(api.menuFocus);
      else if (api.state === 'paused') showPaused(api.menuFocus);
      else if (wiz && wiz.done) showDone();
      else if (wiz) showStep();
    }
    function layout() {             // en píxeles de la grilla
      if (!items.length || !ui.pkg) return;
      const H = Math.floor((overlay.clientHeight || innerHeight) / P), foot = 8 + Math.round(ui.foot.offsetHeight / P) + 4;
      ui.low.style.bottom = foot * P + 'px';
      const n = items.length, groups = items.filter((it, i) => i && it.sec !== items[i - 1].sec).length;
      const room = H - 61 - foot - Math.round(ui.low.offsetHeight / P) - 3;
      const gap = room >= n * 14 + groups * 2 ? 2 : 1;
      const pitch = clamp(Math.floor((room - groups * gap) / n), 13, 17), h = pitch - 1;      // menos de 13 corta las letras: ahí la lista se desplaza
      ui.list.style.setProperty('--top', Math.max(0, Math.floor((h - 9) / 2) - 3) * P + 'px');
      let y = 0;
      items.forEach((it, i) => {
        if (i && it.sec !== items[i - 1].sec) y += gap;
        it.y = y * P;
        for (const r of [it.bg, it.row]) { r.style.height = h * P + 'px'; r.style.top = it.y + 'px'; }
        y += pitch;
      });
      ui.list.style.height = Math.min(y, room) * P + 'px';
      ui.hi.style.height = h * P + 'px';
      cut(ui.pkg);
      place();
    }
    function place() {              // la barra de foco va hasta el renglón
      const f = items[fi];
      api.menuFocus = f.id;
      if (!ui.hi) return;
      ui.hi.style.transform = 'translateY(' + f.y + 'px)';
      ui.list.scrollTop = f.y - ui.list.clientHeight / 2;      // si no entran todas, la enfocada queda al medio
      ui.hi.classList.toggle('wide', !!f.run && !f.text);
      for (const it of items) {
        it.row.classList.toggle('on', it === f);
        it.row.setAttribute('aria-selected', String(it === f));
      }
      ui.list.setAttribute('aria-activedescendant', 'ng-' + f.id);
    }

    function markShut() { for (const it of items) if (it.row) it.row.classList.toggle('off', shut(it)); }

    // el valor nuevo entra rodando, como un número de cronometraje
    function roll(n, dir) {
      if (n && n.animate) n.animate([{ transform: 'translateY(' + dir * 110 + '%)' }, { transform: 'none' }],
        { duration: 160, easing: 'cubic-bezier(.2,.7,.2,1)' });
    }

    function setFocus(i) {
      i = clamp(i, 0, items.length - 1);
      if (i === fi) return;
      endCapture();
      fi = i;
      dial.armed = false;           // lo que venías girando no sigue de largo en el ítem nuevo
      dial.mode = 0;
      place();
      lower(true);
      hints();
    }

    function setValue(it, v, dir) {
      if (settings[it.id] === v) return;
      const at = (x) => (it.options ? it.options.findIndex((o) => o[1] === x) : x);
      uiEvent('change', dir || (at(v) > at(settings[it.id]) ? 1 : -1));
      settings[it.id] = v;
      if (it.val) put(it.val, valueText(it), 1);
      for (const x of items) if (x.info && x.val) put(x.val, x.text(), 1);      // la caja cambia con el auto
      if (it.id === 'body' && items.length) { markShut(); hints(); }
      if (it === items[fi]) syncLower();
      if (dir && it.options) { roll(it.val, dir); roll(ui.lowVal, dir); }
      changed();
    }

    function stepValue(it, dir) {      // el valor a un paso; en los extremos, el mismo
      if (it.options) return it.options[clamp(optIndex(it) + dir, 0, it.options.length - 1)][1];
      const u = Math.round(settings[it.id] * it.scale), s = it.step;
      return clamp(dir > 0 ? Math.floor(u / s) * s + s : Math.ceil(u / s) * s - s, it.min, it.max) / it.scale;
    }
    function adjust(dir, it = items[fi]) {
      if (it.options || it.scale) setValue(it, stepValue(it, dir), dir);
    }

    // ---------- selector rápido en carrera (cruceta, o I J K L) ----------
    // quick = null, o { label, value, prevLabel, nextLabel, prevValue, nextValue, a, moveT, moveDir, changeT, changeDir, index, count }
    // Las mismas filas de valor del menú, sin dar la vuelta (vecino null en los extremos). El primer toque solo lo muestra.
    const QUICK_IN = 0.12, QUICK_OUT = 0.7;       // s: aparece rápido, se va despacio
    const QUICK_NO = ['rangeDeg', 'ffbInvert'];   // en plena curva son peligrosos con un volante real: solo en el menú
    const K_QUICK = { KeyI: UP, KeyK: DOWN, KeyJ: LEFT, KeyL: RIGHT };
    const QV = { label: '', value: '', prevLabel: null, nextLabel: null, prevValue: null, nextValue: null, a: 0,
      moveT: 99, moveDir: 0, changeT: 99, changeDir: 0, index: 0, count: 0 };
    let quickRows = [], quickI = 0, quickId = '', quickRaw;      // quickId: la última usada
    let quickLin = 0, quickTill = 0, quickAct = -2, quickNext = Infinity;      // quickAct -2 = esperar a que suelten
    let quickKey = -1, quickTap = -1;             // tecla mantenida y toque pendiente (por si se suelta antes del cuadro)

    function closeQuick() {
      quickLin = QV.a = quickTill = 0; quickAct = -2; quickKey = quickTap = -1; quickNext = Infinity;
      api.quick = null;
    }
    function quickText() {          // textos: solo cuando cambia la fila o el valor
      const it = quickRows[quickI], name = (i) => (quickRows[i] ? upper(TOWER[quickRows[i].id] || quickRows[i].label) : null);
      const near = (dir) => {
        const v = stepValue(it, dir);
        if (v === settings[it.id]) return null;
        return shown(it, it.scale ? Math.round(v * it.scale) + it.unit : it.options[clamp(optIndex(it) + dir, 0, it.options.length - 1)][0]);
      };
      quickId = it.id;
      quickRaw = settings[it.id];
      QV.label = name(quickI); QV.prevLabel = name(quickI - 1); QV.nextLabel = name(quickI + 1);
      QV.value = shown(it, valueText(it)); QV.prevValue = near(-1); QV.nextValue = near(1);
      QV.index = quickI; QV.count = quickRows.length;
    }
    function quickDo(a) {
      if (a === UP || a === DOWN) {
        const dir = a === UP ? -1 : 1, i = clamp(quickI + dir, 0, quickRows.length - 1);
        if (i === quickI) return;
        quickI = i;
        quickText();
        QV.moveT = 0; QV.moveDir = dir; QV.changeT = 99; QV.changeDir = 0;
        uiEvent('move');
      } else {
        QV.changeDir = a === LEFT ? -1 : 1;
        adjust(QV.changeDir, quickRows[quickI]);
      }
    }
    function quickFrame(now, dt) {
      const hat = readHat();
      prevHat = hat;                  // que al pausar no cuente como recién apretada
      let act = hat >= 0 ? hat : quickKey;
      if (act < 0 && pad && pad.mapping === 'standard') {
        for (let i = 12; i <= 15; i++) if (prevBtn[i] && !(cal && BUTTON_KEYS.some((k) => cal[k] === i))) act = i - 12;
      }
      const tap = quickTap;
      quickTap = -1;
      const hit = tap >= 0 ? tap : act >= 0 && quickAct !== -2 && act !== quickAct ? act : -1;
      if (act < 0) quickAct = -1; else if (quickAct !== -2) quickAct = act;

      if (hit >= 0) {
        const seen = QV.a >= 0.5 && api.quick;          // yéndose pero todavía a la vista: el toque ya cuenta
        if (!seen) {
          quickRows = settingItems().filter((it) => !it.run && !it.info && !QUICK_NO.includes(it.id));
          if (!quickRows.length) return;
          for (const it of quickRows) if (it.id === 'body') it.options = it.options.filter((o) => api.canDrive(o[1]) || o[1] === settings.body);
          quickI = Math.max(0, quickRows.findIndex((it) => it.id === quickId));
          quickText();
          QV.moveT = QV.changeT = 99; QV.moveDir = QV.changeDir = 0;
          quickNext = Infinity;       // el toque que lo abre no repite
        } else {
          quickDo(hit);
          quickNext = now + REP_FIRST;
        }
      } else if (act >= 0 && quickLin > 0 && now >= quickNext) { quickNext = now + REP_NEXT; quickDo(act); }
      if (act < 0) quickNext = Infinity;

      const hide = (Number.isFinite(NG.QUICK_HIDE) ? NG.QUICK_HIDE : 3) * 1000;
      if (hit >= 0 || (act >= 0 && quickLin > 0)) quickTill = now + hide;
      if (!quickRows.length || (quickLin <= 0 && now >= quickTill)) { api.quick = null; return; }
      QV.moveT += dt; QV.changeT += dt;
      if (settings[quickId] !== quickRaw) {             // también si lo cambió otro (el botón de "next car")
        quickText();
        QV.changeT = 0;
        if (!QV.changeDir) QV.changeDir = 1;
      }
      quickLin = clamp(quickLin + (now < quickTill ? dt / QUICK_IN : -dt / QUICK_OUT), 0, 1);
      QV.a = quickLin * quickLin * (3 - 2 * quickLin);
      api.quick = quickLin > 0 ? QV : null;
    }
    function cycle(it) {            // botón o click: la opción siguiente, en ronda
      if (!it.options) return;
      const n = it.options.findIndex((o) => o[1] === settings[it.id]);
      setValue(it, it.options[(n + 1) % it.options.length][1], 1);
    }

    function nav(a) {
      const was = fi;
      if (a === UP || a === DOWN) {
        const d = a === UP ? -1 : 1;
        let i = fi + d;
        while (items[i] && items[i].info) i += d;      // las filas informativas se saltean
        if (items[i]) setFocus(i);
      } else adjust(a === LEFT ? -1 : 1);
      if (fi !== was) uiEvent('move');
    }
    function toTop() { if (fi > 0) uiEvent('back'); setFocus(0); }
    // START y RESUME de un auto bloqueado. Con un volante sin calibrar, START igual lleva a la calibración (que incluye la palanca).
    const shut = (it) => (it.id === 'resume' || (it.id === 'start' && (!pad || !!cal || calDeclined))) && blocked();
    function runItem(it, src) {
      if (shut(it)) { denied(); return; }
      uiEvent(it.id === 'menu' ? 'back' : 'select');
      it.run(src);
    }
    function go(src) {              // acelerador / Enter: acción enfocada; sobre un valor, arrancar o seguir
      const it = items[fi];
      runItem(it.run ? it : items[0], src);
    }

    // ---------- cambiar de auto en el lugar ----------
    function nextCar() {
      const L = NG.BODIES;
      if (!Array.isArray(L) || !L.length) return;
      let id = settings.body;
      for (let k = 1, n = L.findIndex((b) => b.id === id); k <= L.length; k++) {
        const next = L[(n + k) % L.length].id;
        if (api.state !== 'driving' || api.canDrive(next)) { id = next; break; }      // en carrera saltea los que no se pueden manejar
      }
      const it = items.find((x) => x.id === 'body');
      if (it) setValue(it, id, 1);
      else if (id !== settings.body) { settings.body = id; changed(); }
    }
    // un botón ya usado por la calibración (o la cruceta) no se puede asignar, y si coincide manda el otro
    const taken = (i) => (!!cal && BUTTON_KEYS.some((k) => cal[k] === i)) || btnAct(i) >= 0 || !!lever[i];
    const carEdge = () => settings.nextCarBtn >= 0 && edge[settings.nextCarBtn] === true && !taken(settings.nextCarBtn);

    function captureText() {
      return capture.on ? capture.msg : settings.nextCarBtn >= 0 ? 'Button ' + (settings.nextCarBtn + 1) : 'Not set';
    }
    function showCapture() {
      const it = items.find((x) => x.id === 'nextCar');
      if (it && it.val) put(it.val, captureText(), 1);
      if (items.length) syncLower();
      hints();
    }
    function startCapture() {
      capture.on = true; capture.msg = 'Press one'; capture.until = performance.now() + CAPTURE_MS;
      thrP.armed = brkP.armed = false;
      showCapture();
    }
    function endCapture() {
      if (!capture.on) return;
      capture.on = false;
      showCapture();
    }
    function captureFrame(now, wheel, wBrk) {
      if (pad && anyEdge >= 0) {
        const i = anyEdge;
        if (taken(i)) { capture.msg = 'In use'; capture.until = now + CAPTURE_MS; showCapture(); return; }
        settings.nextCarBtn = i === settings.nextCarBtn ? -1 : i;      // el mismo de nuevo: lo borra
        endCapture();
        changed();
        uiEvent('select');
      } else if (wheel && press(brkP, wBrk, now)) { endCapture(); uiEvent('back'); }
      else if (now > capture.until) endCapture();
    }

    // ---------- textos al pie ----------
    function setHand(h) {
      if (hand === h) return;
      hand = h;
      hints();
      if (items.length) syncLower();
    }

    function hints() {
      const box = ui.hints;
      if (box) box.textContent = '';
      ui.dot = null;
      hintText = '';
      const say = (k, t, wide) => {
        if (k) hintText += (hintText ? ' · ' : '') + upper(k + ' ' + t);
        if (!box) return null;
        const s = el('span', wide ? 'ng-wide' : null, null, box);
        if (k) { put(el('b', null, null, s), k, 1, true); put(el('div', null, null, s), t, 1, true); }
        return s;
      };
      const wheel = hand === 'wheel' && pad;
      if (api.state === 'calibrating') {
        if (wiz.done) {
          const what = external && btns[bi] ? btns[bi].label : 'select';      // sin botones a la vista, la leyenda dice cuál está elegido
          if (wheel) { say('paddles', 'move'); say('any other button', what); say('pedals', 'test only', true); }
          else { say('← →', 'move'); say('enter', what); say('esc', 'back'); }
          return;
        }
        const s = wiz.steps[wiz.step];
        if (external && s.id === 'rest') say('any button or enter', 'done');
        if (s.optional) say('throttle', 'skip');
        if (canBack()) say('brake', 'back');
        if (external && !wheel && wiz.step > 0 && btns[bi]) say('enter', btns[bi].label);
        say(s.gear === undefined ? 'hold a button or esc' : 'hold a paddle or esc', 'cancel', true);
        return;
      }
      if (capture.on) {
        say('press', 'a wheel button', true);
        say(wheel && cal ? 'brake or esc' : 'esc', 'cancel', true);
        return;
      }
      if (!items.length) return;             // manejando o en la entrada no hay menú (el volante puede aparecer igual)
      const it = items[fi], isVal = !it.run;
      // auto bloqueado: el acelerador lleva a calibrar la palanca, o (sin volante) no hay nada que ofrecer
      const does = it.run ? it : items[0], verb = !shut(does) ? does.verb : pad ? 'shifter setup' : '';
      if (wheel && cal) {
        say('paddles', 'select');
        if (isVal) {
          const s = say(dial.lost ? 'center wheel' : 'turn wheel', 'to change');
          if (s) { ui.dot = el('i', null, null, el('span', 'ng-dial', null, s)); ui.dotX = NaN; ui.dotOn = false; }
        } else say('');
        say('throttle', verb);
        if (fi > 0) say('brake', 'back');
      } else if (wheel && api.state === 'menu') {
        say('any button', 'calibrate wheel', true);
        say('keyboard', 'arrows and enter', true);
      } else {
        say('↑ ↓', 'select');
        if (isVal) say('← →', 'change'); else say('');
        if (verb) say('enter', verb); else say('');
        if (api.state === 'paused') { if (!blocked()) say('esc', 'resume'); }
        else if (fi > 0) say('esc', 'back');
        if (external && api.state === 'paused') { say('R', 'reset'); say('C', 'camera'); say('B', 'next car'); say('E Q', 'gears'); }
      }
    }

    function statusText() {
      if (!pad) return 'no wheel · press a button';
      return padName(pad.id).replace('Logitech ', '').slice(0, 11) + (cal ? ' · calibrated' : ' · not calibrated');
    }
    function refreshStatus() {
      if (ui.status) {
        put(ui.status, statusText(), 1, true);
        put(ui.caption, ui.captionText, 1, true);
      }
      if (items.length) { markShut(); syncLower(); }
      hints();
    }

    function showMenu(focusId) {
      buildScreen('FFx4', [{ id: 'start', label: 'Start', verb: 'start', run: pressStart,
        note: () => needsText() || (pad && !cal && !(calDeclined && hand === 'keys') ? 'calibration first, twenty seconds'
          : hand === 'wheel' && pad ? 'press the throttle'
            : pad ? 'press enter' : 'enter, or press a wheel button') }].concat(settingItems()), focusId || 'start');
    }

    function showPaused(focusId) {
      const list = [{ id: 'resume', label: 'Resume', verb: 'resume', run: startDriving,
        note: () => needsText() || (hand === 'wheel' && pad ? 'the display warns of the next corner' : 'R reset, C camera, B next car, E Q gears') }].concat(settingItems());
      if (api.onMenu) list.push({ sec: 'session', id: 'menu', label: 'Main menu', verb: 'exit', run: backToMenu });
      buildScreen('FFx4', list, focusId || 'resume');   // la pausa se ve igual que el menú principal
    }

    // ---------- calibración ----------
    // extra = solo embrague y palanca, sobre la calibración que ya está
    function startWizard(origin, extra) {
      wiz = { origin, extra: !!extra, steps: [], step: 0, done: false, data: {}, snap: null, lever: -1, phase: 0, axis: -1, peak: 0,
        anchor: [], since: [], note: '', holdBtn: -1, holdT: 0 };
      setState('calibrating');
      api.menuFocus = wiz.extra ? 'extras' : 'calibrate';
      restartWizard();
    }
    function restartWizard() {
      if (wiz.extra && pad && !cal) wiz.extra = false;       // apareció otro volante, sin calibrar
      wiz.step = 0; wiz.snap = null; wiz.holdBtn = -1;
      wiz.steps = wiz.extra ? EXTRA.slice() : STEPS.concat(EXTRA);
      wiz.old = cal;
      wiz.data = wiz.extra && cal ? Object.assign({}, cal, { clu: -1 }) : {};
      showStep();
    }
    // freno = paso anterior, cuando el freno ya se conoce y el anterior no es de los ejes principales
    const canBack = () => (wiz.extra ? wiz.step > 0 : wiz.step >= 5);
    function cancelWizard() {
      uiEvent('back');
      const origin = wiz.origin;
      if (!wiz.done) calDeclined = true;
      const id = wiz.extra ? 'extras' : wiz.done || cal ? 'calibrate' : null;
      wiz = null;
      if (origin === 'paused') { setState('paused'); showPaused(id); }
      else { setState('menu'); showMenu(id); }
    }

    // ---------- modelo para el renderer ----------
    // view = { rev, screen: 'menu'|'pause'|'calib', title, subtitle, notice, rows, focus, hint, calib }
    //   rows: [{ id, section, label, value, kind: 'action'|'choice'|'slider', options: string[]|null, index, frac, disabled }]
    //         disabled = va atenuada (START / RESUME de un auto que no se puede manejar con lo que hay)
    //         (en 'calib', los botones del paso, todos 'action')
    //   calib: null | { step, total, text, detail, level (-1..1), canSkip }
    // El mismo objeto siempre; rev sube solo si cambió algo que se ve. Los textos ya vienen como se muestran.
    const upper = (s) => s.toLocaleUpperCase('en');
    const shown = (it, s) => (it.id === 'body' ? s : upper(s));      // los códigos de modelo van como vienen ("FFx4")
    const NOTICE = upper(SOUND_NOTICE);
    const V = { rev: 0, screen: '', title: '', subtitle: '', notice: '', rows: [], focus: 0, hint: '', calib: null };
    const VC = { step: 0, total: STEPS.length, text: '', detail: '', level: 0, canSkip: false };
    let vSrc = null, vRaw = [], vPad = null, vCal = null, vStatus = '';
    let vDirty = false;
    function put1(o, k, v) { if (o[k] !== v) { o[k] = v; vDirty = true; } }

    function viewRow(it) {
      const isAct = !!(it.run || it.fn || it.info);       // informativa: como una acción con valor, pero el foco no se para ahí
      return { id: it.id, section: upper(it.fn ? 'calibration' : it.sec || 'race'), label: upper(TOWER[it.id] || it.label), value: '',
        kind: isAct ? 'action' : it.options ? 'choice' : 'slider', options: it.options ? it.options.map((o) => shown(it, o[0])) : null, index: -1, frac: 0, disabled: false };
    }
    function syncView() {
      if (api.state === 'driving' || api.state === 'intro') { api.view = null; return; }
      const calib = api.state === 'calibrating', src = calib ? btns : items;
      vDirty = false;
      if (vPad !== padKey || vCal !== cal) { vPad = padKey; vCal = cal; vStatus = upper(statusText()); }
      put1(V, 'screen', calib ? 'calib' : api.state === 'paused' ? 'pause' : 'menu');
      put1(V, 'title', calib ? 'CALIBRATION' : 'FFx4');
      put1(V, 'subtitle', vStatus);
      put1(V, 'notice', (!calib && upper(needsText())) || (!gestured ? NOTICE : ''));      // lo que falta para manejar va primero
      if (src !== vSrc) {
        vSrc = src;
        V.rows = src.map(viewRow);
        vRaw = src.map(() => undefined);
        vDirty = true;
      }
      if (!calib) {
        for (let i = 0; i < items.length; i++) {
          put1(V.rows[i], 'disabled', shut(items[i]));
          const it = items[i], raw = it.text ? it.text() : it.run ? null : settings[it.id];
          if (raw === vRaw[i]) continue;
          vRaw[i] = raw;
          if (it.run && !it.text) continue;
          const r = V.rows[i];
          r.value = shown(it, valueText(it));
          if (it.text) { /* acción con texto: solo el valor */ }
          else if (it.options) r.index = optIndex(it);
          else r.frac = clamp((raw * it.scale - it.min) / (it.max - it.min), 0, 1);
          vDirty = true;
        }
      }
      put1(V, 'focus', calib ? bi : fi);
      put1(V, 'hint', hintText);
      put1(V, 'calib', calib ? VC : null);
      if (calib) {
        put1(VC, 'total', wiz.steps.length);
        put1(VC, 'step', Math.min(wiz.step + 1, wiz.steps.length));
        put1(VC, 'text', wizText);
        put1(VC, 'detail', wizNote || wizHint);
        put1(VC, 'level', Math.round(clamp(wizLevel, -1, 1) * 100) / 100);
        put1(VC, 'canSkip', !wiz.done && !!wiz.steps[wiz.step].optional);
      }
      if (vDirty) V.rev++;
      api.view = V;
    }

    // textos del asistente: van al DOM (si hay) y al modelo
    let wizText = '', wizHint = '', wizNote = '', wizLevel = 0;
    function wizSay(text, hint) {
      wizText = upper(text); wizHint = upper(hint);
      if (!ui.pkg) return;
      put(ui.title, text, 2, false, 238);
      put(ui.hint, hint, 1, true, 236);
      cut(ui.pkg);
    }

    function resetDetect() {
      wiz.phase = 0; wiz.axis = -1; wiz.peak = 0; wiz.note = '';
      wiz.anchor = pad ? Array.from(pad.axes) : [];
      wiz.since = wiz.anchor.map(() => performance.now());
    }

    function wizScreen(count, title) {
      const first = !overlay.querySelector('.ng-wiz');       // entra deslizando una vez; entre pasos cambia el texto
      clearScreen();
      setUnit();
      const pkg = ui.pkg = el('div', 'ng-pkg', null, overlay);
      const p = el('div', 'ng-wiz' + (first ? ' first' : ''), null, pkg);
      const head = el('div', 'ng-cap', null, p);
      put(el('div', 'ng-tag ng-cut', null, head), 'Calibration', 1, true);
      put(el('div', 'ng-cut', null, head), count, 1);
      ui.title = put(el('div', null, null, el('div', 'ng-big ng-cut', null, p)), title, 2, false, 238);
      const foot = el('div', 'ng-foot', null, pkg);
      if (!first) foot.style.animation = 'none';
      ui.hints = el('div', 'ng-hints ng-cut', null, foot);
      if (ui.title.animate) {
        ui.title.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 -2% -5% 0)' }],
          { duration: 260, easing: 'cubic-bezier(.4,0,.2,1)' });
      }
      return p;
    }
    function gauge(parent, scale) {          // vúmetro de época: segmentos y escala
      const g = el('div', 'ng-gauge ng-cut', null, parent);
      const fill = el('div', 'ng-fill', null, el('div', 'ng-bar', null, g));
      const sc = el('div', 'ng-scale', null, g);
      scale.forEach((t) => put(el('div', null, null, sc), t, 1, true));
      return { g, fill };
    }

    function showStep() {
      resetDetect();
      disarm();
      const s = wiz.steps[wiz.step];
      wiz.stepT = performance.now();
      if (s.id === 'clu' && pad) wiz.snap = Array.from(pad.axes);
      wizNote = ''; wizLevel = 0;
      let row = null;
      if (external) clearScreen();
      else {
        const p = wizScreen('step ' + (wiz.step + 1) + ' of ' + wiz.steps.length, s.title);
        ui.hint = el('div', 'ng-hint ng-cut', null, p);
        const m = gauge(p, ['-1', '0', '+1']);
        ui.fill = m.fill;
        ui.hold = el('div', 'ng-hold', null, el('div', 'ng-holdw', null, m.g));
        ui.read = el('div', 'ng-read', '', m.g);
        ui.note = el('div', 'ng-warn', '', m.g);
        row = el('div', 'ng-row', null, p);
      }
      let first = null;
      if (s.id === 'rest') {
        ui.ok = button(row, 'ok', 'Done', confirmRest);
        enable(ui.ok, !!pad);
        first = pad ? ui.ok : null;
      }
      if (s.optional) first = button(row, 'skip', 'Skip', skipStep);
      if (wiz.step > 0) {
        const retry = button(row, 'retry', 'Retry', () => { showStep(); });
        first = first || retry;
        button(row, 'back', 'Back', prevStep);
      }
      const cancel = button(row, 'cancel', 'Cancel', cancelWizard);
      wizSay(s.title, s.hint);
      selectButton(first || cancel);
      hints();
    }

    function skipStep() { wiz.data[wiz.steps[wiz.step].id] = -1; nextStep(); }
    function prevStep() { uiEvent('back'); wiz.step--; showStep(); }

    function confirmRest() {
      if (!wiz || wiz.done || wiz.step !== 0 || !pad) return;
      wiz.snap = Array.from(pad.axes);
      nextStep();
    }

    function nextStep() {
      uiEvent('select');             // paso confirmado (si vino de un botón, ya avisó y no se repite)
      const d = wiz.data, at = wiz.steps[wiz.step].id, base = wiz.steps.findIndex((s) => s.id === 'h1') + 1, map = hKnown();
      if (at === 'h1') wiz.steps = wiz.steps.slice(0, base).concat(d.h1 < 0 ? [] : [EXTRA[2]]);      // sin 1ª no hay palanca
      else if (at === 'h0') {        // 1ª y R como el mapa conocido: las demás se dan por sabidas
        d.map = map && d.h1 === map[1] && (d.h0 < 0 || d.h0 === map[0]) ? map : null;
        wiz.steps = wiz.steps.slice(0, base + 1).concat(d.map ? [] : GEARS);
      }
      wiz.step++;
      if (wiz.step < wiz.steps.length) { showStep(); return; }
      const c = { steer: d.steer, thr: d.thr, brk: d.brk };
      BUTTON_KEYS.forEach((k) => { c[k] = d[k] == null ? -1 : d[k]; });
      const h = d.h1 >= 0 ? d.map || [0, 1, 2, 3, 4, 5, 6].map((g) => (d['h' + g] >= 0 ? d['h' + g] : -1)) : null;
      const clu = d.clu && d.clu !== -1 ? d.clu : null;
      // en la calibración completa, saltear estos pasos deja lo que ya estaba
      c.clu = clu || (wiz.extra ? null : wiz.old && wiz.old.clu) || null;
      c.h = h || (wiz.extra ? null : wiz.old && wiz.old.h) || null;
      if (c.h && c.h.some((b) => b >= 0 && BUTTON_KEYS.some((k) => c[k] === b))) c.h = null;      // un botón no puede ser las dos cosas
      if (c.clu && [c.steer.a, c.thr.a, c.brk.a].includes(c.clu.a)) c.clu = null;
      cal = c;
      if (BUTTON_KEYS.some((k) => c[k] === settings.nextCarBtn && c[k] >= 0) || (c.h && settings.nextCarBtn >= 0 && c.h.includes(settings.nextCarBtn))) {
        settings.nextCarBtn = -1;
        changed();
      }
      refreshLever();
      out.source = 'wheel';
      hand = 'wheel';
      if (pad) store.set(CAL_PREFIX + pad.id, c);
      wiz.done = true;
      showDone();
    }

    function showDone() {
      disarm();
      wizNote = ''; wizLevel = 0;
      let row = null;
      if (external) clearScreen();
      else {
        const p = wizScreen('complete', 'Done');
        ui.hint = el('div', 'ng-hint ng-cut', null, p);
        const g = el('div', 'ng-gauge ng-cut', null, p);
        const meter = (label) => {
          const m = el('div', 'ng-meter', null, g);
          put(el('div', null, null, m), label, 1, true);
          const bar = el('div', 'ng-bar', null, m);
          return el('div', 'ng-fill', null, bar);
        };
        ui.mSteer = meter('Wheel');
        ui.mThr = meter('Throttle');
        ui.mBrk = meter('Brake');
        ui.mThr.style.left = ui.mBrk.style.left = '0';
        if (cal.clu) { ui.mClu = meter('Clutch'); ui.mClu.style.left = '0'; }
        row = el('div', 'ng-row', null, p);
      }
      const first = blocked() ? null : button(row, 'start', wiz.origin === 'paused' ? 'Resume' : 'Start', startDriving);
      button(row, 'repeat', 'Repeat', () => startWizard(wiz.origin, wiz.extra));
      const exit = button(row, 'exit', 'Back', cancelWizard);
      wiz.lever = -2;
      sayDone(undefined);
      selectButton(first || exit);
      hints();
    }

    function sayDone(g) {            // con palanca, el texto dice en qué marcha la ve
      if (g === wiz.lever) return;
      wiz.lever = g;
      wizSay('Done', (g === undefined ? '' : 'Shifter: ' + (g < 0 ? 'reverse' : g === 0 ? 'neutral' : 'gear ' + g) + '. ') +
        'Try the wheel and pedals. If something does not match, repeat.');
    }

    function setBar(fill, v) {         // v en -1..1, desde el centro
      const w = Math.abs(clamp(v, -1, 1)) * 50;
      fill.style.left = (v < 0 ? 50 - w : 50) + '%';
      fill.style.width = w + '%';
    }

    function wizardFrame(now) {
      const s = wiz.steps[wiz.step], isGear = s.gear !== undefined;
      const note = (t, bad) => {
        wizNote = bad ? upper(t) : '';           // al modelo van solo los avisos: tapan la indicación
        if (ui.note) { put(ui.note, t, 1, true); ui.note.classList.toggle('bad', !!bad); }
      };
      if (!pad) { note('No wheel detected. Press a wheel button.', true); return; }
      if (ui.ok && ui.ok.off) { enable(ui.ok, true); selectButton(ui.ok); }

      // botón mantenido = cancelar (solo si se apretó dentro del asistente)
      // en los pasos de la palanca, solo con un botón ya conocido: una marcha puesta queda apretada
      if (anyEdge >= 0 && (!isGear || BUTTON_KEYS.some((k) => wiz.data[k] === anyEdge))) { wiz.holdBtn = anyEdge; wiz.holdT = now; }
      else if (wiz.holdBtn >= 0) {
        if (!prevBtn[wiz.holdBtn]) wiz.holdBtn = -1;
        else if (now - wiz.holdT > CANCEL_MS) { cancelWizard(); return; }
      }

      if (s.id === 'rest') {
        note('Detected: ' + padName(pad.id));
        if (anyEdge >= 0) confirmRest();
        return;
      }
      // los pedales ya se conocen: acelerador = saltar, freno = atrás
      const isBtn = BUTTON_KEYS.includes(s.id);
      if ((isBtn && anyEdge < 0) || isGear || (s.id === 'clu' && wiz.phase === 0)) {
        if (s.optional && press(thrP, wizPedal(wiz.data.thr), now)) { skipStep(); return; }
        if (canBack() && press(brkP, wizPedal(wiz.data.brk), now)) { prevStep(); return; }
        if (isBtn) return;
      }
      if (isGear) {
        const map = hKnown(), want = map ? map[s.gear] : -1;
        let b = rawEdge;
        if (b < 0 && want >= 0 && prevBtn[want] && now - wiz.stepT > HOLD_MS) b = want;      // ya estaba puesta esa marcha
        if (b < 0) return;
        if (BUTTON_KEYS.some((k) => wiz.data[k] === b)) { note('That button is already in use. Use the shifter.', true); return; }
        for (let i = 0; i < wiz.step; i++) {                    // pasó de nuevo por una marcha ya aprendida
          if (wiz.steps[i].gear !== undefined && wiz.data[wiz.steps[i].id] === b) return;
        }
        wiz.data[s.id] = b;
        nextStep();
        return;
      }
      if (isBtn) {
        if (BUTTON_KEYS.slice(0, BUTTON_KEYS.indexOf(s.id)).some((k) => wiz.data[k] === anyEdge)) {
          note('That button is already in use. Try another.', true);
          return;
        }
        wiz.data[s.id] = anyEdge;
        nextStep();
        return;
      }

      const axes = pad.axes, snap = wiz.snap;
      const isSteer = s.id === 'steer';
      for (let i = 0; i < axes.length; i++) {       // cuánto hace que cada eje está quieto
        if (Math.abs(axes[i] - wiz.anchor[i]) > (isSteer ? 0.02 : 0.04)) { wiz.anchor[i] = axes[i]; wiz.since[i] = now; }
      }

      let a = wiz.axis;
      if (wiz.phase === 0) {
        let best = 0, second = 0;
        a = -1;
        for (let i = 0; i < axes.length; i++) {
          if (!isSteer && i === wiz.data.steer.a) continue;
          if (s.id === 'clu' && (i === wiz.data.thr.a || i === wiz.data.brk.a || i === 9)) continue;      // 9 = cruceta
          const d = Math.abs(axes[i] - snap[i]);
          if (isSteer && d > 0.9) continue;          // un salto así es un pedal, no un cuarto de vuelta
          if (d > best) { second = best; best = d; a = i; }
          else if (d > second) second = d;
        }
        if (best < 0.02) a = -1;
        const sure = a >= 0 && best > (isSteer ? 0.08 : 0.5) && best > second * 1.5;
        const still = sure ? now - wiz.since[a] : 0;
        if (ui.hold) ui.hold.style.width = Math.min(100, (still / HOLD_MS) * 100) + '%';
        if (still >= HOLD_MS) {
          if (isSteer) {
            const c = Math.abs(snap[a]) < 0.05 ? snap[a] : 0;
            wiz.data.steer = { a, c, s: axes[a] < snap[a] ? 1 : -1 };   // izquierda tiene que dar negativo
            nextStep();
            return;
          }
          wiz.axis = a; wiz.peak = axes[a]; wiz.phase = 1; wiz.since[a] = now;
          wizSay(s.id === 'thr' ? 'Release throttle' : s.id === 'brk' ? 'Release brake' : 'Release clutch', 'All the way.');
        }
      } else {
        const v = axes[a], dv = v - snap[a], dp = wiz.peak - snap[a];
        if (dv * dp > 0 && Math.abs(dv) > Math.abs(dp)) wiz.peak = v;
        const away = Math.abs(v - wiz.peak) > 0.5;
        const still = away ? now - wiz.since[a] : 0;
        if (ui.hold) ui.hold.style.width = Math.min(100, (still / HOLD_MS) * 100) + '%';
        if (still >= HOLD_MS) {
          wiz.data[s.id] = { a, rest: v, full: wiz.peak };
          snap[a] = v;       // el reposo real reemplaza al 0 fantasma de un pedal que no se había movido
          nextStep();
          return;
        }
      }
      wizLevel = a >= 0 ? axes[a] : 0;
      if (!ui.fill) return;
      setBar(ui.fill, wizLevel);
      put(ui.read, a >= 0 ? 'axis ' + a + '  ' + (axes[a] >= 0 ? '+' : '') + axes[a].toFixed(2) : '', 1, true);
    }
    const wizPedal = (c) => clamp((pad.axes[c.a] - c.rest) / (c.full - c.rest), 0, 1) || 0;

    // ---------- menú con el volante ----------
    const thrP = { armed: false, t: 0 }, brkP = { armed: false, t: 0 };
    const dial = { armed: false, mode: 0, dir: 0, peak: 0, low: 0, t0: 0, next: 0, rest: 0, lost: false };
    const rep = { act: -1, btn: -1, next: 0 };       // leva o cruceta mantenida (btn -1 = cruceta de eje)
    let prevHat = -1;

    // Tras cada cambio de pantalla: los pedales tienen que soltarse y el volante pasar por el centro para volver a contar.
    function disarm() {
      thrP.armed = brkP.armed = false;
      thrP.t = brkP.t = 0;
      dial.armed = false; dial.mode = 0;
      rep.act = -1;
    }

    function press(p, v, now) {      // true una sola vez por pisada firme
      if (v < PEDAL_OFF) { p.armed = true; p.t = 0; return false; }
      if (!p.armed || v < PEDAL_ON) { p.t = 0; return false; }
      if (!p.t) { p.t = now; return false; }
      if (now - p.t < PEDAL_MS) return false;
      p.armed = false; p.t = 0;
      return true;
    }

    function readHat() {             // el navegador expone la cruceta como eje 9: de -1 (arriba) en pasos de 2/7
      if (!pad || pad.axes.length < 10 || !moved[9]) return -1;
      if (cal && (cal.steer.a === 9 || cal.thr.a === 9 || cal.brk.a === 9)) return -1;
      const k = (pad.axes[9] + 1) * 3.5, n = Math.round(k);
      if (Math.abs(k - n) > 0.1) return -1;
      return n === 0 ? UP : n === 2 ? RIGHT : n === 4 ? DOWN : n === 6 ? LEFT : -1;
    }

    function btnAct(i) {             // qué flecha es este botón, o -1
      if (cal) { if (i === cal.up) return UP; if (i === cal.down) return DOWN; }
      if (pad.mapping === 'standard' && i >= 12 && i <= 15) return i - 12;
      return -1;
    }

    // Levas y cruceta → fn(acción), con repetición al mantener. Devuelve el primer botón apretado que no es flecha.
    function arrows(now, fn) {
      let other = -1;
      const hat = readHat();
      if (hat !== prevHat) {
        prevHat = hat;
        if (hat >= 0) { rep.act = hat; rep.btn = -1; rep.next = now + REP_FIRST; setHand('wheel'); fn(hat); }
      }
      if (anyEdge >= 0) {
        setHand('wheel');
        for (let i = anyEdge; i < edge.length; i++) {
          if (!edge[i]) continue;
          const a = btnAct(i);
          if (a < 0) { if (other < 0) other = i; continue; }
          rep.act = a; rep.btn = i; rep.next = now + REP_FIRST;
          fn(a);
        }
      }
      if (rep.act >= 0) {
        if (rep.btn >= 0 ? !prevBtn[rep.btn] : hat !== rep.act) rep.act = -1;
        else if (now >= rep.next) { rep.next = now + REP_NEXT; fn(rep.act); }
      }
      return other;
    }

    function dialWait(a, now) {      // más girado o más tiempo = más rápido
      const it = items[fi], x = clamp((a - DIAL_ON) / 90, 0, 1);
      if (it.options) return it.options.length > 8 ? lerp(450, 150, x) : lerp(650, 330, x);      // las listas largas, más ágiles
      const t = clamp((now - dial.t0 - 500) / 2000, 0, 1);
      return lerp(180, it.step === 1 ? 35 : 80, clamp(x + t * 0.6, 0, 1));
    }
    function dialStep(a, now, first) {
      if (first) { dial.mode = 1; dial.peak = a; dial.t0 = now; }
      setHand('wheel');
      adjust(dial.dir);
      dial.next = now + (first ? (items[fi].options ? 650 : 380) : dialWait(a, now));
    }
    function dialFrame(deg, now) {
      const a = Math.abs(deg), sg = deg < 0 ? -1 : 1;
      if (!dial.armed) {
        if (a < DIAL_OFF) { dial.armed = true; dial.mode = 0; dial.rest = 0; }
      } else if (items[fi].run) {
        if (a >= DIAL_ON) dial.armed = false;
      } else if (dial.mode === 0) {
        if (a >= DIAL_ON && now >= dial.rest) { dial.dir = sg; dialStep(a, now, true); }
      } else if (a < DIAL_OFF || sg !== dial.dir) {
        dial.mode = 0; dial.rest = now + DIAL_REST_MS;
      } else if (dial.mode === 1) {
        if (a > dial.peak) dial.peak = a;
        if (a < dial.peak * DIAL_BACK) { dial.mode = 2; dial.low = a; }     // viene volviendo: basta
        else if (now >= dial.next) dialStep(a, now, false);
      } else {
        if (a < dial.low) dial.low = a;
        if (a > dial.low + DIAL_AGAIN) dialStep(a, now, true);
      }

      const lost = !dial.armed && !items[fi].run;
      if (lost !== dial.lost) { dial.lost = lost; if (hand === 'wheel') hints(); }
      if (ui.dot) {
        const x = Math.round(clamp(deg / 90, -1, 1) * 9), on = dial.mode === 1;       // de a un píxel de la grilla
        if (x !== ui.dotX) { ui.dotX = x; ui.dot.style.transform = 'translateX(' + x * P + 'px)'; }
        if (on !== ui.dotOn) { ui.dotOn = on; ui.dot.classList.toggle('on', on); }
      }
    }

    function menuFrame(now, wheel, wDeg, wThr, wBrk) {
      if (capture.on) { captureFrame(now, wheel, wBrk); return; }
      if (!pad) return;
      if (carEdge()) {              // cambia el auto y no cuenta como "elegir"
        setHand('wheel');
        nextCar();
        edge[settings.nextCarBtn] = false;
        anyEdge = edge.indexOf(true);
      }
      if (api.state === 'paused' && cal && anyEdge >= 0 && edge[cal.pause]) { resumeRace(); return; }
      const st = api.state;
      const other = arrows(now, nav);
      if (other >= 0) {
        if (!wheel && st === 'menu') { uiEvent('select'); startWizard('menu'); }     // sin calibrar: cualquier botón calibra
        else if (items[fi].run) runItem(items[fi], 'wheel');
        else cycle(items[fi]);
        if (api.state !== st) return;
      }
      if (!wheel) return;
      if (press(thrP, wThr, now)) { setHand('wheel'); go('wheel'); return; }
      if (press(brkP, wBrk, now)) { setHand('wheel'); toTop(); }
      dialFrame(wDeg, now);
    }

    function doneFrame(now) {        // fin de la calibración: los pedales solo se prueban
      const other = arrows(now, (a) => moveButton(a === UP || a === LEFT ? -1 : 1));
      if (other < 0) return;
      pressButton();
    }

    // ---------- poll ----------
    let seenSteer = 0, seenThr = 0, seenBrk = 0, seenClu = 0, kClu = 0;
    function leverGear() {           // -1 = R, 0 = punto muerto, 1..6
      const h = cal.h;
      if (h[0] >= 0 && prevBtn[h[0]]) return -1;
      for (let g = 1; g <= 6; g++) if (h[g] >= 0 && prevBtn[h[g]]) return g;
      return 0;
    }

    function poll() {
      const now = performance.now();
      const dt = clamp((now - lastT) / 1000, 0, 0.05);
      lastT = now;
      readPad();

      const driving = api.state === 'driving';
      const half = settings.rangeDeg / 2;
      out.shiftUp = out.shiftDown = out.reset = out.camera = false;

      // teclado (rampas)
      const dir = (down(K_RIGHT) ? 1 : 0) - (down(K_LEFT) ? 1 : 0);
      const rate = dir !== 0 && kSteer * dir >= 0 ? 2.5 : 4;
      kSteer = approach(kSteer, dir, rate * dt);
      const tThr = down(K_THR) ? 1 : 0, tBrk = down(K_BRK) ? 1 : 0;
      kThr = approach(kThr, tThr, (tThr ? 4 : 8) * dt);
      kBrk = approach(kBrk, tBrk, (tBrk ? 4 : 8) * dt);

      const tClu = held.has('KeyV') ? 1 : 0;
      kClu = approach(kClu, tClu, 8 * dt);

      let wDeg = 0, wSteer = 0, wRad = 0, wThr = 0, wBrk = 0, wClu = 0, gear;
      const wheel = pad && cal && cal.steer.a < pad.axes.length;
      if (wheel) {
        wDeg = clamp((pad.axes[cal.steer.a] - cal.steer.c) * cal.steer.s, -1, 1) * HALF_LOCK_DEG;
        wRad = wDeg * DEG;
        wSteer = clamp(wDeg / half, -1, 1);
        wThr = pedal(cal.thr);
        wBrk = pedal(cal.brk);
        if (api.hasClutch) wClu = pedal(cal.clu);
        if (cal.h) { gear = leverGear(); if (gear !== 0) api.shifterSeen = true; }
        const keysHeld = dir !== 0 || tThr || tBrk || tClu;
        if (Math.abs(wDeg - seenSteer) > 4 || Math.abs(wThr - seenThr) > 0.03 || Math.abs(wBrk - seenBrk) > 0.03 ||
            Math.abs(wClu - seenClu) > 0.03 || rawEdge >= 0) {
          seenSteer = wDeg; seenThr = wThr; seenBrk = wBrk; seenClu = wClu;
          if (!keysHeld) out.source = 'wheel';
        }
      }
      const useWheel = wheel && out.source === 'wheel';
      if (useWheel) {
        out.steer = wSteer; out.wheelRad = wRad;
      } else {
        out.source = 'keys';
        out.steer = kSteer; out.wheelRad = kSteer * half * DEG;
      }
      out.throttle = driving ? (useWheel ? wThr : kThr) : 0;
      out.brake = driving ? (useWheel ? wBrk : kBrk) : 0;
      out.clutch = driving ? (useWheel ? wClu : kClu) : 0;
      out.hGear = useWheel ? gear : undefined;      // con teclado la palanca no manda: quedaría clavado en punto muerto

      if (driving) {
        if (pad && anyEdge >= 0 && carEdge()) nextCar();
        if (cal && anyEdge >= 0) {
          if (edge[cal.up]) qUp = true;
          if (edge[cal.down]) qDown = true;
          if (edge[cal.reset]) qReset = true;
          if (edge[cal.camera]) qCam = true;
          if (edge[cal.pause]) pauseGame();
        }
        if (api.state === 'driving') {
          quickFrame(now, dt);
          const h = isH(settings.body);          // ni levas ni E/Q en un auto de palanca
          out.shiftUp = qUp && !h; out.shiftDown = qDown && !h; out.reset = qReset; out.camera = qCam;
          clearQueued();
        } else {
          out.throttle = out.brake = out.clutch = 0;
        }
      } else if (api.state === 'intro') {
        introFrame(now);             // al pasar al menú, este cuadro no lo toca: los botones apretados ya no son flanco
      } else if (api.state === 'calibrating') {
        if (wiz.done) {
          wizLevel = wThr > 0.03 ? wThr : wBrk > 0.03 ? wBrk : wClu > 0.03 ? wClu : wSteer;      // un solo medidor: el pedal pisado o el volante
          sayDone(gear);
          if (wheel && ui.mSteer) {
            setBar(ui.mSteer, wSteer);
            ui.mThr.style.width = wThr * 100 + '%';
            ui.mBrk.style.width = wBrk * 100 + '%';
            if (ui.mClu) ui.mClu.style.width = wClu * 100 + '%';
          }
          doneFrame(now);
        } else wizardFrame(now);
      } else if (!qPause) {          // en el frame en que se entró en pausa, nada más
        menuFrame(now, wheel, wDeg, wThr, wBrk);
      }

      if (api.state !== 'driving') syncView();
      out.pause = qPause;
      qPause = false;
      return out;
    }

    // ---------- entrada ----------
    function startIntro() {
      if (api.state !== 'intro' || introAt >= 0) return;
      introAt = performance.now();
      if (api.onIntro) api.onIntro();
    }
    function introFrame(now) {
      const I = api.intro;
      I.t = (now - born) / 1000;
      prevHat = readHat();           // lo mismo para la cruceta que llegue apretada
      if (introAt < 0) {
        I.dur = introDur();
        if (!introPad && anyEdge < 0) return;
        // con el volante también se entra, pero el navegador no habilita audio: onGesture se repite en el primer gesto real
        if (api.onGesture) api.onGesture();
        startIntro();
        return;
      }
      if (introRun < 0) {
        const H = introHold();
        I.dur = introDur();
        I.hold = H > 0 ? clamp((now - introAt) / 1000 / H, 0, 1) : 1;
        if (I.hold < 1) return;
        introRun = now;
        I.tc = 0;
        if (api.onIntroStart) api.onIntroStart();
        return;
      }
      I.tc = (now - introRun) / 1000;
      if (I.tc >= I.dur) enterMenu();
    }
    function enterMenu() {
      setState('menu');
      overlay.classList.add('ng-intro');
      showMenu();
      setTimeout(() => overlay.classList.remove('ng-intro'), 1250);
    }

    function onPointer(e) {
      const p = api.pointer;
      p.x = clamp((e.clientX / innerWidth) * 2 - 1, -1, 1);
      p.y = clamp(1 - (e.clientY / innerHeight) * 2, -1, 1);
      p.inside = true;
    }
    window.addEventListener('pointermove', onPointer, { passive: true, capture: true });
    window.addEventListener('pointerdown', onPointer, { passive: true, capture: true });
    document.documentElement.addEventListener('pointerleave', () => { api.pointer.inside = false; });

    // ---------- primer gesto real (habilita audio) ----------
    const FIRST = ['keydown', 'pointerdown', 'pointerup'];
    function onFirst(e) {
      if (e.type === 'keydown') {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        // para el navegador estas no habilitan audio: en la entrada abren igual, y el primer gesto que sí sirva lo destraba
        if (e.key === 'Escape' || e.key === 'Shift' || e.key === 'CapsLock') { startIntro(); return; }
      } else if ((e.type === 'pointerup') !== (e.pointerType === 'touch')) return;      // mouse: al apretar; dedo: al soltar
      FIRST.forEach((t) => window.removeEventListener(t, onFirst, true));
      gestured = true;
      if (ui.snd) ui.snd.classList.add('off');
      if (api.onGesture) api.onGesture();
      startIntro();
    }
    FIRST.forEach((t) => window.addEventListener(t, onFirst, true));

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', (e) => {
      held.delete(e.code); stale.delete(e.code);
      if (K_QUICK[e.code] === quickKey) quickKey = -1;
    });
    window.addEventListener('blur', () => { held.clear(); stale.clear(); quickKey = -1; });
    window.addEventListener('resize', resized);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && api.state === 'driving') pauseGame();
    });

    // rueda del mouse / trackpad: un ítem por muesca, con la inercia frenada
    let scrollSum = 0, scrollT = 0;
    overlay.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!items.length || !e.deltaY) return;
      const now = performance.now();
      if (now - scrollT < 110) return;
      if (scrollSum * e.deltaY < 0) scrollSum = 0;
      scrollSum += e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      if (Math.abs(scrollSum) < 30) return;
      setHand('keys');
      nav(scrollSum < 0 ? UP : DOWN);
      scrollSum = 0; scrollT = now;
    }, { passive: false });

    checkLists();                    // la entrada ya muestra el auto y el filtro
    if (new URLSearchParams(location.search).has('nointro')) { api.intro.tc = api.intro.dur; api.intro.hold = 1; enterMenu(); }
    else setState('intro');
    syncView();
    return api;
  };
})();
