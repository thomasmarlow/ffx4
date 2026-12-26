// ESTELA — audio: un monstruo apenas domado (AudioWorklet), viento, gomas, golpes, rivales y espacio. Sin muestras.
//
// Motor (5 encendidos por vuelta). La física da 4000–12500 rpm; para el oído se estiran a 3500–19000 "acústicas"
// (292 → 1583 Hz de encendido, 2.4 octavas). Capas:
//  - acorde: el tono de encendido y una compañera que deriva sola (roce de segunda abajo, tercera menor a fondo arriba),
//    más dos satélites a 3–6 % y un parcial ×3. Chocan en la misma saturación: el tono diferencia es el gruñido;
//  - ronquido: un pulso de escape por encendido, desparejo y a destiempo abajo, por una garganta saturada;
//  - peso: empujones a medio orden (serie armónica densa desde abajo) por formantes fijos de 80–600 Hz.
//  - lo orgánico: cada cilindro deriva por su cuenta (fuerza, avance, filo) y ninguna combustión es igual a otra;
//    la turbulencia ronca vive DENTRO de cada pulso (lo multiplica) y termina en ~2.5 kHz: raspa, no sisea;
//  - admisión hueca, engranajes del motor, caño de escape con muchos modos y retumbe de carrocería, cada uno a su ritmo;
//  - cambios: ningún golpe, ningún ruido corto. Subida = las vueltas caen y quedan colgadas de un resorte hasta asentarse;
//    rebaje = una oleada larga, gorda y afinada; en retención, un lamento ronco y sostenido. Si la física manda el
//    sacudón (a.shunt, a.shuntRpm), las vueltas son las de la física y todo el sonido tiembla con el auto;
//  - escena: bancadas atrás a cada lado, admisión arriba, graves al centro; el motor rebota en cada pared según su
//    distancia (a.wallL, a.wallR), la cola crece en rulos (a.kapV) y los rivales se ubican con HRTF (dx, dz);
//  - esfuerzo de retención (eb): rebajando, las ruedas arrastran al motor contra la compresión: eso también es trabajo, y
//    suena grande (aullido ronco, hueco y nasal, sin admisión), no bajito;
//  - fuerza (work): cuánto empuja el motor contra el auto, aparte de vueltas y pedal. Girando en el aire (neutro, corte,
//    patinando) es hueco, liviano y grave; empujando aparecen el aullido, el brillo y la admisión;
//  - transmisión de dientes rectos: sigue la velocidad del auto, pero tiembla con él: el par de la marcha oscila con el
//    motor, el final casi nada; empujando y reteniendo apoyan caras distintas del diente y suenan distinto.
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  // Carácter del motor. Se puede cambiar en vivo (se lee en cada frame). 1 = como está afinado.
  const TUNE = (NG.AUDIO_TUNE = NG.AUDIO_TUNE || {});
  if (TUNE.acorde === undefined) TUNE.acorde = 1;     // 0..1.6  las otras voces: tercera menor, satélites y ×3
  if (TUNE.monstruo === undefined) TUNE.monstruo = 1; // 0..1.6  gruñido entre voces, desparejo, inestabilidad
  if (TUNE.desgarro === undefined) TUNE.desgarro = 1; // 0..1.6  raspa: turbulencia dentro de cada pulso y borde desgarrado
  if (TUNE.resorte === undefined) TUNE.resorte = 1;   // 0..1.6  cuánto tiembla el sonido con el sacudón (y el resorte propio si la física no lo manda)
  if (TUNE.rebaje === undefined) TUNE.rebaje = 1;     // 0..1.6  largo y peso de la oleada del rebaje y del lamento en retención
  if (TUNE.grave === undefined) TUNE.grave = 1;       // 0..1.6  pecho y garganta: ronco de 80–700 Hz a todo régimen
  if (TUNE.transmision === undefined) TUNE.transmision = 1; // 0..1.6  aullido de engranajes, sube con la velocidad
  if (TUNE.piano === undefined) TUNE.piano = 1;       // 0..1.6  ronroneo al pisar el pianito
  if (TUNE.banquina === undefined) TUNE.banquina = 1; // 0..1.6  gruñido grave fuera del asfalto
  if (TUNE.organico === undefined) TUNE.organico = 1; // 0..1.6  irregularidad viva de los cilindros (0 = máquina perfecta)
  if (TUNE.envolvente === undefined) TUNE.envolvente = 1; // 0..1.5  ancho, paredes y ubicación (0 = casi mono y seco)
  if (TUNE.hrtf === undefined) TUNE.hrtf = 1;         // 1 = rivales en HRTF; 0 = paneo simple (más liviano). Se lee al crear
  if (TUNE.space === undefined) TUNE.space = 1;       // 0..2    reverb y rebote de las paredes
  const KNOBS = ['acorde', 'monstruo', 'desgarro', 'grave', 'resorte', 'rebaje', 'transmision', 'organico', 'envolvente', 'piano', 'banquina'];

  // vueltas de la física -> vueltas acústicas (exponencial: cada rpm sube lo mismo en octavas)
  const AC_LO = 3500;
  const AC_OCT = Math.log(19000 / AC_LO);
  const acoustic = (rpm, rpmMax) => AC_LO * Math.exp((AC_OCT * (rpm - 4000)) / (rpmMax - 4000));

  // ---------- utilidades ----------
  const num = (v, def) => (Number.isFinite(v) ? v : def);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => {
    const t = clamp((v - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // ==================================================================================================
  // Núcleo del motor. Autocontenido: se serializa con toString() y corre dentro del AudioWorklet
  // (y en node, para análisis). Nada de afuera de esta función.
  // ==================================================================================================
  function engineCore(sr, opts) {
    const DET = !!(opts && opts.deterministic); // sin variación ni ruido: para medir aliasing
    const SR2 = sr * 2; // el motor propio corre a 2× y se diezma
    const TAU = Math.PI * 2;
    let seed = opts && opts.seed ? opts.seed >>> 0 : 20251225;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const rnd2 = () => rnd() + rnd() - 1; // triangular −1..1
    const num0 = (v) => (v > -1e9 && v < 1e9 ? v : 0);
    const cl = (v, a, b) => (v < a ? a : v > b ? b : v);
    const ss = (a, b, v) => {
      const t = cl((v - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const sat = (v) => {
      v = cl(v, -3, 3);
      return (v * (27 + v * v)) / (27 + 9 * v * v);
    };
    // posición en el rango acústico (0 = ralentí, 1 = corte), en octavas
    const LG = Math.log(19000 / 3500);
    const xOf = (rpm) => cl(Math.log(rpm / 3500) / LG, 0, 1);

    // pulso: u³·e^−u, área 1 (cae 24 dB/oct por encima de 1/(2πτ))
    const KRES = 64;
    const KLEN = 22;
    const KT = new Float32Array(KLEN * KRES + 2);
    for (let i = 0; i < KT.length - 1; i++) {
      const u = i / KRES;
      KT[i] = (u * u * u * Math.exp(-u)) / 6;
    }
    // suma en un anillo un pulso que empezó hace `ago` muestras
    function splat(buf, mask, pos, ago, tau, amp) {
      const du = KRES / tau;
      const n = Math.min(mask, Math.floor(KLEN * tau - ago));
      const a = amp / tau;
      let p = ago * du;
      for (let j = 0; j < n; j++) {
        const i = p | 0;
        buf[(pos + j) & mask] += a * (KT[i] + (KT[i + 1] - KT[i]) * (p - i));
        p += du;
      }
    }

    // pasabanda de ganancia 1 en el centro (TPT, estable)
    function bandpass(rate, f, q) {
      const o = { a1: 0, g: 0, k: 0, s1: 0, s2: 0 };
      tune(o, rate, f, q);
      return o;
    }
    function tune(o, rate, f, q) {
      o.g = Math.tan((Math.PI * Math.min(f, rate * 0.45)) / rate);
      o.k = 1 / q;
      o.a1 = 1 / (1 + o.g * (o.g + o.k));
    }
    function bp(f, x) {
      const v1 = f.a1 * (f.s1 + f.g * (x - f.s2));
      const v2 = f.s2 + f.g * v1;
      f.s1 = 2 * v1 - f.s1;
      f.s2 = 2 * v2 - f.s2;
      return v1 * f.k;
    }
    const onePole = (rate, tc) => 1 - Math.exp(-1 / (rate * tc));

    // pasabajos de 2 polos con la misma estructura
    function lowp(f, x) {
      const v1 = f.a1 * (f.s1 + f.g * (x - f.s2));
      const v2 = f.s2 + f.g * v1;
      f.s1 = 2 * v1 - f.s1;
      f.s2 = 2 * v2 - f.s2;
      return v2;
    }

    // Deriva lenta e independiente (ruido, no un LFO: nunca suena periódica). Avanza una vez por bloque.
    function drift(hz) {
      let v = 0;
      return (n) => {
        if (DET) return 0;
        const c = 1 - Math.exp((-TAU * hz * n) / sr);
        v += (rnd2() - v) * c;
        return cl(v / Math.sqrt(c / (2 - c) / 6), -2, 2);
      };
    }

    // Diez cilindros, 5 encendidos por vuelta. Abajo cada uno pega distinto y a destiempo; arriba se emparejan.
    const LUMP = [0.9, 0.05, -0.25, -0.7, 0.2, 0.45, 0, -0.65, -0.5, 0.45];
    const LATE = [0, 0.19, 0.03, 0.14, -0.05, 0.22, 0.02, 0.12, -0.03, 0.17]; // fracción del intervalo

    // ---------- estado del motor propio ----------
    const RING = 16384;
    const MASK = RING - 1;
    const pulsA = new Float32Array(RING); // pulsos por bancada
    const pulsB = new Float32Array(RING);
    const body = new Float32Array(RING); // empuje grave
    const COMB = 1024;
    const CMASK = COMB - 1;
    const combA = new Float32Array(COMB);
    const combB = new Float32Array(COMB);
    const DA = Math.round(0.0031 * SR2); // colectores largos: resuenan en ~160, 480, 800…
    const DB = Math.round(0.00347 * SR2);
    let lpA = 0;
    let lpB = 0;

    // garganta: formantes graves [Hz, Q]
    const THROAT = [[115, 0.75], [270, 1.2], [540, 1.7], [1250, 1.5], [2700, 1.3]];
    const thL = THROAT.map((f) => bandpass(SR2, f[0] * 0.98, f[1]));
    const thR = THROAT.map((f) => bandpass(SR2, f[0] * 1.03, f[1]));
    const woL = bandpass(SR2, 8000, 0.62); // brillo según la fuerza
    const woR = bandpass(SR2, 8000, 0.62);
    // cuello: resonancias fijas que el acorde barre
    const NECK = [[2150, 4], [3300, 3.5]];
    const nkL = NECK.map((f) => bandpass(SR2, f[0] * 0.98, f[1]));
    const nkR = NECK.map((f) => bandpass(SR2, f[0] * 1.02, f[1]));

    // diezmador 2:1 (media banda, 47 coeficientes; los pares salvo el centro son 0)
    const NT = 47;
    const MID = 23;
    const fir = new Float64Array(NT);
    let firSum = 0;
    for (let i = 0; i < NT; i++) {
      const m = i - MID;
      const h = m === 0 ? 0.5 : Math.sin((Math.PI * m) / 2) / (Math.PI * m);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * m) / (MID + 1)) + 0.08 * Math.cos((2 * Math.PI * m) / (MID + 1));
      fir[i] = h * w;
      firSum += fir[i];
    }
    for (let i = 0; i < NT; i++) fir[i] /= firSum;
    const dl = new Float64Array(64);
    const dr = new Float64Array(64);

    let pos = 0; // muestra a 2×
    let phase = 0; // en encendidos, 0..10
    let phB = 0, ph1 = 0, ph2 = 0, phX = 0, phG = 0; // compañera, satélites, ×3, engranajes (en ciclos)
    let r1 = 3500;
    let r2 = 3500;
    let load = 0; // fuerza contra el auto: abre el acorde, el brillo y la admisión
    let thr = 0; // acelerador: combustión, aunque gire en el aire
    let loadSlow = 0;
    let t2a = 0, t2b = 0; // temblor de fase
    // Lo orgánico: cada cilindro es un individuo. Su fuerza, su avance y su filo derivan despacio (tres escalas de
    // tiempo, tipo 1/f) y además cada combustión sale algo distinta. En retención alguna sale floja un rato (suave).
    const CW = new Float64Array(10 * 9); // [cilindro][fuerza ×3, avance ×3, filo ×3]
    const MIS = new Float64Array(10).fill(1);
    const MIST = new Float64Array(10).fill(1);
    const MISN = new Float64Array(10);
    const WHZ = [0.35, 2.2, 11];
    function wander(cyl, k, dt) {
      let v = 0;
      for (let j = 0; j < 3; j++) {
        const i = cyl * 9 + k * 3 + j;
        const c = 1 - Math.exp(-TAU * WHZ[j] * dt);
        CW[i] += (rnd2() - CW[i]) * c;
        v += ((0.6 - 0.12 * j) * CW[i]) / Math.sqrt(c / (2 - c) / 6);
      }
      return cl(v, -2.2, 2.2);
    }
    let raTu = 0; // turbulencia que también raspa
    let dev = 0, irr = 0; // desvío de la última combustión, suavizado: el acorde respira con los cilindros
    // turbulencia de color: solo existe dentro de cada pulso (lo multiplica) y no pasa de ~2.5 kHz
    const TU = new Float64Array(8);
    const cTu = 1 - Math.exp((-TAU * 1900) / SR2);
    const cTh = 1 - Math.exp((-TAU * 230) / SR2);
    function turb(o, white) {
      TU[o] += (white - TU[o]) * cTu;
      TU[o + 1] += (TU[o] - TU[o + 1]) * cTu;
      TU[o + 2] += (TU[o + 1] - TU[o + 2]) * cTu;
      TU[o + 3] += (TU[o + 2] - TU[o + 3]) * cTh;
      return TU[o + 2] - TU[o + 3];
    }
    let turbN = 1;
    {
      let e = 0;
      for (let i = 0; i < 30000; i++) {
        const v = turb(0, rnd() * 2 - 1);
        if (i > 4000) e += v * v;
      }
      turbN = 1 / Math.sqrt(e / 26000);
      TU.fill(0);
    }
    // admisión: caja de aire hueca, delante y arriba; mecánica: engranajes del motor; carrocería: retumba en sus notas
    const AIR = [[305, 3.2], [640, 2.6], [1190, 3]];
    const aiL = AIR.map((f) => bandpass(sr, f[0] * 0.96, f[1]));
    const aiR = AIR.map((f) => bandpass(sr, f[0] * 1.05, f[1]));
    const BOOM = [[82, 5], [133, 5], [196, 5]];
    const boo = BOOM.map((f) => bandpass(sr, f[0], f[1]));
    const dAir = drift(0.9), dMec = drift(0.6), dBoo = drift(0.5);
    let pm1 = 0, pm2 = 0, pm3 = 0, airS = 0;
    // escena alrededor de la cabeza: cada fuente llega a cada oído con su retardo y su sombra
    const EARN = 64;
    const earA = new Float32Array(EARN);
    const earB = new Float32Array(EARN);
    let earP = 0, shA = 0, shB = 0, hiS = 0;
    const ITD = Math.max(1, Math.round(sr * 0.00027));
    const cSh = 1 - Math.exp((-TAU * 1100) / sr);
    const cLoS = 1 - Math.exp((-TAU * 150) / sr);
    let growl = 0; // producto de las dos voces, filtrado: el tono diferencia
    let hpL = 0, hpR = 0, hxL = 0, hxR = 0;
    let amp = 1; // inestabilidad de nivel, suavizada
    let started = false;

    const dB_ = drift(0.45), d1 = drift(0.7), d2 = drift(0.55), dX = drift(0.6); // afinación de cada voz
    const dHunt = drift(1.1), dFlut = drift(9), dSurge = drift(1.7), dMix = drift(0.8);
    const dNas = drift(0.8), dRas = drift(1.4), dTj = drift(21), dTa = drift(13), dTb = drift(29), dRo = drift(16), dRo2 = drift(38);
    let hn = 1;
    const cHn = onePole(sr, 0.0035);
    const dUnd = drift(1.1), dSpr = drift(2.5), dGear = drift(4);

    const cR = onePole(sr, 0.05); // rivales: sus cambios también son un deslizamiento pesado, no un salto
    const cOpen = onePole(sr, 0.04); // abrir y soltar el gas: siempre una oleada, nunca un golpe
    const cClose = onePole(sr, 0.09);
    const cSlow = onePole(sr, 0.14);
    const cAmp = onePole(sr, 0.006);
    const cHP = Math.exp((-TAU * 30) / SR2);
    const cTearHi = 1 - Math.exp((-TAU * 520) / SR2);
    const cTearLo = 1 - Math.exp((-TAU * 60) / SR2);
    const cIrr = 1 - Math.exp(-1 / (SR2 * 0.0011));
    const cGrowl = 1 - Math.exp((-TAU * 650) / SR2);
    const TEAR = Math.sqrt((3 * (2 - cTearHi)) / cTearHi); // lleva el ruido filtrado a rms ≈ 1

    // ---------- cambios de marcha: solo gestos largos ----------
    // Nada de golpes. Subida: las vueltas caen al régimen nuevo y quedan colgadas de un resorte (masa–resorte de verdad:
    // d'' = −ω²d − 2d'/τ; cada cambio es un empujón, así que empalma sin saltos con lo que venía oscilando).
    // Rebaje: las vueltas suben en una oleada lenta y pesada, se pasan apenas, se acomodan y queda el lamento de retención.
    let evUp = 0;
    let evDn = 0;
    let d = 0, dv = 0, dW = TAU * 4, dTau = 0.3; // resorte: desvío (fracción de rpm), velocidad, ω, amortiguación
    let upE = 0, dnE = 0; // recién subió / recién bajó (0..1): cuánto se demoran las vueltas en llegar
    let pushT = -1, pushA = 0, pushTau = 0.2, pushW = 25; // empujón pendiente al final de la oleada
    let liftU = 0, lift1 = 0, lift2 = 0; // cuánto levanta el tono la oleada
    let swU = 0, swHold = 0, sw1 = 0, sw2 = 0; // cuerpo de la oleada
    let rise = 0, duk = 0; // mientras sube, el acorde se hunde en el rugido
    let wl = 0; // esfuerzo de retención: el motor frena al auto (0..1)
    // vocal de la retención: hueca y nasal, distinta de la de empujar
    const NASAL = [[455, 2.6], [960, 3.2]];
    const naL = NASAL.map((f) => bandpass(SR2, f[0] * 0.97, f[1]));
    const naR = NASAL.map((f) => bandpass(SR2, f[0] * 1.03, f[1]));
    // seguimiento de cuadro a cuadro: la física llega a 60–120 Hz; acá se interpola para que no haga escalones
    function track(tau, lead, maxLead) {
      let v = 0, step = 0, left = 0, a = 0, b = 0, prev = 0;
      const c = 1 - Math.exp(-1 / (sr * tau));
      return {
        set(x, len) { // valor nuevo: se llega en `len` muestras, adelantando lo que después demora el filtro
          const t = x + cl(((x - prev) * lead * sr) / len, -maxLead, maxLead);
          prev = x;
          step = (t - v) / len;
          left = len;
        },
        run() {
          if (left > 0) { v += step; left--; }
          a += (v - a) * c;
          b += (a - b) * c;
          return b;
        },
        jump(x) { v = a = b = prev = x; left = 0; },
      };
    }
    const trOsc = track(0.006, 0.012, 0.03); // desvío de vueltas (fracción)
    const trShu = track(0.006, 0.012, 0.6); // sacudón (1 = 3 m/s²)
    let baseV = 3500, baseStep = 0, baseLeft = 0; // vueltas de base, interpoladas
    let evTick = -1, sinceTick = 0, frameLen = Math.round(sr / 60);
    let phys = false;
    let sN = 0, dC = 0, sE = 0, sE1 = 0, br = 1; // sacudón, desvío acotado, su envolvente, cuánto respira
    // temblor del chasis: dos graves que se rozan y un quejido del cuerpo; afinado, sin ruido
    let pc1 = 0, pc2 = 0, pg1 = 0;
    const grL = bandpass(sr, 205, 1.6);
    const grR = bandpass(sr, 290, 1.6);
    const cEUp = onePole(sr, 0.07);
    const cEDn = onePole(sr, 0.42);
    const cESm = onePole(sr, 0.07);
    let shK = 1; // vueltas oídas / vueltas de base
    let rTs = 3500; // objetivo con la caída limitada en retención
    const RING_A = [0.06, 0.085, 0.085, 0.077, 0.068, 0.059, 0.051, 0.045, 0.04, 0.036, 0.033, 0.031, 0.03]; // por marcha nueva (hasta 12)
    function push(a, w, tau) {
      dW = w;
      dTau = tau;
      dv += (a * w) / Math.exp(-Math.PI / 2 / (w * tau)); // que la primera cresta mida `a`
    }
    const cLift = onePole(sr, 0.085);
    const cSw = onePole(sr, 0.075);
    const cDuk = onePole(sr, 0.05);
    const cWlUp = onePole(sr, 0.055); // al soltar entra antes de que se vaya el empuje: del grito al aullido, sin pozo
    const cWlDn = onePole(sr, 0.1);
    // transmisión: sigue la velocidad de la rueda, no las vueltas
    const PAIR = [0, 33, 29, 26, 23.8, 22, 20.6, 19.4, 18.4, 18.4, 18.4, 18.4, 18.4]; // Hz por m/s del par de cada marcha
    let curGear = 1;
    // raspa: lo áspero de bajas vueltas es que los pulsos desparejos llegan de a uno, a 30–60 tandas por segundo, y se oyen
    // sus armónicos altos. Al subir se funden en un tono y se pierde. Acá sigue: el mismo motor a las vueltas divididas por
    // 2, 4… (una octava se funde con la otra), con su turbulencia y su garganta saturada, y SIN graves: solo de 300 Hz arriba.
    const RAN = 8192;
    const RAM = RAN - 1;
    const raR = [new Float32Array(RAN), new Float32Array(RAN)];
    const raPh = [0, 3.7];
    const raO = [1, 2];
    const raW = [0, 0];
    const raG = [0, 0];
    let raP = 0, raE = 0, raEnv = 0, raAvg = 1e-3, raMod = 0, coro = 0;
    const RAF = [[620, 1.1], [1150, 1.2], [1900, 1.2], [2700, 1.4]];
    const raf = RAF.map((f) => bandpass(sr, f[0], f[1]));
    const rh1 = bandpass(sr, 310, 0.54); // pasaaltos de 4 polos
    const rh2 = bandpass(sr, 310, 1.31);
    function highp(f, x) {
      const v1 = f.a1 * (f.s1 + f.g * (x - f.s2));
      const v2 = f.s2 + f.g * v1;
      f.s1 = 2 * v1 - f.s1;
      f.s2 = 2 * v2 - f.s2;
      return x - f.k * v1 - v2;
    }
    const LV_RA = [0, 0.02, 0.05, 0.085, 0.075, 0.07, 0.075, 0.09, 0.125, 0.095, 0.095];
    const cRaE = onePole(sr, 0.07);
    const cRaV = onePole(sr, 0.0016);
    const cRaA = onePole(sr, 0.12);
    // pianito: ronroneo de dientes que pasan (velocidad / paso), por el cuerpo del auto. Banquina: gruñido grave, granulado.
    let kS1 = 0, kS = 0, oS1 = 0, oS = 0, kSide = 0, pk = 0, kA = 1, kAT = 1;
    let po1 = 0, po2 = 0, po3 = 0, oJ = 0, oA = 1;
    const TOOTH = 0.6; // m
    const KB = [[72, 1], [128, 1.1], [215, 1.3], [430, 1.6]];
    const kb = KB.map((f) => bandpass(sr, f[0], f[1]));
    const OB = [[52, 0.9], [98, 1], [150, 1.2]];
    const ob = OB.map((f) => bandpass(sr, f[0], f[1]));
    const dO1 = drift(7), dO2 = drift(17), dO3 = drift(3);
    const cK = onePole(sr, 0.035);
    const cO = onePole(sr, 0.07);
    const cSide = onePole(sr, 0.08);
    let mesh = 0; // cara del diente que apoya: +1 empujando, −1 reteniendo
    let shim = 0, bmp = 0, tj = 0, ta = 0; // vibra al cruzar el juego; piso; temblor fino de tono y de nivel
    let whP = 0, whF = 0, whL = 0; // (para pruebas) tono del par, del final y nivel
    const cMesh = onePole(sr, 0.075);
    const cShUp = onePole(sr, 0.05);
    const cShDn = onePole(sr, 0.2);
    const cTj = onePole(sr, 0.004);
    let vS = 0, kP = 26, pg = 1, trq = 0, pt1 = 0, pt2 = 0, pt3 = 0;
    const cV = onePole(sr, 0.03);
    const cPgDn = onePole(sr, 0.03);
    const cPgUp = onePole(sr, 0.09);
    const cTrq = onePole(sr, 0.05);
    const TR_LV = 0.24;
    const RA_AM = 1.1;
    const SHUD = 0.2;

    // nivel por posición (medido)
    const LV_ON = [0.24, 0.275, 0.325, 0.341, 0.318, 0.3, 0.283, 0.27, 0.294, 0.334, 0.373, 0.428, 0.467, 0.526, 0.614];
    const LV_OFF = [0.189, 0.201, 0.246, 0.3, 0.252, 0.237, 0.242, 0.241, 0.252, 0.243, 0.295, 0.4, 0.481, 0.563, 0.617];
    function level(tab, x) {
      const p = cl(x * (tab.length - 1), 0, tab.length - 1.001);
      const i = p | 0;
      return tab[i] + (tab[i + 1] - tab[i]) * (p - i);
    }

    // P = { rpm (acústicas, sin el vaivén), osc (vaivén, fracción de rpm), shunt (m/s²), tick (cuadro), phys, load, up, down (contadores de cambios), gear, speed (m/s), torque (0..1), y las perillas }
    function render(P, L, R, n) {
      const rpmT = cl(P.rpm > 0 ? P.rpm : 3500, 1500, 21500);
      const loadP = cl(P.load > 0 ? P.load : 0, 0, 1);
      const knob = (v) => cl(v >= 0 ? v : 1, 0, 2);
      const acorde = knob(P.acorde);
      const mons = knob(P.monstruo);
      const rasp = DET ? 0 : knob(P.desgarro);
      const resorte = DET ? 0 : knob(P.resorte);
      const rebaje = DET ? 0 : knob(P.rebaje);
      const grave = knob(P.grave);
      const org = DET ? 0 : knob(P.organico);
      const envo = knob(P.envolvente);
      const trans = DET ? 0 : knob(P.transmision);
      const thrP = cl(P.thr >= 0 ? P.thr : loadP, 0, 1); // sin dato: lo mismo
      const ebP = cl(P.eb > 0 ? P.eb : 0, 0, 1);
      const meshT = cl(num0(P.mesh), -1, 1);
      const kerbT = DET ? 0 : cl(num0(P.kerb), 0, 1) * knob(P.piano) * ss(1.5, 8, P.speed > 0 ? P.speed : 0);
      const offT = DET ? 0 : cl(num0(P.off), 0, 1) * knob(P.banquina) * ss(1.5, 16, P.speed > 0 ? P.speed : 0);
      const sideT = cl(num0(P.side), -1, 1);
      const bumpT = cl(num0(P.bump), 0, 1.5);
      const spin = cl(P.spin > 0 ? P.spin : 0, 0, 1);
      const speed = cl(P.speed > 0 ? P.speed : 0, 0, 130);
      const trqT = cl(P.torque > 0 ? P.torque : 0, 0, 1);
      const gearN = cl(Math.round(P.gear >= -1 ? P.gear : 4), -1, 12);
      curGear = Math.abs(gearN);
      if (!started) {
        started = true;
        r1 = r2 = rpmT;
        rTs = baseV = rpmT;
        evTick = P.tick;
        load = loadSlow = loadP;
        thr = thrP;
        vS = speed;
        kP = PAIR[curGear] || kP;
        coro = gearN >= 9 ? 1 : 0;
        evUp = P.up;
        evDn = P.down;
      }

      // ---- cuadro nuevo ----
      const isPhys = P.phys > 0.5;
      if (isPhys !== phys) {
        phys = isPhys;
        trOsc.jump(phys ? P.osc : 0);
        trShu.jump(phys ? P.shunt / 3 : 0);
        d = dv = 0;
      }
      sinceTick += n;
      if (P.tick !== evTick) {
        evTick = P.tick;
        if (sinceTick < sr * 0.06) frameLen += (sinceTick - frameLen) * 0.15;
        sinceTick = 0;
        const len = Math.max(n, Math.round(frameLen));
        baseStep = (rpmT - baseV) / len;
        baseLeft = len;
        trOsc.set(cl(num0(P.osc), -0.2, 0.2), len);
        trShu.set(cl(num0(P.shunt) / 3, -1.6, 1.6), len);
      }

      // ---- eventos ----
      if (P.up !== evUp && P.up >= 0) {
        evUp = P.up;
        upE = 1;
        rise = 0;
        pushT = -1;
        // cada cambio cae distinto: a veces queda buscando un rato largo, a veces apenas, a veces entra limpio
        const hard = loadP * (1 - Math.max(0, curGear - 2) / 9);
        const z = rnd();
        const pBig = 0.08 + 0.32 * hard;
        const pClean = 0.3 - 0.16 * hard;
        const big = z < pBig;
        const clean = z > 1 - pClean;
        const size = clean ? 0.16 : big ? 1.05 + 0.15 * rnd() : 0.6 + 0.25 * rnd();
        const settle = clean ? 0.5 : big ? 1.15 + 0.3 * rnd() : 0.65 + 0.2 * rnd(); // s hasta quedar en ~5 %
        const hz = (big ? 3.1 : 3.7) + 0.18 * curGear + 0.8 * rnd();
        const k = resorte * RING_A[curGear] * size * (0.4 + 0.6 * loadP);
        if (k > 0 && !phys) push(-k, TAU * hz, (settle * (0.6 + 0.4 * resorte)) / 3);
      }
      if (P.down !== evDn && P.down >= 0) {
        evDn = P.down;
        dnE = 1;
        rise = 0.32;
        const len = 0.5 + 0.5 * rebaje;
        // con la física mandando, la oleada solo redondea la primera subida; después las vueltas son las del auto
        liftU = Math.min(0.2, liftU * 0.8 + (phys ? 0.03 : 0.1 + 0.035 * rnd()) * Math.min(1.3, 0.35 + 0.65 * rebaje));
        swU = 1;
        swHold = (0.38 + 0.12 * rnd()) * len;
        pushT = phys ? -1 : 0.25 + 0.07 * rnd();
        pushA = 0.36 * resorte * RING_A[curGear] * (0.8 + 0.4 * rnd());
        pushW = TAU * (3.4 + 0.2 * curGear + 0.6 * rnd());
        pushTau = 0.17 + 0.06 * rnd();
      }
      const bdt = n / sr;
      upE *= Math.exp(-bdt / 0.12);
      dnE *= Math.exp(-bdt / (phys ? 0.1 : 0.3));
      if (rise > 0) rise -= bdt;
      if (pushT >= 0) {
        pushT -= bdt;
        if (pushT < 0 && pushA > 0) push(pushA, pushW, pushTau);
      }
      liftU *= Math.exp(-bdt / (phys ? 0.2 : 0.35 + 0.35 * rebaje));
      if (swHold > 0) swHold -= bdt;
      else swU *= Math.exp(-bdt / (0.3 + 0.45 * rebaje));
      const cRv = onePole(sr, phys ? 0.002 + 0.012 * upE + 0.045 * dnE : 0.008 + 0.02 * upE + 0.06 * dnE);
      const fall = (LG * ((phys ? 9000 : 4000) + 60000 * upE + 90000 * load)) / 8500 / sr; // en retención el tono cae despacio
      br = phys ? resorte : 1;
      dC = cl(d, -0.14, 0.14);
      const wT = dW * (1 + 0.12 * dSpr(n)); // el resorte es apenas irregular
      const loadT = loadP * (1 - cl(-3.5 * dC * br, 0, 0.45)); // respira con las vueltas

      // ---- estado del bloque ----
      const x = xOf(r2 * shK);
      const angel0 = ss(98, 112, speed) * load;
      const lo = 1 - ss(0.1, 0.6, x); // detonaciones sueltas
      const hi = ss(0.12, 0.6, x); // las voces toman el mando
      const top = x * x * x;
      const part = 4 * load * (1 - load); // a medio gas no se queda quieto
      const f0 = r2 / 12;
      const free = Math.max(0, thr - load); // gira sin empujar: patinando, en neutro, en el aire
      const tip = cl(load - loadSlow, 0, 1); // recién pisado

      // inestabilidad: afinación y nivel vagan sin período
      const hunt = 1 + mons * ((0.0022 + 0.006 * part + 0.004 * (1 - load)) * dHunt(n) + (0.0008 + 0.0015 * part ) * dFlut(n)) + org * (0.0022 + 0.0022 * (1 - load) + 0.002 * lo + 0.006 * spin) * (dRo(n) + 0.6 * dRo2(n));
      const ampT = cl(1 + mons * ((0.05 + 0.13 * part) * dSurge(n) + 0.035 * dFlut(n)), 0.5, 1.5) * (1 + 0.4 * sw2) * cl(1 + br * (2.2 * dC + 0.09 * sN), 0.78, 1.16);

      // el acorde: abajo un roce áspero, con carga se abre a tercera menor; al soltar se cierra
      const rB = 1.105 - 0.035 * ss(0, 0.4, x) + 0.12 * load * ss(0.3, 0.72, x) - 0.012 * (1 - load) * x + 0.02 * wl * hi + 0.012 * dB_(n);
      const q1 = 1.034 + 0.011 * d1(n);
      const q2 = (load > 0.5 ? 1.064 : 0.957) + 0.012 * d2(n);
      const q3 = 3.05 + 0.03 * dX(n);
      const mix = dMix(n);
      const gA = 1 - 0.5 * free * hi;
      const gAh = 0.75 * lo + 0.1 + 0.95 * free * hi + 0.42 * wl * hi; // media frecuencia: peso abajo; girando libre, el tono se percibe más grave
      const gA2 = (0.1 + 0.18 * load) * (0.5 + 0.5 * top);
      const top_ = 1 - 0.8 * free; // las voces altas las trae la fuerza, no las vueltas
      const gB = acorde * top_ * (0.6 + 0.3 * load + 0.07 * mix) * (1.72 - 0.75 * x + 0.6 * ss(0.12, 0.33, x) * (1 - ss(0.38, 0.6, x)));
      // zona roja (~9500 en adelante): ahí las tandas parejas de la raspa picaban el grito como las aspas de un ventilador.
      // Ya no lo modulan: la raspa baja, pierde el compás y le pasa la posta a un filo fino dentro de los pulsos (rg);
      // las satélites, que ahí baten a 40–100 Hz, aflojan. El coro de 9.ª y 10.ª no se toca: sus voces quedan siempre
      // intactas (redV = 0) y, con el coro ya abierto (angel0 = 1), también la raspa.
      const red = ss(0.65, 0.775, x) * (1 - angel0);
      coro += ((gearN >= 9 ? 1 : 0) - coro) * (1 - Math.exp(-n / (0.06 * sr)));
      const redV = red * (1 - coro);
      const g1 = acorde * top_ * (0.47 - 0.06 * mix) * (0.7 + 0.3 * load) * (1 - 0.55 * redV);
      const g2 = acorde * top_ * (0.4 + 0.06 * mix) * (0.6 + 0.4 * load) * (1 - 0.4 * redV);
      const g3 = acorde * load * (0.1 + 0.32 * ss(0.35, 1, x));
      const und = 1 + 0.3 * dUnd(n); // la retención ondula despacio, sin repetirse
      const cg = (0.3 + 0.7 * hi) * (0.25 + 0.75 * load + 0.75 * wl * (1 - load)) * (1 - 0.55 * duk) * (1.3 - 0.06 * grave) * cl(1 + br * (3 * dC + 0.12 * sN), 0.65, 1.3);
      const cDrive = (0.65 + 1.25 * load + 0.25 * tip + 0.35 * sw2) * (0.75 + 0.25 * mons);
      const bias = 0.3 + 0.25 * load;
      const biasOut = sat(bias * 0.8);
      const growlG = mons * (0.45 + 0.7 * load + 1.5 * wl * und) * (0.35 + 0.65 * hi) * (1.05 + 0.9 * grave) * (1 + 0.35 * top) * cl(1 - br * (3 * dC + 0.12 * sN), 0.6, 1.25);

      const lump = cl(mons * (0.12 + 0.95 * lo + 0.45 * (1 - load) * (1 - lo) + 0.1 * tip + 0.35 * sw2 + 0.25 * wl), 0, 1.25);
      const late = cl(mons * (0.04 + 0.96 * lo + 0.4 * (1 - load) * (1 - lo)), 0, 1.4);
      const jit = DET ? 0 : mons * (0.02 + 0.03 * lo + 0.02 * part); // desparejo al azar: poco (al azar = ruido); lo fijo lo pone LUMP
      const fb = 0.62 - 0.2 * load;
      const damp = 0.22 + 0.3 * load;
      const thDrive = (1 + 1.9 * load + 0.4 * tip + 1.6 * sw2 + 0.8 * wl) * (0.7 + 0.3 * mons);
      const pulseG = (1 - load * 0.35 * hi) * (1 + 0.7 * sw2 + 0.35 * wl) * (1 - br * (0.8 * dC + 0.06 * sN));
      const th0 = (1 - 0.5 * free) * mons * (1.2 + (1.2 + 2 * hi) * grave);
      const th1 = 0.9 + (1.9 + 2 * hi) * grave;
      const th2 = 0.8 + (0.7 + 0.5 * hi) * grave;
      const th3 = (1.1 + 1.5 * load + 0.5 * sw2) * (1 - 0.3 * hi);
      const th4 = 0.6 + 1.7 * load + 0.3 * sw2; // brillo afinado: armónicos altos del pulso, donde antes había siseo
      // aspereza afinada: modulación a media vuelta y a vuelta y media (bandas laterales armónicas), no siseo
      const am1 = rasp * (0.16 + 0.12 * load + 0.1 * sw2 + 0.19 * wl) * (1 - 0.4 * redV);
      const am3 = rasp * (0.12 + 0.1 * load);
      const pm = 0.05 * rasp + 0.1 * org;
      const amT = (0.17 * rasp + 0.05 * org) * (1 - 0.5 * redV); // borde desgarrado del acorde
      // variación de combustión: sube con poca carga y en retención
      const vW = org * (0.045 + 0.035 * lo + 0.045 * (1 - load)) * (1 - 0.35 * redV);
      const oct = Math.max(0, Math.log2((r2 * shK) / 3850));
      const k0 = Math.floor(oct);
      const cf = ss(0.45, 0.95, oct - k0) * 0.5 * Math.PI;
      raO[k0 & 1] = k0;
      raO[(k0 + 1) & 1] = k0 + 1;
      raW[k0 & 1] = Math.cos(cf);
      raW[(k0 + 1) & 1] = Math.sin(cf);
      const raT = Math.max(load, 0.8 * wl) * rasp * (1 - 0.7 * angel0); // girando en el aire no raspa
      const raL = level(LV_RA, x) * (1 + 0.14 * dRas(n)) * (1 - 0.6 * red);
      const raA = RA_AM * ss(0.12, 0.5, x) * (1 - red);
      const vC = org * (0.07 * spin + 0.03 * free + 0.035 + 0.025 * lo + 0.045 * (1 - load) + 0.015 * part);
      const vT = org * (0.007 + 0.012 * lo + 0.008 * (1 - load));
      const pMis = org * (0.004 + 0.022 * (1 - load) + 0.006 * part);
      const rg = rasp * (0.13 + 0.09 * load) * (1 - 0.35 * sw2) * (1 + 0.35 * redV * load);
      const airG = (0.06 + 0.94 * load * load) * (0.35 + 0.65 * hi) * (1 + 0.16 * dAir(n)) * 0.9;
      const mecG = (0.3 + 0.7 * hi) * (0.75 + 0.25 * load) * (1 + 0.2 * dMec(n)) * 0.035;
      const booG = (0.25 + 0.75 * load) * (1 - 0.8 * free) * grave * (1 + 0.2 * dBoo(n)) * 0.13;
      const wide = Math.min(1.5, envo);
      const nk0 = 0.25 + 1.05 * load;
      const nk1 = 0.7 * load * (0.4 + 0.6 * top);
      const gearG = DET ? 0 : 0.05 * (0.4 + 0.6 * hi) * (1.3 - 0.5 * load);
      // el brillo se abre con la fuerza: girando libre, o en retención, nunca llega a lo punzante
      const fcW = 850 * Math.pow(17, Math.pow(load, 0.75)) * (1 + (0.5 + 2.9 * wl) * (1 - thr) * (1 - load));
      tune(woL, SR2, fcW, 0.62);
      tune(woR, SR2, fcW, 0.62);
      const outDrive = 0.22 + 0.04 * load;
      const lvl = (level(LV_ON, x) * load + level(LV_OFF, x) * (1 - load)) * (1 - 0.5 * load * (1 - load)) * (1 + 1.1 * free + 1.9 * load * (1 - load)) * (1 - 0.4 * hi * (1 - wl) * (1 - thr));
      const thump = (1 + (0.3 + 1.5 * hi) * grave) * (1.15 + 0.75 * hi + 0.6 * top) * (1 + 0.5 * sw2 + (0.2 + 0.35 * hi) * wl * und) * 0.72 * (1 - 0.72 * free); // sin fuerza, sin peso
      const wlT = ebP;
      const naG = wl * (1 - load) * (1.1 + 0.25 * dNas(n));
      const physK = (LG * (4000 + 8500 * xOf(r2))) / 8500; // de fracción de rpm físicas a fracción de tono
      const kpT = gearN === 0 ? kP : PAIR[curGear];
      const spd = 0.14 * ss(2, 14, speed) + 0.3 * ss(14, 60, speed) + 0.45 * Math.pow(speed / 95, 1.6);
      // El coro de arriba: en 9.ª y 10.ª el par queda en 18.4 Hz por m/s A PROPÓSITO (no es la relación "correcta"). Contra el
      // final (13.1) da 1 : 1.40 : 2 : 2.39 : 2.81, o sea 5:7:10:12:14 de una misma serie: eso es lo que canta a fondo.
      // Por eso ahí no se le saca brillo ni volumen, tiembla menos y la raspa se corre.
      const angel = angel0;
      const trG = trans * spd * (gearN === 0 ? 0.4 : 1) * (0.3 + 0.7 * trq) * (1 + 0.1 * dGear(n)) * TR_LV;
      const trDrive = 0.55 + 1.3 * trq;
      // cuánto se sacude: quieta y limpia en crucero, viva cuando al auto lo zamarrean
      const alive = cl(0.12 + 0.35 * trq + 1.1 * sE + 0.7 * shim + 0.6 * bmp, 0, 1.6);
      const tjT = (1 - 0.75 * angel) * resorte * (0.0004 + 0.0022 * alive) * dTj(n);
      const taT = (1 - 0.65 * angel) * resorte * (0.02 + 0.09 * alive) * (dTa(n) + 0.7 * dTb(n)) * 0.7;
      const coast = 1 - ss(-0.25, 0.25, mesh);
      const t1a_ = 1 - 0.42 * coast, t1b_ = 0.45 + 0.5 * coast, t1c_ = 0.38 * coast; // final: fundamental, 2.º, 3.º
      const t2a_ = 1 - 0.45 * coast, t2b_ = 0.35 + 0.45 * coast; // par de la marcha
      const side = 1 - 0.007 * coast; // la otra cara engrana apenas corrida
      // la banquina: tres graves que no se ponen de acuerdo, más rápidos y fuertes con la velocidad
      const oF = 0.72 + 0.011 * speed;
      const oJT = 0.16 * dO1(n) + 0.12 * dO2(n);
      const oAT = cl(1 + 0.3 * dO2(n) + 0.22 * dO3(n), 0.45, 1.6);
      const oLv = 0.058 * (0.6 + 0.4 * cl(speed / 60, 0, 1.4));
      const kLv = 0.074 * (0.75 + 0.35 * cl(speed / 60, 0, 1.4));
      const rgh = 1 + 1.8 * coast + 2.5 * shim + 1.5 * sE;
      // si en la zona roja el par de la marcha pasa rozando el tono de encendido, afloja: juntos baten como un ventilador
      const tr2 = gearN === 0 ? 0 : 0.85 * (1 - 0.75 * redV * load * (1 - ss(60, 130, Math.abs(speed * kP - (r2 * shK) / 12))));
      let tP = 0;

      const tauP = (0.17 - 0.045 * load - 0.08 * Math.sqrt(x)) * 0.001 * SR2;

      for (let i = 0; i < n; i++) {
        // vueltas que se oyen = las de la física, con su demora, más la oleada y el resorte
        if (baseLeft > 0) {
          baseV += baseStep;
          baseLeft--;
        }
        rTs = baseV < rTs ? Math.max(baseV, rTs * (1 - fall)) : baseV;
        r1 += (rTs - r1) * cRv;
        r2 += (r1 - r2) * cRv;
        load += (loadT - load) * (loadT > load ? cOpen : cClose);
        loadSlow += (load - loadSlow) * cSlow;
        thr += (thrP - thr) * (thrP > thr ? cOpen : cClose);
        amp += (ampT - amp) * cAmp;
        lift1 += (liftU - lift1) * cLift;
        lift2 += (lift1 - lift2) * cLift;
        sw1 += (swU - sw1) * cSw;
        sw2 += (sw1 - sw2) * cSw;
        const dT = rise > 0 ? 1 : 0;
        duk += (dT - duk) * cDuk;
        const wT2 = (1 - thr) * wlT;
        wl += (wT2 - wl) * (wT2 > wl ? cWlUp : cWlDn);
        if (phys) {
          d = trOsc.run();
          sN = trShu.run();
        } else {
          dv += (-wT * wT * d - (2 / dTau) * dv) / sr;
          d += dv / sr;
          sN *= 0.999;
        }
        // envolvente del sacudón: entra en ~80 ms, se va en ~400
        const as = Math.abs(sN);
        sE1 += (as - sE1) * (as > sE1 ? cEUp : cEDn);
        sE += (sE1 - sE) * cESm;
        const e = physK * (cl(d, -0.2, 0.2) + lift2);
        shK = 1 + e + 0.5 * e * e;

        hn += (hunt - hn) * cHn;
        const inc = (r2 * hn * shK) / 12 / SR2; // encendidos por muestra

        for (let h = 0; h < 2; h++) {
          phase += inc;
          const whole = Math.floor(phase);
          if (whole !== Math.floor(phase - inc)) {
            // ---- encendido ----
            const cyl = whole % 10;
            const T = 1 / inc;
            const dt = (10 * T) / SR2; // lo que tarda este cilindro en volver
            let br_ = 1;
            let wT_ = 0;
            dev = 0;
            if (org > 0) {
              dev = vW * wander(cyl, 0, dt) + vC * 2.45 * rnd2();
              wT_ = vT * (wander(cyl, 1, dt) + 1.6 * rnd2());
              br_ = Math.exp(org * (0.09 * wander(cyl, 2, dt) + 0.12 * rnd2()));
              if (MISN[cyl] > 0) MISN[cyl]--;
              else if (MIST[cyl] < 1) MIST[cyl] = 1;
              else if (rnd() < pMis) {
                MIST[cyl] = 0.5 + 0.3 * rnd();
                MISN[cyl] = 3 + Math.floor(rnd() * (0.09 / dt));
              }
              MIS[cyl] += (MIST[cyl] - MIS[cyl]) * (1 - Math.exp(-dt / 0.022));
              dev += MIS[cyl] - 1;
            }
            let a = Math.max(0.05, 1 + lump * LUMP[cyl]) * Math.max(0.1, 1 + dev) * (1 + jit * rnd2()) * (1 + 0.15 * tip);
            const wait = T * Math.max(0, 0.1 + late * LATE[cyl] + wT_);
            const ago = (phase - whole) / inc;
            const at = Math.max(0, Math.ceil(wait - ago)); // muestras enteras de espera
            const frac = at - (wait - ago);
            const nT = Math.min(T, SR2 / 280);
            const p = (pos + at) & MASK;
            splat(cyl & 1 ? pulsB : pulsA, MASK, p, frac, tauP * br_, a * (0.4 + 0.6 * load) * nT * 0.42);
            splat(body, MASK, p, frac, nT * 0.2, a * (0.5 + 0.5 * load) * (0.35 + 0.65 * lo + 0.25 * grave * hi) * nT * 0.5);
            // empujones anchos a medio orden: serie armónica densa desde abajo, el peso que no se va arriba
            if (cyl % 5 === 0) splat(body, MASK, p, frac, SR2 * 0.00075, (cyl ? 0.45 + 0.25 * wl : 1) * (0.55 + 0.45 * load) * (1 + jit * rnd2()) * SR2 * 0.0017 * thump);
            if (phase >= 10) phase -= 10;
          }

          const w = pos & MASK;
          const c = pos & CMASK;
          // ---- colectores: reflexión invertida, frecuencia fija ----
          lpA += (combA[(c - DA) & CMASK] - lpA) * damp;
          lpB += (combB[(c - DB) & CMASK] - lpB) * damp;
          let tu1 = 0;
          let tu2 = 0;
          if (!DET) {
            tu1 = turb(0, rnd() * 2 - 1) * turbN;
            tu2 = turb(4, rnd() * 2 - 1) * turbN;
          }
          irr += (dev - irr) * cIrr;
          const A0 = pulsA[w];
          const B0 = pulsB[w];
          const A = A0 * (1 + rg * tu1) - fb * lpA;
          const B = B0 * (1 + rg * tu2) - fb * lpB;
          airS += 0.5 * (A0 + B0) * (1 + 1.3 * rg * (tu1 - tu2));
          combA[c] = A;
          combB[c] = B;
          const bd = body[w] * (1 + 0.55 * rg * tu2);
          pulsA[w] = pulsB[w] = body[w] = 0;

          // ---- ronquido ----
          const pl = sat((A + 0.55 * B + bd) * thDrive);
          const pr = sat((0.55 * A + B + bd) * thDrive);
          let l = pulseG * (0.25 * pl + th0 * bp(thL[0], pl) + th1 * bp(thL[1], pl) + th2 * bp(thL[2], pl) + th3 * bp(thL[3], pl) + th4 * bp(thL[4], pl));
          let r = pulseG * (0.25 * pr + th0 * bp(thR[0], pr) + th1 * bp(thR[1], pr) + th2 * bp(thR[2], pr) + th3 * bp(thR[3], pr) + th4 * bp(thR[4], pr));

          let tearP = 0;
          if (!DET) {
            const nz = rnd() * 2 - 1;
            t2a += (nz - t2a) * cTearHi;
            t2b += (t2a - t2b) * cTearLo;
            tearP = tP = (t2a - t2b) * TEAR;
          }

          // ---- el acorde: voces que derivan cada una por su lado, chocando en la misma saturación ----
          phB += inc * rB;
          if (phB >= 2) phB -= 2;
          ph1 += inc * q1;
          if (ph1 >= 1) ph1 -= 1;
          ph2 += inc * q2;
          if (ph2 >= 1) ph2 -= 1;
          phX += inc * q3;
          if (phX >= 1) phX -= 1;
          phG += inc * 1.46;
          if (phG >= 1) phG -= 1;
          const th = TAU * phase + 4.71;
          const p = pm * tearP;
          const va = gA * Math.sin(th + p) + gAh * Math.sin(0.5 * th) + gA2 * Math.sin(2 * th + p + 0.6);
          const thB = TAU * phB;
          const vb = gB * (Math.sin(thB - 0.8 * p) + gAh * Math.sin(0.5 * thB + 1));
          const sa = g1 * Math.sin(TAU * ph1 + p);
          const sb = g2 * Math.sin(TAU * ph2 - p);
          const x3 = g3 * Math.sin(TAU * phX + 2 * p);
          const cl_ = sat((va + 0.88 * vb + sa + 0.6 * sb + x3) * cDrive * 0.62 + bias * 0.8) - biasOut;
          const cr_ = sat((0.88 * va + vb + 0.6 * sa + sb + x3) * cDrive * 0.62 + bias * 0.8) - biasOut;
          growl += (va * vb - growl) * cGrowl;
          const hv = 0.2 * th; // una vuelta de cigüeñal cada 5 encendidos; medio orden = la mitad
          raTu = tu2;
          const m = cg * (1 + raMod) * (1 + 0.8 * irr + amT * (0.6 * tearP + 0.6 * tu1)) * (1 + am1 * Math.sin(0.5 * hv + 0.7) + am3 * Math.sin(1.5 * hv + 2.1));
          const gw = growlG * cg * growl;
          const gear = gearG * Math.sin(TAU * phG + 0.5 * tearP);
          l += m * 1.5 * (cl_ + nk0 * bp(nkL[0], cl_) + nk1 * bp(nkL[1], cl_)) + gw + gear;
          r += m * 1.5 * (cr_ + nk0 * bp(nkR[0], cr_) + nk1 * bp(nkR[1], cr_)) + gw - gear;

          // sin continua antes de la saturación final
          if (naG > 0.002) {
            l += naG * (1.5 * bp(naL[0], l) + 1.7 * bp(naL[1], l));
            r += naG * (1.5 * bp(naR[0], r) + 1.7 * bp(naR[1], r));
          }
          l = lowp(woL, l);
          r = lowp(woR, r);
          hpL = cHP * (hpL + l - hxL);
          hxL = l;
          hpR = cHP * (hpR + r - hxR);
          hxR = r;
          dl[pos & 63] = sat(hpL * outDrive);
          dr[pos & 63] = sat(hpR * outDrive);
          pos = (pos + 1) & 0x3fffffff;
        }

        // ---- diezmado ----
        const q = pos - 1;
        let ol = fir[MID] * dl[(q - MID) & 63];
        let or = fir[MID] * dr[(q - MID) & 63];
        for (let k = 0; k < MID; k += 2) {
          ol += fir[k] * (dl[(q - k) & 63] + dl[(q - NT + 1 + k) & 63]);
          or += fir[k] * (dr[(q - k) & 63] + dr[(q - NT + 1 + k) & 63]);
        }
        const g = lvl * amp;
        // ---- transmisión de dientes rectos: sigue a la rueda, quieta mientras las vueltas buscan ----
        vS += (speed - vS) * cV;
        // el par de la marcha se funde con el siguiente: no salta ni resbala
        if (kpT !== kP) {
          pg -= pg * cPgDn;
          if (pg < 0.03) kP = kpT;
        } else pg += (1 - pg) * cPgUp;
        trq += (trqT - trq) * cTrq;
        mesh += (meshT - mesh) * cMesh;
        const cr = meshT * mesh < 0 ? 1 : 0; // cruzando el juego
        shim += (cr - shim) * (cr > shim ? cShUp : cShDn);
        bmp += (Math.max(bumpT, 0.7 * kS, 0.6 * oS) - bmp) * (Math.max(bumpT, 0.7 * kS, 0.6 * oS) > bmp ? cShUp : cShDn);
        tj += (tjT - tj) * cTj;
        ta += (taT - ta) * cTj;
        let tr = 0;
        if (trG > 1e-4) {
          // el par engrana a vueltas de motor: oscila con él. El final está atado a la rueda: apenas se inmuta.
          whF = vS * 13.1 * side * (1 + 0.006 * resorte * cl(sN, -1.6, 1.6) + 0.5 * tj);
          whP = vS * kP * side * (1 + cl(d, -0.1, 0.1) * (phys ? 1 : 0.8) * Math.min(1.2, resorte) + tj);
          pt1 += whF / sr;
          pt1 -= Math.floor(pt1);
          pt2 += whP / sr;
          pt2 -= Math.floor(pt2);
          pt3 += (whF * 2.39) / sr;
          pt3 -= Math.floor(pt3);
          const a1 = TAU * pt1;
          const a2 = TAU * pt2;
          const j = tP * rgh;
          const v = t1a_ * Math.sin(a1 + 0.07 * j) + t1b_ * Math.sin(2 * a1 + 0.1 * j + 1) + t1c_ * Math.sin(3 * a1 + 0.13 * j)
            + tr2 * pg * (t2a_ * Math.sin(a2 + 0.08 * j) + t2b_ * Math.sin(2 * a2 + 0.12 * j + 2)) + 0.4 * Math.sin(TAU * pt3 + 0.12 * j);
          whL = trG * cl(1 + resorte * (0.36 * sN + 1.5 * d) + ta + 0.22 * irr * (load + wl), 0.4, 1.4);
          tr = whL * sat(v * trDrive);
        }
        // ---- el auto que se queja: grave áspero de 45–90 Hz y quejido de 150–400, atados al vaivén ----
        let jl = 0;
        let jr = 0;
        if (sE > 0.004) {
          const vib = 1 + 0.07 * sN;
          pc1 += (47 * vib) / sr;
          pc1 -= Math.floor(pc1);
          pc2 += (63.5 * vib) / sr;
          pc2 -= Math.floor(pc2);
          pg1 += (71 * vib * vib) / sr;
          pg1 -= Math.floor(pg1);
          const mv = resorte * Math.min(1.3, sE) * cl(0.9 + (0.3 * sN) / (sE + 0.15), 0.5, 1.3);
          const deep = sat(1.5 * (0.45 * Math.sin(TAU * pc1) + Math.sin(TAU * pc2)));
          const gro = sat(3 * Math.sin(TAU * pg1) + 1.2 * Math.sin(TAU * 2 * pg1 + 1) + 0.6);
          jl = mv * SHUD * (0.75 * deep + 1.5 * bp(grL, gro));
          jr = mv * SHUD * (0.75 * deep + 1.5 * bp(grR, gro));
        }
        // ---- admisión: los mismos pulsos vistos desde la trompeta, huecos, con su propia saturación ----
        const ax = sat(airS * 1.6 * airG * (1 + 0.25 * irr));
        airS = 0;
        const aL = 0.9 * bp(aiL[0], ax) + 1.35 * bp(aiL[1], ax) + 1.2 * bp(aiL[2], ax);
        const aR = 0.9 * bp(aiR[0], ax) + 1.35 * bp(aiR[1], ax) + 1.2 * bp(aiR[2], ax);
        const wr0 = (r2 * hn * shK) / 12 / sr;
        // ---- mecánica: relaciones que no son armónicos del encendido ----
        const wr = wr0;
        pm1 += wr * 1.463;
        if (pm1 >= 1) pm1 -= 1;
        pm2 += wr * 2.71;
        if (pm2 >= 1) pm2 -= 1;
        pm3 += wr * 0.387;
        if (pm3 >= 1) pm3 -= 1;
        const mec = mecG * sat(1.4 * Math.sin(TAU * pm1 + 0.25 * tP + irr) + 0.7 * Math.sin(TAU * pm2 + 0.3 * tP) + 1.1 * Math.sin(TAU * pm3 + 2 * irr));
        // ---- carrocería: resonancias fijas que el motor excita al pasar ----
        const mono = 0.5 * (ol + or);
        const bo = booG * (bp(boo[0], mono) + bp(boo[1], mono) + 0.8 * bp(boo[2], mono));
        // ---- raspa ----
        raE += (raT - raE) * cRaE;
        let ra = 0;
        if (raE * raL > 1e-4) {
          const ip = raP & RAM;
          let xs = 0;
          for (let s = 0; s < 2; s++) {
            raG[s] += (raW[s] - raG[s]) * 0.002;
            const iv = wr0 / (1 << raO[s]);
            const was = Math.floor(raPh[s]);
            raPh[s] += iv;
            const now = Math.floor(raPh[s]);
            if (now !== was && raG[s] > 0.001) {
              const cy = now % 10;
              const T = 1 / iv;
              const u = red > 0 ? rnd() : 0; // sin compás: ni la fuerza ni el momento se repiten
              const a = (Math.max(0.02, 1 + 1.9 * LUMP[cy]) * (1 - red) + (0.25 + 2 * u * u) * red) * (1 + org * (0.18 * rnd2() + 0.7 * dev));
              const off = Math.floor(T * Math.max(0, 0.05 + LATE[cy] * (1 - red) + 0.03 * org * rnd2() + (red > 0 ? 0.95 * red * rnd() : 0)));
              splat(raR[s], RAM, (raP + off) & RAM, 0, 0.00009 * sr * (1 + 0.15 * org * rnd2()), a * (sr / 280) * 0.42);
            }
            if (raPh[s] >= 10) raPh[s] -= 10;
            xs += raR[s][ip] * raG[s];
            raR[s][ip] = 0;
          }
          raP = (raP + 1) & 0x3fffffff;
          const e = sat(xs * (1 + 0.5 * raTu) * 2.4);
          const y = 0.15 * e + 1.3 * bp(raf[0], e) + 1.5 * bp(raf[1], e) + 1.3 * bp(raf[2], e) + 0.8 * bp(raf[3], e);
          ra = highp(rh2, highp(rh1, y)) * raE * raL * amp;
          raEnv += (Math.abs(e) - raEnv) * cRaV;
          raAvg += (raEnv - raAvg) * cRaA;
          raMod = raE * raA * cl(raEnv / (raAvg + 1e-4) - 1, -0.7, 0.75);
        } else raMod *= 0.999;
        // ---- cabeza: bancada A atrás a la izquierda, B atrás a la derecha; lo grave va al centro ----
        const ga = g;
        const xa = ol * ga;
        const xb = or * ga;
        earA[earP] = xa;
        earB[earP] = xb;
        const q0 = (earP - ITD) & (EARN - 1);
        shA += (earA[q0] - shA) * cSh; // oído lejano: más tarde y sin agudos
        shB += (earB[q0] - shB) * cSh;
        earP = (earP + 1) & (EARN - 1);
        let el = 0.98 * xa + 0.26 * shB;
        let er = 0.98 * xb + 0.26 * shA;
        el += ga * 0.48 * aL;
        er += ga * 0.48 * aR;
        const mid = 0.5 * (el + er);
        let sd = 0.5 * (el - er);
        hiS += (sd - hiS) * cLoS;
        sd = (sd - hiS) * 1.35 * wide; // ancho solo de 150 Hz para arriba
        const ce = mid + ga * bo + mec + tr + ra;
        kS1 += (kerbT - kS1) * cK;
        kS += (kS1 - kS) * cK;
        oS1 += (offT - oS1) * cO;
        oS += (oS1 - oS) * cO;
        kSide += (sideT - kSide) * cSide;
        let kw = 0;
        let ow = 0;
        let sk = 1;
        if (kS > 0.002) {
          pk += vS / TOOTH / sr;
          if (pk >= 1) {
            pk -= 1;
            kAT = 1 + 0.13 * rnd2() * 2; // ningún diente pega igual
          }
          kA += (kAT - kA) * 0.004;
          const t = TAU * pk;
          const ex = sat(2.2 * kA * (Math.sin(t) + 0.8 * Math.sin(2 * t + 0.6) + 0.6 * Math.sin(3 * t + 1.4) + 0.4 * Math.sin(5 * t + 2)) + 0.35);
          kw = kS * kLv * (0.7 * bp(kb[0], ex) + 1.5 * bp(kb[1], ex) + 1.9 * bp(kb[2], ex) + 1.2 * bp(kb[3], ex));
          sk += 0.09 * Math.min(1, kS) * Math.sin(t); // tiembla todo
        }
        if (oS > 0.002) {
          oJ += (oJT - oJ) * 0.003;
          oA += (oAT - oA) * 0.003;
          po1 += (37 * oF * (1 + oJ)) / sr;
          if (po1 >= 1) po1 -= 1;
          po2 += (55.5 * oF * (1 - 0.8 * oJ)) / sr;
          if (po2 >= 1) po2 -= 1;
          po3 += (81 * oF * (1 + 0.6 * oJ)) / sr;
          if (po3 >= 1) po3 -= 1;
          const ex = sat(2.4 * oA * (Math.sin(TAU * po1) + 0.9 * Math.sin(TAU * po2 + 1.5 * oJ) + 0.7 * Math.sin(TAU * po3)) + 0.3);
          ow = oS * oLv * oA * (0.8 * bp(ob[0], ex) + 1.7 * bp(ob[1], ex) + 1.9 * bp(ob[2], ex));
        }
        const wd = 0.32 * Math.min(1, envo);
        const lo_ = kw + ow;
        L[i] = (ce + sd) * sk + jl + lo_ * (1 - wd * kSide);
        R[i] = (ce - sd) * sk + jr + lo_ * (1 + wd * kSide);
      }

      if (!(Math.abs(hpL + hpR + r2 + load + lpA + lpB + growl + amp + vS + d + dv + sN + sE + lift2 + kP + irr + shA + shB + hiS + TU[3] + TU[7] + raE + raEnv + raMod + mesh + shim + bmp + tj + ta + kS + oS + kSide + oJ + oA) < 1e6)) reset();
    }
    function reset() {
      for (const b of [pulsA, pulsB, body, combA, combB, dl, dr]) b.fill(0);
      for (const g of [raf, [rh1, rh2], thL, thR, nkL, nkR, aiL, aiR, boo, naL, naR, kb, ob, [grL, grR, woL, woR]]) for (const f of g) f.s1 = f.s2 = 0;
      hpL = hpR = hxL = hxR = growl = phase = phB = ph1 = ph2 = phX = phG = 0;
      lpA = lpB = t2a = t2b = d = dv = upE = dnE = liftU = lift1 = lift2 = 0;
      swU = swHold = sw1 = sw2 = rise = duk = wl = vS = trq = pt1 = pt2 = pt3 = 0;
      pushT = -1;
      shK = 1;
      sN = sE = sE1 = 0;
      trOsc.jump(0);
      trShu.jump(0);
      kP = 26;
      mesh = shim = bmp = tj = ta = kS1 = kS = oS1 = oS = kSide = oJ = 0;
      kA = kAT = oA = 1;
      TU.fill(0);
      for (const b of raR) b.fill(0);
      raE = raEnv = raMod = raTu = 0;
      raAvg = 1e-3;
      CW.fill(0);
      MIS.fill(1);
      MIST.fill(1);
      earA.fill(0);
      earB.fill(0);
      dev = irr = airS = shA = shB = hiS = 0;
      amp = 1;
      started = false;
    }

    // ---------- rivales: el mismo monstruo, más barato (1×, mono) ----------
    const TEAR1 = Math.sqrt((3 * (2 - 0.05)) / 0.05);
    function rival(idx) {
      const RN = 8192;
      const RM = RN - 1;
      const ex = new Float32Array(RN);
      const cb = new Float32Array(512);
      const D = Math.round((0.0031 + 0.00016 * idx) * sr);
      const f1 = bandpass(sr, 260 * (1 + 0.05 * idx), 1.4);
      const f2 = bandpass(sr, 1100 * (1 - 0.04 * idx), 1.6);
      const f3 = bandpass(sr, 95, 1.2);
      const f4 = bandpass(sr, 420, 0.7);
      const f5 = bandpass(sr, 2350 * (1 + 0.04 * idx), 2);
      const fs = [f1, f2, f3, f4, f5];
      const wv = new Float64Array(10);
      let tq1 = 0, tq2 = 0, tq3 = 0;
      const cq = 1 - Math.exp((-TAU * 1900) / sr);
      const dv = drift(0.5);
      let ph = idx * 3.3;
      let pb = 0;
      let ps = 0;
      let p = 0;
      let a1 = 8000;
      let a2 = 8000;
      let lp = 0;
      let hy = 0;
      let hx = 0;
      let ta = 0;
      let gr = 0;
      let live = false;
      const hc = Math.exp((-TAU * 45) / sr);
      const cg = 1 - Math.exp((-TAU * 650) / sr);
      function clear() {
        ex.fill(0);
        cb.fill(0);
        for (let i = 0; i < 5; i++) fs[i].s1 = fs[i].s2 = 0;
        lp = hy = hx = ta = gr = 0;
        live = false;
      }
      return function (rpm, on, out, n) {
        if (!(on > 0)) {
          if (live) clear();
          return false;
        }
        const rt = cl(rpm > 0 ? rpm : 8000, 1500, 27000);
        if (!live) {
          live = true;
          a1 = a2 = rt;
        }
        const x = xOf(a2);
        const lo = 1 - ss(0.1, 0.6, x);
        const hi = ss(0.12, 0.6, x);
        const d = dv(n);
        const rB = 1.105 - 0.035 * ss(0, 0.4, x) + 0.1 * ss(0.3, 0.72, x) + 0.012 * d;
        const rs = 1.034 - 0.01 * d;
        const tg = 0.2 + 0.4 * hi;
        for (let i = 0; i < n; i++) {
          a1 += (rt - a1) * cR;
          a2 += (a1 - a2) * cR;
          const inc = a2 / 12 / sr;
          ph += inc;
          const whole = Math.floor(ph);
          if (whole !== Math.floor(ph - inc)) {
            const c = whole % 10;
            const T = 1 / inc;
            const nT = Math.min(T, sr / 280);
            const a = Math.max(0.05, 1 + (0.15 + 0.8 * lo) * LUMP[c]) * (1 + (0.12 + 0.1 * lo) * rnd2() + 0.25 * (wv[c] += (rnd2() - wv[c]) * 0.06));
            const ago = (ph - whole) / inc;
            splat(ex, RM, p, ago, 0.00011 * sr, a * nT * 0.4);
            splat(ex, RM, p, ago, nT * 0.2, a * nT * 0.4 * (0.35 + 0.65 * lo));
            if (ph >= 10) ph -= 10;
          }
          const w = p & RM;
          lp += (cb[(p - D) & 511] - lp) * 0.5;
          const y = ex[w] * (1 + 3.2 * tq3) - 0.42 * lp;
          ex[w] = 0;
          cb[p & 511] = y;
          pb += inc * rB;
          if (pb >= 1) pb -= 1;
          ps += inc * rs;
          if (ps >= 1) ps -= 1;
          const nz = rnd() * 2 - 1;
          tq1 += (nz - tq1) * cq;
          tq2 += (tq1 - tq2) * cq;
          tq3 += (tq2 - tq3) * cq;
          ta += (nz - ta) * 0.05;
          const th = TAU * ph;
          const q = 0.1 * ta * TEAR1;
          const va = Math.sin(th + q) + 0.2 * Math.sin(2 * th + 0.6);
          const vb = 0.8 * Math.sin(TAU * pb - q);
          gr += (va * vb - gr) * cg;
          // cúbica suave: intermodula sin plegar
          const v = cl((va + vb + 0.35 * Math.sin(TAU * ps)) * 0.42, -1, 1);
          const t = (v - 0.3 * v * v * v) * 2 * Math.max(0.2, 1 + 0.13 * ta * TEAR1);
          const s = 0.35 * y + 0.9 * bp(f5, y + 0.5 * t) + 1.1 * bp(f1, y) + 0.7 * bp(f2, y) + 0.9 * bp(f3, y) + tg * (t + 1.1 * gr) + (0.9 + 0.8 * hi) * bp(f4, y);
          hy = hc * (hy + s - hx);
          hx = s;
          out[i] = hy * 0.26;
          p = (p + 1) & 0x3fffffff;
        }
        if (!(Math.abs(hy) < 1e6)) {
          clear();
          out.fill(0);
        }
        return true;
      };
    }
    // probe: vueltas acústicas instantáneas (para pruebas)
    return { render, rivals: [rival(0), rival(1), rival(2)], probe: () => ({ ac: r2 * shK, d, lift: lift2, sw: sw2, wl, sN, sE, dev, whP, whF, whL, kS, oS }) };
  }

  // código que corre en el hilo de audio (se serializa junto con engineCore)
  function workletMain(core) {
    const k = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });
    const OWN = ['rpm', 'load', 'up', 'down', 'gear', 'speed', 'torque', 'acorde', 'monstruo', 'desgarro', 'grave', 'resorte', 'rebaje', 'transmision', 'organico', 'envolvente', 'thr', 'spin', 'eb', 'mesh', 'bump', 'kerb', 'off', 'side', 'piano', 'banquina', 'tick', 'phys', 'osc', 'shunt'];
    class EstelaMotor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          k('rpm', 3500, 0, 30000), k('load', 0, 0, 1), k('up', 0, 0, 1e6), k('down', 0, 0, 1e6),
          k('gear', 4, -1, 12), k('speed', 0, 0, 200), k('torque', 0, 0, 1),
          k('acorde', 1, 0, 2), k('monstruo', 1, 0, 2), k('desgarro', 1, 0, 2), k('grave', 1, 0, 2),
          k('resorte', 1, 0, 2), k('rebaje', 1, 0, 2), k('transmision', 1, 0, 2), k('organico', 1, 0, 2), k('envolvente', 1, 0, 2),
          k('thr', 0, 0, 1), k('spin', 0, 0, 1), k('eb', 0, 0, 1), k('mesh', 0, -1, 1), k('bump', 0, 0, 2),
          k('kerb', 0, 0, 1), k('off', 0, 0, 1), k('side', 0, -1, 1), k('piano', 1, 0, 2), k('banquina', 1, 0, 2), k('tick', 0, 0, 1e6), k('phys', 0, 0, 1), k('osc', 0, -1, 1), k('shunt', 0, -100, 100),
          k('rpm0', 8000, 0, 30000), k('rpm1', 8000, 0, 30000), k('rpm2', 8000, 0, 30000),
          k('on0', 0, 0, 1), k('on1', 0, 0, 1), k('on2', 0, 0, 1),
        ];
      }
      constructor(o) {
        super();
        this.c = core(sampleRate, o && o.processorOptions);
        this.P = {};
        for (let i = 0; i < OWN.length; i++) this.P[OWN[i]] = 0;
      }
      process(inputs, out, p) {
        const P = this.P;
        const o = out[0];
        for (let i = 0; i < OWN.length; i++) P[OWN[i]] = p[OWN[i]][0];
        this.c.render(P, o[0], o[1] || o[0], o[0].length);
        const r = this.c.rivals;
        r[0](p.rpm0[0], p.on0[0], out[1][0], out[1][0].length);
        r[1](p.rpm1[0], p.on1[0], out[2][0], out[2][0].length);
        r[2](p.rpm2[0], p.on2[0], out[3][0], out[3][0].length);
        return true;
      }
    }
    registerProcessor('estela-motor', EstelaMotor);
  }

  // ---------- respaldo sin worklet: ondas periódicas con el mismo carácter ----------
  // La fundamental es un ciclo de 4 tiempos (rpm/120 Hz): k=10 es el encendido.
  const RPM_ANCHORS = [3500, 6150, 10800, 19000]; // acústicas, a octavas parejas
  const HARMONICS = 120;
  function engineWave(ctx, anchor, load, phases) {
    const x = anchor / (RPM_ANCHORS.length - 1);
    const re = new Float32Array(HARMONICS + 1);
    const im = new Float32Array(HARMONICS + 1);
    const tilt = load ? 0.8 + 0.6 * x : 1.7;
    let power = 0;
    for (let k = 1; k <= HARMONICS; k++) {
      const order = k / 10; // relativo al encendido
      let a = Math.pow(Math.max(order, 0.35), -tilt);
      if (k % 10 !== 0) a *= (k % 5 === 0 ? 0.6 - 0.35 * x : 0.42 * Math.pow(1 - x, 1.5) + 0.03);
      re[k] = a * Math.cos(phases[k]);
      im[k] = a * Math.sin(phases[k]);
      power += (a * a) / 2;
    }
    const norm = 0.3 / Math.sqrt(power);
    for (let k = 1; k <= HARMONICS; k++) {
      re[k] *= norm;
      im[k] *= norm;
    }
    return ctx.createPeriodicWave(re, im, { disableNormalization: true });
  }

  function curve(fn) {
    const n = 2048;
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) c[i] = fn((i / (n - 1)) * 2 - 1);
    return c;
  }

  // ---------- grafo (sirve para AudioContext u OfflineAudioContext) ----------
  // Devuelve { update, setVolume, fade, mute, ready, info }. `ready` es una promesa: true = worklet, false = respaldo.
  // opts (pruebas): { noWorklet, deterministic, solo: 'engine' | 'rest', hrtf: false }
  function buildGraph(ctx, opts) {
    opts = opts || {};
    const rand = rng(20251225);

    function gain(v, dest) {
      const g = ctx.createGain();
      g.gain.value = v;
      if (dest) g.connect(dest);
      return g;
    }
    function filter(type, freq, q, dest, db) {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      if (db !== undefined) f.gain.value = db;
      if (dest) f.connect(dest);
      return f;
    }
    function osc(type, freq, dest) {
      const o = ctx.createOscillator();
      if (typeof type === 'string') o.type = type;
      else o.setPeriodicWave(type);
      o.frequency.value = freq;
      if (dest) o.connect(dest);
      o.start();
      return o;
    }
    function panner(dest) {
      if (!ctx.createStereoPanner) return { node: gain(1, dest), pan: null };
      const p = ctx.createStereoPanner();
      p.connect(dest);
      return { node: p, pan: p.pan };
    }

    // ruido blanco y marrón, en bucle
    const len = Math.floor(ctx.sampleRate * 4);
    const white = ctx.createBuffer(1, len, ctx.sampleRate);
    const brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const wd = white.getChannelData(0);
    const bd = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      wd[i] = rand() * 2 - 1;
      last = (last + 0.02 * wd[i]) / 1.02;
      bd[i] = last * 3.5;
    }
    // cerrar el bucle del marrón sin salto
    const drift = bd[len - 1] - bd[0];
    for (let i = 0; i < len; i++) bd[i] -= (drift * i) / (len - 1);
    function noise(buf, offset, dest) {
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      s.connect(dest);
      s.start(0, offset);
      return s;
    }

    // ----- salida: bus -> compresor -> volumen -> pausa -> tope suave -----
    const safety = ctx.createWaveShaper();
    safety.curve = curve((v) => {
      const a = Math.abs(v);
      return a < 0.45 ? v : Math.sign(v) * (0.45 + 0.22 * Math.tanh((a - 0.45) / 0.22)); // nunca pasa de −3.4 dBFS
    });
    safety.connect(ctx.destination);
    const pause = gain(1, safety);
    const volume = gain(0.49, pause);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -11;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.006;
    comp.release.value = 0.22;
    comp.connect(volume);
    const dull = filter('highshelf', 1700, 0.7, comp, 0); // en la banquina todo se apaga un poco
    const bus = gain(0.85, dull);
    const rest = gain(opts.solo === 'engine' ? 0 : 1, bus); // todo lo que no es motor propio

    // ----- espacio: reverb corto sintetizado + rebote de las paredes -----
    const revIn = gain(1, null);
    const revOut = gain(0.2, bus);
    {
      const n = Math.floor(ctx.sampleRate * 1.6);
      const ir = ctx.createBuffer(2, n, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        let lp = 0;
        let e = 0;
        for (let i = 0; i < n; i++) {
          const t = i / ctx.sampleRate;
          // cola difusa que se oscurece al decaer
          lp += ((rand() * 2 - 1) - lp) * (0.2 + 0.4 * Math.exp(-t / 0.25));
          d[i] = t < 0.012 ? 0 : lp * Math.exp(-t / 0.3) * Math.min(1, (t - 0.012) / 0.02) * Math.min(1, (1.6 - t) / 0.2);
        }
        // primeras reflexiones, distintas por lado
        for (let k = 0; k < 7; k++) {
          const at = 0.009 + 0.0085 * k + 0.006 * rand();
          const a = (rand() < 0.5 ? -1 : 1) * 1.6 * Math.exp(-at / 0.035);
          const at0 = Math.floor(at * ctx.sampleRate);
          for (let j = -6; j <= 6; j++) d[at0 + j] += a * 0.16 * (0.5 + 0.5 * Math.cos((Math.PI * j) / 7));
        }
        for (let i = 0; i < n; i++) e += d[i] * d[i];
        const g = 1 / Math.sqrt(e);
        for (let i = 0; i < n; i++) d[i] *= g;
      }
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = ir;
      conv.connect(revOut);
      revIn.connect(filter('highpass', 180, 0.5, conv));
    }
    // paredes: el motor vuelve desde cada lado, tarde y oscuro según la distancia; de una pared pasa a la otra
    const wallIn = filter('lowpass', 4200, 0.4, null);
    const walls = [];
    {
      const pre = filter('highpass', 150, 0.5, null);
      wallIn.connect(pre);
      for (let c = 0; c < 2; c++) {
        const d = ctx.createDelay(0.4);
        d.delayTime.value = 0.08;
        pre.connect(d);
        const tone = filter('lowpass', 1500, 0.4, null);
        d.connect(tone);
        const g = gain(0, null);
        tone.connect(g);
        // al oído de ese lado llega directo; al otro, un poco más tarde y sin agudos
        const m = ctx.createChannelMerger(2);
        g.connect(m, 0, c);
        const far = ctx.createDelay(0.01);
        far.delayTime.value = 0.00062;
        g.connect(far);
        const sh = filter('lowpass', 900, 0.5, null); // sombra de la cabeza
        const sg = gain(0.42, null);
        far.connect(sh);
        sh.connect(sg);
        sg.connect(m, 0, 1 - c);
        m.connect(bus);
        walls.push({ d, tone, g, x: gain(0, null) });
      }
      walls[0].tone.connect(walls[0].x);
      walls[0].x.connect(walls[1].d);
      walls[1].tone.connect(walls[1].x);
      walls[1].x.connect(walls[0].d);
    }

    // ----- motor propio: fuente (worklet o respaldo) -> graves -> nivel -> bus y espacio -----
    const engOut = gain(0, bus);
    engOut.connect(revIn);
    engOut.connect(wallIn);
    const warm = filter('lowshelf', 170, 0.7, engOut, 0);
    // caño: respuesta de muchos modos; los armónicos la barren y el color no se queda quieto. Distinta por lado.
    const engIn = gain(1, null);
    engIn.connect(gain(0.72, warm));
    {
      const n = Math.floor(ctx.sampleRate * 0.13);
      const ir = ctx.createBuffer(2, n, ctx.sampleRate);
      const NM = 44;
      const modes = [];
      for (let m = 0; m < NM; m++) {
        const f = 110 * Math.pow(32, (m + 0.7 * rand()) / NM);
        const tau = 0.007 + 0.012 * Math.pow(200 / (f + 100), 0.6) * (0.6 + 0.8 * rand());
        const side = 0.75 * clamp((f - 350) / 900, 0, 1); // abajo los dos lados son el mismo caño; arriba, no
        // energía pareja por ancho de banda, no por modo: que no infle los graves
        const a = Math.sqrt(f / 300 / tau);
        const com = (0.5 + rand()) * (rand() < 0.5 ? -1 : 1);
        modes.push({ f, tau, a, com, l: 2 * rand() - 1, r: 2 * rand() - 1, side });
      }
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        let e = 0;
        for (let m = 0; m < NM; m++) {
          const q = modes[m];
          const w = (2 * Math.PI * q.f * (1 + (c ? 0.012 : 0) * q.side)) / ctx.sampleRate;
          const k = Math.exp(-1 / (q.tau * ctx.sampleRate));
          let env = q.a * ((1 - q.side) * q.com + 1.4 * q.side * (c ? q.r : q.l));
          for (let i = 0; i < n; i++) {
            d[i] += env * Math.sin(w * i);
            env *= k;
          }
        }
        for (let i = 0; i < n; i++) {
          d[i] *= Math.min(1, (n - i) / (0.02 * ctx.sampleRate));
          e += d[i] * d[i];
        }
        const g = Math.sqrt(3400 / (ctx.sampleRate / 2) / e); // ganancia media 1 en la banda de los modos
        for (let i = 0; i < n; i++) d[i] *= g;
      }
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = ir;
      engIn.connect(conv);
      conv.connect(filter('highpass', 330, 0.6, gain(0.68, warm))); // los graves van derecho, firmes
    }

    // ----- rivales: fuente -> aire (más lejos, más oscuro) -> nivel -> lugar alrededor de la cabeza -> bus y espacio -----
    const rivals = [];
    const wantH = num(TUNE.hrtf, 1) > 0 && ctx.createPanner && opts.hrtf !== false;
    for (let i = 0; i < 3; i++) {
      let p;
      if (ctx.createPanner) {
        p = ctx.createPanner();
        p.panningModel = wantH ? 'HRTF' : 'equalpower';
        p.distanceModel = 'linear';
        p.rolloffFactor = 0; // la distancia la manejamos nosotros
        p.connect(rest);
      } else p = gain(1, rest);
      const g = gain(0, p);
      g.connect(revIn);
      g.connect(gain(0.3, wallIn));
      const f = filter('lowpass', 900, 0.5, g);
      rivals.push({ in: f, f, g, p, x: 0, z: 1, d: 1e9, rpm: 0, cl: 0, on: false, wait: 0 });
    }
    // si el hilo de audio va justo (donde el navegador lo informa), se pasa a paneo simple
    if (wantH && ctx.renderCapacity && ctx.renderCapacity.start) {
      try {
        ctx.renderCapacity.addEventListener('update', (e) => {
          if (e.averageLoad > 0.75) {
            for (let i = 0; i < 3; i++) rivals[i].p.panningModel = 'equalpower';
            ctx.renderCapacity.stop();
            info.quality = 'simple';
          }
        });
        ctx.renderCapacity.start({ updateInterval: 2 });
      } catch (e) { /* no disponible */ }
    }

    // fuente del motor: `src` se define cuando se sabe si hay worklet
    let src = null; // { set(rpm, load, cut…) }
    const info = { mode: 'loading', error: null };

    function useWorklet() {
      const node = new AudioWorkletNode(ctx, 'estela-motor', {
        numberOfInputs: 0, numberOfOutputs: 4, outputChannelCount: [2, 1, 1, 1],
        processorOptions: { deterministic: !!opts.deterministic },
      });
      node.connect(engIn, 0);
      for (let i = 0; i < 3; i++) node.connect(rivals[i].in, i + 1);
      const P = {};
      node.parameters.forEach((v, k) => { P[k] = v; });
      const rp = [P.rpm0, P.rpm1, P.rpm2];
      const on = [P.on0, P.on1, P.on2];
      let ups = 0;
      let tick = 0;
      let downs = 0;
      // el worklet suaviza adentro: acá van escalones
      src = {
        // base: vueltas sin el vaivén (acústicas); osc: vaivén (fracción de rpm); el worklet interpola entre cuadros
        engine(rpm, load, t, base, osc, shunt, phys, thr, spin, eb) {
          P.eb.setValueAtTime(eb, t);
          P.thr.setValueAtTime(thr, t);
          P.spin.setValueAtTime(spin, t);
          P.rpm.setValueAtTime(base, t);
          P.osc.setValueAtTime(osc, t);
          P.shunt.setValueAtTime(shunt, t);
          P.phys.setValueAtTime(phys ? 1 : 0, t);
          tick = (tick + 1) % 1e6;
          P.tick.setValueAtTime(tick, t);
          P.load.setValueAtTime(load, t);
          for (let i = 0; i < KNOBS.length; i++) P[KNOBS[i]].setValueAtTime(clamp(num(TUNE[KNOBS[i]], 1), 0, 2), t);
        },
        floor(kerb, off, side, t) { // qué pisan las ruedas, y de qué lado (−1 izquierda, +1 derecha)
          P.kerb.setValueAtTime(kerb, t);
          P.off.setValueAtTime(off, t);
          P.side.setValueAtTime(side, t);
        },
        car(gear, speed, torque, t, mesh, bump) {
          P.mesh.setValueAtTime(mesh, t);
          P.bump.setValueAtTime(bump, t);
          P.gear.setValueAtTime(gear, t);
          P.speed.setValueAtTime(speed, t);
          P.torque.setValueAtTime(torque, t);
        },
        shift(t) { P.up.setValueAtTime(++ups, t); }, // subió: resorte
        down(t) { P.down.setValueAtTime(++downs, t); }, // bajó: oleada
        rival(i, rpm, v, t) {
          if (rpm > 0) rp[i].setValueAtTime(rpm, t);
          on[i].setValueAtTime(v, t);
        },
      };
      node.onprocessorerror = () => { // si el hilo de audio falla, seguimos con el respaldo
        try { node.disconnect(); } catch (e) { /* ya estaba suelto */ }
        info.error = 'processorerror';
        useFallback();
      };
      info.mode = 'worklet';
    }

    function useFallback() {
      const cut = gain(1, engIn);
      const f5 = filter('lowpass', 5200, 0.5, cut);
      const f4 = filter('peaking', 3050, 2.4, f5, 5);
      const f3 = filter('peaking', 1330, 2.2, f4, 5);
      const f2 = filter('peaking', 560, 1.6, f3, 4);
      const f1 = filter('peaking', 200, 1, f2, 5);
      // desgarro: ruido de 60–500 Hz modulando el nivel
      const torn = gain(1, f1);
      const tornG = gain(1.2, torn.gain);
      noise(white, 1.9, filter('bandpass', 180, 0.5, tornG));
      const lvl = gain(0.1, torn);
      const shaper = ctx.createWaveShaper();
      shaper.curve = curve((v) => (Math.tanh(1.8 * v + 0.2) - Math.tanh(0.2)) / Math.tanh(1.8));
      shaper.oversample = '2x';
      shaper.connect(lvl);
      const drive = gain(0.6, shaper);
      const freq = ctx.createConstantSource();
      freq.offset.value = AC_LO / 120;
      freq.start();
      const phases = new Float32Array(HARMONICS + 1);
      for (let k = 0; k <= HARMONICS; k++) phases[k] = rand() * Math.PI * 2;
      const onG = [];
      const offG = [];
      for (let i = 0; i < RPM_ANCHORS.length; i++) {
        for (let load = 0; load < 2; load++) {
          const g = gain(0, drive);
          freq.connect(osc(engineWave(ctx, i, load, phases), 0, g).frequency);
          (load ? onG : offG).push(g);
        }
      }
      const rough = gain(0, f3);
      noise(white, 0.2, filter('bandpass', 1100, 0.8, rough));
      const wave = engineWave(ctx, 2, 1, phases);
      const ro = [];
      for (let i = 0; i < 3; i++) {
        const a = filter('peaking', 1160, 2, gain(0.6, rivals[i].in), 7);
        ro.push(osc(wave, 60 + i, a));
        const b = osc(wave, 0, gain(0.6, a)); // la compañera, a tercera menor
        ro[i].compan = b;
      }
      // el acorde: tercera menor y un satélite que raspa, a la misma saturación
      const ratB = gain(11, null);
      const ratS = gain(10.35, null);
      freq.connect(ratB);
      freq.connect(ratS);
      const voiceB = gain(0.2, drive);
      const voiceS = gain(0.09, drive);
      ratB.connect(osc('sine', 0, voiceB).frequency);
      ratS.connect(osc('sine', 0, voiceS).frequency);
      const ratC = gain(5, null); // medio orden: el pecho
      freq.connect(ratC);
      const voiceC = gain(0.1, drive);
      ratC.connect(osc('sawtooth', 0, voiceC).frequency);
      // rugido grave permanente
      const roarG = gain(0, cut);
      noise(brown, 0.7, filter('lowpass', 420, 0.6, roarG));
      // transmisión: dos dientes que siguen la velocidad
      const trF = filter('lowpass', 5000, 0.5, engIn);
      const tr1G = gain(0, trF);
      const tr2G = gain(0, trF);
      const tr1 = osc('triangle', 0, tr1G);
      const tr2 = osc('triangle', 0, tr2G);
      const kerbG = gain(0, filter('lowpass', 260, 0.7, engIn));
      const kerbO = osc('sawtooth', 0, kerbG);
      const offFG = gain(0, filter('lowpass', 170, 0.7, engIn));
      const offO = osc('sawtooth', 41, offFG);
      let spd = 0;
      let gearF = 4;
      let d = 0; // resorte de las vueltas, como en el worklet pero a ritmo de cuadro
      let dv = 0;
      let w = 25;
      let tau = 0.3;
      let lift = 0;
      let liftU = 0;
      let swell = 0;
      let last = -1;
      src = {
        floor(kerb, off, side, t) {
          set(kerbO.frequency, spd / 0.6, t, 0.03);
          set(kerbG.gain, 0.22 * kerb * clamp(num(TUNE.piano, 1), 0, 1.6) * smooth(1.5, 8, spd), t, 0.06);
          set(offO.frequency, 34 + 0.35 * spd + 6 * (rand() - 0.5), t, 0.05);
          set(offFG.gain, 0.2 * off * clamp(num(TUNE.banquina, 1), 0, 1.6) * smooth(1.5, 16, spd), t, 0.12);
        },
        car(gear, speed, torque, t) {
          spd = speed;
          gearF = Math.max(1, Math.abs(gear));
          const g = 0.075 * clamp(num(TUNE.transmision, 1), 0, 2) * smooth(6, 80, speed) * (0.35 + 0.65 * torque);
          set(tr1.frequency, speed * 13.1, t, 0.03);
          set(tr2.frequency, speed * (36.5 - 2.4 * gearF), t, 0.09);
          set(tr1G.gain, g, t, 0.05);
          set(tr2G.gain, gear === 0 ? 0 : 0.8 * g, t, 0.05);
        },
        engine(rpm, load, t, base, osc, shunt, phys, thr, spin, eb) {
          const dt = last < 0 ? 0 : clamp(t - last, 0, 0.1);
          last = t;
          if (phys) d = dv = 0; // el vaivén ya viene en las rpm
          else for (let k = 0; k < 8; k++) {
            dv += ((-w * w * d - (2 / tau) * dv) * dt) / 8;
            d += (dv * dt) / 8;
          }
          liftU *= Math.exp(-dt / 0.7);
          lift += (liftU - lift) * (1 - Math.exp(-dt / 0.14));
          swell += (Math.min(1, liftU * 9) - swell) * (1 - Math.exp(-dt / 0.14));
          rpm *= 1 + clamp(2 * (clamp(d, -0.12, 0.12) + lift), -0.3, 0.45);
          const duck = 1 - 0.45 * swell; // en la oleada manda el rugido
          set(freq.offset, rpm / 120, t, 0.018);
          let i = 0;
          while (i < RPM_ANCHORS.length - 2 && rpm > RPM_ANCHORS[i + 1]) i++;
          const u = clamp((rpm - RPM_ANCHORS[i]) / (RPM_ANCHORS[i + 1] - RPM_ANCHORS[i]), 0, 1);
          for (let j = 0; j < RPM_ANCHORS.length; j++) {
            const mix = j === i ? 1 - u : j === i + 1 ? u : 0;
            set(onG[j].gain, mix * load * duck, t, 0.04);
            set(offG[j].gain, mix * (1 - load) * duck, t, 0.04);
          }
          set(drive.gain, 0.5 + 0.5 * load, t, 0.025);
          const x = clamp(Math.log(rpm / AC_LO) / AC_OCT, 0, 1);
          set(lvl.gain, (0.1 + 0.05 * x + (0.03 + 0.13 * x * x) * Math.max(load, 0.75 * eb)) * (1 + 0.3 * swell) * clamp(1 + 0.035 * shunt * num(TUNE.resorte, 1), 0.7, 1.3), t, 0.03);
          const ac = clamp(num(TUNE.acorde, 1), 0, 2);
          set(ratB.gain, 11 + 0.9 * x * load + 0.12 * (rand() - 0.5), t, 0.3);
          set(ratS.gain, 10.35 + 0.2 * (rand() - 0.5), t, 0.3);
          set(voiceB.gain, duck * (0.12 + 0.08 * x) * ac * (0.35 + 0.65 * load), t, 0.02);
          set(voiceS.gain, duck * 0.1 * ac * (0.35 + 0.65 * load), t, 0.02);
          set(roarG.gain, clamp(num(TUNE.grave, 1), 0, 2) * (0.1 + 0.05 * load), t, 0.05);
          set(voiceC.gain, clamp(num(TUNE.grave, 1), 0, 2) * (0.1 + 0.05 * load + 0.1 * swell), t, 0.05);
          set(tornG.gain, 0.25 * clamp(num(TUNE.desgarro, 1), 0, 2), t, 0.05);
          set(f5.frequency, 1500 + 7000 * load + 1500 * eb * (1 - load), t, 0.05);
          set(rough.gain, 0.008 * load, t, 0.025);
        },
        shift(t) {
          const a = clamp(num(TUNE.resorte, 1), 0, 2) * (0.1 - 0.007 * gearF) * (0.4 + 0.8 * rand());
          w = 2 * Math.PI * (3.4 + 0.2 * gearF + 0.7 * rand());
          tau = 0.25 + 0.17 * rand();
          dv -= a * w * 1.3;
        },
        down(t) {
          liftU = Math.min(0.2, liftU + 0.11 * clamp(0.35 + 0.65 * num(TUNE.rebaje, 1), 0, 1.4));
        },
        rival(i, rpm, v, t) {
          if (!(rpm > 0)) return;
          set(ro[i].frequency, rpm / 120, t, 0.03);
          set(ro[i].compan.frequency, (rpm / 120) * 1.185, t, 0.03);
        },
      };
      info.mode = 'fallback';
    }

    let ready;
    if (!opts.noWorklet && ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      ready = new Promise((resolve) => {
        const fail = (e) => {
          info.error = String((e && e.message) || e);
          useFallback();
          resolve(false);
        };
        try {
          const code = opts.badWorklet ? 'throw new Error("prueba")' : '(' + workletMain + ')(' + engineCore + ');';
          const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
          ctx.audioWorklet.addModule(url).then(() => {
            URL.revokeObjectURL(url);
            useWorklet();
            resolve(true);
          }).catch(fail);
        } catch (e) {
          fail(e);
        }
      });
    } else {
      useFallback();
      ready = Promise.resolve(false);
    }

    // ----- viento -----
    // dos vientos sin relación entre sí, uno por oído, con algo de cruce: envuelve el casco en vez de venir de un punto
    const wind = [];
    for (let c = 0; c < 2; c++) {
      const g = gain(0, null);
      const m = ctx.createChannelMerger(2);
      g.connect(m, 0, c);
      const cross = gain(0.35, null);
      g.connect(cross);
      cross.connect(m, 0, 1 - c);
      m.connect(rest);
      const lp2 = filter('lowpass', 420, 0.5, g);
      const lp = filter('lowpass', 300, 0.5, lp2);
      noise(white, c ? 2.3 : 0.9, filter('highpass', 90, 0.5, lp));
      wind.push({ g, lp, lp2 });
    }
    const buffetG = gain(0, rest);
    noise(brown, 2.7, filter('lowpass', 220, 0.6, buffetG));

    // ----- rodadura: rugido grave de las gomas contra el piso -----
    const roadG = gain(0, rest);
    noise(brown, 3.3, filter('lowpass', 150, 0.6, roadG));
    { // la textura de arriba, ancha y distinta por lado
      const m = ctx.createChannelMerger(2);
      m.connect(roadG);
      for (let c = 0; c < 2; c++) {
        const b = filter('bandpass', 240, 0.8, null);
        noise(brown, c ? 1.2 : 2.9, b);
        const g = gain(0.7, null);
        b.connect(g);
        g.connect(m, 0, c);
      }
    }

    // ----- gomas -----
    // tren delantero y trasero por separado; cada uno se corre hacia el lado que carga
    const front = panner(rest);
    const rear = panner(rest);
    const tyreG = gain(0, front.node);
    const tyreR = gain(0, rear.node);
    const tyreLP = filter('lowpass', 1700, 0.5, tyreG);
    const tyreRLP = filter('lowpass', 1150, 0.5, tyreR);
    const tyre1 = filter('bandpass', 820, 16, gain(2.9, tyreLP));
    const tyre2 = filter('bandpass', 1270, 20, gain(1.9, tyreLP));
    const tyre3 = filter('bandpass', 690, 16, gain(3.2, tyreRLP));
    const tyre4 = filter('bandpass', 1060, 20, gain(2, tyreRLP));
    const scrubF = filter('bandpass', 330, 1.6, gain(0.3, tyreLP));
    noise(white, 1.7, tyre1);
    noise(white, 3.1, tyre2);
    noise(white, 0.5, scrubF);
    noise(white, 2.6, tyre3);
    noise(white, 1.1, tyre4);
    // un leve vaivén de tono para que el chirrido no suene a silbato
    const wob = gain(1, null);
    noise(brown, 3.6, filter('lowpass', 14, 0.5, wob));
    wob.connect(gain(90, tyre1.frequency));
    wob.connect(gain(130, tyre2.frequency));
    wob.connect(gain(-80, tyre3.frequency));
    wob.connect(gain(-110, tyre4.frequency));

    // ----- fuera de pista -----
    const offG1 = gain(0, rest);
    noise(brown, 0.4, filter('lowpass', 140, 0.7, offG1));
    const offG2 = gain(0, rest);
    noise(brown, 2.0, filter('bandpass', 380, 0.9, offG2));

    // ----- golpes (envolventes sobre fuentes permanentes) -----
    const thudG = gain(0, rest);
    const thud = osc('sine', 62, thudG);
    const crunchG = gain(0, rest);
    noise(brown, 1.1, filter('lowpass', 420, 0.6, crunchG));

    let loadSm = 0;
    let rpmPrev = 4000;
    let shiftRpm = 0; // rpm antes del cambio, mientras se averigua si fue rebaje
    let gearPrev = null;
    let work = 0; // fuerza del motor contra el auto, suavizada
    let spinS = 0;
    let ebS = 0; // esfuerzo de retención
    let justDown = 0; // recién rebajado: el motor recibe el tirón
    // del auto que haya: freno del aire (1/m) y potencia por kilo que alcanza para su velocidad punta
    const CAR = NG.CAR || {};
    const kDrag = num((0.5 * CAR.rho * CAR.cdA) / CAR.mass, 0.00098);
    const vTop = num(CAR.gearTopSpeed && CAR.gearTopSpeed[CAR.gearTopSpeed.length - 1], 102);
    const pMass = clamp(0.73 * kDrag * vTop * vTop * vTop, 500, 1600);
    let gust = 0;
    let gust2 = 0;
    let shiftAge = 1;

    function set(param, v, t, tc) {
      param.setTargetAtTime(v, t, tc);
    }
    function hit(param, peak, t, hold, decay) { // entra en ~60 ms y se va despacio: un empujón, no un golpe
      param.cancelScheduledValues(t);
      param.setTargetAtTime(peak, t, 0.025);
      param.setTargetAtTime(0, t + hold, decay);
    }

    const got = [null, null, null]; // rival asignado a cada voz en este frame
    const taken = [false, false, false];
    function updateRivals(others, dt, t) {
      // Los rivales llegan ordenados por cercanía, sin identidad: cada voz sigue al que mejor continúa lo que
      // venía sonando, para que dos autos que se cruzan no se intercambien el tono.
      const n = others ? Math.min(3, others.length | 0) : 0;
      got[0] = got[1] = got[2] = null;
      taken[0] = taken[1] = taken[2] = false;
      for (let pass = 0; pass < 3; pass++) {
        let bi = -1;
        let bv = -1;
        let best = 14; // costo máximo para considerarlo el mismo auto
        for (let i = 0; i < n; i++) {
          const o = others[i];
          if (taken[i] || !o || !(o.dist < 120)) continue;
          for (let v = 0; v < 3; v++) {
            if (got[v] || !rivals[v].on) continue;
            const c = Math.abs(o.dist - rivals[v].d) + Math.abs(num(o.rpm, 8000) - rivals[v].rpm) / 400;
            if (c < best) { best = c; bi = i; bv = v; }
          }
        }
        if (bi < 0) break;
        taken[bi] = true;
        got[bv] = others[bi];
      }
      for (let i = 0; i < n; i++) {
        const o = others[i];
        if (taken[i] || !o || !(o.dist < 120)) continue;
        for (let v = 0; v < 3; v++) {
          if (got[v] || rivals[v].on || rivals[v].wait > 0) continue;
          got[v] = o;
          rivals[v].on = true;
          rivals[v].cl = clamp(num(o.closing, 0), -120, 120);
          break;
        }
      }
      for (let v = 0; v < 3; v++) {
        const r = rivals[v];
        const o = got[v];
        if (!o) {
          if (r.on) { r.on = false; r.wait = 0.25; }
          set(r.g.gain, 0, t, 0.05);
          if (r.wait > 0) {
            r.wait -= dt;
            if (r.wait <= 0 && src) src.rival(v, 0, 0, t);
          }
          continue;
        }
        r.wait = 0;
        r.d = Math.max(0, o.dist);
        r.rpm = clamp(num(o.rpm, 8000), 2500, 13000);
        r.cl += (clamp(num(o.closing, 0), -120, 120) - r.cl) * (1 - Math.exp(-dt / 0.06));
        const dop = clamp(343 / (343 - r.cl), 0.74, 1.4);
        if (src) src.rival(v, acoustic(r.rpm, 12500) * dop, 1, t); // el doppler va sobre el tono, no sobre las rpm
        set(r.f.frequency, 900 + 9000 / (1 + r.d / 14), t, 0.06);
        set(r.g.gain, (2.8 / (1 + r.d / 5)) * (1 - smooth(80, 120, r.d)), t, 0.05);
        if (r.p.positionX) {
          // en el marco del piloto: x derecha, z adelante. Sin dx/dz, se arma con pan (adelante)
          const pan = clamp(num(o.pan, 0), -1, 1);
          const dx = num(o.dx, pan * (r.d + 6));
          const dz = num(o.dz, Math.sqrt(Math.max(1, r.d * r.d - dx * dx)));
          const k = 1 / Math.max(2.5, Math.hypot(dx, dz));
          const wide = clamp(num(TUNE.envolvente, 1), 0, 1.5);
          set(r.p.positionX, dx * k * Math.min(1, wide), t, 0.03);
          set(r.p.positionY, 0.12, t, 0.03);
          set(r.p.positionZ, -dz * k, t, 0.03);
        }
      }
    }

    function update(a, dt, t) {
      dt = clamp(num(dt, 1 / 60), 0, 0.1);
      const rpmMax = Math.max(6000, num(a.rpmMax, 12500));
      const rpm = clamp(num(a.rpm, 4000), 2500, rpmMax + 300);
      const thr = clamp(num(a.throttle, 0), 0, 1);
      const v = clamp(Math.abs(num(a.speed, 0)), 0, 130);
      const slip = clamp(num(a.slip, 0), 0, 1);
      const impact = clamp(num(a.impact, 0), 0, 1);
      const x = clamp((rpm - 4000) / (rpmMax - 4000), 0, 1);
      const space = clamp(num(TUNE.space, 1), 0, 2);

      // cambio. Si no viene la marcha, las vueltas dicen para qué lado fue: al subir caen >8 % en el primer frame;
      // al rebajar frenando fuerte suben apenas 4–6 % (o nada, si ya está en ralentí).
      shiftAge += dt;
      const known = Number.isFinite(a.gear);
      const gear = known ? clamp(Math.round(a.gear), -1, 12) : 4;
      if (a.shift && known && gearPrev !== null) {
        const dg = gear - gearPrev; // saltos de varias marchas: es un reinicio, no un cambio
        if (src && dg === 1) src.shift(t);
        else if (dg === -1) {
          justDown = 1;
          if (src) src.down(t);
        }
      } else if (a.shift && !known) {
        shiftRpm = rpmPrev;
        shiftAge = 0;
      }
      gearPrev = known ? gear : null;
      if (shiftRpm > 0) {
        if (rpm > shiftRpm * 1.012 || (shiftAge > 0.02 && thr < 0.3 && rpm > shiftRpm * 0.96)) {
          if (src) src.down(t);
          justDown = 1;
          shiftRpm = 0;
        } else if (rpm <= shiftRpm * 0.96) {
          if (src) src.shift(t);
          shiftRpm = 0;
        } else if (shiftAge > 0.15) shiftRpm = 0;
      }
      rpmPrev = rpm;

      loadSm += (thr - loadSm) * (1 - Math.exp(-dt / 0.016));

      // sacudón de la transmisión: si viene de la física, las vueltas que se oyen son esas
      const phys = Number.isFinite(a.shunt) && Number.isFinite(a.shuntRpm);
      const shunt = phys ? clamp(a.shunt, -12, 12) : 0;
      const base = phys ? clamp(rpm - clamp(a.shuntRpm, -2500, 2500), 2500, rpmMax + 300) : rpm;
      const osc = phys ? clamp(rpm / base - 1, -0.2, 0.2) : 0;

      // motor y transmisión (torque: cuánto trabajan los dientes, traccionando o reteniendo; en neutro casi nada)
      const ax = clamp(num(a.ax, thr > 0.2 ? 10 : -6) - shunt, -60, 40); // sin el vaivén
      const torque = clamp(Math.max(thr * (0.6 + 0.4 * clamp(ax / 12, 0, 1)), (1 - thr) * clamp((-ax - 1) / 22, 0, 0.85)), 0, 1);
      // Fuerza real contra el auto. Se compara lo que acelera (más lo que se come el aire) con lo que este motor podría
      // dar a esta velocidad; lo que se va en patinar no cuenta, y en neutro no hay contra qué empujar.
      const spin = clamp(num(a.spinR, 0), 0, 1);
      let pull = 1;
      if (Number.isFinite(a.ax)) {
        pull = clamp((ax + kDrag * v * v + 0.4) / Math.min(12, pMass / Math.max(v, 1)), 0, 1);
        pull = Math.max(pull, smooth(60, 95, v)); // a fondo y a esa velocidad empuja contra el aire: carga plena aunque ya no acelere
      }
      const want = gear === 0 ? 0 : smooth(0, 0.85, loadSm) * (1 - 0.9 * smooth(0.05, 0.6, spin)) * (0.2 + 0.8 * smooth(0.05, 0.8, pull));
      work += (want - work) * (1 - Math.exp(-dt / (want > work ? 0.09 : 0.11)));
      spinS += (spin - spinS) * (1 - Math.exp(-dt / 0.08));
      // Retención: con marcha puesta y gas cerrado, las ruedas arrastran al motor contra su compresión. Crece con las
      // vueltas, con lo que frena el auto y justo después de un rebaje; si las traseras se bloquean, ya no lo arrastran.
      justDown *= Math.exp(-dt / 0.7);
      const dec = clamp((-ax - kDrag * v * v) / 14, 0, 1);
      const ebT = gear === 0 || v < 2 ? 0 : (1 - smooth(0.04, 0.4, thr)) * smooth(4300, 10300, rpm)
        * Math.min(1, 0.8 + 0.12 * dec + 0.25 * justDown) * (1 - 0.8 * clamp(num(a.lockR, 0), 0, 1));
      ebS += (ebT - ebS) * (1 - Math.exp(-dt / (ebT > ebS ? 0.05 : 0.16)));
      // qué cara del diente apoya, y cuánto sacude el piso
      const mesh = gear === 0 ? 0 : clamp(work * 1.4 - Math.max(ebT, 0.4 * (1 - smooth(0.04, 0.3, thr))) * 1.4, -1, 1);
      const bump = clamp(Math.abs(num(a.bump, 0)) / 8, 0, 1.5);
      if (src) {
        src.car(gear, v, torque * (1 - 0.8 * spinS), t, mesh, bump);
        const wl_ = num(a.wallL, 14);
        const wr_ = num(a.wallR, 14);
        src.floor(clamp(num(a.kerb, 0), 0, 1), a.offTrack ? 1 : 0, clamp((wl_ - wr_) / 3, -1, 1), t);
        src.engine(acoustic(rpm, rpmMax), work, t, acoustic(base, rpmMax), osc, shunt, phys, smooth(0, 0.85, loadSm), spinS, ebS);
      }
      set(engOut.gain, opts.solo === 'rest' ? 0 : 1, t, 0.04);
      set(warm.gain, 2 * (1 - x), t, 0.05);
      // el lugar: qué tan cerca está cada pared, si es un rulo o está abierto
      const env = clamp(num(TUNE.envolvente, 1), 0, 1.5);
      const loop = smooth(0.003, 0.013, num(a.kapV, 0));
      const dl = clamp(num(a.wallL, 14), 1.5, 40);
      const dr = clamp(num(a.wallR, 14), 1.5, 40);
      const near = clamp(2.5 / dl + 2.5 / dr - 0.36, 0, 1); // 0 en el medio de la pista, ~0.6 pegado a una pared
      set(revOut.gain, (0.14 + 0.07 * x * x) * (1 + 1.1 * loop + 0.5 * near) * space * (0.4 + 0.6 * env), t, 0.15);
      for (let c = 0; c < 2; c++) {
        const d = c ? dr : dl;
        const w = walls[c];
        set(w.d.delayTime, (2 * d) / 343 + (c ? 0.0009 : 0), t, 0.12);
        set(w.tone.frequency, 900 + 5200 / (1 + d / 5), t, 0.1);
        set(w.g.gain, (2.2 * space * env) / (1 + d / 2.6), t, 0.08);
        set(w.x.gain, Math.min(0.5, 0.14 + 0.3 * loop + 0.2 * near), t, 0.15);
      }

      // viento (nivel ∝ v²): oscuro y atrás; nunca tiene que sonar a siseo
      const vw = Math.min(v, 92) + 0.35 * Math.max(0, v - 92); // más allá de 330 km/h casi no crece: que no tape ni sisee
      const w2 = (vw / 97) * (vw / 97);
      gust += (2 * rand() - 1 - gust) * (1 - Math.exp(-dt / 0.7)); // ráfagas lentas, sin compás
      gust2 += (2 * rand() - 1 - gust2) * (1 - Math.exp(-dt / 1.1));
      const ay = clamp(num(a.ay, 0), -45, 45);
      for (let c = 0; c < 2; c++) {
        const side = 1 + (c ? 1 : -1) * 0.008 * ay; // en curva pega más de un lado
        const gu = 1 + 1.6 * (c ? gust : gust2);
        set(wind[c].g.gain, 0.17 * w2 * side * clamp(gu, 0.5, 1.6), t, 0.15);
        set(wind[c].lp.frequency, 180 + 3.2 * Math.min(v, 90), t, 0.1);
        set(wind[c].lp2.frequency, (220 + 3.2 * Math.min(v, 90)) * clamp(gu, 0.7, 1.35), t, 0.15);
      }
      set(buffetG.gain, 0.2 * w2, t, 0.08);
      set(roadG.gain, 0.22 * Math.pow(vw / 97, 1.2), t, 0.08);

      // gomas: información, así que cuando chillan el motor cede un poco
      const s = smooth(0.03, 1, slip) * smooth(1, 10, v);
      const lk = Number.isFinite(a.lockF) ? clamp(a.lockF, 0, 1) : 0.5;
      const sq = 0.75 * Math.pow(s, 1.1);
      set(tyreG.gain, sq * (0.45 + 0.55 * lk), t, 0.05);
      set(tyreR.gain, sq * (0.75 - 0.5 * lk), t, 0.05);
      const lean = clamp(-ay / 20, -0.75, 0.75) * Math.min(1, env); // girando a la derecha cargan las de la izquierda
      if (front.pan) set(front.pan, lean, t, 0.08);
      if (rear.pan) set(rear.pan, lean, t, 0.08);
      set(tyre3.frequency, 720 - 130 * slip, t, 0.06);
      set(tyre4.frequency, 1110 - 190 * slip, t, 0.06);
      set(tyre1.frequency, 860 - 150 * slip, t, 0.06);
      set(tyre2.frequency, 1340 - 230 * slip, t, 0.06);

      // fuera de pista
      const off = a.offTrack ? smooth(0, 35, v) : 0;
      const bq = clamp(num(TUNE.banquina, 1), 0, 1.6);
      set(offG1.gain, 0.4 * off * bq, t, 0.12);
      set(offG2.gain, 0.05 * off * bq, t, 0.12);
      set(dull.gain, -7 * off * Math.min(1, bq), t, 0.12);

      if (impact > 0.02) {
        thud.frequency.setTargetAtTime(52, t, 0.005);
        hit(thudG.gain, 0.07 + 0.16 * impact, t, 0.09, 0.16);
        hit(crunchG.gain, 0.09 + 0.28 * impact, t, 0.08, 0.14);
      }

      updateRivals(a.others, dt, t);
    }

    return {
      update,
      ready,
      info,
      // curva perceptual
      setVolume(v, t) {
        v = clamp(num(v, 0.7), 0, 1);
        set(volume.gain, v * v, t, 0.03);
      },
      // fundido lineal: llega a 0 (o a 1) en 70 ms
      fade(to, t) {
        const g = pause.gain;
        const now = g.value;
        g.cancelScheduledValues(t);
        g.setValueAtTime(now, t);
        g.linearRampToValueAtTime(to, t + 0.07);
      },
      mute() {
        pause.gain.value = 0;
      },
    };
  }

  // ---------- API pública ----------
  NG.createAudio = function createAudio() {
    let ctx = null;
    let graph = null;
    let paused = false;
    let vol = 0.7;
    let timer = 0;

    function wake() {
      const p = ctx.resume();
      if (p && p.catch) p.catch(() => {});
    }
    function sleepLater() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (paused && ctx) ctx.suspend().catch(() => {});
      }, 160);
    }

    return {
      resume() {
        if (!ctx) {
          const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
          if (!AC) return;
          ctx = new AC({ latencyHint: 'interactive' });
          graph = buildGraph(ctx);
          graph.mute();
          graph.setVolume(vol, ctx.currentTime);
        }
        clearTimeout(timer);
        wake();
        if (paused) sleepLater();
        else graph.fade(1, ctx.currentTime);
      },
      setVolume(v) {
        vol = clamp(num(v, vol), 0, 1);
        if (graph) graph.setVolume(vol, ctx.currentTime);
      },
      setPaused(p) {
        p = !!p;
        if (p === paused) return;
        paused = p;
        if (!ctx) return;
        clearTimeout(timer);
        if (p) {
          graph.fade(0, ctx.currentTime);
          sleepLater();
        } else {
          wake();
          graph.fade(1, ctx.currentTime);
        }
      },
      frame(dt, a) {
        if (!graph || paused || !a || ctx.state !== 'running') return;
        graph.update(a, dt, ctx.currentTime);
      },
    };
  };

  // para pruebas: renderizado offline y núcleo del motor
  NG.buildAudioGraph = buildGraph;
  NG.buildAudioGraph.core = engineCore;
})();
