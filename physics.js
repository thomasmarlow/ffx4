/* ESTELA — physics.js
 * Auto del jugador: bicicleta de 2 ejes con velocidad de rueda propia por eje, Pacejka con slip combinado,
 * sensibilidad a la carga, aero, transferencia longitudinal, motor + embrague + caja de 10.
 *
 * Signos: positivo = derecha (steer, r, vy, ay, slip, ffb). Paso fijo pensado para dt = 1/600.
 * car.state es la única copia de x, z, psi, vx, vy, r: se puede escribir desde afuera entre pasos.
 * slipF/slipR: ángulo con que la goma se desliza (+ = hacia la derecha), o sea negativo en curva a la derecha.
 * surface.drag: desaceleración extra en m/s² opuesta a la velocidad (0 en asfalto; ~2-4 en el escape).
 * shunt/shuntRpm: parte oscilatoria de ax (m/s²) y de rpm por la torsión de la transmisión; ax y rpm ya la incluyen.
 * bump/bumpPitch/bumpRoll/kerb: lo que el piso le hace al chasis (unidades en state; factor 1, sin escalar).
 * surface.s, surface.d (opcionales): posición en la pista; el piso está fijo a ella. Sin s se integra la velocidad.
 * surface.gN: aceleración normal en m/s² que hace de g en el peso (compresiones/crestas); default 9.81.
 */
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  const RPM = Math.PI / 30;                 // rpm -> rad/s
  const G0 = 9.81;
  const RW = 0.36;
  const RPM_MAX = 12500, RPM_IDLE = 4000;
  // velocidad (m/s) en el corte para cada marcha
  const VTOP = [38, 50, 62, 73, 83, 91, 97, 102, 111, 124];
  const GEARS = VTOP.length;

  const CAR = NG.CAR = {
    length: 5.5, width: 2.0, wheelbase: 3.6, a: 1.94, b: 1.66,
    mass: 800, izz: 1250, cgHeight: 0.26, wheelRadius: RW,
    rpmMax: RPM_MAX, rpmIdle: RPM_IDLE, gears: GEARS, gearTopSpeed: VTOP,
    maxSteer: 23 * Math.PI / 180,
    suction: 4.0,     // m/s²: el piso chupa el auto contra la pista a cualquier velocidad (se suma a gN); no frena
    clA: 4.1, cdA: 1.3, aeroFront: 0.43, rho: 1.2,
    brakeFront: 0.667,
    shiftTime: 0.04
  };

  // Perillas de sensación (se pueden tocar en vivo: NG.CAR.feel.road = 1.5). 0 apaga cada cosa.
  const FEEL = CAR.feel = {
    road: 1,          // aspereza general del piso: ondulación + juntas
    seam: 0.0035,     // m: alto de las juntas entre paneles
    kerb: 0.016,      // m: alto de los dientes del piano
    ffb: 1,           // detalle en el volante: patadas, piano, roce al límite, tirones, sacudón, golpes
    engine: 1         // vibración del motor en el volante
  };

  // relación total (rad motor / rad rueda); índice = marcha, 0 = neutral
  const RATIO = new Float64Array(GEARS + 1);
  for (let i = 1; i <= GEARS; i++) RATIO[i] = RPM_MAX * RPM * RW / VTOP[i - 1];
  const RATIO_R = -RPM_MAX * RPM * RW / 24;

  // Torque a fondo (N·m de cigüeñal, ya con pérdidas de transmisión), cada 500 rpm desde 3000
  const TQ0 = 3000, TQD = 500;
  const TQ = Float64Array.from([
    300, 350, 410, 470, 525, 575, 615, 645, 665, 680, 688, 692, 692, 690, 685, 676, 648, 614, 574, 524]);

  // Mapa de motor por marcha (índice = marcha, 0 = N/R): tope de torque y respuesta (s) más mansos abajo.
  const MAP_T = Float64Array.from([0.60, 0.82, 0.90, 0.98, 1, 1, 1, 1, 1, 1, 1]);
  const MAP_TAU = Float64Array.from([0.05, 0.14, 0.14, 0.11, 0.07, 0.04, 0.03, 0.03, 0.03, 0.03, 0.03]);
  const MAP_EXP = Float64Array.from([1.1, 1.2, 1.25, 1.2, 1.1, 1.05, 1, 1, 1, 1, 1]);
  // Arriba de 300 km/h entra el empuje híbrido y se abre el ala (menos arrastre); frenando o doblando, el ala se cierra.
  const BOOST = 0.42, BOOST_0 = 84, BOOST_1 = 102;        // torque extra (fracción) y m/s entre los que entra
  const WING = 0.31, WING_0 = 84, WING_1 = 102;           // arrastre que se ahorra con el ala abierta, y m/s
  const AERO_V = 97, AERO_MORE = 900;                     // m/s desde donde la carga aero se aplana, y v² extra máximo
  const ENG_BRAKE = 700, ENG_BRAKE_ROT = 600;   // N·m máximos de freno motor en la rueda, y extra a baja velocidad (soltar cierra la línea)

  // --- Gomas -----------------------------------------------------------------
  // Curva normalizada: G(1) = 1 (pico), meseta ancha y caída suave: ~0.96 a 2x el pico, ~0.88 deslizando del todo.
  const PC = 1.315, PB = 2.2;               // PB: rigidez inicial (respuesta al meter el volante); no mueve pico ni meseta
  const PY = Math.tan(Math.PI / 2 / PC);
  const PE = (PB - PY) / (PB - Math.atan(PB));
  function curve(rho) {
    const q = PB * rho;
    return Math.sin(PC * Math.atan(q - PE * (q - Math.atan(q))));
  }
  const MU_F = 2.12, MU_R = 2.24;           // delanteras apenas más débiles: subviraje suave en régimen
  const LOAD_SENS = 0.02, FZ_REF = 3900;
  const MUX = 0.98;                         // agarre longitudinal relativo al lateral
  const LOCK_DROP = 0.08;                   // agarre extra que se pierde al bloquear del todo
  // Cuánto le roba el slip longitudinal al agarre lateral (1 = elipse pura): traccionando, frenando adelante, frenando atrás
  const KXY = 0.60, KXY_BF = 0.08, KXY_BR = 0.30;
  const KXY_ROT = 0.45;                     // extra atrás a baja velocidad: frenar doblando hace rotar
  const PKX = 0.12;                         // slip longitudinal de pico
  const PKF = Math.tan(6.0 * Math.PI / 180), PKR = Math.tan(5.2 * Math.PI / 180);
  const V0 = 3.0;                          // regulariza el slip cerca de v = 0
  const GN_W = 2 * Math.PI * 15;            // suavizado de gN (rad/s)
  const GN_V0 = 16;                         // sobre este gN + succión, V0 crece con él: la rigidez a baja v no desestabiliza

  const M = CAR.mass, IZ = CAR.izz, A = CAR.a, B = CAR.b, L = CAR.wheelbase, H = CAR.cgHeight;
  const IW = 2.3;                           // inercia de rueda por eje
  const IE = 0.05;                          // inercia del motor
  const DIFF_LOCK = 0.3, DIFF_ARM2 = 0.64;  // diferencial: bloqueo parcial y (media trocha)²
  const DIFF_MAX = 1200;                    // N·m de guiñada máximos que aporta
  const LAT_DIFF = 700;                     // N·m típicos del diferencial en el límite lateral (solo para CAR.limits)
  const YAW_AERO = 18;                     // amortiguación de guiñada del piso y las aletas (N·m·s por rad y m/s)
  const COAST_FREE = 0.8;                   // sin gas y despacio, cuánto se abre el diferencial (deja rotar en la entrada)
  const COAST_LOCK = 3.5;                   // y cuánto se cierra de más si la cola se empieza a ir
  const CLUTCH = 1400;                     // N·m máximos de embrague
  const KDF = 0.5 * CAR.rho * CAR.clA, KDR = 0.5 * CAR.rho * CAR.cdA;
  const ROLL = 0.018;                       // rodadura
  const FFB_REF = 1 / 11500;                // normaliza el par de columna

  // --- Frenos -----------------------------------------------------------------
  const BRK_FULL = 1.09;                    // pedal a fondo = 109 % de lo que aguantan las delanteras (pico a ~86 % de pedal)
  const BRK_CURVE = 0.5;                    // muerde pronto y queda más fino cerca del fondo
  const BRK_EASE = 0.6;                     // cuánto cede la presión por unidad de slip pasado el pico
  // Frenar doblando: la dirección tiene prioridad. El lateral se sirve entero y al freno le queda lo que sobra de una
  // envolvente bien cuadrada (superelipse), no de una elipse. A baja velocidad parte del freno migra atrás para rotar.
  const ENV_N = 4;                          // exponente de la envolvente (2 = elipse, más = más cuadrada)
  const ENV_LAT = 0.80;                     // lateral que cuenta para la envolvente: en el pico todavía queda ~88 % de freno
  const BRK_TURN = 0.12;                    // apenas dobla, el freno baja del punto de bloqueo
  const BRK_OVER = 0.15;                    // y cede este extra si las delanteras ya pasaron el pico
  // Reserva para llegar pasado: succión extra que aparece frenando y pidiendo volante, más arrastre de las delanteras
  // cruzadas y un par que mete la trompa hacia donde apunta el volante. Licencia arcade, a propósito.
  const GRIP_MORE = 11, GRIP_AERO = 0.25;   // m/s² de succión extra a pleno pedido, más esta fracción de la carga aero
  const GRIP_AT0 = 0.45, GRIP_AT1 = 1.0;    // ángulo de las delanteras (en picos) donde empieza / está completa
  const GRIP_LIFT = 0.4;                    // parte de la reserva que aparece con solo soltar el gas
  const SCRUB = 0.35;                       // arrastre extra (fracción del agarre delantero) con el volante pasado del pico
  const NOSE_K = 9000, NOSE_MAX = 5000;     // N·m por rad/s que falta de guiñada, y tope
  const LAT_XFER = 0.55;                    // cuánta de la carga que pasa adelante al frenar ve el agarre lateral (1 = toda):
                                            // con menos, frenar en curva no descalza la cola
  const BRK_STEER_AT = 0.70;                // fracción del ángulo de pico en que la migración está completa
  const BRK_MIGR = 1.10, BRK_MIGR_HI = -0.60;   // freno trasero de más doblando lento / de menos doblando rápido
  const ROT_LO = 20, ROT_HI = 55;           // m/s: hasta acá ayuda a rotar del todo / desde acá, pura estabilidad
  const TAIL_0 = 0.55, TAIL_1 = 1.15;       // slip trasero (en picos, 1 = 5.2°) desde el que deja de ayudar a rotar / ya no ayuda nada
  const BRK_REAR = 0.80;                    // techo del freno trasero (fracción de su agarre): nunca bloquea antes que adelante

  // --- Piso y suspensión dura ---------------------------------------------------
  const PANEL = 8, LANE = 14 / 3;           // m: largo y ancho de los paneles del piso
  const KERB_L = 2.4;                       // m: paso de los dientes del piano
  const TRK2 = 0.8;                         // media trocha
  const SUS_W = 30, SUS_Z = 0.32;           // rebote del chasis: ~4.8 Hz, poco amortiguado
  const SUS_K = M * SUS_W * SUS_W, SUS_C = 2 * SUS_Z * SUS_W * M;
  const IPITCH = 1000, IROLL = 260;
  const UNSPR = 110;                        // rad/s: masa no suspendida + goma
  const PATCH = 0.25;                       // m: huella que redondea los escalones
  const LOAD_DYN = 0.6;                     // cuánto de la carga de los baches se convierte en agarre
  const TAU2 = 2 * Math.PI;
  function hash(i, j) {                     // -1..1 fijo por panel
    let h = Math.imul(i | 0, 0x27D4EB2D) ^ Math.imul((j | 0) + 101, 0x165667B1);
    h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D); h ^= h >>> 13;
    return (h | 0) / 2147483648;
  }
  function smooth(x, a, b) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // --- Volante ------------------------------------------------------------------
  // El puente reproduce ~240-300 muestras/s con tope de 0.08 por muestra (~20 fondos de escala/s): una vibración de
  // frecuencia f sobrevive hasta amplitud ~20/(2πf). Todo lo que vibra va entre 4 y 26 Hz.
  const FFB_LOADV = 1.0;                    // cuánto se exagera la carga delantera que respira
  const FFB_KICK = 0.95, FFB_SEAM = 0.55;   // patada por diferencia izq/der y por junta (por unidad de carga dinámica/estática)
  const FFB_TUG = 1.1;                      // tirón de la tracción con el piso desparejo
  const FFB_SCRUB = 0.16;                   // roce de las delanteras llegando al límite y pasándolo
  const FFB_KERB = 0.45, FFB_KERB_PULL = 0.12;   // piano: sacudida y tirón hacia ese lado
  const FFB_BRK = 0.05, FFB_LOCK = 0.15;    // freno: trepidación con la presión / con las delanteras bloqueando
  const FFB_HIT = 0.16;                     // golpe: por m/s de cambio de velocidad
  // Motor: suma de tres subarmónicos exactos del cigüeñal: vueltas/16 (bamboleo), /8 (zumbido) y 3/16 (gruñido con carga)
  const ENG_DIV = 16;

  // Onda cuya frecuencia sigue a f (Hz) bajando de a octavas para quedar en [base, 2·base], sin saltos: ph en ciclos.
  function octave(ph, f, base) {
    const k = Math.max(0, Math.log2(Math.max(f, 0.01) / base)), n = Math.floor(k), x = smooth(k - n, 0.25, 0.75);
    const p = ph / Math.pow(2, n);
    return (1 - x) * Math.sin(TAU2 * p) + x * Math.sin(TAU2 * p / 2);
  }

  // --- Torsión de la transmisión (sacudón al cambiar) --------------------------
  // Modo motor contra ruedas: el par medio pasa rígido y el desfasaje de velocidad carga un resorte que después
  // descarga oscilando. Todo referido a la rueda: shW = velocidad relativa, shA = ángulo de torsión.
  const SH_K = 2200;                        // N·m/rad (palieres + goma + soportes)
  const SH_I0 = 0.9, SH_IE = 0.03;          // inercia equivalente = SH_I0 + SH_IE·relación²  -> ~3 Hz en 1ª, ~6 Hz en 8ª
  const SH_DEC = 3.2;                       // decaimiento (1/s): al 10 % en ~0.7 s
  const SH_THR = 0.10, SH_LASH = 0.0025;    // cuánto excitan los golpes de gas, y el juego al invertirse el par
  const SH_TAU = 0.06;
  const SH_DOWN = 0.040, SH_UP = 0.122;     // error de régimen al enganchar (fracción de rpm)
  const SH_GRIP = 0.93;                     // parte del agarre trasero que puede usar en recta (en curva, menos)
  const FFB_SHAKE = 0.10, FFB_LOAD = 0.02;  // volante: sacudón de chasis y peso que respira, por m/s² de shunt
  let nCars = 0;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function torqueMax(rpm) {
    const u = (rpm - TQ0) / TQD;
    if (u <= 0) return TQ[0];
    const i = u | 0;
    if (i >= TQ.length - 1) return TQ[TQ.length - 1];
    return TQ[i] + (TQ[i + 1] - TQ[i]) * (u - i);
  }

  function aeroV2(v) {                      // v² que ve la carga aero: igual hasta AERO_V, después se aplana
    const x = v * v - AERO_V * AERO_V;
    return x > 0 ? AERO_V * AERO_V + AERO_MORE * (1 - Math.exp(-x / AERO_MORE)) : v * v;
  }
  function boostAt(v) { return 1 + BOOST * smooth(v, BOOST_0, BOOST_1); }

  // --- Límites del auto ---------------------------------------------------------
  // Aceleraciones (m/s²) que el modelo realmente alcanza a velocidad v (m/s), en asfalto y con gN = 9.81. Salen de las
  // mismas constantes: si se retoca el auto, se corrigen solas.
  function capAt(front, v, ax) {
    const down = KDF * aeroV2(v), P = M * (G0 + CAR.suction), x = M * ax * H / L;
    const Fz = front ? P * B / L + down * CAR.aeroFront - x : P * A / L + down * (1 - CAR.aeroFront) + x;
    return Fz * (front ? MU_F : MU_R) * Math.max(0.7, 1 - LOAD_SENS * (Fz / FZ_REF - 1));
  }
  function dragAt(v, open) {
    return KDR * v * v * (open ? 1 - WING * smooth(v, WING_0, WING_1) : 1) / M + ROLL * (G0 + KDF * aeroV2(v) / M);
  }
  CAR.limits = {
    // Frenando a fondo y doblando al límite a la vez: fracción de lat(v) que conserva y de brake(v) que le queda.
    // Pasa de 1 porque frenando y doblando aparece la reserva (GRIP_MORE). Medidas entre 80 y 220 km/h (1.65-1.78 y
    // 0.92-1.3; a 60 km/h el tope de volante deja 1.2), no derivadas: revisarlas si se tocan la reserva o la envolvente.
    combo: 1.65, comboBrake: 0.92,
    lat(v) {                                // régimen: mandan las delanteras, menos lo que se comen diferencial y aletas
      v = Math.max(v, 5);
      const cap = capAt(true, v, 0);
      let ay = cap * L / (B * M);
      for (let i = 0; i < 3; i++) {
        const d = Math.min(CAR.maxSteer, L * ay / (v * v) + 0.06);
        ay = (cap * Math.cos(d) * L / B - (LAT_DIFF + YAW_AERO * ay) / B) / M;
      }
      return ay;
    },
    brake(v) {                              // mejor modulación en recta
      let a = 20;
      for (let i = 0; i < 6; i++) {
        const f = capAt(true, v, -a) * MUX, r = Math.min(f * (1 / CAR.brakeFront - 1), BRK_REAR * capAt(false, v, -a) * MUX);
        a = (f + r) / M + dragAt(v, false);
      }
      return a;
    },
    accel(v) {                              // mejor gas en la marcha que usaría la caja automática
      let g = 1;
      while (g < GEARS && v * RATIO[g] / (RW * RPM) > 11800) g++;
      const Me = M + (2 * IW + IE * RATIO[g] * RATIO[g]) / (RW * RW), dr = dragAt(v, true), bo = boostAt(v);
      let a = 10, rpm = Math.max(6000, v * RATIO[g] / (RW * RPM));
      for (let i = 0; i < 6; i++) {
        const cap = capAt(false, v, a) * MUX * 0.97, Fe = torqueMax(rpm) * MAP_T[g] * bo * RATIO[g] / RW;
        const use = Math.min(1, Fe / cap);    // la goma patina un poco para empujar: el motor gira más que lo que marca el piso
        rpm = Math.max(6000, v * RATIO[g] / (RW * RPM) * (1 + PKX * use / (PB * PC * (1 - 0.5 * use * use))));
        a = Math.min((Fe / M - dr) * M / Me, cap / M - dr);
      }
      return a;
    },
    vmax: 0                                 // m/s: punta real en recta (se calcula abajo)
  };
  {
    let lo = 60, hi = VTOP[GEARS - 1];
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (CAR.limits.accel(m) > 0) lo = m; else hi = m; }
    CAR.limits.vmax = lo;
  }

  NG.createCar = function createCar() {
    const st = {
      x: 0, z: 0, psi: 0, vx: 0, vy: 0, r: 0, speed: 0, gear: 1, rpm: RPM_IDLE, steer: 0, throttle: 0, brake: 0,
      ax: 0, ay: 0, slipF: 0, slipR: 0, satF: 0, satR: 0, lockF: 0, lockR: 0, spinR: 0, ffb: 0, shiftT: 0,
      shunt: 0, shuntRpm: 0,
      bump: 0, bumpPitch: 0, bumpRoll: 0, kerb: 0   // piso: m/s² (+ arriba), rad/s² (+ trompa arriba), rad/s² (+ baja la derecha), 0..1
    };

    let wF = 0, wR = 0;          // rad/s de rueda por eje
    let we = RPM_IDLE * RPM;     // rad/s de motor
    let thr = 0;                 // acelerador con respuesta de motor
    let axF = 0;                 // ax filtrada para la transferencia de carga
    let gn = G0;                 // gN filtrada
    let queued = 0;              // cambio pedido durante el corte
    let sinceShift = 1, limT = 0;
    let shA = 0, shW = 0;        // torsión: ángulo y velocidad relativa (en la rueda)
    let teLP = 0, tePrev = 0, locked = false, wasCut = false, miss = 0;
    let seed = Math.imul(++nCars, 0x9E3779B1) | 0;
    function rnd() {                       // determinista por auto
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    // Error de régimen con que va a enganchar este cambio: nunca dos iguales.
    // Rebaje: casi siempre se nota (el motor llega bajo). Subida: un tercio sacude, un tercio apenas, un tercio limpia.
    function pickMiss(from, to) {
      if (from < 1 || to < 1) return 0;
      const q = rnd(), u = rnd();
      if (to < from) {
        const over = q > 0.88 ? -0.7 : 1;      // a veces el toque de gas se pasa
        return -over * SH_DOWN * (1 + u) * (st.throttle > 0.5 ? 0.6 : 1) * (1.12 - 0.05 * to);
      }
      const k = q < 0.34 ? 0.75 + 0.25 * u : q < 0.67 ? 0.3 + 0.2 * u : 0.08 * u;
      return SH_UP * k * (0.35 + 0.65 * st.throttle) * (1.05 - 0.05 * to);
    }
    // salidas de tyre()
    let tSx = 0, tSy = 0, tRho = 0;
    let dir = 1;                 // sentido de marcha (para saber si el slip es de freno o de tracción)
    let FyRp = 0;                // lateral trasera del paso anterior
    let wing = 0;                // ala abierta (0..1)
    let need = 0;               // cuánta reserva de agarre está activa (0..1)
    let turn = 0;               // cuánta dirección le está pidiendo el piloto a las delanteras (1 = ángulo de pico)
    // piso y suspensión: esquinas 0 = del. izq, 1 = del. der, 2 = tras. izq, 3 = tras. der
    const hC = new Float64Array(4), hW = new Float64Array(4), Fd = new Float64Array(4);
    let hz = 0, hzV = 0, pt = 0, ptV = 0, rl = 0, rlV = 0;   // altura, cabeceo (+ trompa arriba) y rolido (+ baja la derecha)
    let roadOn = false, sP = 0, side = 0, kick = 0, kickLo = 0;
    let kerbW = 0, kerbSide = 0; // salida de roadH: cuánto de esa rueda está sobre el piano / de qué lado está el piano
    // volante: fases (ciclos) de roce, motor, corte, freno y golpe; carga de motor suavizada, golpe y envolvente
    let phS = 0, phE = 0, phL = 0, phB = 0, phJ = 0, engL = 0, jolt = 0, joltSg = 1, env = 0;

    // Altura del piso en (s, d): ondulación suave distinta a cada lado + paneles apenas desnivelados con su junta.
    function roadH(s, d) {
      const ad = Math.abs(d), ro = smooth(ad, 7.3, 7.7);
      kerbW = smooth(ad, 6.1, 6.4) * (1 - ro);
      let h = 0.0042 * Math.sin(s * (TAU2 / 37) + d * 0.09) + 0.0031 * Math.sin(s * (TAU2 / 17.3) + d * 0.5 + 1)
        + 0.0018 * Math.sin(s * (TAU2 / 9.1) + d * 0.9 + 2) + 0.0010 * Math.sin(s * (TAU2 / 4.7) - d * 1.3 + 3)
        + 0.0006 * Math.sin(s * (TAU2 / 3.1) + d * 2.1);
      const p = s / PANEL, i = Math.floor(p), x = (p - i) * PANEL;
      h += FEEL.seam * (0.5 * hash(i, Math.floor(d / LANE + 0.5)) + (x < 0.35 ? 0.5 - 0.5 * Math.cos(x * (TAU2 / 0.35)) : 0));
      if (ro > 0) h += ro * (0.0040 * Math.sin(s * (TAU2 / 6.3) + d) + 0.0025 * Math.sin(s * (TAU2 / 2.9) + d * 2.3));
      h *= FEEL.road;
      if (kerbW > 0) { const q = s / KERB_L; h += kerbW * FEEL.kerb * (q - Math.floor(q)); }
      return h;
    }

    function roadStop() {        // quieto: sin velocidades ni cargas dinámicas
      hzV = ptV = rlV = 0; kick = kickLo = 0;
      Fd[0] = Fd[1] = Fd[2] = Fd[3] = 0;
      st.bump = st.bumpPitch = st.bumpRoll = st.kerb = 0;
    }

    // Las cuatro ruedas pasan por el piso; chasis duro con altura, cabeceo y rolido. Deja las cargas dinámicas en Fd.
    function road(dt, s, d, v, FzF, FzR) {
      const kS = Math.min(1, v * dt / PATCH), kU = Math.min(1, dt * UNSPR);
      let kb = 0;
      for (let i = 0; i < 4; i++) {
        const fr = i < 2, sg = i & 1 ? 1 : -1, xa = fr ? A : -B;
        const h = roadH(s + xa, d + sg * TRK2);
        if (kerbW > kb) { kb = kerbW; kerbSide = d < 0 ? -1 : 1; }
        if (!roadOn) { hC[i] = hW[i] = h; hz = i ? hz + h / 4 : h / 4; }
        hC[i] += (h - hC[i]) * kS;
        const dh = (hC[i] - hW[i]) * kU;
        hW[i] += dh;
        const share = 0.5 * (fr ? B : A) / L, stat = 0.5 * (fr ? FzF : FzR);
        const x = hW[i] - (hz + pt * xa - rl * sg * TRK2);
        const xv = dh / dt - (hzV + ptV * xa - rlV * sg * TRK2);
        Fd[i] = clamp(share * (SUS_K * x + SUS_C * xv), -0.8 * stat, 1.5 * stat);
      }
      roadOn = true;
      const aH = (Fd[0] + Fd[1] + Fd[2] + Fd[3]) / M;
      const aP = (A * (Fd[0] + Fd[1]) - B * (Fd[2] + Fd[3])) / IPITCH;
      const aR = TRK2 * (Fd[0] - Fd[1] + Fd[2] - Fd[3]) / IROLL;
      hzV += dt * aH; ptV += dt * aP; rlV += dt * aR;
      hz += dt * hzV; pt += dt * ptV; rl += dt * rlV;
      const on = clamp(v / 3, 0, 1);
      st.bump = aH * on; st.bumpPitch = aP * on; st.bumpRoll = aR * on; st.kerb = kb * on;
    }

    // Rigideces secantes: Fx = tSx·(slip x), Fy = tSy·(slip y), en N por m/s de deslizamiento
    // kb: cuánto le roba el freno al agarre lateral en ese eje
    // cap / capY: agarre longitudinal / lateral del eje
    function tyre(vsx, vsy, den, cap, capY, pky, kb) {
      const kx = vsx / (den * PKX), ky = vsy / (den * pky);
      const rho = Math.sqrt(kx * kx + ky * ky);
      const base = rho < 1e-4 ? cap * PB * PC : cap * curve(rho) / rho;
      tRho = rho;
      // rueda bloqueada: frena algo menos que en el umbral
      const lk = clamp((-kx * dir - 1.5) / 4, 0, 1);
      tSx = MUX * (1 - LOCK_DROP * lk) * base / (den * PKX);
      const kxy = kx * (kx * dir < 0 ? kb : KXY), rhoY = Math.sqrt(kxy * kxy + ky * ky);
      tSy = capY * (rhoY < 1e-4 ? PB * PC : curve(rhoY) / rhoY) / (den * pky);
    }

    // Freno que queda disponible (fracción) cuando a la goma se le pide un ángulo de `a` picos
    function envelope(a) {
      const y = ENV_LAT * (a < 1 ? curve(a) : 1);
      return Math.pow(1 - Math.pow(y, ENV_N), 1 / ENV_N);
    }

    function rhoFlat(a) { return a > 1 ? 1 / curve(a) - 1 : 0; }    // lo que la curva perdió pasado el pico

    // Pasado el pico, la presión cede de forma continua con el slip: el bloqueo se estabiliza en vez de caer a rueda clavada.
    function ease(w, u, v0) {
      const au = Math.abs(u), s = (au - (w * u > 0 ? Math.abs(w) * RW : 0)) / Math.max(au, v0);
      return s > PKX ? 1 - BRK_EASE * (s - PKX) : 1;
    }

    function brakeW(w, dw) { return w > dw ? w - dw : w < -dw ? w + dw : 0; }

    function ratio(g) { return g < 0 ? RATIO_R : RATIO[g]; }

    function engage(g) {
      miss = pickMiss(st.gear, g);
      we += shW * ratio(st.gear); shA = shW = 0;     // embrague abierto: el motor se queda con lo que traía
      st.gear = g; st.shiftT = CAR.shiftTime; sinceShift = 0; limT = 0;
    }

    function shift(dir, auto) {
      const g = st.gear;
      if (dir > 0) {
        if (g < 0) engage(auto ? 1 : 0);
        else if (g < GEARS) engage(g + 1);
      } else if (g > 1) {
        if (Math.abs(st.vx) * RATIO[g - 1] / RW <= RPM_MAX * RPM * 1.005) engage(g - 1);
      } else if (g >= 0 && Math.abs(st.vx) < 3) {
        engage(auto ? -1 : g - 1);
      }
    }

    function autoBox(dt, throttle, brake) {
      const g = st.gear;
      if (g === 0) { if (throttle > 0.05) engage(1); return; }
      if (g < 0) return;
      const k = 1 / (RW * RPM), v = Math.max(0, st.vx);
      const road = v * RATIO[g] * k;
      limT = we > 12250 * RPM ? limT + dt : 0;
      const up = 6600 + 5200 * Math.min(1, throttle * 1.25);      // a medio gas cambia antes
      if (g < GEARS && sinceShift > 0.15 && throttle > 0.05 && brake < 0.05 && (road > up || (limT > 0.3 && road > 6500))) {
        engage(g + 1);
      } else if (g > 1 && sinceShift > 0.13) {
        const low = Math.max(v, wR * RW) * RATIO[g - 1] * k;   // patinando no baja
        const lim = g === 2 ? 6000 : (brake > 0.05 || throttle > 0.8) ? 10300 : 6500;
        if (low < lim) engage(g - 1);
      }
    }

    function reset(x, z, psi) {
      st.x = x; st.z = z; st.psi = psi;
      st.vx = st.vy = st.r = st.speed = 0;
      st.gear = 1; st.rpm = RPM_IDLE; st.steer = st.throttle = st.brake = 0;
      st.ax = st.ay = st.slipF = st.slipR = st.satF = st.satR = 0;
      st.lockF = st.lockR = st.spinR = st.ffb = st.shiftT = 0;
      wF = wR = 0; we = RPM_IDLE * RPM; thr = 0; axF = 0; queued = 0; sinceShift = 1; limT = 0;
      gn = G0;
      shA = shW = teLP = tePrev = miss = 0; locked = wasCut = false; st.shunt = st.shuntRpm = 0;
      FyRp = turn = need = wing = 0; roadStop(); roadOn = false; pt = rl = 0; sP = side = 0;
      phS = phE = phL = phB = phJ = engL = jolt = env = 0;
    }

    function step(dt, input, surface) {
      const smu = surface ? surface.mu : 1, sdrag = surface ? surface.drag || 0 : 0;
      const throttle = clamp(input.throttle || 0, 0, 1), brake = clamp(input.brake || 0, 0, 1);
      const auto = !!input.auto;
      st.throttle = throttle; st.brake = brake;
      // el input llega a ~60 Hz: suavizado corto para no meter escalones en la física ni en el ffb
      st.steer += (clamp(input.steer || 0, -1, 1) * CAR.maxSteer - st.steer) * Math.min(1, dt / 0.012);
      const mg = st.gear > 0 ? st.gear : 0;
      thr += (throttle - thr) * Math.min(1, dt / (throttle < thr ? 0.025 : MAP_TAU[mg]));
      if (throttle === 0 && thr < 1e-4) thr = 0;

      // --- caja ---
      sinceShift += dt;
      if (input.shiftUp) queued = 1; else if (input.shiftDown) queued = -1;
      if (st.shiftT > 0) {
        st.shiftT = Math.max(0, st.shiftT - dt);
      } else if (queued) {
        shift(queued, auto); queued = 0;
      } else if (auto) autoBox(dt, throttle, brake);
      const cut = st.shiftT > 0;
      const Gr = ratio(st.gear);

      // --- cargas ---
      const vx = st.vx, vy = st.vy, r = st.r;
      const v = Math.sqrt(vx * vx + vy * vy);
      dir = vx < 0 ? -1 : 1;
      const rot = clamp((ROT_HI - v) / (ROT_HI - ROT_LO), 0, 1);   // 1 despacio (ayuda a rotar) .. 0 rápido (estable)
      const down = KDF * aeroV2(vx) * (vx > 0 ? 1 : 0.3);
      // ala: se abre sola a fondo en recta, se cierra al frenar, soltar o doblar
      const open = smooth(vx, WING_0, WING_1) * (1 - smooth(turn, 0.15, 0.45)) * (1 - Math.min(1, brake * 5)) * Math.min(1, thr * 2);
      wing += (open - wing) * Math.min(1, dt / 0.12);
      if (wing < 1e-4) wing = 0;
      const kd = KDR * (1 - WING * wing);
      const xfer = M * axF * H / L;
      const gRaw = surface && Number.isFinite(surface.gN) ? clamp(surface.gN, 0, 100) : G0;
      gn += (gRaw - gn) * Math.min(1, dt * GN_W);
      // si frena (o suelta) y pide más volante del que la goma da, la succión sube y aparece la reserva
      const ask = Math.max(brake > 0 ? Math.min(1, brake * 2.5) : 0, GRIP_LIFT * (1 - Math.min(1, thr * 4))) * smooth(turn, GRIP_AT0, GRIP_AT1);
      need += (ask - need) * Math.min(1, dt / (ask > need ? 0.04 : 0.30));
      if (need < 1e-4) need = 0;
      const press = gn + CAR.suction + (GRIP_MORE + GRIP_AERO * down / M) * need;
      const v0 = V0 * Math.max(1, press / GN_V0);
      const FzF0 = Math.max(100, M * press * B / L + down * CAR.aeroFront - xfer);
      const FzR0 = Math.max(100, M * press * A / L + down * (1 - CAR.aeroFront) + xfer);
      const capF0 = FzF0 * smu * MU_F * Math.max(0.7, 1 - LOAD_SENS * (FzF0 / FZ_REF - 1));
      const capR0 = FzR0 * smu * MU_R * Math.max(0.7, 1 - LOAD_SENS * (FzR0 / FZ_REF - 1));
      // baches: la carga dinámica de cada eje modula su agarre
      sP += vx * dt;
      const sRoad = surface && Number.isFinite(surface.s) ? surface.s : sP;
      if (v > 0.05) road(dt, sRoad, surface && Number.isFinite(surface.d) ? surface.d : 0, v, FzF0, FzR0);
      else roadStop();
      const dynF = Fd[0] + Fd[1], dynR = Fd[2] + Fd[3];
      const FzF = FzF0 + dynF;
      // la goma no llega a seguir del todo una carga que cambia tan rápido
      const capF = capF0 * (1 + LOAD_DYN * dynF / FzF0), capR = capR0 * (1 + LOAD_DYN * dynR / FzR0);
      const hid = (1 - LAT_XFER) * Math.min(0, xfer);     // carga que el freno pasó adelante y el lateral no ve
      const capFy = capF * Math.max(0.3, 1 + hid / FzF0), capRy = capR * (1 - hid / FzR0);

      // --- motor ---
      const erpm = we / RPM;
      let fric = (45 + 0.007 * erpm) * clamp((erpm - RPM_IDLE) / 500, 0, 1);
      if (!cut && Gr !== 0) fric = Math.min(fric, (ENG_BRAKE + ENG_BRAKE_ROT * rot) / Math.abs(Gr));
      const fuel = cut ? 0 : Math.pow(thr, MAP_EXP[mg]) * clamp((RPM_MAX + 60 - erpm) / 120, 0, 1);
      // el freno motor se va con los primeros milímetros de pedal: el gas siempre empuja
      const Te = fuel * torqueMax(erpm) * MAP_T[mg] * boostAt(vx) - fric * (cut ? 1 : 1 - Math.min(1, thr * 8));
      let capC = 0;
      if (!cut && Gr !== 0) {
        const c = clamp((erpm - RPM_IDLE - 200) / 3500, 0, 1);
        capC = CLUTCH * c * Math.sqrt(c);
      }

      // --- torsión de la transmisión ---
      if (cut) wasCut = true;
      else if (wasCut) {                     // engancha: el error de régimen pasa al resorte
        wasCut = false; teLP = Te;
        const d = we - Gr * wR;
        if (miss !== 0 && we > (RPM_IDLE + 400) * RPM && Math.abs(d) < 0.14 * we) { shW = d / Gr; we = Gr * wR; }
        miss = 0;
      }
      let Tsh = 0;
      if (cut || Gr === 0) { shA = shW = 0; teLP = Te; }
      else {
        const Iq = SH_I0 + SH_IE * Gr * Gr;
        // rodando, el embrague automático que todavía patina un poco también deja pasar el sacudón (largando de parado, no)
        const held = locked || Gr * wR > RPM_IDLE * RPM;
        if (held) {
          const dT = Te - teLP, jolt = st.gear > 0 ? clamp(1.3 - 0.13 * st.gear, 0.2, 1) : 0.5;
          shW += dt * SH_THR * jolt * Gr * dT / Iq;
          if (Te * tePrev < 0) shW += SH_LASH * jolt * Gr * dT / Iq;
        }
        teLP += (Te - teLP) * Math.min(1, dt / SH_TAU);
        const dec = locked ? 2 * SH_DEC : held ? 3 * SH_DEC : 30;
        shW += dt * (-SH_K * shA / Iq - dec * shW);
        shA += dt * shW;
        if (Math.abs(shA) + Math.abs(shW) < 1e-5) shA = shW = 0;
        const lim = 0.6 * capC * Math.abs(Gr);
        Tsh = clamp(SH_K * shA + 2 * SH_DEC * Iq * shW, -lim, lim);
      }
      tePrev = Te;

      // --- eje delantero ---
      const cd = Math.cos(st.steer), sd = Math.sin(st.steer);
      const vyf = vy + A * r, vyr = vy - B * r;
      const uF = vx * cd + vyf * sd, wyF = vyf * cd - vx * sd;
      const denF = Math.sqrt(uF * uF + v0 * v0);
      // presión acorde a la carga del momento (sin los baches): el umbral cae siempre en el mismo punto del pedal
      const ped = brake * (1 + BRK_CURVE * (1 - brake)) * BRK_FULL;
      const full = capF0 * MUX * RW * Math.pow(Math.max(0.05, smu), -0.27);
      const fyR = Math.min(1, Math.abs(FyRp) / capRy);
      const want = Math.abs(wyF) / (denF * PKF);      // ángulo pedido a las delanteras, en picos
      turn += (want - turn) * Math.min(1, dt / (want > turn ? 0.008 : 0.05));
      const spare = envelope(turn) * (1 - BRK_TURN * smooth(turn, 0, 0.25)) * (1 - BRK_OVER * smooth(turn, 0.9, 2));
      const TbF = Math.min(ped, BRK_FULL * spare) * full;
      let w = wF;
      for (let i = 0; i < 3; i++) {
        tyre(w * RW - uF, -wyF, denF, capF, capFy, PKF, KXY_BF);
        const I = IW + dt * tSx * RW * RW;
        w = brakeW((IW * wF + dt * tSx * RW * uF) / I, dt * TbF * ease(w, uF, v0) / I);
      }
      wF = w;
      const FxF = clamp(tSx * (wF * RW - uF), -capF * MUX, capF * MUX);
      const FyF = -tSy * wyF * (1 + need * rhoFlat(turn));     // con la reserva activa, pasarse del pico no hace perder lateral
      const rhoF = tRho;

      // --- eje trasero + embrague (implícito) ---
      const uR = vx, denR = Math.sqrt(uR * uR + v0 * v0);
      const tail = clamp((Math.abs(vyr) / (denR * PKR) - TAIL_0) / (TAIL_1 - TAIL_0), 0, 1);
      // freno por cable: el freno motor se descuenta del freno trasero para no correr el reparto
      const eb = Te < 0 && capC > 0 ? Math.min(-Te, capC) * Math.abs(Gr) : 0;
      // atrás va una fracción fija del delantero, pero nunca más que lo que ese eje aguanta (menos si está doblando)
      // y si la cola ya vino lo suficiente, atrás se suelta: rota unos grados y se queda ahí
      const migr = 1 + Math.min(1, turn / BRK_STEER_AT) * (BRK_MIGR_HI + (BRK_MIGR - BRK_MIGR_HI) * rot);
      const TbRmax = BRK_REAR * (1 - 0.8 * tail) * capR0 * MUX * RW * Math.pow(1 - Math.pow(ENV_LAT * fyR, 3), 1 / 3);
      let TbR = Math.max(0, Math.min(ped * full * (1 / CAR.brakeFront - 1) * migr, TbRmax) - eb);
      // el sacudón respeta el agarre que queda atrás: frenando, el freno por cable le hace lugar; acelerando, se recorta
      let shNet = Tsh;
      if (Tsh !== 0) {
        const room = (SH_GRIP - 0.25 * fyR) * capR * MUX * RW * Math.sqrt(1 - fyR * fyR);
        if (Tsh * vx < 0) {
          const mag = Math.min(Math.abs(Tsh), room);
          Tsh = Tsh < 0 ? -mag : mag;
          const cede = clamp(TbR + eb + mag - room, 0, Math.min(mag, TbR));
          TbR -= cede;
          shNet = Tsh < 0 ? Tsh + cede : Tsh - cede;
        } else {
          const mag = Math.min(Math.abs(Tsh), Math.max(650 - 530 * fyR, room - Math.abs(Te * Gr)));
          shNet = Tsh = Tsh < 0 ? -mag : mag;
        }
      }
      const dw0 = we - Gr * wR;
      let we1 = we;
      w = wR;
      for (let i = 0; i < 3; i++) {
        tyre(w * RW - uR, -vyr, denR, capR, capRy, PKR, KXY_BR +KXY_ROT * rot * (1 - tail));
        const kR = dt * tSx * RW;
        locked = false;
        if (capC > 0) {
          const I = IW + Gr * Gr * IE + kR * RW;
          const wl = brakeW((IW * wR + Gr * IE * we + dt * (Te * Gr + Tsh) + kR * uR) / I, dt * TbR * ease(w, uR, v0) / I);
          const Tc = Te - IE * (Gr * wl - we) / dt;
          if (Math.abs(Tc) <= capC) { locked = true; w = wl; we1 = Gr * wl; }
        }
        if (!locked) {
          const Tc = dw0 >= 0 ? capC : -capC;
          const I = IW + kR * RW;
          w = brakeW((IW * wR + dt * (Tc * Gr + Tsh) + kR * uR) / I, dt * TbR * ease(w, uR, v0) / I);
          we1 = we + dt * (Te - Tc) / IE;
        }
      }
      wR = w; we = we1;
      const FxR = clamp(tSx * (wR * RW - uR), -capR * MUX, capR * MUX);
      const FyR = FyRp = -tSy * vyr;
      const rhoR = tRho;
      if (cut && Gr !== 0) {     // corte: el motor se sincroniza con la marcha nueva (toque de gas / corte)
        we += (clamp(wR * Gr * (1 + miss), RPM_IDLE * RPM, RPM_MAX * RPM) - we) * Math.min(1, dt / 0.007);
      }
      we = clamp(we, RPM_IDLE * RPM, RPM_MAX * RPM * 1.03);

      // --- chasis ---
      // frenando, el freno delantero tira derecho hacia atrás del auto: no empuja la trompa para afuera
      const FyA = FyF * cd + (FxF * dir < 0 ? 0 : FxF * sd);
      const scr = SCRUB * need * smooth(turn, 1, 2.5) * capFy * dir;
      const Fx = FxF * cd - FyF * sd + FxR - scr - kd * v * vx;
      const Fy = FyA + FyR - kd * v * vy;
      const ax = Fx / M, ay = Fy / M;
      let nvx = vx + dt * (ax + vy * r);
      let nvy = vy + dt * (ay - vx * r);
      // sin gas: abierto mientras la cola está en su lugar, y se cierra fuerte si se empieza a ir
      const hold = 1 + (1 - Math.min(1, thr * 4)) * (COAST_LOCK * tail - COAST_FREE * rot * (1 - tail));
      const Mz = -hold * clamp(DIFF_LOCK * DIFF_ARM2 * tSx * r, -DIFF_MAX, DIFF_MAX) - YAW_AERO * v * r;
      // par hacia la guiñada que pide el volante, sin pasar la que el agarre del momento sostiene
      const rMax = 1.02 * (capFy + capRy) / (M * Math.max(8, v)), rAsk = clamp(vx * Math.tan(st.steer) / L, -rMax, rMax);
      const nose = need * clamp(NOSE_K * (rAsk - r), -NOSE_MAX, NOSE_MAX);
      let nr = r + dt * (A * FyA - B * FyR + Mz + nose) / IZ;
      // rodadura + escape: fricción seca, nunca invierte la velocidad
      const res = ROLL * (gn + down / M) + sdrag;
      const nv = Math.sqrt(nvx * nvx + nvy * nvy);
      if (nv > 0) { const k = Math.max(0, 1 - dt * res / nv); nvx *= k; nvy *= k; }

      if (throttle < 0.02 && nv < 0.06 && Math.abs(nr) < 0.03) {   // reposo verdadero
        nvx = nvy = nr = 0; wF = wR = 0; axF = 0; shA = shW = shNet = 0; roadStop();
        st.ax = st.ay = 0;
      } else {
        axF += (ax - axF) * Math.min(1, dt / 0.04);
        st.ax = ax; st.ay = ay;
      }
      st.vx = nvx; st.vy = nvy; st.r = nr;
      st.psi += dt * nr;
      const cp = Math.cos(st.psi), sp = Math.sin(st.psi);
      st.x += dt * (nvx * cp - nvy * sp);
      st.z += dt * (nvx * sp + nvy * cp);
      st.speed = Math.sqrt(nvx * nvx + nvy * nvy);
      const weT = clamp(we + shW * Gr, RPM_IDLE * RPM, RPM_MAX * RPM * 1.03);
      st.rpm = weT / RPM;
      st.shuntRpm = (weT - we) / RPM;

      // --- telemetría ---
      const fade = clamp(v - 0.3, 0, 1);
      st.slipF = v > 0.3 ? Math.atan2(wyF, uF) * fade : 0;
      st.slipR = v > 0.3 ? Math.atan2(vyr, uR) * fade : 0;
      st.satF = rhoF < 1 ? curve(rhoF) : rhoF;
      st.satR = rhoR < 1 ? curve(rhoR) : rhoR;
      const au = Math.abs(uF), av = Math.abs(vx);
      st.lockF = brake > 0 && au > 0.5 ? clamp(((au - Math.abs(wF) * RW) / au - 0.15) / 0.6, 0, 1) : 0;
      st.lockR = av > 0.5 ? clamp(((av - Math.abs(wR) * RW) / av - 0.15) / 0.6, 0, 1) : 0;
      st.spinR = clamp(((Math.abs(wR) * RW - av) / Math.max(av, 3) - 0.15) / 0.85, 0, 1);

      const sh = shNet / (M * RW) * (1 - Math.max(st.lockR, st.spinR));
      st.shunt = nv > 0 && (nvx !== 0 || nvy !== 0) ? st.shunt + (sh - st.shunt) * Math.min(1, dt / 0.008) : 0;
      if (Math.abs(st.shunt) < 1e-5) st.shunt = 0;

      // --- ffb: autoalineante. El trail neumático se cae antes del pico lateral; queda un poco de trail mecánico ---
      const q = rhoF / 0.8;
      const trail = 0.22 + 0.78 / (1 + q * q * q);
      const on = clamp((v - 0.5) / 4, 0, 1), det = FEEL.ffb * on;
      const ld = dynF / FzF0, stF = M * G0 * B / L;
      // patada: diferencia izq/der de las delanteras + la junta misma, que tira para el lado del panel que pisa
      side += ((hash(Math.floor(sRoad / PANEL), 7) > 0 ? 1 : -1) - side) * Math.min(1, dt / 0.03);
      // solo lo que cambia: una diferencia sostenida entre ruedas no debe tirar del volante en recta
      const kr = (FFB_KICK * (Fd[0] - Fd[1]) + FFB_SEAM * dynF * side
        + FFB_TUG * clamp(FxR / 9000, 0, 1.3) * (Fd[2] - Fd[3])) / stF;
      kickLo += (kr - kickLo) * Math.min(1, dt / 0.06);
      kick += (kr - kickLo - kick) * Math.min(1, dt * TAU2 * 22);
      // con la trompa descargada (acelerando) el volante queda liviano y nervioso; frenando, cargado y áspero
      const light = clamp(xfer / (FzF0 + Math.max(0, xfer)), 0, 0.4);
      const nerv = 1 + 1.5 * light + 0.5 * brake;
      // roce al límite: diente que avanza con lo que la goma realmente desliza
      phS += dt * clamp(Math.hypot(wyF, wF * RW - uF) / 0.35, 8, 16); phS -= Math.floor(phS);
      const scrub = FFB_SCRUB * smooth(rhoF, 0.75, 1.6) * Math.min(1.3, FzF / (2.5 * stF)) * Math.sin(TAU2 * phS);
      // piano: los dientes, a la octava que el motor del volante puede seguir, más el tirón hacia ese lado
      const kerb = st.kerb * FEEL.kerb / 0.016;
      const teeth = kerb * (FFB_KERB * octave(sRoad / KERB_L, v / KERB_L, 7) + FFB_KERB_PULL * kerbSide);
      // freno: trepida con el giro de las ruedas delanteras
      const fB = Math.abs(wF) / TAU2;
      phB += dt * fB; if (phB > 1024) phB -= 1024;
      const judder = (FFB_BRK * brake + FFB_LOCK * st.lockF) * octave(phB, fB, 7);
      // motor: siempre presente; parado bambolea, con carga gruñe y zumba, en retención queda fino
      phE += dt * st.rpm / 60 / ENG_DIV; if (phE > 64) phE -= 64;
      engL += ((fuel > 0 ? fuel : 0) - engL) * Math.min(1, dt / 0.04);
      const rr = clamp((st.rpm - RPM_IDLE) / (RPM_MAX - RPM_IDLE), 0, 1), idle = 1 - smooth(rr, 0, 0.25);
      let eng = (0.050 * idle + 0.015 + (0.055 + 0.010 * rr) * engL) * Math.sin(TAU2 * phE)
        + (0.020 * idle + 0.028 + 0.050 * engL) * Math.sin(TAU2 * 2 * phE + 0.9)
        + 0.055 * engL * (1 - rr) * Math.sin(TAU2 * 3 * phE + 2.1);
      const cutL = thr > 0.3 ? smooth(st.rpm, RPM_MAX - 150, RPM_MAX) : 0;   // corte: tartamudea
      phL += dt * 11; phL -= Math.floor(phL);
      eng = FEEL.engine * (eng * (1 - 0.6 * cutL) + 0.18 * cutL * Math.sin(TAU2 * phL));
      // golpe: patada inicial y sacudida que se apaga
      phJ += dt * 9; jolt *= 1 - Math.min(1, dt / 0.22); if (jolt < 0.002) jolt = 0;
      const hit = joltSg * jolt * Math.cos(TAU2 * phJ);

      const vib = eng + FEEL.ffb * (FFB_SHAKE * clamp(st.shunt, -3.5, 3.5) + hit)
        + det * (clamp(kick * nerv * (1 - 0.6 * st.kerb), -0.55, 0.55) + scrub + teeth + judder);
      // mezcla: si el autoalineante está cerca del techo le cede lugar a la vibración, para que no se recorte
      env = Math.max(Math.abs(vib), env * (1 - Math.min(1, dt / 0.25)));
      const top = 1 - 0.6 * Math.min(0.5, env);
      const m = -FyF * trail * clamp(vx / 2, -0.3, 1) * FFB_REF * (1 - FFB_LOAD * clamp(st.shunt, -5, 5)) * (1 + det * FFB_LOADV * ld) / top;
      const m2 = m * m;
      const soft = top * m / Math.sqrt(Math.sqrt(1 + m2 * m2));   // techo suave: no recorta de golpe a 300 km/h
      st.ffb += (clamp(soft + vib, -1, 1) - st.ffb) * (dt / (dt + 1 / (2 * Math.PI * 70)));
      if (Math.abs(st.ffb) < 1e-6) st.ffb = 0;
    }

    function applyImpulse(jx, jz, px, pz) {
      const c = Math.cos(st.psi), s = Math.sin(st.psi);
      const lat = -jx * s + jz * c, hit = Math.sqrt(jx * jx + jz * jz) / M;
      if (jolt < 0.12 && FFB_HIT * hit > 0.03) { phJ = 0; joltSg = lat < 0 ? -1 : 1; }
      jolt = Math.min(0.9, jolt + FFB_HIT * hit);
      st.vx += (jx * c + jz * s) / M;
      st.vy += lat / M;
      st.r += ((px - st.x) * jz - (pz - st.z) * jx) / IZ;
      st.speed = Math.sqrt(st.vx * st.vx + st.vy * st.vy);
    }

    return { state: st, reset, step, applyImpulse };
  };
})();
