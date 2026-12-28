/* ESTELA — pista infinita V3: mapa plano + cinta 3D, trazada de carrera, perfil de velocidad y regla de
 * visibilidad (ninguna frenada a ciegas). Script clásico (sin DOM ni THREE); ver CONTRATO.md (secciones V2 y V3).
 *
 * V3 en dos líneas: sobre un plano (inclinado, pared o techo) la pista se ve entera; lo que tapa son los cambios
 * de plano (lomos, rolidos) y el borde levantado de un peralte. El director los pone donde no tapan ninguna
 * frenada, y cada candidata se valida con línea de vista real contra la cinta (visOK). `track.sight(k)` la mide.
 *
 * Dificultad real de cada curva (sección 5): `vref(k)` es a cuánto pasa el auto del jugador (NG.CAR.limits) por la
 * trazada viniendo de atrás (frenada y aceleración reales), y `nextZone(s)` / `zone(i)` dan las zonas de frenada con
 * grado 1-3 y motivo. `vlim` sigue siendo el perfil prudente con que se diseña la pista (no cambió).
 *
 * Dos espacios:
 *   - Mapa plano (x, z, th, kap): desarrollo intrínseco de la cinta. Física, rivales y paredes viven acá.
 *   - Mundo 3D (frame/embed): la misma cinta con terna T (adelante), R (derecha), U (arriba), que por muestra gira
 *     kap alrededor de U, kapV alrededor de R y torsión alrededor de T:
 *         T' = kap·R + kapV·U      R' = -kap·T - tw·U      U' = -kapV·T + tw·R
 *
 * Tubería (todo avanza en pasos fijos que dependen solo del estado propio, nunca del patrón de ensure/trim):
 *   1) plano: figuras (curvas, horquillas, chicanas, eses, complejos, "arenas") con clotoides; cada figura se simula
 *      y se valida (no acercarse a sí misma en el plano) antes de confirmarla.
 *   2) relieve: un director arma "movidas" por tramo: facetas (la pista dibujada sobre planos inclinados fijos en el
 *      mundo: lomadas, laderas, paredes, techo; U persigue la normal del plano con torsión y kapV acotados),
 *      peraltes, y piezas a tasas fijas (rulos helicoidales, medio rulo, tirabuzón, giro en pared). Cada candidata
 *      se simula con su cola de vuelta a nivel más un sondeo horizontal de 400 m, y se valida: altura, y distancia
 *      3D contra los últimos 4.5 km. Si falla se prueba otra; los últimos recursos son volver a nivel y esquivar
 *      por arriba o por abajo.
 *   3) trazada: mínima curvatura (banda elástica; QP pentadiagonal con cotas |d| < 5.7 resuelto por punto interior)
 *      en ventana deslizante: se congelan 64 muestras por paso mirando 600 m adelante.
 *   4) vlim: sobre la trazada (su curvatura y su largo), con carga normal clamp(9.81 + kapV·v², 3, 80) también en
 *      la frenada, y pasada hacia atrás.
 * Todo lo expuesto (k <= lastK) es definitivo. `track.debug` (fuera de contrato) trae contadores para los tests.
 * Los parámetros están afinados para ds = 2.
 */
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  const HALF_WIDTH = 7, WALL = 14, LINE_IN = 1.3;      // nominales; la trazada queda a LINE_IN del borde
  // ancho variable: medio ancho entre W_MIN y W_MAX, pendiente y curvatura acotadas; pared a medio ancho + RUNOFF
  const W_MIN = 5, W_MAX = 10.5, W_SLOPE = 0.03, W_ACC = 0.0004, W_KAP = 0.72, RUNOFF = WALL - HALF_WIDTH;
  // sección cóncava: BW = altura (m) del borde del asfalto sobre el eje; h(d) = BW·(d/hw)² y sigue recta afuera
  const BOWL_MAX = 1.8, BOWL_EDGE = 0.26, BOWL_SLOPE = 0.012, BOWL_ACC = 0.00012;
  const MU = 1.55, AERO = 0.0030, VCAP = 96, G = 9.81, GN_MIN = 6, GN_MAX = 80, CREST_K = 0.5;
  // visibilidad: ojo y objetivo sobre la superficie, alcance, y márgenes con que la exige el generador
  const EYE_H = 0.75, TGT_H = 0.3, SIGHT_MAX = 500, VIS_T = 3.2, VIS_DROP = 0.06, VIS_HALF = 14, VIS_EYE = 0.6, VIS_TGT = 0.2;
  // plano
  const KMAX = 1 / 22.4, RATE_MAX = 0.0032, HLIM = 1.31;
  const FTHR = 57, FSEP_M = 136, FHZN_M = 1700;
  // relieve
  const PMAX = 0.0118, PRATE = 0.0003;            // torsión (rad/m) y su rampa (rad/m²)
  const QMAX = 0.0164, QMIN = -0.0028, QRATE = 0.0005;   // kapV y su rampa
  const KP = 0.03, AL = 0.00018, WMAX = 0.0164;   // ley de seguimiento de la normal
  const AQ_SOFT = 0.00004, AQ_MID = 0.00009;      // frenado del cabeceo en terreno común / lomas (más blando)
  const PLAN_DROP = 0.055, PLAN_T = 3.4;           // ventanas de frenada con que planifica el director
  const BANK0 = 0.14, BANK_R = 60;                // peralte base (rad) y radio de referencia
  // Peralte por defecto: ninguno. La cinta peraltada (28 m de ancho con el escape) levanta el borde de afuera
  // 1-2 m y tapa lo que se mira cruzando esa curva; el peralte queda para las curvas "olla", que se validan.
  const GAIN0 = 0;
  const Y0 = 150, YLO = 62, YHI = 578, YMID = 260;
  const CTHR = 53.5, CTHR_MIN = 48.5, CSEP_M = 144, CHZN_M = 4500; // no pisarse (con margen por submuestreo de 8 m)
  // trazada / velocidad
  const STEP = 64, AHEAD_M = 600, SETTLE_M = 420;
  const START_M = 1050;         // recta de largada: garage + túnel de salida + incorporación (ver pista-garage.md)
  const EPS1 = 0.0003, EPS0 = 2e-7, LINE_PIN = 0.02;

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const M_LEVEL = 0, M_GENTLE = 1, M_CRESTS = 2, M_HILL = 3, M_SIDE = 4, M_BOWL = 5, M_OFFC = 6, M_LOOP = 7,
    M_CORK = 8, M_WALL = 9, M_CEIL_ROLL = 10, M_CEIL_HALF = 11, M_CEIL_HOLD = 12, M_CEIL_LOOP = 13,
    M_OUT_ROLL = 14, M_OUT_HALF = 15, M_KEEP = 16, M_COUNT = 17;
  const MOVE_NAMES = ['level', 'gentle', 'crests', 'hill', 'side', 'bowl', 'offcamber', 'loop', 'corkscrew', 'wall',
    'ceilRoll', 'ceilHalfLoop', 'ceilHold', 'ceilLoop', 'outRoll', 'outHalfLoop', 'keep'];
  const FACET = 0, BODY = 1, KEEP = 2;
  const ESC_THR = [CTHR, CTHR_MIN, 42, 34, 24, 12];

  // La pista que ve el juego es una fachada fija sobre una pista interna (makeTrack): track.restart() cambia la de
  // adentro por una recién creada con las mismas opciones y otra semilla, y la instancia de afuera sigue siendo la misma.
  NG.createTrack = function createTrack(opts) {
    const o = Object.assign({}, opts || {});
    o.seed = (o.seed === undefined ? 1234 : o.seed) >>> 0;
    let cur = makeTrack(o), gen = 0;
    const face = {};
    const fwd = key => (a, b, c, d) => cur[key](a, b, c, d);
    for (const key of Object.keys(cur)) {
      if (typeof cur[key] === 'function') face[key] = fwd(key);
      else Object.defineProperty(face, key, { enumerable: true, get: () => cur[key] });
    }
    Object.defineProperty(face, 'gen', { enumerable: true, get: () => gen });      // cuántas veces se reinició: TODO cambió
    // Vuelve al estado de una pista recién creada (garage en espera si garageHold, sin zonas, sin puerta) con una
    // semilla nueva derivada de la anterior: queda idéntica a createTrack({ ...opciones, seed: track.seed }).
    face.restart = function restart() {
      o.seed = NG.nextTrackSeed(o.seed);
      cur = makeTrack(o); gen++;
      return face;
    };
    return face;
  };
  NG.nextTrackSeed = seed => ((Math.imul((seed >>> 0) ^ 0x9E3779B9, 0x85EBCA6B) >>> 0) + 0x632BE5AB) >>> 0;

  function makeTrack(opts) {
    opts = opts || {};
    const seed = (opts.seed === undefined ? 1234 : opts.seed) >>> 0;
    const ds = opts.ds || 2;
    const rnd = mulberry32(seed), rnd3 = mulberry32((seed ^ 0x9E3779B9) >>> 0);
    const NS = m => Math.max(1, Math.round(m / ds));
    const SUB = Math.max(1, Math.round(8 / ds));           // submuestreo para chequeos de distancia
    const AHEAD = NS(AHEAD_M), SETTLE = NS(SETTLE_M), LEAD = NS(16);
    const SECN = NS(1040), TAILN = NS(700), PROBEN = NS(400), LOOKN = SECN + TAILN + PROBEN + LEAD + 8;
    const TAILC = NS(190);
    const BACK = NS(600);       // cuánto hacia atrás de la cabeza del relieve mira el chequeo de visibilidad

    // ---------- buffers circulares: índice físico = k & mask
    let cap = 8192, mask = cap - 1;
    const F = () => new Float64Array(cap);
    let X = F(), Z = F(), TH = F(), KAP = F();
    let PX = F(), PY = F(), PZ = F(), TX = F(), TY = F(), TZ = F(), RX = F(), RY = F(), RZ = F(), UX = F(), UY = F(), UZ = F();
    let KV = F(), TW = F(), LINE = F(), V = F(), PROV = F();
    let HW = F(), BW = F();     // medio ancho del asfalto (plano) y concavidad de la sección (relieve)
    // trazada: curvatura y largo de tramo; auto real: velocidad de curva, pasada de frenado y perfil final (vref)
    let KLR = F(), SGR = F(), CVR = F(), VBK = F(), VC = F();

    let kF = 0;                 // última muestra plana generada
    let k3 = 0;                 // última muestra 3D confirmada
    let lineFinal = 0;          // última muestra con trazada definitiva
    let vDone = -1;             // última muestra con vlim definitiva
    let vTop = 0;               // hasta dónde llegó la última pasada de velocidad
    let firstK = 0, lastK = 0;

    function reserve(hiK) {
      // (hacia atrás se conserva también lo que todavía miran el chequeo de visibilidad y el armado de zonas)
      const lo = Math.max(0, Math.min(firstK, k3 - BACK, zScan - NS(2100)) - 4), need = hiK - lo + 1;
      if (need <= cap) return;
      let ncap = cap;
      while (ncap < need) ncap *= 2;
      const nmask = ncap - 1, top = kF;
      const grow = old => {
        const a = new Float64Array(ncap);
        for (let k = lo; k <= top; k++) a[k & nmask] = old[k & mask];
        return a;
      };
      X = grow(X); Z = grow(Z); TH = grow(TH); KAP = grow(KAP);
      PX = grow(PX); PY = grow(PY); PZ = grow(PZ); TX = grow(TX); TY = grow(TY); TZ = grow(TZ);
      RX = grow(RX); RY = grow(RY); RZ = grow(RZ); UX = grow(UX); UY = grow(UY); UZ = grow(UZ);
      KV = grow(KV); TW = grow(TW); LINE = grow(LINE); V = grow(V); PROV = grow(PROV); HW = grow(HW); BW = grow(BW);
      KLR = grow(KLR); SGR = grow(SGR); CVR = grow(CVR); VBK = grow(VBK); VC = grow(VC);
      cap = ncap; mask = nmask;
    }

    // =====================================================================================================
    // 1) MAPA PLANO
    // =====================================================================================================
    const CMAX = 4096;
    const cK = new Float64Array(CMAX), cX = new Float64Array(CMAX), cZ = new Float64Array(CMAX), cT = new Float64Array(CMAX);
    let cn = 0, sx = 0, sz = 0, sh = 0, sk = 0, lastRamp = 30;      // estado simulado de la figura candidata
    let fLastRamp = 30;
    const FQN = 1024, FQX = new Float64Array(FQN), FQZ = new Float64Array(FQN);
    const FSEP = Math.round(FSEP_M / (ds * SUB)), FHZN = Math.round(FHZN_M / (ds * SUB));
    const range = (a, b) => a + (b - a) * rnd();
    const rampFor = R => Math.min(70, Math.max(14, 8 + 0.3 * R)) * range(0.9, 1.15);

    function begin() {
      const i = kF & mask;
      cn = 0; sx = X[i]; sz = Z[i]; sh = TH[i]; sk = KAP[i]; lastRamp = fLastRamp;
    }
    // cada transición es una clotoide de `ramp` metros (más larga si haría falta superar RATE_MAX)
    // Al aflojar una curva cerrada manda SU clotoide (prevRamp), no la del tramo que sigue: si no, una curva
    // lenta seguida de un curvón se desenrosca despacio y gira mucho más de lo planeado.
    function push(kap, n, ramp, prevRamp) {
      let rate = Math.abs(kap - sk) / ramp;
      if (Math.abs(kap) < Math.abs(sk) || kap * sk < 0) rate = Math.max(rate, Math.abs(sk) / prevRamp);
      const step = Math.min(RATE_MAX, Math.max(0.00005, rate)) * ds;
      for (let i = 0; i < n && cn < CMAX; i++) {
        let dk = kap - sk;
        if (dk > step) dk = step; else if (dk < -step) dk = -step;
        const k1 = sk + dk, th1 = sh + 0.5 * (sk + k1) * ds, thm = 0.5 * (sh + th1);
        sx += Math.cos(thm) * ds; sz += Math.sin(thm) * ds; sh = th1; sk = k1;
        cK[cn] = k1; cX[cn] = sx; cZ[cn] = sz; cT[cn] = th1; cn++;
      }
    }
    function straight(len) { push(0, Math.max(2, Math.round(len / ds)), lastRamp, lastRamp); }
    // angle con signo (+ derecha), R radio nominal
    function arc(angle, R, ramp) {
      const aa = Math.abs(angle);
      if (aa < 0.03) return;
      const T = Math.max(ramp, Math.abs(Math.sign(angle) / R - sk) / RATE_MAX);
      let n = Math.max(Math.round(R * aa / ds), Math.ceil(T / ds) + 2);
      if (aa / (n * ds) > KMAX) n = Math.ceil(aa / (KMAX * ds));
      const prev = lastRamp;
      lastRamp = ramp;
      push(angle / (n * ds), n, ramp, prev);
    }
    // rumbo al que se llegaría enderezando ya (incluye lo que todavía gira la clotoide de salida)
    const heff = () => sh + 0.5 * sk * Math.max(lastRamp, Math.abs(sk) / RATE_MAX);
    const room = dir => Math.max(0, HLIM - dir * heff());
    function pickDir(need) {
      let dir = rnd() < (HLIM - heff()) / (2 * HLIM) ? 1 : -1;
      if (room(dir) < need) dir = -dir;
      return dir;
    }
    function turn(minA, maxA, rMin, rMax) {
      const want = range(minA, maxA), dir = pickDir(Math.min(want, 1.0));
      const a = Math.min(want, room(dir)), R = range(rMin, rMax);
      if (a > 0.2) arc(dir * a, R, rampFor(R));
    }
    // acomoda el rumbo para que entre un giro de `theta` hacia `dir`
    function prePosition(dir, theta) {
      const pre = -dir * theta / 2 - heff();
      if (Math.abs(pre) > 0.25) {
        const R = range(60, 150);
        arc(pre, R, rampFor(R));
        straight(range(30, 90));
      }
    }
    function hairpinArc(dir, theta) {
      const R = range(22.6, 32);
      arc(dir * Math.min(theta, room(dir)), R, rampFor(R));
    }

    const features = [
      [0.09, function sweeper() { turn(0.3, 1.0, 150, 340); }],
      [0.15, function medium() { turn(0.6, 1.7, 60, 140); }],
      [0.15, function tight() { turn(0.9, 1.9, 27, 55); }],
      [0.10, function hairpin() {
        const theta = range(1.9, 2.62), dir = pickDir(1.2);
        prePosition(dir, theta);
        hairpinArc(dir, theta);
      }],
      [0.10, function chicane() {
        const a = range(0.45, 0.9), R = range(24, 45), dir = pickDir(a);
        arc(dir * a, R, rampFor(R));
        if (rnd() < 0.5) straight(range(5, 18));
        arc(-dir * a * range(0.85, 1.15), R * range(0.85, 1.2), rampFor(R));
        if (rnd() < 0.3) arc(dir * a * range(0.4, 0.7), R * range(1, 1.5), rampFor(R));
      }],
      [0.10, function esses() {
        const count = 3 + Math.floor(rnd() * 4), R = range(45, 150);
        let dir = pickDir(0.8);
        for (let i = 0; i < count; i++) {
          const a = Math.min(range(0.4, 0.95), room(dir)), Ri = R * range(0.8, 1.2);
          if (a > 0.25) arc(dir * a, Ri, rampFor(Ri));
          if (rnd() < 0.3 && i < count - 1) straight(range(8, 30));
          dir = -dir;
        }
      }],
      [0.06, function doubleApex() {
        const a = range(0.55, 0.95), R = range(38, 100), mid = range(0.1, 0.22), dir = pickDir(1.2);
        const f = Math.min(1, room(dir) / (2 * a + mid));
        arc(dir * a * f, R, rampFor(R));
        arc(dir * mid * f, range(220, 380), 30);
        const R2 = R * range(0.75, 1.05);
        arc(dir * a * f, R2, rampFor(R2));
      }],
      [0.09, function varyingRadius() {
        const dir = pickDir(1.3), a1 = range(0.35, 0.7), R1 = range(120, 230), a2 = range(0.6, 1.15), R2 = range(26, 58);
        const f = Math.min(1, room(dir) / (a1 + a2));
        if (rnd() < 0.7) { arc(dir * a1 * f, R1, rampFor(R1)); arc(dir * a2 * f, R2, rampFor(R2)); }   // se cierra
        else { arc(dir * a2 * f, R2, rampFor(R2)); arc(dir * a1 * f, R1, rampFor(R1)); }             // se abre
      }],
      [0.12, function complex() {
        const count = 3 + Math.floor(rnd() * 3);
        let dir = pickDir(0.6);
        for (let i = 0; i < count; i++) {
          if (i > 0 && rnd() < 0.62) dir = -dir;
          if (room(dir) < 0.45) dir = -dir;
          const a = Math.min(range(0.5, 1.5), room(dir)), R = range(24, 70);
          if (a > 0.25) arc(dir * a, R, rampFor(R));
          const st = range(-15, 45);
          if (st > 6 && i < count - 1) straight(st);
        }
      }],
      [0.04, function switchback() {
        const theta = range(2.0, 2.5), dir = pickDir(1.2);
        prePosition(dir, theta);
        hairpinArc(dir, theta);
        straight(range(50, 130));
        hairpinArc(-dir, range(2.0, 2.5));
      }],
    ];
    // "arena": recta o curvón muy largo; aloja rulos y tirabuzones (y si no, es la recta larga con frenada fuerte)
    function arena() {
      if (rnd() < 0.3) {
        straight(range(1000, 1200));
        turn(1.2, 2.3, 24, 50);
      } else {
        const R = range(380, 500), L = range(950, 1150), ang = L / R, dir = pickDir(1.0);
        prePosition(dir, ang);
        arc(dir * Math.min(ang, room(dir)), R, 70);
      }
    }
    function safeFeature() {
      if (Math.abs(heff()) > 0.3) arc(-heff() * 0.8, 130, 45);
      straight(160);
    }
    function flatOK() {
      const thr2 = FTHR * FTHR;
      for (let i = 0; i < cn; i++) {
        const k = kF + 1 + i;
        if (k % SUB) continue;
        const m = k / SUB, x = cX[i], z = cZ[i];
        FQX[m & (FQN - 1)] = x; FQZ[m & (FQN - 1)] = z;
        const lo = Math.max(0, m - FHZN);
        for (let j = m - FSEP; j >= lo; j--) {
          const dx = FQX[j & (FQN - 1)] - x, dz = FQZ[j & (FQN - 1)] - z;
          if (dx * dx + dz * dz < thr2) return false;
        }
      }
      return true;
    }
    // ---------- ancho variable. HW = medio ancho del asfalto; la pared va a HW + RUNOFF.
    // Cada figura elige un objetivo (nominal, garganta o explanada) y el ancho lo persigue con pendiente y
    // "aceleración" acotadas (ley de raíz: llega exacto, sin escalones ni quiebres). Dos cotas por muestra:
    // techo para que la pared de adentro no se pliegue en las curvas cerradas, y piso para no angostar justo
    // donde se frena fuerte (curvas lentas a ancho nominal), las dos propagadas hacia atrás con la pendiente máxima.
    const cW = new Float64Array(CMAX), cHi = new Float64Array(CMAX), cLo = new Float64Array(CMAX);
    let wS = HALF_WIDTH, wV = 0, wTarget = HALF_WIDTH;      // estado confirmado
    function widthPass(first) {
      let kmax = 0;
      for (let i = 0; i < cn; i++) { const a = Math.abs(cK[i]); if (a > kmax) kmax = a; }
      // objetivo de la figura: la mitad de las veces sigue como venía (los tramos duran varias figuras)
      let tgt = wTarget;
      if (first) tgt = HALF_WIDTH;
      else if (rnd() < 0.55) {
        const u = rnd();
        tgt = u < 0.42 ? HALF_WIDTH : u < 0.68 ? range(W_MIN, 6.1) : range(8.3, W_MAX);
        if (tgt < HALF_WIDTH && kmax > 1 / 45) tgt = HALF_WIDTH;        // gargantas solo sin curvas lentas
      }
      for (let i = cn - 1; i >= 0; i--) {
        const a = Math.abs(cK[i]);
        let hi = a > 1e-4 ? W_KAP / a - RUNOFF : W_MAX, lo = a > 1 / 45 ? HALF_WIDTH : W_MIN;
        if (hi > W_MAX) hi = W_MAX; if (hi < W_MIN) hi = W_MIN; if (lo > hi) lo = hi;
        if (i < cn - 1) { if (cHi[i + 1] + W_SLOPE * ds < hi) hi = cHi[i + 1] + W_SLOPE * ds; if (cLo[i + 1] - W_SLOPE * ds > lo) lo = cLo[i + 1] - W_SLOPE * ds; }
        cHi[i] = hi; cLo[i] = lo;
      }
      let w = wS, v = wV;
      for (let i = 0; i < cn; i++) {
        const t = tgt > cHi[i] ? cHi[i] : tgt < cLo[i] ? cLo[i] : tgt, e = t - w, ae = e < 0 ? -e : e;
        let vd = Math.sqrt(2 * W_ACC * ae);
        if (vd > W_SLOPE) vd = W_SLOPE;
        if (vd > 0.4 * ae / ds) vd = 0.4 * ae / ds;
        if (e < 0) vd = -vd;
        let dv = vd - v;
        const m = 1.6 * W_ACC * ds;
        if (dv > m) dv = m; else if (dv < -m) dv = -m;
        v += dv; w += v * ds;
        // resguardo duro: la pared nunca más allá de 0.85 del radio
        const a = Math.abs(cK[i]);
        if (a > 1e-4 && w + RUNOFF > 0.85 / a) w = 0.85 / a - RUNOFF;
        if (w < W_MIN) w = W_MIN; else if (w > W_MAX) w = W_MAX;
        cW[i] = w;
      }
      sW = w; sWV = v; sWT = tgt;
    }
    let sW = HALF_WIDTH, sWV = 0, sWT = HALF_WIDTH;         // estado al final de la candidata
    function commitFlat() {
      reserve(kF + cn + 8);
      for (let i = 0; i < cn; i++) {
        const j = (kF + 1 + i) & mask;
        KAP[j] = cK[i]; X[j] = cX[i]; Z[j] = cZ[i]; TH[j] = cT[i]; HW[j] = cW[i];
      }
      kF += cn;
      fLastRamp = lastRamp;
      wS = sW; wV = sWV; wTarget = sWT;
    }
    let prevFeat = null, nextArena = NS(range(1300, 2200));
    const flatStats = { retries: 0, forced: 0 };
    function genFeature() {
      const wantArena = kF >= nextArena;
      for (let tries = 0; tries < 6; tries++) {
        begin();
        // recta de enlace (la arena trae la suya)
        const isArena = wantArena && tries < 3, u = rnd();
        if (isArena) straight(range(20, 50));
        else straight(u < 0.5 ? range(40, 75) : u < 0.94 ? range(75, 160) : range(160, 380));
        if (isArena) arena();
        else {
          let f = null;
          for (let t = 0; t < 2; t++) {
            let u = rnd();
            for (let i = 0; i < features.length; i++) {
              f = features[i][1];
              if ((u -= features[i][0]) <= 0) break;
            }
            if (f !== prevFeat) break;
          }
          prevFeat = f;
          f();
        }
        if (flatOK()) {
          widthPass(false);
          commitFlat();
          if (wantArena) nextArena = kF + NS(range(1500, 2500));
          return;
        }
        flatStats.retries++;
      }
      begin(); safeFeature(); flatOK(); widthPass(false); commitFlat();
      flatStats.forced++;
    }
    function ensureFlat(k) { while (kF < k) genFeature(); }
    let tLine = 0, tVis = 0, nSim = 0;
    // ms máximos por etapa (line incluye generar el plano)
    const prof = opts.profile ? { line: 0, relief: 0, reliefVis: 0, reliefSims: 0, speed: 0 } : null;
    function ensureLine(k) {
      if (lineFinal >= k) return;
      const t0 = opts.profile ? performance.now() : 0;
      while (lineFinal < k) { ensureFlat(lineFinal + STEP + AHEAD + 4); solveLine(); }
      if (opts.profile) tLine += performance.now() - t0;
    }

    // =====================================================================================================
    // 2) RELIEVE 3D
    // =====================================================================================================
    // estado de la terna en la cabeza (k3) o en simulación
    let px = 0, py = Y0, pz = 0, tx = 1, ty = 0, tz = 0, rx = 0, ry = 0, rz = 1, ux = 0, uy = 1, uz = 0;
    let q = 0, p = 0;                         // kapV y torsión actuales
    let nx = 0, ny = 1, nz = 0, gain = 0;     // faceta objetivo (normal fija en el mundo) y ganancia de peralte
    let hx = 1, hz = 0;                       // último rumbo horizontal válido
    let qRate = QRATE, kq = AQ_SOFT;          // rampa de kapV y frenado del cabeceo del tramo en curso
    let bw = 0, bwV = 0, bwT = 0;             // concavidad de la sección: valor, pendiente y objetivo
    let progBowl = -1;                        // objetivo de concavidad de la candidata (-1: sigue como viene)
    let buildKQ = AQ_SOFT;
    const S0 = new Float64Array(28), S1 = new Float64Array(28);
    function save(S) {
      S[0] = px; S[1] = py; S[2] = pz; S[3] = tx; S[4] = ty; S[5] = tz; S[6] = rx; S[7] = ry; S[8] = rz;
      S[9] = ux; S[10] = uy; S[11] = uz; S[12] = q; S[13] = p; S[14] = nx; S[15] = ny; S[16] = nz; S[17] = gain;
      S[18] = hx; S[19] = hz; S[20] = qRate; S[21] = kq; S[22] = bw; S[23] = bwV; S[24] = bwT;
    }
    function load(S) {
      px = S[0]; py = S[1]; pz = S[2]; tx = S[3]; ty = S[4]; tz = S[5]; rx = S[6]; ry = S[7]; rz = S[8];
      ux = S[9]; uy = S[10]; uz = S[11]; q = S[12]; p = S[13]; nx = S[14]; ny = S[15]; nz = S[16]; gain = S[17];
      hx = S[18]; hz = S[19]; qRate = S[20]; kq = S[21]; bw = S[22]; bwV = S[23]; bwT = S[24];
    }

    // programa de la candidata
    const PMAXST = 16;
    const stKind = new Int8Array(PMAXST), stN = new Int32Array(PMAXST), stReq = new Int8Array(PMAXST);
    const stBeta = new Float64Array(PMAXST), stGamma = new Float64Array(PMAXST), stGain = new Float64Array(PMAXST);
    const stQ = new Float64Array(PMAXST), stP = new Float64Array(PMAXST), stQR = new Float64Array(PMAXST), stKQ = new Float64Array(PMAXST);
    let nSt = 0, progN = 0, progBase = 0, progEvent = 0, progCeil = 0;
    let progAlias = -1;       // con qué nombre contar la movida (una ladera de costado cuenta como "side")
    function facet(n, beta, gamma, g, qr) {
      if (n <= 0 || nSt >= PMAXST) return;
      stKind[nSt] = FACET; stN[nSt] = n; stBeta[nSt] = beta; stGamma[nSt] = gamma; stGain[nSt] = g;
      stQR[nSt] = qr || QRATE; stKQ[nSt] = buildKQ; stReq[nSt] = 0; nSt++; progN += n;
    }
    // req: +1 exige estar derecho y a nivel al empezar, -1 exige estar en el techo, 0 nada
    function body(n, qq, pp, qr, req) {
      if (n <= 0 || nSt >= PMAXST) return;
      stKind[nSt] = BODY; stN[nSt] = n; stQ[nSt] = qq; stP[nSt] = pp; stQR[nSt] = qr || QRATE; stReq[nSt] = req; nSt++; progN += n;
    }

    // faceta: plano de inclinación gamma cuya dirección cuesta arriba está a beta (+ derecha) del rumbo actual.
    // gamma = 0 nivel, pi/2 pared, pi techo.
    function resolveFacet(beta, gamma) {
      const h = Math.hypot(tx, tz);
      if (h > 0.3) { hx = tx / h; hz = tz / h; }
      const cb = Math.cos(beta), sb = Math.sin(beta), gx = cb * hx - sb * hz, gz = cb * hz + sb * hx;
      const sg = Math.sin(gamma);
      nx = -sg * gx; ny = Math.cos(gamma); nz = -sg * gz;
    }

    // anillo de puntos para el chequeo de distancia 3D + esferas envolventes por grupos de 16
    const CQN = 2048, CQX = new Float64Array(CQN), CQY = new Float64Array(CQN), CQZ = new Float64Array(CQN);
    const SPN = CQN >> 4, SPX = new Float64Array(SPN), SPY = new Float64Array(SPN), SPZ = new Float64Array(SPN), SPR = new Float64Array(SPN);
    const CSEP = Math.round(CSEP_M / (ds * SUB)), CHZN = Math.round(CHZN_M / (ds * SUB));
    let sphDone = 0;      // grupos completos y confirmados
    let cthr2 = CTHR * CTHR;
    function clearOK(m, x, y, z) {
      const hi = m - CSEP;
      if (hi < 0) return true;
      const lo = m - CHZN > 0 ? m - CHZN : 0, thr2 = cthr2;
      for (let c = lo >> 4, cEnd = hi >> 4; c <= cEnd; c++) {
        const cLo = c << 4, cHi = cLo + 15;
        if (c < sphDone) {
          const i = c & (SPN - 1), dx = SPX[i] - x, dy = SPY[i] - y, dz = SPZ[i] - z, r = SPR[i] + CTHR;
          if (dx * dx + dy * dy + dz * dz > r * r) continue;
        }
        const a = cLo > lo ? cLo : lo, b = cHi < hi ? cHi : hi;
        for (let j = a; j <= b; j++) {
          const i = j & (CQN - 1), dx = CQX[i] - x, dy = CQY[i] - y, dz = CQZ[i] - z;
          if (dx * dx + dy * dy + dz * dz < thr2) return false;
        }
      }
      return true;
    }
    function updateSpheres() {
      const pts = Math.floor(k3 / SUB) + 1;      // puntos confirmados: índices 0..pts-1
      while ((sphDone + 1) * 16 <= pts) {
        const c = sphDone, i0 = c << 4;
        let mx = 0, my = 0, mz = 0;
        for (let j = 0; j < 16; j++) { const i = (i0 + j) & (CQN - 1); mx += CQX[i]; my += CQY[i]; mz += CQZ[i]; }
        mx /= 16; my /= 16; mz /= 16;
        let r2 = 0;
        for (let j = 0; j < 16; j++) {
          const i = (i0 + j) & (CQN - 1), dx = CQX[i] - mx, dy = CQY[i] - my, dz = CQZ[i] - mz, d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r2) r2 = d2;
        }
        const s = c & (SPN - 1);
        SPX[s] = mx; SPY[s] = my; SPZ[s] = mz; SPR[s] = Math.sqrt(r2);
        sphDone++;
      }
    }

    const stats3 = { counts: new Int32Array(M_COUNT), tried: new Int32Array(M_COUNT), built: new Int32Array(M_COUNT), failBy: new Int32Array(M_COUNT * 5), failAlt: 0, failClear: 0, failReq: 0, failVis: 0, forced: 0, escapes: 0, relaxed: 0, visForced: 0, sections: 0 };
    let simFail = 0, visOn = true, visSkip = 0;
    // hasta dónde validó frenadas la última sección aceptada (con su cola), y desde dónde mirar en esta
    let visDone = 0, visFrom = 0;
    let flatFrom = -1;        // desde qué muestra la cola simulada ya es un plano liso (nivel o techo, sin concavidad)
    let noProbe = false;     // el sondeo lejano es un aviso, no un requisito: el último recurso lo ignora

    // Simula el programa desde S0 escribiendo las muestras k3+1.. en los buffers (quedan confirmadas solo si la
    // candidata se acepta). Con `strict` valida altura, distancia y la cola de vuelta a nivel.
    function simulate(strict) {
      load(S0);
      const total = progN, maxI = strict ? total + TAILN : total;
      if (total < 1) { simFail = 3; return false; }
      flatFrom = -1;
      let k = k3, si = -1, left = 0, kind = FACET, bq = 0, bp = 0, tail = false;
      simFail = 0;
      // banda de altura (si por un forzado arrancara afuera, vale todo lo que no se aleje más)
      const yLo = py < YLO + 6 ? py - 8 : YLO, yHi = py > YHI - 6 ? py + 8 : YHI;
      for (let i = 0; i < maxI; i++) {
        if (i === total) {
          // cola: en el piso, volver a nivel (lo que garantiza la altura); en el techo, seguir en el techo
          // (y en los dos casos con la sección volviendo a plana: una sección cóncava tapa las curvas que vienen)
          tail = true; kind = FACET; bwT = 0;
          if (progBase !== 1) { resolveFacet(0, 0); gain = GAIN0; qRate = QRATE; kq = AL; }
        } else if (!tail) {
          while (left === 0) {
            si++; left = stN[si]; kind = stKind[si];
            if (kind !== KEEP && progBowl >= 0) bwT = progBowl;
            if (kind === KEEP) kind = FACET;           // sigue sobre la faceta que traía, sin tocar nada
            else if (kind === FACET) { qRate = stQR[si]; resolveFacet(stBeta[si], stGamma[si]); gain = stGain[si]; kq = stKQ[si]; }
            else {
              qRate = stQR[si];
              bq = stQ[si]; bp = stP[si];
              const rq = stReq[si];
              if (strict && ((rq > 0 && (uy < 0.95 || ty > 0.22 || ty < -0.22)) || (rq < 0 && (uy > -0.95 || ty > 0.22 || ty < -0.22)))) {
                simFail = 3; return false;
              }
            }
          }
          left--;
        }
        const ka = KAP[k & mask], kb = KAP[(k + 1) & mask];
        let qc, pc;
        if (kind === BODY) { qc = bq; pc = bp; }
        else {
          let cb = 1, sb = 0;
          if (gain !== 0) {
            const kl = KAP[(k + LEAD) & mask], al = kl < 0 ? -kl : kl, xk = al * BANK_R;
            let b = BANK0 * xk / Math.sqrt(1 + xk * xk) * (gain < 0 ? -gain : gain);
            const lim = gain > 0 ? 0.0125 : 0.0024;      // que el kapV que pide el peralte quede dentro del límite
            if (al * b > lim) b = Math.asin(Math.min(1, lim / al));
            if ((gain < 0) !== (kl < 0)) b = -b;
            cb = Math.cos(b); sb = Math.sin(b);
          }
          const nT = nx * tx + ny * ty + nz * tz, nR = nx * rx + ny * ry + nz * rz, nU = nx * ux + ny * uy + nz * uz;
          const eR = nR * cb + nU * sb, eU = nU * cb - nR * sb, nrm = Math.sqrt(nT * nT + eR * eR);
          const alpha = Math.atan2(nrm, eU);
          // velocidad de giro de U hacia la normal objetivo: el rolido (torsión) responde con KP; el cabeceo
          // (kapV) con la ganancia del tramo, más blanda en terreno común para que no sea un golpe de g
          // Ley de raíz (frenado constante): llega EXACTO al plano en distancia finita. Una cola exponencial
          // dejaría un lomo larguísimo de milésimas de radián que alcanza para tapar una curva lejana.
          const lin = 0.4 * alpha / ds;
          let w = Math.sqrt(2 * AL * alpha), wq = Math.sqrt(2 * kq * alpha);
          if (w > WMAX) w = WMAX;
          if (w > lin) w = lin;
          if (w < wq) wq = w;
          if (nrm > 1e-9) { qc = -wq * nT / nrm; pc = w * eR / nrm; }
          else { qc = 0; pc = alpha > 1 ? w : 0; }
          // Para que el eje no se salga del plano de la faceta mientras dobla con U inclinada (peralte, o en
          // plena transición): T' = kap·R + q·U perpendicular a la normal N  =>  q = -kap·(N·R)/(N·U).
          // Con el peralte real, no el pedido: si no, el eje ondula (pozo y después lomo) y tapa lo que sigue.
          if (nU > 0.5) qc -= ka * nR / nU;
        }
        if (qc > QMAX) qc = QMAX; else if (qc < QMIN) qc = QMIN;
        if (pc > PMAX) pc = PMAX; else if (pc < -PMAX) pc = -PMAX;
        let dq = qc - q, dp = pc - p;
        const mq = qRate * ds, mp = PRATE * ds;
        if (dq > mq) dq = mq; else if (dq < -mq) dq = -mq;
        if (dp > mp) dp = mp; else if (dp < -mp) dp = -mp;
        const q1 = q + dq, p1 = p + dp;

        // rotación exacta de la terna: F' = exp(A)·F, A = [[0,a,b],[-a,0,c],[-b,-c,0]]
        const a = 0.5 * (ka + kb) * ds, b = 0.5 * (q + q1) * ds, c = -0.5 * (p + p1) * ds;
        const aa = a * a, bb = b * b, cc = c * c, al2 = aa + bb + cc;
        const s1 = 1 - al2 / 6 + al2 * al2 / 120, s2 = 0.5 - al2 / 24 + al2 * al2 / 720;
        const m11 = 1 - s2 * (aa + bb), m12 = s1 * a - s2 * b * c, m13 = s1 * b + s2 * a * c;
        const m31 = -s1 * b + s2 * a * c, m32 = -s1 * c - s2 * a * b;
        let Tx = m11 * tx + m12 * rx + m13 * ux, Ty = m11 * ty + m12 * ry + m13 * uy, Tz = m11 * tz + m12 * rz + m13 * uz;
        let Ux = m31 * tx + m32 * rx + (1 - s2 * (bb + cc)) * ux, Uy = m31 * ty + m32 * ry + (1 - s2 * (bb + cc)) * uy,
          Uz = m31 * tz + m32 * rz + (1 - s2 * (bb + cc)) * uz;
        // reortonormalizar (T manda; R = T × U)
        let inv = 1 / Math.sqrt(Tx * Tx + Ty * Ty + Tz * Tz);
        Tx *= inv; Ty *= inv; Tz *= inv;
        const d = Ux * Tx + Uy * Ty + Uz * Tz;
        Ux -= d * Tx; Uy -= d * Ty; Uz -= d * Tz;
        inv = 1 / Math.sqrt(Ux * Ux + Uy * Uy + Uz * Uz);
        Ux *= inv; Uy *= inv; Uz *= inv;
        // avance: ds a lo largo de la bisectriz de T viejo y nuevo (igual que el mapa plano)
        let mx = tx + Tx, my = ty + Ty, mz = tz + Tz;
        inv = ds / Math.sqrt(mx * mx + my * my + mz * mz);
        px += mx * inv; py += my * inv; pz += mz * inv;
        tx = Tx; ty = Ty; tz = Tz; ux = Ux; uy = Uy; uz = Uz;
        rx = ty * uz - tz * uy; ry = tz * ux - tx * uz; rz = tx * uy - ty * ux;
        q = q1; p = p1;
        k++;
        if (strict && (py < yLo || py > yHi)) { simFail = 1; return false; }
        if (k % SUB === 0) {
          const m = k / SUB, j = m & (CQN - 1);
          CQX[j] = px; CQY[j] = py; CQZ[j] = pz;
          if (strict && !clearOK(m, px, py, pz)) { simFail = 2; return false; }
        }
        // (la cola también se escribe: el chequeo de visibilidad la usa como continuación supuesta; solo queda
        // confirmado lo que está hasta k3 + progN)
        const j = k & mask;
        PX[j] = px; PY[j] = py; PZ[j] = pz; TX[j] = tx; TY[j] = ty; TZ[j] = tz;
        RX[j] = rx; RY[j] = ry; RZ[j] = rz; UX[j] = ux; UY[j] = uy; UZ[j] = uz;
        KV[j] = q; TW[j] = p;
        // concavidad: persigue su objetivo con pendiente y "aceleración" acotadas; nunca más que BOWL_EDGE·ancho
        {
          const e = bwT - bw, ae = e < 0 ? -e : e;
          let vd = Math.sqrt(2 * BOWL_ACC * ae);
          if (vd > BOWL_SLOPE) vd = BOWL_SLOPE;
          if (vd > 0.4 * ae / ds) vd = 0.4 * ae / ds;
          if (e < 0) vd = -vd;
          let dv = vd - bwV;
          const m = 1.6 * BOWL_ACC * ds;
          if (dv > m) dv = m; else if (dv < -m) dv = -m;
          bwV += dv; bw += bwV * ds;
          if (bw < 0 || (ae < 1e-4 && bwV < 1e-5 && bwV > -1e-5)) { bw = bwT; bwV = 0; }      // llega exacto
          const bcap = BOWL_EDGE * HW[j];
          BW[j] = bw < bcap ? bw : bcap;
        }
        if (i === total - 1) save(S1);
        if (tail && flatFrom < 0 && bw === 0 && q < 1e-7 && q > -1e-7 && p < 1e-7 && p > -1e-7 && (progBase === 1 ? uy < -0.999999 : uy > 0.999999)) flatFrom = k;
        // la cola tiene que caber con margen en la banda de altura y terminar a nivel: es lo que garantiza que
        // "volver a nivel" siempre sea una salida válida para la sección siguiente
        if (tail && (i === maxI - 1 ? ty > 0.06 || ty < -0.06 : py < yLo + 6 || py > yHi - 6)) { simFail = 1; return false; }
        // ...y tiene que quedar a nivel enseguida (TAILC muestras): así todo lo que esa vuelta a nivel podría
        // tapar cae dentro de lo que se valida acá, y "volver a nivel" queda garantizado también en visibilidad.
        // De un plano empinado solo se sale entonces cuesta abajo (compresión); un lomo largo no pasa.
        if (i === total + TAILC && progBase !== 1 && (uy < 0.99995 || ty > 0.01 || ty < -0.01)) { simFail = 1; return false; }
      }
      if (!strict) return true;
      // ya a nivel: sondear PROBEN muestras más en horizontal (barato) para ver venir un obstáculo con distancia
      // suficiente para pasarlo por arriba o por abajo
      let h = Math.hypot(tx, tz), cx = tx / h, cz = tz / h, x = px, z = pz;
      for (let n = 0; n < PROBEN; n++, k++) {
        // (cabeza abajo, la curva del mapa plano gira al revés en el mundo)
        const a = (uy < 0 ? -0.5 : 0.5) * (KAP[k & mask] + KAP[(k + 1) & mask]) * ds, ca = 1 - 0.5 * a * a, nx_ = cx * ca - cz * a, nz_ = cz * ca + cx * a;
        h = ds / Math.hypot(cx + nx_, cz + nz_);
        x += (cx + nx_) * h; z += (cz + nz_) * h;
        h = 1 / Math.hypot(nx_, nz_); cx = nx_ * h; cz = nz_ * h;
        if ((k + 1) % SUB === 0) {
          const m = (k + 1) / SUB, j = m & (CQN - 1);
          CQX[j] = x; CQY[j] = py; CQZ[j] = z;
          if (!clearOK(m, x, py, z)) { if (noProbe) break; simFail = 2; return false; }
        }
      }
      if (visOn) {
        if (prof) { const t0 = performance.now(), ok = visOK(k3 + total + TAILN); tVis += performance.now() - t0; nSim++; if (!ok) { simFail = 4; return false; } }
        else if (!visOK(k3 + total + TAILN)) { simFail = 4; return false; }
      }
      return true;
    }

    // ---------- visibilidad
    // ¿Se ve el eje en kt (a TGT_H de la superficie) desde el ojo en (ke, dE, EYE_H)? Lo tapa cualquier sección de
    // la cinta entre ambos que el rayo cruce por debajo de la superficie dentro del ancho (|d| < VIS_HALF).
    let eyeH = EYE_H, tgtH = TGT_H, latPad = 0, bowlK = 1;
    let rayRam = null;          // ramal candidato que cuenta como parte de la cinta al tirar rayos (ver 6)
    function rayClear(ke, dE, kt, st, near) {
      let i = ke & mask;
      const eh = eyeH + (dE === 0 ? 0 : secH(BW[i], HW[i], dE));       // el ojo va sobre la superficie cóncava
      const ex = PX[i] + dE * RX[i] + eh * UX[i], ey = PY[i] + dE * RY[i] + eh * UY[i], ez = PZ[i] + dE * RZ[i] + eh * UZ[i];
      i = kt & mask;
      const dx = PX[i] + tgtH * UX[i] - ex, dy = PY[i] + tgtH * UY[i] - ey, dz = PZ[i] + tgtH * UZ[i] - ez;
      if (dx * dx + dy * dy + dz * dz > SIGHT_MAX * SIGHT_MAX) return false;
      const mEnd = near > 0 && ke + 1 + near < kt ? ke + 1 + near : kt;     // near: solo las secciones pegadas al ojo
      for (let m = ke + 1; m < mEnd; m += st) {
        i = m & mask;
        const den = dx * TX[i] + dy * TY[i] + dz * TZ[i];
        if (den < 1e-9 && den > -1e-9) continue;
        const wx = PX[i] - ex, wy = PY[i] - ey, wz = PZ[i] - ez;
        const t = (wx * TX[i] + wy * TY[i] + wz * TZ[i]) / den;
        if (t <= 0 || t >= 1) continue;
        const qx = t * dx - wx, qy = t * dy - wy, qz = t * dz - wz;
        const hh = qx * UX[i] + qy * UY[i] + qz * UZ[i], b = BW[i];
        if (b === 0 ? hh >= -0.02 : hh >= b * (rayRam === null ? 4 : 9)) continue;      // (ni la pared de la sección más cóncava llega ahí)
        if (hh < -40) continue;
        const lat = qx * RX[i] + qy * RY[i] + qz * RZ[i], lim = HW[i] + RUNOFF + latPad;
        if (rayRam !== null && m > rayRam.k0 && m < rayRam.kF) {           // con un ramal al costado la cinta es más ancha de ese lado
          const ext = HW[i] + R_WALL1 + ramJ(rayRam, m);
          if (rayRam.side > 0 ? lat >= ext || lat <= -lim : lat >= lim || lat <= -ext) continue;
        } else
        if (lat >= lim || lat <= -lim) continue;
        if (b === 0 || hh < secH(b, HW[i], lat) * bowlK - 0.02) return false;
      }
      return true;
    }
    // altura de la sección a d del eje: parábola hasta el borde del asfalto y recta (misma pendiente) hasta la pared
    function secH(b, hw, d) {
      if (d < 0) d = -d;
      return d <= hw ? b * d * d / (hw * hw) : b * (2 * d / hw - 1);
    }
    function secS(b, hw, d) {
      return d > hw ? 2 * b / hw : d < -hw ? -2 * b / hw : 2 * b * d / (hw * hw);
    }
    // metros de pista visibles de corrido hacia adelante desde la muestra k (ojo al centro). Solo para tests.
    function sight(k) {
      k = Math.floor(k);
      if (k < firstK) k = firstK; else if (k > lastK) k = lastK;
      let j = k + 2;
      for (; j <= lastK && (j - k) * ds <= SIGHT_MAX; j += 2) if (!rayClear(k, 0, j, 1)) break;
      const d = (j - 2 - k) * ds + ds;
      return d > SIGHT_MAX ? SIGHT_MAX : d;
    }

    // Perfil de velocidad sobre la trazada en la ventana del director [k3 - BACK, k3 + LOOKN): VW[k - k3 + BACK].
    // kvEnd: hasta dónde vale el kapV de los buffers (más allá se supone plano); -1 = todo plano.
    const CKL = new Float64Array(BACK + LOOKN + 4), CSG = new Float64Array(BACK + LOOKN + 4);
    const VF = new Float64Array(BACK + LOOKN + 4), VR = new Float64Array(BACK + LOOKN + 4);
    let ctxLo = 0, ctxHi = 0;
    function ctxLine() {
      ctxLo = k3 - BACK > 1 ? k3 - BACK : 1; ctxHi = k3 + LOOKN - 3;
      let i = (ctxLo - 1) & mask, d = LINE[i], th = TH[i];
      let x0 = X[i] - d * Math.sin(th), z0 = Z[i] + d * Math.cos(th);
      i = ctxLo & mask; d = LINE[i]; th = TH[i];
      let x1 = X[i] - d * Math.sin(th), z1 = Z[i] + d * Math.cos(th);
      for (let k = ctxLo; k <= ctxHi; k++) {
        i = (k + 1) & mask; d = LINE[i]; th = TH[i];
        const x2 = X[i] - d * Math.sin(th), z2 = Z[i] + d * Math.cos(th);
        const ax = x1 - x0, az = z1 - z0, bx = x2 - x1, bz = z2 - z1, cx = x2 - x0, cz = z2 - z0;
        const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz), o = k - k3 + BACK;
        CKL[o] = 2 * (ax * bz - az * bx) / (la * lb * Math.sqrt(cx * cx + cz * cz));
        CSG[o] = lb;
        x0 = x1; z0 = z1; x1 = x2; z1 = z2;
      }
    }
    function speedWindow(VW, kvEnd) {
      let v = VCAP;
      for (let k = ctxHi; k >= ctxLo; k--) {
        const o = k - k3 + BACK, j = k & mask, kv = k <= kvEnd ? KV[j] : 0;
        const vl = latLimit(CKL[o], kv, k <= kvEnd && k <= lineFinal ? secS(BW[j], HW[j], LINE[j]) : 0);
        if (k === ctxHi) v = vl;
        else {
          let gn = G + (kv < 0 ? CREST_K * kv : kv) * v * v;
          gn = gn < GN_MIN ? GN_MIN : gn > GN_MAX ? GN_MAX : gn;
          const ab = 0.9 * MU * (gn + AERO * v * v) + 0.00098 * v * v;
          const vb = Math.sqrt(v * v + 2 * ab * CSG[o]);
          v = vl < vb ? vl : vb;
        }
        VW[o] = v;
      }
    }
    // Regla: toda frenada (vlim cae más de VIS_DROP) cuyo vértice queda entre k3 y simEnd tiene que haber tenido
    // la curva (entrada..vértice) a la vista desde VIS_T segundos antes del punto de frenada, para ojos al centro
    // y a ±4 m. Se evalúa con la velocidad real de la candidata (su kapV) y su cola como continuación.
    function visOK(simEnd) {
      speedWindow(VR, simEnd);
      const off = BACK - k3;
      for (let ka = Math.max(k3, visSkip, visFrom) + 1; ka <= simEnd - 4; ka++) {
        const va = VR[ka + off];
        if (!(va < VR[ka - 1 + off] && va <= VR[ka + 1 + off])) continue;
        let kb = ka;
        while (kb > ctxLo && VR[kb - 1 + off] > VR[kb + off]) kb--;
        if (va >= (1 - VIS_DROP) * VR[kb + off]) continue;
        const sg = KAP[ka & mask] < 0 ? -1 : 1;
        let kt = ka;
        while (kt > kb && KAP[(kt - 1) & mask] * sg > 1 / 400) kt--;
        let ke = kb, t = 0;
        // (el margen sobre los 2.5 s de la regla no puede pedir ver más lejos que el alcance)
        while (ke > ctxLo && t < VIS_T && (ka - ke) * ds < SIGHT_MAX - 12) { t += ds / VR[ke + off]; ke--; }
        // El ojo recorre la ventana (de lo más lejano, que es lo que más falla, a lo más cercano) y mira la
        // entrada, dos puntos intermedios y el vértice. Con el ojo y el objetivo MÁS BAJOS que la regla (margen:
        // lo que pasa raspando con 0.75/0.3 acá no pasa, y un tapón angosto no se escapa entre dos muestras).
        // (si toda la ventana cae donde la cola ya es un plano liso, no hay nada que pueda tapar)
        if (flatFrom >= 0 && ke >= flatFrom) continue;
        if (zoneRays(ke, kb, kt, ka) >= 0) return false;
      }
      return true;
    }
    // Rayos de una frenada: -1 si se ve todo, o el ojo desde el que algo no se ve.
    // Secciones tapadoras de a una: mirando a través de una horquilla el rayo cruza la cinta casi de costado y
    // lo que tapa (el borde de un tramo rolando, de una sección cóncava) puede ser una sola muestra.
    function zoneRays(ke, kb, kt, ka) {
      const st = Math.max(4, Math.ceil((kb - ke) / 16)), k1 = kt + Math.round((ka - kt) / 3), k2 = kt + Math.round(2 * (ka - kt) / 3);
      eyeH = VIS_EYE; tgtH = VIS_TGT; latPad = 1; bowlK = 1.25;
      let bad = -1;
      for (let eye = ke; bad < 0; eye += st) {
        if (eye > kb) eye = kb;
        if (!(rayClear(eye, 0, ka, 2) && rayClear(eye, 0, kt, 2) && rayClear(eye, 0, k1, 2) && rayClear(eye, 0, k2, 2) &&
          rayClear(eye, 4, ka, 2) && rayClear(eye, -4, ka, 2) && rayClear(eye, 4, kt, 2) && rayClear(eye, -4, kt, 2) &&
          rayClear(eye, 4, k1, 2) && rayClear(eye, -4, k1, 2) && rayClear(eye, 4, k2, 2) && rayClear(eye, -4, k2, 2))) bad = eye;
        if (eye === kb) break;
      }
      // Campo cercano, ojo por ojo: dentro de una curva cerrada el rayo sale casi de costado y lo puede tapar
      // el escape de adentro apenas inclinado, durante una o dos muestras del ojo nada más.
      // (solo donde de verdad se mira de costado: el vértice a más de ~45° del rumbo del ojo)
      const ia = ka & mask, ax = PX[ia], ay = PY[ia], az = PZ[ia];
      for (let eye = ke; bad < 0 && eye <= kb; eye++) {
        const i = eye & mask, dx = ax - PX[i], dy = ay - PY[i], dz = az - PZ[i], al = dx * TX[i] + dy * TY[i] + dz * TZ[i];
        if (al > 0 && al * al > 0.5 * (dx * dx + dy * dy + dz * dz)) continue;
        if (!(rayClear(eye, 0, ka, 1, 20) && rayClear(eye, 4, ka, 1, 20) && rayClear(eye, -4, ka, 1, 20) &&
          rayClear(eye, 0, kt, 1, 20) && rayClear(eye, 4, kt, 1, 20) && rayClear(eye, -4, kt, 1, 20))) bad = eye;
      }
      eyeH = EYE_H; tgtH = TGT_H; latPad = 0; bowlK = 1;
      return bad;
    }

    // ---------- director
    const LKA = new Float64Array(LOOKN + 2), LTH = new Float64Array(LOOKN + 2);
    const PCS = new Float64Array(LOOKN + 2), PSN = new Float64Array(LOOKN + 2), SAB = new Float64Array(LOOKN + 2);
    let base = 0, ceilLeft = 0, calm = 0, started = false;
    const r3 = (a, b) => a + (b - a) * rnd3();
    const GENT = 1 / 300;       // "arena": |kap| por debajo de esto (los curvones de arena son R >= 320)

    function gentleStart(len, tol, minStart, maxStart) {
      let run = 0;
      for (let i = minStart; i < LOOKN; i++) {
        if (LKA[i] <= tol) run++; else run = 0;
        if (run >= len) { const s = i - len + 1; return s <= maxStart ? s : -1; }
        if (i - run > maxStart) return -1;
      }
      return -1;
    }
    function gentleLen(s, tol) {
      let i = s;
      while (i < LOOKN && LKA[i] <= tol) i++;
      return i - s;
    }
    // dirección (relativa al rumbo en i0) del desplazamiento neto del trazado plano entre i0 e i1
    function beta0(i0, i1) {
      if (i1 > LOOKN) i1 = LOOKN;
      if (i0 >= i1) return 0;
      const c = PCS[i1] - PCS[i0], s = PSN[i1] - PSN[i0];
      return c * c + s * s < 1 ? 0 : Math.atan2(s, c) - LTH[i0];
    }
    const loopN = (qq, pp) => Math.round(2 * Math.PI / (Math.sqrt(qq * qq + pp * pp) * ds));

    // arma la movida `id` desde la muestra k3. maxN acota el largo (hay una arena cerca). Devuelve false si no aplica.
    let curId = 0;
    function build(id, maxN, need) {
      curId = id; progAlias = -1; progBowl = id === M_LEVEL ? 0 : -1;
      nSt = 0; progN = 0; progBase = base; progEvent = 0; progCeil = 0;
      buildKQ = id === M_HILL ? AQ_MID : id === M_LEVEL || (id >= M_LOOP && id !== M_KEEP) ? AL : AQ_SOFT;
      const y = S0[1], upright = S0[10] > 0.95 && Math.abs(S0[4]) < 0.2;
      const climbSign = () => (rnd3() < 0.5 + 0.48 * need ? 0 : Math.PI);     // 0 = sube, pi = baja
      // Los cambios de faceta (lomos, rolidos) solo se ven venir si caen en tramos "libres": fuera de la ventana
      // de visibilidad de cualquier frenada. Por eso todo corte de tramo se ajusta a un borde libre (snapB), y si
      // la sección arranca dentro de una ventana, primero sigue como venía hasta el próximo borde.
      // Visibilidad por construcción. Sobre un plano (cualquiera: inclinado, pared, techo) la pista se ve entera;
      // lo que tapa son los CAMBIOS de plano (lomos, rolidos). Así que todo cambio arranca en un borde libre
      // (fuera de la ventana de visibilidad de cualquier frenada) que tenga tramo libre suficiente para
      // terminarlo, y toda sección termina en un borde desde el que se pueda volver a nivel (la cola).
      // Dentro de una ventana (no libre) solo vale arrancar ya con lo que entra en compresión; lo demás sigue
      // como venía hasta el próximo borde libre.
      const now = preB > 0 && (id === M_CEIL_HOLD || ((id === M_GENTLE || id === M_HILL || id === M_BOWL || id === M_WALL) && rnd3() < 0.6));
      const pre = now ? 0 : preB, fl0 = freeLen(pre);
      if (pre > 0) keep(pre);
      const gc = Math.acos(S0[15] > 1 ? 1 : S0[15] < -1 ? -1 : S0[15]);        // inclinación del plano que trae
      // muestras libres que pide un cambio de plano de d rad (con frenado a) del que `crest` rad son lomo
      const lenFor = (d, a, crest) => Math.max(NS(Math.sqrt(2 * d / a)) + 12, NS(crest / 0.0026) + 8);
      // ¿Se puede entrar acá al plano (beta, gamma)? Sí si el cambio es en compresión (la normal nueva no se
      // inclina hacia adelante: no hay lomo) o si el tramo libre alcanza para terminarlo.
      const fits = (beta, gamma, a) => {
        let d = gamma + gc, c = Math.cos(beta) < 0.2 || gc > 0.05 ? d : 0;
        if (pre === 0) {
          let h = Math.hypot(S0[3], S0[5]), ax = S0[18], az = S0[19];
          if (h > 0.3) { ax = S0[3] / h; az = S0[5] / h; }
          const cb = Math.cos(beta), sb = Math.sin(beta), sg = Math.sin(gamma);
          const mx = -sg * (cb * ax - sb * az), my = Math.cos(gamma), mz = -sg * (cb * az + sb * ax);
          const dot = mx * S0[14] + my * S0[15] + mz * S0[16];
          d = Math.acos(dot > 1 ? 1 : dot < -1 ? -1 : dot);
          c = mx * S0[3] + my * S0[4] + mz * S0[5];       // > 0: la normal nueva se inclina hacia adelante = lomo
          c = c > 0.02 ? Math.asin(c > 1 ? 1 : c) : 0;
        }
        return c === 0 || fl0 >= lenFor(d, a, c);
      };
      // Elige rumbo (beta) y final (e) para un plano de inclinación gam que arranca en pre. El final vale si ahí
      // la pista va cuesta abajo sobre el plano (volver a nivel es compresión) o si es un borde libre con lugar
      // para el lomo. Entre los válidos prefiere el que lleva la altura hacia donde hace falta. -1 si no hay.
      let plB = 0;
      const pickPlane = (gam, a, oMin, oMax, bMax) => {
        let best = -1, bs = -1e9;
        const sg = Math.sin(gam), hi = Math.min(pre + oMax, maxN, LOOKN - 4);
        for (let t = 0; t < 7; t++) {
          const beta = r3(-bMax, bMax);
          if (!fits(beta, gam, a)) continue;
          const az = LTH[pre] + beta, cz = Math.cos(az), sz = Math.sin(az);
          // candidatos a final: una grilla (j < 0) y después los bordes libres
          for (let e = pre + oMin, j = -1; ; ) {
            let free = 0;
            if (j < 0 && e > hi) j = 0;
            if (j >= 0) {
              while (j < nB && (BDI[j] < pre + oMin || BDI[j] > hi)) j++;
              if (j >= nB) break;
              e = BDI[j]; free = BDL[j]; j++;
            }
            const ce = Math.cos(LTH[e] - az);
            const cr = ce > 0 ? Math.asin(sg * ce) : 0;       // lomo que haría falta para volver a nivel ahí
            // (de un plano casi vertical hay que salir bien de frente hacia abajo: de costado sería un rolido largo)
            // (...o rolando, si ahí va de costado por la pared y hay tramo libre para el rolido)
            if (ce <= (gam > 1.1 ? -0.6 : -0.25) || (free > 0 && (gam <= 1.1 ? cr <= 0.4 && free >= lenFor(gam, AL, cr) : ce < 0.3 && ce > -0.6 && free >= lenFor(gam, AL, 0) + 12))) {
              const dy = sg * ds * ((PCS[e] - PCS[pre]) * cz + (PSN[e] - PSN[pre]) * sz);
              const s = need * (dy > 120 ? 120 : dy < -120 ? -120 : dy) / 40 + r3(0, 2) + (free > 0 ? 0.5 : 0);
              if (s > bs) { bs = s; best = e; plB = beta; }
            }
            if (j < 0) e += 18;
          }
        }
        return best;
      };
      switch (id) {
        case M_KEEP: {
          if (pre > 0) return true;
          let e = snapB(NS(r3(160, 420)), NS(100), Math.min(NS(640), maxN), 0);
          if (gc > 0.02) {
            // seguir sobre el plano inclinado hasta un final del que se pueda salir
            const g1 = Math.hypot(S0[14], S0[16]), h = Math.hypot(S0[3], S0[5]);
            if (g1 < 1e-6 || h < 0.3) return false;
            const ux = -S0[14] / g1, uz = -S0[16] / g1, ax = S0[3] / h, az = S0[5] / h;
            const beta = Math.atan2(-ux * az + uz * ax, ux * ax + uz * az);
            let best = -1, bs = -1e9;
            for (let c = NS(120); c <= Math.min(NS(640), maxN); c += 16) {
              if (Math.cos(LTH[c] - beta) > -0.25) continue;
              const s = r3(0, 1) - Math.abs(c - e) / 150;
              if (s > bs) { bs = s; best = c; }
            }
            if (best < 0 && gc <= 0.3) best = snapB(e, NS(100), Math.min(NS(640), maxN), lenFor(gc, AL, gc));
            if (best < 0) return false;
            e = best;
          }
          keep(e);
          return true;
        }
        case M_LEVEL: {
          const e = snapB(pre + NS(200), pre + NS(110), Math.min(pre + NS(360), maxN), 0);
          facet(e - pre, 0, 0, GAIN0); progBase = 0; return true;
        }
        case M_GENTLE: case M_BOWL: case M_OFFC: {
          const g = id === M_BOWL ? r3(2.4, 3.4) : id === M_OFFC ? -1.2 : GAIN0;
          let gam = maxN < SECN ? r3(0, 0.06) : id === M_GENTLE ? r3(0.06, 0.34) : r3(0, 0.14);
          for (let t = 0; t < 2; t++, gam *= 0.5) {
            const e = pickPlane(gam, AQ_SOFT, NS(120), NS(480), Math.PI);
            if (e < 0) continue;
            if (id !== M_GENTLE) {
              let mk = 0;
              for (let i = pre + 10; i < e; i++) if (LKA[i] > mk) mk = LKA[i];
              if (mk < 1 / 220 || (id === M_BOWL && mk > 1 / 36)) return false;
            }
            facet(e - pre, plB, gam, g);
            if (id === M_GENTLE && gam > 0.17 && Math.abs(Math.sin(plB)) > 0.8) progAlias = M_SIDE;
            return true;
          }
          return false;
        }
        case M_CRESTS: {
          // lomadas: solo donde no hay ninguna frenada a la vista
          const lim = Math.min(maxN, pre + fl0 - NS(80));
          let sgn = climbSign(), o = pre;
          for (let i = 0; i < 5; i++) {
            const n = NS(r3(100, 190));
            if (o + n > lim) break;
            facet(n, beta0(o, o + n) + sgn + r3(-0.25, 0.25), r3(0.14, 0.32), GAIN0);
            o += n; sgn = Math.PI - sgn;
          }
          return o - pre >= NS(190);
        }
        case M_HILL: {
          // ladera: un plano empinado fijo en el mundo sobre el que se dibuja lo que venga. Las curvas sobre el
          // plano se ven enteras, y una horquilla convierte la trepada en bajada.
          let g1 = r3(0.35, 1.1);
          for (let t = 0; t < 3; t++, g1 *= 0.65) {
            if (g1 < 0.24) break;
            const e = pickPlane(g1, AQ_MID, NS(200), NS(800), Math.PI);
            if (e < 0) continue;
            facet(e - pre, plB, g1, GAIN0);
            if (Math.abs(Math.sin(plB)) > 0.85) progAlias = M_SIDE;
            progEvent = 1;
            return true;
          }
          return false;
        }
        case M_SIDE: {
          // ladera de costado: se entra rolando, así que solo en tramo libre
          const o = NS(r3(200, 440)), sd = (rnd3() < 0.5 ? 1 : -1) * r3(1.2, 1.9);
          let gam = r3(0.2, 0.55);
          for (let t = 0; t < 2; t++, gam *= 0.6) {
            if (fl0 < lenFor(gam + gc, AL, 0) + NS(30)) continue;
            const e = snapB(pre + o, pre + 0.6 * o, Math.min(pre + 1.8 * o, maxN), lenFor(gam, AL, 0));
            if (e < 0) continue;
            facet(e - pre, sd, gam, GAIN0);
            return true;
          }
          return false;
        }
        case M_LOOP: case M_CEIL_LOOP: {
          const inv = id === M_CEIL_LOOP;
          if (!inv && gc > 0.02 && fl0 < lenFor(gc, AL, gc)) return false;
          const s = gentleStart(loopN(1 / 70, 0) + 8, GENT, pre + (upright || inv ? NS(40) : NS(110)), pre + NS(230));
          if (s < 0) return false;
          const L = Math.min(gentleLen(s, GENT), freeLen(s)), Rmax = Math.min(120, (L - 8) * ds / (2 * Math.PI));
          if (Rmax < 70) return false;
          const R = r3(70, Rmax), qq = 1 / R, pp = (rnd3() < 0.5 ? 1 : -1) * r3(64, 80) * qq * qq / (2 * Math.PI);
          if (inv ? y - 2 * R < YLO + 12 : y + 2 * R > YHI - 12) return false;
          const qr = qq / 44, gam = inv ? Math.PI : 0, n = loopN(qq, pp);
          facet(s - pre, 0, gam, 0);
          body(n, qq, pp, qr, inv ? -1 : 1);
          facet(snapB(s + n + NS(110), s + n + NS(60), s + n + NS(300), 0) - s - n, 0, gam, 0, qr);
          progEvent = 1;
          return true;
        }
        case M_CORK: {
          if (gc > 0.02 && fl0 < lenFor(gc, AL, gc)) return false;
          const pp = (rnd3() < 0.5 ? 1 : -1) * 0.0116, n = Math.round(2 * Math.PI / (0.0116 * ds));
          const s = gentleStart(n + 4, 1 / 170, pre + (upright ? NS(40) : NS(110)), pre + NS(230));
          if (s < 0 || freeLen(s) < n) return false;
          facet(s - pre, 0, 0, 0);
          body(n, 0, pp, QRATE, 1);
          facet(snapB(s + n + NS(110), s + n + NS(60), s + n + NS(300), 0) - s - n, 0, 0, 0);
          progEvent = 1;
          return true;
        }
        case M_WALL: {
          const side = rnd3() < 0.5 ? 1 : -1;
          const u = rnd3(), gam = u < 0.6 ? Math.PI / 2 : u < 0.8 ? 1.15 : 1.95, roll = lenFor(gam, AL, 0) + NS(40);
          if (now || rnd3() < 0.5 || fl0 < roll + (gc > 0.02 ? lenFor(gc, AL, gc) : 0)) {
            // trepada de pared: se entra de frente, en compresión (un cuarto de caño), y la pista dibujada sobre
            // el plano vertical vuelve a bajar cuando dobla; se sale cuando va cuesta abajo
            if (gc > 0.05) return false;
            const gw = r3(1.2, 1.57), e = pickPlane(gw, AL, NS(180), NS(600), 0.95);
            if (e < 0) return false;
            facet(e - pre, plB, gw, 0);
            progEvent = 1;
            return true;
          }
          let o = snapB(pre + NS(r3(260, 520)), pre + roll + NS(40), Math.min(pre + NS(800), maxN), roll);
          if (o < 0) return false;
          // la pared es un plano vertical fijo: que el tramo no doble demasiado (subiría o bajaría sin control)
          if (Math.abs(LTH[o] - LTH[pre]) > 1.1 || SAB[o] - SAB[pre] > 3) return false;
          facet(o - pre, side * Math.PI / 2, gam, 0);
          if (gam === Math.PI / 2 && rnd3() < 0.5) {
            // giro en pared: recto en el plano, compresión que hace girar en el mundo
            const Rw = r3(80, 140), n = NS(r3(0.7, 1.6) * Rw);
            if (gentleLen(o, GENT) >= n && freeLen(o) >= n + NS(110) + roll) {
              body(n, 1 / Rw, 0, 1 / Rw / 40, 0);
              facet(NS(110), side * Math.PI / 2, gam, 0, 1 / Rw / 40);
              o += n + NS(110);
            }
          }
          facet(snapB(o + roll + NS(40), o + roll, o + roll + NS(260), 0) - o, 0, 0, 0);
          progEvent = 1;
          return progN <= maxN;
        }
        case M_CEIL_ROLL: {
          const side = rnd3() < 0.5 ? 1 : -1, o = pre + NS(105), roll = NS(Math.PI / 0.0118) + NS(90);
          if (fl0 < roll) return false;
          facet(NS(105), side * Math.PI / 2, Math.PI / 2, 0);
          facet(snapB(o + NS(r3(280, 420)), pre + roll, o + NS(640), 0) - o, 0, Math.PI, 0);
          progBase = 1; progEvent = 1; progCeil = NS(r3(60, 250));
          return true;
        }
        case M_CEIL_HALF: case M_OUT_HALF: {
          const out = id === M_OUT_HALF, R = r3(70, 115), qq = 1 / R, n = Math.round(Math.PI * R / ds);
          if (!out && gc > 0.02 && fl0 < lenFor(gc, AL, gc)) return false;
          const s = gentleStart(n + 6, GENT, pre + ((out ? S0[10] < -0.95 : upright) ? NS(36) : NS(110)), pre + NS(230));
          if (s < 0 || freeLen(s) < n) return false;
          if (out ? y - 2 * R < YLO + 12 : y + 2 * R > YHI - 12) return false;
          const pp = (rnd3() < 0.5 ? 1 : -1) * r3(0.0004, 0.0012), qr = qq / 44;
          facet(s - pre, 0, out ? Math.PI : 0, 0);
          body(n, qq, pp, qr, out ? -1 : 1);
          facet(snapB(s + n + NS(120), s + n + NS(70), s + n + NS(300), 0) - s - n, 0, out ? 0 : Math.PI, out ? 1 : 0, qr);
          progBase = out ? 0 : 1; progEvent = 1; progCeil = out ? 0 : NS(r3(60, 250));
          return true;
        }
        case M_CEIL_HOLD: {
          const e = snapB(pre + NS(r3(160, 320)), pre + NS(100), Math.min(pre + NS(520), maxN), 0);
          facet(e - pre, 0, Math.PI, S0[17]);
          return true;
        }
        case M_OUT_ROLL: {
          const side = rnd3() < 0.5 ? 1 : -1, o = pre + NS(105), roll = NS(Math.PI / 0.0118) + NS(90);
          if (fl0 < roll) return false;
          facet(NS(105), side * Math.PI / 2, Math.PI / 2, 0);
          facet(snapB(o + NS(280), pre + roll, o + NS(520), 0) - o, 0, 0, 0);
          progBase = 0; progEvent = 1;
          return true;
        }
      }
      return false;
    }

    // ---------- tramos libres y bordes (sobre la velocidad "plana": la trazada sin relieve)
    const FR = new Uint8Array(LOOKN + 4), BDI = new Int32Array(64), BDL = new Int32Array(64);
    let nB = 0, preB = 0;
    function findFree() {
      speedWindow(VF, -1);
      const off = BACK - k3, top = k3 + LOOKN;
      for (let i = 0; i <= LOOKN; i++) FR[i] = 1;
      for (let ka = ctxLo + 1; ka <= ctxHi - 2; ka++) {
        const va = VF[ka + off];
        if (!(va < VF[ka - 1 + off] && va <= VF[ka + 1 + off])) continue;
        let kb = ka;
        while (kb > ctxLo && VF[kb - 1 + off] > VF[kb + off]) kb--;
        if (va >= (1 - PLAN_DROP) * VF[kb + off]) continue;
        let ke = kb, t = 0;
        while (ke > ctxLo && t < PLAN_T) { t += ds / VF[ke + off]; ke--; }
        for (let k = ke > k3 ? ke : k3, e = ka + 2 < top ? ka + 2 : top; k <= e; k++) FR[k - k3] = 0;
      }
      nB = 0;
      for (let i = 0; i <= LOOKN - 40 && nB < 60;) {
        if (!FR[i]) { i++; continue; }
        let f1 = i;
        while (f1 <= LOOKN && FR[f1]) f1++;
        if (f1 - i >= 15) for (let b = i; (b === i || b <= f1 - 20) && nB < 60; b += 50) { BDI[nB] = b; BDL[nB] = f1 - b; nB++; }
        i = f1;
      }
      preB = 0;
      if (!FR[0]) {
        preB = NS(240);
        for (let j = 0; j < nB; j++) if (BDI[j] >= 1) { preB = BDI[j]; break; }
        if (preB > SECN - NS(120)) preB = SECN - NS(120);
      }
    }
    function freeLen(i) {
      let j = i;
      while (j <= LOOKN && FR[j]) j++;
      return j - i;
    }
    // borde libre cerca de o dentro de [lo, hi], prefiriendo los que tienen más tramo libre por delante;
    // si no hay ninguno devuelve o (acotado)
    function snapB(o, lo, hi, minFree) {
      let best = -1, bs = -1e9;
      for (let j = 0; j < nB; j++) {
        const b = BDI[j];
        if (b < lo || b > hi || BDL[j] < minFree) continue;
        const s = (BDL[j] < 150 ? BDL[j] : 150) - 0.15 * (b > o ? b - o : o - b);
        if (s > bs) { bs = s; best = b; }
      }
      if (best >= 0 || minFree > 0) return best;
      o = Math.round(o);
      return o > hi ? Math.floor(hi) : o < lo ? Math.ceil(lo) : o;
    }
    function keep(n) {
      if (n <= 0 || nSt >= PMAXST) return;
      stKind[nSt] = KEEP; stN[nSt] = n; nSt++; progN += n;
    }

    const candId = new Int8Array(16), candW = new Float64Array(16);
    let nCand = 0;
    function cand(id, w) { candId[nCand] = id; candW[nCand] = w; nCand++; }

    function accept(id) {
      if (opts.onSection) opts.onSection(k3, progN, MOVE_NAMES[id], visOn);
      load(S1); save(S0);
      k3 += progN;
      if (!visOn) visSkip = k3 + TAILN;      // lo que esta sección pudo tapar ya no tiene arreglo: no insistir
      visDone = k3 + TAILN - 4;
      if (base === 1 && progBase === 1 && id !== M_CEIL_ROLL && id !== M_CEIL_HALF) ceilLeft -= progN;
      if (progCeil) ceilLeft = progCeil;
      base = progBase;
      if (progEvent) calm = 1 + (rnd3() < 0.4 ? 1 : 0); else if (calm > 0) calm--;
      stats3.counts[progAlias >= 0 ? progAlias : id]++;
      stats3.sections++;
      updateSpheres();
    }

    function planSection() {
      const k0 = k3;
      ensureLine(k0 + LOOKN + 8);
      if (!started) {
        // la recta de largada: plana y recta
        started = true;
        save(S0);
        CQX[0] = px; CQY[0] = py; CQZ[0] = pz;
        nSt = 0; progN = 0; progBase = 0; progEvent = 0; progCeil = 0;
        facet(NS(START_M), 0, 0, 0);
        simulate(false);
        accept(M_LEVEL);
        return;
      }
      ctxLine();
      visOn = true; noProbe = false;
      findFree();
      // contexto: curvatura y rumbo planos de lo que viene
      const th0 = TH[k0 & mask];
      PCS[0] = 0; PSN[0] = 0; SAB[0] = 0;
      for (let i = 0; i <= LOOKN; i++) {
        const j = (k0 + i) & mask, kp = KAP[j], th = TH[j] - th0;
        LKA[i] = kp < 0 ? -kp : kp; LTH[i] = th;
        if (i < LOOKN) { PCS[i + 1] = PCS[i] + Math.cos(th); PSN[i + 1] = PSN[i] + Math.sin(th); SAB[i + 1] = SAB[i] + LKA[i] * ds; }
      }
      const y = S0[1];
      let need = (YMID - y) / 110;
      need = need > 1 ? 1 : need < -1 ? -1 : need;
      const hostN = loopN(1 / 70, 0) + 8;
      const hostAt = gentleStart(hostN, GENT, 0, SECN + NS(60));    // arena al alcance de esta sección
      const halfN = Math.round(Math.PI * 70 / ds) + 6;
      const halfAt = gentleStart(halfN, GENT, 0, NS(230));
      let maxN = SECN;
      nCand = 0;
      if (base === 1) {
        if (hostAt > NS(230)) maxN = hostAt - NS(50);
        if (ceilLeft > 0) {
          cand(M_CEIL_HOLD, 3);
          if (hostAt >= 0 && hostAt <= NS(230)) cand(M_CEIL_LOOP, 6);
          // (las salidas siempre a mano: si seguir en el techo choca más adelante, que pueda bajar a tiempo)
          cand(M_OUT_ROLL, 0.6);
          if (halfAt >= 0) cand(M_OUT_HALF, 0.8);
        } else {
          cand(M_OUT_ROLL, 2);
          if (halfAt >= 0) cand(M_OUT_HALF, 3);
          cand(M_CEIL_HOLD, 0.1);
        }
      } else if (hostAt >= 0 && hostAt <= NS(230)) {
        cand(M_LOOP, 7); cand(M_CORK, 3.5); cand(M_CEIL_HALF, 0.5); cand(M_WALL, 0.8); cand(M_HILL, 0.8);
      } else {
        // si viene una arena, lo que se elija tiene que terminar antes (y a nivel) para llegar derecho a ella
        if (hostAt > 0) maxN = hostAt - NS(50);
        cand(M_KEEP, S0[15] < 0.995 ? 2.5 : 0.5);      // seguir sobre el plano que trae
        const big = freeLen(preB) >= NS(270);
        if (preB > NS(120)) { /* falta para el próximo borde libre: seguir como viene */ }
        else if (calm > 0 || maxN < NS(330)) {
          cand(M_GENTLE, 3); cand(M_CRESTS, big ? 6 : 1); cand(M_BOWL, 1.6); cand(M_SIDE, big ? 3 : 1); cand(M_OFFC, 0.5); cand(M_HILL, 1.2);
        } else {
          // los tramos libres largos son escasos: ahí van primero lo que solo entra ahí (lomadas, rolidos)
          cand(M_HILL, 4); cand(M_WALL, big ? 6 : 4); cand(M_BOWL, 2); cand(M_CRESTS, big ? 6 : 1);
          cand(M_SIDE, big ? 3 : 1); cand(M_GENTLE, 1); cand(M_OFFC, 0.6);
          if (hostAt < 0) { cand(M_CEIL_ROLL, big ? 1.5 : 0.3); if (halfAt >= 0) cand(M_CEIL_HALF, 0.6); }
        }
      }
      // hasta 6 candidatas en orden aleatorio ponderado
      for (let t = 0; t < 6 && nCand > 0; t++) {
        let tot = 0;
        for (let i = 0; i < nCand; i++) tot += candW[i];
        let u = rnd3() * tot, c = 0;
        for (; c < nCand - 1; c++) if ((u -= candW[c]) <= 0) break;
        const id = candId[c];
        nCand--; candId[c] = candId[nCand]; candW[c] = candW[nCand];
        stats3.tried[id]++;
        if (!build(id, maxN, need) || progN < 24) continue;
        // Concavidad de la sección para este tramo. El borde levantado tapa lo que se mira cruzando una curva,
        // así que el medio caño va donde no hay frenadas a la vista; en el resto, nada o apenas insinuado (y
        // la validación de visibilidad, que conoce la sección, tiene la última palabra).
        if (id !== M_KEEP && id !== M_CEIL_HOLD) {
          const u = rnd3(), open = freeLen(preB) >= progN - preB;
          progBowl = open ? (u < 0.4 ? 0 : u < 0.7 ? r3(0.1, 0.35) : u < 0.9 ? r3(0.4, 0.9) : r3(1.1, BOWL_MAX))
            : (u < 0.75 ? 0 : r3(0.08, 0.25));
        }
        stats3.built[id]++;
        if (simulate(true)) { accept(id); return; }
        if (simFail === 1) stats3.failAlt++; else if (simFail === 2) stats3.failClear++; else if (simFail === 4) stats3.failVis++; else stats3.failReq++;
        stats3.failBy[id * 5 + simFail]++;
      }
      // Último recurso: volver a nivel (su altura ya fue validada como cola de la sección anterior) y, si a nivel
      // se acerca a otra parte de la pista, esquivar por arriba o por abajo. Segunda vuelta con el umbral de
      // distancia ajustado (CTHR_MIN: sin el margen holgado de submuestreo, sigue dando >= 45 m reales).
      // Si ni así (encerrada entre dos tramos viejos: ~1 vez cada 10.000 km), se va aflojando el umbral para
      // quedarse con el cruce más holgado posible: es solo visual, la física vive en el mapa plano.
      // Antes de todo eso, lo que no cambia de plano: en el techo, seguir en el techo; en el piso, volver a
      // nivel o seguir sobre el plano que trae. Recién si nada de eso vale se cede en visibilidad (visForced).
      let visFail = false;
      const pre0 = preB;
      for (let pass = 0; pass < 3; pass++) {
        // 0: como siempre; 1: sin exigir el sondeo lejano (el obstáculo queda a ~1 km: hay tiempo para que una
        // sección siguiente lo esquive viéndolo venir); 2: además con el umbral de distancia ajustado
        noProbe = pass > 0;
        cthr2 = pass === 2 ? CTHR_MIN * CTHR_MIN : CTHR * CTHR;
        // lo mínimo es exactamente la continuación que validó la sección anterior: en el techo, seguir un
        // poco más en el techo; en el piso, volver a nivel ya
        // (misma geometría que ya se validó: solo hace falta mirar las frenadas nuevas, más allá de visDone)
        preB = 0;
        if (base === 1) {
          nSt = 0; progN = 0; progBase = 1; progEvent = 0; progCeil = 0; buildKQ = AL; curId = M_CEIL_HOLD; progAlias = -1; progBowl = 0;
          facet(NS(200), 0, Math.PI, S0[17]);
          visFrom = visDone;
          const ok = simulate(true);
          visFrom = 0;
          if (ok) { cthr2 = CTHR * CTHR; if (pass) stats3.escapes++; accept(M_CEIL_HOLD); return; }
          visFail = visFail || simFail === 4;
        }
        build(M_LEVEL, SECN, need);
        if (base === 0) visFrom = visDone;
        const ok = simulate(true);
        visFrom = 0;
        if (ok) { cthr2 = CTHR * CTHR; if (pass) stats3.escapes++; accept(M_LEVEL); return; }
        visFail = visFail || simFail === 4;
        preB = pre0;
        if (base === 0) {
          if (preB > 0) {
            build(M_LEVEL, SECN, need);
            if (simulate(true)) { cthr2 = CTHR * CTHR; if (pass) stats3.escapes++; accept(M_LEVEL); return; }
            visFail = visFail || simFail === 4;
          }
          build(M_KEEP, SECN, need);
          if (simulate(true)) { cthr2 = CTHR * CTHR; if (pass) stats3.escapes++; accept(M_KEEP); return; }
          visFail = visFail || simFail === 4;
        }
      }
      cthr2 = CTHR * CTHR; noProbe = false;
      // Esquivar viendo: laderas (se entra en compresión, se sale cuesta abajo), primero para el lado que pide
      // la altura y después para el otro. Solo desde el piso.
      if (base === 0) {
        for (let t = 0; t < 14; t++) {
          if (!build(M_HILL, SECN, (t < 9) === (need >= 0) ? 1 : -1) || progN < 24) continue;
          progBowl = 0;
          if (simulate(true)) { stats3.escapes++; accept(progAlias >= 0 ? progAlias : M_HILL); return; }
        }
      }
      // Encerrada (pasa sobre todo en el techo, donde no hay cómo esquivar viendo): antes que dejar una frenada a
      // ciegas se acepta un cruce más justo con otra parte de la pista, que es solo visual.
      for (let pass = 2; pass < ESC_THR.length; pass++) {
        noProbe = true; preB = 0; cthr2 = ESC_THR[pass] * ESC_THR[pass];
        if (base === 1) {
          nSt = 0; progN = 0; progBase = 1; progEvent = 0; progCeil = 0; buildKQ = AL; curId = M_CEIL_HOLD; progAlias = -1; progBowl = 0;
          facet(NS(200), 0, Math.PI, S0[17]);
          visFrom = visDone;
        } else { build(M_LEVEL, SECN, need); visFrom = visDone; }
        const ok = simulate(true);
        visFrom = 0;
        if (ok) { cthr2 = CTHR * CTHR; noProbe = false; stats3.relaxed++; accept(base === 1 ? M_CEIL_HOLD : M_LEVEL); return; }
      }
      cthr2 = CTHR * CTHR; noProbe = false; preB = pre0;
      for (let vp = 1; vp < 2; vp++) {
        if (vp === 1) { visOn = false; preB = 0; stats3.visForced++; }
        // (con visibilidad solo la vuelta normal; sin ella, de a dos umbrales: acota el costo del peor caso)
        for (let pass = 0; pass < (vp ? ESC_THR.length : 1); pass += vp ? 2 : 1) {
          cthr2 = ESC_THR[pass] * ESC_THR[pass];
          if (pass === 2) stats3.relaxed++;
          build(M_LEVEL, SECN, need);
          if (simulate(true)) { cthr2 = CTHR * CTHR; if (pass) stats3.escapes++; accept(M_LEVEL); return; }
          for (let t = 0; t < 16; t++) {
            nSt = 0; progN = 0; progBase = 0; progEvent = 0; progCeil = 0; buildKQ = AL; progAlias = -1; progBowl = 0;
            const n = NS(t < 8 ? 240 : 460);
            facet(n, beta0(0, n) + ((t & 1) === (need < 0 ? 1 : 0) ? 0 : Math.PI), 0.3 + 0.22 * ((t & 7) >> 1), GAIN0);
            facet(NS(80), 0, 0, GAIN0);
            if (simulate(true)) { cthr2 = CTHR * CTHR; stats3.escapes++; accept(M_HILL); return; }
          }
        }
      }
      cthr2 = CTHR * CTHR;
      build(M_LEVEL, SECN, need);
      simulate(false);
      stats3.forced++;
      accept(M_LEVEL);
    }

    // =====================================================================================================
    // 3) TRAZADA: mínima curvatura con cotas, ventana deslizante
    // =====================================================================================================
    const NL = STEP + AHEAD + 8;
    const gX = new Float64Array(NL), gZ = new Float64Array(NL), nX = new Float64Array(NL), nZ = new Float64Array(NL);
    const H0 = new Float64Array(NL), H1 = new Float64Array(NL), H2 = new Float64Array(NL), GG = new Float64Array(NL);
    const D0 = new Float64Array(NL), L1 = new Float64Array(NL), L2 = new Float64Array(NL), YY = new Float64Array(NL), DD = new Float64Array(NL);
    const DX = new Float64Array(NL), ZU = new Float64Array(NL), ZL = new Float64Array(NL), RR = new Float64Array(NL), BB = new Float64Array(NL);
    const lineStats = { iters: 0, solves: 0, maxIters: 0, capped: 0 };
    let lineEnd = 0;        // hasta dónde hay solución provisional (PROV)

    function solveLine() {
      const a = lineFinal + 1, b = lineFinal + STEP + AHEAD, N = b - a + 1;
      // geometría de los nodos j = k - (a - 2)
      for (let j = 0; j < N + 2; j++) {
        const k = a - 2 + j;
        if (k < 0) { gX[j] = k * ds; gZ[j] = 0; nX[j] = 0; nZ[j] = 1; }
        else { const i = k & mask, th = TH[i]; gX[j] = X[i]; gZ[j] = Z[i]; nX[j] = -Math.sin(th); nZ[j] = Math.cos(th); }
      }
      const d0 = a - 2 >= 0 ? LINE[(a - 2) & mask] : 0, d1 = a - 1 >= 0 ? LINE[(a - 1) & mask] : 0;
      for (let i = 0; i < N; i++) { H0[i] = EPS0; H1[i] = 0; H2[i] = 0; GG[i] = 0; }
      for (let t = 1; t <= N; t++) {
        // e = p[t-1] - 2 p[t] + p[t+1]
        let ex = gX[t - 1] - 2 * gX[t] + gX[t + 1], ez = gZ[t - 1] - 2 * gZ[t] + gZ[t + 1];
        if (t === 1) { ex += d0 * nX[0] - 2 * d1 * nX[1]; ez += d0 * nZ[0] - 2 * d1 * nZ[1]; }
        else if (t === 2) { ex += d1 * nX[1]; ez += d1 * nZ[1]; }
        const iA = t - 3, iB = t - 2, iC = t - 1;       // incógnitas de t-1, t, t+1
        if (iA >= 0) { GG[iA] += nX[t - 1] * ex + nZ[t - 1] * ez; H0[iA] += 1; }
        if (iB >= 0) { GG[iB] -= 2 * (nX[t] * ex + nZ[t] * ez); H0[iB] += 4; }
        if (iC < N) { GG[iC] += nX[t + 1] * ex + nZ[t + 1] * ez; H0[iC] += 1; }
        if (iA >= 0 && iB >= 0) H1[iA] -= 2 * (nX[t - 1] * nX[t] + nZ[t - 1] * nZ[t]);
        if (iB >= 0 && iC < N) H1[iB] -= 2 * (nX[t] * nX[t + 1] + nZ[t] * nZ[t + 1]);
        if (iA >= 0 && iC < N) H2[iA] += nX[t - 1] * nX[t + 1] + nZ[t - 1] * nZ[t + 1];
      }
      // tensión: EPS1 * (d[u+1] - d[u])²
      H0[0] += EPS1; GG[0] -= EPS1 * d1;
      for (let i = 0; i < N - 1; i++) { H0[i] += EPS1; H0[i + 1] += EPS1; H1[i] -= EPS1; }
      // extremo lejano: atado flojo al eje (sin esto la cola libre se dispara y solo cuesta iteraciones)
      H0[N - 1] += LINE_PIN; H0[N - 2] += LINE_PIN;
      // QP con cotas |d| < LINE_B por punto interior primal-dual (cada paso es un sistema pentadiagonal).
      // Arranque: la solución provisional anterior metida un poco hacia adentro.
      // La cota va con el ancho de cada muestra: |d| < medio ancho - LINE_IN.
      for (let i = 0; i < N; i++) {
        const k = a + i, c = k <= lineEnd ? PROV[k & mask] : 0, start = (BB[i] = HW[k & mask] - LINE_IN) - 0.06;
        DD[i] = c > start ? start : c < -start ? -start : c;
        ZU[i] = 1e-3; ZL[i] = 1e-3;
      }
      let it = 0;
      for (; it < 40; it++) {
        // residuo dual r = H d + G + zu - zl y complementariedad media
        let comp = 0, rmax = 0;
        for (let i = 0; i < N; i++) {
          const v = DD[i];
          let r = H0[i] * v + GG[i];
          if (i + 1 < N) r += H1[i] * DD[i + 1];
          if (i + 2 < N) r += H2[i] * DD[i + 2];
          if (i >= 1) r += H1[i - 1] * DD[i - 1];
          if (i >= 2) r += H2[i - 2] * DD[i - 2];
          RR[i] = r;
          const rd = r + ZU[i] - ZL[i];
          if (rd > rmax) rmax = rd; else if (-rd > rmax) rmax = -rd;
          comp += ZU[i] * (BB[i] - v) + ZL[i] * (BB[i] + v);
        }
        comp /= 2 * N;
        if (comp < 1e-10 && rmax < 1e-9) break;
        const mu = 0.12 * comp;
        // (H + zu/su + zl/sl) dx = -(H d + G) - mu/su + mu/sl      (LDLt pentadiagonal)
        for (let i = 0; i < N; i++) {
          const su = BB[i] - DD[i], sl = BB[i] + DD[i];
          const l2 = i >= 2 ? H2[i - 2] / D0[i - 2] : 0;
          const l1 = i >= 1 ? (H1[i - 1] - (i >= 2 ? l2 * D0[i - 2] * L1[i - 1] : 0)) / D0[i - 1] : 0;
          let dg = H0[i] + ZU[i] / su + ZL[i] / sl;
          if (i >= 1) dg -= l1 * l1 * D0[i - 1];
          if (i >= 2) dg -= l2 * l2 * D0[i - 2];
          L1[i] = l1; L2[i] = l2; D0[i] = dg;
          let yv = -RR[i] - mu / su + mu / sl;
          if (i >= 1) yv -= l1 * YY[i - 1];
          if (i >= 2) yv -= l2 * YY[i - 2];
          YY[i] = yv;
        }
        for (let i = N - 1; i >= 0; i--) {
          let v = YY[i] / D0[i];
          if (i + 1 < N) v -= L1[i + 1] * DX[i + 1];
          if (i + 2 < N) v -= L2[i + 2] * DX[i + 2];
          DX[i] = v;
        }
        // paso: fracción al borde, el mismo para primal y dual
        let t = 1;
        for (let i = 0; i < N; i++) {
          const dx = DX[i], su = BB[i] - DD[i], sl = BB[i] + DD[i];
          const dzu = (mu - ZU[i] * su + ZU[i] * dx) / su, dzl = (mu - ZL[i] * sl - ZL[i] * dx) / sl;
          YY[i] = dzu; RR[i] = dzl;
          if (dx > 0) { if (dx * t > 0.99 * su) t = 0.99 * su / dx; } else if (-dx * t > 0.99 * sl) t = -0.99 * sl / dx;
          if (dzu < 0 && -dzu * t > 0.99 * ZU[i]) t = -0.99 * ZU[i] / dzu;
          if (dzl < 0 && -dzl * t > 0.99 * ZL[i]) t = -0.99 * ZL[i] / dzl;
        }
        for (let i = 0; i < N; i++) { DD[i] += t * DX[i]; ZU[i] += t * YY[i]; ZL[i] += t * RR[i]; }
      }
      if (it >= 40) lineStats.capped++;
      lineStats.solves++; lineStats.iters += it + 1;
      if (it + 1 > lineStats.maxIters) lineStats.maxIters = it + 1;
      for (let i = 0; i < N; i++) {
        const j = (a + i) & mask, v = DD[i];
        PROV[j] = v;
        if (i < STEP) LINE[j] = v > BB[i] ? BB[i] : v < -BB[i] ? -BB[i] : v;
      }
      lineEnd = b;
      lineFinal += STEP;
    }

    // =====================================================================================================
    // 4) VELOCIDAD sobre la trazada
    // =====================================================================================================
    // v máxima con v²·|kap| = MU·(clamp(G + kv·v², GN_MIN, GN_MAX) + AERO·v²)
    // sl: pendiente lateral de la sección donde pasa la trazada (dh/dd). En sección cóncava la gravedad (que va
    // hacia la pista) empuja hacia el eje con gN·sl: ayuda si el auto va por afuera de la curva y resta si va
    // por adentro. Entra como un agarre efectivo MU + b sobre gN, con b = -signo(kap)·sl.
    function latLimit(kap, kv, sl) {
      if (kv < 0) kv *= CREST_K;
      let b = kap < 0 ? sl : -sl;
      if (b > 0.4) b = 0.4; else if (b < -0.4) b = -0.4;
      const M = MU + b, e = (kap < 0 ? -kap : kap) - MU * AERO;
      if (e <= 0) return VCAP;
      const den = e - M * kv;
      let v;
      if (kv >= 0) {
        const vc = Math.sqrt(GN_MAX * M / e);
        v = den > 0 ? Math.sqrt(M * G / den) : vc;
        if (vc < v) v = vc;
      } else {
        const vf = Math.sqrt(GN_MIN * M / e);
        v = Math.sqrt(M * G / den);
        if (vf > v) v = vf;
      }
      return v < VCAP ? v : VCAP;
    }
    function speedPass() {
      const top = vTop;
      // puntos de la trazada k+1, k, k-1 rodando hacia atrás
      let i = (top + 1) & mask, d = LINE[i], th = TH[i];
      let x2 = X[i] - d * Math.sin(th), z2 = Z[i] + d * Math.cos(th);
      i = top & mask; d = LINE[i]; th = TH[i];
      let x1 = X[i] - d * Math.sin(th), z1 = Z[i] + d * Math.cos(th);
      let v = VCAP;
      for (let k = top; k > vDone; k--) {
        let x0, z0;
        if (k >= 1) { i = (k - 1) & mask; d = LINE[i]; th = TH[i]; x0 = X[i] - d * Math.sin(th); z0 = Z[i] + d * Math.cos(th); }
        else { x0 = x1 - ds; z0 = z1; }
        const ax = x1 - x0, az = z1 - z0, bx = x2 - x1, bz = z2 - z1;
        const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz), cx = x2 - x0, cz = z2 - z0;
        const kl = 2 * (ax * bz - az * bx) / (la * lb * Math.sqrt(cx * cx + cz * cz));
        const kv = KV[k & mask], vl = latLimit(kl, kv, secS(BW[k & mask], HW[k & mask], LINE[k & mask]));
        if (k === top) v = vl;
        else {
          let gn = G + (kv < 0 ? CREST_K * kv : kv) * v * v;
          gn = gn < GN_MIN ? GN_MIN : gn > GN_MAX ? GN_MAX : gn;
          const ab = 0.9 * MU * (gn + AERO * v * v) + 0.00098 * v * v;
          const vb = Math.sqrt(v * v + 2 * ab * lb);
          v = vl < vb ? vl : vb;
        }
        V[k & mask] = v; KLR[k & mask] = kl; SGR[k & mask] = lb;
        x2 = x1; z2 = z1; x1 = x0; z1 = z0;
      }
      vDone = top - SETTLE > vDone ? top - SETTLE : vDone;
    }

    // =====================================================================================================
    // 5) AUTO REAL: a cuánto se llega de verdad a cada curva, y zonas de frenada con grado
    // =====================================================================================================
    // `vlim` (arriba) es el perfil prudente con que se diseña la pista (y con el que se garantiza la visibilidad).
    // Esto es otra cosa: el perfil del auto del jugador sobre la misma trazada, con sus límites reales
    // (NG.CAR.limits de physics.js: lat(v), brake(v), accel(v); si no está, una envolvente parecida): velocidad
    // de curva, pasada hacia atrás con su frenada y pasada hacia adelante con su aceleración. `vref(k)` es a
    // cuánto pasa por k un auto al límite que viene de la sección anterior; las zonas de frenada salen de ahí.
    const VTN = 151, LATc = new Float64Array(VTN), BRKc = new Float64Array(VTN), ACCc = new Float64Array(VTN);
    let VMAXc = VCAP, comboB = 1, muGc = 2, carSrc = 'modelo';
    (function loadCar() {
      const L = (NG.CAR && NG.CAR.limits) || null, ok = !!L && L.vmax > 60 && L.vmax < 145;
      if (ok) { VMAXc = L.vmax; carSrc = 'NG.CAR.limits'; }
      const old = { lat: v => 1.83 * (G + AERO * v * v), brake: v => 1.2 * (1.395 * (G + AERO * v * v) + 0.00098 * v * v),
        accel: v => Math.min(10 + 0.0022 * v * v, 650000 / (800 * Math.max(v, 3))) - 0.00098 * v * v };
      const get = (f, u, lo) => { let y = NaN; if (ok && typeof L[f] === 'function') y = L[f](u); return Number.isFinite(y) && y > lo ? y : old[f](u); };
      const fill = (T, f, lo) => {          // cada 1 m/s, suavizado ±3 m/s (la aceleración real tiene dientes por las marchas)
        for (let i = 0; i < VTN; i++) {
          let sum = 0;
          for (let j = -3; j <= 3; j++) sum += get(f, Math.min(Math.max(i + j, 8), VMAXc), lo);
          T[i] = sum / 7;
        }
      };
      fill(LATc, 'lat', 3); fill(BRKc, 'brake', 3); fill(ACCc, 'accel', -20);
      muGc = LATc[20] / (G + AERO * 400);
      comboB = ok && L.comboBrake > 0.2 && L.comboBrake <= 1 ? L.comboBrake : 1;
    })();
    function tabc(T, v) { const u = v < 0 ? 0 : v > VTN - 2 ? VTN - 2 : v, i = Math.floor(u); return T[i] + (T[i + 1] - T[i]) * (u - i); }
    // lo que puede doblar a v: neumáticos + lo que aprieta de más una compresión + lo que empuja la sección cóncava
    function latCar(v, kv, b) {
      let gn = G + kv * v * v;
      gn = gn < GN_MIN ? GN_MIN : gn > GN_MAX ? GN_MAX : gn;
      return tabc(LATc, v) + muGc * (gn - G) + b * gn;
    }
    function cornerCar(k) {
      const j = k & mask, kl = KLR[j], ak = kl < 0 ? -kl : kl;
      let kv = KV[j]; if (kv < 0) kv *= CREST_K;
      let b = secS(BW[j], HW[j], LINE[j]); b = kl < 0 ? b : -b; b = b > 0.4 ? 0.4 : b < -0.4 ? -0.4 : b;
      if (latCar(VMAXc, kv, b) >= ak * VMAXc * VMAXc) return VMAXc;
      let lo = 4, hi = VMAXc;
      for (let q = 0; q < 14; q++) { const m = 0.5 * (lo + hi); if (latCar(m, kv, b) < ak * m * m) hi = m; else lo = m; }
      return lo;
    }
    let cCorn = 0, cBack = 0, cFwd = 0, zScan = 2;
    const CSET = NS(400);      // lo que tarda en converger la pasada de frenado del auto real
    // zonas de frenada: anillo de objetos reutilizados
    const ZN = 256, zones = [];
    for (let i = 0; i < ZN; i++) zones.push({ i: -1, kBrake: 0, kTurn: 0, kApex: 0, kExit: 0, sBrake: 0, sTurn: 0, sApex: 0, sExit: 0, dir: 0,
      grade: 0, vIn: 0, vApex: 0, loss: 0, dist: 0, time: 0, seen: 0, score: 0, flags: 0, motivo: '' });
    let zCount = 0, zPrevApex = -1e9, zHint = 0, zOffK = 0;   // zOffK: corrimiento público de las zonas (garageHold)
    const Z_NARROW = 1, Z_CHAIN = 2, Z_CREST = 4, Z_DOWN = 8, Z_CAMBER = 16, Z_BLIND = 32, Z_LIFT = 64;
    function carPass() {
      const top = vDone;
      if (top < CSET + 8) return;
      for (let k = cCorn + 1; k <= top; k++) CVR[k & mask] = cornerCar(k);
      cCorn = top;
      // hacia atrás con la frenada del auto (frenando y doblando a la vez le queda comboB de la frenada)
      let v = CVR[top & mask];
      for (let k = top; k > cBack; k--) {
        const j = k & mask, vc = CVR[j];
        if (k < top) {
          let kv = KV[j]; if (kv < 0) kv *= CREST_K;
          let gn = G + kv * v * v; gn = gn < GN_MIN ? GN_MIN : gn > GN_MAX ? GN_MAX : gn;
          let ab = tabc(BRKc, v) + muGc * (gn - G); if (ab < 4) ab = 4;      // un lomo descarga: frena menos
          const u = v * v / (vc * vc), vb = Math.sqrt(v * v + 2 * SGR[j] * ab * (1 - (1 - comboB) * (u < 1 ? u : 1)));
          v = vc < vb ? vc : vb;
        }
        VBK[j] = v;
      }
      const nb = top - CSET;
      // hacia adelante con su aceleración (lo que sobra de agarre después de doblar)
      v = cFwd > 0 ? VC[cFwd & mask] : VBK[1 & mask];
      if (cFwd === 0) { VC[0] = v; }
      for (let k = cFwd + 1; k <= nb; k++) {
        const j = k & mask, jp = (k - 1) & mask, vc = CVR[jp];
        let u = v * v / (vc * vc); u = u < 1 ? Math.sqrt(1 - u * u) : 0;
        const a = tabc(ACCc, v), v2 = v * v + 2 * SGR[jp] * (a > 0 ? a * u : a);
        let vf = v2 > 1 ? Math.sqrt(v2) : 1;
        if (vf > VBK[j]) vf = VBK[j];
        VC[j] = v = vf;
      }
      cBack = cFwd = nb;
      scanZones();
      if (RAM) planRamales();
    }
    function scanZones() {
      // un mínimo local de vref es un vértice; la frenada empieza donde vref empezó a bajar
      const hi = cFwd - NS(320);
      for (let ka = zScan; ka <= hi; ka++) {
        const va = VC[ka & mask];
        if (!(va < VC[(ka - 1) & mask] && va <= VC[(ka + 1) & mask])) continue;
        let kb = ka;
        const lim = Math.max(1, ka - NS(700));
        while (kb > lim && VC[(kb - 1) & mask] > VC[kb & mask]) kb--;
        // dentro de esa bajada, la frenada de verdad empieza donde hay que frenar fuerte (> 30 % de lo que frena el
        // auto). Una curva que se cierra de a poco se hace levantando: solo es zona (grado 1) si pierde mucho.
        const k00 = kb, v00 = VC[kb & mask];
        let hard = false;
        for (; kb < ka; kb++) {
          const j = kb & mask, v0 = VC[j], v1 = VC[(kb + 1) & mask];
          if ((v0 * v0 - v1 * v1) / (2 * SGR[j]) > 0.3 * tabc(BRKc, v0)) { hard = true; break; }
        }
        if (!hard) {
          if (1 - va / v00 < 0.15) continue;
          kb = k00;
          while (kb < ka && VC[kb & mask] > 0.97 * v00) kb++;
        }
        const vi = VC[kb & mask], loss = 1 - va / vi;
        if (loss < 0.07 || vi - va < 2) continue;                 // a fondo o levantando apenas: no es zona
        const kl = KLR[ka & mask], dir = (kl !== 0 ? kl : KAP[ka & mask]) < 0 ? -1 : 1, ak = Math.abs(kl);
        let kt = ka, kx = ka;
        while (kt > kb && KLR[(kt - 1) & mask] * dir > 0.35 * ak) kt--;
        while (kx < ka + NS(300) && KLR[(kx + 1) & mask] * dir > 0.3 * ak && VC[(kx + 1) & mask] >= VC[kx & mask] - 1e-9) kx++;
        let dist = 0, time = 0, kvMin = 0, tyS = 0, twS = 0;
        for (let k = kb; k < ka; k++) {
          const j = k & mask;
          dist += SGR[j]; time += SGR[j] / VC[j]; tyS += TY[j];
          if (KV[j] < kvMin) kvMin = KV[j];
        }
        let hwMin = 99;
        for (let k = kb; k <= kx; k++) twS += TW[k & mask] * ds;
        for (let k = ka; k <= kx + NS(30); k++) if (HW[k & mask] < hwMin) hwMin = HW[k & mask];
        // lo que agrava
        let flags = 0, score = loss;
        const hwIn = HW[kb & mask];
        // (la pista se cierra hacia la salida, o es directamente una garganta)
        if (hwMin < 5.8 || hwMin < hwIn - 1) { flags |= Z_NARROW; score += hwMin < 5.4 || hwMin < hwIn - 2.2 ? 0.1 : 0.06; }
        let tGap = 0;
        for (let k = kb - 1; k > zPrevApex && tGap < 1.6; k--) tGap += SGR[k & mask] / VC[k & mask];
        if (tGap < 1.6) { flags |= Z_CHAIN; score += 0.06; }
        if (kvMin < -0.0012) { flags |= Z_CREST; score += 0.07; }
        if (ka > kb && tyS / (ka - kb) < -0.2) { flags |= Z_DOWN; score += 0.03; }
        if (twS > 0.25 || twS < -0.25 || Math.abs(BW[kx & mask] - BW[kb & mask]) > 0.25) { flags |= Z_CAMBER; score += 0.05; }
        // cuánto antes de frenar se ve la curva (ojo al centro, cada ~20 m; se deja de medir a los 3 s)
        let seen = 0, ke = kb;
        for (; ke > 1 && seen < 3; ke -= 10) {
          const ex = PX[ka & mask] - PX[ke & mask], ey = PY[ka & mask] - PY[ke & mask], ez = PZ[ka & mask] - PZ[ke & mask];
          if (ex * ex + ey * ey + ez * ez > (SIGHT_MAX - 5) * (SIGHT_MAX - 5)) { seen = 3; break; }   // más lejos no se mide: no es tapada
          if (!(rayClear(ke, 0, ka, 3) && rayClear(ke, 0, kt, 3))) break;
          seen += 10 * ds / VC[ke & mask];
        }
        if (seen > 3) seen = 3;
        if (seen < 2.4) { flags |= Z_BLIND; score += 0.1; }
        const z = zones[zCount & (ZN - 1)];
        z.i = zCount; z.kBrake = kb + zOffK; z.kTurn = kt + zOffK; z.kApex = ka + zOffK; z.kExit = kx + zOffK;
        z.sBrake = z.kBrake * ds; z.sTurn = z.kTurn * ds; z.sApex = z.kApex * ds; z.sExit = z.kExit * ds;
        z.dir = dir; z.vIn = vi; z.vApex = va; z.loss = loss; z.dist = dist; z.time = time; z.seen = seen; z.score = score; z.flags = flags;
        if (!hard) flags |= Z_LIFT;
        z.flags = flags;
        z.grade = !hard ? 1 : score >= 0.52 ? 3 : score >= 0.3 ? 2 : 1;
        z.motivo = (hard ? '' : 'se cierra de a poco (levantando): ') + 'pierde ' + Math.round(loss * 100) + '% (' + Math.round(vi * 3.6) + '>' + Math.round(va * 3.6) + ' km/h) en ' + Math.round(dist) + ' m' +
          (flags & Z_NARROW ? ' · salida angosta' : '') + (flags & Z_CHAIN ? ' · encadenada' : '') + (flags & Z_CREST ? ' · sobre lomo' : '') +
          (flags & Z_DOWN ? ' · en bajada' : '') + (flags & Z_CAMBER ? ' · cambia el peralte' : '') + (flags & Z_BLIND ? ' · ciega' : '');
        zCount++; zPrevApex = ka;
      }
      if (hi + 1 > zScan) zScan = hi + 1;
    }
    // primera zona cuyo vértice está en s o más adelante (null si todavía no hay); no la modifiques
    function nextZone(s) {
      const lo = zCount > ZN ? zCount - ZN : 0;
      if (zHint < lo) zHint = lo;
      if (zHint > zCount) zHint = zCount;
      while (zHint > lo && zones[(zHint - 1) & (ZN - 1)].sApex >= s) zHint--;
      while (zHint < zCount && zones[zHint & (ZN - 1)].sApex < s) zHint++;
      return zHint < zCount ? zones[zHint & (ZN - 1)] : null;
    }
    function zone(i) { return i >= 0 && i < zCount && i >= zCount - ZN ? zones[i & (ZN - 1)] : null; }

    // =====================================================================================================
    // 6) RAMALES (createTrack({ ramales: true })): salidas y empalmes "de autopista". Ver pista-ramales.md.
    // =====================================================================================================
    // Un ramal es un segundo corredor al costado de la pista, en el mismo mapa (s, d): la calzada se abre (cuña de
    // salida), en la nariz aparece una isleta que lo separa, la isleta crece, se mantiene, se achica, termina (cola) y
    // el ramal se incorpora por un carril largo. La pista principal no cambia en nada (ni geometría ni trazada ni
    // vref): el ramal se arma después, sobre datos ya definitivos, con su propia trazada y su propia velocidad.
    // En |d| desde el borde del asfalto principal hw:  hw .. +R_FACE pared de la isleta (lado pista) .. isleta de
    // R_NOSE + J(s) .. R_GAPB .. asfalto del ramal de R_WB .. R_RUN .. pared de afuera.
    const RAM = !!opts.ramales, RN = 16, RMAXN = 448, RSPAN = NS(880);
    const R_SLOPE = 0.09, R_TW = 0.009, R_CREST = 0.002, R_ZLOOK = NS(760);   // R_ZLOOK: zonas de la pista ya conocidas más allá del ramal
    const R_FACE = 1.3, R_NOSE = 0.6, R_GAPB = 1, R_WB = 9, R_RUN = 2.5, R_E1 = R_FACE + R_NOSE + R_GAPB + R_WB, R_DMAX = 31, R_IN = 1.6;
    const R_WALL1 = R_E1 + R_RUN;                       // pared de afuera en la nariz, medida desde hw
    const rrnd = mulberry32((seed ^ 0x52414d41) >>> 0);
    const rams = [], rTmp = { k0: -1, kN: 0, kS1: 0, kS2: 0, kC: 0, kF: 0, side: 1, W: 0 };
    if (RAM) for (let i = 0; i < RN; i++) rams.push({ k0: -1, kN: 0, kS1: 0, kS2: 0, kC: 0, kF: 0, side: 1, W: 0, pub: null,
      line: new Float64Array(RMAXN + 8), vref: new Float64Array(RMAXN + 8) });
    const NQ = RMAXN + 8;
    const qX = RAM ? new Float64Array(NQ) : null, qZ = RAM ? new Float64Array(NQ) : null, qNX = RAM ? new Float64Array(NQ) : null, qNZ = RAM ? new Float64Array(NQ) : null;
    const qLo = RAM ? new Float64Array(NQ) : null, qHi = RAM ? new Float64Array(NQ) : null, qFix = RAM ? new Float64Array(NQ) : null, qD = RAM ? new Float64Array(NQ) : null;
    const qH0 = RAM ? new Float64Array(NQ) : null, qH1 = RAM ? new Float64Array(NQ) : null, qH2 = RAM ? new Float64Array(NQ) : null, qG = RAM ? new Float64Array(NQ) : null;
    const qD0 = RAM ? new Float64Array(NQ) : null, qL1 = RAM ? new Float64Array(NQ) : null, qL2 = RAM ? new Float64Array(NQ) : null, qY = RAM ? new Float64Array(NQ) : null;
    const qDX = RAM ? new Float64Array(NQ) : null, qZU = RAM ? new Float64Array(NQ) : null, qZL = RAM ? new Float64Array(NQ) : null, qR = RAM ? new Float64Array(NQ) : null;
    const qV = RAM ? new Float64Array(NQ) : null, qK = RAM ? new Float64Array(NQ) : null, qS = RAM ? new Float64Array(NQ) : null, qC = RAM ? new Float64Array(NQ) : null;
    let rCount = 0, rTry = NS(START_M + 1400), rHint = 0;
    const rStats = { tried: 0, built: 0, bowl: 0, twist: 0, crest: 0, width: 0, inside: 0, speed: 0, blind: 0, line: 0 };
    const sm01 = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
    // apertura E (cuánto asfalto extra hay) y corrimiento J (cuánto creció la isleta) en la muestra u (real)
    function ramE(r, u) { return u <= r.k0 || u >= r.kF ? 0 : u < r.kN ? R_E1 * sm01((u - r.k0) / (r.kN - r.k0)) : u <= r.kC ? R_E1 : R_E1 * (1 - sm01((u - r.kC) / (r.kF - r.kC))); }
    function ramJ(r, u) { return u <= r.kN || u >= r.kC ? 0 : u < r.kS1 ? r.W * sm01((u - r.kN) / (r.kS1 - r.kN)) : u <= r.kS2 ? r.W : r.W * (1 - sm01((u - r.kS2) / (r.kC - r.kS2))); }
    function ramAt(u) {
      if (rCount === 0) return null;
      let r = rams[rHint];
      if (r.k0 >= 0 && u >= r.k0 && u < r.kF) return r;
      const n = rCount < RN ? rCount : RN;
      for (let j = 0; j < n; j++) { r = rams[(rCount - 1 - j) & (RN - 1)]; if (u >= r.k0 && u < r.kF) { rHint = (rCount - 1 - j) & (RN - 1); return r; } }
      return null;
    }
    // Corredores manejables en s (coordenada interna de la pista generada). out: n (1 o 2), l, r (paredes de la
    // calzada principal), pl, pr (su asfalto), lado (0 si no hay ramal) y, con n = 2, wIn, wOut (paredes del ramal:
    // la de la isleta y la de afuera) y pIn, pOut (su asfalto). Todo en d con signo.
    function corridors(s, out) {
      const hw = halfW(s);
      out.n = 1; out.l = -hw - RUNOFF; out.r = hw + RUNOFF; out.pl = -hw; out.pr = hw; out.lado = 0;
      out.wIn = out.wOut = out.pIn = out.pOut = NaN; out.ramal = -1;
      if (!RAM) return out;
      const u = s / ds, r = ramAt(u);
      if (r === null) return out;
      const sd = r.side;
      let wall, pav;
      out.lado = sd; out.ramal = r.pub.i;
      if (u < r.kN || u >= r.kC) {
        const E = ramE(r, u);
        pav = hw + E; wall = hw + RUNOFF + E * (R_WALL1 - RUNOFF) / R_E1;
      } else {
        const J = ramJ(r, u), wi = hw + R_FACE + R_NOSE + J;
        pav = wall = hw + R_FACE;
        out.n = 2; out.wIn = sd * wi; out.pIn = sd * (wi + R_GAPB); out.pOut = sd * (wi + R_GAPB + R_WB); out.wOut = sd * (wi + R_GAPB + R_WB + R_RUN);
      }
      if (sd > 0) { out.r = wall; out.pr = pav; } else { out.l = -wall; out.pl = -pav; }
      return out;
    }
    // QP pentadiagonal con cotas lo < d < hi (punto interior primal-dual); arranca en qD y deja ahí la solución
    function qpSolve(N) {
      for (let i = 0; i < N; i++) { qZU[i] = 1e-3; qZL[i] = 1e-3; }
      let it = 0;
      for (; it < 60; it++) {
        let comp = 0, rmax = 0;
        for (let i = 0; i < N; i++) {
          const v = qD[i];
          let r = qH0[i] * v + qG[i];
          if (i + 1 < N) r += qH1[i] * qD[i + 1];
          if (i + 2 < N) r += qH2[i] * qD[i + 2];
          if (i >= 1) r += qH1[i - 1] * qD[i - 1];
          if (i >= 2) r += qH2[i - 2] * qD[i - 2];
          qR[i] = r;
          const rd = r + qZU[i] - qZL[i];
          if (rd > rmax) rmax = rd; else if (-rd > rmax) rmax = -rd;
          comp += qZU[i] * (qHi[i] - v) + qZL[i] * (v - qLo[i]);
        }
        comp /= 2 * N;
        if (comp < 1e-10 && rmax < 1e-9) break;
        const mu = 0.12 * comp;
        for (let i = 0; i < N; i++) {
          const su = qHi[i] - qD[i], sl = qD[i] - qLo[i];
          const l2 = i >= 2 ? qH2[i - 2] / qD0[i - 2] : 0;
          const l1 = i >= 1 ? (qH1[i - 1] - (i >= 2 ? l2 * qD0[i - 2] * qL1[i - 1] : 0)) / qD0[i - 1] : 0;
          let dg = qH0[i] + qZU[i] / su + qZL[i] / sl;
          if (i >= 1) dg -= l1 * l1 * qD0[i - 1];
          if (i >= 2) dg -= l2 * l2 * qD0[i - 2];
          qL1[i] = l1; qL2[i] = l2; qD0[i] = dg;
          let yv = -qR[i] - mu / su + mu / sl;
          if (i >= 1) yv -= l1 * qY[i - 1];
          if (i >= 2) yv -= l2 * qY[i - 2];
          qY[i] = yv;
        }
        for (let i = N - 1; i >= 0; i--) {
          let v = qY[i] / qD0[i];
          if (i + 1 < N) v -= qL1[i + 1] * qDX[i + 1];
          if (i + 2 < N) v -= qL2[i + 2] * qDX[i + 2];
          qDX[i] = v;
        }
        let t = 1;
        for (let i = 0; i < N; i++) {
          const dx = qDX[i], su = qHi[i] - qD[i], sl = qD[i] - qLo[i];
          const dzu = (mu - qZU[i] * su + qZU[i] * dx) / su, dzl = (mu - qZL[i] * sl - qZL[i] * dx) / sl;
          qY[i] = dzu; qR[i] = dzl;
          if (dx > 0) { if (dx * t > 0.99 * su) t = 0.99 * su / dx; } else if (-dx * t > 0.99 * sl) t = -0.99 * sl / dx;
          if (dzu < 0 && -dzu * t > 0.99 * qZU[i]) t = -0.99 * qZU[i] / dzu;
          if (dzl < 0 && -dzl * t > 0.99 * qZL[i]) t = -0.99 * qZL[i] / dzl;
        }
        for (let i = 0; i < N; i++) { qD[i] += t * qDX[i]; qZU[i] += t * qY[i]; qZL[i] += t * qR[i]; }
      }
      return it < 60;
    }
    // intenta un ramal que empiece a abrirse en k0 (todo sobre datos definitivos). Consume siempre lo mismo de rrnd.
    function tryRamal(k0) {
      const side = rrnd() < 0.5 ? 1 : -1, u1 = rrnd(), u2 = rrnd(), u3 = rrnd(), u4 = rrnd(), u5 = rrnd();
      const kF = buildRamal(k0, side, u1, u2, u3, u4, u5);
      return kF >= 0 ? kF : buildRamal(k0, -side, u1, u2, u3, u4, u5);      // si de ese lado no entra, del otro
    }
    function buildRamal(k0, side, u1, u2, u3, u4, u5) {
      const nT = NS(140 + 40 * u1), nSep = NS(90 + 40 * u2), nM = NS(170 + 40 * u3);
      let W = 3 + 8 * u4;
      const nHold = NS(60 + 160 * u5);
      const kN = k0 + nT, kS1 = kN + nSep, kS2 = kS1 + nHold, kC = kS2 + nSep, kF = kC + nM, N = kF - k0 - 1;
      rStats.tried++;
      // el tramo: sección casi plana, casi sin torsión y sin lomos (una cinta así no se tapa a sí misma)
      let hwMax = 0, kin = 0, turn = 0;
      for (let k = k0 - 25; k <= kF + 25; k++) {
        const j = k & mask;
        if (2 * BW[j] > R_SLOPE * HW[j]) { rStats.bowl++; return -1; }
        if (TW[j] > R_TW || TW[j] < -R_TW) { rStats.twist++; return -1; }
        if (KV[j] < -R_CREST) { rStats.crest++; return -1; }
        if (HW[j] > hwMax) hwMax = HW[j];
        const kp = side * KAP[j];
        if (kp > kin) kin = kp;
        if (k >= kN && k <= kC) turn += kp * ds;
      }
      // ancho de la isleta: lo que entra sin pasarse de R_DMAX ni, por adentro de una curva, acercarse a su centro
      if (W > R_DMAX - hwMax - R_WALL1) W = R_DMAX - hwMax - R_WALL1;
      if (kin > 0 && W > 0.7 / kin - hwMax - R_WALL1) W = 0.7 / kin - hwMax - R_WALL1;
      if (W < 1.5) { if (kin > 0 && 0.7 / kin - hwMax - R_WALL1 < 1.5) rStats.inside++; else rStats.width++; return -1; }
      let r = rTmp;               // el candidato se prueba aparte: el anillo solo se pisa si sale
      r.k0 = k0; r.kN = kN; r.kS1 = kS1; r.kS2 = kS2; r.kC = kC; r.kF = kF; r.side = side; r.W = W;
      // ni la salida ni la incorporación encima de una frenada de la pista
      for (let q = 0; q < 2; q++) {
        const a = q === 0 ? k0 - NS(60) : kC - NS(20), b = q === 0 ? kN + NS(20) : kF + NS(60);
        let lo = 1e9, hi = 0;
        for (let k = a; k <= b; k++) { const v = VC[k & mask]; if (v > hi) hi = v; if (v < 0.95 * hi) lo = 0; }     // (acelerar no molesta)
        if (lo === 0) { rStats.speed++; r.k0 = -1; return -1; }
      }
      // con el ramal como parte de la cinta: la nariz se ve 3 s antes (a la velocidad de la pista) y ninguna frenada
      // de la pista que pase por ahí pierde su visibilidad (2.6 s antes de frenar se ven el giro y el vértice)
      rayRam = r;
      let seen = 0, okv = true;
      for (let ke = kN - 10; ke > 1 && seen < 3 && okv; ke -= 10) {
        if (!(rayClear(ke, 0, kN, 3) && rayClear(ke, 0, kN + 12, 3))) okv = false;
        seen += 10 * ds / VC[ke & mask];
      }
      for (let i = zCount > ZN ? zCount - ZN : 0; i < zCount && okv; i++) {
        const z = zones[i & (ZN - 1)], ka = z.kApex - zOffK, kb2 = z.kBrake - zOffK, kt = z.kTurn - zOffK;
        if (ka <= k0 || kb2 - 170 >= kF) continue;
        seen = 0;
        for (let ke = kb2; ke > 1 && seen < 2.6 && okv; ke -= 10) {
          const ex = PX[ka & mask] - PX[ke & mask], ey = PY[ka & mask] - PY[ke & mask], ez = PZ[ka & mask] - PZ[ke & mask];
          if (ex * ex + ey * ey + ez * ez > (SIGHT_MAX - 5) * (SIGHT_MAX - 5)) break;
          if (!(rayClear(ke, 0, ka, 3) && rayClear(ke, 0, kt, 3))) okv = false;
          seen += 10 * ds / VC[ke & mask];
        }
      }
      rayRam = null;
      if (!okv) { rStats.blind++; r.k0 = -1; return -1; }
      // trazada del ramal: mínima curvatura entre sus cotas, atada a la trazada de la pista en las dos puntas.
      // nodos j = 0..N+3 <-> k = k0-1+j... (j = 0, 1 y N+2, N+3 fijos); incógnita i <-> nodo i+2 <-> k = k0+1+i
      const kb = k0 - 1;
      for (let j = 0; j < N + 4; j++) {
        const k = kb + j, i = k & mask, th = TH[i];
        qX[j] = X[i]; qZ[j] = Z[i]; qNX[j] = -Math.sin(th); qNZ[j] = Math.cos(th);
        qFix[j] = j < 2 || j >= N + 2 ? LINE[i] : 0;
      }
      const inner = R_FACE + R_NOSE + R_GAPB + R_IN;
      for (let i = 0; i < N; i++) {
        const k = k0 + 1 + i, hw = HW[k & mask];
        let lo, hi;                                         // en u = side * d
        if (k < kN || k > kC) {
          const f = k < kN ? (k - k0) / (kN - k0) : (kF - k) / (kF - kC);
          hi = hw + ramE(r, k) - LINE_IN;
          lo = -(hw - LINE_IN);
          if (f > 0.6) lo += (hw + inner - lo) * (f - 0.6) / 0.4;
          if (lo > hi - 0.8) lo = hi - 0.8;
        } else { lo = hw + inner + ramJ(r, k); hi = lo + R_WB - 2 * R_IN; }
        if (side > 0) { qLo[i] = lo; qHi[i] = hi; } else { qLo[i] = -hi; qHi[i] = -lo; }
        qH0[i] = EPS0; qH1[i] = 0; qH2[i] = 0; qG[i] = 0;
        qD[i] = 0.5 * (qLo[i] + qHi[i]);
      }
      for (let t = 1; t <= N + 2; t++) {
        // e = p[t-1] - 2 p[t] + p[t+1], con p = g + d n; los fijos van al término independiente
        let ex = 0, ez = 0;
        for (let m = -1; m <= 1; m++) { const j = t + m, w = m === 0 ? -2 : 1; ex += w * (qX[j] + qFix[j] * qNX[j]); ez += w * (qZ[j] + qFix[j] * qNZ[j]); }
        for (let m = -1; m <= 1; m++) {
          const j = t + m, i = j - 2, w = m === 0 ? -2 : 1;
          if (i < 0 || i >= N) continue;
          qG[i] += w * (qNX[j] * ex + qNZ[j] * ez); qH0[i] += w * w;
          for (let m2 = m + 1; m2 <= 1; m2++) {
            const j2 = t + m2, i2 = j2 - 2, w2 = m2 === 0 ? -2 : 1;
            if (i2 < 0 || i2 >= N) continue;
            const c = w * w2 * (qNX[j] * qNX[j2] + qNZ[j] * qNZ[j2]);
            if (i2 === i + 1) qH1[i] += c; else qH2[i] += c;
          }
        }
      }
      qH0[0] += EPS1; qG[0] -= EPS1 * qFix[1]; qH0[N - 1] += EPS1; qG[N - 1] -= EPS1 * qFix[N + 2];
      for (let i = 0; i < N - 1; i++) { qH0[i] += EPS1; qH0[i + 1] += EPS1; qH1[i] -= EPS1; }
      if (!qpSolve(N)) { rStats.line++; r.k0 = -1; return -1; }
      r = rams[rCount & (RN - 1)];
      r.k0 = k0; r.kN = kN; r.kS1 = kS1; r.kS2 = kS2; r.kC = kC; r.kF = kF; r.side = side; r.W = W;
      rTmp.k0 = -1;
      // r.line[j] para k = k0-1+j (j = 0..N+3), y su perfil de velocidad con el auto real
      for (let j = 0; j < N + 4; j++) {
        let d = j < 2 || j >= N + 2 ? qFix[j] : qD[j - 2];
        if (j >= 2 && j < N + 2) d = d > qHi[j - 2] ? qHi[j - 2] : d < qLo[j - 2] ? qLo[j - 2] : d;
        r.line[j] = d; qX[j] += d * qNX[j]; qZ[j] += d * qNZ[j];
      }
      let lenR = 0, lenM = 0, tR = 0, tM = 0, vMinR = 1e9, vMinM = 1e9;
      for (let j = 1; j <= N + 2; j++) {
        const ax = qX[j] - qX[j - 1], az = qZ[j] - qZ[j - 1], bx = qX[j + 1] - qX[j], bz = qZ[j + 1] - qZ[j], cx = qX[j + 1] - qX[j - 1], cz = qZ[j + 1] - qZ[j - 1];
        const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz), kl = 2 * (ax * bz - az * bx) / (la * lb * Math.sqrt(cx * cx + cz * cz)), ak = kl < 0 ? -kl : kl;
        let kv = KV[(kb + j) & mask]; if (kv < 0) kv *= CREST_K;
        let vc = VMAXc, bk = secS(BW[(kb + j) & mask], HW[(kb + j) & mask], r.line[j]);
        bk = kl < 0 ? bk : -bk; bk = bk > 0.4 ? 0.4 : bk < -0.4 ? -0.4 : bk;
        if (latCar(VMAXc, kv, bk) < ak * VMAXc * VMAXc) {
          let lo = 4, hi = VMAXc;
          for (let q = 0; q < 14; q++) { const m = 0.5 * (lo + hi); if (latCar(m, kv, bk) < ak * m * m) hi = m; else lo = m; }
          vc = lo;
        }
        qC[j] = vc; qK[j] = kl; qS[j] = lb;
      }
      let v = VC[(kb + N + 3) & mask]; qV[N + 3] = v;
      for (let j = N + 2; j >= 1; j--) {
        const vc = qC[j];
        let kv = KV[(kb + j) & mask]; if (kv < 0) kv *= CREST_K;
        let gn = G + kv * v * v; gn = gn < GN_MIN ? GN_MIN : gn > GN_MAX ? GN_MAX : gn;
        let ab = tabc(BRKc, v) + muGc * (gn - G); if (ab < 4) ab = 4;
        const u = v * v / (vc * vc), vb = Math.sqrt(v * v + 2 * qS[j] * ab * (1 - (1 - comboB) * (u < 1 ? u : 1)));
        qV[j] = v = vc < vb ? vc : vb;
      }
      v = VC[kb & mask]; qV[0] = v;
      for (let j = 1; j <= N + 3; j++) {
        const vc = j - 1 >= 1 ? qC[j - 1] : VMAXc, sg = j - 1 >= 1 ? qS[j - 1] : ds;
        let u = v * v / (vc * vc); u = u < 1 ? Math.sqrt(1 - u * u) : 0;
        const a = tabc(ACCc, v), v2 = v * v + 2 * sg * (a > 0 ? a * u : a);
        let vf = v2 > 1 ? Math.sqrt(v2) : 1;
        if (vf > qV[j]) vf = qV[j];
        qV[j] = v = vf;
      }
      for (let j = 0; j < N + 4; j++) {
        r.vref[j] = qV[j];
        if (j >= 1 && j <= N + 2) { const vm = VC[(kb + j) & mask]; lenR += qS[j]; lenM += SGR[(kb + j) & mask]; tR += qS[j] / qV[j]; tM += SGR[(kb + j) & mask] / vm; if (qV[j] < vMinR) vMinR = qV[j]; if (vm < vMinM) vMinM = vm; }
      }
      // zonas de frenada del ramal (misma regla y mismos grados que en la pista; sin los agravantes de ancho y visión)
      const zs = [];
      let prevA = -1e9;
      for (let ja = 2; ja <= N + 1; ja++) {
        const va = qV[ja];
        if (!(va < qV[ja - 1] && va <= qV[ja + 1])) continue;
        let jb = ja;
        while (jb > 1 && qV[jb - 1] > qV[jb]) jb--;
        const j00 = jb, v00 = qV[jb];
        let hard = false;
        for (; jb < ja; jb++) if ((qV[jb] * qV[jb] - qV[jb + 1] * qV[jb + 1]) / (2 * qS[jb]) > 0.3 * tabc(BRKc, qV[jb])) { hard = true; break; }
        if (!hard) { if (1 - va / v00 < 0.15) continue; jb = j00; while (jb < ja && qV[jb] > 0.97 * v00) jb++; }
        const vi = qV[jb], loss = 1 - va / vi;
        if (loss < 0.07 || vi - va < 2) continue;
        const dir = qK[ja] < 0 ? -1 : 1, ak = Math.abs(qK[ja]);
        let jt = ja, jx = ja, dist = 0, time = 0, kvMin = 0, flags = 0, score = loss, tGap = 0;
        while (jt > jb && qK[jt - 1] * dir > 0.35 * ak) jt--;
        while (jx < N + 2 && jx < ja + NS(300) && qK[jx + 1] * dir > 0.3 * ak && qV[jx + 1] >= qV[jx] - 1e-9) jx++;
        for (let j = jb; j < ja; j++) { dist += qS[j]; time += qS[j] / qV[j]; const kv = KV[(kb + j) & mask]; if (kv < kvMin) kvMin = kv; }
        for (let j = jb - 1; j > prevA && j >= 1 && tGap < 1.6; j--) tGap += qS[j] / qV[j];
        if (prevA > 0 && tGap < 1.6) { flags |= Z_CHAIN; score += 0.06; }
        if (kvMin < -0.0012) { flags |= Z_CREST; score += 0.07; }
        if (!hard) flags |= Z_LIFT;
        const o = kb + zOffK;
        zs.push({ i: zs.length, kBrake: o + jb, kTurn: o + jt, kApex: o + ja, kExit: o + jx, sBrake: (o + jb) * ds, sTurn: (o + jt) * ds, sApex: (o + ja) * ds, sExit: (o + jx) * ds,
          dir, grade: !hard ? 1 : score >= 0.52 ? 3 : score >= 0.3 ? 2 : 1, vIn: vi, vApex: va, loss, dist, time, seen: 3, score, flags,
          motivo: 'ramal: pierde ' + Math.round(loss * 100) + '% (' + Math.round(vi * 3.6) + '>' + Math.round(va * 3.6) + ' km/h) en ' + Math.round(dist) + ' m' });
        prevA = ja;
      }
      const vAp = VC[k0 & mask], o = zOffK;
      let nAv = NS(Math.max(300, 3 * vAp)); if (nAv > kN - 2) nAv = kN - 2;
      r.pub = { i: rCount, lado: side, tipo: turn > 0.15 ? 'interior' : turn < -0.15 ? 'exterior' : 'recto', giro: turn,
        kAviso: kN - nAv + o, kAbre: k0 + o, kNariz: kN + o, kCola: kC + o, kFin: kF + o,
        sAviso: (kN - nAv + o) * ds, sAbre: (k0 + o) * ds, sNariz: (kN + o) * ds, sCola: (kC + o) * ds, sFin: (kF + o) * ds,
        isla: R_NOSE + W, ancho: R_WB, dMax: hwMax + R_WALL1 + W,
        largoPista: lenM, largoRamal: lenR, tPista: tM, tRamal: tR, vMinPista: vMinM, vMinRamal: vMinR, zonas: zs };
      rCount++; rStats.built++;
      return kF;
    }
    function planRamales() {
      while (rTry + RSPAN + R_ZLOOK <= cFwd) {
        const kF = tryRamal(rTry);
        rTry = kF < 0 ? rTry + NS(120) : kF + NS(700 + 1500 * rrnd());
      }
    }
    function ramRec(i) { if (!(i >= 0 && i < rCount && i >= rCount - RN)) return null; const r = rams[i & (RN - 1)]; return r.k0 >= 0 ? r : null; }
    function ramal(i) { const r = ramRec(i); return r === null ? null : r.pub; }
    // primer ramal que todavía no terminó en s (s público), o null
    function nextRamal(s) {
      for (let i = rCount > RN ? rCount - RN : 0; i < rCount; i++) { const r = rams[i & (RN - 1)]; if (r.k0 >= 0 && r.pub.sFin > s) return r.pub; }
      return null;
    }
    // trazada (d) y velocidad de referencia (m/s) del ramal en la muestra k (interna); NaN donde no hay ramal
    function ramalLine(k) { const r = ramAt(k); return r === null ? NaN : r.line[Math.floor(k) - r.k0 + 1]; }
    function ramalVref(k) { const r = ramAt(k); return r === null ? NaN : r.vref[Math.floor(k) - r.k0 + 1]; }

    // =====================================================================================================
    // API
    // =====================================================================================================
    // Orden de la tubería: plano -> trazada (va adelante del relieve, que la necesita para saber dónde se frena)
    // -> relieve -> vlim. Cada etapa avanza en pasos que dependen solo de su propio estado.
    function advance() {
      vTop += STEP;
      if (prof) {
        let t0 = performance.now(), t1;
        tLine = 0;
        ensureLine(vTop + 2);
        t1 = performance.now(); const tl0 = t1 - t0; t0 = t1;
        tLine = 0; tVis = 0; nSim = 0;
        while (k3 < vTop + 1) planSection();
        t1 = performance.now();
        if (t1 - t0 - tLine > prof.relief) { prof.relief = t1 - t0 - tLine; prof.reliefVis = tVis; prof.reliefSims = nSim; }
        if (tl0 + tLine > prof.line) prof.line = tl0 + tLine;
        t0 = t1;
        speedPass(); carPass();
        t1 = performance.now(); if (t1 - t0 > prof.speed) prof.speed = t1 - t0;
      } else {
        ensureLine(vTop + 2);
        while (k3 < vTop + 1) planSection();
        speedPass(); carPass();
      }
      // adelantar de a poco la trazada que va a pedir la próxima sección (si no, se junta toda en una llamada)
      const want = k3 + LOOKN + 8;
      if (lineFinal < want) ensureLine(lineFinal + 2 * STEP < want ? lineFinal + 2 * STEP : want);
      lastK = vDone > 0 ? vDone : 0;
    }
    function ensure(k) {
      if (!(k > lastK)) return;
      while (lastK < k) advance();
    }
    function trim(k) {
      k = Math.floor(k);
      if (k > lastK) k = lastK;
      if (k > firstK) firstK = k;
    }
    function at(k) {
      return (k >= lastK ? lastK : k > firstK ? Math.floor(k) : firstK) & mask;
    }

    function sample(s, out) {
      let u = s / ds;
      if (!(u > firstK)) u = firstK; else if (u > lastK) u = lastK;
      let k = Math.floor(u);
      if (k >= lastK) k = lastK - 1;
      const f = u - k, a = k & mask, b = (k + 1) & mask;
      out.x = X[a] + (X[b] - X[a]) * f;
      out.z = Z[a] + (Z[b] - Z[a]) * f;
      out.th = TH[a] + (TH[b] - TH[a]) * f;   // th es continuo y acotado, no hay salto de ángulo
      out.kap = KAP[a] + (KAP[b] - KAP[a]) * f;
      return out;
    }

    // terna 3D interpolada: posición Hermite (C1), T y U interpolados y reortonormalizados, R = T × U
    function frame(s, out) {
      let u = s / ds;
      if (!(u > firstK)) u = firstK; else if (u > lastK) u = lastK;
      let k = Math.floor(u);
      if (k >= lastK) k = lastK - 1;
      const f = u - k, a = k & mask, b = (k + 1) & mask, g = 1 - f;
      const f2 = f * f, f3 = f2 * f, h01 = 3 * f2 - 2 * f3, h00 = 1 - h01, h10 = (f3 - 2 * f2 + f) * ds, h11 = (f3 - f2) * ds;
      out.px = h00 * PX[a] + h10 * TX[a] + h01 * PX[b] + h11 * TX[b];
      out.py = h00 * PY[a] + h10 * TY[a] + h01 * PY[b] + h11 * TY[b];
      out.pz = h00 * PZ[a] + h10 * TZ[a] + h01 * PZ[b] + h11 * TZ[b];
      let x = TX[a] * g + TX[b] * f, y = TY[a] * g + TY[b] * f, z = TZ[a] * g + TZ[b] * f;
      let inv = 1 / Math.sqrt(x * x + y * y + z * z);
      x *= inv; y *= inv; z *= inv;
      let vx = UX[a] * g + UX[b] * f, vy = UY[a] * g + UY[b] * f, vz = UZ[a] * g + UZ[b] * f;
      const d = vx * x + vy * y + vz * z;
      vx -= d * x; vy -= d * y; vz -= d * z;
      inv = 1 / Math.sqrt(vx * vx + vy * vy + vz * vz);
      vx *= inv; vy *= inv; vz *= inv;
      out.tx = x; out.ty = y; out.tz = z;
      out.ux = vx; out.uy = vy; out.uz = vz;
      out.rx = y * vz - z * vy; out.ry = z * vx - x * vz; out.rz = x * vy - y * vx;
      return out;
    }
    // ---------- ancho y sección en s continuo (m). Interpolación lineal entre muestras; s se acota a lo generado.
    let ipA = 0, ipB = 0, ipF = 0;
    function ip(s) {
      let u = s / ds;
      if (!(u > firstK)) u = firstK; else if (u > lastK) u = lastK;
      let k = Math.floor(u);
      if (k >= lastK) k = lastK - 1;
      ipF = u - k; ipA = k & mask; ipB = (k + 1) & mask;
    }
    function halfW(s) { ip(s); return HW[ipA] + (HW[ipB] - HW[ipA]) * ipF; }
    function wallD(s) { return halfW(s) + RUNOFF; }
    function bowl(s) { ip(s); return BW[ipA] + (BW[ipB] - BW[ipA]) * ipF; }
    // ---------- garage y calle de salida (ver pista-garage.md). Todo en el mapa plano (s, d); d + = derecha.
    // Losa G_S0..G_S1 -> calle recta hasta G_SAL (muro separador en G_MURO) -> incorporación hasta G_FIN: el borde de
    // afuera del asfalto de la calle se cierra suave sobre la pista y el de adentro se abre en una cuña corta.
    // (la calle es un túnel de 440 m: por eso la recta de largada mide START_M)
    const G_S0 = 96, G_S1 = 110, G_SAL = 550, G_FIN = 770, G_WEDGE = 60;
    const G_MURO = HALF_WIDTH + 1, G_SLAB = 8, G_LANE = 3.2, G_DC = G_MURO + 0.3 + G_SLAB / 2;
    const G_LIN = G_DC - G_LANE / 2, G_LOUT = G_DC + G_LANE / 2, G_WSLAB = G_DC + G_SLAB / 2 + 0.3, G_WLANE = G_LOUT + 0.7;
    let gar = null;
    // boca y fin de la incorporación en s público (Infinity mientras el túnel sigue abierto: ver garageHold), y cuánto
    // está corrida la pista generada respecto del s público (0 salvo con garageHold)
    let gSal = G_SAL, gFin = G_FIN, gOff = 0, gHold = false;
    function gHW(s) { return gHold || s < gOff ? HALF_WIDTH : halfW(s - gOff); }
    // límites manejables (paredes) en d: out.l < 0 < out.r. Fuera del tramo del garage, ±wallD(s).
    // ---------- puerta de regreso (openExit): un carril corto y ciego que sale por la pared de afuera. s público.
    // e(s) va de 0 a 1 en X_T metros desde s0: el carril (X_W de ancho) pasa de estar pegado a la pared por adentro a
    // estar del todo afuera, y la pared de afuera se abre con él; desde sPuerta la pared vieja sigue como separador.
    const X_W = 3.2, X_IN = 1.8, X_SHIFT = 4.1, X_WALL = 4.3, X_EDOOR = 0.915;
    let exitO = null, xS0 = 0, xT = 1, xP = 0, xF = 0, xSide = 1;
    function exitE(s) { const t = (s - xS0) / xT; return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t); }
    function limits(s, out) {
      const w = gHW(s) + RUNOFF;
      out.l = -w; out.r = w;
      if (exitO !== null && s >= xS0 && s < xF) {
        const e = w + X_WALL * exitE(s);
        if (xSide > 0) out.r = e; else out.l = -e;
        return out;
      }
      if (gar === null || s < G_S0 || s >= gFin) return out;
      let e;
      if (s <= G_S1) e = G_WSLAB;
      else if (s <= gSal) e = G_WLANE;
      else e = G_WLANE + (w - G_WLANE) * (s - gSal) / (gFin - gSal);
      if (gar.lado > 0) out.r = e; else out.l = -e;
      return out;
    }
    // muro separador entre calle y pista: su d (centro; espesor garage.muroEsp), o NaN donde no hay
    const COR = { n: 1, l: 0, r: 0, pl: 0, pr: 0, lado: 0, wIn: 0, wOut: 0, pIn: 0, pOut: 0, ramal: -1 };
    function divider(s) {
      if (exitO !== null && s >= xP && s < xF) return xSide * (gHW(s) + RUNOFF);
      return gar !== null && s >= G_S0 && s <= gSal ? gar.muro : NaN;
    }
    // asfalto extra (losa, calle, cuña de incorporación): intervalo en |d| del lado del garage; a >= b si no hay
    let lnA = 0, lnB = 0;
    function laneAbs(s) {
      lnA = lnB = 0;
      if (gar === null || s < G_S0 || s >= gFin) return;
      if (s <= G_S1) { lnA = G_DC - G_SLAB / 2; lnB = G_DC + G_SLAB / 2; return; }
      if (s <= gSal) { lnA = G_LIN; lnB = G_LOUT; return; }
      const t = (s - gSal) / (gFin - gSal), u = (s - gSal) / G_WEDGE, hw = gHW(s);
      lnA = u >= 1 ? hw : G_LIN + (hw - G_LIN) * u;
      lnB = G_LOUT + (hw - G_LOUT) * t * t * (3 - 2 * t);
    }
    // out.a, out.b: bordes en d (con signo, a el de adentro) del asfalto extra en s; devuelve null si ahí no hay
    function lane(s, out) {
      if (exitO !== null && s >= xS0 && s < xF) {
        const c = gHW(s) + RUNOFF - X_IN + X_SHIFT * exitE(s);
        out.a = xSide * (c - X_W / 2); out.b = xSide * (c + X_W / 2);
        return out;
      }
      laneAbs(s);
      if (!(lnB > lnA)) return null;
      out.a = gar.lado * lnA; out.b = gar.lado * lnB;
      return out;
    }
    // ¿(s, d) es asfalto? (pista, losa, calle o cuña)
    function paved(s, d) {
      if (Math.abs(d) <= gHW(s)) return true;
      if (exitO !== null && s >= xS0 && s < xF && d * xSide > 0) {
        const c = gHW(s) + RUNOFF - X_IN + X_SHIFT * exitE(s), a = d * xSide;
        return a >= c - X_W / 2 && a <= c + X_W / 2;
      }
      if (RAM && rCount > 0 && !gHold && s >= gOff) {
        const c = corridors(s - gOff, COR);
        if (c.lado !== 0) return d >= c.pl && d <= c.pr || (c.n === 2 && d * c.lado >= c.pIn * c.lado && d * c.lado <= c.pOut * c.lado);
      }
      if (gar === null || s < G_S0 || s >= gFin) return false;
      laneAbs(s);
      const a = d * gar.lado;
      return a >= lnA && a <= lnB;
    }
    // Abre la puerta de regreso por delante de (s, v) del lado pedido. Devuelve su descripción (también en track.exit)
    // o null si en un tramo razonable la geometría no da. Una sola a la vez: si ya hay una, devuelve esa.
    const xStats = { asked: 0, opened: 0, shifted: 0, failed: 0 };
    function openExit(s, lado, v) {
      if (exitO !== null) return exitO;
      xStats.asked++;
      if (gHold) return null;
      const side = lado < 0 ? -1 : 1, vv = v > 0 ? v : 0;
      const T = Math.min(110, Math.max(60, 0.8 * vv)), len = Math.min(200, Math.max(120, T + 80));
      const kE = Math.floor((s - gOff) / ds);               // ojo: muestra interna donde está el jugador
      let s0 = Math.ceil((s + Math.max(80, 2.75 * vv)) / ds) * ds;
      const lim = gar !== null ? gFin + 60 : 60;
      if (s0 < lim) s0 = Math.ceil(lim / ds) * ds;
      for (let tr = 0; tr < 24; tr++, s0 += 20) {
        const ka = Math.floor((s0 - gOff) / ds) - 5, kb = Math.ceil((s0 + len - gOff) / ds) + 5, kP = Math.round((s0 + 0.822 * T - gOff) / ds);
        if (ka < firstK + 2 || kb > lastK - 2) break;
        let ok = true;
        for (let k = ka; k <= kb && ok; k++) {
          const j = k & mask, kp = side * KAP[j];
          if (kp > 0 && kp * (HW[j] + RUNOFF + X_WALL) > 0.85) ok = false;
          else if (2 * BW[j] > 0.2 * HW[j] || TW[j] > 0.009 || TW[j] < -0.009) ok = false;
        }
        if (ok && RAM) for (let i = rCount > RN ? rCount - RN : 0; i < rCount && ok; i++) { const r = rams[i & (RN - 1)]; if (r.k0 >= 0 && r.side === side && r.k0 < kb && r.kF > ka) ok = false; }
        // la puerta se ve desde donde está el jugador (en la banquina de ese lado) y en todo el camino hasta ella
        if (ok) {
          const dE = side * (HW[(kE > firstK ? kE : firstK) & mask] + 3);
          for (let ke = kE > firstK + 1 ? kE : firstK + 1; ke < kP - 8 && ok; ke += 8) if (!rayClear(ke, dE, kP, 3)) ok = false;
        }
        if (!ok) continue;
        if (tr > 0) xStats.shifted++;
        xStats.opened++;
        xS0 = s0; xT = T; xP = s0 + 0.822 * T; xF = s0 + len; xSide = side;
        exitO = { lado: side, s0, sPuerta: xP, sFin: xF, ancho: X_W, largo: len, transicion: T, muroEsp: 0.3 };
        return exitO;
      }
      xStats.failed++;
      return null;
    }
    function closeExit() { exitO = null; }
    // centro del carril de la puerta en s (d con signo), o NaN donde no hay
    function exitD(s) { return exitO !== null && s >= xS0 && s < xF ? xSide * (gHW(s) + RUNOFF - X_IN + X_SHIFT * exitE(s)) : NaN; }
    function sectionY(s, d) {
      ip(s);
      const b = BW[ipA] + (BW[ipB] - BW[ipA]) * ipF;
      return b === 0 ? 0 : secH(b, HW[ipA] + (HW[ipB] - HW[ipA]) * ipF, d);
    }
    function sectionSlope(s, d) {
      ip(s);
      const b = BW[ipA] + (BW[ipB] - BW[ipA]) * ipF;
      return b === 0 ? 0 : secS(b, HW[ipA] + (HW[ipB] - HW[ipA]) * ipF, d);
    }
    const EF = { px: 0, py: 0, pz: 0, tx: 1, ty: 0, tz: 0, rx: 0, ry: 0, rz: 1, ux: 0, uy: 1, uz: 0 };
    // como embed, pero h se mide desde la superficie real de la sección (cóncava) y no desde su plano
    function embedS(s, d, h, out) {
      return embed(s, d, h + sectionY(s, d), out);
    }
    function embed(s, d, h, out) {
      frame(s, EF);
      out.x = EF.px + d * EF.rx + h * EF.ux;
      out.y = EF.py + d * EF.ry + h * EF.uy;
      out.z = EF.pz + d * EF.rz + h * EF.uz;
      return out;
    }

    // componente a lo largo del eje del vector eje(k) -> (x,z); >0 si el punto está más adelante
    function along(k, x, z) {
      const i = k & mask;
      return (x - X[i]) * Math.cos(TH[i]) + (z - Z[i]) * Math.sin(TH[i]);
    }
    function dist2(k, x, z) {
      const i = k & mask, dx = x - X[i], dz = z - Z[i];
      return dx * dx + dz * dz;
    }
    function project(x, z, kHint, out) {
      let k = Math.floor(kHint);
      if (!(k > firstK)) k = firstK; else if (k > lastK) k = lastK;
      let best = dist2(k, x, z);
      const k0 = k;
      for (let n = 0; n < 200 && k < lastK; n++) {
        const d = dist2(k + 1, x, z);
        if (d >= best) break;
        best = d; k++;
      }
      if (k === k0) {
        for (let n = 0; n < 200 && k > firstK; n++) {
          const d = dist2(k - 1, x, z);
          if (d >= best) break;
          best = d; k--;
        }
      }
      // encajar el segmento [k, k+1] donde la componente longitudinal cambia de signo
      if (k >= lastK) k = lastK - 1;
      for (let n = 0; n < 8 && k > firstK && along(k, x, z) < 0; n++) k--;
      for (let n = 0; n < 8 && k < lastK - 1 && along(k + 1, x, z) >= 0; n++) k++;
      // regula falsi (Illinois) sobre la misma interpolación que usa sample()
      const a = k & mask, b = (k + 1) & mask;
      const ax = X[a], az = Z[a], at_ = TH[a], ex = X[b] - ax, ez = Z[b] - az, et = TH[b] - at_;
      let lo = 0, hi = 1, flo = along(k, x, z), fhi = along(k + 1, x, z), f = 0;
      if (flo <= 0) f = 0;
      else if (fhi >= 0) f = 1;
      else {
        let side = 0;
        for (let n = 0; n < 12; n++) {
          f = lo + (hi - lo) * flo / (flo - fhi);
          const th = at_ + et * f;
          const v = (x - ax - ex * f) * Math.cos(th) + (z - az - ez * f) * Math.sin(th);
          if (v > 1e-7) { lo = f; flo = v; if (side === 1) fhi *= 0.5; side = 1; }
          else if (v < -1e-7) { hi = f; fhi = v; if (side === -1) flo *= 0.5; side = -1; }
          else break;
        }
      }
      const th = at_ + et * f;
      out.s = (k + f) * ds;
      out.d = -(x - ax - ex * f) * Math.sin(th) + (z - az - ez * f) * Math.cos(th);
      out.k = f >= 1 ? k + 1 : k;
      return out;
    }

    // muestra 0
    PY[0] = Y0; TX[0] = 1; RZ[0] = 1; UY[0] = 1; HW[0] = HALF_WIDTH;
    begin(); straight(START_M); flatOK(); widthPass(true); commitFlat();

    const track = {
      seed, ds,
      halfWidth: HALF_WIDTH,
      wallDist: WALL,
      get firstK() { return firstK; },
      get lastK() { return lastK; },
      ensure, trim,
      x: k => X[at(k)],
      z: k => Z[at(k)],
      th: k => TH[at(k)],
      kap: k => KAP[at(k)],
      kapV: k => KV[at(k)],
      vlim: k => V[at(k)],
      line: k => LINE[at(k)],
      // auto real (ver 5): velocidad a la que pasa por k un auto al límite que viene de atrás, y zonas de frenada
      vref: k => { const j = at(k); return k <= cFwd ? VC[j] : V[j]; },
      get refK() { return cFwd; },                    // hasta dónde vref es el perfil del auto (más allá, vlim)
      nextZone, zone,
      get zoneCount() { return zCount; },             // las zonas van numeradas 0..zoneCount-1 (se guardan las últimas 256)
      get zoneK() { return zScan - 1; },              // todo vértice con k <= zoneK ya tiene su zona
      zoneFlags: { narrow: Z_NARROW, chain: Z_CHAIN, crest: Z_CREST, down: Z_DOWN, camber: Z_CAMBER, blind: Z_BLIND, lift: Z_LIFT },
      carModel: carSrc, carVmax: VMAXc,
      // garage y calle de salida: track.garage (objeto, o null si la largada no sirve) se arma al final de createTrack
      garage: null, limits, divider, lane, paved,
      // puerta de regreso al garage
      openExit, closeExit, exitD, get exit() { return exitO; },
      // ramales (solo con opts.ramales; si no, ramalCount = 0 y corridors da siempre la calzada sola)
      ramales: RAM, corridors, ramal, nextRamal, ramalLine, ramalVref,
      get ramalCount() { return rCount; },
      get ramalK() { return RAM ? rTry - 1 : lastK; },           // todo ramal que se abre en k <= ramalK ya existe
      sample, project, frame, embed, sight,
      // ancho variable y sección cóncava (halfWidth y wallDist de arriba quedan como valores nominales)
      halfW, wallD, bowl, sectionY, sectionSlope, embedS,
      halfWidthMin: W_MIN, halfWidthMax: W_MAX, runoff: RUNOFF, wallDistMax: W_MAX + RUNOFF, bowlMax: BOWL_MAX, lineInset: LINE_IN,
      // fuera de contrato: diagnóstico para los tests
      debug: { twist: k => TW[at(k)], get cap() { return cap; },
        // el mismo patrón de rayos del generador, sobre la geometría final (para tests): -1 si pasa, o el ojo que falla
        zoneCheck(kb, kt, ka, T) {
          let ke = kb, t = 0;
          while (ke > firstK && t < T) { t += ds / V[ke & mask]; ke--; }
          return zoneRays(ke, kb, kt, ka);
        },
 ram: rStats, flat: flatStats, relief: stats3, line: lineStats, moveNames: MOVE_NAMES, prof },
    };
    ensure(2600);       // de paso deja caliente el generador antes del primer frame
    // El garage va sobre la recta de largada (siempre recta, plana, sin concavidad y de ancho nominal: se verifica).
    {
      const side = opts.garageSide < 0 ? -1 : 1, kEnd = NS(G_FIN + 60);
      let ok = true;
      for (let k = 0; k <= kEnd; k++) {
        const j = k & mask;
        if (Math.abs(KAP[j]) > 1e-9 || Math.abs(KV[j]) > 1e-9 || Math.abs(TW[j]) > 1e-9 || BW[j] !== 0 || Math.abs(HW[j] - HALF_WIDTH) > 1e-9) ok = false;
      }
      if (zCount > 0 && zones[0].sBrake < G_FIN + 100) ok = false;         // ninguna frenada encima de la incorporación
      if (ok) {
        const sC = 0.5 * (G_S0 + G_S1), dC = side * G_DC, th = TH[NS(sC) & mask], x0 = X[0] + sC * Math.cos(TH[0]), z0 = Z[0] + sC * Math.sin(TH[0]);
        gar = {
          lado: side, s: sC, d: dC, th, x: x0 - dC * Math.sin(th), z: z0 + dC * Math.cos(th),      // pose de partida (mapa plano)
          sAtras: G_S0, sCalle: G_S1, sSalida: G_SAL, sCuna: G_SAL + G_WEDGE, sFin: G_FIN,
          muro: side * G_MURO, muroEsp: 0.3, dCalle: dC, anchoCalle: G_LANE,
          losa: { s: sC, d: dC, th, largo: G_S1 - G_S0, ancho: G_SLAB, s0: G_S0, s1: G_S1, dIn: side * (G_DC - G_SLAB / 2), dOut: side * (G_DC + G_SLAB / 2) },
        };
        gar.abierto = true; gar.sRehecho = Infinity;
        track.garage = gar;
      }
    }
    track.rev = 0;
    track.releaseGarage = () => (gar ? gar.sSalida : NaN);
    if (!opts.garageHold || gar === null) return track;

    // =====================================================================================================
    // TÚNEL DE LARGO INDEFINIDO (createTrack({ garageHold: true })). Ver pista-garage.md.
    // =====================================================================================================
    // Mientras el garage no se libera, la pista pública es una recta virtual (plana, ancho nominal, sin zonas) de
    // cualquier largo: no cuesta nada y se recorta sola. releaseGarage() fija la boca y, de ahí en más, la pista
    // pública es esa recta hasta la muestra H seguida de la pista generada (`track`, intacta) corrida H muestras:
    // k público = k generado + H, x público = x generado + H·ds. Lo que estaba expuesto como recta más allá de
    // garage.sRehecho pasa a ser la pista de verdad (track.rev sube: quien lo haya dibujado/usado lo rehace).
    const core = track;
    let hold = true, H = 0, Hs = 0, vFirst = 0, vLast = core.lastK;
    gHold = true; gSal = gFin = Infinity;
    gar.abierto = false; gar.sSalida = gar.sCuna = gar.sFin = Infinity;
    const str = k => hold || k < H;                      // ¿esa muestra es de la recta virtual?
    const strS = s => hold || s < Hs;
    const pub = {
      seed, ds, halfWidth: HALF_WIDTH, wallDist: WALL,
      get firstK() { return !hold && core.firstK > 0 ? core.firstK + H : hold || vFirst < H ? vFirst : H; },
      get lastK() { return hold ? vLast : core.lastK + H; },
      ensure(k) { if (hold) { k = Math.ceil(k); if (k > vLast) vLast = k; } else core.ensure(k - H); },
      trim(k) {
        k = Math.floor(k);
        if (hold) { if (k > vLast) k = vLast; if (k > vFirst) vFirst = k; return; }
        if (k > vFirst) vFirst = k;
        if (k > H) core.trim(k - H);
      },
      x: k => (str(k) ? Math.floor(k < pub.firstK ? pub.firstK : hold && k > vLast ? vLast : k) * ds : core.x(k - H) + Hs),
      z: k => (str(k) ? 0 : core.z(k - H)),
      th: k => (str(k) ? 0 : core.th(k - H)),
      kap: k => (str(k) ? 0 : core.kap(k - H)),
      kapV: k => (str(k) ? 0 : core.kapV(k - H)),
      vlim: k => (str(k) ? VCAP : core.vlim(k - H)),
      line: k => (str(k) ? 0 : core.line(k - H)),
      vref: k => (str(k) ? VMAXc : core.vref(k - H)),
      get refK() { return hold ? vLast : core.refK + H; },
      nextZone: s => (hold ? null : core.nextZone(s)),   // (las zonas ya están en coordenadas públicas: zOffK)
      zone: i => (hold ? null : core.zone(i)),
      get zoneCount() { return hold ? 0 : core.zoneCount; },
      get zoneK() { return hold ? vLast : core.zoneK + H; },
      zoneFlags: core.zoneFlags, carModel: carSrc, carVmax: VMAXc,
      garage: gar, limits, divider, lane, paved, rev: 0,
      openExit, closeExit, exitD, get exit() { return exitO; },      // (todo en s público: usan gOff)
      ramales: RAM,
      corridors(s, out) {
        if (!strS(s)) return core.corridors(s - Hs, out);
        out.n = 1; out.l = -WALL; out.r = WALL; out.pl = -HALF_WIDTH; out.pr = HALF_WIDTH; out.lado = 0;
        out.wIn = out.wOut = out.pIn = out.pOut = NaN; out.ramal = -1;
        return out;
      },
      ramal: i => (hold ? null : core.ramal(i)),
      nextRamal: s => (hold ? null : core.nextRamal(s)),   // (los ramales ya están en coordenadas públicas)
      ramalLine: k => (str(k) ? NaN : core.ramalLine(k - H)),
      ramalVref: k => (str(k) ? NaN : core.ramalVref(k - H)),
      get ramalCount() { return hold ? 0 : core.ramalCount; },
      get ramalK() { return hold ? vLast : core.ramalK + H; },
      sample(s, out) {
        if (strS(s)) { out.x = s < 0 ? 0 : s; out.z = 0; out.th = 0; out.kap = 0; return out; }
        core.sample(s - Hs, out); out.x += Hs; return out;
      },
      project(x, z, kHint, out) {
        if (!hold && (kHint >= H + 400 || (kHint >= H - 50 && x >= Hs))) {
          core.project(x - Hs, z, kHint - H, out); out.k += H; out.s += Hs; return out;
        }
        let s = x < 0 ? 0 : x;
        if (hold && s > vLast * ds) s = vLast * ds;
        out.s = s; out.d = z; out.k = Math.floor(s / ds);
        return out;
      },
      frame(s, out) {
        if (strS(s)) {
          out.px = s < 0 ? 0 : s; out.py = Y0; out.pz = 0; out.tx = 1; out.ty = 0; out.tz = 0;
          out.rx = 0; out.ry = 0; out.rz = 1; out.ux = 0; out.uy = 1; out.uz = 0; return out;
        }
        core.frame(s - Hs, out); out.px += Hs; return out;
      },
      embed(s, d, h, out) {
        if (strS(s)) { out.x = s < 0 ? 0 : s; out.y = Y0 + h; out.z = d; return out; }
        core.embed(s - Hs, d, h, out); out.x += Hs; return out;
      },
      embedS(s, d, h, out) {
        if (strS(s)) { out.x = s < 0 ? 0 : s; out.y = Y0 + h; out.z = d; return out; }
        core.embedS(s - Hs, d, h, out); out.x += Hs; return out;
      },
      sight: k => (str(k) ? SIGHT_MAX : core.sight(k - H)),
      halfW: s => (strS(s) ? HALF_WIDTH : core.halfW(s - Hs)),
      wallD: s => (strS(s) ? HALF_WIDTH + RUNOFF : core.wallD(s - Hs)),
      bowl: s => (strS(s) ? 0 : core.bowl(s - Hs)),
      sectionY: (s, d) => (strS(s) ? 0 : core.sectionY(s - Hs, d)),
      sectionSlope: (s, d) => (strS(s) ? 0 : core.sectionSlope(s - Hs, d)),
      halfWidthMin: W_MIN, halfWidthMax: W_MAX, runoff: RUNOFF, wallDistMax: W_MAX + RUNOFF, bowlMax: BOWL_MAX, lineInset: LINE_IN,
      debug: core.debug, core,
      get offsetK() { return H; },                      // muestras de recta virtual delante de la pista generada
      // Fija la boca del túnel por delante del jugador (s, v en m y m/s) y devuelve sSalida. Llamarla de nuevo no cambia nada.
      releaseGarage(sJ, vJ) {
        if (!hold) return gar.sSalida;
        const want = (sJ > gar.s ? sJ : gar.s) + Math.max(200, 2.5 * (vJ > 0 ? vJ : 0));
        H = Math.max(0, Math.ceil((want - G_SAL) / ds)); Hs = H * ds;
        gSal = H > 0 ? G_SAL + Hs : Math.ceil(want);
        gFin = gSal + (G_FIN - G_SAL);
        gOff = Hs; gHold = false; hold = false;
        gar.abierto = true; gar.sSalida = gSal; gar.sCuna = gSal + G_WEDGE; gar.sFin = gFin;
        gar.sRehecho = Hs + START_M;
        // las zonas ya generadas pasan a coordenadas públicas, y las que vengan salen corridas
        for (let i = 0; i < ZN; i++) {
          const q = zones[i];
          if (q.i < 0) continue;
          q.kBrake += H; q.kTurn += H; q.kApex += H; q.kExit += H;
          q.sBrake = q.kBrake * ds; q.sTurn = q.kTurn * ds; q.sApex = q.kApex * ds; q.sExit = q.kExit * ds;
        }
        for (let i = 0; i < rams.length; i++) {
          const p = rams[i].k0 >= 0 ? rams[i].pub : null;
          if (p === null) continue;
          p.kAviso += H; p.kAbre += H; p.kNariz += H; p.kCola += H; p.kFin += H;
          p.sAviso += Hs; p.sAbre += Hs; p.sNariz += Hs; p.sCola += Hs; p.sFin += Hs;
          for (const q of p.zonas) {
            q.kBrake += H; q.kTurn += H; q.kApex += H; q.kExit += H;
            q.sBrake += Hs; q.sTurn += Hs; q.sApex += Hs; q.sExit += Hs;
          }
        }
        zOffK = H;
        if (vLast - H > core.lastK) core.ensure(vLast - H);       // nada de lo ya expuesto queda sin pista
        pub.rev = 1;
        return gSal;
      },
    };
    return pub;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = NG;
})();
