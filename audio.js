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
  if (TUNE.doppler === undefined) TUNE.doppler = 1.5; // 0..3   efecto Doppler de los rivales (1 = física exacta)
  if (TUNE.rivales === undefined) TUNE.rivales = 1;   // 0..2    volumen de los rivales
  if (TUNE.space === undefined) TUNE.space = 1;       // 0..2    reverb y rebote de las paredes
  const KNOBS = ['acorde', 'monstruo', 'desgarro', 'grave', 'resorte', 'rebaje', 'transmision', 'organico', 'envolvente', 'piano', 'banquina'];

  // ---------- un motor por carrocería ----------
  // `formula` es el motor original y no pasa por nada de esto. Las demás son voces propias sobre la misma física
  // (vueltas, carga, retención, sacudón). Todo se puede tocar en vivo: NG.AUDIO_VOICES.cuna.raspa = 0.8 (se lee 1 vez por segundo).
  //
  //  lo, hi     Hz del encendido a 4000 y a 12500 rpm: el registro del motor y cuánto recorre
  //  cil        fuerza de cada cilindro (desvío), su atraso y su bancada: la cantidad y el orden dan el ronquido
  //  notas      el acorde. r: relación con el encendido (número, o lista de ralentí a corte); a: volumen de ralentí a corte;
  //             suelto: cuánto queda sin carga; freno: cuánto suma reteniendo; h: [2.º, 3.er armónico]; pan;
  //             limpio: 1 = por fuera de la saturación (órgano), 0 = choca con las demás; mom: volumen extra en su momento
  //  ventana    [Hz, octavas]: solo suena lo que cae ahí adentro (tono de Shepard: sube sin subir)
  //  gruñe      qué dos notas se multiplican para el gruñido, y cuánto
  //  garganta, nasal, cuello   formantes [Hz, Q] y vol. de la garganta
  //  turbo      f0→f1 Hz, segundos para cargar y descargar, nivel soplando y del suspiro al soltar (tonal, sin ruido);
  //             respira: cuánto inhala y exhala, sin compás (0..1)
  //  coro       el momento especial. marchas, v (m/s), x (0..1 de vueltas): dónde se abre (trapecios); carga: [sin gas, a fondo];
  //             freno: 1 = canta reteniendo; hz: por m/s (atado a la ruta) u 0 (atado al motor); notas y volúmenes
  //  dientes    transmisión: Hz por m/s del final, relación del tercer tono, par por marcha y nivel
  //  dbF, dbS   ajuste de nivel de ralentí a corte, a fondo y suelto (dB, medido para que todas suenen igual de fuerte)
  const VOICE_IDS = ['formula', 'larga', 'carga', 'cuna', 'barqueta', 'guadana', 'verdugo', 'yunque', 'sable', 'nacht', 'mistral', 'orca'];
  const VOICES = (NG.AUDIO_VOICES = {
    formula: { texto: 'V10 original: tercera menor, chillido 5:7:10:12:14 en 9.ª y 10.ª. No se ajusta desde acá.' },

    // RARO 1. Movimiento contrario: mientras el motor sube, dos voces BAJAN por escalones justos (4, 3, 2, 3/2… hasta quedar
    // una octava abajo). Se cruzan a medio régimen, y ahí, en 4.ª–6.ª, se arma el coro.
    larga: {
      texto: 'V12 largo: el motor sube y el acorde baja; se encuentran a medio régimen',
      lo: 205, hi: 1130,
      cil: { fuerza: [0.7, -0.2, 0.3, -0.5, 0.1, -0.4, 0.6, -0.3, 0.2, -0.6, 0.3, -0.2], atraso: [0, 0.08, 0.02, 0.12, 0, 0.07, 0.03, 0.1, 0, 0.06, 0.04, 0.09], banco: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1] },
      desparejo: 0.9, filo: 1.15, ronquido: 1, peso: 1.1, brillo: 0.85, raspa: 0.9, pica: 0.45, admision: 1, mecanica: 0.6,
      empuje: 0.85, organo: 0.5,
      notas: [
        { r: 1, a: [0.8, 0.8, 0.85, 0.9, 0.9], suelto: 1, freno: 0, h: [0.2, 0.1], pan: 0 },
        { r: [4, 3.5, 3, 2.5, 2, 1.75, 1.5, 1.5, 1.5, 1.2, 0.9, 0.75, 0.75, 0.6667, 0.5, 0.5], a: [0.5, 0.53, 0.58, 0.64, 0.68, 0.72, 0.8, 0.8, 0.7, 0.08, 0.04, 0.7, 1, 1, 1.05, 1.05], suelto: 0.5, freno: 0.5, h: [0.1, 0.16], pan: -0.35, limpio: 0.35 },
        { r: [6, 5, 4.5, 4, 3, 2.5, 2.25, 2.25, 2.25, 1.8, 1.4, 1.25, 1.25, 1.2, 1.25, 1.25], a: [0.2, 0.3, 0.4, 0.45, 0.5, 0.3, 0.5, 0.6, 0.6, 0.6], suelto: 0.3, freno: 0.35, h: [0.1, 0], pan: 0.45, limpio: 0.7 },
        { r: 0.5, a: [0.7, 0.5, 0.35, 0.3, 0.3], suelto: 1, freno: 0.5, h: [0.3, 0.2], pan: 0 },
      ],
      gruñe: [0, 1, 0.8],
      garganta: { f: [[105, 0.8], [240, 1.2], [470, 1.7], [980, 1.6], [2300, 1.4]], v: [1, 1.1, 1.1, 1, 0.8] }, nasal: [[390, 2.4], [820, 3]], cuello: [[1750, 4], [2700, 3.5]],
      coro: { marchas: [4, 6], v: [36, 42, 60, 68], x: [0.25, 0.36, 0.64, 0.76], carga: [0.25, 1], freno: 0, hz: 5.5, notas: [1, 1.5, 2.25, 3, 4.5], vol: [0.8, 1, 0.8, 0.6, 0.35], h: [0.12, 0.05], nivel: 0.12 },
      dientes: { final: 11, tercero: 2.25, par: [0, 27, 24.75, 22, 19.25, 18.33, 16.5, 16.5, 16.5, 16.5, 16.5], nivel: 0.8 },
      dbF: [-0.6, 2.6, 3.8, 2.9, 3.4, 5, 1.3, 1.6, 4.5], dbS: [1.4, 2.9, -0.3, 3.2, -1.4, 2.6, -0.5, -3.1, -0.6],
    },

    // V8 biturbo de tiro largo: orden de encendido cruzado (galopa), séptima menor ancha, y dos turbos que soplan segundos enteros.
    carga: {
      texto: 'V8 biturbo ancho: menor con séptima, soplido largo; se abre en 8.ª–10.ª por encima de 290 km/h',
      lo: 150, hi: 790,
      cil: { fuerza: [0.8, -0.35, 0.25, 0.55, -0.6, 0.35, -0.55, -0.4], atraso: [0, 0.16, 0.05, 0.02, 0.18, 0, 0.14, 0.09], banco: [0, 1, 0, 0, 1, 0, 1, 1] },
      desparejo: 1, filo: 1.5, ronquido: 1.15, peso: 1.25, brillo: 0.62, raspa: 0.8, pica: 0.4, admision: 0.7, mecanica: 0.5,
      empuje: 1.05, organo: 0.45,
      notas: [
        { r: 1, a: [0.9, 0.95, 1, 1, 1], suelto: 1, freno: 0, h: [0.3, 0.16], pan: 0 },
        { r: 1.5, a: [0.35, 0.55, 0.7, 0.7, 0.65], suelto: 0.4, freno: 0.4, h: [0.15, 0.1], pan: -0.4 },
        { r: 2.4, a: [0.1, 0.35, 0.6, 0.7, 0.7], suelto: 0.2, freno: 0.2, h: [0.12, 0.05], pan: 0.45, limpio: 0.6 },
        { r: 3.6, a: [0, 0.1, 0.25, 0.38, 0.42], suelto: 0.1, freno: 0.1, h: [0.1, 0], pan: -0.55, limpio: 1, mom: 0.25 },
        { r: 0.5, a: [0.9, 0.75, 0.6, 0.5, 0.45], suelto: 1, freno: 0.6, h: [0.35, 0.25], pan: 0 },
      ],
      gruñe: [0, 4, 1],
      garganta: { f: [[88, 0.8], [190, 1.1], [390, 1.5], [860, 1.5], [1900, 1.3]], v: [1.1, 1.3, 1.3, 0.9, 0.55] }, nasal: [[310, 2.2], [690, 2.8]], cuello: [[1300, 3.5], [2250, 3]],
      turbo: { f0: 210, f1: 940, carga: 0.75, descarga: 1.5, nivel: 0.045, suspiro: 0.075, quinta: 0.45 },
      coro: { marchas: [8, 10], v: [76, 84, 118, 140], x: [0.3, 0.42, 2, 3], carga: [0, 1], freno: 0, hz: 4.6, notas: [1, 1.2, 1.5, 1.8, 2.4, 3.6], vol: [0.8, 0.7, 0.9, 0.7, 0.6, 0.4], h: [0.15, 0.08], nivel: 0.115 },
      dientes: { final: 9.2, tercero: 1.8, par: [0, 25, 22, 19.5, 18.4, 16.6, 15.3, 14.7, 13.8, 13.8, 13.8], nivel: 0.75 },
      dbF: [-1, -2.1, 1.4, 2.8, 2.1, 1.5, 0.6, -0.3, 1.4], dbS: [-1.1, -2.4, -0.7, -0.1, 1.1, -0.7, -3.3, -5.5, -2.2],
    },

    // Rotativo de cuatro rotores: encendidos parejos como una sierra, casi todo armónicos impares, cuartas apiladas. Aúlla.
    cuna: {
      texto: 'Rotativo aullador: cuartas apiladas, timbre de sierra; se desata en la zona roja de 4.ª a 7.ª',
      lo: 300, hi: 1700,
      cil: { fuerza: [0.35, -0.1, 0.12, -0.3, 0.25, -0.05, 0.08, -0.35], atraso: [0, 0.03, 0.01, 0.05, 0, 0.04, 0.01, 0.03], banco: [0, 1, 1, 0, 0, 1, 1, 0] },
      desparejo: 0.75, filo: 0.62, ronquido: 0.9, peso: 0.75, brillo: 1.25, raspa: 1.25, pica: 0.45, admision: 1.3, mecanica: 0.8,
      empuje: 1.45, organo: 0.35,
      notas: [
        { r: 1, a: [1, 1, 1, 0.95, 0.9], suelto: 1, freno: 0.2, h: [0.05, 0.4], pan: 0 },
        { r: 1.33333, a: [0.3, 0.5, 0.75, 0.8, 0.75], suelto: 0.35, freno: 0.5, h: [0, 0.3], pan: 0.35 },
        { r: 1.77778, a: [0, 0.12, 0.35, 0.5, 0.5], suelto: 0.1, freno: 0.3, h: [0, 0.15], pan: -0.45, limpio: 0.4 },
        { r: 2.66667, a: [0, 0, 0.08, 0.16, 0.2], suelto: 0, freno: 0, h: [0, 0], pan: 0.5, limpio: 1, mom: 0.35 },
        { r: 0.5, a: [0.6, 0.45, 0.3, 0.2, 0.2], suelto: 1.2, freno: 0.8, h: [0, 0.45], pan: 0 },
      ],
      gruñe: [0, 1, 1.1],
      garganta: { f: [[150, 0.8], [360, 1.4], [760, 2], [1500, 1.8], [3000, 1.5]], v: [0.8, 0.9, 1.2, 1.25, 1.1] }, nasal: [[560, 3], [1240, 3.6]], cuello: [[2500, 4.5], [3700, 3.5]],
      coro: { marchas: [4, 7], v: [0, 1, 200, 201], x: [0.66, 0.8, 2, 3], carga: [0, 1], freno: 0, hz: 0, notas: [0.5, 0.66667, 0.88889, 1.33333, 1.77778], vol: [0.8, 1, 0.8, 0.6, 0.4], h: [0, 0.2], nivel: 0.115 },
      dientes: { final: 14.5, tercero: 2.66667, par: [0, 38, 34, 29, 25.8, 25.8, 21.75, 21.75, 19.33, 19.33, 19.33], nivel: 0.9 },
      dbF: [3.1, -0.6, 0.4, -0.6, 0.6, 2, -0.3, -1.3, -0.9], dbS: [6.8, 2.9, 0.3, 2.3, 3.7, 5.5, 1.3, -1.6, -3.1],
    },

    // RARO 2. Tono de Shepard: octavas y quintas que entran por abajo y se van por arriba. Las vueltas suben y suben y nunca
    // llega a ningún lado; un cambio de marcha no lo hace caer, lo reacomoda.
    barqueta: {
      texto: 'Escalera infinita: sube siempre y nunca llega; a media carga en 3.ª–5.ª se abre en vidrio',
      lo: 240, hi: 1500,
      cil: { fuerza: [0.8, -0.5, 0.4, -0.7, 0.5, -0.5], atraso: [0, 0.14, 0.03, 0.17, 0.02, 0.1], banco: [0, 1, 0, 1, 0, 1] },
      desparejo: 1.05, filo: 1.2, ronquido: 0.72, peso: 1.15, brillo: 0.8, raspa: 1.35, pica: 0.35, admision: 0.8, mecanica: 0.35,
      empuje: 0.75, organo: 0.8,
      ventana: [480, 0.95],
      notas: [
        { r: 0.25, a: [1.2], suelto: 0.75, freno: 0.5, h: [0.2, 0.12], pan: 0 },
        { r: 0.5, a: [1.2], suelto: 0.75, freno: 0.5, h: [0.15, 0.1], pan: 0 },
        { r: 1, a: [1.2], suelto: 0.75, freno: 0.5, h: [0.1, 0.08], pan: 0 },
        { r: 2, a: [1.2], suelto: 0.6, freno: 0.4, h: [0, 0], pan: 0 },
        { r: 0.375, a: [0.85], suelto: 0.4, freno: 0.5, h: [0.12, 0], pan: -0.6, limpio: 0.5 },
        { r: 0.75, a: [0.85], suelto: 0.4, freno: 0.5, h: [0.12, 0], pan: 0.6, limpio: 0.5 },
        { r: 1.5, a: [0.85], suelto: 0.4, freno: 0.5, h: [0.1, 0], pan: -0.6, limpio: 0.5 },
        { r: 3, a: [0.85], suelto: 0.3, freno: 0.3, h: [0, 0], pan: 0.6, limpio: 0.5 },
      ],
      gruñe: [1, 2, 0.9],
      garganta: { f: [[98, 0.9], [225, 1.3], [430, 1.8], [1120, 1.7], [2500, 1.4]], v: [1.1, 1.1, 1, 1, 0.8] }, nasal: [[420, 2.8], [900, 3.4]], cuello: [[1600, 4.5], [2600, 4]],
      coro: { marchas: [3, 5], v: [24, 30, 58, 68], x: [-2, -1, 2, 3], carga: [1, 0.3], freno: 0, hz: 9, notas: [1, 1.125, 1.5, 2, 2.25, 3], vol: [0.8, 0.6, 0.9, 0.6, 0.5, 0.4], h: [0, 0.03], nivel: 0.135 },
      dientes: { final: 9, tercero: 3, par: [0, 27, 24, 20.25, 18, 18, 13.5, 13.5, 13.5, 12, 12], nivel: 0.7 },
      dbF: [2.6, 2.1, 2.2, 2.5, 3.5, 3.1, 1.8, 1.9, 3.2], dbS: [3.9, 1.5, 1.1, 1.7, 2.9, 2, 0, 1, 4],
    },

    // V12 atmosférico: acorde mayor abierto, luminoso, con un pedal oscuro abajo. El momento: 7.ª (y sus vecinas) a 200–250 km/h.
    guadana: {
      texto: 'V12 atmosférico: mayor abierto con pedal grave; entre 200 y 250 km/h, en 6.ª–8.ª, el coro se queda quieto y el motor canta encima',
      lo: 250, hi: 1480,
      cil: { fuerza: [0.6, -0.3, 0.2, -0.5, 0.35, -0.2, 0.5, -0.4, 0.1, -0.45, 0.4, -0.3], atraso: [0, 0.1, 0.02, 0.09, 0.01, 0.12, 0, 0.08, 0.03, 0.1, 0.02, 0.07], banco: [0, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0] },
      desparejo: 0.85, filo: 0.9, ronquido: 0.95, peso: 1, brillo: 1.1, raspa: 0.85, pica: 0.4, admision: 1.5, mecanica: 0.6,
      empuje: 0.8, organo: 0.7,
      notas: [
        { r: 1, a: [0.9, 0.95, 1, 1, 1], suelto: 1, freno: 0, h: [0.22, 0.1], pan: 0 },
        { r: 1.5, a: [0.35, 0.5, 0.6, 0.65, 0.65], suelto: 0.45, freno: 0.4, h: [0.15, 0], pan: -0.4, limpio: 0.3 },
        { r: 2.5, a: [0, 0.18, 0.38, 0.45, 0.42], suelto: 0.15, freno: 0.1, h: [0.08, 0], pan: 0.5, limpio: 1, mom: 0.25 },
        { r: 2, a: [0.3, 0.35, 0.4, 0.4, 0.35], suelto: 0.3, freno: 0.2, h: [0.1, 0], pan: 0.2, limpio: 0.5 },
        { r: 0.5, a: [0.7, 0.6, 0.55, 0.5, 0.5], suelto: 1, freno: 0.6, h: [0.3, 0.15], pan: 0 },
        { r: 0.75, a: [0, 0.15, 0.3, 0.35, 0.35], suelto: 0.6, freno: 0.6, h: [0.1, 0], pan: -0.2, limpio: 0.5 },
      ],
      gruñe: [0, 1, 0.8],
      garganta: { f: [[112, 0.8], [285, 1.2], [600, 1.7], [1350, 1.6], [2900, 1.4]], v: [0.9, 1, 1.1, 1.05, 1] }, nasal: [[500, 2.6], [1010, 3.2]], cuello: [[2100, 4], [3400, 3.5]],
      coro: { marchas: [6, 8], v: [47, 55, 71, 80], x: [-2, -1, 2, 3], carga: [0.45, 1], freno: 0, hz: 3.4, notas: [1, 1.5, 2, 2.5, 3.75, 5], vol: [0.9, 0.8, 0.8, 0.9, 0.55, 0.4], h: [0.15, 0.05], nivel: 0.124 },
      dientes: { final: 13.6, tercero: 2.5, par: [0, 34, 34, 27.2, 25.5, 22.1, 20.4, 20.4, 20.4, 17, 17], nivel: 0.8 },
      dbF: [2.7, 1.8, 2.1, 3, 3.2, 0.9, 1.2, -0.1, 0.2], dbS: [4.6, 3.4, 2.3, 0.3, 4.3, 1.3, -0.4, -0.5, 2.4],
    },

    // V10 agudo de carrera corta: quintas huecas una arriba de la otra, sin tercera: ni triste ni alegre, helado. Canta FRENANDO.
    verdugo: {
      texto: 'V10 agudo: quintas huecas; su momento es la retención, de 9000 rpm para arriba',
      lo: 335, hi: 1900,
      cil: { fuerza: [0.9, -0.1, -0.3, -0.7, 0.3, 0.6, -0.1, -0.55, -0.5, 0.4], atraso: [0, 0.15, 0.02, 0.12, 0, 0.18, 0.02, 0.1, 0, 0.14], banco: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1] },
      desparejo: 1, filo: 0.75, ronquido: 0.95, peso: 0.95, brillo: 1.3, raspa: 1.1, pica: 0.4, admision: 1.1, mecanica: 0.9,
      empuje: 1.2, organo: 0.45,
      notas: [
        { r: 1, a: [0.9, 1, 1, 1, 1], suelto: 1, freno: 0.2, h: [0.16, 0.12], pan: 0 },
        { r: 1.5, a: [0.5, 0.7, 0.9, 0.95, 0.9], suelto: 0.5, freno: 0.8, h: [0.1, 0.1], pan: 0.3 },
        { r: 2.25, a: [0, 0.1, 0.3, 0.42, 0.4], suelto: 0.15, freno: 0.5, h: [0, 0], pan: -0.5, limpio: 0.8 },
        { r: 0.5, a: [0.7, 0.55, 0.4, 0.4, 0.4], suelto: 1, freno: 0.9, h: [0.25, 0.25], pan: 0 },
        { r: 0.75, a: [0.2, 0.3, 0.35, 0.4, 0.45], suelto: 0.6, freno: 0.9, h: [0.15, 0.1], pan: -0.3 },
      ],
      gruñe: [0, 1, 1.1],
      garganta: { f: [[125, 0.8], [310, 1.3], [660, 1.9], [1600, 1.7], [3200, 1.5]], v: [0.9, 1, 1, 1.15, 1.15] }, nasal: [[620, 3], [1330, 3.6]], cuello: [[2700, 4.5], [4000, 3.5]],
      coro: { marchas: [2, 10], v: [18, 28, 200, 201], x: [0.42, 0.62, 2, 3], carga: [1, 1], freno: 1, hz: 0, notas: [0.25, 0.375, 0.5, 0.75, 1.125], vol: [0.9, 0.9, 1, 0.8, 0.45], h: [0.25, 0.15], nivel: 0.136 },
      dientes: { final: 15, tercero: 2.25, par: [0, 33.75, 33.75, 30, 25.3, 22.5, 22.5, 20, 20, 20, 20], nivel: 0.9 },
      dbF: [1.9, 0, -0.1, 1.7, 3.4, 1.9, -2.1, -0.1, -1.5], dbS: [2.5, 2.5, 3.3, 4.2, 4.2, 2.4, -2, -1.6, -0.3],
    },

    // Siete litros con un turbo enorme: una octava más abajo que todos, tritono y órgano subterráneo. El momento es abajo:
    // marcha larga, pocas vueltas, a fondo.
    yunque: {
      texto: 'V8 turbo 7 litros: tritono y órgano; su momento es de 4000 a 7000 rpm a fondo en marcha larga',
      lo: 98, hi: 540,
      cil: { fuerza: [1, -0.45, 0.35, -0.6, 0.75, -0.3, 0.2, -0.7], atraso: [0, 0.2, 0.04, 0.13, 0, 0.22, 0.06, 0.15], banco: [0, 0, 1, 0, 1, 1, 0, 1] },
      desparejo: 0.85, filo: 1.9, ronquido: 1.3, peso: 1.4, brillo: 0.5, raspa: 0.85, pica: 0.35, admision: 0.5, mecanica: 0.4,
      empuje: 1.25, organo: 0.6,
      notas: [
        { r: 1, a: [1, 1, 1, 1, 1], suelto: 1, freno: 0, h: [0.4, 0.25], pan: 0 },
        { r: 2.8, a: [0.2, 0.4, 0.6, 0.7, 0.7], suelto: 0.3, freno: 0.4, h: [0.12, 0.06], pan: 0.4, limpio: 0.75 },
        { r: 2, a: [0.5, 0.6, 0.65, 0.6, 0.6], suelto: 0.5, freno: 0.5, h: [0.25, 0.15], pan: -0.3 },
        { r: 5.6, a: [0, 0.08, 0.2, 0.32, 0.36], suelto: 0.1, freno: 0.1, h: [0, 0], pan: -0.5, limpio: 1 },
        { r: 4, a: [0.05, 0.15, 0.28, 0.35, 0.36], suelto: 0.15, freno: 0.2, h: [0.1, 0], pan: 0.2, limpio: 0.6 },
        { r: 0.5, a: [0.7, 0.8, 0.8, 0.7, 0.65], suelto: 1, freno: 0.5, h: [0.5, 0.35], pan: 0 },
      ],
      gruñe: [0, 2, 1.1],
      garganta: { f: [[72, 0.9], [150, 1.1], [330, 1.4], [700, 1.5], [1600, 1.3]], v: [1.2, 1.4, 1.4, 0.95, 0.5] }, nasal: [[260, 2.2], [560, 2.6]], cuello: [[1050, 3.5], [1900, 3]],
      turbo: { f0: 120, f1: 560, carga: 1.3, descarga: 2.4, nivel: 0.05, suspiro: 0.085, quinta: 0.3 },
      coro: { marchas: [4, 10], v: [20, 28, 200, 201], x: [-2, -1, 0.3, 0.46], carga: [0, 1], freno: 0, hz: 0, notas: [0.5, 1, 1.4, 2, 2.8, 4], vol: [1, 0.9, 0.7, 0.7, 0.5, 0.3], h: [0.3, 0.2], nivel: 0.126 },
      dientes: { final: 7.4, tercero: 2.8, par: [0, 20.7, 18.5, 16.3, 14.8, 14.8, 11.1, 11.1, 10.4, 10.4, 10.4], nivel: 0.7 },
      dbF: [-1.9, -2.2, -2.5, -1.9, 1.6, 1.6, -0.6, 0.1, 0.9], dbS: [-1, -0.7, -3.7, -2.1, -1.9, -0.9, -2.6, -6.2, -4.9],
    },

    // Rotativo liso: casi no hay explosiones, es una lengüeta. Solo armónicos impares (1, 3, 5, 7) que se van pasando la posta:
    // cuando el de abajo se cansa ya entró el de arriba, y el grito recorre más de cuatro octavas sin un escalón.
    sable: {
      texto: 'Rotativo liso: un solo grito de armónicos impares que sube sin fin; se abre a fondo de 8000 rpm para arriba en 5.ª–8.ª',
      lo: 145, hi: 1180,
      cil: { fuerza: [0.12, -0.05, 0.06, -0.12, 0.1, -0.04, 0.03, -0.1], atraso: [0, 0.01, 0, 0.02, 0, 0.01, 0, 0.01], banco: [0, 1, 1, 0, 0, 1, 1, 0] },
      desparejo: 0.3, filo: 1.3, ronquido: 0.6, peso: 0.45, brillo: 1.05, raspa: 0.4, pica: 0.2, admision: 0.7, mecanica: 0.25,
      empuje: 1.3, organo: 0.75,
      notas: [
        { r: 1, a: [1.1, 1.05, 0.95, 0.8, 0.65], suelto: 1, freno: 0.3, h: [0, 0.35], pan: 0 },
        { r: 3, a: [0.25, 0.5, 0.72, 0.8, 0.75], suelto: 0.35, freno: 0.5, h: [0, 0.1], pan: 0.25, limpio: 0.35 },
        { r: 5, a: [0.12, 0.35, 0.5, 0.45, 0.3], suelto: 0.15, freno: 0.3, h: [0, 0], pan: -0.45, limpio: 0.7 },
        { r: 7, a: [0.1, 0.28, 0.3, 0.16, 0.05], suelto: 0.05, freno: 0.2, h: [0, 0], pan: 0.6, limpio: 0.9 },
        { r: 0.5, a: [0.75, 0.6, 0.55, 0.55, 0.6], suelto: 1.1, freno: 0.9, h: [0, 0.4], pan: 0 },
      ],
      gruñe: [0, 4, 0.9],
      garganta: { f: [[135, 0.7], [320, 1], [720, 1.2], [1450, 1.3], [2600, 1.2]], v: [0.8, 0.9, 1, 1, 0.8] }, nasal: [[480, 2.4], [1080, 2.8]], cuello: [[1900, 2.5], [3100, 2.5]],
      coro: { marchas: [5, 8], v: [0, 1, 200, 201], x: [0.42, 0.58, 2, 3], carga: [0, 1], freno: 0, hz: 0, notas: [0.5, 1.5, 2.5, 3.5], vol: [0.9, 1, 0.7, 0.45], h: [0, 0.2], nivel: 0.12 },
      dientes: { final: 12, tercero: 2.5, par: [0, 36, 36, 30, 30, 24, 24, 20, 20, 20, 20], nivel: 0.55 },
      dbF: [0.5, -0.6, 1.5, 2.1, 1.5, 0.9, -1.6, 0, -0.2], dbS: [6.1, 5.5, 4.4, 6.1, 2.5, 0.5, -2.4, -4.3, -3.6],
    },

    // V8 biturbo de noche: sexta menor sobre un pedal hondo, todo oscuro, y dos turbos que inhalan y exhalan, cada bocanada distinta.
    nacht: {
      texto: 'V8 biturbo oscuro: sexta menor y turbos que respiran; su momento es a fondo a medio régimen, 140–215 km/h en 5.ª–8.ª',
      lo: 122, hi: 610,
      cil: { fuerza: [0.6, -0.5, 0.45, -0.2, 0.5, -0.6, 0.3, -0.5], atraso: [0, 0.12, 0.02, 0.17, 0.03, 0.14, 0, 0.1], banco: [0, 1, 1, 0, 1, 0, 0, 1] },
      desparejo: 0.8, filo: 2.1, ronquido: 1, peso: 1.35, brillo: 0.42, raspa: 0.6, pica: 0.3, admision: 0.35, mecanica: 0.25,
      empuje: 0.9, organo: 0.75,
      notas: [
        { r: 1, a: [0.9, 0.9, 0.9, 0.9, 0.9], suelto: 1, freno: 0, h: [0.45, 0.2], pan: 0 },
        { r: 1.6, a: [0.4, 0.6, 0.75, 0.8, 0.8], suelto: 0.5, freno: 0.5, h: [0.25, 0.1], pan: -0.35, limpio: 0.8 },
        { r: 2.4, a: [0.25, 0.45, 0.6, 0.65, 0.65], suelto: 0.3, freno: 0.3, h: [0.12, 0], pan: 0.4, limpio: 0.9 },
        { r: 4.8, a: [0, 0.06, 0.14, 0.22, 0.26], suelto: 0.1, freno: 0.1, h: [0, 0], pan: -0.6, limpio: 1 },
        { r: 0.4, a: [1, 0.95, 0.9, 0.85, 0.8], suelto: 1, freno: 0.7, h: [0.5, 0.25], pan: 0 },
      ],
      gruñe: [0, 4, 1.2],
      garganta: { f: [[80, 0.9], [165, 1.2], [300, 1.6], [560, 1.7], [1300, 1.3]], v: [1.3, 1.4, 1.3, 0.8, 0.35] }, nasal: [[240, 2.4], [480, 3]], cuello: [[900, 3], [1500, 3]],
      turbo: { f0: 145, f1: 680, carga: 1.1, descarga: 2.8, nivel: 0.075, suspiro: 0.13, quinta: 0.55, respira: 0.55 },
      coro: { marchas: [5, 8], v: [33, 40, 57, 66], x: [-2, -1, 2, 3], carga: [0.1, 1], freno: 0, hz: 2.4, notas: [1, 1.6, 2, 2.4, 3.2, 4.8], vol: [1, 0.8, 0.7, 0.7, 0.5, 0.3], h: [0.25, 0.1], nivel: 0.11 },
      dientes: { final: 7.2, tercero: 2.4, par: [0, 23, 19.2, 17.28, 14.4, 14.4, 11.52, 11.52, 11.52, 9.6, 9.6], nivel: 0.5 },
      dbF: [-1.6, -2.9, -2.5, 0.9, 1.6, 0.3, -0.7, -0.1, 0.2], dbS: [1, -1.6, -2.8, -0.2, -0.4, -1.7, -4.5, -5.9, -5.4],
    },

    // V12 de 3.5 litros: séptima mayor abierta, cristal tallado; el más agudo de todos, con un hilo grave que lo sostiene.
    mistral: {
      texto: 'V12 3.5 cristalino: séptima mayor, altísimo; se ilumina en 7.ª–9.ª entre 260 y 330 km/h',
      lo: 400, hi: 2250,
      cil: { fuerza: [0.4, -0.2, 0.15, -0.35, 0.25, -0.15, 0.35, -0.3, 0.1, -0.3, 0.3, -0.2], atraso: [0, 0.07, 0.01, 0.06, 0, 0.08, 0.02, 0.05, 0, 0.07, 0.01, 0.05], banco: [0, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0] },
      desparejo: 0.8, filo: 0.6, ronquido: 0.85, peso: 1, brillo: 1.35, raspa: 0.7, pica: 0.3, admision: 1.6, mecanica: 0.7,
      empuje: 0.6, organo: 0.85,
      notas: [
        { r: 1, a: [0.8, 0.85, 0.9, 0.9, 0.9], suelto: 1, freno: 0, h: [0.12, 0.04], pan: 0 },
        { r: 1.25, a: [0.2, 0.4, 0.55, 0.6, 0.55], suelto: 0.35, freno: 0.3, h: [0.06, 0], pan: 0.5, limpio: 0.9 },
        { r: 1.875, a: [0.05, 0.2, 0.36, 0.42, 0.38], suelto: 0.15, freno: 0.15, h: [0, 0], pan: -0.6, limpio: 1 },
        { r: 0.75, a: [0.35, 0.4, 0.45, 0.45, 0.45], suelto: 0.6, freno: 0.6, h: [0.1, 0], pan: -0.25, limpio: 0.7 },
        { r: 0.5, a: [0.65, 0.55, 0.5, 0.5, 0.5], suelto: 1, freno: 0.7, h: [0.2, 0.1], pan: 0 },
        { r: 0.25, a: [0.5, 0.45, 0.4, 0.4, 0.45], suelto: 1, freno: 0.8, h: [0.35, 0.25], pan: 0 },
      ],
      gruñe: [0, 4, 0.8],
      garganta: { f: [[130, 0.8], [350, 1.3], [820, 1.9], [1900, 1.8], [3600, 1.6]], v: [0.9, 0.9, 1, 1.2, 1.3] }, nasal: [[640, 2.8], [1500, 3.4]], cuello: [[2900, 4.5], [4300, 3.5]],
      coro: { marchas: [7, 9], v: [66, 73, 91, 99], x: [-2, -1, 2, 3], carga: [0.4, 1], freno: 0, hz: 3.2, notas: [1, 1.5, 2.5, 3.75, 4.5, 7.5], vol: [0.9, 0.9, 0.9, 0.7, 0.5, 0.25], h: [0.08, 0], nivel: 0.125 },
      dientes: { final: 16, tercero: 1.875, par: [0, 40, 36, 32, 30, 28, 24, 24, 24, 24, 24], nivel: 0.75 },
      dbF: [1.8, 1.7, 1.3, 2.4, 5.1, 3.4, 1.6, 1.2, 0], dbS: [4.7, 4.2, 6.7, 4.9, 3.9, 2.2, 2.8, 0.7, 2.2],
    },

    // Boxer biturbo: las bancadas enfrentadas contestan una de cada lado de la cabeza; tercera septimal (6:7:9), hueca y rara,
    // adentro de una caja enorme que resuena. Arriba, un silbido lejano.
    orca: {
      texto: 'Boxer biturbo: ancho y hueco, 6:7:9 en una caja enorme; su momento es la salida lenta, 2.ª–4.ª de 70 a 160 km/h',
      lo: 178, hi: 900,
      cil: { fuerza: [0.55, 0.35, -0.45, -0.2, 0.15, -0.4], atraso: [0, 0.1, 0.02, 0.13, 0.03, 0.08], banco: [0, 1, 0, 1, 0, 1] },
      desparejo: 1, filo: 1.4, ronquido: 1.25, peso: 1.1, brillo: 0.7, raspa: 1.1, pica: 0.35, admision: 1.2, mecanica: 0.4,
      empuje: 0.85, organo: 0.65,
      notas: [
        { r: 1, a: [0.9, 0.85, 0.8, 0.8, 0.8], suelto: 1, freno: 0.2, h: [0.05, 0.3], pan: -0.55 },
        { r: 1.5, a: [0.4, 0.55, 0.7, 0.75, 0.75], suelto: 0.5, freno: 0.6, h: [0, 0.2], pan: 0.6 },
        { r: 2.33333, a: [0.15, 0.35, 0.5, 0.55, 0.5], suelto: 0.25, freno: 0.4, h: [0, 0.05], pan: -0.8, limpio: 0.8 },
        { r: 3.5, a: [0, 0.08, 0.18, 0.26, 0.28], suelto: 0.1, freno: 0.1, h: [0, 0], pan: 0.85, limpio: 1 },
        { r: 0.5, a: [0.85, 0.75, 0.65, 0.6, 0.6], suelto: 1, freno: 0.8, h: [0.1, 0.45], pan: 0.2 },
      ],
      gruñe: [0, 1, 1],
      garganta: { f: [[92, 2.2], [178, 3], [365, 3.4], [790, 2.6], [1750, 1.6]], v: [1.5, 1.6, 1.5, 1, 0.6] }, nasal: [[330, 4], [740, 4.2]], cuello: [[1250, 5], [2050, 4.5]],
      turbo: { f0: 380, f1: 1350, carga: 0.9, descarga: 1.8, nivel: 0.02, suspiro: 0.04, quinta: 0.2 },
      coro: { marchas: [2, 4], v: [15, 21, 43, 52], x: [-2, -1, 2, 3], carga: [0.1, 1], freno: 0, hz: 5.2, notas: [1, 1.5, 2.33333, 3, 4.5], vol: [1, 0.9, 0.8, 0.5, 0.35], h: [0.05, 0.15], nivel: 0.12 },
      dientes: { final: 10.4, tercero: 2.33333, par: [0, 31.2, 24.27, 20.8, 18.2, 15.6, 15.6, 13.9, 13.9, 12.1, 12.1], nivel: 0.65 },
      dbF: [-1.8, 2.3, 3.6, 3.6, 4.4, 3.8, 1.7, 1.5, 1.7], dbS: [-2.1, 2.3, 2.2, 3.5, 5.2, 2.5, -0.5, -1.1, 0.8],
    },
  });

  // ---------- ralentí: cada auto respira a su manera ----------
  // Es un solo motor: con el auto parado, lo desparejo de los cilindros y las vueltas más bajas se van fundiendo con las de siempre a
  // medida que sube y que se carga; no hay otro sonido ni un punto donde se cambia. Andando no existe. El galope sale de cilindros más
  // fuertes y más flojos, con el escape rasposo de siempre: nunca de huecos (con huecos, cada explosión sonaba a caño de PVC).
  //  k        vueltas que se oyen contra las de siempre (1 = 4000 rpm)      db      volumen
  //  galope   fuerza de cada explosión (desvío), en orden: el compás del motor    hondo   cuánto se nota
  //  vivo     cuánto cambia cada explosión de la anterior (0..1): que no sea un compás de máquina
  //  falla    probabilidad de una explosión floja      racha   grupos al azar de fuertes y flojas (el "brap" del rotativo)
  //  vaga     cuánto se le van las vueltas (fracción) y hz, con qué rapidez las busca
  //  carga    cuánto acorde deja oír     peso   el empujón grave      soplo   el turbo respirando     tiembla   cuánto sacude al auto (m/s²)
  const RAL = {
    formula: { texto: 'nervioso: gorgotea ronco y no se queda quieto', k: 0.76, db: -2, galope: [0.7, -0.4, 0.2, -0.7, 0.5, 0.3, -0.3, -0.6, 0.6, -0.2], hondo: 0.42, vivo: 0.4, falla: 0.02, racha: 0, vaga: 0.045, hz: 1.6, carga: 0.2, peso: 1.2, soplo: 0, tiembla: 0.7 },
    larga: { texto: 'V12 largo: respira hondo y lento, como un animal dormido', k: 0.62, db: -2, galope: [0.3, -0.15, 0.2, -0.3, 0.1, -0.2, 0.3, -0.1, 0.15, -0.3, 0.2, -0.2], hondo: 0.35, vivo: 0.25, falla: 0, racha: 0, vaga: 0.05, hz: 0.35, carga: 0.24, peso: 1.5, soplo: 0, tiembla: 0.6 },
    carga: { texto: 'V8 cruzado: galopa rengo y amenaza', k: 0.58, db: -1, galope: [1, -0.75, 0.55, 0.1, -0.85, 0.7, -0.35, -0.7], hondo: 0.8, vivo: 0.38, falla: 0.025, racha: 0, vaga: 0.03, hz: 0.9, carga: 0.16, peso: 1.6, soplo: 0.012, tiembla: 1.6 },
    cuna: { texto: 'rotativo: zumba nervioso y tira ráfagas, brap, brap', k: 0.54, db: -1, galope: [0.1, 0, 0.05, -0.1, 0.1, 0, 0, -0.05], hondo: 0.35, vivo: 0.25, falla: 0, racha: 0.38, vaga: 0.045, hz: 2.4, carga: 0.22, peso: 0.8, soplo: 0, tiembla: 0.9 },
    barqueta: { texto: 'nunca se asienta: sube y baja despacio, como buscando otra nota', k: 0.7, db: -2, galope: [0.5, -0.4, 0.3, -0.5, 0.4, -0.3], hondo: 0.35, vivo: 0.3, falla: 0, racha: 0, vaga: 0.07, hz: 0.28, carga: 0.34, peso: 1, soplo: 0, tiembla: 0.5 },
    guadana: { texto: 'V12 liso: una turbina contenida, con el acorde apenas encendido', k: 0.92, db: -3, galope: [0.12, -0.05, 0.05, -0.12, 0.08, -0.05, 0.1, -0.08, 0.02, -0.1, 0.08, -0.06], hondo: 0.25, vivo: 0.12, falla: 0, racha: 0, vaga: 0.012, hz: 0.6, carga: 0.42, peso: 0.9, soplo: 0, tiembla: 0.2 },
    verdugo: { texto: 'V10 de carrera: impaciente, se sube solo y vuelve a caer', k: 0.72, db: -2, galope: [0.8, -0.3, -0.2, -0.7, 0.4, 0.6, -0.2, -0.5, -0.4, 0.5], hondo: 0.45, vivo: 0.35, falla: 0.02, racha: 0, vaga: 0.07, hz: 1.1, carga: 0.26, peso: 1.1, soplo: 0, tiembla: 1 },
    yunque: { texto: 'siete litros: cada explosión se cuenta y sacude el piso', k: 0.58, db: 0, galope: [1, -0.5, 0.3, -0.6, 0.8, -0.35, 0.2, -0.75], hondo: 0.68, vivo: 0.35, falla: 0.02, racha: 0, vaga: 0.035, hz: 0.6, carga: 0.14, peso: 2, soplo: 0.014, tiembla: 3 },
    sable: { texto: 'rotativo liso: un zumbido tenso que gira sobre sí mismo', k: 0.95, db: -3, galope: [0.05, 0, 0.03, -0.05, 0.05, 0, 0.02, -0.04], hondo: 0.2, vivo: 0.1, falla: 0, racha: 0.1, vaga: 0.02, hz: 3.2, carga: 0.38, peso: 0.7, soplo: 0, tiembla: 0.3 },
    nacht: { texto: 'V8 biturbo: late grave y los turbos inhalan y exhalan', k: 0.62, db: -1, galope: [0.7, -0.5, 0.4, -0.3, 0.5, -0.6, 0.3, -0.4], hondo: 0.42, vivo: 0.3, falla: 0.01, racha: 0, vaga: 0.03, hz: 0.5, carga: 0.2, peso: 1.7, soplo: 0.034, tiembla: 1.3 },
    mistral: { texto: 'V12 3.5: cristal vibrando, agudo y finito, listo para saltar', k: 0.88, db: -3, galope: [0.3, -0.15, 0.1, -0.3, 0.2, -0.1, 0.25, -0.2, 0.05, -0.25, 0.2, -0.15], hondo: 0.35, vivo: 0.25, falla: 0, racha: 0, vaga: 0.03, hz: 2, carga: 0.4, peso: 0.9, soplo: 0, tiembla: 0.35 },
    orca: { texto: 'boxer: late desparejo de un oído al otro', k: 0.57, db: -1, galope: [1, -0.1, -0.75, 0.75, -0.45, -0.6], hondo: 0.8, vivo: 0.36, falla: 0.025, racha: 0, vaga: 0.03, hz: 0.8, carga: 0.2, peso: 1.5, soplo: 0.006, tiembla: 1.8 },
  };
  for (const id of VOICE_IDS) if (VOICES[id] && !VOICES[id].ralenti) VOICES[id].ralenti = RAL[id];
  const ralOf = (id) => (Object.prototype.hasOwnProperty.call(VOICES, id) && VOICES[id].ralenti ? VOICES[id].ralenti : RAL.formula);
  // El ralentí es el motor saliendo despacio en primera: trabajando un poco (a ~30 km/h con 30 % de gas). Ese era el sonido que
  // gustaba; el ralentí hondo y desarmado, no. Parado se está en ese mismo punto, así que salir andando es seguir, sin cambio.
  const POSE = { rpm: 4790, still: 0.25, gas: 0.3, load: 0.145, thr: 0.29, torque: 0.22, mesh: 0.2 }; // medido con la física
  const ralUp = (r) => 1 - smooth(4000, 8600, r); // cuánto baja las vueltas
  const ralIrr = (r, g) => (1 - smooth(4000, 8000, r)) * (1 - 0.55 * smooth(0.02, 0.9, g)); // cuánto desparejo
  const idleRal = () => POSE.still * ralIrr(POSE.rpm, POSE.gas);
  const idleAc = (id) => acoustic(POSE.rpm, 12500) * Math.pow(ralOf(id).k, POSE.still * ralUp(POSE.rpm));
  const toRpm = (ac) => (ac < AC_LO ? (4000 * ac) / AC_LO : 4000 + (8500 * Math.log(ac / AC_LO)) / AC_OCT);
  NG.idleRpm = (id) => Math.round(toRpm(idleAc(id))); // las que se OYEN; la física sigue asentando en 4000

  // ---------- encendido ----------
  // Cuatro cosas, de a una: LLAVE (un clic con cuerpo; la bomba presuriza y el tablero despierta), BURRO (el arranque arrastra al
  // motor, se siente cada compresión, y las primeras toses suenan ENCIMA), y el RUGIDAZO, con el burro todavía colgado un instante. Después cae y se queda en su ralentí.
  //  clics    segundos de cada clic         tono     grave o agudo de la llave
  //  bomba    [Hz de reposo, Hz a presión]  espera   s entre la llave y el burro
  //  burro    s que gira                    comp     compresiones por segundo, al empezar y al agarrar
  //  diente   m/s del silbido del arranque
  //  motorcito Hz del quejido del motor de arranque    sube   s que tarda el rugido en llenarse (tose, agarra y crece)
  //  tiron    s en llegar arriba            golpe    rpm a las que se va       arriba   s que se queda
  //  cae      s (constante) de la caída     patada   0..1, qué tan violento es      sub   Hz del golpe grave
  //  otra     [rpm, s, s]: segundo tirón
  const IGN = {
    formula: { clics: [0], tono: 1.15, bomba: [150, 240], espera: 1.25, burro: 1.2, comp: [6, 8], motorcito: 560, diente: [13, 24], sube: 0.2, tiron: 0.26, golpe: 10200, arriba: 0.16, cae: 0.42, patada: 0.8, sub: 52 },
    larga: { clics: [0, 0.42], tono: 0.85, bomba: [92, 150], espera: 1.7, burro: 1.9, comp: [4.4, 6.2], motorcito: 430, diente: [9, 17], sube: 0.41, tiron: 0.55, golpe: 7600, arriba: 0.4, cae: 0.75, patada: 0.7, sub: 41 },
    carga: { clics: [0, 0.36], tono: 0.9, bomba: [105, 172], espera: 1.6, burro: 1.7, comp: [3.8, 5.4], motorcito: 450, diente: [9, 17], sube: 0.29, tiron: 0.34, golpe: 7400, arriba: 0.24, cae: 0.6, patada: 0.92, sub: 44 },
    cuna: { clics: [0], tono: 1.05, bomba: [130, 215], espera: 1.4, burro: 1.8, comp: [6, 8.6], motorcito: 600, diente: [14, 28], sube: 0.31, tiron: 0.42, golpe: 9800, arriba: 0.3, cae: 0.7, patada: 0.72, sub: 55 },
    barqueta: { clics: [0, 0.6], tono: 1.3, bomba: [118, 236], espera: 1.6, burro: 1.5, comp: [4.2, 6.4], motorcito: 520, diente: [12, 22], sube: 0.32, tiron: 0.4, golpe: 7000, arriba: 0.1, otra: [9400, 0.3, 0.5], cae: 0.7, patada: 0.65, sub: 49 },
    guadana: { clics: [0], tono: 1, bomba: [112, 182], espera: 1.5, burro: 1.5, comp: [5.4, 7.6], motorcito: 540, diente: [11, 21], sube: 0.34, tiron: 0.45, golpe: 9000, arriba: 0.42, cae: 0.65, patada: 0.78, sub: 46 },
    verdugo: { clics: [0], tono: 1.25, bomba: [160, 262], espera: 1.1, burro: 1.1, comp: [6, 8.4], motorcito: 640, diente: [14, 26], sube: 0.18, tiron: 0.22, golpe: 9000, arriba: 0.06, otra: [11200, 0.2, 0.26], cae: 0.42, patada: 0.88, sub: 54 },
    yunque: { clics: [0, 0.55], tono: 0.7, bomba: [70, 112], espera: 1.9, burro: 2.3, comp: [2.6, 3.7], motorcito: 350, diente: [6, 13], sube: 0.4, tiron: 0.4, golpe: 6400, arriba: 0.4, cae: 0.8, patada: 1, sub: 36 },
    sable: { clics: [0], tono: 1.35, bomba: [140, 280], espera: 1.5, burro: 1.7, comp: [7, 9.8], motorcito: 660, diente: [15, 32], sube: 0.42, tiron: 0.8, golpe: 10800, arriba: 0.25, cae: 0.85, patada: 0.55, sub: 50 },
    nacht: { clics: [0, 0.48], tono: 0.78, bomba: [82, 134], espera: 1.8, burro: 1.9, comp: [3.2, 4.7], motorcito: 390, diente: [8, 15], sube: 0.38, tiron: 0.46, golpe: 6800, arriba: 0.42, cae: 0.8, patada: 0.9, sub: 39 },
    mistral: { clics: [0], tono: 1.4, bomba: [170, 290], espera: 1.15, burro: 1.15, comp: [6.4, 8.8], motorcito: 690, diente: [15, 28], sube: 0.22, tiron: 0.28, golpe: 11400, arriba: 0.22, cae: 0.5, patada: 0.68, sub: 57 },
    orca: { clics: [0, 0.4], tono: 0.95, bomba: [98, 165], espera: 1.6, burro: 1.7, comp: [3.6, 5.4], motorcito: 440, diente: [9, 18], sube: 0.3, tiron: 0.36, golpe: 7400, arriba: 0.28, cae: 0.62, patada: 0.86, sub: 43 },
  };
  const IGN_PRE = 0.2;
  const ignOf = (id) => (Object.prototype.hasOwnProperty.call(IGN, id) ? IGN[id] : IGN.formula);
  const ignFall = (g) => 3.2 * g.cae;
  const ignCatch = (g) => IGN_PRE + g.espera + g.burro; // sin hueco: el burro sigue girando cuando agarra
  const COUGH = [[0.56, 0.4], [0.33, 0.62], [0.13, 0.85]]; // toses: s antes de agarrar, fuerza. Las de motor chico son dos
  const ignLag = (g) => 0.35 * g.sube; // tose antes de irse para arriba
  const ignEnd = (g) => ignCatch(g) + ignLag(g) + g.tiron + g.arriba + (g.otra ? g.otra[1] + g.otra[2] : 0) + ignFall(g);
  const r2 = (v) => +v.toFixed(2);
  NG.ignitionDur = (id) => r2(ignEnd(ignOf(id)));
  NG.ignitionCatch = (id) => r2(ignCatch(ignOf(id)));
  NG.ignitionKick = (id) => ignOf(id).patada;
  NG.ignitionStages = (id) => {
    const g = ignOf(id);
    return { llave: IGN_PRE, clics: g.clics.map((c) => r2(IGN_PRE + c)), burro: r2(IGN_PRE + g.espera), agarre: r2(ignCatch(g)), pleno: r2(ignCatch(g) + g.sube), arriba: r2(ignCatch(g) + ignLag(g) + g.tiron), fin: r2(ignEnd(g)) };
  };
  // para el tablero: vueltas a los t segundos. Con el burro son las de verdad (cien y pico); al final, las 4000 de la física
  const igv = {};
  NG.ignitionRpm = (id, t) => {
    if (!(t > IGN_PRE)) return 0;
    if (t >= NG.ignitionDur(id)) return 4000;
    ignAt(id, t, igv);
    return Math.round(toRpm(igv.ac / (1 + ((idleAc(id) / AC_LO - 1) * igv.ral) / idleRal())) * igv.on);
  };
  // qué pasa a los s segundos. ac: vueltas acústicas; amp: volumen del motor; crk: arrastrado por el burro; ral: ralentí; clic: cuántos
  // clics van; bom, bomF: bomba; gol: 1 desde que agarra; fur: furia del agarre 1 → 0
  function ignAt(id, s, out) {
    const g = ignOf(id);
    const V = VOICES[id];
    const lo = V && V.lo > 0 ? V.lo : 292;
    const idle = 3500 * ralOf(id).k; // de acá agarra
    const rest = idleAc(id); // y acá se queda
    const at = (hz) => (3500 * hz) / lo; // acústicas para tantas explosiones por segundo
    const top = (r) => acoustic(r, 12500);
    const mixL = (a, b, u) => a * Math.pow(b / a, u);
    out.osc = out.sh = out.eb = out.load = out.thr = out.amp = out.crk = out.ral = out.gol = out.fur = out.on = out.vol = out.bur = 0;
    out.bf = 1;
    out.v = g.diente[0];
    out.ac = at(g.comp[0]);
    out.clic = 0;
    for (const c of g.clics) if (s >= IGN_PRE + c) out.clic++;
    const tB = IGN_PRE + g.espera;
    const tC = ignCatch(g);
    if (s >= tB - 0.02) out.clic = g.clics.length + 1; // el último cuarto de vuelta: engrana el burro
    // la bomba arranca con el último clic de contacto, sube hasta que hay presión y se aquieta; el agarre la tapa
    const b = s - IGN_PRE - g.clics[g.clics.length - 1] - 0.06;
    const press = 0.62 * (g.espera - g.clics[g.clics.length - 1]);
    out.bom = b <= 0 ? 0 : smooth(0, 0.22, b) * (1 - 0.5 * smooth(press, press + 0.35, b)) * (1 - 0.35 * smooth(tB, tB + 0.2, s)) * (1 - smooth(tC, tC + 0.5, s));
    out.bomF = g.bomba[0] + (g.bomba[1] - g.bomba[0]) * (b <= 0 ? 0 : 1 - Math.exp(-b / (0.4 * press))) * (1 - 0.1 * smooth(tB, tB + 0.25, s));
    if (s < tB) return out;
    s -= tB;
    out.on = 1;
    if (s < g.burro) { // cada compresión cuesta; a medida que gira, le cuesta menos
      const c = s / g.burro;
      out.crk = smooth(0, 0.12, s);
      out.ac = at(mixL(g.comp[0], g.comp[1], c * c)) * (0.55 + 0.45 * smooth(0, 0.35, s));
      out.amp = 0.9 * smooth(0, 0.14, s) * (0.85 + 0.25 * c);
      out.load = 0.3 + 0.12 * c;
      out.thr = 0.35;
      out.v = g.diente[0] + (g.diente[1] - g.diente[0]) * (0.35 * smooth(0, 0.4, s) + 0.65 * c);
      // las primeras explosiones: el motor da un tirón propio, el burro se alivia y se acelera
      let q = 0;
      const left = g.burro - s;
      for (let k = g.burro > 1.6 ? 0 : 1; k < 3; k++) {
        const u = COUGH[k][0] * (0.8 + 0.25 * g.burro) - left;
        if (u > 0) q = Math.max(q, COUGH[k][1] * smooth(0, 0.035, u) * Math.exp(-Math.pow(u / 0.12, 2)));
      }
      out.ac = mixL(out.ac, Math.max(700, 0.5 * idle), 0.9 * Math.min(1, 1.5 * q));
      out.crk *= 1 - Math.min(1, 1.5 * q);
      out.load += 0.5 * q;
      out.thr += 0.6 * q;
      out.fur = 1.15 * q;
      out.sh = 5 * g.patada * q * Math.sin(38 * s);
      out.bf = 1 + 0.1 * smooth(0.7, 0, left) + 0.16 * q;
      out.vol = 0.35 * smooth(0, 0.16, s);
      out.bur = smooth(0, 0.09, s);
      return out;
    }
    s -= g.burro;
    const since = s;
    out.gol = since > 0.45 * g.sube ? 1 : 0; // el grave llega una fracción después
    // el nivel: una tos baja y de ahí crece hasta llenar todo en `sube` segundos
    const rise = clamp(since / g.sube, 0, 1);
    // el burro no se suelta hasta que el motor va solo: el motor lo pasa, se embala y desengrana
    out.bur = 1 - smooth(0.45 * g.sube, g.sube + 0.05, since);
    out.bf = 1.12 + 0.4 * smooth(0, g.sube, since);
    out.vol = 0.3 * out.bur;
    out.v = g.diente[1];
    const lv = Math.pow(10, (-19 * Math.pow(1 - rise, 1.25)) / 20);
    const lag = ignLag(g);
    const hold = lag + g.tiron + g.arriba + (g.otra ? g.otra[1] + g.otra[2] : 0);
    out.fur = since < hold ? 1 : Math.exp(-(since - hold) / (0.75 * g.cae));
    out.sh = (3 + 6 * g.patada) * Math.exp(-since / (0.35 + 0.25 * g.patada)) * Math.sin(2 * Math.PI * (4.6 - 1.4 * g.patada) * since + 0.5) * smooth(0, 0.7 * g.sube, since);
    out.thr = 1;
    const low0 = Math.max(700, 0.5 * idle);
    if (s < lag) { // tose: agarran las primeras, todavía sin fuerza
      out.ac = low0 * (1 + 0.35 * Math.sin((Math.PI * s) / lag));
      out.load = 0.7;
      out.amp = lv;
      return out;
    }
    s -= lag;
    if (s < g.tiron) { // y se va para arriba
      const u = s / g.tiron;
      out.ac = mixL(low0, top(g.golpe), smooth(0, 1, 0.12 + 0.88 * (1 - Math.pow(1 - u, 1.5))) / 1);
      out.load = 1;
      out.amp = lv;
      return out;
    }
    s -= g.tiron;
    let peak = g.golpe;
    out.amp = lv;
    if (s < g.arriba) { out.ac = top(peak) * (1 + 0.015 * Math.sin((Math.PI * s) / g.arriba)); out.load = 1 - 0.15 * (s / g.arriba); return out; }
    s -= g.arriba;
    if (g.otra) {
      const [p2, w, up] = g.otra;
      const low = 4000 + 0.5 * (peak - 4000);
      if (s < w) { const u = s / w; out.ac = mixL(top(peak), top(low), smooth(0, 1, u)); out.load = 0.85 - 0.5 * smooth(0, 1, u); out.thr = out.load; return out; }
      s -= w;
      if (s < up) { const u = s / up; out.ac = mixL(top(low), top(p2), 1 - Math.pow(1 - u, 1.7)); out.load = 0.35 + 0.65 * smooth(0, 0.25, u); return out; }
      s -= up;
      peak = p2;
    }
    const F = ignFall(g);
    const w = clamp(s / F, 0, 1);
    const k = Math.exp(-Math.pow(s / g.cae, 1.2)) * (1 - smooth(0.75, 1, w));
    // cae, se pasa un poco para abajo como si se fuera a apagar, y se agarra
    out.ac = rest * Math.pow(top(peak) / rest, k) * (1 - 0.1 * g.patada * Math.exp(-Math.pow((w - 0.62) / 0.12, 2)));
    out.load = 0.85 * Math.exp(-s / 0.16);
    out.thr = out.load;
    out.eb = 0.6 * smooth(0.08, 0.5, k) * (1 - out.load);
    out.ral = idleRal() * (1 - smooth(0.05, 0.45, k));
    return out;
  }

  // ---------- modos de audio: cómo fue captado o emitido el sonido ----------
  // Va al final de todo (motor, rivales, viento, pista). La música es de otro archivo: NG.audioFilterInfo(id) le cuenta el modo.
  // Ninguno agrega soplido ni ruido: la época se dice con la banda, la compresión, la saturación y el temblor de cinta.
  //  hp, lp      banda que pasa (Hz, 24 dB/oct)         res       resonancias [Hz, dB, Q]
  //  sat         0..1 saturación blanda                 agc       compresor [umbral dB, relación, ataque s, soltado s]
  //  wow         variación lenta de velocidad (%)       flutter   la rápida (%)
  //  ancho       1 = estéreo entero, 0 = mono           fading    dB que se desvanece, lento y sin compás
  //  estela      0..1 cola que deja cada sonido         nivel     dB de ajuste (medido: todos suenan parecido de fuerte)
  //  cinta       las vueltas llegan al motor de a tandas de 32 ms: el temblor de un VHS (ver tapeClock)
  const MODES = {
    // Los nítidos (cr): lo contrario a perder calidad. Al sacar el siseo (v4) se fueron también los agudos del motor; vuelven como
    // armónicos del propio motor, no como ruido. def: cuánto se aclara el motor propio según la voz; brillo: armónicos nuevos
    // de 4 a 12 kHz; graves, barro (320 Hz), pres (2.6 kHz), aire (7 kHz) en dB; ancho; lugar: cuánto queda del espacio de
    // siempre; sala: reflexiones largas y limpias; espejo: rebotes cortos y nítidos
    limpio: { name: 'CLEAN', cr: 1, cinta: 0, def: 0.5, brillo: 1, graves: 0, barro: -1.5, pres: 1.5, aire: 2, ancho: 1, lugar: 1, sala: 0, espejo: 0, nivel: -0.3 },
    filo: { name: 'RAZOR', cr: 1, cinta: 0, def: 0.8, brillo: 1.5, graves: -1.5, barro: -4.5, pres: 4, aire: 2.5, ancho: 0.9, lugar: 0.3, sala: 0, espejo: 0, nivel: -0.7 },
    estudio: { name: 'STUDIO', cr: 1, cinta: 0, def: 0.5, brillo: 1.4, graves: 2, barro: -2.5, pres: 0, aire: 5, ancho: 1.3, lugar: 0.65, sala: 0, espejo: 0.12, nivel: -0.3 },
    vasto: { name: 'VAST', cr: 1, cinta: 0, def: 0.5, brillo: 1.2, graves: 1, barro: -2, pres: 1, aire: 3, ancho: 1.35, lugar: 0.8, sala: 0.36, espejo: 0, nivel: -1.9 },
    obsidiana: { name: 'OBSIDIAN', cr: 1, cinta: 0, def: 0.25, brillo: 1.3, graves: 5, barro: 1, pres: -4, aire: 3, ancho: 1.2, lugar: 0.5, sala: 0.1, espejo: 0.26, nivel: -0.5 },
    cinta: { name: 'VHS', cinta: 1 },
    tv: { name: 'BROADCAST', fx: 1, cinta: 0, hp: 95, lp: 6200, res: [[260, -2.5, 0.8], [2700, 4, 0.9]], sat: 0.3, agc: [-30, 5, 0.008, 0.38], wow: 0.13, flutter: 0.02, ancho: 0.4, fading: 0, estela: 0, nivel: 3.8 },
    onboard: { name: 'ONBOARD', fx: 1, cinta: 0, hp: 170, lp: 4600, res: [[470, 7, 3], [1750, 8, 3.5]], sat: 0.85, agc: [-42, 12, 0.03, 0.95], wow: 0, flutter: 0, ancho: 0.12, fading: 0, estela: 0, nivel: 8.6 },
    boxes: { name: 'PIT MONITOR', fx: 1, cinta: 0, hp: 430, lp: 3600, res: [[950, 6, 1.2], [2300, 3, 2]], sat: 0.45, agc: [-24, 3, 0.01, 0.25], wow: 0, flutter: 0, ancho: 0, fading: 0, estela: 0, nivel: 0.7 },
    senal: { name: 'SHORTWAVE', fx: 1, cinta: 1, hp: 380, lp: 2300, res: [[1100, -9, 1.6], [700, 3, 1]], sat: 0.6, agc: [-34, 8, 0.02, 0.6], wow: 0.28, flutter: 0.03, ancho: 0, fading: 7, estela: 0, nivel: 6.6 },
    casco: { name: 'HELMET', fx: 1, cinta: 0, hp: 28, lp: 780, res: [[125, 5, 0.9], [430, 3, 1.4]], sat: 0.12, agc: [-20, 2, 0.02, 0.3], wow: 0, flutter: 0, ancho: 0.65, fading: 0, estela: 0, nivel: 2.2 },
    fosforo: { name: 'AFTERGLOW', fx: 1, cinta: 0, hp: 60, lp: 7800, res: [[340, 2.5, 0.8], [3000, -3, 0.8]], sat: 0.2, agc: [-22, 2.5, 0.02, 0.4], wow: 0.06, flutter: 0, ancho: 1, fading: 0, estela: 0.45, nivel: -1 },
  };
  // MATCH IMAGE: qué modo le toca a cada filtro de imagen. Weak Signal va con VHS porque esa junta es la que mejor queda.
  const MATCH = {
    limpio: 'limpio', filo: 'filo', anamorfico: 'estudio', amplio: 'vasto', vectorial: 'filo',
    // familia oscura, reflectiva y detallada; las anchas van al espacio grande y las de línea, a lo más definido
    obsidiana: 'obsidiana', espejo: 'obsidiana', laca: 'obsidiana', apagon: 'obsidiana', profundo: 'obsidiana', pezespejo: 'obsidiana',
    ancho: 'vasto', catedral: 'vasto', filamento: 'filo', trazo: 'filo', vectespejo: 'filo',
    betacam: 'cinta', senal: 'cinta',
    retro: 'tv', vivo: 'tv', kinescopio: 'tv', tubo: 'tv',
    onboard: 'onboard', pez: 'onboard', nocturno: 'onboard',
    monitor: 'boxes', ambar: 'boxes',
    microondas: 'senal', casco: 'casco',
    fosforo: 'fosforo', estela: 'fosforo', radar: 'fosforo',
    // hijos de Weak Signal, de Microwave Link y de Fisheye
    fantasma: 'cinta', deriva: 'cinta', lateral: 'cinta', encendido: 'cinta',
    visual: 'senal', bloques: 'senal', helicoptero: 'senal', malenlace: 'senal',
    mirilla: 'onboard', cabeza: 'onboard',
    // combinaciones: manda la señal, que es lo que más se oye (SHORTWAVE ya trae el temblor de cinta adentro)
    pezdebil: 'cinta', pezenlace: 'senal', limite: 'senal',
  };
  // Filtro de imagen que todavía no está en la lista: se deduce la familia por el id o el nombre. La señal va antes que el lente.
  // Un filtro también puede decirlo él mismo: { id, name, audio: 'obsidiana' } en NG.FILTERS.
  const FAMILY = [
    [/obsid|onix|onyx|espej|mirror|crom|chrome|refle|gloss|laca|lacquer|negro|black|noir|mojad|wet|carbon|vidrio|glass/, 'obsidiana'],
    [/clean|limpio|crisp|nitid/, 'limpio'],
    [/razor|filo|sharp|vector|detail|detalle|4k|8k|ultra/, 'filo'],
    [/wide|amplio|vast|panor/, 'vasto'],
    [/anamor|studio|estudio|hdr/, 'estudio'],
    [/enlace|link|microond|microwave|helic/, 'senal'],
    [/se[nñ]al|signal|debil|weak|vhs|cinta|tape|betacam/, 'cinta'],
    [/pez|fish|ojo|onboard|bordo|mirilla/, 'onboard'],
    [/fosforo|phosphor|radar|decay/, 'fosforo'],
    [/monitor|ambar|amber/, 'boxes'],
    [/casco|helmet/, 'casco'],
    [/broadcast|retro|kine|tubo|tube/, 'tv'],
  ];
  function matchImage(id) {
    if (Object.prototype.hasOwnProperty.call(MATCH, id)) return MATCH[id];
    const f = Array.isArray(NG.FILTERS) ? NG.FILTERS.find((x) => x && x.id === id) : null;
    if (f && typeof f.audio === 'string' && Object.prototype.hasOwnProperty.call(MODES, f.audio)) return f.audio;
    const s = (id + ' ' + ((f && (f.name || f.nombre)) || '')).toLowerCase();
    const hit = FAMILY.find((q) => q[0].test(s));
    return (MATCH[id] = hit ? hit[1] : 'limpio'); // se deduce una sola vez
  }
  NG.AUDIO_MATCH = MATCH; // para sumar o corregir: NG.AUDIO_MATCH.miFiltro = 'obsidiana'
  // dB de 1.3 kHz para arriba que le faltan a cada voz contra la fórmula (medido); se devuelve la parte que diga `def`
  const DARK = { larga: 1.6, carga: 7.4, barqueta: 8, guadana: 4.7, verdugo: 2.5, yunque: 8.4, sable: 0, nacht: 10.9, orca: 5.7 };
  NG.AUDIO_FILTERS = [{ id: 'auto', name: 'MATCH IMAGE' }].concat(Object.keys(MODES).map((id) => ({ id, name: MODES[id].name })));
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  let lastImage = 'limpio';
  function modeOf(filter, image) {
    if (typeof image === 'string') lastImage = image;
    if (typeof filter === 'string' && own(MODES, filter)) return filter;
    return matchImage(lastImage); // 'auto', vacío o desconocido
  }
  NG.audioFilterInfo = (id, image) => {
    const k = modeOf(id, image);
    const m = MODES[k];
    return {
      id: k, name: m.name, banda: m.fx ? [m.hp, m.lp] : [20, 20000], resonancias: m.fx ? m.res.map((r) => r.slice()) : [],
      wow: m.wow || 0, wowHz: 0.55, flutter: m.flutter || 0, flutterHz: 6.3, cinta: !!m.cinta, saturacion: m.sat || 0,
      compresion: m.fx ? m.agc.slice() : null, mono: m.fx ? 1 - m.ancho : 0, nitido: !!m.cr, ancho: m.ancho === undefined ? 1 : m.ancho,
      tono: m.cr ? { graves: m.graves, barro: m.barro, presencia: m.pres, aire: m.aire, brillo: m.brillo } : null, sala: m.sala || 0, espejo: m.espejo || 0, fading: m.fading || 0, estela: m.estela || 0,
    };
  };
  // El temblor de cinta. Salió de casualidad: con un búfer de 32 ms los cuadros caían amontonados en cada tanda, y las vueltas
  // llegaban al motor a los tirones. Acá se imita ese reloj con números fijos, así no depende de la máquina.
  const TAPE = 0.032;
  const TAPE_J = 0.004; // cada tanda cae un poco antes o después, como caían
  const tapeAt = (k) => {
    const h = Math.sin(k * 12.9898) * 43758.5453;
    return k * TAPE + TAPE_J * (2 * (h - Math.floor(h)) - 1);
  };
  const tapeClock = (t) => {
    let k = Math.floor(t / TAPE);
    if (t < tapeAt(k)) k--;
    else if (t >= tapeAt(k + 1)) k++;
    return k * TAPE + TAPE_J + clamp(2.6 * (t - tapeAt(k)), 0, TAPE);
  };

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
    // Un núcleo toca cualquier voz (config): el navegador tarda en compilar cada copia de este código, y mientras tanto corre
    // 10 veces más lento. Con una copia por voz, cada auto nuevo que pasaba costaba un corte de sonido.
    let V = (opts && opts.voice) || null; // null = el motor original, tal cual
    const DET = !!(opts && opts.deterministic); // sin variación ni ruido: para medir aliasing
    const LT = !!(opts && opts.lite); // rival: el mismo motor entero, a 1× y con la salida separada en frente y cola
    const OS = LT ? 1 : 2;
    const SR2 = sr * OS; // el motor propio corre a 2× y se diezma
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

    // ---------- voz propia de la carrocería (ver NG.AUDIO_VOICES) ----------
    const MAXN = 10; // notas por acorde
    let NC = 10; // encendidos por ciclo
    let FZ = LUMP;
    let AT = LATE;
    let NV = 0;
    const nP = new Float64Array(MAXN), nR = new Float64Array(MAXN).fill(1), nA = new Float64Array(MAXN), nS = new Float64Array(MAXN), nO = new Float64Array(MAXN), nQ = new Float64Array(MAXN);
    const nW = [], nD = []; // [2.º, 3.º, izq, der, limpio], deriva propia
    for (let k = 0; k < MAXN; k++) {
      nW.push(new Float64Array(5));
      nD.push(drift(0.35 + 0.09 * k));
    }
    let CO = null;
    let NK = 0;
    const kP1 = new Float64Array(MAXN), kP2 = new Float64Array(MAXN);
    for (let k = 0; k < MAXN; k++) { kP1[k] = (k * 0.29) % 1; kP2[k] = (k * 0.41 + 0.3) % 1; }
    let TB = null;
    const dResp = drift(0.45);
    let dRe = null;
    let DI = null;
    let dF = 1, dT3 = 1, dP = 1; // cuánto afloja cada diente al pasar rozando una nota
    let RL = null; // ralentí de este auto
    const dRl = drift(1), dRl2 = drift(0.8); // se avanzan a la velocidad que pide cada uno
    let rlQ = 1; // fuerza de la última explosión en ralentí: la raspa la sigue
    let rlN = 0, rlA = 1; // racha: explosiones que faltan y con qué fuerza
    let cmp = 0; // la compresión que está pasando, con el burro
    let mo1 = 0, mo = 0; // el momento especial, 0..1
    let sp = 0, spR = 0, tbF = 200, tb1 = 0, tb2 = 0.4; // turbo: giro, presión que sobra al soltar, tono
    const cSp = new Float64Array(2);
    const cSpR = 1 - Math.exp(-1 / (sr * 0.16));
    const cTbF = 1 - Math.exp(-1 / (sr * 0.01));
    const trap = (w, v) => ss(w[0], w[1], v) * (1 - ss(w[2], w[3], v));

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
    let TV = [1, 1, 1, 1, 1];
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
    const CW = new Float64Array(12 * 9); // [cilindro][fuerza ×3, avance ×3, filo ×3]
    const MIS = new Float64Array(12).fill(1);
    const MIST = new Float64Array(12).fill(1);
    const MISN = new Float64Array(12);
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
    let turbN = (LT && opts.turbN) || 1;
    if (turbN === 1) {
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

    // punto de escucha: cuánto se oye cada capa [escape, admisión, carrocería, mecánica, transmisión, raspa, cabina]
    const CAM1 = [0.5, 5, 0.12, 1.6, 0.5, 0.7, 0.6]; // sobre el auto: la toma de aire está ahí nomás; el escape, atrás
    const CAM2 = [1.25, 0.05, 0.15, 0.05, 0.25, 2.4, 0.75]; // detrás y afuera: el escape de frente
    const cG = new Float64Array(7).fill(1);
    const cGs = new Float64Array(7);
    let cam1 = 0, cam2 = 0, camOn = false;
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
    const PAIR0 = PAIR.slice();
    let FIN = 13.1;
    let TER = 2.39;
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
    const ZERO = [0, 0];
    const dB2 = (v) => Math.pow(10, v / 20);
    function level(tab, x) {
      if (tab.length === 1) return tab[0];
      const p = cl(x * (tab.length - 1), 0, tab.length - 1.001);
      const i = p | 0;
      return tab[i] + (tab[i + 1] - tab[i]) * (p - i);
    }

    // P = { rpm (acústicas, sin el vaivén), osc (vaivén, fracción de rpm), shunt (m/s²), tick (cuadro), phys, load, up, down (contadores de cambios), gear, speed (m/s), torque (0..1), y las perillas }
    function render(P, L, R, n) {
      const rpmT = cl(P.rpm > 0 ? P.rpm : 3500, 30, 21500);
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
        sp = thrP * (0.2 + 0.8 * ss(0, 0.55, xOf(rpmT)));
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
        // si un cuadro llegó tarde, el próximo tramo se estira igual: las vueltas nunca llegan y se quedan esperando (eso
        // se oía como escalones); con cuadros parejos no cambia nada
        const gap = Math.min(sinceTick, sr * 0.12);
        if (gap > 1.5 * frameLen) frameLen = gap;
        else frameLen += (gap - frameLen) * 0.15;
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
      {
        const q = 1 - Math.exp(-bdt / 0.13);
        const t1 = P.cam === 1 ? 1 : 0;
        const t2 = P.cam === 2 ? 1 : 0;
        if (!camOn) { cam1 = t1; cam2 = t2; camOn = true; }
        cam1 += (t1 - cam1) * q;
        cam2 += (t2 - cam2) * q;
        if (Math.abs(t1 - cam1) < 1e-4) cam1 = t1;
        if (Math.abs(t2 - cam2) < 1e-4) cam2 = t2;
        for (let k = 0; k < 7; k++) cGs[k] = (1 + cam1 * (CAM1[k] - 1) + cam2 * (CAM2[k] - 1) - cG[k]) / n;
      }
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
      const cRv = onePole(sr, phys ? 0.002 + 0.4 * Math.max(0, frameLen / sr - 0.022) + 0.012 * upE + 0.045 * dnE : 0.008 + 0.02 * upE + 0.06 * dnE);
      const fall = (LG * ((phys ? 9000 : 4000) + 60000 * upE + 90000 * load)) / 8500 / sr; // en retención el tono cae despacio
      br = phys ? resorte : 1;
      dC = cl(d, -0.14, 0.14);
      const wT = dW * (1 + 0.12 * dSpr(n)); // el resorte es apenas irregular
      const loadT = loadP * (1 - cl(-3.5 * dC * br, 0, 0.45)); // respira con las vueltas

      // ---- estado del bloque ----
      const x = xOf(r2 * shK);
      // la voz pone su propio registro; el resto (posición, carga, física) es común
      const ral = RL && P.ral > 0 ? Math.min(1, P.ral) : 0;
      const crk = P.crk > 0 ? Math.min(1, P.crk) : 0;
      const rl1 = ral > 0 ? dRl(n * RL.hz) : 0;
      const rl2 = ral > 0 ? dRl2(n * RL.hz * 3.1) : 0;
      const rlW = ral > 0 ? 1 + ral * RL.vaga * cl(0.75 * rl1 + 0.35 * rl2, -1.6, 1.6) : 1; // busca las vueltas, sin compás
      const vk = rlW * (V ? (V.lo * Math.pow(V.hi / V.lo, x) * 12) / (3500 * Math.exp(LG * x)) : 1);
      const angel0 = V ? 0 : ss(98, 112, speed) * load;
      const lo = 1 - ss(0.1, 0.6, x); // detonaciones sueltas
      const hi = ss(0.12, 0.6, x); // las voces toman el mando
      const top = x * x * x;
      const part = 4 * load * (1 - load); // a medio gas no se queda quieto
      const f0 = r2 / 12;
      const free = Math.max(0, thr - load); // gira sin empujar: patinando, en neutro, en el aire
      const tip = cl(load - loadSlow, 0, 1); // recién pisado

      // inestabilidad: afinación y nivel vagan sin período
      const hunt = vk * (1 + mons * ((0.0022 + 0.006 * part + 0.004 * (1 - load)) * dHunt(n) + (0.0008 + 0.0015 * part ) * dFlut(n)) + org * (0.0022 + 0.0022 * (1 - load) + 0.002 * lo + 0.006 * spin) * (dRo(n) + 0.6 * dRo2(n)));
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
      const red = V ? ss(0.46, 0.66, x) : ss(0.65, 0.775, x) * (1 - angel0);
      coro += ((gearN >= 9 && !V ? 1 : 0) - coro) * (1 - Math.exp(-n / (0.06 * sr)));
      const redV = red * (1 - coro);
      const g1 = acorde * top_ * (0.47 - 0.06 * mix) * (0.7 + 0.3 * load) * (1 - 0.55 * redV);
      const g2 = acorde * top_ * (0.4 + 0.06 * mix) * (0.6 + 0.4 * load) * (1 - 0.4 * redV);
      const g3 = acorde * load * (0.1 + 0.32 * ss(0.35, 1, x));
      const und = 1 + 0.3 * dUnd(n); // la retención ondula despacio, sin repetirse
      const cg = (1 - 0.25 * cam2) * (0.3 + 0.7 * hi) * (0.25 + 0.75 * load + 0.75 * wl * (1 - load)) * (1 - 0.55 * duk) * (1.3 - 0.06 * grave) * cl(1 + br * (3 * dC + 0.12 * sN), 0.65, 1.3);
      const cDrive = (0.65 + 1.25 * load + 0.25 * tip + 0.35 * sw2) * (0.75 + 0.25 * mons);
      const bias = 0.3 + 0.25 * load;
      const biasOut = sat(bias * 0.8);
      const growlG = mons * (0.45 + 0.7 * load + 1.5 * wl * und) * (0.35 + 0.65 * hi) * (1.05 + 0.9 * grave) * (1 + 0.35 * top) * cl(1 - br * (3 * dC + 0.12 * sN), 0.6, 1.25);

      // ciclos por segundo de la voz. Abajo, el galope de los cilindros es carácter; pasado medio régimen, si todavía cae
      // entre 20 y 80 por segundo suena a ventilador: ahí se emparejan
      const fv = V ? (V.lo * Math.pow(V.hi / V.lo, x)) / NC : 0;
      const par = V ? 1 - 0.75 * ss(0.25, 0.48, x) * (1 - ss(85, 140, fv)) : 1;
      const calm = 1 - 0.65 * cam2 * ss(0.22, 0.42, x);
      const lump = calm * (V ? V.desparejo * par : 1) * cl(mons * (0.12 + 0.95 * lo + 0.45 * (1 - load) * (1 - lo) + 0.1 * tip + 0.35 * sw2 + 0.25 * wl), 0, 1.25);
      const late = calm * par * cl(mons * (0.04 + 0.96 * lo + 0.4 * (1 - load) * (1 - lo)), 0, 1.4);
      const jit = DET ? 0 : mons * (0.02 + 0.03 * lo + 0.02 * part); // desparejo al azar: poco (al azar = ruido); lo fijo lo pone LUMP
      // en ralentí las explosiones están lejos una de otra: si el colector queda resonando, cada una suena a caño. Ahí casi no
      // resuena, y el pulso trae más aspereza y más filo
      const fb = (0.62 - 0.2 * load) * (1 - 0.8 * ral);
      const damp = (0.22 + 0.3 * load) * (1 + 1.2 * ral);
      const thDrive = (1 + 0.45 * cam2) * (V ? V.ronquido : 1) * (1 + 1.9 * load + 0.4 * tip + 1.6 * sw2 + 0.8 * wl) * (0.7 + 0.3 * mons);
      const pulseG = (1 + 0.8 * cam2 - 0.3 * cam1) * (1 - load * 0.35 * hi) * (1 + 0.7 * sw2 + 0.35 * wl) * (1 - br * (0.8 * dC + 0.06 * sN));
      const th0 = TV[0] * ((1 - 0.5 * free) * mons * (1.2 + (1.2 + 2 * hi) * grave));
      const th1 = TV[1] * (0.9 + (1.9 + 2 * hi) * grave);
      const th2 = TV[2] * (0.8 + (0.7 + 0.5 * hi) * grave);
      const th3 = TV[3] * ((1.1 + 1.5 * load + 0.5 * sw2) * (1 - 0.3 * hi));
      const th4 = TV[4] * (0.6 + 1.7 * load + 0.3 * sw2); // brillo afinado: armónicos altos del pulso, donde antes había siseo
      // aspereza afinada: modulación a media vuelta y a vuelta y media (bandas laterales armónicas), no siseo
      // bandas laterales a vuelta y media vuelta: en los motores graves caerían a ritmo de ventilador; ahí se apagan
      const amL = V ? 1 - ss(0.15, 0.4, x) : 0;
      const am1 = (V ? Math.max(amL, ss(85, 125, fv)) : 1) * rasp * (0.16 + 0.12 * load + 0.1 * sw2 + 0.19 * wl) * (1 - 0.4 * redV);
      const am3 = (V ? Math.max(amL, ss(85, 125, 3 * fv)) : 1) * rasp * (0.12 + 0.1 * load);
      const pm = 0.05 * rasp + 0.1 * org;
      const amT = (0.17 * rasp + 0.05 * org) * (1 - 0.5 * redV); // borde desgarrado del acorde
      // variación de combustión: sube con poca carga y en retención
      const vW = org * (0.045 + 0.035 * lo + 0.045 * (1 - load)) * (1 - 0.35 * redV);
      const oct = Math.max(0, Math.log2((r2 * shK * vk) / 3850));
      const k0 = Math.floor(oct);
      const cf = ss(0.45, 0.95, oct - k0) * 0.5 * Math.PI;
      raO[k0 & 1] = k0;
      raO[(k0 + 1) & 1] = k0 + 1;
      raW[k0 & 1] = Math.cos(cf);
      raW[(k0 + 1) & 1] = Math.sin(cf);
      const raC = 1 - cam2 * ss(0.22, 0.42, x);
      const raT = Math.max(load, 0.8 * wl, 0.6 * ral) * rasp * (1 - 0.7 * angel0) * (P.eco > 0 ? 0 : 1); // girando en el aire no raspa
      const raL = (V ? V.raspa : 1) * Math.max(level(LV_RA, x), 0.13 * ral) * (1 + 0.14 * dRas(n)) * (1 - 0.6 * red);
      const raA = (1 - 0.6 * cam2) * (V ? V.pica : RA_AM) * ss(0.12, 0.5, x) * (1 - red);
      const vC = org * (0.07 * spin + 0.03 * free + 0.035 + 0.025 * lo + 0.045 * (1 - load) + 0.015 * part);
      const vT = org * (0.007 + 0.012 * lo + 0.008 * (1 - load));
      const pMis = org * (0.004 + 0.022 * (1 - load) + 0.006 * part);
      const rg = rasp * (0.13 + 0.09 * load) * (1 - 0.35 * sw2) * (1 + 0.35 * redV * load) * (1 + 0.9 * ral);
      const airG = (V ? V.admision : 1) * (0.06 + 0.94 * load * load) * (0.35 + 0.65 * hi) * (1 + 0.16 * dAir(n)) * 0.9;
      const mecG = (V ? V.mecanica : 1) * (0.3 + 0.7 * hi) * (0.75 + 0.25 * load) * (1 + 0.2 * dMec(n)) * 0.035;
      const booG = (0.25 + 0.75 * load) * (1 - 0.8 * free) * grave * (1 + 0.2 * dBoo(n)) * 0.13;
      const wide = Math.min(1.5, envo);
      const nk0 = 0.25 + 1.05 * load;
      const nk1 = 0.7 * load * (0.4 + 0.6 * top);
      const gearG = DET ? 0 : 0.05 * (0.4 + 0.6 * hi) * (1.3 - 0.5 * load);
      // el brillo se abre con la fuerza: girando libre, o en retención, nunca llega a lo punzante
      const fcW = (1 + 0.7 * cam2) * (V ? V.brillo : 1) * 850 * Math.pow(17, Math.pow(load, 0.75)) * (1 + (0.5 + 2.9 * wl) * (1 - thr) * (1 - load)) * (1 + (V ? 1.7 / Math.sqrt(V.brillo) : 1.7) * ral);
      tune(woL, SR2, fcW, 0.62);
      tune(woR, SR2, fcW, 0.62);
      const outDrive = 0.22 + 0.04 * load;
      const lvl = (V ? dB2(level(V.dbF || ZERO, x) * load + level(V.dbS || ZERO, x) * (1 - load)) : 1) * (level(LV_ON, x) * load + level(LV_OFF, x) * (1 - load)) * (1 - 0.5 * load * (1 - load)) * (1 + 1.1 * free + 1.9 * load * (1 - load)) * (1 - 0.4 * hi * (1 - wl) * (1 - thr));
      // los empujones de medio ciclo: abajo son el peso; arriba, si siguen a menos de ~100 por segundo, picarían el sonido
      const pw = V ? 1 - 0.85 * ss(0.22, 0.42, x) * (1 - ss(85, 130, 2 * fv)) : 1;
      const p2 = V ? 1 - par : 0;
      const thump = (1 + ral * (RL ? RL.peso - 1 : 0)) * (1 + 1.6 * crk) * (V ? V.peso * pw : 1) * (1 + (0.3 + 1.5 * hi) * grave) * (1.15 + 0.75 * hi + 0.6 * top) * (1 + 0.5 * sw2 + (0.2 + 0.35 * hi) * wl * und) * 0.72 * (1 - 0.72 * free); // sin fuerza, sin peso
      const wlT = ebP;
      const naG = (1 + 0.6 * cam2) * wl * (1 - load) * (1.1 + 0.25 * dNas(n));
      const physK = (LG * (4000 + 8500 * xOf(r2))) / 8500; // de fracción de rpm físicas a fracción de tono
      const kpT = gearN === 0 ? kP : PAIR[curGear];
      const spd = 0.14 * ss(2, 14, speed) + 0.3 * ss(14, 60, speed) + 0.45 * Math.pow(speed / 95, 1.6);
      // El coro de arriba: en 9.ª y 10.ª el par queda en 18.4 Hz por m/s A PROPÓSITO (no es la relación "correcta"). Contra el
      // final (13.1) da 1 : 1.40 : 2 : 2.39 : 2.81, o sea 5:7:10:12:14 de una misma serie: eso es lo que canta a fondo.
      // Por eso ahí no se le saca brillo ni volumen, tiembla menos y la raspa se corre.
      const angel = angel0;
      const trG = (DI ? DI.nivel : 1) * trans * spd * (gearN === 0 ? 0.4 : 1) * (0.3 + 0.7 * trq) * (1 + 0.1 * dGear(n)) * TR_LV;
      const cCmp = crk > 0 ? Math.exp(-(0.4 + (4.5 * r2 * shK * vk) / 12) / sr) : 0; // dura casi lo que tarda la próxima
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
      const tr2 = gearN === 0 ? 0 : 0.85 * (1 - 0.75 * redV * load * (1 - ss(60, 130, Math.abs(speed * kP - (r2 * shK * vk) / 12))));
      let tP = 0;
      // ---- la voz: volumen y relación de cada nota en este bloque ----
      let vGr = 0, vDr = 1, vG0 = 0, vG1 = 0, vCl = 0;
      let coG = 0, coF = 0, tbT = 0, tbG = 0, spT = 0;
      if (V) {
        const w = trap(CO.x, x) * trap(CO.v, speed) * (gearN >= CO.marchas[0] && gearN <= CO.marchas[1] ? 1 : 0)
          * (CO.freno ? wl * (1 - load) : (CO.carga[0] + (CO.carga[1] - CO.carga[0]) * load) * (1 - free));
        mo1 += (w - mo1) * (1 - Math.exp(-bdt / (w > mo1 ? 0.16 : 0.3)));
        mo += (mo1 - mo) * (1 - Math.exp(-bdt / 0.12));
        const fe = V.lo * Math.pow(V.hi / V.lo, x);
        for (let k = 0; k < NV; k++) {
          const q = V.notas[k];
          const r = typeof q.r === 'number' ? q.r : level(q.r, x);
          let a = level(q.a, x) * (q.suelto + (1 - q.suelto) * load) + q.freno * wl * (1 - load) * 0.6 + (q.mom || 0) * mo;
          if (r >= 1.2) a *= acorde * top_;
          if (V.ventana) {
            const o = Math.log2((fe * r) / V.ventana[0]) / V.ventana[1];
            a *= Math.exp(-0.5 * o * o);
          }
          a *= 1 - ss(5200, 7500, fe * r);
          const dn = org * nD[k](n);
          nR[k] = r; // clavadas al encendido: lo que vaga es la fase. El acorde se funde y respira, no bate
          nQ[k] = (0.13 * dn - nO[k]) / (2 * n);
          nS[k] = (a * (1 + 0.06 * dn) - nA[k]) / (2 * n);
        }
        // un diente a menos de ~100 Hz de una nota bate con ella como un ventilador: mientras pasa, afloja
        const near = (f) => {
          let m = 1e9;
          for (let k = 0; k < NV; k++) if (nA[k] > 0.08) m = Math.min(m, Math.abs(f - fe * nR[k]));
          return 1 - 0.9 * ss(0.28, 0.42, x) * (1 - ss(70, 120, m));
        };
        const cD = 1 - Math.exp(-bdt / 0.05);
        dF += (Math.min(near(speed * FIN), near(2 * speed * FIN)) - dF) * cD;
        dT3 += (near(speed * FIN * TER) - dT3) * cD;
        dP += (Math.min(near(speed * kP), near(2 * speed * kP)) - dP) * cD;
        vG0 = V.gruñe[0];
        vG1 = V.gruñe[1];
        vGr = V.gruñe[2];
        vDr = V.empuje;
        vCl = V.organo;
        coG = P.eco > 0 ? 0 : CO.nivel * mo;
        coF = CO.hz;
        if (TB) {
          spT = thr * (0.2 + 0.8 * ss(0, 0.55, x)) * (gearN === 0 ? 0.6 : 1);
          tbT = TB.f0 * Math.pow(TB.f1 / TB.f0, sp);
          if (ral > 0) tbT *= 1 + 0.12 * ral * rl2;
          tbG = ral * (RL ? RL.soplo : 0) * cl(1 + 0.9 * rl1, 0.15, 2.2) + TB.nivel * Math.pow(sp, 1.4) * (0.25 + 0.75 * load) + TB.suspiro * spR;
          if (dRe) {
            const q = cl(1 + 0.7 * TB.respira * dRe(n), 0.25, 1.9);
            tbG *= q;
            tbT *= 0.94 + 0.06 * q; // la bocanada también empuja el tono
          }
        }
      }

      const tauP = (V ? V.filo : 1) * (0.17 - 0.045 * load - 0.08 * Math.sqrt(x)) * 0.001 * SR2;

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

        for (let h = 0; h < OS; h++) {
          phase += inc;
          const whole = Math.floor(phase);
          if (whole !== Math.floor(phase - inc)) {
            // ---- encendido ----
            const cyl = whole % NC;
            const T = 1 / inc;
            const dt = (NC * T) / SR2; // lo que tarda este cilindro en volver
            let br_ = 1;
            let wT_ = 0;
            dev = 0;
            if (org > 0) {
              dev = vW * wander(cyl, 0, dt) + vC * 2.45 * rnd2();
              wT_ = vT * (wander(cyl, 1, dt) + 1.6 * rnd2());
              br_ = Math.exp(org * (0.09 * wander(cyl, 2, dt) + 0.12 * rnd2()) * (1 + 1.6 * ral));
              if (MISN[cyl] > 0) MISN[cyl]--;
              else if (MIST[cyl] < 1) MIST[cyl] = 1;
              else if (rnd() < pMis) {
                MIST[cyl] = 0.5 + 0.3 * rnd();
                MISN[cyl] = 3 + Math.floor(rnd() * (0.09 / dt));
              }
              MIS[cyl] += (MIST[cyl] - MIS[cyl]) * (1 - Math.exp(-dt / 0.022));
              dev += MIS[cyl] - 1;
            }
            let a = Math.max(0.05, 1 + lump * FZ[cyl]) * Math.max(0.1, 1 + dev) * (1 + jit * rnd2()) * (1 + 0.15 * tip);
            if (ral > 0) {
              // en ralentí cada explosión es alguien: el galope del motor, y encima ninguna igual a la anterior
              if (RL.racha > 0 && --rlN < 0) { rlN = 2 + Math.floor(rnd() * 9); rlA = rnd() < 0.5 ? 1 + 0.5 * RL.racha : 1 - 0.8 * RL.racha; }
              const q = Math.max(0.04, 1 + RL.hondo * RL.galope[cyl % RL.galope.length]) * Math.max(0.1, 1 + RL.vivo * 1.4 * rnd2()) * (RL.racha > 0 ? rlA : 1) * (rnd() < RL.falla ? 0.45 : 1);
              a = a * (1 - ral) + q * ral;
              rlQ = q;
            }
            if (crk > 0) { cmp = 1; a = a * (1 - crk) + crk * (1 + 0.35 * rnd2()) * (1 + 0.25 * FZ[cyl]); }
            const wait = T * Math.max(0, 0.1 + late * AT[cyl] + wT_);
            const ago = (phase - whole) / inc;
            const at = Math.max(0, Math.ceil(wait - ago)); // muestras enteras de espera
            const frac = at - (wait - ago);
            const nT = Math.min(T, SR2 / 280);
            const p = (pos + at) & MASK;
            splat((V ? V.cil.banco[cyl] : cyl & 1) ? pulsB : pulsA, MASK, p, frac, tauP * br_, a * (0.4 + 0.6 * load) * nT * 0.42);
            splat(body, MASK, p, frac, nT * 0.2, a * (0.5 + 0.5 * load) * (0.35 + 0.65 * lo + 0.25 * grave * hi) * nT * 0.5);
            // empujones anchos a medio orden: serie armónica densa desde abajo, el peso que no se va arriba
            if (cyl % (NC / 2) === 0) splat(body, MASK, p, frac, SR2 * 0.00075, (cyl ? 0.45 + 0.25 * wl + (0.55 - 0.25 * wl) * p2 : 1) * (0.55 + 0.45 * load) * (1 + jit * rnd2()) * SR2 * 0.0017 * thump);
            if (phase >= NC) phase -= NC;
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
          let cl_, cr_;
          phG += inc * (V ? 1.25 : 1.46);
          if (phG >= 1) phG -= 1;
          const th = TAU * phase + 4.71;
          const p = pm * tearP;
          if (V) {
            let xl = 0, xr = 0, ql = 0, qr = 0, w0 = 0, w1 = 0;
            for (let k = 0; k < NV; k++) {
              nA[k] += nS[k];
              let f = nP[k] + inc * nR[k];
              if (f >= 1) f -= Math.floor(f);
              nP[k] = f;
              const q = nW[k];
              nO[k] += nQ[k];
              const z = Math.sin(TAU * (f + nO[k]) + (k & 1 ? -0.8 : 1) * p);
              const z2 = z * z;
              const y = nA[k] * (z + q[0] * (1 - 2 * z2) + q[1] * z * (3 - 4 * z2));
              if (k === vG0) w0 = y;
              if (k === vG1) w1 = y;
              const u = y * (1 - q[4]);
              xl += u * q[2];
              xr += u * q[3];
              const o = y * q[4];
              ql += o * q[2];
              qr += o * q[3];
            }
            cl_ = sat(xl * vDr * cDrive * 0.62 + bias * 0.8) - biasOut + vCl * ql;
            cr_ = sat(xr * vDr * cDrive * 0.62 + bias * 0.8) - biasOut + vCl * qr;
            growl += (vGr * w0 * w1 - growl) * cGrowl;
          } else {
          phB += inc * rB;
          if (phB >= 2) phB -= 2;
          ph1 += inc * q1;
          if (ph1 >= 1) ph1 -= 1;
          ph2 += inc * q2;
          if (ph2 >= 1) ph2 -= 1;
          phX += inc * q3;
          if (phX >= 1) phX -= 1;
                    const va = gA * Math.sin(th + p) + gAh * Math.sin(0.5 * th) + gA2 * Math.sin(2 * th + p + 0.6);
          const thB = TAU * phB;
          const vb = gB * (Math.sin(thB - 0.8 * p) + gAh * Math.sin(0.5 * thB + 1));
          const sa = g1 * Math.sin(TAU * ph1 + p);
          const sb = g2 * Math.sin(TAU * ph2 - p);
          const x3 = g3 * Math.sin(TAU * phX + 2 * p);
          cl_ = sat((va + 0.88 * vb + sa + 0.6 * sb + x3) * cDrive * 0.62 + bias * 0.8) - biasOut;
          cr_ = sat((0.88 * va + vb + 0.6 * sa + sb + x3) * cDrive * 0.62 + bias * 0.8) - biasOut;
          growl += (va * vb - growl) * cGrowl;
          }
          const hv = (V ? 2 / NC : 0.2) * th; // una vuelta de cigüeñal cada 5 encendidos; medio orden = la mitad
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
        let ol = LT ? dl[q & 63] : fir[MID] * dl[(q - MID) & 63];
        let or = LT ? dr[q & 63] : fir[MID] * dr[(q - MID) & 63];
        if (!LT) for (let k = 0; k < MID; k += 2) {
          ol += fir[k] * (dl[(q - k) & 63] + dl[(q - NT + 1 + k) & 63]);
          or += fir[k] * (dr[(q - k) & 63] + dr[(q - NT + 1 + k) & 63]);
        }
        const g = lvl * amp * (1 + cam2 * (0.75 * wl * (1 - load) + 0.3 * sw2) + cam1 * 0.6 * wl * (1 - load)); // desde atrás, retención y rebajes pegan más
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
        cmp *= cCmp;
        if (trG > 1e-4) {
          // el par engrana a vueltas de motor: oscila con él. El final está atado a la rueda: apenas se inmuta.
          whF = vS * FIN * side * (1 + 0.006 * resorte * cl(sN, -1.6, 1.6) + 0.5 * tj);
          whP = vS * kP * side * (1 + cl(d, -0.1, 0.1) * (phys ? 1 : 0.8) * Math.min(1.2, resorte) + tj);
          pt1 += whF / sr;
          pt1 -= Math.floor(pt1);
          pt2 += whP / sr;
          pt2 -= Math.floor(pt2);
          pt3 += (whF * TER) / sr;
          pt3 -= Math.floor(pt3);
          if (crk > 0) { // cada compresión frena al burro: el silbido se dobla y vuelve
            const q = (-0.17 * crk * cmp) / sr;
            pt1 += whF * q;
            pt2 += whP * q;
            pt3 += whF * TER * q;
          }
          const a1 = TAU * pt1;
          const a2 = TAU * pt2;
          const j = tP * rgh;
          const v = dF * (t1a_ * Math.sin(a1 + 0.07 * j) + t1b_ * Math.sin(2 * a1 + 0.1 * j + 1) + t1c_ * Math.sin(3 * a1 + 0.13 * j))
            + dP * tr2 * pg * (t2a_ * Math.sin(a2 + 0.08 * j) + t2b_ * Math.sin(2 * a2 + 0.12 * j + 2)) + dT3 * 0.4 * Math.sin(TAU * pt3 + 0.12 * j);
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
        // ---- turbo (sopla en un tono, largo; al soltar suspira y baja) y coro del momento especial ----
        if (V) {
          if (TB) {
            sp += (spT - sp) * (spT > sp ? cSp[0] : cSp[1]);
            const ex = sp - spT > 0 ? Math.min(1, 1.3 * (sp - spT)) : 0; // presión que no tiene adónde ir
            spR += (ex - spR) * cSpR;
            tbF += (tbT * (1 + 0.5 * tj + 0.01 * sN) - tbF) * cTbF;
            tb1 += tbF / sr;
            tb1 -= Math.floor(tb1);
            tb2 += (tbF * 1.0021 + 0.35) / sr; // el otro turbo, apenas corrido, del otro lado
            tb2 -= Math.floor(tb2);
            const b1 = TAU * tb1 + 0.16 * tP;
            const b2 = TAU * tb2 - 0.16 * tP;
            const tg = tbG * (1 + 0.8 * ta + 0.15 * sN);
            jl += tg * sat(1.5 * (Math.sin(b1) + TB.quinta * Math.sin(2 * b1 + 0.4) + 0.3 * Math.sin(3 * b1 + 1)));
            jr += tg * sat(1.5 * (Math.sin(b2) + TB.quinta * Math.sin(2 * b2 + 0.4) + 0.3 * Math.sin(3 * b2 + 1)));
          }
          if (coG > 1e-5) {
            // cada nota son dos, una por lado, separadas por menos de 1 Hz: ancho que gira despacio, sin batir en ningún oído
            const f = coF > 0 ? vS * coF * (1 + 0.25 * cl(d, -0.1, 0.1) + 0.6 * tj) : (r2 * hn * shK) / 12;
            let kl = 0, kr = 0;
            for (let k = 0; k < NK; k++) {
              kP1[k] += (f * CO.notas[k]) / sr;
              kP1[k] -= Math.floor(kP1[k]);
              kP2[k] += (f * CO.notas[k] + 0.3 + 0.11 * k) / sr;
              kP2[k] -= Math.floor(kP2[k]);
              const z = Math.sin(TAU * kP1[k] + 0.05 * tP);
              const y = Math.sin(TAU * kP2[k] - 0.05 * tP);
              kl += CO.vol[k] * (z + CO.h[0] * (1 - 2 * z * z) + CO.h[1] * z * (3 - 4 * z * z));
              kr += CO.vol[k] * (y + CO.h[0] * (1 - 2 * y * y) + CO.h[1] * y * (3 - 4 * y * y));
            }
            const kg = coG * (1 + 0.25 * cl(sN, -1.5, 1.5) + 0.5 * ta);
            jl += kg * (0.85 * kl + 0.15 * kr);
            jr += kg * (0.85 * kr + 0.15 * kl);
          }
        }
        // ---- admisión: los mismos pulsos vistos desde la trompeta, huecos, con su propia saturación ----
        const ax = sat(airS * 1.6 * airG * (1 + 0.25 * irr));
        airS = 0;
        const aL = 0.9 * bp(aiL[0], ax) + 1.35 * bp(aiL[1], ax) + 1.2 * bp(aiL[2], ax);
        const aR = 0.9 * bp(aiR[0], ax) + 1.35 * bp(aiR[1], ax) + 1.2 * bp(aiR[2], ax);
        const wr0 = (r2 * hn * shK) / 12 / sr;
        // ---- mecánica: relaciones que no son armónicos del encendido ----
        const wr = wr0;
        pm1 += wr * (V ? 1.25 : 1.463);
        if (pm1 >= 1) pm1 -= 1;
        pm2 += wr * (V ? 2.75 : 2.71);
        if (pm2 >= 1) pm2 -= 1;
        pm3 += wr * (V ? 0.25 : 0.387);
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
              const cy = now % NC;
              const T = 1 / iv;
              const u = red > 0 ? rnd() : 0; // sin compás: ni la fuerza ni el momento se repiten
              const a = (Math.max(0.02, 1 + 1.9 * FZ[cy]) * (1 - red) + (0.25 + 2 * u * u) * red) * (1 + org * (0.18 * rnd2() + 0.7 * dev));
              const off = Math.floor(T * Math.max(0, 0.05 + AT[cy] * (1 - red) + 0.03 * org * rnd2() + (red > 0 ? 0.95 * red * rnd() : 0)));
              splat(raR[s], RAM, (raP + off) & RAM, 0, 0.00009 * sr * (1 + 0.15 * org * rnd2()), a * (ral > 0 ? 1 - ral + ral * rlQ : 1) * (sr / 280) * 0.42);
            }
            if (raPh[s] >= NC) raPh[s] -= NC;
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
        for (let k = 0; k < 7; k++) cG[k] += cGs[k];
        const xa = ol * ga * cG[0];
        const xb = or * ga * cG[0];
        if (LT) {
          // de frente se oye la admisión, los engranajes y el turbo; de cola, el escape
          const cab = 0.5 * (jl + jr);
          L[i] = ga * 0.62 * (aL + aR) + 1.6 * mec + 0.55 * tr + 0.6 * cab + 0.3 * 0.62 * (xa + xb);
          R[i] = 0.62 * (xa + xb) + ga * bo + 1.3 * ra + 0.25 * tr + 0.6 * cab;
          continue;
        }
        earA[earP] = xa;
        earB[earP] = xb;
        const q0 = (earP - ITD) & (EARN - 1);
        shA += (earA[q0] - shA) * cSh; // oído lejano: más tarde y sin agudos
        shB += (earB[q0] - shB) * cSh;
        earP = (earP + 1) & (EARN - 1);
        let el = 0.98 * xa + 0.26 * shB;
        let er = 0.98 * xb + 0.26 * shA;
        el += ga * 0.48 * aL * cG[1];
        er += ga * 0.48 * aR * cG[1];
        const mid = 0.5 * (el + er);
        let sd = 0.5 * (el - er);
        hiS += (sd - hiS) * cLoS;
        sd = (sd - hiS) * 1.35 * wide; // ancho solo de 150 Hz para arriba
        const ce = mid + ga * bo * cG[2] + mec * cG[3] + tr * cG[4] + ra * (1 + (cG[5] - 1) * raC);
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
        L[i] = (ce + sd) * sk + jl * cG[6] + lo_ * (1 - wd * kSide);
        R[i] = (ce - sd) * sk + jr * cG[6] + lo_ * (1 + wd * kSide);
      }

      if (!(Math.abs(hpL + hpR + r2 + load + lpA + lpB + growl + amp + vS + d + dv + sN + sE + lift2 + kP + irr + shA + shB + hiS + TU[3] + TU[7] + raE + raEnv + raMod + mesh + shim + bmp + tj + ta + kS + oS + kSide + oJ + oA + mo + sp + spR + tbF) < 1e6)) reset();
    }
    const TV0 = TV;
    function config(v, rl) { // qué motor es, y su ralentí. Después hay que llamar a reset()
      RL = rl || null;
      V = v || null;
      NC = V ? V.cil.fuerza.length : 10;
      FZ = V ? V.cil.fuerza : LUMP;
      AT = V ? V.cil.atraso : LATE;
      NV = V ? Math.min(MAXN, V.notas.length) : 0;
      for (let k = 0; k < NV; k++) {
        const q = V.notas[k];
        const pan = q.pan || 0;
        const w = nW[k];
        w[0] = q.h[0];
        w[1] = q.h[1];
        w[2] = Math.min(1, 1 - pan);
        w[3] = Math.min(1, 1 + pan);
        w[4] = q.limpio || 0;
        nP[k] = (k * 0.37) % 1;
        nR[k] = 1;
        nS[k] = nO[k] = nQ[k] = 0;
      }
      CO = V ? V.coro : null;
      NK = CO ? Math.min(MAXN, CO.notas.length) : 0;
      TB = V ? V.turbo || null : null;
      dRe = TB && TB.respira ? dResp : null;
      DI = V ? V.dientes : null;
      if (TB) {
        cSp[0] = 1 - Math.exp(-1 / (sr * TB.carga));
        cSp[1] = 1 - Math.exp(-1 / (sr * TB.descarga));
      }
      TV = V ? V.garganta.v : TV0;
      const re = (tab, L, R, a, b) => {
        for (let k = 0; k < L.length; k++) {
          tune(L[k], SR2, tab[k][0] * a, tab[k][1]);
          tune(R[k], SR2, tab[k][0] * b, tab[k][1]);
        }
      };
      re(V ? V.garganta.f : THROAT, thL, thR, 0.98, 1.03);
      re(V ? V.cuello : NECK, nkL, nkR, 0.98, 1.02);
      re(V ? V.nasal : NASAL, naL, naR, 0.97, 1.03);
      for (let k = 1; k < 13; k++) PAIR[k] = DI ? DI.par[Math.min(k, DI.par.length - 1)] : PAIR0[k];
      FIN = DI ? DI.final : 13.1;
      TER = DI ? DI.tercero : 2.39;
    }
    if (V) config(V);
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
      nA.fill(0);
      mo1 = mo = sp = spR = 0;
      tbF = 200;
      for (let k = 0; k < NV; k++) nP[k] = (k * 0.37) % 1;
      for (const b of raR) b.fill(0);
      raE = raEnv = raMod = raTu = 0;
      raAvg = 1e-3;
      CW.fill(0);
      MIS.fill(1);
      MIST.fill(1);
      earA.fill(0);
      earB.fill(0);
      rlN = cmp = 0;
      rlA = 1;
      dev = irr = airS = shA = shB = hiS = 0;
      amp = 1;
      started = false;
      camOn = false;
      cG.fill(1);
    }

    // probe: vueltas acústicas instantáneas (para pruebas)
    return { render, reset, config, turbN, comp: () => cmp, probe: () => ({ mo, sp, spR, tbF, ac: r2 * shK, d, lift: lift2, sw: sw2, wl, sN, sE, dev, whP, whF, whL, kS, oS }) };
  }

  // Lo que no es motor. Llave y relés: metal chico y plástico, una nube de resonancias sin relación entre sí que mueren en 1–6 ms,
  // golpeada varias veces seguidas (el tambor que gira, el contacto, el rebote): seco, sin nota. El burro: motor eléctrico con su
  // engranaje, que se ahoga en cada compresión y se recupera ("ñi-ñi-ñi"). La bomba y el golpe grave del agarre. Sin ruido.
  function enginePanel(sr) {
    const TAU = Math.PI * 2;
    let sd = 90210;
    const rnd = () => { sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0; return sd / 4294967296; };
    const NM = 34;
    const mf = new Float64Array(NM), md = new Float64Array(NM), re = new Float64Array(NM), im = new Float64Array(NM), kr = new Float64Array(NM), ki = new Float64Array(NM);
    for (let k = 0; k < NM; k++) {
      const u = (k + rnd()) / NM;
      mf[k] = k < 6 ? 240 + 130 * k + 90 * rnd() : 1100 * Math.pow(8.2, u) * (0.94 + 0.12 * rnd()); // 0–5: cuerpo de plástico y chapa
      md[k] = k < 6 ? 0.0032 + 0.0022 * rnd() : 0.0011 + 0.0034 * rnd() * (1 - 0.5 * u);
    }
    // cada gesto: [ms, fuerza, cuánto cuerpo]. Llave: trinquete, contacto y rebote. Burro: el solenoide, más pesado
    const KEY = [[0, 0.22, 0.2], [27, 0.3, 0.2], [58, 0.26, 0.3], [83, 1, 0.8], [86.5, 0.6, 0.3], [97, 0.75, 0.5], [104, 0.34, 0.2], [131, 0.2, 0.2]];
    const ENG = [[0, 0.5, 0.6], [6, 0.45, 0.4], [34, 1.1, 1.7], [38, 0.7, 0.9], [51, 0.5, 0.8], [63, 0.28, 0.4]];
    const qT = new Float64Array(16), qA = new Float64Array(16), qB = new Float64Array(16);
    let qn = 0, live = 0;
    let n0 = -1, ph = 0, ph2 = 0, bL = 0, bF = 100, gE = 0, gA = 0, gP = 0, gF = 50, g0 = 0;
    let sL = 0, sW = 0, sp1 = 0, sp2 = 0, sp3 = 0, cS = 0, f1 = 0, f2 = 0, f3 = 0, f4 = 0;
    const sat = (v) => { v = v < -3 ? -3 : v > 3 ? 3 : v; return (v * (27 + v * v)) / (27 + 9 * v * v); };
    function play(list, tone) {
      for (let k = 0; k < NM; k++) {
        const w = (TAU * Math.min(0.42 * sr, mf[k] * tone)) / sr;
        const d = Math.exp(-1 / (md[k] * sr));
        kr[k] = d * Math.cos(w);
        ki[k] = d * Math.sin(w);
      }
      for (const [ms, a, b] of list) {
        if (qn >= 16) break;
        qT[qn] = Math.max(1, (ms * (0.9 + 0.2 * rnd()) * sr) / 1000);
        qA[qn] = a;
        qB[qn++] = b;
      }
    }
    function hit(a, body) { // ningún golpe pega en el mismo lugar: cambia qué modos suenan y con qué signo
      for (let k = 0; k < NM; k++) re[k] += a * (k < 6 ? 0.5 * body : 0.3) * (rnd() < 0.5 ? -1 : 1) * (0.25 + rnd());
      live = Math.floor(sr * 0.06);
    }
    // bandas del motorcito
    const wB = 2 * Math.sin((Math.PI * 1250) / sr), wC = 2 * Math.sin((Math.PI * 2600) / sr);
    return function (P, out, n, comp) {
      if (n0 < 0) n0 = P.clic;
      if (P.clic > n0) P.clicT < 0 ? play(ENG, -P.clicT) : play(KEY, P.clicT); // negativo = el que engrana el burro
      n0 = P.clic;
      const on = P.gol > 0.5 ? 1 : 0;
      if (on && !g0) { gE = 1; gP = 0; gA = 0; }
      g0 = on;
      const cL = 1 - Math.exp(-1 / (sr * 0.03));
      const cW = 1 - Math.exp(-1 / (sr * 0.022));
      const cQ = 1 - Math.exp(-1 / (sr * 0.009));
      const cGo = 1 - Math.exp(-1 / (sr * 0.05));
      const cSl = 1 - Math.exp(-1 / (sr * (P.bur > sL ? 0.02 : 0.06)));
      const dG = Math.exp(-1 / (sr * (0.5 + 0.5 * P.golA)));
      const cc = P.bur > 0.01 ? comp : 0;
      // libre gira arriba; cada compresión lo ahoga casi un tercio; al soltarlo se desinfla
      const sT = P.burF * (P.bur > 0.01 ? 1.14 - 0.8 * cc : 0.5);
      for (let i = 0; i < n; i++) {
        let y = 0;
        for (let k = 0; k < qn; k++) {
          if (--qT[k] <= 0) {
            hit(qA[k], qB[k]);
            qn--;
            qT[k] = qT[qn];
            qA[k] = qA[qn];
            qB[k] = qB[qn];
            k--;
          }
        }
        if (live > 0) {
          live--;
          let c = 0;
          for (let k = 0; k < NM; k++) {
            const a = re[k], b = im[k];
            re[k] = a * kr[k] - b * ki[k];
            im[k] = a * ki[k] + b * kr[k];
            c += im[k];
          }
          y += 0.34 * c;
        }
        bL += (P.bom - bL) * cL;
        bF += (P.bomF - bF) * cL;
        if (bL > 1e-4) {
          ph += bF / sr;
          if (ph >= 1) ph -= 1;
          ph2 += (bF * 7.03) / sr;
          if (ph2 >= 1) ph2 -= 1;
          const s1 = Math.sin(TAU * ph);
          y += bL * (0.05 * sat(1.8 * s1 + 0.9 * Math.sin(2 * TAU * ph + 0.8) + 0.5 * Math.sin(3 * TAU * ph + 2)) + 0.009 * Math.sin(TAU * ph2 + 0.6 * s1));
        }
        sL += (P.bur - sL) * cSl;
        if (sL > 1e-4) {
          if (sW <= 0) sW = 0.45 * P.burF;
          sW += (sT - sW) * cW;
          cS += (cc - cS) * cQ;
          sp1 += sW / sr; // dientes
          if (sp1 >= 1) sp1 -= 1;
          sp2 += (sW * 0.1127) / sr; // rotor: lo áspero
          if (sp2 >= 1) sp2 -= 1;
          sp3 += (sW * 2.71) / sr; // reducción
          if (sp3 >= 1) sp3 -= 1;
          const ro = Math.sin(TAU * sp2);
          const a = TAU * sp1 + 0.5 * ro;
          const raw = sat((2.4 + 1.6 * cS) * (Math.sin(a) + 0.7 * Math.sin(2 * a + 0.6) + 0.55 * Math.sin(3 * a + 1.9) + 0.35 * Math.sin(5 * a)) + 0.8 * Math.sin(TAU * sp3 + 1.2 * ro) + 0.5) * (1 + 0.42 * ro);
          const h1 = raw - f1 - 0.7 * f2; f2 += wB * h1; f1 += wB * f2;
          const h2 = raw - f3 - 0.6 * f4; f4 += wC * h2; f3 += wC * f4;
          y += sL * (0.55 + 0.75 * cS) * (0.07 * raw + 0.16 * f2 + 0.09 * f4);
        } else sW = 0;
        if (gE > 1e-4) {
          gA += (1 - gA) * cGo; // entra en ~100 ms: llena, no pega
          gE *= dG;
          gF += (P.golF * (1 + 0.55 * gE) - gF) * 0.002;
          gP += gF / sr;
          if (gP >= 1) gP -= 1;
          y += P.golA * 0.6 * gA * gE * sat(1.7 * Math.sin(TAU * gP) + 0.9 * Math.sin(2 * TAU * gP + 0.4) + 0.55 * Math.sin(3 * TAU * gP + 1));
        } else gA = 0;
        out[i] = y;
      }
      if (!(Math.abs(re[0] + im[0] + bL + gE + f1 + f2 + f3 + f4 + sW + cS) < 1e6)) { re.fill(0); im.fill(0); bL = gE = sL = f1 = f2 = f3 = f4 = sW = cS = 0; out.fill(0); }
    };
  }

  // Un motor por carrocería. Suena uno; al cambiar, el nuevo arranca en las vueltas y la carga del momento y se cruzan en 0.5 s.
  // Si piden otro en el medio, el cruce en curso se apura y sigue con el último pedido: nunca hay más de dos sonando.
  function engineBank(core, sr, opts, voices) {
    const mk = () => core(sr, { deterministic: opts && opts.deterministic, seed: opts && opts.seed });
    const cores = [mk(), mk()];
    let tl = new Float32Array(128);
    let tr = new Float32Array(128);
    for (const c of cores) c.config(null, voices[0] && voices[0].ralenti);
    let cur = 0, nxt = -1, w = 0, seen = false;
    let cc = cores[0], cn = null; // la que suena y la que entra
    const load = (c, i) => { c.config(i ? voices[i] : null, voices[i] && voices[i].ralenti); c.reset(); };
    return {
      cores,
      comp: () => cc.comp(),
      retune(i, v) { // la retocada entra cruzando, como si fuera otro auto
        if (!(i > 0 && i < voices.length)) return;
        voices[i] = v;
        if (cur === i) cur = -2;
        if (nxt === i) nxt = -2;
      },
      panic() { cc.reset(); if (cn) cn.reset(); },
      cool() { for (let k = 0; k < 2; k++) load(cores[k], 0); cc = cores[0]; cn = null; cur = 0; nxt = -1; seen = false; },
      render(P, voz, L, R, n) {
        const to = voz > 0 && voz < voices.length ? voz | 0 : 0;
        if (!seen) { // antes del primer cuadro no suena nada: se elige sin cruzar
          if (to !== cur) { cur = to; load(cc, to); }
          if (P.tick > 0) seen = true;
        } else if (!cn && to !== cur) {
          nxt = to;
          cn = cc === cores[0] ? cores[1] : cores[0];
          load(cn, to);
          w = 0;
        }
        cc.render(P, L, R, n);
        if (!cn) return;
        if (tl.length < n) { tl = new Float32Array(n); tr = new Float32Array(n); }
        cn.render(P, tl, tr, n);
        const dw = 1 / ((to === nxt ? 0.5 : 0.15) * sr);
        for (let i = 0; i < n; i++) {
          w = Math.min(1, w + dw);
          const u = w * w * (3 - 2 * w) * Math.PI * 0.5;
          const a = Math.cos(u);
          const b = Math.sin(u);
          L[i] = L[i] * a + tl[i] * b;
          R[i] = R[i] * a + tr[i] * b;
        }
        if (w >= 1) { cur = nxt; cc = cn; cn = null; }
      },
    };
  }

  // Los tres rivales más cercanos, cada uno con el motor de su carrocería. El sonido sale del auto y viaja: una línea de
  // retardo que mide lo que la distancia da el Doppler de verdad (tono, garganta y todo junto) y la pasada se estira sola.
  function engineRivals(core, sr, opts, voices, turbN) {
    const BN = 131072;
    const BM = BN - 1;
    const KN = ['acorde', 'monstruo', 'desgarro', 'grave', 'resorte', 'rebaje', 'transmision', 'organico', 'envolvente'];
    const cl = (v, a, b) => (v < a ? a : v > b ? b : v);
    const load = (c, i) => { c.config(i ? voices[i] : null, voices[i] && voices[i].ralenti); c.reset(); };
    function slot(j) {
      const c0 = core(sr, { lite: true, turbN, deterministic: opts && opts.deterministic, seed: 7919 * (j + 1) });
      const buf = new Float32Array(BN);
      const A = new Float32Array(128);
      const B = new Float32Array(128);
      const P = { up: 0, down: 0, spin: 0, bump: 0.1, kerb: 0, off: 0, side: 0, piano: 0, banquina: 0, phys: 1, osc: 0, shunt: 0, cam: 0, eco: 0 };
      let live = false, cur = 0, g = 0, wp = 0, D = 0, Dv = 0, tail = 0.5, lp1 = 0, lp2 = 0, lpF = 0;
      return {
        retune(i) { if (cur === i) { g = 0; live = false; } },
        panic() { live = false; g = 0; },
        render(own, q, out, n) {
          if (!(q.on > 0)) { live = false; g = 0; return; }
          if (q.mute && live && g < 0.001) { live = false; return; }
          if (q.mute && !live) return;
          const to = q.voz > 0 && q.voz < voices.length ? q.voz | 0 : 0;
          if (!live) {
            live = true;
            g = 0;
            cur = to;
            load(c0, cur);
            buf.fill(0);
            D = q.dist;
            Dv = -q.vel;
            tail = q.tail;
            lp1 = lp2 = lpF = 0;
          }
          let gt = q.mute ? 0 : 1;
          if (to !== cur) { // recién se supo qué auto es: se funde y vuelve con su motor
            gt = 0;
            if (g < 0.01) { cur = to; load(c0, cur); }
          }
          for (let k = 0; k < KN.length; k++) P[KN[k]] = own[KN[k]];
          P.rpm = q.rpm;
          P.thr = P.load = q.thr;
          P.eb = (1 - q.thr) * cl((q.rpm - 4000) / 6500, 0, 0.9);
          P.gear = q.gear;
          P.speed = q.speed;
          P.torque = 0.35 + 0.6 * q.thr;
          P.mesh = q.thr > 0.15 ? 1 : -1;
          P.tick = own.tick;
          P.eco = q.eco;
          c0.render(P, A, B, n);
          // distancia: la lleva la velocidad de acercamiento; la medida solo corrige, así el tono no tiembla
          const dt = n / sr;
          Dv += (-q.vel - Dv) * (1 - Math.exp(-dt / 0.05));
          const D0 = D;
          D = Math.max(0, D + Dv * dt + (q.dist - D) * (1 - Math.exp(-dt / 0.25)));
          const k0 = (q.dop * D0 * sr) / 343;
          const dk = ((q.dop * (D - D0) * sr) / 343) / n;
          tail += (q.tail - tail) * (1 - Math.exp(-dt / 0.09));
          const gF = 0.14 + 1.3 * (1 - tail);
          const gR = 0.15 + 1.05 * tail;
          const cT = 1 - Math.exp((-6.2832 * (650 + 7500 * tail * tail)) / sr); // el escape visto de adelante llega oscuro
          const cF = 1 - Math.exp((-6.2832 * (900 + 6500 * (1 - tail))) / sr);
          const cg = 1 - Math.exp(-1 / (sr * 0.05));
          for (let i = 0; i < n; i++) {
            g += (gt - g) * cg;
            lp1 += (B[i] - lp1) * cT;
            lp2 += (lp1 - lp2) * cT;
            lpF += (A[i] - lpF) * cF;
            buf[wp & BM] = g * (gF * lpF + gR * (0.3 * lp1 + 0.7 * lp2));
            const r = Math.min(BN - 8, k0 + dk * i) + 2;
            const m = Math.floor(r);
            const f = r - m;
            const a = buf[(wp - m + 1) & BM], b = buf[(wp - m) & BM], c = buf[(wp - m - 1) & BM], d = buf[(wp - m - 2) & BM];
            const c1 = 0.5 * (c - a);
            const c2 = a - 2.5 * b + 2 * c - 0.5 * d;
            const c3 = 0.5 * (d - a) + 1.5 * (b - c);
            out[i] = ((c3 * f + c2) * f + c1) * f + b;
            wp = (wp + 1) & 0x3fffffff;
          }
          if (!(Math.abs(lp2 + lpF + g + D + tail) < 1e6)) { live = false; out.fill(0); }
        },
      };
    }
    return [slot(0), slot(1), slot(2)];
  }

  // código que corre en el hilo de audio (se serializa junto con engineCore)
  function workletMain(core, bank, field, panel) {
    const k = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' });
    const OWN = ['rpm', 'load', 'up', 'down', 'gear', 'speed', 'torque', 'acorde', 'monstruo', 'desgarro', 'grave', 'resorte', 'rebaje', 'transmision', 'organico', 'envolvente', 'thr', 'spin', 'eb', 'mesh', 'bump', 'kerb', 'off', 'side', 'piano', 'banquina', 'tick', 'phys', 'osc', 'shunt', 'cam', 'ral', 'crk', 'clic', 'clicT', 'bom', 'bomF', 'gol', 'golA', 'golF', 'bur', 'burF'];
    const TOPQ = 4; // calidad: 4 todo; 3 rivales sin raspa ni coro; 2 y 1: solo los 2 o 1 más cercanos; 0 ninguno. El propio, nunca se toca
    const RIV = ['on', 'rpm', 'voz', 'thr', 'gear', 'speed', 'dist', 'vel', 'tail', 'dop'];
    class EstelaMotor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          k('rpm', 3500, 0, 30000), k('load', 0, 0, 1), k('up', 0, 0, 1e6), k('down', 0, 0, 1e6),
          k('voz', 0, 0, 32), k('gear', 4, -1, 12), k('speed', 0, 0, 200), k('torque', 0, 0, 1),
          k('acorde', 1, 0, 2), k('monstruo', 1, 0, 2), k('desgarro', 1, 0, 2), k('grave', 1, 0, 2),
          k('resorte', 1, 0, 2), k('rebaje', 1, 0, 2), k('transmision', 1, 0, 2), k('organico', 1, 0, 2), k('envolvente', 1, 0, 2),
          k('thr', 0, 0, 1), k('spin', 0, 0, 1), k('eb', 0, 0, 1), k('mesh', 0, -1, 1), k('bump', 0, 0, 2),
          k('kerb', 0, 0, 1), k('off', 0, 0, 1), k('side', 0, -1, 1), k('piano', 1, 0, 2), k('banquina', 1, 0, 2), k('tick', 0, 0, 1e6), k('phys', 0, 0, 1), k('osc', 0, -1, 1), k('shunt', 0, -100, 100),
          k('cam', 0, 0, 2), k('ral', 0, 0, 1), k('crk', 0, 0, 1), k('clic', 0, 0, 1e6), k('clicT', 1, -3, 3), k('bom', 0, 0, 1), k('bomF', 100, 20, 2000), k('gol', 0, 0, 1), k('golA', 0, 0, 1), k('golF', 50, 20, 200), k('bur', 0, 0, 1), k('burF', 500, 50, 3000),
        ].concat(...[0, 1, 2].map((i) => [
          k('on' + i, 0, 0, 1), k('rpm' + i, 8000, 0, 30000), k('voz' + i, 0, 0, 32), k('thr' + i, 1, 0, 1), k('gear' + i, 5, 0, 12),
          k('speed' + i, 50, 0, 200), k('dist' + i, 100, 0, 200), k('vel' + i, 0, -150, 150), k('tail' + i, 0.5, 0, 1), k('dop' + i, 1, 0, 3),
        ]));
      }
      constructor(o) {
        super();
        const q = (o && o.processorOptions) || {};
        this.c = bank(core, sampleRate, q, q.voices);
        this.f = field(core, sampleRate, q, q.voices, this.c.cores[0].turbN * 1);
        this.live = !q.offline;
        this.busy = this.blocks = this.calm = this.late = this.top = this.bad = this.cuts = 0;
        this.q = TOPQ;
        this.age = 0;
        this.dry = false;
        this.nv = q.voices.length;
        this.pan = panel(sampleRate);
        this.Q = [0, 1, 2].map(() => ({ on: 0, rpm: 0, voz: 0, thr: 0, gear: 0, speed: 0, dist: 0, vel: 0, tail: 0, dop: 0, mute: false, eco: 0 }));
        this.K = [0, 1, 2].map((i) => RIV.map((n) => n + i));
        this.port.onmessage = (e) => {
          if (e.data.cuts > 0) { this.cuts += e.data.cuts; return; }
          if (e.data.dry >= 0) { this.port.postMessage({ dry: this.dryRun(e.data.dry) }); return; }
          if (e.data.dryEnd) { this.dryEnd(); return; }
          this.c.retune(e.data.i, e.data.v);
          for (let i = 0; i < 3; i++) this.f[i].retune(e.data.i, e.data.v);
        };
        this.P = {};
        for (let i = 0; i < OWN.length; i++) this.P[OWN[i]] = 0;
        if (this.live) {
          this.port.postMessage({ listo: 1 });
        }
      }
      process(inputs, out, p) {
        const P = this.P;
        const o = out[0];
        const t0 = Date.now();
        for (let i = 0; i < OWN.length; i++) P[OWN[i]] = p[OWN[i]][0];
        this.c.render(P, p.voz[0], o[0], o[1] || o[0], o[0].length);
        if (out[4]) this.pan(P, out[4][0], out[4][0].length, this.c.comp());
        let far = -1;
        for (let i = 0; i < 3; i++) {
          const q = this.Q[i];
          const K = this.K[i];
          for (let j = 0; j < RIV.length; j++) q[RIV[j]] = p[K[j]][0];
          q.mute = false;
          q.eco = this.q < TOPQ ? 1 : 0;
        }
        for (let k = Math.min(3, TOPQ - 1 - this.q); k > 0; k--) { // callan primero los más lejanos
          far = -1;
          for (let i = 0; i < 3; i++) if (!this.Q[i].mute && (far < 0 || this.Q[i].dist > this.Q[far].dist)) far = i;
          this.Q[far].mute = true;
        }
        for (let i = 0; i < 3; i++) this.f[i].render(P, this.Q[i], out[i + 1][0], out[i + 1][0].length);
        // nada que no sea un número sale de acá: ensuciaría para siempre los filtros que siguen
        for (let c = 0; c < out.length; c++) {
          for (let h = 0; h < out[c].length; h++) {
            const y = out[c][h];
            let e = 0;
            for (let i = 0; i < y.length; i++) e += y[i];
            if (e - e !== 0) {
              for (let g = 0; g < out[c].length; g++) out[c][g].fill(0);
              this.bad++;
              if (c === 0) this.c.panic();
              else if (c < 4) this.f[c - 1].panic();
              break;
            }
          }
        }
        if (this.dry) return true;
        const ms = Date.now() - t0; // de a milisegundos, pero sumado da bien
        const n = o[0].length;
        this.busy += ms;
        this.blocks++;
        if (ms > this.top) this.top = ms;
        if (ms > (1000 * n) / sampleRate + 1) this.late++;
        if (this.blocks * n >= sampleRate * (this.age < 24 ? 0.25 : 1)) this.judge(n); // al principio informa más seguido
        return true;
      }
      // Ensayo con el contexto SUSPENDIDO: el mismo process() de verdad, con parámetros y salidas de mentira. No hay sonido abierto,
      // así que no puede atrasar a nadie. (Hacerlo en vivo y en mudo trababa la salida que comparte con la música: "trrrt".)
      dryRun(k) {
        if (!this.FP) {
          this.FP = {};
          for (const d of EstelaMotor.parameterDescriptors) this.FP[d.name] = new Float32Array([d.defaultValue]);
          this.FO = [[new Float32Array(128), new Float32Array(128)], [new Float32Array(128)], [new Float32Array(128)], [new Float32Array(128)], [new Float32Array(128)]];
        }
        const p = this.FP;
        const t = k * 0.021;
        const g = Math.floor(t * 1.3) % 10;
        const nv = this.nv;
        const set = (n, v) => { p[n][0] = v; };
        const gas = Math.sin(t * 2.3) > -0.4 ? 1 : 0;
        set('load', gas * (0.35 + 0.6 * Math.abs(Math.sin(t * 3.1))));
        set('thr', gas);
        set('eb', gas ? 0 : 0.8);
        set('mesh', gas ? 0.9 : -0.9);
        set('torque', 0.2 + 0.6 * gas);
        set('gear', g);
        set('speed', 10 + 9 * g);
        set('up', k >> 5);
        set('down', k >> 6);
        set('phys', 1);
        set('shunt', 3 * Math.sin(t * 30));
        set('osc', 0.01 * Math.sin(t * 30));
        set('bump', 0.3);
        set('spin', k % 40 < 8 ? 0.5 : 0);
        set('kerb', k % 50 < 12 ? 0.8 : 0);
        set('off', k % 70 < 12 ? 1 : 0);
        set('side', 0.3 * Math.sin(t));
        set('cam', Math.floor(t / 1.1) % 3);
        set('ral', k % 60 > 44 ? 1 : 0); // ralentí, burro, llave y golpe también se ensayan
        set('crk', k % 60 > 35 && k % 60 < 42 ? 1 : 0);
        set('clic', k >> 4);
        set('bom', k % 60 > 30 ? 0.5 : 0);
        set('gol', k % 60 > 42 ? 1 : 0);
        set('golA', 0.7);
        set('bur', k % 60 > 35 && k % 60 < 42 ? 1 : 0);
        set('voz', (Math.floor(t / 0.6) * 5) % nv);
        for (let i = 0; i < 3; i++) {
          const z = 60 * Math.sin(t * 0.9 + 2 * i);
          set('on' + i, 1);
          set('rpm' + i, 9000 + 5000 * Math.sin(t + i));
          set('voz' + i, (Math.floor(t / 0.6) * 5 + i + 1) % nv);
          set('thr' + i, i ? 1 : 0);
          set('gear' + i, 1 + ((g + i) % 9));
          set('speed' + i, 30 + 20 * i);
          set('dist' + i, Math.hypot(4, z));
          set('vel' + i, 20 * Math.cos(t * 0.9 + i));
          set('tail' + i, 0.5 + z / 130);
          set('dop' + i, 1.5);
        }
        this.dry = true;
        const t0 = Date.now();
        const nb = k < 60 ? 2 : 8; // al principio, sin compilar, cada bloque cuesta diez veces más
        for (let b = 0; b < nb; b++) {
          set('rpm', p.ral[0] ? 2200 : p.crk[0] ? 90 : 8000 + 5500 * Math.sin(t * 1.7 + b * 0.004));
          if (b % 6 === 0) set('tick', p.tick[0] + 1);
          this.process([], this.FO, p);
        }
        this.dry = false;
        return Date.now() - t0; // ms por 8 bloques (en vivo hay 21)
      }
      dryEnd() {
        this.c.cool();
        this.pan = panel(sampleRate);
        for (let i = 0; i < 3; i++) this.f[i].panic();
        this.busy = this.blocks = this.late = this.top = this.cuts = this.bad = 0;
      }
      judge(n) { // una vez por segundo: ¿alcanza el tiempo?
        const load = this.busy / ((1000 * this.blocks * n) / sampleRate);
        if (this.live) {
          if (++this.age > 24) {
          if (load > 0.6 || this.late > 8 || this.cuts > 1) { this.q = Math.max(0, this.q - 1); this.calm = 0; }
          else if (load < 0.42 && this.late < 3 && this.cuts === 0) {
            if (++this.calm >= 8 && this.q < TOPQ) { this.q++; this.calm = 0; }
          } else this.calm = 0;
          }
          this.port.postMessage({ carga: load, pico: this.top, tarde: this.late, calidad: this.q, reinicios: this.bad });
        }
        this.busy = this.blocks = this.late = this.top = this.cuts = 0;
      }
    }    registerProcessor('estela-motor', EstelaMotor);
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

  // lo que viaja al hilo de audio: si a una voz le falta algo o tiene un valor imposible, suena con su afinación de fábrica
  const FACTORY = JSON.parse(JSON.stringify(VOICES));
  function cleanVoice(v) {
    let id = null;
    for (const k of VOICE_IDS) if (VOICES[k] === v) id = k;
    const ok = (a, b) => {
      if (typeof b === 'number') return Number.isFinite(a);
      if (Array.isArray(b)) return (Array.isArray(a) && a.length > 0 && a.every((q) => ok(q, b[0]))) || (Number.isFinite(a) && typeof b[0] === 'number');
      if (b && typeof b === 'object') return !!a && typeof a === 'object' && Object.keys(b).every((k) => (b[k] !== undefined && a[k] === undefined ? false : ok(a[k], b[k])));
      return true;
    };
    const f = FACTORY[id] || FACTORY.formula;
    try {
      if (v && (id === 'formula' || ok(v, f))) return JSON.parse(JSON.stringify(v));
    } catch (e) { /* de fábrica */ }
    return JSON.parse(JSON.stringify(f));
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
    const dry = gain(1, volume); // VHS pasa por acá, intacto
    comp.connect(dry);
    // ----- modo de audio: banda -> saturación -> resonancias -> compresor -> velocidad -> ancho -> desvanecimiento -----
    const wet = gain(0, volume);
    const fxOut = gain(1, wet);
    const FX = (() => {
      const sm = ctx.createChannelMerger(2); // ancho: cada lado = medio ± lado·ancho
      sm.connect(fxOut);
      const sp = ctx.createChannelSplitter(2);
      const same = [gain(1, null), gain(1, null)];
      const cross = [gain(0, null), gain(0, null)];
      for (let c = 0; c < 2; c++) {
        sp.connect(same[c], c);
        sp.connect(cross[c], c);
        same[c].connect(sm, 0, c);
        cross[c].connect(sm, 0, 1 - c);
      }
      const reel = ctx.createDelay(0.05);
      reel.delayTime.value = 0.008;
      reel.connect(sp);
      const wowG = gain(0, reel.delayTime);
      const fluG = gain(0, reel.delayTime);
      osc('sine', 0.55, wowG);
      osc('sine', 6.3, fluG);
      const agc = ctx.createDynamicsCompressor();
      agc.knee.value = 14;
      agc.connect(reel);
      const r2 = filter('peaking', 2000, 1, agc, 0);
      const r1 = filter('peaking', 500, 1, r2, 0);
      const lpB = filter('lowpass', 8000, 2.3, r1); // Q en dB: entre los dos, Butterworth de 4 polos
      const lpA = filter('lowpass', 8000, -5.3, lpB);
      const post = gain(1, lpA);
      const sh = ctx.createWaveShaper();
      sh.curve = curve((v) => (Math.tanh(3 * v + 0.25) - Math.tanh(0.25)) / 3);
      sh.oversample = '2x';
      const hpC = filter('highpass', 25, 0, post); // lo grave que inventa la saturación también queda fuera de la banda
      sh.connect(hpC);
      const pre = gain(1, sh);
      const hpB = filter('highpass', 60, 2.3, pre);
      const hpA = filter('highpass', 60, -5.3, hpB);
      return { in: hpA, hpA, hpB, hpC, pre, post, sh, lpA, lpB, r1, r2, agc, wowG, fluG, same, cross, reel };
    })();
    // ----- modos nítidos -----
    const crOut = gain(0, volume);
    const CR = (() => {
      const sm = ctx.createChannelMerger(2);
      sm.connect(crOut);
      const sp = ctx.createChannelSplitter(2);
      const same = [gain(1, null), gain(1, null)];
      const cross = [gain(0, null), gain(0, null)];
      for (let c = 0; c < 2; c++) {
        sp.connect(same[c], c);
        sp.connect(cross[c], c);
        same[c].connect(sm, 0, c);
        cross[c].connect(sm, 0, 1 - c);
      }
      const air = filter('highshelf', 7000, 0.7, sp, 0);
      const pres = filter('peaking', 2600, 0.7, air, 0);
      const mud = filter('peaking', 320, 0.9, pres, 0);
      const low = filter('lowshelf', 110, 0.7, mud, 0);
      // armónicos nuevos, solo del motor propio (de las gomas o el viento saldría siseo): lo de 1.5 kHz para arriba, a nivel parejo, por una curva suave; de ahí solo queda lo que cae entre 4 y 12 kHz
      const ex = gain(0, sp);
      const top = filter('lowpass', 11500, -3, ex);
      const hB = filter('highpass', 4200, 2.3, top);
      const hA = filter('highpass', 4200, -5.3, hB);
      const sh = ctx.createWaveShaper();
      sh.curve = curve((v) => (Math.tanh(2.6 * v + 0.55) - Math.tanh(0.55)) / 2);
      sh.oversample = '4x';
      sh.connect(hA);
      const lev = ctx.createDynamicsCompressor();
      lev.threshold.value = -46;
      lev.knee.value = 10;
      lev.ratio.value = 5;
      lev.attack.value = 0.012;
      lev.release.value = 0.3;
      lev.connect(sh);
      const inp = gain(1, low);
      const eA = filter('highpass', 1500, 0, lev);
      return { in: inp, exIn: eA, low, mud, pres, air, ex, same, cross };
    })();
    // garage: un recinto chico, duro y limpio. Escucha todo lo que suena y entra antes del modo de audio, así cada modo lo capta a su manera
    let gar = null, garOn = false, garOff = 0;
    function garage(g, t) {
      if (g < 0.001 && !garOn) return;
      if (!gar) {
        const sr = ctx.sampleRate;
        const n = Math.floor(sr * 2.1); // cerrado del todo: denso, con cuerpo abajo, limpio
        const ir = ctx.createBuffer(2, n, sr);
        const rr = rng(1989);
        for (let c = 0; c < 2; c++) {
          const d = ir.getChannelData(c);
          let lp = 0;
          let e = 0;
          for (let i = 0; i < n; i++) {
            const q = i / sr;
            lp += (rr() * 2 - 1 - lp) * (0.1 + 0.55 * Math.exp(-q / 0.2));
            d[i] = q < 0.009 ? 0 : 0.13 * lp * Math.min(1, (q - 0.009) / 0.025) * (Math.exp(-q / 0.24) + 0.4 * Math.exp(-q / 0.46)) * Math.min(1, (2.1 - q) / 0.4);
          }
          for (let k = 0; k < 11; k++) { // piso, techo y paredes, primeras vueltas
            const p = Math.floor((0.006 + 0.0072 * k + 0.005 * rr()) * sr);
            const v = (rr() < 0.5 ? -1 : 1) * Math.exp(-k / 4.5);
            for (let j = -3; j <= 3; j++) d[p + j] += v * 0.25 * (0.5 + 0.5 * Math.cos((Math.PI * j) / 4));
          }
          for (let i = 0; i < n; i++) e += d[i] * d[i];
          for (let i = 0; i < n; i++) d[i] /= Math.sqrt(e);
        }
        const conv = ctx.createConvolver();
        conv.normalize = false;
        conv.buffer = ir;
        const out = gain(0, dull);
        const tone = filter('lowpass', 5200, 0.5, out);
        conv.connect(tone);
        gar = { pre: filter('highpass', 42, 0.5, conv), out, tone };
      }
      if (g >= 0.001) {
        if (!garOn) { bus.connect(gar.pre); garOn = true; }
        garOff = 0;
      } else if (!garOff) garOff = t + 1.6;
      set(gar.out.gain, 0.8 * Math.pow(g, 1.3), t, 0.12);
      set(gar.tone.frequency, 2200 + 4200 * g, t, 0.15); // al alejarse, el recinto queda atrás y oscuro
      if (garOff && t > garOff) { bus.disconnect(gar.pre); garOn = false; garOff = 0; }
    }
    let crOn = false, crOff = 0, hall = null, glass = null, hallOn = false, glassOn = false;
    // sala: reflexiones largas, limpias y anchas. espejo: pocos rebotes, cortos y con todos sus agudos. Son respuestas fijas: sin
    // motor no suenan
    function mkRoom(long) {
      const sr = ctx.sampleRate;
      const n = Math.floor(sr * (long ? 2.6 : 0.24));
      const ir = ctx.createBuffer(2, n, sr);
      const rr = rng(long ? 4242 : 99);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        let e = 0;
        const put = (at, a, w) => { const p = Math.floor(at * sr); for (let j = -w; j <= w; j++) if (p + j >= 0 && p + j < n) d[p + j] += (a * (0.5 + 0.5 * Math.cos((Math.PI * j) / (w + 1)))) / (w + 1); };
        if (long) {
          let lp = 0;
          for (let i = 0; i < n; i++) {
            const t = i / sr;
            lp += (rr() * 2 - 1 - lp) * (0.25 + 0.55 * Math.exp(-t / 0.7));
            d[i] = t < 0.035 ? 0 : lp * Math.min(1, (t - 0.035) / 0.09) * Math.exp(-t / 0.62) * Math.min(1, (2.6 - t) / 0.4) * 0.03;
          }
          for (let k = 0; k < 9; k++) put(0.03 + 0.021 * k + 0.012 * rr(), (rr() < 0.5 ? -1 : 1) * 0.9 * Math.exp(-k / 5), 2);
        } else for (let k = 0; k < 14; k++) put(0.007 + 0.0125 * k + 0.009 * rr(), (rr() < 0.5 ? -1 : 1) * Math.exp(-k / 5.5), 1);
        for (let i = 0; i < n; i++) e += d[i] * d[i];
        for (let i = 0; i < n; i++) d[i] /= Math.sqrt(e);
      }
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = ir;
      const pre = filter('highpass', long ? 260 : 750, 0, conv);
      const g = gain(0, crOut);
      conv.connect(g);
      return { pre, g };
    }
    function crisp(a, dt, t) { // lo que se mueve cuadro a cuadro en los modos nítidos
      const st = NG.AUDIO_STATS;
      const ok = !(st && st.calidad < 3);
      const wantH = M.cr && M.sala > 0 && ok;
      const wantG = M.cr && M.espejo > 0 && ok;
      if (wantH && !hallOn) { if (!hall) hall = mkRoom(true); CR.air.connect(hall.pre); hallOn = true; }
      if (wantG && !glassOn) { if (!glass) glass = mkRoom(false); CR.air.connect(glass.pre); glassOn = true; }
      if (hall) set(hall.g.gain, wantH ? M.sala : 0, t, 0.15);
      if (glass) set(glass.g.gain, wantG ? M.espejo : 0, t, 0.15);
      if (!M.cr) return;
      // una voz oscura se define, pero sigue siendo oscura. Y nítido no es chillón: arriba de todo el motor ya trae sus agudos, y los nuevos se corren
      const r = clamp(num(a.rpm, 4000), 0, 14000);
      const calm = 1 - (a.body === 'sable' ? 0.85 : 0.45) * smooth(9500, 12000, r);
      set(CR.ex.gain, EX_LV * M.brillo * calm * Math.pow(10, (-0.7 * num(DARK[a.body], 0)) / 20) * (0.3 + 0.7 * Math.min(1, 1.6 * work)), t, 0.08);
    }
    let tail = null; // cola de AFTERGLOW: se arma la primera vez que hace falta
    const EX_LV = 5;
    let mode = null, M = MODES.cinta, fxOn = false, fxOff = 0, tailOn = false, fadeV = 0, fadeT = 0, fadeW = 0, selV = 0;
    function mkTail() {
      const n = Math.floor(ctx.sampleRate * 1.5);
      const ir = ctx.createBuffer(2, n, ctx.sampleRate);
      const rr = rng(777);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        let a = 0, b = 0, e = 0;
        for (let i = 0; i < n; i++) {
          const t = i / ctx.sampleRate;
          const k = 0.32 * Math.exp(-t / 0.5) + 0.03; // se apaga de arriba para abajo, como un fósforo
          a += (rr() * 2 - 1 - a) * k;
          b += (a - b) * k;
          d[i] = b * Math.min(1, t / 0.05) * Math.exp(-t / 0.36) * Math.min(1, (1.5 - t) / 0.25);
          e += d[i] * d[i];
        }
        for (let i = 0; i < n; i++) d[i] /= Math.sqrt(e);
      }
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = ir;
      const g = gain(0, FX.agc);
      conv.connect(g);
      return { conv, g };
    }
    function setMode(id, dt, t) {
      if (id !== mode) {
        const first = mode === null;
        mode = id;
        M = MODES[id];
        const tc = first ? 0.004 : 0.1; // ~0.3 s
        if (M.fx) {
          if (!fxOn) { comp.connect(FX.in); fxOn = true; }
          fxOff = 0;
          // si venía apagado, los filtros ya están en su lugar cuando aparece
          for (const [p, v] of [
            [FX.hpA.frequency, M.hp], [FX.hpB.frequency, M.hp], [FX.hpC.frequency, 0.7 * M.hp], [FX.lpA.frequency, M.lp], [FX.lpB.frequency, M.lp],
            [FX.r1.frequency, M.res[0][0]], [FX.r1.gain, M.res[0][1]], [FX.r1.Q, M.res[0][2]],
            [FX.r2.frequency, M.res[1][0]], [FX.r2.gain, M.res[1][1]], [FX.r2.Q, M.res[1][2]],
            [FX.agc.threshold, M.agc[0]], [FX.agc.ratio, M.agc[1]], [FX.agc.attack, M.agc[2]], [FX.agc.release, M.agc[3]],
            [FX.pre.gain, 0.35 + 2.4 * M.sat], [FX.post.gain, 1 / (0.35 + 1.5 * M.sat)],
            [FX.wowG.gain, M.wow / 100 / (2 * Math.PI * 0.55)], [FX.fluG.gain, M.flutter / 100 / (2 * Math.PI * 6.3)],
            [FX.same[0].gain, 0.5 + 0.5 * M.ancho], [FX.same[1].gain, 0.5 + 0.5 * M.ancho],
            [FX.cross[0].gain, 0.5 - 0.5 * M.ancho], [FX.cross[1].gain, 0.5 - 0.5 * M.ancho],
          ]) set(p, v, t, tc);
        } else if (fxOn) fxOff = t + 1.5;
        if (M.cr) {
          if (!crOn) { comp.connect(CR.in); engOut.connect(CR.exIn); crOn = true; }
          crOff = 0;
          for (const [p, v] of [
            [CR.low.gain, M.graves], [CR.mud.gain, M.barro], [CR.pres.gain, M.pres], [CR.air.gain, M.aire],
            [CR.same[0].gain, 0.5 + 0.5 * M.ancho], [CR.same[1].gain, 0.5 + 0.5 * M.ancho],
            [CR.cross[0].gain, 0.5 - 0.5 * M.ancho], [CR.cross[1].gain, 0.5 - 0.5 * M.ancho],
          ]) set(p, v, t, tc);
        } else if (crOn) crOff = t + 1.5;
        set(crOut.gain, M.cr ? Math.pow(10, M.nivel / 20) : 0, t, tc);
        set(dry.gain, M.fx || M.cr ? 0 : 1, t, tc);
        set(wet.gain, M.fx ? Math.pow(10, M.nivel / 20) : 0, t, tc);
      }
      if (fxOff > 0 && t > fxOff) { // apagado del todo: no gasta
        comp.disconnect(FX.in);
        if (tailOn) { tailOn = false; FX.post.disconnect(tail.conv); }
        fxOn = false;
        fxOff = 0;
      }
      if (crOff > 0 && t > crOff) {
        comp.disconnect(CR.in); engOut.disconnect(CR.exIn);
        if (hallOn) { hallOn = false; CR.air.disconnect(hall.pre); }
        if (glassOn) { glassOn = false; CR.air.disconnect(glass.pre); }
        crOn = false;
        crOff = 0;
      }
      if (!fxOn) return;
      const st = NG.AUDIO_STATS;
      const wantTail = M.fx && M.estela > 0 && !(st && st.calidad < 3); // si la máquina va justa, la cola es lo primero que se va
      if (wantTail && !tailOn) {
        if (!tail) tail = mkTail();
        FX.post.connect(tail.conv);
        tailOn = true;
      }
      if (tail) set(tail.g.gain, wantTail ? M.estela : 0, t, 0.15);
      // desvanecimiento de onda corta: un paseo lento, sin compás; y un hueco de fase que barre la banda
      const fd = M.fading || 0;
      if (fd > 0) {
        fadeW -= dt;
        if (fadeW <= 0) { fadeW = 1.2 + 3 * rand(); fadeT = rand(); }
        fadeV += (fadeT - fadeV) * (1 - Math.exp(-dt / 0.9));
        selV += (2 * rand() - 1 - selV) * (1 - Math.exp(-dt / 2.5));
        set(fxOut.gain, Math.pow(10, (-fd * fadeV) / 20), t, 0.2);
        set(FX.r1.frequency, M.res[0][0] * Math.pow(2, clamp(6 * selV, -0.9, 0.9) + 0.5 * (fadeV - 0.5)), t, 0.4);
      } else set(fxOut.gain, 1, t, 0.15);
    }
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
    // punto de escucha: en la cabina los tres filtros están planos
    const def = filter('highshelf', 1300, 0.7, engOut, 0); // modos nítidos: aclara el motor propio si su voz es oscura
    const camHi = filter('highshelf', 2600, 0.7, def, 0);
    const camPk = filter('peaking', 1150, 0.8, camHi, 0);
    const camLo = filter('lowshelf', 140, 0.7, camPk, 0);
    const warm = filter('lowshelf', 170, 0.7, camLo, 0);
    // caño: respuesta de muchos modos; los armónicos la barren y el color no se queda quieto. Distinta por lado.
    const engIn = gain(1, null);
    const engDry = gain(0.72, warm);
    engIn.connect(engDry);
    let engPipe = null;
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
      engPipe = gain(0.68, warm);
      conv.connect(filter('highpass', 330, 0.6, engPipe)); // los graves van derecho, firmes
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
      g.connect(gain(0.75, wallIn)); // su motor también vuelve desde las paredes
      const f = filter('lowpass', 900, 0.5, g);
      rivals.push({ in: f, f, g, p, x: 0, z: 1, d: 1e9, rpm: 0, cl: 0, on: false, wait: 0, voz: 0, thr: 1, v: 50, gear: 5, tail: 0.5, rp: 0 });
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
        numberOfInputs: 0, numberOfOutputs: 5, outputChannelCount: [2, 1, 1, 1, 1],
        processorOptions: { offline: typeof ctx.startRendering === 'function', deterministic: !!opts.deterministic, voices: VOICE_IDS.map((id) => cleanVoice(VOICES[id])) },
      });
      node.connect(engIn, 0);
      node.connect(gain(1.5, bus), 4); // llave, bomba y golpe
      // estado del sonido, para mirar desde la consola: NG.AUDIO_STATS
      const ST = (NG.AUDIO_STATS = { modo: 'worklet', carga: 0, cargaMax: 0, picoMs: 0, picoMaxMs: 0, bloqueMs: (128 / ctx.sampleRate) * 1000, tarde: 0, calidad: 4, calidadMin: 4, cortes: 0, cortesMs: 0, reinicios: 0, ensayoMs: 0, latenciaMs: 0 });
      toMotor = (m) => node.port.postMessage(m);
      let cut0 = null;
      restat = () => { // la cuenta empieza cuando empieza a oírse
        cut0 = null;
        ST.cargaMax = ST.picoMaxMs = ST.tarde = 0;
        ST.calidadMin = ST.calidad;
      };
      node.port.onmessage = (e) => {
        const q = e.data;
        if (q.listo) { onWarm(); return; }
        if (q.dry >= 0) { onDry(q.dry); return; }
        ST.carga = q.carga;
        ST.cargaMax = Math.max(ST.cargaMax, q.carga);
        ST.picoMs = q.pico;
        ST.picoMaxMs = Math.max(ST.picoMaxMs, q.pico);
        ST.tarde += q.tarde;
        calmN = q.carga < 0.5 && q.tarde === 0 ? calmN + 1 : 0;
        ST.calidad = q.calidad;
        ST.calidadMin = Math.min(ST.calidadMin, q.calidad);
        ST.reinicios = q.reinicios;
        ST.latenciaMs = Math.round((ctx.outputLatency || ctx.baseLatency || 0) * 1000);
        const u = ctx.playbackStats || ctx.playoutStats; // cortes de verdad, contados por el navegador (si los informa)
        if (u) {
          const c = num(u.underrunEvents, 0);
          const ms = num(u.underrunDuration, 0) * 1000;
          if (cut0 === null) { cut0 = [c, ms]; ST.cortes = 0; }
          const d = c - cut0[0] - ST.cortes;
          if (d > 0) calmN = -1;
          ST.cortes = c - cut0[0];
          ST.cortesMs = Math.round(ms - cut0[1]);
          if (d > 0) node.port.postMessage({ cuts: d });
        }
      };
      for (let i = 0; i < 3; i++) node.connect(rivals[i].in, i + 1);
      const P = {};
      node.parameters.forEach((v, k) => { P[k] = v; });
      let ups = 0;
      let vozT = 0;
      const sent = VOICE_IDS.map((id) => JSON.stringify(VOICES[id]));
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
          for (let i = 0; i < KNOBS.length; i++) P[KNOBS[i]].setValueAtTime(clamp(num(TUNE[KNOBS[i]], 1) * num(KM[KNOBS[i]], 1), 0, 2), t);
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
        voice(i, t) {
          P.voz.setValueAtTime(i, t);
          if (i > 0 && (t - vozT > 1 || t < vozT)) { // ¿la retocaron en vivo?
            vozT = t;
            const q = JSON.stringify(VOICES[VOICE_IDS[i]]);
            if (q !== sent[i]) {
              sent[i] = q;
              node.port.postMessage({ i, v: cleanVoice(VOICES[VOICE_IDS[i]]) });
            }
          }
        },
        shift(t) { P.up.setValueAtTime(++ups, t); }, // subió: resorte
        down(t) { P.down.setValueAtTime(++downs, t); }, // bajó: oleada
        cam(i, t) { P.cam.setValueAtTime(i, t); },
        ign(g, t) { // lo que solo existe arrancando o parado
          P.ral.setValueAtTime(g.ral, t);
          P.crk.setValueAtTime(g.crk, t);
          P.clic.setValueAtTime(g.nclic, t);
          P.clicT.setValueAtTime(g.tono, t);
          P.bom.setValueAtTime(g.bom, t);
          P.bomF.setValueAtTime(g.bomF, t);
          P.gol.setValueAtTime(g.gol, t);
          P.golA.setValueAtTime(g.golA, t);
          P.golF.setValueAtTime(g.golF, t);
          P.bur.setValueAtTime(g.bur, t);
          P.burF.setValueAtTime(g.burF, t);
        },
        rival(i, r, t) { // r = null: esa voz se calla
          P['on' + i].setValueAtTime(r ? 1 : 0, t);
          if (!r) return;
          P['rpm' + i].setValueAtTime(acoustic(r.rpm, 12500), t);
          P['voz' + i].setValueAtTime(r.voz, t);
          P['thr' + i].setValueAtTime(r.thr, t);
          P['gear' + i].setValueAtTime(r.gear, t);
          P['speed' + i].setValueAtTime(r.v, t);
          P['dist' + i].setValueAtTime(r.d, t);
          P['vel' + i].setValueAtTime(r.cl, t);
          P['tail' + i].setValueAtTime(r.tail, t);
          P['dop' + i].setValueAtTime(clamp(num(TUNE.doppler, 1.5), 0, 3), t);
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
      let vi = 0;
      let vz = null; // sin worklet la voz es una aproximación: registro, acorde y dientes
      src = {
        voice(i) {
          if (i === vi) return;
          vi = i;
          vz = i > 0 ? cleanVoice(VOICES[VOICE_IDS[i]]) : null;
        },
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
          set(tr1.frequency, speed * (vz ? vz.dientes.final : 13.1), t, 0.03);
          set(tr2.frequency, speed * (vz ? vz.dientes.par[Math.min(gearF, vz.dientes.par.length - 1)] : 36.5 - 2.4 * gearF), t, 0.09);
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
          const xv = clamp(Math.log(rpm / AC_LO) / AC_OCT, 0, 1);
          set(freq.offset, vz ? (vz.lo * Math.pow(vz.hi / vz.lo, xv)) / 10 : rpm / 120, t, 0.018);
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
          const vr = (k) => { const r = vz.notas[k].r; return 10 * (Array.isArray(r) ? r[Math.round(x * (r.length - 1))] : r); };
          set(ratB.gain, vz ? vr(1) : 11 + 0.9 * x * load + 0.12 * (rand() - 0.5), t, 0.3);
          set(ratS.gain, vz ? vr(2) : 10.35 + 0.2 * (rand() - 0.5), t, 0.3);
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
        ign() {},
        cam() {}, // sin worklet, el punto de escucha lo hacen los filtros del grafo
        rival(i, r, t) {
          if (!r) return;
          const q = r.voz > 0 ? FACTORY[VOICE_IDS[r.voz]] : null;
          const ac = acoustic(r.rpm, 12500);
          const u = clamp(Math.log(ac / AC_LO) / AC_OCT, 0, 1);
          const f = (q ? (q.lo * Math.pow(q.hi / q.lo, u)) / 10 : ac / 120) * clamp(343 / (343 - r.cl), 0.74, 1.4);
          const c = q ? q.notas[1].r : 1.185;
          set(ro[i].frequency, f, t, 0.03);
          set(ro[i].compan.frequency, f * (Array.isArray(c) ? c[Math.round(u * (c.length - 1))] : c), t, 0.03);
        },
      };
      info.mode = 'fallback';
      if (onWarm) onWarm();
      NG.AUDIO_STATS = { modo: 'respaldo', error: info.error };
    }

    let onWarm;
    let calmN = 0; // informes seguidos sin apuro del hilo de audio
    let restat = () => {};
    let onDry = () => {};
    let toMotor = null;
    const warmed = new Promise((ok) => { onWarm = ok; }); // los motores ya están compilados
    let ready;
    if (!opts.noWorklet && ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      ready = new Promise((resolve) => {
        const fail = (e) => {
          info.error = String((e && e.message) || e);
          useFallback();
          resolve(false);
        };
        try {
          const code = opts.badWorklet ? 'throw new Error("prueba")' : '(' + workletMain + ')(' + engineCore + ',' + engineBank + ',' + engineRivals + ',' + enginePanel + ');';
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
    let camPrev = null;
    let gust2 = 0;
    let shiftAge = 1;
    const KM = {}; // multiplicador de perillas mientras arranca
    const ig = { ac: 3500, amp: 1, load: 0, thr: 0, v: 0, vol: 0, osc: 0, sh: 0, eb: 0, ral: 0, crk: 0, clic: 0, bom: 0, bomF: 100, gol: 0, fur: 0, on: 0, bur: 0, bf: 1 };
    const igOut = { ral: 0, crk: 0, nclic: 0, tono: 1, bom: 0, bomF: 100, gol: 0, golA: 0, golF: 50, bur: 0, burF: 500 };
    let clicWas = 0;
    let still = 0, gasS = 0; // parado; gas, lento
    let shake = 0, shakeT = 0, shakeW = 0;
    let igM = 0; // 1 = manda el encendido, 0 = manda la física
    let igOff = false;
    let igFirst = true;
    let ralWas = 0;
    let inside = 0; // 1 = dentro del garage
    let revRate = 0;

    function set(param, v, t, tc) {
      param.setTargetAtTime(v, t, tc);
    }
    function hit(param, peak, t, hold, decay) { // entra en ~60 ms y se va despacio: un empujón, no un golpe
      param.cancelScheduledValues(t);
      param.setTargetAtTime(peak, t, 0.025);
      param.setTargetAtTime(0, t + hold, decay);
    }

    const RIV_LV = 2.1;
    const got = [null, null, null]; // rival asignado a cada voz en este frame
    const taken = [false, false, false];
    const TOPS = (CAR.gearTopSpeed && [...CAR.gearTopSpeed]) || [38, 50, 62, 73, 83, 91, 97, 102, 111, 124];
    // [escape crudo, caño, graves dB, medios dB, agudos dB, viento, brillo del viento, cola, paredes, gomas, rivales, corte rivales, casco]
    const CAMS = {
      cockpit: [0.72, 0.68, 0, 0, 0, 1, 1, 1, 1, 1, 0.8, 0.6, 1],
      tcam: [1.05, 0.12, -7, -3, 8, 1.75, 1.6, 1.3, 1.25, 1.15, 1.1, 1.15, 0.5],
      chase: [1, 0.1, 5, 2.5, 6, 0.7, 1.35, 1.7, 1.9, 1.35, 1.15, 1.25, 0.35],
    };
    let cam = CAMS.cockpit;
    let camBack = 0; // m que está el oído detrás del piloto
    function updateRivals(others, dt, t, own) {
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
            let c = Math.abs(o.dist - rivals[v].d0) + Math.abs(num(o.rpm, 8000) - rivals[v].rpm) / 400;
            if (o.body && rivals[v].body && o.body !== rivals[v].body) c += 20; // es otro auto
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
          rivals[v].body = null;
          rivals[v].rp = 0;
          rivals[v].fresh = true;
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
            if (r.wait <= 0 && src) src.rival(v, null, t);
          }
          continue;
        }
        r.wait = 0;
        r.d0 = Math.max(0, o.dist);
        if (o.body) r.body = o.body;
        r.voz = Math.max(0, VOICE_IDS.indexOf(r.body));
        r.rpm = clamp(num(o.rpm, 8000), 2500, 13000);
        // en el marco del oído: x derecha, z adelante. Sin dx/dz, se arma con pan (adelante)
        const pan = clamp(num(o.pan, 0), -1, 1);
        const dx = num(o.dx, pan * (r.d0 + 6));
        const dz = num(o.dz, Math.sqrt(Math.max(1, r.d0 * r.d0 - dx * dx))) + camBack;
        r.d = Math.hypot(dx, dz);
        const clo = clamp(num(o.closing, 0), -120, 120);
        r.cl += (clo - r.cl) * (1 - Math.exp(-dt / 0.06));
        // su velocidad y su marcha, para los dientes y el momento de su motor
        const vr = clamp(own + (dz - camBack > 0 ? -clo : clo), 5, 125);
        r.v += (vr - r.v) * (r.fresh ? 1 : 1 - Math.exp(-dt / 0.3));
        let bg = r.gear;
        let be = r.fresh ? 1e9 : Math.abs((TOPS[bg - 1] * r.rpm) / 12500 - r.v) - 3; // que no dude entre dos
        for (let g = 1; g <= TOPS.length; g++) {
          const e = Math.abs((TOPS[g - 1] * r.rpm) / 12500 - r.v);
          if (e < be) { be = e; bg = g; }
        }
        r.gear = bg;
        // gas: el que manda, o lo que dicen las vueltas
        const dr = r.rp > 0 && dt > 0 ? (r.rpm - r.rp) / dt : 0;
        r.rp = r.rpm;
        const th = Number.isFinite(o.throttle) ? clamp(o.throttle, 0, 1) : dr < -2500 ? 0.1 : 1;
        r.thr += (th - r.thr) * (r.fresh ? 1 : 1 - Math.exp(-dt / 0.08));
        r.tail = 0.5 + (0.5 * dz) / Math.max(3, r.d); // adelante mío: le veo la cola. Atrás: viene de trompa
        r.fresh = false;
        if (src) src.rival(v, r, t); // el doppler lo hace la distancia, adentro
        set(r.f.frequency, (1100 + 10500 / (1 + r.d / 16)) * cam[11], t, 0.08);
        const vol = clamp(num(TUNE.rivales, 1), 0, 2) * cam[10] * (1 - inside) * (1 - inside); // en el garage, la pista no se oye
        set(r.g.gain, ((RIV_LV * vol) / (1 + r.d / 7)) * (1 - smooth(80, 120, r.d0)), t, 0.06);
        if (r.p.positionX) {
          const k = 1 / Math.max(2.5, r.d);
          const wide = clamp(num(TUNE.envolvente, 1), 0, 1.5);
          set(r.p.positionX, dx * k * Math.min(1, wide), t, 0.03);
          set(r.p.positionY, 0.12, t, 0.03);
          set(r.p.positionZ, -dz * k, t, 0.03);
        }
      }
    }

    function update(a, dt, t) {
      dt = clamp(num(dt, 1 / 60), 0, 0.1);
      setMode(modeOf(a.filter, a.imageFilter), dt, t);
      if (crOn) crisp(a, dt, t);
      set(def.gain, M.cr ? M.def * num(DARK[a.body], 0) : 0, t, 0.12);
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
      revRate += ((dt > 0 ? (rpm - rpmPrev) / dt : 0) - revRate) * (1 - Math.exp(-dt / 0.05));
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
      // En punto muerto no hay auto contra qué empujar, pero subir de vueltas cuesta: es la inercia del motor. Con eso el acelerón
      // en vacío tiene cuerpo, y sostenido queda más liviano que con marcha.
      const want = gear === 0 ? clamp(0.24 * smooth(0.02, 0.6, loadSm) + 0.6 * smooth(300, 9000, revRate) * smooth(0.02, 0.3, loadSm), 0, 0.85) : smooth(0, 0.85, loadSm) * (1 - 0.9 * smooth(0.05, 0.6, spin)) * (0.2 + 0.8 * smooth(0.05, 0.8, pull));
      work += (want - work) * (1 - Math.exp(-dt / (want > work ? 0.09 : 0.11)));
      spinS += (spin - spinS) * (1 - Math.exp(-dt / 0.08));
      // Retención: con marcha puesta y gas cerrado, las ruedas arrastran al motor contra su compresión. Crece con las
      // vueltas, con lo que frena el auto y justo después de un rebaje; si las traseras se bloquean, ya no lo arrastran.
      justDown *= Math.exp(-dt / 0.7);
      const dec = clamp((-ax - kDrag * v * v) / 14, 0, 1);
      const ebT = gear === 0 ? 0.42 * (1 - smooth(0.04, 0.3, thr)) * smooth(4500, 9500, rpm) : v < 2 ? 0 : (1 - smooth(0.04, 0.4, thr)) * smooth(4300, 10300, rpm)
        * Math.min(1, 0.8 + 0.12 * dec + 0.25 * justDown) * (1 - 0.8 * clamp(num(a.lockR, 0), 0, 1));
      ebS += (ebT - ebS) * (1 - Math.exp(-dt / (ebT > ebS ? 0.05 : 0.16)));
      // qué cara del diente apoya, y cuánto sacude el piso
      const mesh = gear === 0 ? 0 : clamp(work * 1.4 - Math.max(ebT, 0.4 * (1 - smooth(0.04, 0.3, thr))) * 1.4, -1, 1);
      const bump = clamp(Math.abs(num(a.bump, 0)) / 8, 0, 1.5);
      if (src) {
        src.voice(Math.max(0, VOICE_IDS.indexOf(a.body)), t); // sin carrocería, o desconocida: la fórmula
        // encendido: -1 callado, t >= 0 arrancando, nada = normal
        const ign = Number.isFinite(a.ignition) ? a.ignition : null;
        if (ign !== null) {
          ignAt(a.body, ign < 0 ? 0 : ign, ig);
          igM = 1;
        } else igM = igM > 0.002 ? igM * Math.exp(-dt / 0.12) : 0; // entrega el mando sin escalón
        const off = ign !== null && ign < 0;
        const RQ = ralOf(a.body);
        const GQ = ignOf(a.body);
        // parado (se va de a poco al empezar a rodar), y cuánto falta para las vueltas de siempre. Todo continuo: las vueltas que se
        // oyen salen de las de la física por una curva sola, y lo desparejo se empareja entre el ralentí y el doble
        still += (1 - smooth(1, 10, v) - still) * (1 - Math.exp(-dt / 0.3));
        if (still < 0.002) still = 0;
        gasS += (thr - gasS) * (1 - Math.exp(-dt / 0.16));
        const lift = still * (POSE.rpm - 4000) * (1 - smooth(4000, 8000, rpm)); // parado, corrido hasta la pose
        const rv = rpm + lift;
        const near = still * (1 - smooth(4000, 7000, rpm)); // cuánto está en ralentí de verdad
        const kR = Math.pow(RQ.k, POSE.still * still * ralUp(rv));
        const ralS = POSE.still * still * ralIrr(rv, Math.max(gasS, POSE.gas * near));
        const im = igM;
        const lerp = (p, q) => p + (q - p) * im;
        const ral = lerp(ralS, ig.ral);
        const ne = lerp(near, ig.ral / idleRal());
        const amp = off ? 0 : lerp(1, ign !== null ? ig.amp : 1) * Math.pow(10, (ral * RQ.db) / 20) * (1 + im * (ig.crk * -0.62 + ig.fur * (1.5 + 1.5 * GQ.patada)));
        if (im > 0 || igOff !== off || ral > 0 || ralWas > 0) set(engIn.gain, amp, t, igFirst ? 0.001 : off ? 0.12 : ign === null ? 0.12 : 0.02);
        ralWas = ral;
        igOff = off;
        igFirst = false;
        // cada clic es un número que sube: el hilo de audio hace el resto
        if (ign !== null && ig.clic > clicWas) igOut.nclic += ig.clic - clicWas;
        clicWas = ign !== null ? ig.clic : 0;
        igOut.tono = ig.clic > GQ.clics.length ? -0.8 * GQ.tono : GQ.tono;
        igOut.ral = ral;
        igOut.crk = im * ig.crk;
        igOut.bom = ign !== null && !off ? ig.bom : 0;
        igOut.bomF = ig.bomF;
        igOut.gol = ign !== null && !off ? ig.gol : 0;
        igOut.bur = ign !== null && !off ? 0.62 * ig.bur : 0;
        igOut.burF = GQ.motorcito * ig.bf;
        igOut.golA = GQ.patada;
        igOut.golF = GQ.sub;
        src.ign(igOut, t);
        // el auto tiembla en ralentí con su motor, a los tirones y sin compás
        shakeW -= dt;
        if (shakeW <= 0) { shakeW = 0.05 + 0.16 * rand(); shakeT = 2 * rand() - 1; }
        shake += (shakeT - shake) * (1 - Math.exp(-dt / 0.045));
        const tre = ral * 0.7 * RQ.tiembla * shake;
        if (im > 0) {
          const f = ig.fur;
          KM.transmision = lerp(1, 2 * ig.vol);
          KM.monstruo = lerp(1, 1 + 0.6 * f);
          KM.desgarro = lerp(1, 1 + 0.35 * f);
          KM.grave = lerp(1, 1 + 0.9 * f + 0.5 * ig.crk);
        } else KM.transmision = KM.desgarro = KM.monstruo = KM.grave = 1;
        KM.organico = 1;
        src.car(im > 0.5 ? 1 : gear, lerp(v, ig.v), lerp(Math.max(torque * (1 - 0.8 * spinS), POSE.torque * near), 0.9), t, lerp(mesh + (Math.max(mesh, POSE.mesh) - mesh) * near, 0.8 * ig.vol), bump);
        const wl_ = num(a.wallL, 14);
        const wr_ = num(a.wallR, 14);
        src.floor(clamp(num(a.kerb, 0), 0, 1), a.offTrack ? 1 : 0, clamp((wl_ - wr_) / 3, -1, 1), t);
        const ln = RQ.carga * ral;
        const wk = Math.max(lerp(work, ig.load), POSE.load * ne); // el motor siempre está haciendo algo
        if (im > 0) src.engine(lerp(acoustic(rv, rpmMax) * kR, ig.ac), wk + ln * (1 - wk), t, lerp(acoustic(base + lift, rpmMax) * kR, ig.ac), lerp(osc, 0), lerp(shunt, ig.sh) + tre, true, Math.max(ln, POSE.thr * ne, lerp(smooth(0, 0.85, loadSm), ig.thr)), spinS * (1 - im), lerp(ebS, ig.eb));
        else if (still > 0) src.engine(acoustic(rv, rpmMax) * kR, wk + ln * (1 - wk), t, acoustic(base + lift, rpmMax) * kR, osc, shunt + tre, phys, Math.max(ln, POSE.thr * ne, smooth(0, 0.85, loadSm)), spinS, ebS);
        else src.engine(acoustic(rpm, rpmMax), work, t, acoustic(base, rpmMax), osc, shunt, phys, smooth(0, 0.85, loadSm), spinS, ebS);
        inside = clamp(num(a.garage, 0), 0, 1);
        garage(inside, t);
      }
      // desde dónde se escucha: se cruza en ~0.4 s
      cam = CAMS[a.cam] || CAMS.cockpit;
      camBack = cam === CAMS.chase ? 6 : 0;
      if (src) src.cam(cam === CAMS.tcam ? 1 : cam === CAMS.chase ? 2 : 0, t);
      if (cam !== camPrev) {
        const tc = camPrev ? 0.13 : 0.005;
        camPrev = cam;
        set(engDry.gain, cam[0], t, tc);
        set(engPipe.gain, cam[1], t, tc);
        set(camLo.gain, cam[2], t, tc);
        set(camPk.gain, cam[3], t, tc);
        set(camHi.gain, cam[4], t, tc);
      }
      set(engOut.gain, opts.solo === 'rest' ? 0 : 1, t, 0.04);
      set(warm.gain, 2 * (1 - x), t, 0.05);
      // el lugar: qué tan cerca está cada pared, si es un rulo o está abierto
      const env = clamp(num(TUNE.envolvente, 1), 0, 1.5);
      const loop = smooth(0.003, 0.013, num(a.kapV, 0));
      const dl = clamp(num(a.wallL, 14), 1.5, 40);
      const dr = clamp(num(a.wallR, 14), 1.5, 40);
      const near = clamp(2.5 / dl + 2.5 / dr - 0.36, 0, 1); // 0 en el medio de la pista, ~0.6 pegado a una pared
      set(revOut.gain, (0.14 + 0.07 * x * x) * (1 + 1.1 * loop + 0.5 * near) * space * (0.4 + 0.6 * env) * cam[7] * (M.cr ? M.lugar : 1), t, 0.15);
      for (let c = 0; c < 2; c++) {
        const d = c ? dr : dl;
        const w = walls[c];
        set(w.d.delayTime, (2 * d) / 343 + (c ? 0.0009 : 0), t, 0.12);
        set(w.tone.frequency, 900 + 5200 / (1 + d / 5), t, 0.1);
        set(w.g.gain, (2.2 * space * env * cam[8]) / (1 + d / 2.6), t, 0.08);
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
        set(wind[c].g.gain, 0.17 * cam[5] * w2 * side * clamp(gu, 0.5, 1.6), t, 0.15);
        set(wind[c].lp.frequency, (180 + 3.2 * Math.min(v, 90)) * cam[6], t, 0.1);
        set(wind[c].lp2.frequency, (220 + 3.2 * Math.min(v, 90)) * clamp(gu, 0.7, 1.35) * cam[6], t, 0.15);
      }
      set(buffetG.gain, 0.2 * w2 * cam[12], t, 0.08);
      set(roadG.gain, 0.22 * Math.pow(vw / 97, 1.2), t, 0.08);

      // gomas: información, así que cuando chillan el motor cede un poco
      const s = smooth(0.03, 1, slip) * smooth(1, 10, v);
      const lk = Number.isFinite(a.lockF) ? clamp(a.lockF, 0, 1) : 0.5;
      const sq = 0.75 * Math.pow(s, 1.1);
      set(tyreG.gain, cam[9] * sq * (0.45 + 0.55 * lk), t, 0.05);
      set(tyreR.gain, cam[9] * sq * (0.75 - 0.5 * lk), t, 0.05);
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

      updateRivals(a.others, dt, t, v);
    }

    return {
      update,
      ready,
      warmed,
      calm: () => info.mode !== 'worklet' || calmN >= 4,
      restat: () => restat(),
      dry(k, cb) { if (!toMotor) return false; onDry = cb; toMotor({ dry: k }); return true; },
      dryEnd() { if (toMotor) toMotor({ dryEnd: 1 }); },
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
  const LATENCY = 0.03; // s. Con el mínimo ('interactive', 5 ms) cualquier tropiezo de la Mac era un corte
  NG.createAudio = function createAudio() {
    let ctx = null;
    let graph = null;
    let paused = false;
    let vol = 0.7;
    let timer = 0;
    let lead = NaN; // reloj del audio menos reloj del monitor
    let last = 0;

    let cold = false; // calentando: el contexto espera quieto, así no arranca debiendo sonido (eran 2 s de cortes)
    function warm() {
      if (!cold) return;
      ready = true;
      rehearse();
    }
    let ready = false; // el worklet ya existe
    function start() { // hay lo mínimo compilado: que ande el contexto
      if (!cold) return;
      cold = false;
      if (!paused) { wake(); open(); }
    }
    // Ensayo. Mientras se está en el menú, el motor maneja de mentira con el contexto suspendido (ver dryRun): el navegador termina
    // de compilar todo ahí y no en los primeros segundos de pista. De a pedacitos, con aire en el medio, para no apurar a la música.
    let rehearsing = false;
    let settled = false;
    let dryK = 0;
    let dryOk = 0;
    const MIN_DRY = 170;
    function rehearse() {
      if (settled || rehearsing || !graph || !ready) return;
      rehearsing = true;
      const born = performance.now();
      const step = () => {
        if (!rehearsing) return;
        if (!graph.dry(dryK, (ms) => {
          dryK++;
          dryOk = ms <= 9 ? dryOk + 1 : 0;
          if (NG.AUDIO_STATS) NG.AUDIO_STATS.ensayoMs = Math.round(performance.now() - born);
          if (!paused && dryK > MIN_DRY) { stopRehearsal(); start(); return; } // están esperando: con esto alcanza para arrancar
          if ((dryK > 260 && dryOk > 60) || dryK > 900) { settled = dryOk > 60; stopRehearsal(); start(); return; }
          if (rehearsing) setTimeout(step, paused ? 14 : 0);
        })) { rehearsing = false; start(); }
      };
      step();
    }
    function stopRehearsal() {
      if (!rehearsing) return;
      rehearsing = false;
      graph.dryEnd();
    }
    let fresh = true; // la primera vez no se abre hasta que el hilo de audio esté acomodado (o 3 s como mucho): mejor callado que roto
    let waiting = 0;
    // Al volver de una pausa la salida sigue cerrada hasta el primer cuadro: ahí se sabe si el motor anda. Si viene apagado
    // (ignition = -1), cerrada se queda, y lo que había quedado sonando (vueltas, rivales, colas) se va sin que se oiga.
    let held = false;
    let isOpen = false;
    function shut() {
      held = isOpen = false;
      if (graph && ctx) graph.fade(0, ctx.currentTime);
    }
    function open() {
      if (cold || waiting || isOpen) return;
      if (!fresh) { held = true; return; }
      const t0 = ctx.currentTime;
      waiting = setInterval(() => {
        if (paused) { clearInterval(waiting); waiting = 0; return; }
        const c = ctx.currentTime - t0;
        if (!(c > 0.12 && (settled || graph.calm())) && c < 3) return;
        clearInterval(waiting);
        waiting = 0;
        fresh = false;
        settled = true;
        graph.restat();
        held = true;
        audibleAt = ctx.currentTime + 0.1;
      }, 40);
    }
    let audibleAt = Infinity;
    function wake() {
      if (cold) return;
      const p = ctx.resume();
      if (p && p.catch) p.catch(() => {});
    }
    function sleepLater() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (paused && ctx && !cold) ctx.suspend().catch(() => {});
      }, 160);
    }

    return {
      // true cuando ya se escucha (recién abierta la página tarda ~2.5 s): antes de eso, un encendido se perdería el principio
      audible: () => !!ctx && !paused && ctx.state === 'running' && ctx.currentTime >= audibleAt,
      resume() {
        if (!ctx) {
          const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
          if (!AC) return;
          ctx = new AC({ latencyHint: LATENCY });
          cold = true;
          ctx.suspend().catch(() => {});
          graph = buildGraph(ctx);
          graph.warmed.then(warm);
          setTimeout(() => { if (!ready) { ready = true; start(); } }, 4000);
          graph.mute();
          graph.setVolume(vol, ctx.currentTime);
        }
        clearTimeout(timer);
        wake();
        if (paused) sleepLater();
        else open();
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
        if (!p && dryK > MIN_DRY) { stopRehearsal(); start(); }
        if (p) {
          shut();
          if (!cold && !settled) rehearse();
          sleepLater();
        } else {
          wake();
          open();
        }
      },
      frame(dt, a) {
        if (!graph || paused || !a || ctx.state !== 'running') return;
        // Con un búfer de 32 ms el reloj del audio avanza a saltos: si se agenda "ahora", dos cuadros caen juntos y el
        // siguiente llega tarde. Se agenda contra un reloj parejo, el del monitor, corrido para no caer nunca en el pasado.
        const w = performance.now() / 1000;
        const c = ctx.currentTime;
        if (!(Math.abs(c - w - lead) < 0.15)) lead = c - w; // primera vez, o vuelve de una pausa
        lead = Math.max(c - w, lead - 0.0002 * clamp(num(dt, 0), 0, 0.1));
        let t = w + lead;
        if (MODES[modeOf(a.filter, a.imageFilter)].cinta) t = tapeClock(t);
        last = t < last && last - t < 0.1 ? last : t;
        graph.update(a, dt, Math.max(c, last));
        if (held && !(a.ignition < 0)) {
          held = false;
          isOpen = true;
          graph.fade(1, c);
        }
      },
      // corta todo ya mismo; vuelve solo con el primer cuadro que traiga motor (ignition null o >= 0)
      silence() {
        if (!ctx || !graph) return;
        shut();
        held = !paused && !fresh;
      },
    };
  };

  // para pruebas: renderizado offline y núcleo del motor
  NG.buildAudioGraph = buildGraph;
  NG.buildAudioGraph.core = engineCore;
  NG.buildAudioGraph.bank = engineBank;
  NG.buildAudioGraph.field = engineRivals;
})();
