/* ESTELA — physics.js
 * Auto del jugador: bicicleta de 2 ejes con velocidad de rueda propia por eje, Pacejka con slip combinado,
 * sensibilidad a la carga, aero, transferencia longitudinal, motor + embrague + caja de 10.
 *
 * Signos: positivo = derecha (steer, r, vy, ay, slip, ffb). Paso fijo pensado para dt = 1/600.
 * Motor: car.reset(x, z, psi, { engine: false }) lo deja apagado y en N; car.setEngine(true, flare) lo enciende (queda en N,
 * en ralentí); car.setEngine(false) lo apaga. state.engineOn es solo lectura. reset sin opciones: 1ª y encendido.
 * car.state es la única copia de x, z, psi, vx, vy, r: se puede escribir desde afuera entre pasos.
 * slipF/slipR: ángulo con que la goma se desliza (+ = hacia la derecha), o sea negativo en curva a la derecha.
 * Cajas: NG.GEARBOXES[bodyId] = { type: 'auto' | 'seq' | 'h', gears, top: [m/s al corte por marcha], eq }. car.setGearbox(bodyId).
 * Entradas de la H: input.hGear (-1 = R, 0 = N, 1..6), input.clutch (1 = a fondo); input.assist = true la maneja con levas.
 * Sin setGearbox: caja de 10 y manda input.auto, como siempre. state.gearEq: la marcha llevada a la caja de 10.
 * Automáticas: convertidor de par y cambios que deslizan. state.slip (0..1) = cuánto patina el convertidor, state.shifting (0..1..0) =
 * cambio en curso, state.lockup (0..1) = convertidor bloqueado. Selector con las levas, parado: D <-> N <-> R. En D camina sola.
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

  // --- Una caja por auto ----------------------------------------------------------
  // eq: a qué marcha de la caja de 10 equivale (con decimales); de ahí salen el mapa de motor y los sacudones.
  // Todas terminan en la misma marcha larga: cambia el escalonamiento, no la punta.
  function gearEq(v) {
    if (v <= VTOP[0]) return 1;
    for (let i = 1; i < GEARS; i++) if (v <= VTOP[i]) return i + (v - VTOP[i - 1]) / (VTOP[i] - VTOP[i - 1]);
    return GEARS;
  }
  function box(type, top, cut) {             // cut: s de corte al cambiar (0 = CAR.shiftTime); en las automáticas, lo que dura el cambio
    const n = top.length, b = { type, gears: n, top, cut: cut || 0, eq: [0], up: new Float64Array(n + 1),
      ratio: new Float64Array(n + 1), mapT: new Float64Array(n + 1), mapTau: new Float64Array(n + 1), mapExp: new Float64Array(n + 1) };
    for (let g = 0; g <= n; g++) {
      const e = g ? gearEq(top[g - 1]) : 0, i = Math.min(Math.floor(e), GEARS - 1), f = e - i;
      b.eq[g] = e;
      if (g) b.ratio[g] = RPM_MAX * RPM * RW / top[g - 1];
      b.mapT[g] = MAP_T[i] + (MAP_T[i + 1] - MAP_T[i]) * f;
      b.mapTau[g] = MAP_TAU[i] + (MAP_TAU[i + 1] - MAP_TAU[i]) * f;
      b.mapExp[g] = MAP_EXP[i] + (MAP_EXP[i + 1] - MAP_EXP[i]) * f;
    }
    // automática, con poco gas: rpm a las que sube, justas para que la marcha siguiente no quede ahogada
    for (let g = 1; g < n; g++) b.up[g] = Math.max(5800, 4400 * b.ratio[g] / b.ratio[g + 1]);
    return b;
  }

  // Torque a fondo (N·m de cigüeñal, ya con pérdidas de transmisión), cada 500 rpm desde 3000
  const TQ0 = 3000, TQD = 500;
  const TQ = Float64Array.from([
    300, 350, 410, 470, 525, 575, 615, 645, 665, 680, 688, 692, 692, 690, 685, 676, 648, 614, 574, 524]);

  // Mapa de motor por marcha (índice = marcha, 0 = N/R): tope de torque y respuesta (s) más mansos abajo.
  const MAP_T = Float64Array.from([0.60, 0.82, 0.90, 0.98, 1, 1, 1, 1, 1, 1, 1]);
  const MAP_TAU = Float64Array.from([0.05, 0.14, 0.14, 0.11, 0.07, 0.04, 0.03, 0.03, 0.03, 0.03, 0.03]);
  const MAP_EXP = Float64Array.from([1.1, 1.2, 1.25, 1.2, 1.1, 1.05, 1, 1, 1, 1, 1]);
  const BOXES = NG.GEARBOXES = {
    formula: box('seq', VTOP),                                  // la de siempre
    larga: box('h', [50, 70, 89, 107, 124]),
    carga: box('seq', [46, 63, 80, 96, 110, 124]),
    cuna: box('h', [47, 66, 86, 105, 124]),
    barqueta: box('h', [54, 79, 102, 124]),                     // 1971: cuatro y a otra cosa
    guadana: box('seq', [44, 60, 77, 94, 109, 124]),
    verdugo: box('seq', [43, 58, 73, 87, 100, 112, 124]),
    yunque: box('auto', [55, 80, 103, 124], 0.55),              // cambia largo y pesado
    sable: box('seq', [48, 68, 88, 106, 124]),
    nacht: box('auto', [50, 71, 91, 108, 124], 0.46),
    mistral: box('h', [44, 61, 78, 94, 109, 124]),
    orca: box('auto', [48, 68, 88, 106, 124], 0.38)             // la más rápida de las tres
  };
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
  // --- Motor suelto: apagado, encendido y punto muerto (garage) -----------------
  const N_IE = 0.16;                        // inercia en vacío: sube a fondo en ~0.4 s y cae en ~1.3 s
  const N_TQ = 0.6;                         // parte del torque que usa para girar en vacío
  const START_T = 0.22, START_FLARE = 4000; // s que tarda en agarrar; rpm de más del primer rugido (flare = 1)
  const START_JOLT = 0.22;                  // sacudida del volante al agarrar
  const N_SYNC = 0.05, N_SHIFT = 0.12;      // al poner marcha desde N: las vueltas bajan suave (s) mientras entra (s)
  const N_GO = 0.6, N_HOLD = 0.8;           // automático en N: gas y tiempo sostenido (sin freno) para salir solo
  const SOFT = 0.6, SOFT_T = 5, SOFT_V0 = 9, SOFT_V1 = 26;   // saliendo de N: recorte de torque, y cuándo se va (s, m/s)
  // --- Palanca en H y embrague a pie ----------------------------------------------
  const H_CLUTCH = 1150;                    // N·m del disco con el pedal suelto
  const H_OPEN = 0.62, H_SHUT = 0.18;       // pedal: desde acá está despegado (y entra la marcha) / hasta acá, pegado del todo
  const H_SYNC = 0.06;                      // sin embrague entra igual si las vueltas están a menos de esta fracción
  const H_BACK = 0.45;                      // parte del agarre trasero que puede usar el motor cuando las ruedas lo arrastran
  const H_LOW = 3000, H_BITE = 3300, H_FULL = 1200;   // rpm: piso ahogado, y desde dónde (y en cuánto) agarra el disco: no se cala
  const H_LUG = 0.55, H_LUG_HZ = 5;         // ahogado y con gas tironea: parte del torque que se pierde, y ritmo
  const H_JOLT = 2.5;                       // cuánto excita la transmisión soltar el embrague de golpe
  // --- Automática con convertidor de par ------------------------------------------
  const TC_T = 640, TC_RPM = 3400, TC_0 = 3950, TC_EXP = 1.6;   // N·m que carga con el auto clavado a TC_0 + TC_RPM (crece con esa potencia)
  const TC_MAX = 2200, TC_SOFT = 0.2;       // tope de esa carga, y resbalamiento (fracción) por debajo del cual va cediendo
  const TC_MULT = 0.8, TC_COUP = 0.85;      // multiplica el par hasta 1.8x clavado; deja de hacerlo cuando la turbina va al 85 %
  const TC_GRIP = 0.66, TC_TRAC = 0.92;     // partes del agarre trasero: hasta dónde multiplica, y tope del par del motor
  const TC_IE = 0.22;                       // inercia del motor con el convertidor lleno: las vueltas suben, no saltan
  const TC_LOCK = 300, TC_LOCK_T = 0.9;     // bloqueo: N·m por rad/s, y s que tarda en cerrarse
  const TC_IDLE = 3850;                     // rpm en D con el freno pisado: apenas cargado
  const TC_IN = 1.0;                        // s que tarda en tomar del todo al pasar de N a D o R: acelerado, no pega el salto
  const CREEP = 700, CREEP_V = 2.4;         // N con que camina sola, y m/s a los que deja de empujar
  const KICK_T = 0.2, LOAD_T = 0.9;         // s de demora del kickdown, y memoria del pie: al soltar no cambia enseguida
  const DIP = 0.28;                         // par que afloja en la mitad del cambio
  const CLUTCH = 1400;                  // N·m máximos de embrague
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
      x: 0, z: 0, psi: 0, vx: 0, vy: 0, r: 0, speed: 0, gear: 1, gearEq: 1, rpm: RPM_IDLE, steer: 0, throttle: 0, brake: 0,
      ax: 0, ay: 0, slipF: 0, slipR: 0, satF: 0, satR: 0, lockF: 0, lockR: 0, spinR: 0, ffb: 0, shiftT: 0,
      shunt: 0, shuntRpm: 0,
      gearbox: BOXES.formula, clutch: 0,             // caja en uso { type, gears, top }; embrague a pie (1 = a fondo, solo en H)
      slip: 0, shifting: 0, lockup: 0,               // automáticas, 0..1 (ver arriba)
      refused: false,                               // la palanca está en una marcha que no entró: la caja quedó en N
      engineOn: true,                                // solo lectura: se cambia con setEngine() o reset()
      bump: 0, bumpPitch: 0, bumpRoll: 0, kerb: 0   // piso: m/s² (+ arriba), rad/s² (+ trompa arriba), rad/s² (+ baja la derecha), 0..1
    };

    let wF = 0, wR = 0;          // rad/s de rueda por eje
    let we = RPM_IDLE * RPM;     // rad/s de motor
    let thr = 0;                 // acelerador con respuesta de motor
    let axF = 0;                 // ax filtrada para la transferencia de carga
    let gn = G0;                 // gN filtrada
    let queued = 0;              // cambio pedido durante el corte
    let sinceShift = 1, limT = 0;
    let starting = 0;            // rad/s a los que llega el encendido en curso (0 = no está arrancando)
    let goT = 0, fromN = false, gentle = 0;   // N: tiempo con el gas pisado, marcha entrando desde N, salida suave (1..0)
    let bx = BOXES.formula, boxed = false;    // caja en uso; ¿ya la eligieron con setGearbox?
    let was = 0, calm = false, phH = 0;       // H: última marcha puesta, primera salida desde el garage, fase del tironeo
    // automática: relación del momento, de cuál viene, avance y duración del cambio, acople desde N, bloqueo, pie filtrado, espera del kickdown
    let rNow = 0, r0 = 0, gPrev = 1, prog = 1, span = 0.4, cpl = 1, lk = 0, foot2 = 0, kickT = 0;
    let shA = 0, shW = 0;        // torsión: ángulo y velocidad relativa (en la rueda)
    let tClutch = 0;             // N·m que pasa el disco (en el motor)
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
        return -over * SH_DOWN * (1 + u) * (st.throttle > 0.5 ? 0.6 : 1) * (1.12 - 0.05 * bx.eq[to]);
      }
      const k = q < 0.34 ? 0.75 + 0.25 * u : q < 0.67 ? 0.3 + 0.2 * u : 0.08 * u;
      return SH_UP * k * (0.35 + 0.65 * st.throttle) * (1.05 - 0.05 * bx.eq[to]);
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

    function ratio(g) { return g < 0 ? RATIO_R : bx.ratio[g]; }

    // Se llama al elegir auto y antes de reset(). Devuelve la caja; un id desconocido usa la de formula.
    function setGearbox(id) {
      bx = BOXES[id] || BOXES.formula; boxed = true;
      st.gearbox = bx; st.refused = false; queued = 0; was = 0;
      if (st.gear > bx.gears) st.gear = bx.gears;
      calmBox();
      return bx;
    }

    function calmBox() {         // automática sin nada en curso
      rNow = r0 = st.gear === 0 ? 0 : ratio(st.gear); gPrev = st.gear; prog = cpl = 1; lk = foot2 = kickT = 0;
      st.slip = st.shifting = st.lockup = 0;
    }

    // Automática: pone la marcha sin cortar; la relación se desliza de una a otra. Desde N el convertidor toma de a poco.
    function slide(g) {
      const from = st.gear;
      goT = kickT = limT = 0; sinceShift = 0;
      if (g !== 0) {
        if (from > 0 && g > 0) { r0 = rNow; gPrev = from; prog = 0; span = bx.cut * (1.1 - 0.25 * st.throttle); }
        else { rNow = r0 = ratio(g); gPrev = g; prog = 1; cpl = 0; if (Math.abs(st.vx) < 3) gentle = 1; }
      } else prog = 1;
      st.gear = g;
    }

    function gearFor(v, rpm, lo) {           // la marcha más corta que a esa velocidad no pasa de rpm
      let g = lo;
      while (g < bx.gears && v * bx.ratio[g] / (RW * RPM) > rpm) g++;
      return g;
    }

    function selector(dir) {                 // R - N - D con las levas; andando no hacen nada
      const g = st.gear;
      if (dir > 0) {
        if (g < 0) { if (st.vx > -3) slide(0); }
        else if (g === 0) slide(gearFor(Math.max(0, st.vx), 9000, 1));
      } else if (Math.abs(st.vx) < 3) {
        if (g > 0) slide(0); else if (g === 0) slide(-1);
      }
    }

    // Caja de calle: con poco gas sube temprano, a fondo estira, y si se pisa de golpe baja una o dos con una demora corta.
    function streetBox(dt, throttle, brake) {
      const g = st.gear;
      foot2 += (throttle - foot2) * Math.min(1, dt / (throttle > foot2 ? 0.05 : LOAD_T));
      if (g === 0) {
        goT = throttle > N_GO && brake < 0.1 ? goT + dt : 0;
        if (goT > N_HOLD || (throttle > 0.05 && st.vx > 3)) selector(1);
        return;
      }
      if (g < 0 || prog < 1) return;
      const v = Math.max(0, st.vx), k = bx.ratio[g] / (RW * RPM), road = v * k;
      limT = we > 12250 * RPM ? limT + dt : 0;
      if (g < bx.gears && brake < 0.05 && sinceShift > span + 0.35) {
        const up = bx.up[g] + (11700 - bx.up[g]) * Math.pow(Math.min(1, foot2 / 0.9), 2.2);
        // se adelanta un poco: mientras la marcha entra, el auto sigue acelerando
        if (road + Math.max(0, axF) * 0.12 * k > up || (limT > 0.3 && road > 6500)) { slide(g + 1); return; }
      }
      if (g === 1) return;
      let to = g;
      if (brake > 0.1) to = Math.min(g, gearFor(v, 8000, 1));        // frenando va bajando, sin apuro
      else if (throttle > 0.6) {
        const most = 5200 + 4800 * (throttle - 0.6) / 0.4;
        to = Math.min(g, gearFor(v, most, Math.max(1, g - 2)));
        kickT = to < g ? kickT + dt : 0;
        if (kickT < KICK_T) to = g;
      } else { kickT = 0; if (road < 4080) to = g - 1; }
      if (to < g && sinceShift > span + 0.1) slide(to);
    }

    function engage(g) {
      miss = pickMiss(st.gear || was, g); was = 0;
      we += shW * ratio(st.gear); shA = shW = 0;     // embrague abierto: el motor se queda con lo que traía
      fromN = st.gear === 0 && Math.abs(st.vx) < 3;
      if (fromN) gentle = 1;
      goT = 0;
      st.gear = g; st.shiftT = fromN ? N_SHIFT : bx.cut || CAR.shiftTime; sinceShift = 0; limT = 0;
    }

    // Saca la marcha: el motor queda suelto con las vueltas que traía.
    function toN() {
      we += shW * ratio(st.gear); shA = shW = 0;
      was = st.gear; st.gear = 0; goT = 0;
    }

    // La caja sigue a la palanca. Con embrague a pie la marcha entra si está pisado, o sola cuando las vueltas coinciden;
    // si no, queda en N y vuelve a probar en cada paso. Sin pedal (foot = false) el embrague es automático.
    function leverBox(lever, foot, pedal) {
      let g = Math.round(lever);
      if (g > bx.gears || g < -1) g = 0;     // esa marcha no existe en este auto
      st.refused = false;
      if (g === st.gear) return;
      if (g === 0) { toN(); return; }
      const Gr = ratio(g), goal = wR * Gr;
      const bad = g < 0 ? st.vx > 3 : st.vx < -3;          // R andando para adelante, o al revés
      if (!foot && !bad && Math.abs(goal) <= RPM_MAX * RPM * 1.005) { engage(g); return; }
      if (st.gear !== 0) toN();
      const d = we - goal, near = goal > RPM_IDLE * RPM && Math.abs(d) < H_SYNC * goal;
      if (!foot || bad || !(pedal >= H_OPEN || near)) { st.refused = true; return; }
      if (pedal < H_OPEN) { shA = 0; shW = d / Gr; we = goal; }           // entró sin embrague: lo que falta lo absorbe la transmisión
      if (calm) { calm = false; if (Math.abs(st.vx) < 3) gentle = 1; }    // saliendo del garage, el motor viene manso
      st.gear = g; sinceShift = 0; miss = 0; wasCut = false; teLP = 0;
    }

    // Motor: false = se apaga (cae solo a 0 rpm, queda en N, sin gas ni cambios); true = agarra ya, en N, y queda en ralentí.
    // flare (0..1): cuánto se pasa de vueltas al agarrar antes de asentarse.
    function setEngine(on, flare) {
      on = !!on;
      if (on === st.engineOn) return;
      st.engineOn = on;
      queued = 0; goT = 0; thr = 0; gentle = 0; fromN = false; miss = 0; wasCut = false;
      shA = shW = 0; st.gear = 0; st.shiftT = 0; was = 0; calm = on; st.refused = false;
      if (on) {
        starting = (RPM_IDLE + START_FLARE * clamp(flare || 0, 0, 1)) * RPM;
        phJ = 0; jolt = Math.min(0.9, jolt + START_JOLT);
      } else starting = 0;
    }

    function shift(dir, auto) {
      const g = st.gear;
      if (dir > 0) {
        if (g < 0) engage(auto ? 1 : 0);
        else if (g < bx.gears) engage(g + 1);
      } else if (g > 1) {
        if (Math.abs(st.vx) * bx.ratio[g - 1] / RW <= RPM_MAX * RPM * 1.005) engage(g - 1);
      } else if (g >= 0 && Math.abs(st.vx) < 3) {
        engage(auto ? -1 : g - 1);
      }
    }

    function autoBox(dt, throttle, brake) {
      const g = st.gear;
      if (g === 0) {                         // en N se puede acelerar en vacío: sale recién con el gas sostenido y sin freno
        goT = throttle > N_GO && brake < 0.1 ? goT + dt : 0;
        if (goT > N_HOLD || (throttle > 0.05 && Math.abs(st.vx) > 3)) engage(1);
        return;
      }
      if (g < 0) return;
      const k = 1 / (RW * RPM), v = Math.max(0, st.vx);
      const road = v * bx.ratio[g] * k;
      limT = we > 12250 * RPM ? limT + dt : 0;
      const up = 6600 + 5200 * Math.min(1, throttle * 1.25);      // a medio gas cambia antes
      if (g < bx.gears && sinceShift > 0.15 && throttle > 0.05 && brake < 0.05 && (road > up || (limT > 0.3 && road > 6500))) {
        engage(g + 1);
      } else if (g > 1 && sinceShift > 0.13) {
        const low = Math.max(v, wR * RW) * bx.ratio[g - 1] * k;   // patinando no baja
        const hard = brake > 0.05 || throttle > 0.8;
        const lim = g === 2 ? 6000 : hard ? 10300 : 6500;
        if (low < lim) engage(g - 1);
      }
    }

    // opts (opcional): { engine: false } deja el motor apagado y en N; { gear: 0 } en N con el motor en ralentí.
    function reset(x, z, psi, opts) {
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
      starting = goT = gentle = 0; fromN = false;
      was = phH = 0; st.clutch = 0; st.refused = false;
      st.engineOn = !(opts && opts.engine === false);
      if (!st.engineOn) { we = 0; st.rpm = 0; }
      if (!st.engineOn || (opts && opts.gear === 0)) st.gear = 0;
      calmBox(); calm = st.gear === 0; st.gearEq = Math.round(bx.eq[st.gear]);
    }

    function step(dt, input, surface) {
      const smu = surface ? surface.mu : 1, sdrag = surface ? surface.drag || 0 : 0;
      const throttle = clamp(input.throttle || 0, 0, 1), brake = clamp(input.brake || 0, 0, 1);
      const auto = boxed ? bx.type === 'auto' : !!input.auto;
      const conv = boxed && auto;            // automática de verdad: convertidor en vez de embrague
      const lever = bx.type === 'h' && !input.assist && Number.isFinite(input.hGear);
      const foot = lever && Number.isFinite(input.clutch), pedal = foot ? clamp(input.clutch, 0, 1) : 0;
      const bite = foot ? smooth(H_OPEN - pedal, 0, H_OPEN - H_SHUT) : 1;     // 0 = despegado, 1 = pegado
      st.clutch = pedal;
      st.throttle = throttle; st.brake = brake;
      // el input llega a ~60 Hz: suavizado corto para no meter escalones en la física ni en el ffb
      st.steer += (clamp(input.steer || 0, -1, 1) * CAR.maxSteer - st.steer) * Math.min(1, dt / 0.012);
      const mg = st.gear > 0 ? st.gear : 0;
      thr += (throttle - thr) * Math.min(1, dt / (throttle < thr ? 0.025 : bx.mapTau[mg]));
      if (throttle === 0 && thr < 1e-4) thr = 0;
      const live = st.engineOn && starting === 0;        // encendido y ya en marcha
      if (!live) thr = 0;

      // --- caja ---
      sinceShift += dt;
      if (gentle > 0 && !(foot && Math.abs(st.vx) < 1)) gentle = Math.abs(st.vx) > SOFT_V1 ? 0 : Math.max(0, gentle - dt / SOFT_T);
      if (!live) queued = 0;
      else if (input.shiftUp) queued = 1; else if (input.shiftDown) queued = -1;
      if (lever) queued = 0;
      if (st.shiftT > 0) {
        st.shiftT = Math.max(0, st.shiftT - dt);
      } else if (conv) {
        if (queued) { selector(queued); queued = 0; } else if (live) streetBox(dt, throttle, brake);
      } else if (lever && live) {
        leverBox(input.hGear, foot, pedal);
      } else if (queued) {
        shift(queued, auto); queued = 0;
      } else if (auto && live) autoBox(dt, throttle, brake);
      const cut = st.shiftT > 0;
      let bell = 0, p01 = 1;                 // cambio en curso: cuánto (0..1..0) y por dónde va (0..1)
      if (conv && st.gear !== 0) {
        prog = Math.min(1, prog + dt / span); cpl = Math.min(1, cpl + dt / TC_IN);
        p01 = prog * prog * (3 - 2 * prog); bell = 4 * p01 * (1 - p01);
        rNow = r0 + (ratio(st.gear) - r0) * p01;
      }
      const Gr = conv && st.gear !== 0 ? rNow : ratio(st.gear);
      if (!lever) st.refused = false;
      st.gearEq = st.gear > 0 ? Math.round(bx.eq[p01 < 0.5 ? gPrev : st.gear]) : st.gear;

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
      let fuel = cut ? 0 : Math.pow(thr, bx.mapExp[mg]) * clamp((RPM_MAX + 60 - erpm) / 120, 0, 1);
      if (gentle > 0) fuel *= 1 - SOFT * gentle * (1 - smooth(v, SOFT_V0, SOFT_V1));
      // el freno motor se va con los primeros milímetros de pedal: el gas siempre empuja
      let Te = fuel * torqueMax(erpm) * (p01 < 1 ? bx.mapT[gPrev] + (bx.mapT[mg] - bx.mapT[gPrev]) * p01 : bx.mapT[mg]) * boostAt(vx) - fric * (cut ? 1 : 1 - Math.min(1, thr * 8));
      const loose = Gr === 0;                // sin carga: el pedal elige las vueltas, a fondo llega al corte
      const slack = loose ? 1 : 1 - bite;    // cuánto gira por su cuenta: suelto en N o con el embrague pisado
      if (slack > 0 && !cut) {
        const Te1 = Te, fuel1 = fuel;
        const goal = RPM_IDLE + Math.pow(thr, 0.7) * (RPM_MAX + 300 - RPM_IDLE), d = goal - erpm;
        fuel = thr > 0 ? clamp(d / 1200, 0, 1) * (0.25 + 0.75 * thr) * clamp((RPM_MAX + 60 - erpm) / 120, 0, 1) : 0;
        Te = fuel * torqueMax(erpm) * N_TQ - (45 + 0.007 * erpm) * clamp(-d / 350, 0, 1);
        fuel = Math.max(fuel, 0.5 * thr);    // para el volante: en vacío también se siente el pedal
        if (slack < 1) { Te = Te1 + (Te - Te1) * slack; fuel = fuel1 + (fuel - fuel1) * slack; }
      }
      if (foot) {                            // el ralentí se sostiene solo, y ahogado con gas tironea
        phH += dt * H_LUG_HZ; phH -= Math.floor(phH);
        if (!loose) Te *= 1 - H_LUG * bite * (1 - smooth(erpm, 3900, 5000)) * Math.min(1, thr * 3) * (0.5 - 0.5 * Math.cos(TAU2 * phH));
        Te += clamp((RPM_IDLE - erpm) * 0.5, 0, 300);
      }
      if (conv && !loose) {
        if (Te > 0) Te = Math.min(Te * (1 - DIP * bell), TC_TRAC * capR * MUX * RW / Math.abs(Gr));
        if (thr === 0 && erpm < RPM_IDLE + 50) Te += clamp((TC_IDLE - erpm) * 0.5, -40, 300);     // ralentí en D
        // se bloquea andando, con más vueltas cuanto más gas; se abre para cambiar o si el pie pide de golpe
        const tr = vx * Gr / (RW * RPM), lo = (st.gear === 1 ? 8000 : 4700 + 2300 * throttle) - 500 * lk;
        const shut = bell === 0 && st.gear > 0 && sinceShift > 0.2 && tr > lo ? 1 : 0;
        lk += (shut - lk) * Math.min(1, dt / (shut ? TC_LOCK_T : 0.1));
      }
      const ie = loose ? N_IE : conv ? TC_IE + (IE - TC_IE) * lk : foot ? N_IE + (IE - N_IE) * bite : IE;
      if (!live) { fuel = 0; Te = 0; }
      let capC = 0;
      if (!cut && Gr !== 0 && !conv) {
        const c = clamp((erpm - RPM_IDLE - 200) / 3500, 0, 1);
        capC = CLUTCH * c * Math.sqrt(c);
        if (foot) {
          const q = clamp((erpm - H_BITE) / H_FULL, 0, 1);
          capC = H_CLUTCH * bite * Math.sqrt(bite) * q * Math.sqrt(q);
          if (thr < 0.02 && erpm < RPM_IDLE + 200 && we > Gr * wR) capC = Math.min(capC, 12);   // sin gas apenas se arrastra
        }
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
      const Tdrv = foot ? clamp(tClutch, -capC, capC) : Te;
      if (cut || Gr === 0 || conv) { shA = shW = 0; teLP = Te; }
      else {
        const Iq = SH_I0 + SH_IE * Gr * Gr;
        // rodando, el embrague automático que todavía patina un poco también deja pasar el sacudón (largando de parado, no)
        const held = locked || Gr * wR > RPM_IDLE * RPM || (foot && bite > 0);
        if (held) {
          // con embrague a pie lo que llega a la transmisión es lo que pasa el disco: soltarlo de golpe la sacude
          const dT = Tdrv - teLP, jolt = (st.gear > 0 ? clamp(1.3 - 0.13 * bx.eq[st.gear], 0.2, 1) : 0.5) * (foot ? H_JOLT : 1);
          shW += dt * SH_THR * jolt * Gr * dT / Iq;
          if (Tdrv * tePrev < 0) shW += SH_LASH * jolt * Gr * dT / Iq;
        }
        teLP += (Tdrv - teLP) * Math.min(1, dt / SH_TAU);
        const dec = locked ? 2 * SH_DEC : held ? 3 * SH_DEC : 30;
        shW += dt * (-SH_K * shA / Iq - dec * shW);
        shA += dt * shW;
        if (Math.abs(shA) + Math.abs(shW) < 1e-5) shA = shW = 0;
        const lim = 0.6 * capC * Math.abs(Gr);
        Tsh = clamp(SH_K * shA + 2 * SH_DEC * Iq * shW, -lim, lim);
      }
      tePrev = Tdrv;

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
      let capB = capC, eb = Te < 0 && capC > 0 ? Math.min(-Te, capC) * Math.abs(Gr) : 0;
      if (foot && capC > 0) {                // ruedas arrastrando al motor: mucho freno, pero sin pasar lo que esa cola aguanta
        capB = Math.min(capC, Math.max(1.3 * Math.abs(Te), H_BACK * capR0 * MUX * RW * Math.sqrt(1 - fyR * fyR) * (1 - 0.8 * tail) / Math.abs(Gr)));
        if (!locked && we < Gr * wR) eb = capB * Math.abs(Gr);
      }
      // Convertidor: acople viscoso implícito (kC, N·m por rad/s de resbalamiento) = bomba + bloqueo. El par de la bomba sale multiplicado.
      let kC = 0, mulC = 1, freeC = 0, creep = 0;
      if (conv && !loose) {
        const wt = Gr * wR, sl = we - wt, top = Math.max(we, wt), way = Gr < 0 ? -1 : 1;
        const x = Math.max(0, top / RPM - TC_0) / TC_RPM;
        const kP = cpl * cpl * Math.min(TC_MAX, TC_T * Math.pow(x, TC_EXP)) / Math.max(Math.abs(sl), TC_SOFT * top, 1);
        const kL = cpl * TC_LOCK * lk * lk * lk, k = kP + kL;
        if (k > 0) {
          let mul = 1;
          if (sl > 0) {
            const grip = TC_GRIP * capR * MUX * RW * Math.sqrt(1 - fyR * fyR) / Math.abs(Gr);
            mul = Math.min(1 + TC_MULT * Math.max(0, 1 - Math.max(0, wt) / (TC_COUP * we)), Math.max(1, grip / (kP * sl + 1)));
          }
          kC = k * ie / (ie + dt * k); mulC = (kP * mul + kL) / k;
        }
        freeC = we + dt * Te / ie;
        creep = way * CREEP * RW * cpl * clamp(1 - way * vx / CREEP_V, 0, 1) * (1 - Math.min(1, brake * 8));
        eb = tClutch < 0 ? -tClutch * Math.abs(Gr) : 0;
        st.slip = clamp(1 - wt / Math.max(we, 1), 0, 1) ; st.shifting = bell; st.lockup = lk;
      } else if (conv) { st.slip = st.shifting = st.lockup = 0; lk = 0; }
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
          const I = IW + Gr * Gr * ie + kR * RW;
          const wl = brakeW((IW * wR + Gr * ie * we + dt * (Te * Gr + Tsh) + kR * uR) / I, dt * TbR * ease(w, uR, v0) / I);
          const Tc = Te - ie * (Gr * wl - we) / dt;
          if (Tc <= capC && Tc >= -capB) { locked = true; tClutch = Tc; w = wl; we1 = Gr * wl; }
        }
        if (conv && !loose) {
          const I = IW + dt * Gr * Gr * kC * mulC + kR * RW;
          w = brakeW((IW * wR + dt * (Gr * kC * mulC * freeC + creep) + kR * uR) / I, dt * TbR * ease(w, uR, v0) / I);
          tClutch = kC * (freeC - Gr * w);
          we1 = we + dt * (Te - tClutch) / ie;
        } else if (!locked) {
          const Tc = tClutch = dw0 >= 0 ? capC : -capB;
          const I = IW + kR * RW;
          w = brakeW((IW * wR + dt * (Tc * Gr + Tsh) + kR * uR) / I, dt * TbR * ease(w, uR, v0) / I);
          we1 = we + dt * (Te - Tc) / ie;
        }
      }
      wR = w; we = we1;
      const FxR = clamp(tSx * (wR * RW - uR), -capR * MUX, capR * MUX);
      const FyR = FyRp = -tSy * vyr;
      const rhoR = tRho;
      if (cut && Gr !== 0) {     // corte: el motor se sincroniza con la marcha nueva (toque de gas / corte)
        we += (clamp(wR * Gr * (1 + miss), RPM_IDLE * RPM, RPM_MAX * RPM) - we) * Math.min(1, dt / (fromN ? N_SYNC : 0.007));
      } else if (!cut) fromN = false;
      if (starting > 0) {                    // agarrando: sube derecho hasta las vueltas del primer rugido
        we += starting * dt / START_T;
        if (we >= starting) { we = starting; starting = 0; }
      } else if (!st.engineOn) we = Math.max(0, we - dt * (150 + 2.5 * we));
      const floor = live ? (foot ? H_LOW : conv && !loose ? TC_IDLE : RPM_IDLE) * RPM : 0;
      we = clamp(we, floor, RPM_MAX * RPM * 1.03);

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

      if ((throttle < 0.02 || loose) && (creep === 0 || loose) && nv < 0.06 && Math.abs(nr) < 0.03) {   // reposo verdadero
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
      const weT = clamp(we + shW * Gr, floor, RPM_MAX * RPM * 1.03);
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
      eng = FEEL.engine * Math.min(1, st.rpm / RPM_IDLE) * (eng * (1 - 0.6 * cutL) + 0.18 * cutL * Math.sin(TAU2 * phL));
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

    return { state: st, reset, step, applyImpulse, setEngine, setGearbox };
  };
})();
