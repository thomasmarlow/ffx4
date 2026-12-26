// ESTELA — traffic.js (V3): rivales cinemáticos en coordenadas de pista (s, d, v). Ver CONTRATO.md.
// Convención: d > 0 = derecha; adelante = (cos th, sin th) en (x, z). Sin DOM ni THREE. Sin allocs en update().
//
// Lateral: todo se decide en el desvío respecto de la trazada, e = d - line(s). Con e = 0 el auto calca la trazada
// (su velocidad lateral va por adelantado); pasar, defender, ceder o errar son desvíos que se suman a ella.
// Una persona = un color = una forma de correr (tabla PERSONAS).
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  const LEN = 5.5, WB = 3.6, MASS = 800, IZ = 1000, G = 9.81, AERO = 0.003, DRAG = 0.00098;
  // velocidad (m/s) en el corte por marcha, para rpm y marcha de los rivales: si está, manda NG.CAR.gearTopSpeed
  const TOPS8 = [38, 50, 62, 73, 83, 91, 97, 102], TOPS10 = [38, 50, 62, 73, 83, 91, 97, 102, 111, 120];
  const CIRC = [-1.8, 0, 1.8], CR = 1.0;

  // w: peso en la mezcla · lo/hi: ritmo (fracción de vlim) · late: 1 frena en el límite, -1 frena temprano
  // gB/gV: distancia al seguir (m, s) · nerve: horizonte con que evalúa un hueco (menos = más atrevido)
  // sep/sepP: separación lateral al pasar rival/jugador · def: metros que deja por adentro al defender (0 = no defiende)
  // use: cuánto del ancho usa · wob: imprecisión (m) · var: variación de ritmo · errT: s entre errores (0 = nunca)
  // tin/tvar: cuántos metros antes (+) o después (−) dobla, y cuánto le varía · tail: cola que se va al acelerar · wig: correcciones
  const PERSONAS = [
    { name: 'agresivo',  color: 0xff2a38, w: 0.24, lo: 0.89, hi: 0.95, late: 1.0, gB: 1.5, gV: 0.035, nerve: 0.45, sep: 2.65, sepP: 3.05, def: 2.1, use: 1.0, wob: 0.12, var: 0.008, errT: 75, tin: -1.2, tvar: 2.0, tail: 0.06, wig: 0, yields: false },
    { name: 'limpio',    color: 0xffb01f, w: 0.22, lo: 0.92, hi: 0.965, late: 0.4, gB: 3.0, gV: 0.12, nerve: 1.1, sep: 3.1, sepP: 3.7, def: 0, use: 1.0, wob: 0.08, var: 0.005, errT: 0, tin: 0, tvar: 1.2, tail: 0.015, wig: 0, yields: false },
    { name: 'errático',  color: 0xff2bd6, w: 0.19, lo: 0.85, hi: 0.94, late: 0.6, gB: 3.0, gV: 0.10, nerve: 0.75, sep: 2.8, sepP: 3.4, def: 0, use: 0.95, wob: 0.55, var: 0.045, errT: 7, tin: 0, tvar: 4.0, tail: 0.05, wig: 0.012, yields: false },
    { name: 'novato',    color: 0xa8ff2e, w: 0.18, lo: 0.78, hi: 0.84, late: -1, gB: 5.0, gV: 0.22, nerve: 1.5, sep: 3.2, sepP: 3.8, def: 0, use: 0.86, wob: 0.22, var: 0.012, errT: 0, tin: 2.5, tvar: 2.0, tail: 0, wig: 0.004, yields: true },
    { name: 'metrónomo', color: 0x8f4dff, w: 0.13, lo: 0.88, hi: 0.90, late: 0, gB: 3.0, gV: 0.12, nerve: 1.0, sep: 2.9, sepP: 3.5, def: 0, use: 1.0, wob: 0, var: 0, errT: 0, tin: 0, tvar: 0.3, tail: 0, wig: 0, yields: false },
    { name: 'as',        color: 0xf4f2ff, w: 0.045, lo: 0.98, hi: 0.99, late: 0.9, gB: 2.0, gV: 0.06, nerve: 0.65, sep: 2.8, sepP: 3.3, def: 2.4, use: 1.0, wob: 0.03, var: 0.002, errT: 0, tin: 0, tvar: 0.6, tail: 0.02, wig: 0, yields: false },
  ];
  const AS = 5;
  // ventana (m respecto del jugador): salida y zonas de reaparición
  const OUT_BACK = -280;      // (el borde de adelante, outF, se estira con más de 24 autos)
  const NEAR = 520;           // "a la vista"
  const SEP = 2.7;            // separación lateral mínima entre centros, rival-rival
  const HARD_D = 2.16, HARD_S = LEN + 0.35;

  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  NG.createTraffic = function createTraffic(opts) {
    const track = opts.track;
    const count = opts.count === undefined ? 24 : opts.count;
    const OFF_S = -1e9;           // s de un auto inactivo: lejos de todo, no entra en ninguna cuenta de distancias
    // cuántos corren (setCount) y densidad relativa a los 14 con que se calibró el flujo
    let goalN = Math.max(1, Math.min(count, Math.round(opts.active === undefined ? count : opts.active))), dens = 1, outF = 920;
    function setDens() { outF = 920 + 15 * clamp(goalN - 24, 0, 24); dens = goalN / 14 * 1200 / (outF + 280); }
    setDens();
    const ds = track.ds;
    const W = track.halfWidth - 1.2;
    const WALL = (track.wallDist || 14) - 1.3;

    let seed = ((opts.seed === undefined ? 1 : opts.seed) ^ 0x9e3779b9) >>> 0;
    function rnd() { // mulberry32
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    const cars = [];
    for (let i = 0; i < count; i++) {
      cars.push({
        id: i, active: true, s: 0, d: 0, v: 0, x: 0, z: 0, psi: 0, steer: 0, braking: false,
        rpm: 4000, color: PERSONAS[0].color, skill: 0.9, persona: PERSONAS[0].name,
        gen: 0,                     // sube en cada reaparición
        lock: 0,                    // 0..1 ruedas bloqueadas (humo, si el render quiere)
        // internos
        give: 0,
        leave: false, leaveT: 0,                     // sobra: se va cuando no se lo ve (y hace cuánto)
        pi: 0, dv: 0, ffv: 0, yaw: 0, a: 0, ph: 0, side: 1, passId: -1, passSide: 0, stun: 0, stuckT: 0, brakeT: 0, gear: 1,
        // movimiento: rumbo respecto de la pista, curvatura recorrida, deriva; camino de referencia; objetivo lateral
        al: 0, phi: 0, kv: 0, beta: 0, r0: 0, r1: 0, r2: 0, lam: 1, om: 1, passT: 0, last: -1, lastSd: 0, lastSep: 0,
        tv: 0, eT: 0, evT: 0, am: 10, fast: false, emg: false, hurry: false, draft: 0, drafting: 0,
        cS: -1e9, cIn: 0, cV: 96, cK: 0,              // próxima curva: inicio, lado de adentro, velocidad, curvatura
        defS: -1e9, defIn: 0, defOn: false,           // defensa: inicio de la curva que cubre
        yT: 0, ySide: 0, slowSd: 0,                            // cediendo el paso
        err: 0, errT: 0, errIn: 20, errAmp: 0, errS: 0, errD: 0,
        nErr: 0, nDef: 0, nYield: 0,                  // contadores (diagnóstico)
      });
    }
    const stats = { passed: 0, passedBy: 0 };
    const traffic = { cars, stats, lastImpact: 0, update, setPace, setCount };

    // obstáculos: 0..count-1 rivales, count = jugador. oE/oEv: desvío de la trazada y su velocidad
    const N = count + 1, P = count;
    const oS = new Float64Array(N), oD = new Float64Array(N), oV = new Float64Array(N);
    const oE = new Float64Array(N), oEv = new Float64Array(N), oEW = new Float64Array(N), oEL = new Float64Array(N);
    const order = new Int32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    const wt = new Float64Array(PERSONAS.length);
    const smp = { x: 0, z: 0, th: 0, kap: 0 };

    let inited = false, time = 0, frame = 0;
    let pS = 0, pD = 0, pV = 0, pDv = 0;    // jugador: s, d y velocidades en pista
    let emaV = 0, emaL = 1, pace = 0.5;     // ritmo reciente del jugador / perfil
    let nNear = 0, nClose = 0, nAhead = 0, slowSide = -1;
    let vis = 690, addT = 0;                // m hacia adelante a partir de los que un auto no se ve; pausa entre altas
    let lineDev = 0, pFol = 1, pLine = 0;   // ¿el jugador sigue la trazada? (0..1) y trazada donde está

    function vlimAt(s) {
      const u = clamp(s / ds, track.firstK, track.lastK - 1), k = Math.min(Math.floor(u), track.lastK - 1), f = u - k;
      return track.vlim(k) * (1 - f) + track.vlim(k + 1) * f;
    }

    // ---------- ritmo global ----------
    // Todo se mide contra lo que puede el auto del jugador: NG.CAR.limits = { lat(v), brake(v), accel(v) } de physics.js
    // (m/s²). Si no está, la envolvente medida de la v4. De ahí sale el perfil REF de los rivales, con su propia curva
    // y su propia pasada de frenado sobre la trazada (de track.vlim no se usa nada: supone un auto con menos agarre):
    //  · hasta 0.80: un piloto que usa una parte fija del límite (~63 % en curva con 0.80), frena antes y más suave,
    //    sale más manso, y en las rectas casi no pierde punta (RP^0.3);
    //  · en 1.10: el límite del auto. En el medio, rLev (0..1) mezcla.
    // Las personas se juntan al subir: en el nivel máximo no hay chicanas móviles.
    const VT = 151, V96 = 96;                       // V96: tope de velocidad con que se calibraron los niveles
    let VMAX = V96, TOPS = TOPS8;                    // punta del auto del jugador (limits.vmax) y sus marchas
    const LAT = new Float64Array(VT), BRK = new Float64Array(VT), ACC = new Float64Array(VT);
    // limits.combo / comboBrake: cuánto de lat(v) conserva frenando y cuánto de brake(v) le queda doblando (1 = no hay reserva)
    let limSrc = null, limGen = 0, muG = 2, combo = 1, comboB = 1;
    const comboAt = v => 1 + (combo - 1) * clamp((v - 13.7) / 8.5, 0, 1);      // despacio lo limita el tope de volante
    const TRAIL = 12;                                                          // m que puede seguir frenando ya metido en la curva
    function decel(v) { return 1.395 * (G + AERO * v * v) + DRAG * v * v; }
    const latOld = v => MU_T * (G + AERO * v * v), brkOld = v => 1.2 * decel(v);
    const accOld = v => Math.min(10 + 0.0022 * v * v, 650000 / (MASS * Math.max(v, 3))) - DRAG * v * v;
    function loadLimits() { // tablas cada 1 m/s, suavizadas ±3 m/s (la aceleración real tiene dientes por las marchas)
      const L = (NG.CAR && NG.CAR.limits) || null;
      if (L === limSrc && limGen > 0) return;
      limSrc = L; limGen++;
      const more = !!L && L.vmax > 60 && L.vmax < 145, gt = NG.CAR && NG.CAR.gearTopSpeed;
      VMAX = more ? L.vmax : V96;
      TOPS = gt && gt.length > 2 && gt[0] > 5 && gt[gt.length - 1] > 0.97 * VMAX ? gt : more && VMAX > 104 ? TOPS10 : TOPS8;
      const get = (f, old, i, lo) => { let y = NaN; if (L && typeof L[f] === 'function') y = L[f](i); return Number.isFinite(y) && y > lo ? y : old(i); };
      const fill = (T, f, old, lo) => {
        for (let i = 0; i < VT; i++) {
          let sum = 0, n = 0;
          for (let j = -3; j <= 3; j++) { const u = clamp(i + j, 8, VMAX); sum += get(f, old, u, lo); n++; }
          T[i] = sum / n;
        }
      };
      fill(LAT, 'lat', latOld, 3); fill(BRK, 'brake', brkOld, 3); fill(ACC, 'accel', accOld, -20);
      muG = LAT[20] / (G + AERO * 400);
      combo = L && L.combo > 1 ? Math.min(3, L.combo) : 1;
      comboB = combo > 1 && L.comboBrake > 0.2 ? Math.min(1, L.comboBrake) : 1;
    }
    function tab(T, v) { const u = clamp(v, 0, VT - 2), i = Math.floor(u); return T[i] + (T[i + 1] - T[i]) * (u - i); }

    const RN = 1024, RM = RN - 1, REF = new Float64Array(RN), FUL = new Float64Array(RN);
    // por muestra (se calculan una vez): velocidad de curva con todo el agarre, parte que usan los niveles bajos, cuánto es
    // de curva rapidísima (0..1), y largo sobre la trazada
    const KTAG = new Int32Array(RN).fill(-1), KGEN = new Int32Array(RN);
    const KV2 = new Float64Array(RN);                // ídem KV1 pero frenando (entrada de curva)
    const KV1 = new Float64Array(RN), KSH = new Float64Array(RN), KFA = new Float64Array(RN), KLEN = new Float64Array(RN);
    const RBACK = 170, RFWD = 680, RSET = 220;    // muestras (m / ds) alrededor del jugador + margen de convergencia
    const MU_V = 1.55, MU_T = 1.83, LEV0 = 0.80, LEV1 = 1.10;
    let RP = clamp(opts.pace === undefined ? 0.86 : opts.pace, 0.5, LEV1), RPgoal = RP;
    let rLev = 0, rTop = 1, rBrk = 1, rGrip = 1, rPow = 1, spread = 1;
    let rLo = 1, rHi = 0, rAt = -1e9;
    function level() {
      const p = Math.min(RP, LEV0);
      const t = clamp((RP - LEV0) / (LEV1 - LEV0), 0, 1);
      rLev = 0.35 * t + 0.65 * Math.sin(t * Math.PI / 2);   // los niveles altos quedan cerca del límite
      rTop = Math.pow(p, 0.3); rTop += (1 - rTop) * rLev;
      rBrk = p * p; rBrk += (1.12 - rBrk) * rLev;       // × desaceleración del perfil de la pista
      rGrip = p * p; rPow = Math.pow(p, 0.5);
      spread = 1 - 0.8 * rLev;
    }
    level();
    const eff = x => 1 - (1 - x) * spread;              // ritmo de persona en este nivel, y su inversa
    const raw = x => 1 - (1 - x) / spread;
    // velocidad de curva con el agarre mu·(g + AERO·v²): forma cerrada, para las proporciones de los niveles
    function vCurve(mu, kap, kv) {
      const e = kap - mu * (AERO + kv);
      return e > 1e-5 ? Math.min(V96, Math.sqrt(mu * G / e)) : V96;
    }
    function sampleK(k) {
      const i = k & RM;
      if (KTAG[i] === k && KGEN[i] === limGen) return i;
      KTAG[i] = k; KGEN[i] = limGen;
      const j = Math.max(track.firstK + 1, k);
      const a0 = track.th(j - 1), a1 = track.th(j), a2 = track.th(j + 1), l0 = track.line(j - 1), l1 = track.line(j), l2 = track.line(j + 1);
      const x0 = track.x(j - 1) - Math.sin(a0) * l0, z0 = track.z(j - 1) + Math.cos(a0) * l0;
      const x1 = track.x(j) - Math.sin(a1) * l1, z1 = track.z(j) + Math.cos(a1) * l1;
      const x2 = track.x(j + 1) - Math.sin(a2) * l2, z2 = track.z(j + 1) + Math.cos(a2) * l2;
      const ax = x1 - x0, az = z1 - z0, bx = x2 - x1, bz = z2 - z1, cx = x2 - x0, cz = z2 - z0;
      const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz);
      const kap = Math.abs(2 * (ax * bz - az * bx) / (la * lb * Math.sqrt(cx * cx + cz * cz)));
      let kv = track.kapV ? track.kapV(j) : 0; if (kv < 0) kv *= 0.5;       // los lomos descargan la mitad (como en el juego)
      let lo = 4, hi = VMAX;
      if (latAt(hi, kv) < kap * hi * hi) {
        for (let q = 0; q < 14; q++) { const m = 0.5 * (lo + hi); if (latAt(m, kv) < kap * m * m) hi = m; else lo = m; }
      } else lo = VMAX;
      let v2 = lo;
      if (combo > 1 && lo < VMAX) {
        let a = lo, b = VMAX;
        if (latAt(b, kv) * comboAt(b) >= kap * b * b) a = b;
        else for (let q = 0; q < 12; q++) { const m = 0.5 * (a + b); if (latAt(m, kv) * comboAt(m) < kap * m * m) b = m; else a = m; }
        v2 = a;
      }
      KV2[i] = v2;
      const kc = Math.min(0, kv);
      // los niveles bajos usan la misma parte del límite que cuando se calibraron: (vlim / límite de entonces) · ritmo
      const v0 = vCurve(MU_V, kap, kc), x = clamp((v0 - 70) / 25, 0, 1);
      KV1[i] = lo; KSH[i] = Math.min(1, v0 / vCurve(MU_T, kap, kc)); KFA[i] = x * x * (3 - 2 * x); KLEN[i] = lb;
      return i;
    }
    function latAt(v, kv) { return tab(LAT, v) + muG * (clamp(G + kv * v * v, 6, 80) - G); }
    function buildRef(force) {
      const pk = Math.floor(pS / ds);
      if (!force && Math.abs(pk - rAt) < 24) return;
      const f2 = 2 / ds;                             // tamaños pensados para ds = 2
      rAt = pk; level(); loadLimits();
      const p = Math.min(RP, LEV0), pTop = Math.pow(p, 0.3), fB = rBrk / 1.2;
      rLo = Math.max(track.firstK, pk - RBACK); rHi = Math.min(track.lastK - 1, pk + RFWD);
      const end = Math.min(track.lastK - 300, rHi + Math.round(RSET * f2));
      if (rHi > end) rHi = end;
      let w = VMAX, f = VMAX;
      const nF = Math.round(TRAIL / ds), nT = Math.round(TRAIL * rLev / ds);
      for (let k = end; k >= rLo; k--) {
        const i = sampleK(k), vf = KV1[i], len = 2 * KLEN[i];
        const low = KSH[i] * (p + (pTop - p) * KFA[i]);
        let cap = Math.min(vf * (low + (1 - low) * rLev), VMAX * rTop), cf = vf;
        // Entrada: si unos metros antes la curva era bastante más abierta, todavía puede venir frenando, con la reserva de
        // agarre que eso da. Cuánto la aprovecha depende del nivel (nada hasta 0.80). A mitad y a la salida manda lat(v) solo.
        const r = KV2[i] / vf;
        // (Adelante tiene que quedar un punto igual de cerrado, donde ya va a la velocidad de curva: el vértice no se regala.)
        if (r > 1.001 && k > rLo + 8 && k < end && KV1[(k + 1) & RM] <= 1.003 * vf) {
          if (KV1[sampleK(k - nF)] > 1.05 * vf) cf = KV2[i];
          if (nT > 0 && KV1[sampleK(k - nT)] > 1.05 * vf) cap = Math.min(cap * (1 + (r - 1) * rLev), VMAX * rTop);
        }
        const uw = Math.min(1, w * w / (vf * vf)), uf = Math.min(1, f * f / (vf * vf));      // cuánto está doblando
        const wb = Math.sqrt(w * w + len * fB * (1 - (1 - comboB) * uw * rLev) * tab(BRK, w)), fb = Math.sqrt(f * f + len * (1 - (1 - comboB) * uf) * tab(BRK, f));
        w = cap < wb ? cap : wb; f = cf < fb ? cf : fb;
        if (k <= rHi) { REF[i] = w; FUL[i] = f; }
      }
    }
    function fullAt(s) { // el límite del auto en s
      const u = s / ds, k = Math.floor(u);
      if (k < rLo || k + 1 > rHi) return vlimAt(s);
      const f = u - k;
      return FUL[k & RM] * (1 - f) + FUL[(k + 1) & RM] * f;
    }
    function refAt(s) {
      const u = s / ds, k = Math.floor(u);
      if (k < rLo || k + 1 > rHi) return RP * vlimAt(s);
      const f = u - k;
      return REF[k & RM] * (1 - f) + REF[(k + 1) & RM] * f;
    }
    function setPace(p) {
      if (!(p > 0)) return;
      RPgoal = clamp(p, 0.5, LEV1);
      if (!inited) RP = RPgoal;
    }

    // ---------- trazada suave ----------
    // La trazada de la pista con un suavizado mínimo (gaussiana de ~3 m) y sus tres primeras derivadas, por muestra y una
    // sola vez: es lo que hace falta para que el camino de un auto tenga curvatura continua.
    const HW = 4, GW = new Float64Array(2 * HW + 1), LB = new Float64Array(2 * HW + 5);
    { let sum = 0; for (let j = -HW; j <= HW; j++) sum += GW[j + HW] = Math.exp(-0.5 * (j * ds / 2.8) ** 2); for (let j = 0; j <= 2 * HW; j++) GW[j] /= sum; }
    const LTAG = new Int32Array(RN).fill(-1);
    const L0 = new Float64Array(RN), L1 = new Float64Array(RN), L2 = new Float64Array(RN), L3 = new Float64Array(RN);
    function lineK(k) {
      const i = k & RM;
      if (LTAG[i] === k) return i;
      LTAG[i] = k <= track.lastK - 302 ? k : -1;     // más allá la trazada todavía puede cambiar: no guardar
      for (let j = -HW - 2; j <= HW + 2; j++) LB[j + HW + 2] = track.line(clamp(k + j, track.firstK, track.lastK));
      let a = 0, b = 0, c = 0, e = 0;
      for (let j = 0; j <= 2 * HW; j++) {
        const w = GW[j], m2 = LB[j], m1 = LB[j + 1], z = LB[j + 2], p1 = LB[j + 3], p2 = LB[j + 4];
        a += w * z; b += w * (p1 - m1); c += w * (p1 - 2 * z + m1); e += w * (p2 - 2 * p1 + 2 * m1 - m2);
      }
      L0[i] = a; L1[i] = b / (2 * ds); L2[i] = c / (ds * ds); L3[i] = e / (2 * ds * ds * ds);
      return i;
    }
    function lineAt(s) {
      const u = clamp(s / ds, track.firstK, track.lastK - 1), k = Math.floor(u), f = u - k, a = lineK(k), b = lineK(k + 1);
      const g = 1 - f, h = f * f * (3 - 2 * f);
      return L0[a] * (1 - h) + L0[b] * h + ds * f * g * (L1[a] * g - L1[b] * f);
    }
    function slopeAt(s) {
      const u = clamp(s / ds, track.firstK, track.lastK - 1), k = Math.floor(u), f = u - k, a = lineK(k), b = lineK(k + 1);
      const g = 1 - f, h = f * f * (3 - 2 * f);
      return L1[a] * (1 - h) + L1[b] * h + ds * f * g * (L2[a] * g - L2[b] * f);
    }
    let l2 = 0, l3 = 0;
    function bendAt(s) { // deja la 2ª y la 3ª derivada en l2, l3
      const u = clamp(s / ds, track.firstK, track.lastK - 1), k = Math.floor(u), f = u - k, a = lineK(k), b = lineK(k + 1);
      l2 = L2[a] * (1 - f) + L2[b] * f; l3 = L3[a] * (1 - f) + L3[b] * f;
    }
    // el camino de referencia y la actitud arrancan de cero desde donde está el auto (aparición, choque)
    function settle(c) {
      c.phi = Math.asin(clamp(c.dv / Math.max(c.v, 1), -0.75, 0.75));
      c.dv = Math.sin(c.phi) * c.v; c.r0 = c.d; c.r1 = c.dv; c.r2 = 0;
    }

    // ---------- reaparición ----------
    // mejor hueco en [a, b]; deja el resultado en fS y devuelve la distancia al auto más cercano (-1 si no hay pista)
    let fS = 0;
    function findSlot(self, a, b, exclude) {
      const lo = Math.max(a, (track.firstK + 5) * ds), hi = Math.min(b, (track.lastK - 320) * ds);
      if (hi < lo) return -1;
      let best = -1;
      const n = 24, j0 = rnd();
      for (let q = 0; q < n; q++) {
        const s = lo + (hi - lo) * ((q + j0) / n);
        if (Math.abs(s - pS) < exclude) continue;
        let m = 90;
        for (let i = 0; i < count; i++) {
          if (i === self) continue;
          const g = Math.abs(cars[i].s - s);
          if (g < m) m = g;
        }
        m += rnd() * 2;
        if (m > best) { best = m; fS = s; }
      }
      return best;
    }

    // persona con ritmo dentro de [a, b] (si puede); deja el ritmo en fSkill
    let fSkill = 0;
    function pickPersona(self, a, b) {
      let tot = 0, aces = 0;
      for (let i = 0; i < count; i++) if (i !== self && cars[i].active && cars[i].gen > 0 && cars[i].pi === AS) aces++;
      for (let p = 0; p < PERSONAS.length; p++) {
        const q = PERSONAS[p], ov = Math.min(b, q.hi) - Math.max(a, q.lo);
        let w = q.w * (ov > 0 ? 0.35 + 0.65 * Math.min(1, ov / Math.min(b - a, q.hi - q.lo)) : 0.12);
        for (let i = 0; i < count; i++) if (i !== self && cars[i].active && cars[i].gen > 0 && cars[i].pi === p) w *= 0.88;   // variado
        if (p === AS && aces >= clamp(Math.round(goalN / 12), 1, 4)) w = 0;
        tot += wt[p] = w;
      }
      let u = rnd() * tot, p = 0;
      while (p < PERSONAS.length - 1 && (u -= wt[p]) > 0) p++;
      if (wt[p] === 0) p = 0;
      const q = PERSONAS[p], lo = clamp(a, q.lo, q.hi), hi = clamp(b, q.lo, q.hi);
      fSkill = lo + (hi - lo) * rnd();
      return p;
    }

    function place(c, s, a, b, fast) {
      const p = pickPersona(c.id, a, b), q = PERSONAS[p];
      c.pi = p; c.persona = q.name; c.color = q.color;
      c.s = s; c.skill = fSkill; c.fast = fast; c.ph = rnd() * 100;
      c.d = clamp(lineAt(s) * q.use, -W, W);
      let v = refAt(s - 700);                        // lo que habría podido acelerar hasta acá
      for (let g = 680; g >= 0; g -= 20)
        v = Math.min(refAt(s - g), Math.sqrt(v * v + 40 * Math.max(0, tab(ACC, v)) * 0.85 * (rGrip + (1 - rGrip) * rLev)));
      c.v = eff(c.skill) * v;
      track.sample(s, smp); bendAt(s);
      c.ffv = slopeAt(s) * c.v; c.dv = c.ffv * q.use; settle(c);
      c.r2 = q.use * l2 * c.v * c.v; c.kv = clamp(smp.kap + q.use * l2, -0.1, 0.1); c.beta = 0; c.yaw = c.phi;
      c.passT = 0; c.last = -1; c.eT = 0; c.lam = 1; c.om = 1; c.am = 10;
      c.a = 0; c.al = 0; c.steer = 0; c.stun = 0; c.stuckT = 0; c.brakeT = 0; c.braking = false; c.lock = 0;
      c.passId = -1; c.passSide = 0; c.gear = 1; c.emg = false; c.hurry = false; c.evT = 0; c.draft = 0; c.drafting = 0;
      c.cS = -1e9; c.defS = -1e9; c.defOn = false; c.yT = 0; c.slowSd = 0; c.err = 0;
      c.errIn = q.errT ? q.errT * (0.2 + 0.9 * rnd()) : 1e9;
      c.side = s > pS ? 1 : -1;
      c.gen++;
      scanCorner(c);
    }

    function placeAhead(c, s) { place(c, s, 0.78, clamp(raw(pace - 0.04 * spread), 0.83, 0.99), false); }
    function placeBehind(c, s) { place(c, s, clamp(raw(pace + 0.04 * spread), 0.80, 0.95), 0.99, true); }

    function retire(c) {
      c.active = false; c.leave = false; c.s = OFF_S - 1000 * c.id; c.v = 0; c.dv = 0; c.ffv = 0; c.stuckT = 0; c.braking = false; c.lock = 0;
    }
    // cuántos autos corren. Los que sobran se van cuando no se los ve; los que faltan entran de a uno por las reglas de siempre
    function setCount(n) {
      if (!(n >= 1)) return;
      n = Math.min(count, Math.round(n));
      if (n === goalN) return;
      goalN = n; setDens();
      if (inited) trimField();
    }
    // marca (o desmarca) sobrantes: primero los que ya no se ven, después los más lejanos
    function trimField() {
      let stay = 0;
      for (let i = 0; i < count; i++) if (cars[i].active && !cars[i].leave) stay++;
      while (stay !== goalN) {
        const drop = stay > goalN;
        let b = -1, bs = -1;
        for (let i = 0; i < count; i++) {
          const c = cars[i];
          if (!c.active || c.leave === drop) continue;
          const r = c.s - pS;
          let sc = r > 0 ? r : -2.5 * r;
          if (!drop) sc = 1e5 - sc;
          else if (hidden(r)) {                         // de los que no se ven, el más amontonado: que queden repartidos
            let m = 900;
            for (let j = 0; j < count; j++) if (j !== i && cars[j].active && !cars[j].leave) m = Math.min(m, Math.abs(cars[j].s - c.s));
            sc = 1e4 - m;
          }
          if (sc > bs) { bs = sc; b = i; }
        }
        if (b < 0) return;                              // no quedan que se estén yendo: entran nuevos en update()
        cars[b].leave = drop; cars[b].leaveT = 0;
        stay += drop ? -1 : 1;
      }
    }
    function hidden(r) { return r < -130 || r > Math.max(260, vis); }

    function recycle(i) {
      const c = cars[i], rel = c.s - pS;
      if (c.active && c.leave) { retire(c); return; }
      const urgent = c.active && (rel > outF + 230 || rel < OUT_BACK - 170 || c.stuckT > 12);
      const need = urgent ? 11 : 14;
      let ahead;
      if (pace > 0.95) ahead = true;
      else if (pace > 0.72 && nNear < 5 * dens) ahead = true;
      else if (pace < 0.83) ahead = false;
      else ahead = nAhead < 0.7 * goalN;
      for (let t = 0; t < 2; t++, ahead = !ahead) {
        let g;
        if (ahead) g = findSlot(i, pS + (vis < 480 ? 540 : nNear < 4 * dens || urgent ? 620 : 690), pS + outF - 30, 160);
        else g = findSlot(i, pS - (urgent ? 270 : 245), pS - 160, 160);
        if (g >= need) {
          c.active = true; c.leave = false;
          if (ahead) placeAhead(c, fS); else placeBehind(c, fS);
          return;
        }
        // sin hueco del lado preferido: esperar (sigue fuera de la vista) salvo que no haya pista o urja
        // (los que se suman con setCount prueban los dos lados)
        if (g >= 0 && !urgent && c.active) return;
      }
    }

    function init(player) {
      pS = player.s; pD = player.d; pV = player.v || 0; pDv = 0;
      buildRef(true);
      emaL = Math.max(10, refAt(pS)); emaV = Math.max(pV, 0.5 * emaL); pace = emaV / emaL;
      const lo = Math.max(pS - 240, (track.firstK + 5) * ds), hi = Math.min(pS + outF - 40, (track.lastK - 320) * ds);
      // reparto parejo sobre la ventana menos el hueco de ±65 m del jugador
      const backLen = Math.max(0, pS - 65 - lo), total = backLen + Math.max(1, hi - (pS + 65));
      const step = total / goalN;
      for (let i = 0; i < count; i++) {
        if (i >= goalN) { retire(cars[i]); continue; }
        const u = (i + 0.5 + (rnd() - 0.5) * 0.5) * step;
        const back = u < backLen;
        place(cars[i], back ? lo + u : pS + 65 + (u - backLen), back ? 0.88 : 0.78, 0.99, back);
      }
      for (let i = 0; i < goalN; i++) derive(cars[i]);
      inited = true;
    }

    // próxima curva por delante (salteando la actual)
    function scanCorner(c) {
      const thr = 1 / 130;
      let k = Math.floor(c.s / ds);
      const end = Math.min(track.lastK - 1, k + Math.ceil((60 + 3.2 * c.v) / ds));
      let kp = track.kap(k), cur = kp > thr ? 1 : kp < -thr ? -1 : 0;
      for (k += 2; k <= end; k += 2) {
        kp = track.kap(k);
        const sg = kp > thr ? 1 : kp < -thr ? -1 : 0;
        if (sg === cur) continue;
        cur = sg;
        if (sg === 0) continue;
        c.cS = k * ds; c.cIn = sg;
        let v = 200, m = 0;
        for (let q = 0; q <= 60; q += 6) {
          const u = refAt(c.cS + q), a = Math.abs(track.kap(Math.min(track.lastK, k + Math.round(q / ds))));
          if (u < v) v = u; if (a > m) m = a;
        }
        c.cV = v; c.cK = m;
        return;
      }
      if (c.cS < c.s - 40) c.cIn = 0;
    }

    // ---------- comportamiento ----------
    function think(i, dt) {
      const c = cars[i], q = PERSONAS[c.pi], s = c.s, v = c.v, rel = s - pS;
      if (((i + frame) & 7) === 0) scanCorner(c);
      track.sample(s, smp);
      const fac = Math.max(0.4, 1 - smp.kap * c.d), kNow = Math.abs(smp.kap);
      const ln = lineAt(s), ffv = c.ffv, e = oE[i], ev = oEv[i];

      // ---- ritmo ----
      // A la vista del jugador cada uno va a SU ritmo real: nada de aflojar para esperarlo (quedarían de obstáculo en
      // plena curva). El flujo se regula con quién aparece y dónde; el ritmo solo se toca lejos y fuera de la vista.
      const own = eff(c.skill);
      let pc = own + spread * q.var * (0.65 * Math.sin(0.21 * time + c.ph) + 0.35 * Math.sin(0.67 * time + 2.1 * c.ph));
      const far = clamp((rel - Math.max(480, vis)) / 120, 0, 1);
      if (far > 0 && pace > 0.72) {                     // (a un jugador lento lo acompañan los que lo van pasando)
        const lack = clamp((5.5 * dens - nNear) / (2 * dens), 0, 1);
        if (lack > 0) pc -= (pc - Math.max(0.45, Math.min(0.72 * pc, pace - 0.15))) * lack * far;   // faltan autos cerca: que se junten
        else if (nNear > 9 * dens) pc += 0.04 * far;                    // sobran: que no lleguen todos juntos
      } else if (c.fast && rel < -60 && pace > 0.68 && pace < 0.97) pc = Math.max(pc, Math.min(0.99, pace + 0.1));
      if (c.leave) pc = rel < -8 && pace > 0.4 ? Math.min(pc, pace) * 0.72 : 0.99;   // sobra: se despega del jugador
      if (c.passId >= 0) pc += 0.02;
      if (c.yT > 0) pc *= 0.97;
      pc = Math.min(pc, 0.997);

      let lim = refAt(s + v * dt);
      const fall = clamp((1 - refAt(s + 10 + 0.2 * v) / lim) / 0.06, 0, 1);     // ¿zona de frenada?
      if (q.late > 0) pc += Math.max(0, 0.997 - pc) * q.late * fall;               // estira la frenada
      else if (q.late < 0) lim = Math.min(lim, refAt(s + (6 + 0.5 * v) * spread)); // frena temprano

      // ---- lateral base: la trazada, con la imprecisión de cada uno ----
      // El objetivo es un desvío eT de la trazada (con su velocidad evT). lam dice cuánto acompaña a la trazada: q.use o 1 si va
      // con ella, 0 si es un lugar fijo de la pista. om: apuro de la transición (1 = normal). El movimiento lo hace integrate().
      const wob = q.wob * (0.6 * Math.sin(0.9 * time + c.ph) + 0.4 * Math.sin(1.7 * time + 1.7 * c.ph));
      let eT = (q.use - 1) * ln + wob, evT = (q.use - 1) * ffv, lam = q.use, om = 1, am = 10;
      // bordes, mirando adelante: el desvío que entra en el asfalto acá y durante el próximo segundo y pico, así se achica a
      // tiempo y no contra el borde
      let mxL = ln, mnL = ln;
      for (let g = 1; g <= 4; g++) { const l = lineAt(s + v * 0.33 * g); if (l > mxL) mxL = l; if (l < mnL) mnL = l; }
      const eMin = Math.min(0, -W - mnL), eMax = Math.max(0, W - mxL);
      let lo = eMin, hi = eMax, loV = 0, hiV = 0, loL = 1, hiL = 1, push = false, dodge = false;

      // jugador parado o muy lento: todos eligen con tiempo el lado con más lugar y pasan en fila
      const slowP = pV < 12 && rel < 4 && rel > -220 && Math.abs(pD) < W + 3 + oEW[P];
      if (slowP) {
        const m = 3.4 + oEW[P];
        // si ya viene por el otro lado y entra, sigue por ahí en vez de cruzarse
        const far = W + pD * slowSide > m - 0.4;
        if (c.slowSd === 0 || c.stuckT > 2 || (c.slowSd !== slowSide && !far)) c.slowSd = far && (c.d - pD) * slowSide < -2.4 ? -slowSide : slowSide;
        else if (rel > -100 && (c.d - pD) * c.slowSd < -2.6 && W - pD * c.slowSd > m - 0.4) c.slowSd = -c.slowSd;   // ya quedó del otro lado
        if (c.slowSd < 0) { hi = Math.max(-W, pD - m) - ln; hiV = -ffv; hiL = 0; lo = -W - ln; loV = -ffv; loL = 0; }
        else { lo = Math.min(W, pD + m) - ln; loV = -ffv; loL = 0; hi = W - ln; hiV = -ffv; hiL = 0; }
      } else c.slowSd = 0;

      // ---- tráfico ----
      const baseTv = pc * lim;
      let lead = -1, leadGap = 1e9, vCap = 1e9, capJ = -1, capGap = 0, att = -1, attGap = 1e9, clearAhead = true, beside = false, hurry = false;
      let dft = 0, pGap = 1e9, pCl = 0;                 // jugador detrás: distancia y a cuánto se acerca
      let nBes = 0, rearmost = true, besV = 1e9, give = 0;   // autos a la par; metros de escape que cede
      for (let j = 0; j < N; j++) {
        if (j === i) continue;
        const r = oS[j] - s;
        if (r < (j === P ? -120 : -60) || r > 340) continue;
        const isP = j === P, still = isP && slowP;      // un jugador quieto no sigue la trazada: vale su d
        const de = still ? pD - c.d : oE[j] - e, ad = Math.abs(de), ew = oEW[j];
        const gap = Math.abs(r) * fac - LEN - oEL[j];
        const closing = v - oV[j];
        if (r > 0) {
          if (gap < 16 && gap > -LEN && ad < 3.5) clearAhead = false;
          if (gap < 32 && ad < 1.6 && v > 35) dft = Math.max(dft, 1 - Math.max(0, gap) / 32);
          const sep = (isP ? q.sepP : q.sep) + ew;
          const look = 16 + 0.45 * v + 2.8 * Math.max(0, closing);
          if (!(isP && slowP) && gap < look && gap < leadGap && baseTv + (dft > 0.3 ? 2 : 0) > oV[j] + 0.4 &&
              (ad < sep - 0.1 || Math.abs(oE[j] - eT) < sep - 0.1)) { lead = j; leadGap = gap; }
          const sf = (isP ? 2.7 : 2.4) + ew;
          const adF = Math.abs(de + (still ? pDv - c.dv : oEv[j] - ev) * 0.35);
          if ((ad < sf || adF < sf || (isP && gap < 5 && Math.abs(oD[j] - c.d) < sf)) && (gap > 0 || ad < 2.0 + ew)) {
            // detenido o muy lento: frenar con lugar para poder abrirse
            // entre rivales la distancia es chica y se corrige suave: el tren dobla al ritmo del que lo encabeza, sin acordeón
            const vj = Math.max(0, oV[j]), b = (0.42 + 0.25 * rLev) * tab(BRK, v);
            const room = gap - (isP ? q.gB + 0.8 + clamp(12 - 1.5 * vj, 0, 12) + Math.max(0.06, q.gV) * v
              : Math.min(q.gB, 2.5) + clamp(8 - vj, 0, 8) + 0.55 * q.gV * Math.min(v, vj));
            let cap = room > 0 ? Math.min(Math.sqrt(vj * vj + 2 * b * room), vj + room * 1.6) : vj + room * 0.8;
            if (!isP && gap > 1 && vj > 10) cap = Math.max(cap, 0.96 * vj);
            if (cap < vCap) { vCap = cap; capJ = j; capGap = gap; }
          }
        } else {
          if (gap < attGap && gap > 0.5 && gap < 45) { att = j; attGap = gap; }
          if (isP && gap > 0.5) { pGap = gap; pCl = -closing; }
        }
        if (gap < 2 && ad < 6.5) { nBes++; if (r < 0) rearmost = false; if (oV[j] < besV) besV = oV[j]; }
        // costado ocupado: no cerrarse (dejarle lugar)
        if (ad >= (isP ? 1.4 : 1.7) && gap < (isP ? 7 : q.def === 0 ? 3.5 : 2) + 0.7 * Math.abs(closing)) {
          const m = (isP ? Math.min(3.2, q.sepP) : SEP + (q.sep > 3 ? 0.15 : 0)) + ew;
          beside = true;
          const ej = still ? pD - ln : oE[j] + (isP ? 0.35 : 0.2) * clamp(oEv[j], -4, 4), vj = still ? -ffv : oEv[j], Lj = still ? 0 : 1;
          if (de > 0) { if (ej - m < hi) { hi = ej - m; hiV = vj; hiL = Lj; } } else if (ej + m > lo) { lo = ej + m; loV = vj; loL = Lj; }
          if (ad < m) { push = true; if (isP && gap < 3) dodge = true; }
          // el jugador no cede: si su línea (o su carril) cierra el hueco, salir a tiempo y ponerse atrás
          if (isP && pV > 8) {
            const mySd = de > 0 ? -1 : 1;
            let room = 99;
            for (let g = 1; g <= 5; g++) {
              const u = W + 0.4 - mySd * (pD + pFol * (lineAt(pS + pV * 0.42 * g) - pLine));
              if (u < room) room = u;
            }
            if (room < 2.4 + ew) {
              give = 2.2;                               // y le deja lugar aunque pise el escape
              if (r < -2 && -closing < 3) hurry = true; // ya va adelante: se apura en salir
              else { const cap = Math.max(0, Math.min(oV[P] - 9, 0.72 * oV[P])); if (cap < vCap) { vCap = cap; capJ = -1; } }
            }
          }
        }
      }
      c.drafting = dft;
      // curva cerrada acá o enseguida: como mucho dos a la par; el tercero, el de más atrás, se guarda
      const tight = kNow > 1 / 60 || (c.cIn !== 0 && c.cS > s && c.cS - s < 40 + 1.7 * v && c.cK > 1 / 60);
      if (tight && nBes >= 2 && rearmost && v > 8) vCap = Math.min(vCap, Math.max(6, Math.min(besV - 6, 0.78 * besV)));
      // el jugador llega rápido desde atrás: línea previsible, sin maniobras nuevas
      const tP = pCl > 1.5 ? pGap / pCl : 99, steady = tP < 1.1 && (kNow > 1 / 130 || fall > 0.3);

      // ---- error propio: pasarse de frenada y abrirse (1) o bloquear (2) ----
      const cd = c.cS - s;
      c.errIn -= dt;
      if (c.err === 0 && c.errIn <= 0 && c.cIn !== 0 && fall > 0.7 && cd > 8 && cd < 20 + 1.6 * v && c.cV < 60 &&
          v > c.cV * 1.08 && clearAhead && !beside && c.stun === 0 && Math.abs(e) < 2) {
        c.err = c.pi === 2 && rnd() < 0.62 ? 1 : 2;
        c.errT = 0; c.errAmp = 1.6 + 2.1 * rnd(); c.errS = c.cS; c.errD = -c.cIn; c.nErr++;
        c.errIn = q.errT * (0.6 + 0.8 * rnd());
      }
      let lockT = 0, eCap = W;
      let tv = pc * lim;
      if (c.err > 0) {
        c.errT += dt;
        c.passId = -1;
        if (c.err === 1) {
          const past = s - c.errS;
          if (past < 28 && c.errT < 4.5) {              // llega pasado: ruedas trabadas, la trompa no entra
            tv = 1.12 * lim; lockT = 1;
            eT = c.errD * (W + c.errAmp * clamp((past + 14) / 26, 0, 1)) - ln; evT = -ffv; lam = 0; eCap = W + c.errAmp; om = 1; am = 14;
          } else {                                      // afuera, despacio, y vuelve de a poco
            if (c.errT < 90) c.errT = 100;
            tv = (0.88 - 0.14 * spread) * lim; eCap = W + c.errAmp; om = 0.7; am = 8;
            if (c.errT > 101.8) c.err = 0;
          }
        } else {
          if (c.errT < 0.75) { tv = 1.05 * lim; lockT = 1; eT = e; evT = 0; lam = 1; }
          else tv = (1 - (c.pi === 2 ? 0.2 : 0.12) * (0.4 + 0.6 * spread)) * lim;
          if (c.errT > 1.9) c.err = 0;
        }
        if (lo === eMin) { lo = -eCap - ln; loV = -ffv; loL = 0; }
        if (hi === eMax) { hi = eCap - ln; hiV = -ffv; hiL = 0; }
      } else {
        // ---- sobrepaso ----
        if (lead >= 0 && !(steady && c.passId < 0)) {
          const isP = lead === P, sep = (isP ? q.sepP : q.sep) + oEW[lead], ej = oE[lead], vj = Math.max(0, oV[lead]);
          // dónde va a estar el de adelante hasta que lo tenga al costado (sigue más o menos la trazada)
          // (al jugador, que no cede, hay que terminar de pasarlo antes de que se cierre)
          const T = isP ? clamp((leadGap + 7) / Math.max(3, tv - vj), 0.6, 2.4) * Math.max(0.7, Math.min(1, q.nerve))
            : clamp((leadGap + 3) / Math.max(3, tv - vj), 0.4, 3.5) * q.nerve;
          const fol = isP ? pFol : 1, l0 = lineAt(oS[lead]), dj = oD[lead];
          let mn = dj, mx = dj;
          for (let g = 1; g <= 3; g++) {
            const p = dj + fol * (lineAt(oS[lead] + vj * T * g / 3) - l0);
            if (p < mn) mn = p; if (p > mx) mx = p;
          }
          let best = 0, bestScore = -1;
          const commit = c.passId === lead && v < 12 && leadGap < 40;   // casi parado: no cambiar de lado
          const inner = cd > -5 && cd < 40 + 2 * v ? c.cIn : 0;
          for (let sd = -1; sd <= 1; sd += 2) {
            if (commit && sd !== c.passSide && c.stuckT < 4) continue;
            const same = c.passId === lead && c.passSide === sd;
            const there = same && leadGap < 1 && (e - ej) * sd > 1.9;   // ya metió el auto
            const room = sd < 0 ? mn + W : W - mx;
            if (!there && room < sep - (same ? 0.5 : 0.1)) continue;
            const lane = clamp(ej + sd * sep, eMin, eMax);
            let ok = true;
            for (let k = 0; k < N && ok; k++) {
              if (k === i || k === lead) continue;
              const r = oS[k] - s;
              if (tight && !there && k !== P && Math.abs(oS[k] - oS[lead]) < 9 && Math.abs(oE[k] - ej) > 1.7) { ok = false; break; }   // ya van dos a la par
              if (r < -8 - Math.max(0, oV[k] - v) * 1.2 || r > leadGap + 16 || Math.abs(oE[k] - lane) > SEP - 0.1 + oEW[k]) continue;
              if (r > 8 && r + (oV[k] - tv) * T > 11) continue;   // no llego a alcanzarlo durante el sobrepaso
              ok = false;
            }
            if (!ok) continue;
            let sc = Math.min(room, 8) + (same ? 4 : 0);
            if ((e - ej) * sd > 1.9) sc += 5;           // ya está de ese lado
            if (inner === sd) sc += c.pi === 0 ? 7 : 2;    // el agresivo se tira por adentro
            if (sc > bestScore) { bestScore = sc; best = sd; }
          }
          if (best !== 0) {
            // no hay carriles: se pone donde hay lugar, más despegado si sobra
            const spare = clamp((best < 0 ? mn + W : W - mx) - sep, 0, 4), gapL = sep + 0.35 * spare;
            const lane = ej + best * gapL;
            if (best < 0 ? lane < eT : lane > eT) { eT = lane; evT = 0.5 * clamp(oEv[lead], -3, 3); lam = 1; }
            c.passId = lead; c.passSide = best; c.passT = 1.6; c.last = lead; c.lastSd = best; c.lastSep = gapL;
            if (c.pi === 0) { om = 1.15; am = 13; }
            if (capJ === lead && capGap > 1.5 && vCap < 3.5) vCap = 3.5;   // despacio, abriéndose
          } else if (!commit || c.stuckT > 4) c.passId = -1;
        } else c.passId = -1;
        // decidido el sobrepaso, lo sostiene: no vuelve a la trazada porque el otro aceleró un instante
        if (c.passId < 0 && c.passT > 0 && c.last >= 0) {
          c.passT -= dt;
          const r = oS[c.last] - s, sd = c.lastSd;
          if (r > -9 && r < 40 && (c.last === P || cars[c.last].active) && (e - oE[c.last]) * sd > 0.8) {
            const lane = oE[c.last] + sd * c.lastSep;
            if (sd < 0 ? lane < eT : lane > eT) { eT = lane; evT = 0; lam = 1; }
          } else c.passT = 0;
        }

        // ---- defensa: un solo movimiento, cubre el lado de adentro antes de la frenada ----
        if (q.def > 0) {
          if (c.defOn && (s > c.defS + 14 || c.passId >= 0)) c.defOn = false;
          if (!c.defOn && !steady && c.defS !== c.cS && att >= 0 && attGap < 24 && c.passId < 0 && c.cIn !== 0 &&
              cd > 0.35 * v && cd < 40 + 2.4 * v && (attGap < 11 || oV[att] > v + 0.3) &&
              !((oE[att] - e) * c.cIn > 1.6 && attGap < 4)) {
            c.defOn = true; c.defS = c.cS; c.defIn = c.cIn; c.nDef++;
          }
          if (c.defOn) {
            const g = 1 - 0.45 * rLev, t = g * (c.defIn * (W - q.def) - ln);
            if ((t - eT) * c.defIn > 0) { eT = t; evT = -g * ffv; lam = 1 - g; om = 0.9; }
          }
        }
        // ---- ceder el paso: se corre de la trazada y levanta ----
        // El novato, a cualquiera más rápido; los demás, solo al jugador cuando llega mucho más rápido (los que defienden, más
        // tarde). Con curva adelante se queda afuera de punta a punta: el vértice queda libre. Decide con tiempo o no se mueve.
        const byP = tP < (q.yields ? 3.5 : 2.6) && pCl > (q.yields ? 1.5 : q.def > 0 ? 11 : 6) && pGap < 80;
        const byR = q.yields && att >= 0 && att !== P && attGap < 38 && kNow < 1 / 90 &&
          (oV[att] > v + 1 || (attGap < 18 && eff(cars[att].skill) > own + 0.03 * spread));
        if (c.passId < 0 && (c.yT > 0 ? byP || byR : ((byP && tP > 0.9) || (byR && !steady)) && kNow < 1 / 90)) {
          if (c.yT <= 0) {
            c.nYield++; c.defOn = false;
            c.ySide = c.cIn !== 0 && cd > 0 && cd < 40 + 2.2 * v ? -c.cIn
              : lineAt(s + 0.8 * v) + lineAt(s + 1.6 * v) + 0.7 * (byP ? pD : oD[att]) > 0 ? -1 : 1;
          }
          c.yT = 1.4;
        } else if (c.yT > 0) c.yT -= dt;
        if (c.yT > 0) { lam = 0.45 * rLev; eT = (1 - lam) * (c.ySide * (W - 0.4) - ln); evT = -(1 - lam) * ffv; om = 0.8; }
      }

      // ---- límites: bordes y autos al costado ----
      if (lo > hi) { eT = (lo + hi) / 2; evT = (loV + hiV) / 2; lam = (loL + hiL) / 2; om = 1.4; am = 20; }
      else if (eT < lo) { eT = lo; evT = loV; lam = loL; if (e < lo) { om = 1.3; am = 18; } }
      else if (eT > hi) { eT = hi; evT = hiV; lam = hiL; if (e > hi) { om = 1.3; am = 18; } }
      if (c.err === 0) {                                // el del borde no se cae: que ceda el otro
        c.give = give > 0 ? give : Math.max(0, c.give - 2 * dt);
        if (give > 0 && beside) {
          if (pD > c.d) eT = Math.min(eT, Math.max(eMin - give, oE[P] - 3)); else eT = Math.max(eT, Math.min(eMax + give, oE[P] + 3));
          evT = 0; lam = 1; push = true;
        }
        // un lugar fijo puede llegar hasta el borde de acá; uno que va con la trazada, hasta donde entre más adelante
        const e0 = (lam < 0.5 ? -W - ln : eMin) - give, e1 = (lam < 0.5 ? W - ln : eMax) + give;
        if (eT < e0) { eT = e0; if (lam >= 0.5) { evT = 0; lam = 1; } } else if (eT > e1) { eT = e1; if (lam >= 0.5) { evT = 0; lam = 1; } }
      }
      if (push) { om = Math.max(om, 1.5); am = 24; }    // muy cerca de otro: apurado
      if (dodge) { om = 2.3; am = 34; }                 // el jugador se le viene encima: volantazo
      if (slowP && capJ === P && capGap > 1.5 && vCap < 3.5) vCap = 3.5;
      // trabado atrás de algo parado: arranca despacito, abriéndose
      if (v < 1.5) { c.stuckT += dt; if (c.stuckT > 1.5 && capGap > 0.8) vCap = Math.max(vCap, 1.6); }
      else if (v > 5) c.stuckT = 0;

      // fuera de la trazada se dobla más lento (radio más cerrado); fuera del asfalto, más todavía
      const dev = Math.max(0, Math.max(Math.abs(e), 0.8 * Math.abs(eT)) - 0.6);
      tv *= 1 - Math.min(0.05, 0.012 * dev) * clamp((88 - lim) / 40, 0, 1);
      if (lam < 0.5 && v > 15) {                        // un lugar fijo se dobla con el radio de la pista, no con el de la trazada
        const dT = clamp(eT + ln, -W, W);
        for (let g = 0; g <= 3; g++) {
          const h = g * 0.35 * v, kp = track.kap(Math.min(track.lastK, Math.floor((s + h) / ds))), ka = (1 - 0.5 * lam) * Math.abs(kp) / Math.max(0.4, 1 - kp * dT);
          if (ka > 0.004) tv = Math.min(tv, Math.sqrt(0.96 * tab(LAT, Math.min(v, Math.sqrt(30 / ka))) / ka + 1.2 * tab(BRK, v) * h));
        }
      }
      if (slowP) {                                      // bandera amarilla: al lado de un auto parado se pasa con cuidado
        const vs = Math.abs(pD - c.d) < 2.9 + oEW[P] ? 14 : 38;
        vCap = Math.min(vCap, Math.sqrt(vs * vs + 18 * Math.max(0, -rel - 14)));
      }
      c.hurry = hurry && c.err === 0;                   // para no quedar apretado usa lo que da la pista, no su ritmo
      if (c.leave && rel > 0 && c.err === 0) { c.hurry = true; tv = Math.max(tv, 0.95 * fullAt(s + v * dt)); }
      else if (c.hurry) tv = Math.max(tv, Math.min(0.95 * fullAt(s + v * dt), oV[P] + 6));
      if (Math.abs(c.d) > track.halfWidth) tv = Math.min(tv, 0.8 * lim);

      c.eT = eT; c.evT = evT; c.lam = lam; c.om = om; c.am = am;
      c.lock += (lockT - c.lock) * Math.min(1, 8 * dt);
      c.emg = vCap < tv;
      c.tv = Math.max(0, Math.min(tv, vCap));
    }

    function integrate(c, dt) {
      const v = c.v, load = G + AERO * v * v;
      track.sample(c.s, smp);
      const lat = tab(LAT, v), brk = tab(BRK, v);
      const use = Math.min(1, v * v * Math.abs(smp.kap) / lat);                 // agarre gastado en doblar
      const sk = 1 - (0.18 - 0.18 * (c.skill - 0.78) / 0.21) * spread;
      c.draft += (c.drafting - c.draft) * Math.min(1, 2 * dt);                  // succión
      // salida de curva: de la mansa del nivel a la medida en el auto del jugador (tracción y potencia)
      const lv = c.hurry ? 1 : rLev, mv = MASS * Math.max(v, 3), res = DRAG * v * v;
      const part = Math.min(1, Math.min(1.3 * rGrip * load, 675000 * rPow / mv) / (accOld(v) + res));   // la de los niveles bajos
      const push = (tab(ACC, v) + res) * (part + (1 - part) * lv) * (1 - 0.45 * use * use * clamp((70 - v) / 30, 0, 1));
      const accel = (push * sk - res * (1 - 0.35 * c.draft)) * (1 - 0.75 * c.stun);
      const brake = (c.emg ? 1.12 : 0.93 + 0.05 * rLev) * brk;
      let a = (c.tv - v) / dt;
      if (a > accel) a = accel; else if (a < -brake) a = -brake;
      if (!c.emg && c.stun === 0) a = clamp(a, c.al - 2000 * dt, c.al + 1100 * dt);     // el pedal no es un interruptor
      c.al = a;
      c.v = Math.max(0, v + a * dt);
      c.a += (a - c.a) * Math.min(1, 10 * dt);

      // ---- movimiento: un auto manejado, en coordenadas de pista exactas (equivale a integrar x, z, rumbo en el mapa) ----
      const V = c.v, kt = smp.kap, u = Math.max(0.35, 1 - kt * c.d), cp = Math.cos(c.phi), sp = Math.sin(c.phi);
      const sd = V * cp / u, sa = a * cp / u, lam = c.lam, q = PERSONAS[c.pi];

      // 1) camino de referencia (r0, r1, r2: posición, velocidad y aceleración laterales): sigue al objetivo con un filtro
      //    de tercer orden críticamente amortiguado, así que nunca hay escalones ni quiebres. La transición ocupa una
      //    distancia (≈ 25 m despacio, 110 m a fondo), no un tiempo. lam = cuánto de la trazada lleva el objetivo (0: d fijo).
      const sh = c.stun > 0 ? 0 : q.tin + q.tvar * (0.7 * Math.sin(0.31 * time + 1.7 * c.ph) + 0.3 * Math.sin(0.83 * time + c.ph));
      const l1 = slopeAt(c.s + sh); bendAt(c.s + sh);
      const t0 = c.eT + lineAt(c.s) * (1 - lam) + lam * lineAt(c.s + sh);
      const t1 = c.evT + (1 - lam) * c.ffv + lam * l1 * sd;
      const t2 = lam * (l2 * sd * sd + l1 * sa), t3 = lam * (l3 * sd * sd * sd + 3 * l2 * sd * sa);
      const calm = c.stun > 0.4 ? 0.55 : 1, om = calm * c.om * 6.3 * Math.max(V, 1.2) / clamp(8 + 1.3 * V, 14, V > 90 ? 20 + V : 110);
      const aS = lat / latOld(V), aM = c.am * aS * (1 + 0.5 * Math.min(2.5, V * V / 2500)), jM = 14 * aM;
      const j3 = t3 + clamp(-3 * om * (c.r2 - t2) - 3 * om * om * (c.r1 - t1) - om * om * om * (c.r0 - t0), -jM, jM);
      c.r2 = t2 + clamp(c.r2 + j3 * dt - t2, -aM, aM);
      c.r1 += c.r2 * dt;
      const rm = 0.62 * V + 0.02; if (c.r1 > rm) { c.r1 = rm; if (c.r2 > 0) c.r2 = 0; } else if (c.r1 < -rm) { c.r1 = -rm; if (c.r2 < 0) c.r2 = 0; }
      c.r0 += c.r1 * dt;
      // si el auto no puede con ese camino (está al límite), el camino se adapta a él y no al revés
      const ex = c.r0 - c.d; if (Math.abs(ex) > 0.7) { c.r0 -= (ex - Math.sign(ex) * 0.7) * Math.min(1, 10 * dt); c.r1 += (V * sp - c.r1) * Math.min(1, 4 * dt); }

      // 2) el auto: rumbo phi respecto de la pista y curvatura kv de lo que recorre. El volante persigue la curvatura que
      //    lleva al camino de referencia, con demora, velocidad de giro y agarre limitados.
      const TS = 0.035, wc = c.stun > 0.4 ? 2.5 : 6, Vf = Math.max(V, 3), cf = Math.max(cp, 0.5);
      const want = c.r2 + TS * j3 + 2 * wc * (c.r1 - V * sp) + wc * wc * (c.r0 - c.d);
      let zk = track.kapV ? track.kapV(Math.floor(c.s / ds)) : 0; if (zk < 0) zk *= 0.5;   // en una compresión hay más agarre
      const trail = 1 + (comboAt(Vf) - 1) * clamp(-c.a / 10, 0, 1);              // frenando dobla más
      const kMax = Math.min(0.17, 1.2 * trail * latAt(Vf, zk) / (Vf * Vf));
      const kc = clamp(((want - a * sp) / (Vf * cf) + kt * sd) / Vf, -kMax, kMax);
      c.kv += clamp((kc - c.kv) * Math.min(1, dt / TS), -0.6 * dt, 0.6 * dt);
      c.phi = clamp(c.phi + (V * c.kv - kt * sd) * dt, -0.95, 0.95);
      c.stun = Math.max(0, c.stun - dt / 2);
      c.dv = V * Math.sin(c.phi);
      if (c.stuckT > 1.5 && V < 1.5) {                                            // trabado de verdad: se corre a paso de hombre
        const m = clamp(t0 - c.d, -0.9 * dt, 0.9 * dt); c.d += m; c.r0 = c.d; c.r1 = c.r2 = 0;
      }
      c.s += sd * dt; c.d += c.dv * dt;
      if (c.d > WALL || c.d < -WALL) {
        c.d = clamp(c.d, -WALL, WALL);
        if (c.dv * c.d > 0) { c.dv *= -0.2; settle(c); }
      }
      c.ffv = slopeAt(c.s) * sd;

      // 3) actitud: la trompa apunta hacia adentro según cuánto dobla (deriva trasera), algo más si acelera con ganas
      const al = clamp(V * V * c.kv / lat, -1.1, 1.1), gas = clamp(c.a / 9, 0, 1);
      const extra = q.tail * al * Math.abs(al) * gas + q.wig * Math.sin(5.1 * time + 3 * c.ph) * Math.abs(al);
      const b = 0.105 * al + extra - 1.66 * c.kv;
      c.beta += (b - c.beta) * Math.min(1, 7 * dt);
      c.yaw += clamp(c.phi + c.beta - c.yaw, -4 * dt, 4 * dt);                  // (el límite solo actúa tras un golpe)
      // volante: geometría + subviraje, y contravolante para la cola que se va
      const st = Math.atan(WB * c.kv) + 0.02 * al - 0.9 * extra;
      c.steer += (clamp(st, -0.35, 0.35) - c.steer) * Math.min(1, 16 * dt);
      if (c.a < -4) c.brakeT = 0.3; else c.brakeT -= dt;   // la luz no titila
      c.braking = c.brakeT > 0;
    }

    function derive(c) {
      track.sample(c.s, smp);
      c.x = smp.x - Math.sin(smp.th) * c.d;
      c.z = smp.z + Math.cos(smp.th) * c.d;
      c.psi = smp.th + c.yaw;
      let g = c.gear;
      while (g < TOPS.length && 12500 * c.v / TOPS[g - 1] >= 11800) g++;
      while (g > 1 && 12500 * c.v / TOPS[g - 2] < 11200) g--;
      c.gear = g;
      c.rpm = Math.max(4000, 12500 * c.v / TOPS[g - 1]);
    }

    function sortByS() { // mayor s primero
      for (let i = 1; i < count; i++) {
        const q = order[i], s = cars[q].s;
        let j = i - 1;
        while (j >= 0 && cars[order[j]].s < s) { order[j + 1] = order[j]; j--; }
        order[j + 1] = q;
      }
    }

    function separate() {
      for (let it = 0; it < 9; it++) {
        sortByS();
        let any = false;
        for (let a = 0; a < count - 1; a++) {
          const f = cars[order[a]];
          if (!f.active) break;                         // los inactivos quedan al final
          for (let b = a + 1; b < count; b++) {
            const r = cars[order[b]];
            const gs = f.s - r.s;
            if (gs > 12) break;
            track.sample(r.s, smp);
            const fac = clamp(1 - smp.kap * (Math.abs(f.d) > Math.abs(r.d) ? f.d : r.d), 0.4, 1);
            // en el marco de los autos: cruzando la pista en diagonal, "al costado" no es lo mismo que en (s, d)
            const tf = f.yaw, tr = r.yaw, t = 0.5 * (tf + tr), wx = 2.6 * Math.abs(tf - tr + smp.kap * gs);   // torcidos entre sí ocupan más
            const co = 1 / Math.sqrt(1 + t * t), si = t * co, dd = f.d - r.d;
            const lat = dd * co - gs * fac * si;
            const ps = HARD_S - Math.abs(gs * fac * co + dd * si), pd = HARD_D + wx - Math.abs(lat);
            if (ps <= 0 || pd <= 0) continue;
            any = true;
            if (pd < ps && !(it > 4 && ps < 1.5)) {     // si de costado no se resuelve (tres a la par), de largo
              const sg = lat >= 0 ? 1 : -1, h = pd / co * 0.5 + 0.005;
              let nf = f.d + sg * h, nr = r.d - sg * h;
              const lf = Math.max(W, Math.abs(f.d)), lr = Math.max(W, Math.abs(r.d));
              if (Math.abs(nf) > lf) { nr -= nf - Math.sign(nf) * lf; nf = Math.sign(nf) * lf; }
              if (Math.abs(nr) > lr) { nf -= nr - Math.sign(nr) * lr; nr = Math.sign(nr) * lr; }
              f.r0 += nf - f.d; r.r0 += nr - r.d;       // el camino se corre con el auto: no hay tirón después
              f.d = nf; r.d = nr;
              if ((f.r1 - r.r1) * sg < 0) { const m = 0.5 * (f.r1 + r.r1); f.r1 += 0.3 * (m - f.r1); r.r1 += 0.3 * (m - r.r1); }
            } else {
              r.s -= ps / (fac * co) + 0.005;
              if (r.v > f.v) r.v = Math.max(0, f.v - 0.3);
            }
          }
        }
        if (!any) break;
      }
    }

    // ---------- choque con el jugador ----------
    function collide(c, player, car) {
      const dx = c.x - player.x, dz = c.z - player.z;
      if (dx * dx + dz * dz > 36) return false;
      const cp = Math.cos(player.psi), sp = Math.sin(player.psi), cr = Math.cos(c.psi), sr = Math.sin(c.psi);
      let pen = 0, nx = 0, nz = 0, px = 0, pz = 0;
      for (let i = 0; i < 3; i++) {
        const ax = player.x + cp * CIRC[i], az = player.z + sp * CIRC[i];
        for (let j = 0; j < 3; j++) {
          const ex = c.x + cr * CIRC[j] - ax, ez = c.z + sr * CIRC[j] - az, q = Math.sqrt(ex * ex + ez * ez);
          const p = 2 * CR - q;
          if (p > pen) {
            pen = p;
            if (q > 1e-4) { nx = ex / q; nz = ez / q; } else { nx = cp; nz = sp; }
            px = ax + nx * (CR - p / 2); pz = az + nz * (CR - p / 2);
          }
        }
      }
      if (pen <= 0) return false;
      const st = car && car.state;
      let ux, uz, w = 0;
      if (st && st.vx !== undefined) {
        ux = cp * st.vx - sp * st.vy; uz = sp * st.vx + cp * st.vy; w = st.r || 0;
      } else { ux = cp * player.v; uz = sp * player.v; }
      const rx = px - player.x, rz = pz - player.z;
      ux -= w * rz; uz += w * rx;                       // giro + = hacia la derecha: (x,z) -> (-z,x)
      const th = c.s; track.sample(th, smp);
      const ct = Math.cos(smp.th), sn = Math.sin(smp.th);
      const rvx = ct * c.v - sn * c.dv, rvz = sn * c.v + ct * c.dv;
      const vn = (rvx - ux) * nx + (rvz - uz) * nz;
      if (vn < 0) {
        const rn = rx * nz - rz * nx;
        const J = -(1 + (vn < -1 ? 0.25 : 0)) * vn / (2 / MASS + (rn * rn) / IZ);
        if (car && car.applyImpulse) car.applyImpulse(-J * nx, -J * nz, px, pz);
        const qx = J * nx / MASS, qz = J * nz / MASS;
        c.v = Math.max(0, c.v + qx * ct + qz * sn);
        c.dv = clamp(c.dv - qx * sn + qz * ct, -9, 9);
        if (vn < -0.4) {
          const h = clamp(-vn / 12, 0.03, 1);
          c.stun = Math.max(c.stun, clamp(0.35 + h, 0, 1));
          if (h > traffic.lastImpact) traffic.lastImpact = h;
        }
      }
      // el rival se corre; el jugador solo cambia de velocidad
      const m = pen * 0.8 + 0.01;
      c.s += (nx * ct + nz * sn) * m;
      c.d = clamp(c.d - (nx * sn - nz * ct) * m, -WALL, WALL);
      settle(c);
      return true;
    }

    // ---------- bucle ----------
    function update(dt, player, car) {
      traffic.lastImpact = 0;
      if (!inited) init(player);
      if (!(dt > 0)) return;
      if (dt > 0.05) dt = 0.05;
      time += dt; frame++;

      const jump = Math.abs(player.s - pS) > 25;
      if (jump) { pV = player.v || 0; pDv = 0; } else {
        const q = Math.min(1, dt * 12);
        pV += ((player.s - pS) / dt - pV) * q;
        pDv += ((player.d - pD) / dt - pDv) * q;
      }
      pS = player.s; pD = player.d;
      if (pD * slowSide > (pV < 12 ? 0.8 : 0)) slowSide = -slowSide;
      if (RP !== RPgoal) {                              // setPace: cambia de a poco (~2 s)
        RP += clamp((RPgoal - RP) * dt, -0.08 * dt, 0.08 * dt);
        if (Math.abs(RPgoal - RP) < 0.002) RP = RPgoal;
        buildRef(true);
      } else buildRef(false);
      const pL = lineAt(pS);
      lineDev += (Math.abs(pD - pL) - lineDev) * dt / 4;
      pLine = pL; pFol = clamp(1.6 - lineDev / 2.5, 0, 1);
      const qe = dt / 7;
      emaV += (Math.max(0, pV) - emaV) * qe; emaL += (refAt(pS) - emaL) * qe;
      pace = Math.min(1.03, emaV / Math.max(5, emaL));  // relativo al ritmo de los rivales

      if (frame % 24 === 1 && track.sight) {            // hasta dónde ve el jugador (track.sight mide hasta 500 m)
        const k = clamp(Math.floor(pS / ds), track.firstK, track.lastK - 1), m = track.sight(k);
        vis = m < 480 ? m + 70 : 690;
      }
      let nAct = 0, stay = 0;
      nNear = 0; nClose = 0; nAhead = 0;
      for (let i = 0; i < count; i++) {
        const c = cars[i], r = c.s - pS;
        if (!c.active) { oS[i] = c.s; continue; }
        nAct++; if (!c.leave) stay++;
        if (r > 0 && !c.leave) { nAhead++; if (r < NEAR && (r > 110 || pace < 0.85)) nNear++; if (r < 280) nClose++; }
        oS[i] = c.s; oD[i] = c.d; oV[i] = c.v; oE[i] = c.d - lineAt(c.s); oEv[i] = c.dv - c.ffv;
      }
      track.sample(pS, smp);
      const rel = player.psi === undefined ? 0 : player.psi - smp.th;
      const cs = Math.abs(Math.cos(rel)), sn = Math.abs(Math.sin(rel));
      oS[P] = pS; oD[P] = pD; oV[P] = pV * Math.max(0.4, 1 - smp.kap * pD);   // en m/s de auto, no de eje
      oE[P] = pD - pL; oEv[P] = pDv - slopeAt(pS) * pV;
      oEW[P] = Math.max(0, cs + 2.75 * sn - 1.35);      // cruzado ocupa más ancho
      oEL[P] = Math.max(0, 2.75 * cs + sn - 2.75);

      for (let i = 0; i < count; i++) if (cars[i].active) think(i, dt);
      for (let i = 0; i < count; i++) if (cars[i].active) integrate(cars[i], dt);
      // los ya pasados no vuelven: si faltan autos adelante se reciclan antes
      let looked = false;
      const few = nNear < 5 * dens;
      const backLim = pace > 0.85 && few ? -125 : pace > 0.9 ? -205 : OUT_BACK;
      for (let i = 0; i < count; i++) {
        const r = cars[i].s - pS;
        if (!cars[i].active) continue;
        if (cars[i].leave) cars[i].leaveT += dt;
        // en una recta larguísima la vista no se corta nunca: pasado un rato alcanza con que sea un punto a lo lejos
        const dot = 690 - 24 * clamp(cars[i].leaveT - 10, 0, 12);    // 690 -> 402 m entre los 10 y los 22 s
        if (cars[i].leave && (hidden(r) || r > dot)) {
          if (r < 0 || r > Math.min(560, dot) || !track.sight) { retire(cars[i]); nAct--; continue; }
          if (!looked) {                                // cerca: confirmar con la vista de este instante (una medición por frame)
            looked = true;
            if (track.sight(clamp(Math.floor(pS / ds), track.firstK, track.lastK - 1)) + 40 < r) { retire(cars[i]); nAct--; continue; }
          }
        }
        // también el que quedó trabado un buen rato detrás del jugador
        if (r > outF || r < backLim || (cars[i].stuckT > 12 && r < -30)) recycle(i);
      }
      addT -= dt;
      if (stay < goalN && nAct < count && addT <= 0) {  // faltan: entra uno por vez, fuera de la vista
        for (let i = 0; i < count; i++) if (!cars[i].active) { recycle(i); break; }
        addT = 0.2;
      }
      separate();
      let touched = false;
      for (let i = 0; i < count; i++) if (cars[i].active) { derive(cars[i]); if (collide(cars[i], player, car)) touched = true; }
      if (touched) { separate(); for (let i = 0; i < count; i++) if (cars[i].active) derive(cars[i]); }   // el golpeado no se mete en otro
      for (let i = 0; i < count; i++) {
        const c = cars[i], r = c.s - pS;
        if (!c.active) continue;
        if (jump) c.side = r > 0 ? 1 : -1;
        else if (c.side > 0 && r < -1) { c.side = -1; stats.passed++; }
        else if (c.side < 0 && r > 1) { c.side = 1; stats.passedBy++; }
      }
    }

    return traffic;
  };
})();
