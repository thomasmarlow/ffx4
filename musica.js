// FFx4 — música y sonidos de menú: algo enorme y luminoso que se abre. Sin muestras, sin batería, sin fin.
//
// Qué define el arranque de una PS2 y los menús de consola del 2000 (lo que se busca acá, sin copiar ninguna melodía):
//  1. todo se hincha desde la nada: nada empieza, aparece; y cada tanto el espacio entero se abre y vuelve a cerrarse;
//  2. medios llenos de aire y voces sintéticas que respiran, un grave suave que es presión y no peso, y arriba una nube de vidrio;
//  3. la complejidad está en que nada queda quieto: cada parcial late, se desafina y se mueve por su cuenta en un lugar inmenso;
//  4. armonía suspendida, lidia, de quintas abiertas: misterio con asombro, sereno. No pide resolver, no amenaza, no llora.
//
// setPaused(true) = silencio total (duerme el contexto): NO llamarlo en la pausa del juego, que sigue sonando como el menú.
// Con volumen 0 o la pestaña oculta se duerme sola. ui(kind, dir) suena igual con la música en 0 (MUSIC_TUNE.ui).
// intro(dur): la sala que se abre al entrar al sitio; crece desde la nada y se disuelve en la música, que ya viene debajo.
//
// Todo el sonido sale de un AudioWorklet (`core`), que lee tablas calculadas al arrancar en un Worker (`tablas`):
//  - tablas: 4 s por nota donde cada armónico son 5–11 líneas desafinadas a su manera. Cinco timbres: aire cerrado y abierto,
//    coro en u y en a, cristal. Cada voz cruza entre ellos mientras suena, en posiciones distintas para cada oído;
//  - seis voces de acorde (aire + coro), cristales altos que aparecen y se van, FM suave con índice que respira, parciales
//    sueltos, nube de granos, destellos de muchos parciales y presión grave;
//  - espacio: difusión, red de 12 retardos modulados y "shimmer": la cola vuelve a entrar una octava arriba.
// La armonía (abajo) está escrita en frases; acá solo se eligen, se transponen y se conducen las voces de a una.
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  // Se lee en vivo (los cambios entran con rampa), salvo `semilla` y `afinacion`, que se leen al crear.
  const TUNE = (NG.MUSIC_TUNE = NG.MUSIC_TUNE || {});
  const DEF = {
    nivel: 1,        // 0..1.5  volumen general de la música
    // sonidos de menú. nivel: 0..1.5. tipos: cuántos hay (solo lectura). tipo, cambia desde el próximo blip: 0 vidrio, 1 gota,
    // 2 cristal, 3 consola, 4 soplo, 5 madera, 6 pulso, 7 campanita
    ui: { nivel: 0.8, tipo: 3, tipos: 8 },
    intro: 1,        // 0..1.5  presencia de la apertura al entrar al sitio
    introLuz: 1,     // 0..1.5  cuánta nube y brillo tiene esa apertura
    manejo: 0.5,     // 0..1    cuánto queda manejando respecto del menú
    apertura: 1,     // 0..1.5  cuánto se abre con la velocidad
    brillo: 1,       // 0..2    aire abierto y vocales claras
    aire: 1,         // 0..1.5  (de acá a `sub`: nivel de cada capa)
    coro: 1,
    cristal: 1,
    fm: 1,
    parciales: 1,
    granos: 1,
    destellos: 1,
    sub: 1,
    reverb: 1,       // 0..1.5
    shimmer: 1,      // 0..1.5
    densidad: 1,     // 0.5..1.3 cantidad de voces
    lentitud: 1,     // 0.4..2  duración de los acordes
    region: '',      // nombre de una región = va a esa y se queda; '' = viaja sola
    afinacion: -35,  // centésimas respecto de la = 440
    semilla: 0,      // 0 = distinta en cada sesión
    sonando: '',     // (solo lectura) región y acorde que suenan ahora
  };

  // Acorde: fundamental + color + /bajo. sube: transportes posibles, en semitonos. voces: [mín, máx] a lo largo de la frase.
  // acorde: s por acorde. luz: cuánto se abre el timbre. coro y cristal: ×nivel.
  const REGIONES = {
    casa: { // re luminoso, sol lidio
      sube: [0], voces: [4, 6], acorde: [13, 22], luz: 0.5, coro: 1, cristal: 1,
      frases: [
        'Dadd9/D Glid/D D69/D Asus9/D GM9/D Bm11/D Dsus2/D',
        'GM9/G Glid6/G D69/F# Em11/G Asus9/G Dadd9/A GM13/B',
        'DM9/A D69/A A#lid/A Fadd9/A CM9/G Glid/G Asus9/G',
      ],
    },
    cielo: { // mi lidio: la más clara
      sube: [0, 10, 3], voces: [4, 6], acorde: [12, 21], luz: 0.8, coro: 0.9, cristal: 1.3,
      frases: [
        'Elid/E BM9/E C#m11/E AM9/E Elid/B F#sus9/B Eadd9/B',
        'AM9/E Alid/E Eadd9/E BM13/F# G#m11/F# Elid/G# E69/G#',
      ],
    },
    escalera: { // cada paso sube una quinta de luz: fa, do, sol, re, la, mi, si
      sube: [0, 2, 9], voces: [4, 6], acorde: [12, 20], luz: 0.75, coro: 1.2, cristal: 1,
      frases: [
        'FM9/C Clid/C GM9/D Dlid/D AM9/E Elid/E BM9/F#',
        'Clid/G GM9/G Dadd9/F# Alid/E E69/E Blid/D#',
      ],
    },
    terceras: { // el mismo cielo desde tres lugares: re, fa#, si bemol
      sube: [0, 4, 8], voces: [4, 6], acorde: [14, 23], luz: 0.6, coro: 1.1, cristal: 1.1,
      frases: [
        'DM9/D Dlid/D F#69/C# F#M9/C# A#M9/D A#lid/D D69/D',
        'GM9/D D#M9/D Blid/D# B69/D# GM13/D Glid/D',
      ],
    },
    glaciar: { // quintas y cuartas abiertas, casi quieta
      sube: [0, 5, 10], voces: [3, 5], acorde: [17, 29], luz: 0.35, coro: 0.6, cristal: 1.2,
      frases: [
        'Dsus2/D Asus2/D Esus2/E Asus/E Bsus/E F#sus/E Dsus2/A',
        'Ecuart/E Asus2/E Bcuart/E Dsus2/A Gsus2/G Glid/G',
      ],
    },
    deriva: { // suspendidos que se corren de lugar sin avisar
      sube: [0, 2, 7], voces: [4, 6], acorde: [13, 22], luz: 0.55, coro: 1.2, cristal: 0.8,
      frases: [
        'Esus9/E Gsus9/D FM9/C CM13/C Asus9/D DM9/D',
        'Dsus9/D D#M9/D Fsus9/D# G#lid/D# A#sus9/F CM9/E Glid/D',
      ],
    },
  };

  // cuerpo de cada color, en semitonos desde la fundamental. Las primeras `n` no pueden faltar.
  const COLOR = {
    'add9': { t: [4, 2, 7, 0], n: 3 },
    '69': { t: [4, 9, 2, 7, 0], n: 3 },
    'M9': { t: [4, 11, 2, 7, 0], n: 3 },
    'M13': { t: [4, 11, 9, 2, 7], n: 3 },
    'lid': { t: [6, 4, 2, 11, 7, 0], n: 3 },
    'lid6': { t: [6, 9, 4, 2, 7, 0], n: 3 },
    'sus2': { t: [2, 7, 0], n: 3 },
    'sus': { t: [5, 2, 7, 0], n: 3 },
    'sus9': { t: [5, 10, 2, 7, 0], n: 3 },
    'm11': { t: [5, 10, 3, 2, 7, 0], n: 3 },
    'cuart': { t: [5, 10, 3, 0, 7], n: 4 },
  };
  // un acorde cambiado por otro que se le parece en casi todo
  const PARIENTE = { add9: ['69', 'M9'], M9: ['lid', 'M13'], '69': ['add9', 'lid6'], lid: ['M9', 'lid6'], sus9: ['sus'], sus2: ['add9', 'sus'], M13: ['69'] };
  const NOTA = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
  const NOMBRE = Object.keys(NOTA);

  for (const k in DEF) if (TUNE[k] === undefined) TUNE[k] = DEF[k];
  TUNE.ui = typeof TUNE.ui === 'number' ? { nivel: TUNE.ui, tipo: DEF.ui.tipo } : Object.assign({}, DEF.ui, TUNE.ui);
  if (TUNE.regiones === undefined) TUNE.regiones = REGIONES;

  const num = (v, def) => (Number.isFinite(v) ? v : def);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => {
    const t = clamp((v - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const knob = (k, a, b) => clamp(num(TUNE[k], DEF[k]), a, b);
  const mod12 = (v) => ((v % 12) + 12) % 12;
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ==================================================================================================
  // Armonía: solo números, sin audio. Corre en la página.
  // ==================================================================================================
  function armar(raiz, color, bajo) {
    const c = COLOR[color];
    return { raiz, color, bajo, pcs: c.t.map((t) => mod12(raiz + t)), n: c.n, nombre: NOMBRE[raiz] + color + '/' + NOMBRE[bajo] };
  }
  function leer(txt, sube) {
    const m = /^([A-G]#?)(.+?)(?:\/([A-G]#?))?$/.exec(txt);
    const raiz = mod12(NOTA[m[1]] + sube);
    return armar(raiz, m[2], m[3] ? mod12(NOTA[m[3]] + sube) : raiz);
  }

  // registro de cada voz (midi): abajo una quinta abierta, arriba las tensiones
  const RANGO = [[38, 50], [47, 60], [55, 67], [60, 72], [65, 77], [69, 82]];
  const INICIO = [38, 50, 57, 64, 69, 76]; // re la re mi la mi, abierto
  const BASE_OK = { 7: 0, 12: 0, 14: 0, 16: 0, 19: 0, 9: 2 }; // intervalos que suenan limpios sobre el bajo

  // La mejor disposición del acorde desde donde están las voces: { v, costo }
  function conducir(cur, ac) {
    const cand = RANGO.map(([lo, hi], i) => {
      const out = [];
      for (let m = lo; m <= hi; m++) {
        const pc = m % 12;
        const d = Math.abs(m - cur[i]);
        if (i === 0) {
          if (pc === ac.bajo) out.push([m, d === 0 ? 0 : 1.5 + d * 0.12]);
        } else if (d <= 5 && ac.pcs.includes(pc)) out.push([m, [0, 1, 1.7, 4.5, 7, 10][d]]);
      }
      return out.sort((a, b) => a[1] - b[1]);
    });
    let best = null;
    let bestC = 1e9;
    const v = new Array(6);
    (function probar(i, c) {
      if (c >= bestC) return;
      if (i === 6) {
        for (let k = 0; k < ac.pcs.length; k++) if (!v.some((m) => m % 12 === ac.pcs[k])) c += k < ac.n ? 9 : 1;
        let mov = 0;
        for (let k = 1; k < 6; k++) if (v[k] !== cur[k]) mov++;
        if (mov > 3) c += (mov - 3) * 4;
        if (c < bestC) {
          bestC = c;
          best = v.slice();
        }
        return;
      }
      for (const [m, k] of cand[i]) {
        let e = k;
        if (i && m <= v[i - 1]) continue; // sin cruces
        for (let j = 0; j < i; j++) {
          const d = m - v[j];
          if (d === 1) e += v[j] < 64 ? 12 : 2.5;
          else if (d === 2 && v[j] < 60) e += 5;
          else if (d < 5 && v[j] < 53) e += 6;
          else if (d === 13) e += 6;
          else if (d === 6 && v[j] < 57) e += 4; // el tritono, solo arriba
          else if (d === 12 || d === 24) e += 0.4;
        }
        if (i === 1) e += BASE_OK[m - v[0]] === undefined ? 4 : BASE_OK[m - v[0]];
        if (i > 1 && m - v[i - 2] < 5) e += 6; // nada de racimos de tres
        if (i && m - v[i - 1] > 13) e += 3;
        v[i] = m;
        probar(i + 1, c + e);
      }
    })(0, 0);
    return { v: best || cur.slice(), costo: bestC };
  }

  function createHarmony(rand) {
    const between = (a, b) => a + (b - a) * rand();
    const uno = (a) => a[Math.floor(rand() * a.length)];
    let voces = INICIO.slice();
    let reg = null; // { nombre, st, sube, frase: [acordes], i, quedan }
    let afuera = 0; // regiones visitadas desde la última vez en casa
    let visitas = 0;
    let anterior = null;
    const ultimas = [];
    const usadas = [];

    // de las frases posibles, una de las que entran más suave desde donde están las voces
    function elegirFrase(nombre, sube) {
      const op = [];
      for (const s of sube) {
        TUNE.regiones[nombre].frases.forEach((f, k) => {
          for (const rev of [false, true]) {
            if (rev && !visitas) continue;
            const ac = f.split(/\s+/).map((x) => leer(x, s));
            if (rev) ac.reverse();
            let costo = conducir(voces, ac[0]).costo + 2.5 * rand() + (rev ? 1.5 : 0);
            if (anterior && ac[0].nombre === anterior.nombre) costo += 8;
            if (usadas.slice(-3).includes(nombre + k)) costo += 9;
            op.push({ ac, costo, s, id: nombre + k });
          }
        });
      }
      op.sort((a, b) => a.costo - b.costo);
      const q = visitas ? op[Math.floor(rand() * rand() * Math.min(4, op.length))] : op[0];
      usadas.push(q.id);
      if (usadas.length > 6) usadas.shift();
      return q;
    }
    function variar(ac) {
      let antes = true; // el primero queda como está escrito
      return ac.map((a) => {
        if (antes || !PARIENTE[a.color] || rand() > 0.12 + 0.03 * Math.min(visitas, 6)) {
          antes = false;
          return a;
        }
        antes = true;
        return armar(a.raiz, uno(PARIENTE[a.color]), a.bajo);
      });
    }
    function entrar() {
      const R = TUNE.regiones;
      let n;
      if (R[TUNE.region]) n = TUNE.region;
      else if (!reg) n = R.casa ? 'casa' : Object.keys(R)[0];
      else if (R.casa && reg.nombre !== 'casa' && (afuera >= 3 || (afuera >= 1 && rand() < 0.35))) n = 'casa';
      else {
        const op = Object.keys(R).filter((k) => k !== reg.nombre && k !== 'casa' && !ultimas.slice(-2).includes(k));
        n = op.length ? uno(op) : reg.nombre;
      }
      afuera = n === 'casa' ? 0 : afuera + 1;
      if (n !== 'casa') ultimas.push(n);
      const q = elegirFrase(n, R[n].sube);
      reg = { nombre: n, st: R[n], sube: q.s, frase: variar(q.ac), i: 0, quedan: rand() < 0.35 ? 1 : 0 };
      visitas++;
    }

    return {
      next() {
        const pedida = TUNE.region && TUNE.regiones[TUNE.region] && reg && reg.nombre !== TUNE.region;
        if (!reg || pedida) entrar();
        else if (reg.i >= reg.frase.length) {
          if (reg.quedan-- > 0) {
            reg.frase = variar(elegirFrase(reg.nombre, [reg.sube]).ac);
            reg.i = 0;
          } else entrar();
        }
        const ac = reg.frase[reg.i];
        const primero = reg.i === 0;
        const u = (reg.i + 0.5) / reg.frase.length;
        reg.i++;
        const antes = voces;
        voces = conducir(voces, ac).v;
        const comunes = anterior ? ac.pcs.filter((p) => anterior.pcs.includes(p)).length : 9;
        anterior = ac;
        const flaca = reg.i === reg.frase.length && reg.quedan <= 0 && rand() < 0.5; // el aire antes de lo próximo
        const [a, b] = reg.st.voces;
        return {
          region: reg.nombre, nombre: ac.nombre, pcs: ac.pcs, voces: voces.slice(), antes, flaca,
          abre: primero || comunes < 3, // región nueva o corrimiento inesperado: el espacio se abre
          densidad: flaca ? between(2.3, 3.2) : a + (b - a) * Math.sin(Math.PI * u),
          dura: between(reg.st.acorde[0], reg.st.acorde[1]) * (flaca ? 1.3 : 1),
          luz: num(reg.st.luz, 0.5), coro: num(reg.st.coro, 1), cristal: num(reg.st.cristal, 1),
        };
      },
    };
  }

  // ==================================================================================================
  // Tablas. Autocontenida: se serializa con toString() y corre en un Worker. Nada de afuera de esta función.
  // Cada tabla es un lazo perfecto de N muestras; cada armónico, varias líneas en lugares apenas distintos y fase al azar.
  // ==================================================================================================
  function tablas(sr, cents) {
    const N = 131072;
    const BASES = [36, 43, 50, 57, 64, 71, 78, 85, 92, 99];
    let s = 20011;
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const gauss = () => rnd() + rnd() + rnd() + rnd() - 2; // ±2, desvío ~0.58
    const cosT = new Float64Array(N / 2);
    const sinT = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) {
      cosT[i] = Math.cos((2 * Math.PI * i) / N);
      sinT[i] = Math.sin((2 * Math.PI * i) / N);
    }
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    function ifft() {
      for (let i = 1, j = 0; i < N; i++) {
        let b = N >> 1;
        for (; j & b; b >>= 1) j ^= b;
        j ^= b;
        if (i < j) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let l = 2; l <= N; l <<= 1) {
        const h = l >> 1;
        const st = N / l;
        for (let i = 0; i < N; i += l) {
          for (let k = 0, w = 0; k < h; k++, w += st) {
            const a = i + k;
            const b = a + h;
            const x = re[b] * cosT[w] - im[b] * sinT[w];
            const y = re[b] * sinT[w] + im[b] * cosT[w];
            re[b] = re[a] - x; im[b] = im[a] - y;
            re[a] += x; im[a] += y;
          }
        }
      }
    }
    const pico = (f, c, w) => 1 / (1 + ((f - c) / w) * ((f - c) / w));
    // f: Hz del parcial, h: número. Devuelve amplitud
    const TIMBRES = [
      { // aire cerrado
        lineas: 9, ancho: 13, amp: (f, h) => Math.pow(h, -1.5) / (1 + Math.pow(f / 1100, 3)), lo: 0, hi: 7 },
      { // aire abierto: armónicos altos, con huecos que cambian de color
        lineas: 9, ancho: 11, amp: (f, h) => (Math.pow(h, -0.85) * (0.65 + 0.35 * Math.cos(h * 1.9))) / (1 + Math.pow(f / 1150, 2.2)), lo: 0, hi: 7 },
      { // coro en u
        lineas: 11, ancho: 21, amp: (f, h) => Math.pow(h, -0.55) * (pico(f, 340, 110) + 0.32 * pico(f, 760, 120) + 0.05 * pico(f, 2350, 240)), lo: 0, hi: 7 },
      { // coro en a
        lineas: 11, ancho: 19, amp: (f, h) => Math.pow(h, -0.45) * (0.75 * pico(f, 640, 150) + 0.7 * pico(f, 1080, 160) + 0.2 * pico(f, 2650, 260) + 0.1 * pico(f, 3350, 300)), lo: 0, hi: 7 },
      { // cristal: parciales apenas corridos de la serie, angostos
        lineas: 5, ancho: 5, serie: [1, 2.003, 3.011, 4.17, 5.43, 6.79, 8.21], amp: (f, h) => [1, 0.3, 0.2, 0.1, 0.07, 0.04, 0.025][h - 1] / (1 + Math.pow(f / 5200, 4)), lo: 4, hi: 9 },
    ];
    const out = TIMBRES.map((T) => BASES.map((b, bi) => {
      if (bi < T.lo || bi > T.hi) return null;
      re.fill(0);
      im.fill(0);
      const f0 = 440 * Math.pow(2, (b - 69) / 12 + cents / 1200);
      let p = 0;
      const n = T.serie ? T.serie.length : 80;
      for (let h = 1; h <= n; h++) {
        const f = f0 * (T.serie ? T.serie[h - 1] : h);
        if (f > Math.min(7000, sr * 0.36)) break;
        const a = T.amp(f, h);
        if (a < 2e-4) continue;
        const centro = T.serie ? 0 : gauss() * 2; // cada armónico, corrido a su manera
        for (let k = 0; k < T.lineas; k++) {
          const fk = f * Math.pow(2, (centro + gauss() * T.ancho) / 1200);
          const bin = Math.round((fk * N) / sr);
          const ph = rnd() * 2 * Math.PI;
          const g = a * (0.5 + rnd());
          re[bin] += g * Math.cos(ph);
          im[bin] += g * Math.sin(ph);
          p += g * g;
        }
      }
      ifft();
      const g = 0.2 / Math.sqrt(p / 2);
      const t = new Float32Array(N);
      for (let i = 0; i < N; i++) t[i] = re[i] * g;
      return t;
    }));
    return { N, BASES, out };
  }

  // ==================================================================================================
  // Núcleo. Autocontenido: corre dentro del AudioWorklet (y en node, para medir). Nada de afuera de esta función.
  // msg(m): { acorde } | { par: {…} } | { ui, dir }.  render(L, R, n): n múltiplo de 32
  // ==================================================================================================
  function core(sr, tab, seed) {
    const TAU = Math.PI * 2;
    const N = tab.N;
    const NM = N - 1;
    const T = tab.out;
    const BASES = tab.BASES;
    const B = 32;
    const dt = B / sr;
    let sd = seed >>> 0;
    const rnd = () => {
      sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
      return sd / 4294967296;
    };
    const btw = (a, b) => a + (b - a) * rnd();
    const cl = (v, a, b) => (v < a ? a : v > b ? b : v);
    const ss = (v) => {
      v = cl(v, 0, 1);
      return v * v * (3 - 2 * v);
    };
    const k1 = (s) => 1 - Math.exp(-dt / s); // coeficiente por bloque para una constante de tiempo
    const SN = 8192;
    const SIN = new Float32Array(SN + 1);
    for (let i = 0; i <= SN; i++) SIN[i] = Math.sin((TAU * i) / SN);
    const cents = tab.cents || 0;
    const hz = (m) => 440 * Math.pow(2, (m - 69) / 12 + cents / 1200);
    function tabla(tim, m) {
      let i = Math.round((m - BASES[0]) / 7);
      i = cl(i, 0, BASES.length - 1);
      while (i > 0 && !T[tim][i] && i > 4) i--;
      while (!T[tim][i]) i++;
      return i;
    }

    // valor que pasea solo entre 0 y 1, con cambios de rumbo cada `s` segundos más o menos
    function paseo(s) {
      const p = { v: rnd(), a: rnd(), t: rnd(), n: 0 };
      const c = k1(s * 0.45);
      p.paso = () => {
        if (--p.n <= 0) {
          p.t = rnd();
          p.n = (s * btw(0.5, 1.6)) / dt;
        }
        p.a += (p.t - p.a) * c;
        p.v += (p.a - p.v) * c;
        return p.v;
      };
      return p;
    }

    // ----- parámetros -----
    const P = {
      vol: 0, ui: 0.8, tipo: 3, intro: 1, introLuz: 1, driving: 0, speed: 0, brillo: 1, aire: 1, coro: 1, cristal: 1, fm: 1, parciales: 1, granos: 1,
      destellos: 1, sub: 1, reverb: 1, shimmer: 1, densidad: 1,
    };
    let ac = null;
    let vol = 0; // volumen suavizado
    let entra = 1; // cuánto entró la música debajo de la apertura
    let volM = 0; // vol × entra: el de todo lo que no es la apertura
    let garage = false; // en el garage, silencio
    let gz = 1, gar = 1; // recorrido del fundido del garage (0 = callada) y la ganancia que le toca
    let dr = 0; // manejando, suavizado
    let luz = 0.5, cCoro = 1, cCri = 1;

    // buses del bloque: seco y envío, por oído
    const dL = new Float32Array(B), dR = new Float32Array(B), eL = new Float32Array(B), eR = new Float32Array(B);
    const uL = new Float32Array(B), uR = new Float32Array(B), vL = new Float32Array(B), vR = new Float32Array(B);

    // suma una tabla leída en dos lugares (uno por oído)
    function leer2(t, o, kL, kR, r, g0L, g1L, g0R, g1R, send, AL, AR, SL, SR) {
      let pl = o[kL], pr = o[kR];
      const sl = (g1L - g0L) / B, sr_ = (g1R - g0R) / B;
      let gl = g0L, gr = g0R;
      for (let j = 0; j < B; j++) {
        let i = pl | 0;
        let a = t[i];
        const x = (a + (t[(i + 1) & NM] - a) * (pl - i)) * gl;
        i = pr | 0;
        a = t[i];
        const y = (a + (t[(i + 1) & NM] - a) * (pr - i)) * gr;
        AL[j] += x; AR[j] += y;
        SL[j] += x * send; SR[j] += y * send;
        pl += r; if (pl >= N) pl -= N;
        pr += r; if (pr >= N) pr -= N;
        gl += sl; gr += sr_;
      }
      o[kL] = pl;
      o[kR] = pr;
    }

    // ----- voces del acorde -----
    const ORDEN = [0, 1, 3, 2, 4, 5]; // en qué orden aparecen al engordar
    const slots = [];
    const viva = new Array(6).fill(null); // voz -> slot
    function prender(i, m, atk) {
      let s = slots.find((x) => !x.on);
      if (!s) {
        if (slots.length >= 14) { // no hay lugar: se reusa la que menos suena
          s = slots.filter((x) => !viva.includes(x)).sort((a, b) => a.g - b.g)[0];
        } else {
          s = { pos: new Float64Array(8), ga: new Float32Array(8), dA: paseo(5), dB: paseo(6), dC: paseo(7), dV: paseo(9), dP: paseo(3.5), dQ: paseo(1.1), dE: paseo(6) };
          slots.push(s);
        }
      }
      s.on = true;
      s.i = i;
      s.m = m;
      s.base = tabla(0, m);
      s.r = s.rT = Math.pow(2, (m - BASES[s.base]) / 12);
      s.cr = 1;
      s.g1 = s.g = 0;
      s.t = 1;
      s.c = k1(atk);
      for (let k = 0; k < 8; k++) {
        s.pos[k] = rnd() * N;
        s.ga[k] = 0;
      }
      s.amp = 0.43 * Math.pow(0.953, m - 50);
      viva[i] = s;
    }
    function mover(i, m) {
      const s = viva[i];
      if (s && s.m === m) return;
      if (s && Math.abs(s.m - m) <= 2 && rnd() < 0.45) { // se desliza
        s.rT = Math.pow(2, (m - BASES[s.base]) / 12);
        s.cr = k1(btw(0.5, 1.3));
        s.m = m;
        return;
      }
      if (s) {
        s.t = 0;
        s.c = k1(btw(1.3, 2.2));
      }
      prender(i, m, btw(1.1, 2.1));
    }
    function presencia(i) {
      const d = ac.densidad * P.densidad;
      const fl = i === 1 || i === 2 ? 1 - 0.6 * dr : i === 3 ? 1 - 0.45 * dr : 1; // manejando, hueco en los medios graves
      return cl(d - ORDEN[i], 0, 1) * Math.pow(6 / cl(d, 2, 6), 0.3) * fl;
    }
    const ab = { v: 0, t: 0, fase: 0, dur: 1, hold: 0 }; // la gran apertura
    let abrirEn = 25;
    function voz(s) {
      s.g1 += ((s.t ? presencia(s.i) : 0) - s.g1) * s.c;
      s.g += (s.g1 - s.g) * s.c;
      if (!s.t && s.g < 2e-5) {
        s.on = false;
        return;
      }
      s.r += (s.rT - s.r) * s.cr;
      const A = s.g * s.amp * volM;
      const dA = s.dA.paso(), dB = s.dB.paso(), dC = s.dC.paso(), dV = s.dV.paso(), dE = s.dE.paso();
      // afinación: deriva lenta y un temblor de garganta, distintos para aire y coro
      const nada = 1 + (s.dP.paso() - 0.5) * 0.005;
      const canta = 1 + (s.dQ.paso() - 0.5) * 0.009;
      const abre = cl(0.12 + 0.5 * dA * luz * 1.6 + 0.6 * ab.v + 0.3 * P.speed * dr, 0, 1) * P.brillo;
      const vocal = cl(dV * 0.75 + luz * 0.25 - 0.1 + 0.55 * ab.v, 0, 1) * Math.min(1, P.brillo);
      const alto = s.i >= 2 ? 1 : s.i === 1 ? 0.6 : 0.22; // el coro no canta en el bajo
      const resp = 0.2 + 1.1 * ss(dC * 1.25 - 0.1) + 0.5 * ab.v; // cada voz respira cuando quiere
      const ga = A * P.aire * (0.75 + 0.5 * dB);
      const gc = A * P.coro * cCoro * alto * resp * 0.5;
      const pan = 0.7 + 0.6 * dE; // de un oído al otro, despacio
      const L = pan, R = 2 - pan;
      const w0 = ga * Math.cos(abre * 1.35), w1 = ga * Math.sin(abre * 1.35) * 0.8;
      const w2 = gc * Math.cos(vocal * 1.5708), w3 = gc * Math.sin(vocal * 1.5708) * 0.85;
      const w = [w0, w1, w2, w3];
      for (let k = 0; k < 4; k++) {
        const gl = w[k] * L, gr = w[k] * R;
        const a = k * 2;
        if (gl + s.ga[a] > 1e-6) leer2(T[k][s.base], s.pos, a, a + 1, s.r * (k < 2 ? nada : canta), s.ga[a], gl, s.ga[a + 1], gr, k < 2 ? 0.55 : 0.95, dL, dR, eL, eR);
        s.ga[a] = gl;
        s.ga[a + 1] = gr;
      }
    }

    // nota del acorde al azar en un registro
    function tono(lo, hi) {
      for (let k = 0; k < 24; k++) {
        const m = lo + Math.floor(rnd() * (hi - lo + 1));
        if (ac.pcs.includes(m % 12)) return m;
      }
      return lo;
    }
    // la nota del acorde más cercana en una dirección
    function vecina(m, dir) {
      for (let k = 1; k < 9; k++) if (ac.pcs.includes((m + dir * k + 120) % 12)) return m + dir * k;
      return m + dir * 12;
    }

    // ----- cristales: la nube alta, notas de vidrio de 6–15 s que se solapan -----
    const cri = Array.from({ length: 6 }, (_, k) => ({ on: false, esp: 3 + k * 1.7, pos: new Float64Array(2), g: new Float32Array(2), d: paseo(1.6), e: paseo(2.3) }));
    function cristal(c) {
      if (!c.on) {
        c.esp -= dt;
        if (c.esp > 0 || !ac) return;
        c.on = true;
        c.x = 0;
        c.dur = btw(6, 15);
        let m = tono(77, 91);
        for (let k = 0; k < 5 && cri.some((o) => o !== c && o.on && Math.abs(o.m - m) < 2); k++) m = tono(77, 93);
        c.m = m;
        c.b = tabla(4, m);
        c.r = Math.pow(2, (m - BASES[c.b]) / 12);
        c.pos[0] = rnd() * N;
        c.pos[1] = rnd() * N;
        c.pan = btw(0.15, 0.85);
        c.a = btw(0.5, 1) * Math.pow(0.95, m - 80);
      }
      c.x += dt;
      const u = c.x / c.dur;
      if (u >= 1) {
        c.on = false;
        c.esp = btw(0, 2.5);
      }
      const h = u >= 1 ? 0 : Math.sin(Math.PI * Math.pow(u, 0.75));
      const g = 0.085 * c.a * h * h * volM * P.cristal * cCri * (0.55 + 0.45 * luz + 0.7 * ab.v) * (1 + 0.4 * P.speed * dr);
      const gl = g * (1 - c.pan) * 2 * (0.6 + 0.8 * c.d.paso());
      const gr = g * c.pan * 2 * (0.6 + 0.8 * c.e.paso());
      leer2(T[4][c.b], c.pos, 0, 1, c.r, c.g[0], gl, c.g[1], gr, 1.5, dL, dR, eL, eR);
      c.g[0] = gl;
      c.g[1] = gr;
    }

    // ----- parciales: una reserva de osciladores con FM, envolvente y viaje propios (FM suave, espectro vivo, destellos, menú) -----
    // k: 0 = ataque blando y caída, 1 = tecla (sube en `at`, se sostiene hasta `dur`, baja en `dec`), 2 = se hincha y se va
    const NP = 150;
    const pa = Array.from({ length: NP }, () => ({ on: false }));
    let pj = 0;
    function parcial(o) {
      for (let k = 0; k < NP; k++) {
        const p = pa[(pj + k) % NP];
        if (p.on) continue;
        pj = (pj + k + 1) % NP;
        p.on = true;
        p.k = o.k || 0;
        p.esp = o.esp || 0; // s hasta que empieza
        p.x = 0;
        p.f = o.f;
        p.f1 = o.f1 || o.f;
        p.cf = k1(o.gl || 0.05);
        p.a = o.a;
        p.at = o.at || 0.02;
        p.dec = o.dec || 0.4;
        p.dur = o.dur || 1;
        p.pan = o.pan === undefined ? 0.5 : o.pan;
        p.pan1 = o.pan1 === undefined ? p.pan : o.pan1;
        p.mr = o.mr || 1;
        p.mi = o.mi || 0;
        p.md = o.md || 0.3;
        p.send = o.send === undefined ? 1 : o.send;
        p.ui = !!o.ui;
        p.ap = !!o.ap; // de la apertura
        p.ph = rnd() * SN;
        p.mp = rnd() * SN;
        p.late = o.late || 0; // cuánto late solo
        p.lf = btw(0.15, 0.9);
        p.lp = rnd() * TAU;
        p.gl = p.gr = 0;
        return p;
      }
      return null;
    }
    function sonar(p) {
      if (p.esp > 0) {
        p.esp -= dt;
        return;
      }
      p.x += dt;
      const x = p.x;
      let e, idx, fin = false;
      if (p.k === 0) {
        e = ss(x / p.at) * (x > p.at ? Math.exp(-(x - p.at) / p.dec) : 1);
        idx = p.mi * Math.exp(-x / p.md);
        fin = x > p.at + p.dec * 9.5;
      } else if (p.k === 1) {
        e = ss(x / p.at) * (1 - ss((x - p.dur) / p.dec));
        idx = p.mi;
        fin = x > p.dur + p.dec;
      } else {
        const h = Math.sin(Math.PI * cl(x / p.dur, 0, 1));
        e = h * h;
        idx = p.mi * (0.25 + 0.75 * h);
        fin = x >= p.dur;
      }
      if (p.late) {
        p.lp += TAU * p.lf * dt;
        e *= 1 - p.late * (0.5 + 0.5 * Math.sin(p.lp));
      }
      if (fin) e = 0;
      p.f += (p.f1 - p.f) * p.cf;
      p.pan += (p.pan1 - p.pan) * p.cf * 0.5;
      const g = e * p.a * (p.ui ? P.ui : p.ap ? vol : volM);
      const gl = g * Math.sqrt(1 - p.pan) * 1.414, gr = g * Math.sqrt(p.pan) * 1.414;
      const sl = (gl - p.gl) / B, sr_ = (gr - p.gr) / B;
      let a = p.gl, b = p.gr, ph = p.ph, mp = p.mp;
      const inc = (p.f * SN) / sr, mi = inc * p.mr, ix = (idx * SN) / TAU, snd = p.send;
      const AL = p.ui ? uL : dL, AR = p.ui ? uR : dR, SL = p.ui ? vL : eL, SR = p.ui ? vR : eR;
      for (let j = 0; j < B; j++) {
        let q = ph;
        if (ix) {
          mp += mi;
          if (mp >= SN) mp -= SN;
          const i = mp | 0;
          q += ix * (SIN[i] + (SIN[i + 1] - SIN[i]) * (mp - i)) + SN * 4;
        }
        q -= Math.floor(q / SN) * SN;
        const i = q | 0;
        const s = SIN[i] + (SIN[i + 1] - SIN[i]) * (q - i);
        const l = s * a, r = s * b;
        AL[j] += l; AR[j] += r;
        SL[j] += l * snd; SR[j] += r * snd;
        a += sl; b += sr_;
        ph += inc;
        if (ph >= SN) ph -= SN;
      }
      p.ph = ph;
      p.mp = mp;
      p.gl = gl;
      p.gr = gr;
      if (fin) p.on = false;
    }

    // ----- granos: pedacitos de cristal y de coro con ventana suave -----
    const gr = Array.from({ length: 40 }, () => ({ on: false, pos: new Float64Array(2), g: new Float32Array(2) }));
    function grano(o) {
      const g = gr.find((x) => !x.on);
      if (!g) return;
      g.on = true;
      g.esp = o.esp || 0;
      g.x = 0;
      g.dur = o.dur;
      g.tim = o.tim;
      g.b = tabla(o.tim, o.m);
      g.r = Math.pow(2, (o.m - BASES[g.b]) / 12);
      g.a = o.a;
      g.ap = !!o.ap;
      g.pan = o.pan;
      g.send = o.send || 1.6;
      g.pos[0] = rnd() * N;
      g.pos[1] = rnd() * N;
      g.g[0] = g.g[1] = 0;
    }
    function soltar(g) {
      if (g.esp > 0) {
        g.esp -= dt;
        return;
      }
      g.x += dt;
      const u = cl(g.x / g.dur, 0, 1);
      const h = Math.sin(Math.PI * u);
      const a = g.a * h * h * (g.ap ? vol : volM);
      const gl = a * 2 * (1 - g.pan), g2 = a * 2 * g.pan;
      leer2(T[g.tim][g.b], g.pos, 0, 1, g.r, g.g[0], gl, g.g[1], g2, g.send, dL, dR, eL, eR);
      g.g[0] = gl;
      g.g[1] = g2;
      if (u >= 1) g.on = false;
    }

    // ----- un destello: 3–6 notas que suben o bajan flotando; cada una, seis parciales con vida propia y un rastro de granos -----
    const VID = [1, 2.004, 2.99, 4.21, 5.42, 6.81];
    const VIA = [1, 0.34, 0.22, 0.12, 0.08, 0.04];
    function vidrio(m, a, esp, pan, dec, at) {
      const f = hz(m);
      for (let k = 0; k < 6; k++) {
        if (f * VID[k] > 7500) break;
        for (const s of k < 2 ? [-1, 1] : [0]) {
          parcial({
            f: f * VID[k] * (1 + s * btw(0.0006, 0.0019)), a: a * VIA[k] * (s ? 0.6 : 1) * btw(0.7, 1.2), at: at * btw(0.8, 1.5) * (1 + k * 0.25), esp: esp + k * btw(0, 0.02),
            dec: (dec * btw(0.8, 1.2)) / (1 + k * 0.45), pan: cl(pan + s * 0.28 + btw(-0.12, 0.12), 0.03, 0.97), mr: k ? 1 : 2, mi: k ? 0 : 0.45, md: dec * 0.6, late: 0.35, send: 1.5,
          });
        }
      }
    }
    function destello() {
      const n = 3 + Math.floor(rnd() * 4);
      let m = tono(74, 84);
      const dir = rnd() < 0.7 ? 1 : -1;
      let esp = 0;
      let pan = rnd();
      const a = 0.034 * P.destellos * (1 - 0.2 * dr);
      for (let k = 0; k < n; k++) {
        vidrio(m, a * btw(0.55, 1) * Math.pow(0.95, m - 78), esp, pan, btw(1.1, 2), btw(0.06, 0.13));
        grano({ m: m + 12 > 98 ? m : m + 12, tim: 4, a: a * 1.3, dur: btw(0.7, 1.6), pan: 1 - pan, esp: esp + btw(0.05, 0.3) });
        m = vecina(m, rnd() < 0.8 ? dir : -dir);
        if (rnd() < 0.3) m = vecina(m, dir);
        if (m > 95) m -= 12;
        if (m < 70) m += 12;
        esp += btw(0.22, 0.75);
        pan = cl(pan + btw(-0.4, 0.4), 0.08, 0.92);
      }
    }

    // ----- presión grave -----
    let sF = hz(38), sFT = sF, sP = 0, sP2 = 0, sG = 0;
    const sD = paseo(8);

    // ----- espacio: difusores -> red de 12 retardos modulados; la cola vuelve una octava arriba -----
    const lin = [29.3, 34.7, 41.9, 47.1, 53.3, 59.9, 67.7, 73.1, 81.7, 89.3, 97.1, 109.7];
    const NL = lin.length;
    const RM = 8191;
    const buf = lin.map(() => new Float32Array(RM + 1));
    const len = lin.map((m) => (m * sr) / 1000);
    const fb = len.map((l) => Math.pow(10, (-3 * l) / (sr * 8)));
    const dmp = len.map((l) => Math.exp((-TAU * 6800) / sr) * 0.5 + 0.12 * (l / len[NL - 1]));
    const lpz = new Float64Array(NL), hpz = new Float64Array(NL), mod = new Float64Array(NL), moT = new Float64Array(NL), lee = new Float64Array(NL);
    const mfr = lin.map((_, i) => 0.07 + 0.031 * i);
    const mph = lin.map(() => rnd() * TAU);
    let wp = 0;
    const cHp = 1 - Math.exp((-TAU * 95) / sr);
    const sgL = [1, -1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1];
    const sgR = [1, 1, -1, 1, -1, 1, -1, -1, 1, 1, -1, -1];
    const ap = [[5.1, 9.7, 15.3, 24.1], [5.9, 8.7, 16.9, 22.3]].map((c) => c.map((m) => ({ b: new Float32Array(Math.round((m * sr) / 1000)), p: 0 })));
    function difundir(c, x) {
      for (let k = 0; k < 4; k++) {
        const a = ap[c][k];
        const d = a.b[a.p];
        const y = d - 0.62 * x;
        a.b[a.p] = x + 0.62 * y;
        if (++a.p >= a.b.length) a.p = 0;
        x = y;
      }
      return x;
    }
    const SM = 16383;
    const sbL = new Float32Array(SM + 1), sbR = new Float32Array(SM + 1);
    const W = Math.round(sr * 0.31);
    let sw = 0, shp = 0, z1 = 0, z2 = 0, z3 = 0, z4 = 0, shG = 0.2;
    const VENT = new Float32Array(1025);
    for (let i = 0; i <= 1024; i++) VENT[i] = Math.sin((Math.PI * i) / 1024);
    const cS1 = 1 - Math.exp((-TAU * 420) / sr), cS2 = 1 - Math.exp((-TAU * 3600) / sr);
    const o12 = new Float64Array(NL);
    let revG = 1;
    // sin continua y tope suave
    let hx = 0, hy = 0, ix_ = 0, iy = 0;
    const tope = (v) => {
      const a = v < 0 ? -v : v;
      if (a < 0.5) return v;
      const y = 0.5 + 0.25 * Math.tanh((a - 0.5) * 4);
      return v < 0 ? -y : y;
    };

    // ----- partitura interna: lo que pasa entre acordes -----
    const cola = []; // { en, f }
    const luego = (en, f) => cola.push({ en, f });
    let tFm = 1, tPa = 0.5, tGr = 2, tDe = btw(9, 14);
    function partitura() {
      for (let i = cola.length - 1; i >= 0; i--) {
        cola[i].en -= dt;
        if (cola[i].en <= 0) cola.splice(i, 1)[0].f();
      }
      // la gran apertura: sube en ~11 s, baja en ~18
      abrirEn -= dt;
      if (abrirEn <= 0 && !ab.t) {
        ab.t = 1;
        ab.x = 0;
        ab.sube = btw(8, 13);
        ab.baja = btw(14, 22);
        ab.max = btw(0.65, 1);
        abrirEn = btw(45, 85);
      }
      if (ab.t) {
        ab.x += dt;
        ab.v = ab.max * (ab.x < ab.sube ? ss(ab.x / ab.sube) : 1 - ss((ab.x - ab.sube) / ab.baja));
        if (ab.x > ab.sube + ab.baja) ab.t = 0;
      } else ab.v = 0;
      if (vol < 1e-4) return;
      if ((tFm -= dt) <= 0) { // FM suave: un cuerpo que respira en el medio
        const m = tono(59, 76);
        const f = hz(m), dur = btw(8, 16), a = 0.05 * P.fm * Math.pow(0.965, m - 60) * (1 - 0.6 * dr), pan = btw(0.1, 0.9);
        const mr = rnd() < 0.6 ? 1 : 2, mi = btw(0.5, 1.3);
        parcial({ k: 2, f: f * 0.9986, a, dur, pan, pan1: 1 - pan, gl: dur, mr: mr + 0.0011, mi, late: 0.3 });
        parcial({ k: 2, f: f * 1.0013, a, dur: dur * btw(0.8, 1), pan: 1 - pan, pan1: pan, gl: dur, mr: mr - 0.0009, mi: mi * 0.8, late: 0.3, esp: btw(0, 1.5) });
        tFm = btw(2, 4.5);
      }
      if ((tPa -= dt) <= 0) { // espectro vivo: armónicos de las voces que asoman solos
        const b = viva[Math.floor(rnd() * 6)];
        if (b) {
          let h = 2 + Math.floor(rnd() * 7);
          while (hz(b.m) * h > 3000) h--;
          const f = hz(b.m) * h;
          if (f > 380) parcial({ k: 2, f: f * (1 + btw(-0.0015, 0.0015)), a: 0.032 * P.parciales * Math.pow(500 / f, 0.95) * btw(0.4, 1) * (0.7 + 0.6 * ab.v), dur: btw(3, 11), pan: btw(0.02, 0.98), late: btw(0, 0.7), send: 1.2 });
        }
        tPa = btw(0.15, 0.6);
      }
      if ((tGr -= dt) <= 0) { // nube
        const alto = rnd() < 0.8;
        const m = alto ? tono(76, 95) : tono(64, 78);
        grano({ m, tim: alto ? 4 : 3, a: (alto ? 0.036 : 0.055) * P.granos * Math.pow(0.95, m - 80) * btw(0.3, 1) * (0.5 + 0.5 * luz + ab.v), dur: btw(0.5, 2.4), pan: rnd() });
        tGr = btw(0.05, 0.4) / (0.7 + 1.3 * ab.v);
      }
      if ((tDe -= dt) <= 0) {
        destello();
        tDe = btw(9, 24) * (1 - 0.35 * ab.v) * (1 + 0.4 * dr);
      }
    }

    function acorde(a) {
      const primero = !ac;
      ac = a;
      luz = a.luz;
      cCoro = a.coro;
      cCri = a.cristal;
      if (a.abre && !primero) abrirEn = Math.min(abrirEn, btw(0, 2));
      const bajo = () => (sFT = hz(a.voces[0] > 45 ? a.voces[0] - 12 : a.voces[0]));
      if (primero) {
        for (let i = 0; i < 6; i++) luego(i * 0.5, () => prender(i, a.voces[i], 1.7));
        sF = bajo();
        return;
      }
      const mov = [];
      for (let i = 1; i < 6; i++) if (!viva[i] || viva[i].m !== a.voces[i]) mov.push(i);
      mov.sort(() => rnd() - 0.5);
      if (!viva[0] || viva[0].m !== a.voces[0]) mov.splice(rnd() < 0.6 ? 0 : mov.length, 0, 0);
      let en = 0;
      for (const i of mov) { // de a una
        luego(en, () => {
          mover(i, a.voces[i]);
          if (i === 0) bajo();
        });
        en += btw(0.7, 2);
      }
    }

    // ----- apertura: el acorde entero nace de una nota del medio y se despliega hacia los dos lados; el timbre pasa de
    // cerrado a abierto y de u a a, la nube sube y se ensancha, el lugar crece. Lo más pleno, entre 0.4 y 0.5 de `dur`; después
    // se va mientras la música, que entró debajo sin que se note, queda sola -----
    let ape = null;
    let edad = 0; // s desde el primer acorde
    let CIMA = 0.4; // fracción de dur
    function abrir(dur, cima) {
      if (!ac) return;
      CIMA = cl((cima || dur * 0.4) / dur, 0.2, 0.6);
      const v = ac.voces;
      // [nota, cuándo asoma (fracción de dur), lado]
      const plan = [[v[3], 0, 0], [v[2], 0.02, -0.3], [v[4], 0.04, 0.3], [v[1], 0.07, 0.1], [v[5], 0.09, -0.4], [v[3] + 12, 0.12, 0.6], [v[4] + 12, 0.15, -0.7], [v[0], 0.12, 0], [v[5] + 12, 0.19, 0.8], [v[2] + 24, 0.22, -0.9]];
      ape = {
        x: 0, dur, v: 0, tG: 0.25,
        voces: plan.map(([m, on0, lado]) => {
          const on = (on0 * CIMA) / 0.4;
          const b = tabla(0, m);
          return { m, on, lado, b, r: Math.pow(2, (m - BASES[b]) / 12), pos: Float64Array.from({ length: 8 }, () => rnd() * N), ga: new Float32Array(8), d: paseo(1.4), e: paseo(1.9), amp: 0.66 * Math.pow(0.955, m - 50) };
        }),
      };
      if (edad < 4) { // recién nace todo: la música espera debajo. Si ya venía sonando, no se la toca
        entra = 0;
        tDe = dur + btw(3, 6);
        abrirEn = Math.max(abrirEn, dur + 14);
      }
      // hilos altos que se cruzan en la cima
      for (let k = 0; k < 14; k++) {
        const m = tono(74, 98), f = hz(m), lado = k % 2 ? 1 : -1;
        const largo = dur * btw(0.45, 0.85);
        parcial({
          ap: true, k: 2, esp: Math.max(0, dur * (CIMA + btw(-0.03, 0.09)) - largo / 2), dur: largo, f: f * (1 - 0.004 * rnd()), f1: f * (1 + btw(-0.001, 0.001)), gl: dur * 0.2,
          a: 0.05 * P.intro * P.introLuz * Math.pow(0.935, m - 74), pan: 0.5, pan1: 0.5 + lado * btw(0.15, 0.48), mr: 2.001, mi: 0.4, late: btw(0.1, 0.5), send: 1.6,
        });
      }
    }
    function apertura() {
      const a = ape;
      a.x += dt;
      const u = a.x / a.dur;
      if (entra < 1) entra = Math.max(entra, ss((u - 0.15) / 0.65));
      if (u > 1.5) {
        ape = null;
        return;
      }
      const sube = ss(u / CIMA);
      const q = Math.max(0, u - CIMA - 0.03);
      const baja = Math.exp(-q * 1.7) * (1 - ss(q / 1.05)); // suelta enseguida, pero se va muy despacio
      a.v = sube * sube * baja;
      for (const s of a.voces) {
        const e0 = ss((u - s.on) / (CIMA - s.on));
        const e = Math.pow(e0, 1.15) * baja * 1.3 * s.amp * vol * P.intro;
        const luzA = cl(0.95 * a.v * P.introLuz, 0, 1); // aire: cerrado -> abierto
        const voc = cl(1.15 * a.v - 0.1 + 0.2 * s.d.v, 0, 1); // coro: u -> a
        const lado = s.lado * sube + (s.e.paso() - 0.5) * 0.5 * sube;
        const vive = 0.88 + 0.24 * s.d.paso();
        const ga = e * vive * 0.9;
        const gc = e * (s.m < 48 ? 0.15 : 0.6) * (1.5 - vive * 0.5);
        const r = s.r * (1 - 0.007 * (1 - e0) * (s.lado < 0 ? 1 : -1)); // llega a su afinación mientras aparece
        const w = [ga * Math.cos(luzA * 1.4), ga * Math.sin(luzA * 1.4) * 0.85, gc * Math.cos(voc * 1.5708), gc * Math.sin(voc * 1.5708) * 0.9];
        for (let k = 0; k < 4; k++) {
          const gl = w[k] * (1 - lado * 0.8), gr = w[k] * (1 + lado * 0.8), i = k * 2;
          if (gl + s.ga[i] + gr + s.ga[i + 1] > 1e-6) leer2(T[k][s.b], s.pos, i, i + 1, r, s.ga[i], gl, s.ga[i + 1], gr, 0.5 + 0.7 * sube, dL, dR, eL, eR);
          s.ga[i] = gl;
          s.ga[i + 1] = gr;
        }
      }
      if ((a.tG -= dt) <= 0 && u < 1) { // nube
        const m = tono(66 + Math.round(8 * sube), 80 + Math.round(18 * sube));
        grano({ ap: true, m, tim: 4, a: 0.085 * P.intro * P.introLuz * Math.pow(0.945, m - 76) * (0.15 + 0.85 * a.v) * btw(0.4, 1), dur: btw(0.7, 1.9), pan: 0.5 + btw(-0.47, 0.47) * sube, send: 2 });
        a.tG = btw(0.03, 0.09) + 0.3 * (1 - a.v) * rnd();
      }
    }

    // ----- sonidos de menú: blips discretos y siempre iguales (sin azar), en re, el centro de la música -----
    // tipo 1, gota: una burbuja hueca (armónicos impares) que se hincha y se va, y en el camino sube a su nota
    // [nota midi, nivel, s de espera, largo]
    const GOTA = {
      move: [[62, 1, 0, 0.062]], // re, igual al subir y al bajar
      'change+': [[69, 0.85, 0, 0.062]], // la
      'change-': [[57, 1.15, 0, 0.066]], // la, octava abajo
      select: [[62, 1.1, 0, 0.066], [74, 0.95, 0.06, 0.11]], // octava que sube
      back: [[69, 1, 0, 0.06], [57, 1.3, 0.055, 0.11]], // octava que baja
      open: [[57, 1, 0, 0.07], [64, 1, 0.05, 0.07], [69, 0.95, 0.1, 0.13]], // tres burbujas
    };
    function gota(kind, dir) {
      for (const [m, n, esp, dur] of GOTA[kind] || GOTA[kind + (dir < 0 ? '-' : '+')] || []) {
        const f = hz(m);
        for (const [h, a] of [[1, 1], [3, 0.3], [5, 0.1], [2, 0.08]]) {
          const p = parcial({ ui: true, k: 2, f: f * h * 0.8, f1: f * h, gl: 0.013, a: 0.095 * n * a, dur: dur / (1 + 0.12 * (h - 1)), esp, send: 0.18 });
          if (p) p.ph = p.mp = 0;
        }
      }
    }
    // tipo 0, vidrio
    // [nota midi, nivel, s de espera, caída]
    const BLIP = {
      'move+': [[76, 1, 0, 0.034]], // bajar en la lista: mi
      'move-': [[81, 0.9, 0, 0.034]], // subir: la
      'change+': [[86, 0.8, 0, 0.034]], // re
      'change-': [[74, 1, 0, 0.034]], // re, octava abajo
      select: [[74, 1.2, 0, 0.045], [81, 1.3, 0.055, 0.075]], // quinta que sube
      back: [[76, 1.2, 0, 0.045], [69, 1.3, 0.055, 0.065]], // quinta que baja, más grave
      open: [[69, 1, 0, 0.05], [76, 1, 0.045, 0.05], [81, 1.05, 0.09, 0.08]], // tres pasos
    };
    // tipos 2 a 7. n: [move, change +, change −, grave, aguda], en midi: select va de la grave a la aguda, back al revés, open
    // pasa por las tres. paso: s entre notas. hace(f, largo): parciales de una nota; largo = 1, o más en la última de una serie
    const golpe = (f, a, at, dec, mas) => Object.assign({ f, a, at, dec, send: 0.15 }, mas);
    const TIPOS = {
      2: { // cristal: FM nítido y agudo, una uña contra una copa
        n: [86, 90, 81, 81, 93], paso: 0.05,
        hace: (f, l) => [
          golpe(f, 0.034, 0.002, 0.024 * l, { mr: 3.5, mi: 0.9, md: 0.012, send: 0.3 }),
          golpe(f * 1.004, 0.015, 0.003, 0.034 * l, { send: 0.3 }),
          golpe(f / 2, 0.009, 0.003, 0.018 * l),
        ],
      },
      3: { // consola: un tono puro, parejo y de bordes redondos, con apenas aire de octava
        n: [81, 86, 76, 76, 88], paso: 0.052,
        hace: (f, l) => [
          golpe(f, 0.034, 0.005, 0.016 * l, { k: 1, dur: 0.026 * l, send: 0.22 }),
          golpe(f * 2, 0.007, 0.004, 0.012 * l, { k: 1, dur: 0.016 * l, send: 0.22 }),
          golpe(f * 1.5, 0.0035, 0.008, 0.02 * l, { k: 1, dur: 0.02 * l, send: 0.5 }),
        ],
      },
      4: { // soplo: once líneas apretadas alrededor de la nota: aire con altura, sin ruido
        n: [74, 79, 69, 69, 81], paso: 0.06,
        hace: (f, l) => Array.from({ length: 11 }, (_, k) => {
          const x = (k - 5) / 5, dur = 0.075 * l;
          const g = f * (k % 3 === 2 ? 2 : 1) * (1 + 0.05 * x);
          const ph = 0.8 * x * x - (g * dur) / 2; // se juntan a mitad de camino, pero no del todo: igual en cualquier nota
          return golpe(g, 0.017 * (1 - 0.75 * Math.abs(x)) * (k % 3 === 2 ? 0.5 : 1), 0, 0, { k: 2, dur, ph: ph - Math.floor(ph), send: 0.12 });
        }),
      },
      5: { // madera: marimba tapada, seca, en el registro medio
        n: [69, 74, 64, 64, 76], paso: 0.06,
        hace: (f, l) => [
          golpe(f, 0.08, 0.005, 0.026 * l),
          golpe(f * 3.93, 0.017, 0.004, 0.009),
          golpe(f * 9.3, 0.0025, 0.003, 0.005),
        ],
      },
      6: { // pulso: onda de pulso con las puntas limadas, en dos pasitos pegados: una cuarta que se lee como un solo tic
        n: [74, 79, 69, 69, 81], paso: 0.062,
        hace: (f, l) => [1, 2, 3, 5, 6].flatMap((h) => {
          const a = (0.044 * Math.sin((Math.PI * h) / 4)) / Math.pow(h, 1.35);
          return [
            golpe(f * h, a * 0.8, 0.002, 0.004, { k: 1, dur: 0.011 }),
            golpe(f * h * 1.3348, a, 0.002, 0.014 * l, { k: 1, dur: 0.017 * l, esp: 0.013 }),
          ];
        }),
      },
      7: { // campanita: metal chico, seco y muy bajo
        n: [83, 88, 78, 78, 90], paso: 0.055,
        hace: (f, l) => [
          golpe(f, 0.033, 0.003, 0.042 * l, { send: 0.06 }),
          golpe(f * 2.76, 0.012, 0.0015, 0.024 * l, { send: 0.06 }),
          golpe(f * 5.4, 0.003, 0.001, 0.01 * l, { send: 0.06 }),
        ],
      },
    };
    function blip(t, kind, dir) {
      const [m, mas, menos, lo, hi] = t.n;
      const serie = { move: [m], change: [dir < 0 ? menos : mas], select: [lo, hi], back: [hi, lo], open: [lo, m, hi] }[kind] || [];
      serie.forEach((nota, i) => {
        for (const o of t.hace(hz(nota), i && i === serie.length - 1 ? 1.7 : 1)) {
          const p = parcial(Object.assign(o, { ui: true, esp: (o.esp || 0) + i * t.paso }));
          if (p) {
            p.ph = (o.ph || 0) * SN;
            p.mp = 0;
          }
        }
      });
    }
    function ui(kind, dir) {
      if (P.tipo === 1) return gota(kind, dir);
      if (TIPOS[P.tipo]) return blip(TIPOS[P.tipo], kind, dir);
      for (const [m, n, esp, dec] of BLIP[kind] || BLIP[kind + (dir < 0 ? '-' : '+')] || []) {
        const f = hz(m);
        const a = 0.05 * n;
        for (const o of [
          { f, a, at: 0.007, dec, mr: 2, mi: 0.35, md: 0.03 },
          { f: f / 2, a: a * 0.35, at: 0.009, dec: dec * 0.8 }, // cuerpo
          { f: f * 2.004, a: a * 0.2, at: 0.006, dec: dec * 0.6 },
          { f: f * 4.21, a: a * 0.05, at: 0.006, dec: dec * 0.35 }, // vidrio
        ]) {
          const p = parcial(Object.assign(o, { ui: true, esp, send: 0.3 }));
          if (p) p.ph = p.mp = 0;
        }
      }
    }

    function msg(m) {
      if (m.par) Object.assign(P, m.par);
      if (m.acorde) acorde(m.acorde);
      if (m.intro) abrir(m.intro, m.cima);
      if (m.garage !== undefined) {
        garage = m.garage;
        if (m.ya) gz = gar = garage ? 0 : 1; // todavía no sonaba nada
        if (!garage) { // que la vuelta sea solo el lugar que aparece: sin destellos ni grandes aperturas encima
          abrirEn = Math.max(abrirEn, 12);
          tDe = Math.max(tDe, 10);
        }
      }
      if (m.ui) ui(m.ui, m.dir);
    }

    const cVol = k1(0.35), cDr = k1(1.3);
    function bloque(L, R, o0) {
      dL.fill(0); dR.fill(0); eL.fill(0); eR.fill(0);
      uL.fill(0); uR.fill(0); vL.fill(0); vR.fill(0);
      // garage: baja en 1,2 s, con cola y todo; ya callada, deja de generar. Vuelve en 8 s
      gz = cl(gz + (garage ? -dt / 1.2 : dt / 8), 0, 1);
      const gar0 = gar;
      gar = Math.pow(ss(gz), 1.5);
      vol += ((garage && !gz ? 0 : P.vol) - vol) * cVol;
      dr += (P.driving - dr) * cDr;
      if (ac) {
        edad += dt;
        if (ape) apertura();
        volM = vol * entra;
        partitura();
        if (vol > 1e-5) {
          for (const s of slots) if (s.on) voz(s);
          for (const c of cri) cristal(c);
        }
        for (const p of pa) if (p.on) sonar(p);
        for (const g of gr) if (g.on) soltar(g);
        // presión: fundamental y un poco de octava, al centro
        const g1 = 0.055 * vol * P.sub * ((0.6 + 0.6 * sD.paso() + 0.4 * ab.v) * entra + (ape ? 2.4 * ape.v * P.intro : 0)) * (1 - 0.75 * dr);
        sF += (sFT - sF) * k1(0.9);
        const inc = (sF * SN) / sr, st = (g1 - sG) / B;
        for (let j = 0; j < B; j++) {
          sP += inc; if (sP >= SN) sP -= SN;
          sP2 += inc * 2.0015; if (sP2 >= SN) sP2 -= SN;
          const x = (SIN[sP | 0] + 0.45 * SIN[sP2 | 0]) * sG;
          dL[j] += x; dR[j] += x;
          sG += st;
        }
      }
      // modulación de los retardos, por bloque
      for (let k = 0; k < NL; k++) {
        mph[k] += TAU * mfr[k] * dt;
        const v = len[k] + Math.sin(mph[k]) * 0.0009 * sr;
        moT[k] = (v - (mod[k] || v)) / B;
        if (!mod[k]) mod[k] = v;
      }
      shG += (0.15 * P.shimmer * (0.6 + 0.35 * luz + 0.4 * ab.v + (ape ? 1.1 * ape.v * P.introLuz : 0)) - shG) * k1(0.5);
      revG += (P.reverb - revG) * k1(0.5);
      for (let j = 0; j < B; j++) {
        // octava arriba de la cola: dos lecturas al doble de velocidad que se cruzan
        shp++;
        if (shp >= W) shp -= W;
        const q = (shp + W / 2) % W;
        const w1 = VENT[((shp / W) * 1024) | 0], w2 = VENT[((q / W) * 1024) | 0];
        const i1 = (sw - W + shp) & SM, i2 = (sw - W + q) & SM;
        const xL = sbL[i1] * w1 * w1 + sbL[i2] * w2 * w2;
        const xR = sbR[(i1 - 301) & SM] * w1 * w1 + sbR[(i2 - 301) & SM] * w2 * w2;
        z1 += (xL - z1) * cS1; z2 += (xL - z1 - z2) * cS2;
        z3 += (xR - z3) * cS1; z4 += (xR - z3 - z4) * cS2;
        const inL = difundir(0, (eL[j] + vL[j] * 0.55) * 0.4 + z4 * shG);
        const inR = difundir(1, (eR[j] + vR[j] * 0.55) * 0.4 + z2 * shG);
        let sum = 0, l = 0, r = 0;
        for (let k = 0; k < NL; k++) {
          mod[k] += moT[k];
          const p = wp - mod[k] + RM + 1;
          const i = Math.floor(p);
          const b = buf[k];
          const a = b[i & RM];
          let v = a + (b[(i + 1) & RM] - a) * (p - i);
          lpz[k] += (v - lpz[k]) * (1 - dmp[k]);
          v = lpz[k];
          hpz[k] += (v - hpz[k]) * cHp * 0.12; // el grave se apaga antes: aire, no barro
          v = (v - hpz[k]) * fb[k];
          o12[k] = v;
          sum += v;
          l += v * sgL[k];
          r += v * sgR[k];
        }
        sum *= 2 / NL;
        for (let k = 0; k < NL; k++) buf[k][wp] = o12[k] - sum + (k & 1 ? inR : inL) * 0.35;
        wp = (wp + 1) & RM;
        sbL[sw] = l;
        sbR[sw] = r;
        sw = (sw + 1) & SM;
        const gg = gar0 + ((gar - gar0) * j) / B; // los sonidos de menú, secos, se oyen igual
        const y = (uL[j] + (dL[j] + l * revG) * gg) * 0.62, z = (uR[j] + (dR[j] + r * revG) * gg) * 0.62;
        hx += (y - hx) * 0.0055; hy += (z - hy) * 0.0055; // ~28 Hz
        ix_ = y - hx; iy = z - hy;
        L[o0 + j] = tope(ix_);
        R[o0 + j] = tope(iy);
      }
    }
    return {
      msg,
      render(L, R, n) {
        for (let o = 0; o < n; o += B) bloque(L, R, o);
      },
    };
  }

  // Código que corre dentro del worklet, después de `core`
  function procesador() {
    /* global registerProcessor, AudioWorkletProcessor, sampleRate, core */
    registerProcessor('ffx4-musica', class extends AudioWorkletProcessor {
      constructor(o) {
        super();
        this.c = null;
        this.espera = [];
        this.port.onmessage = (e) => {
          if (e.data.tablas) {
            this.c = core(sampleRate, e.data.tablas, o.processorOptions.seed);
            for (const m of this.espera) this.c.msg(m);
          } else if (this.c) this.c.msg(e.data);
          else this.espera.push(e.data);
        };
      }
      process(_, out) {
        const o = out[0];
        if (this.c) this.c.render(o[0], o[1] || o[0], o[0].length);
        return true;
      }
    });
  }

  const url = (src) => URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));

  // Tablas en un Worker, para no trabar la página; si no se puede, acá mismo
  function hacerTablas(sr, cents) {
    return new Promise((listo) => {
      const aca = () => listo(Object.assign(tablas(sr, cents), { cents }));
      try {
        const u = url(`const f=${tablas.toString()};onmessage=(e)=>{const t=f(e.data[0],e.data[1]);t.cents=e.data[1];postMessage(t,t.out.flat().filter(Boolean).map((x)=>x.buffer))}`);
        const w = new Worker(u);
        const fin = () => {
          w.terminate();
          URL.revokeObjectURL(u);
        };
        w.onmessage = (e) => {
          fin();
          listo(e.data);
        };
        w.onerror = () => {
          fin();
          aca();
        };
        w.postMessage([sr, cents]);
      } catch (e) {
        aca();
      }
    });
  }

  // Nodo que suena: { node, post }. Sin AudioWorklet, el mismo núcleo en un ScriptProcessor.
  // `listas`: promesa de tablas ya pedidas para SR
  async function crearNodo(ctx, seed, listas) {
    const t = await (listas && ctx.sampleRate === SR ? listas : hacerTablas(ctx.sampleRate, knob('afinacion', -100, 100)));
    if (ctx.audioWorklet && globalThis.AudioWorkletNode) {
      try {
        const u = url(`const core=${core.toString()};(${procesador.toString()})();`);
        await ctx.audioWorklet.addModule(u);
        URL.revokeObjectURL(u);
        const node = new AudioWorkletNode(ctx, 'ffx4-musica', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { seed } });
        node.port.postMessage({ tablas: t }, t.out.flat().filter(Boolean).map((x) => x.buffer));
        return { node, post: (m) => node.port.postMessage(m) };
      } catch (e) {
        if (!t.out[0][0].length) return null; // las tablas ya se fueron
      }
    }
    const c = core(ctx.sampleRate, t, seed);
    const node = ctx.createScriptProcessor(4096, 0, 2);
    node.onaudioprocess = (e) => c.render(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1), 4096);
    return { node, post: c.msg };
  }

  const tipoUi = () => num(TUNE.ui && TUNE.ui.tipo, DEF.ui.tipo) | 0;

  // lo que el núcleo necesita saber del juego y de las perillas
  function parametros(st, vol) {
    const driving = st.state === 'driving';
    const sp = driving ? smooth(8, 105, Math.abs(num(st.speed, 0))) : 0;
    const x = driving ? clamp(num(st.rpm, 0) / Math.max(1, num(st.rpmMax, 12500)), 0, 1) : 0;
    const cede = 1 - 0.15 * smooth(0.75, 1, x); // con el motor gritando, un paso atrás
    const p = { vol: 0.8 * vol * vol * knob('nivel', 0, 1.5) * (driving ? knob('manejo', 0, 1) : 1) * cede, driving: driving ? 1 : 0, speed: sp * knob('apertura', 0, 1.5), ui: clamp(num(typeof TUNE.ui === 'number' ? TUNE.ui : TUNE.ui && TUNE.ui.nivel, DEF.ui.nivel), 0, 1.5), tipo: tipoUi(), brillo: knob('brillo', 0, 2), densidad: knob('densidad', 0.5, 1.3) };
    for (const k of ['aire', 'coro', 'cristal', 'fm', 'parciales', 'granos', 'destellos', 'sub', 'reverb', 'shimmer', 'intro', 'introLuz']) p[k] = knob(k, 0, 1.5);
    return p;
  }

  // ---------- API pública ----------
  const SR = 32000; // como la consola: arriba de 8 kHz no hay nada y todo cuesta un tercio menos
  NG.createMusic = function createMusic() {
    // las tablas se calculan ya, en un Worker y sin crear audio: así, al primer gesto, el sonido abre enseguida
    const listas = globalThis.Worker ? hacerTablas(SR, knob('afinacion', -100, 100)) : null;
    let ctx = null;
    let fader = null;
    let nodo = null;
    let armonia = null;
    let proximo = 0; // cuándo toca el próximo acorde
    let vol = 0.7;
    let paused = false;
    let awake = false;
    let uiHasta = 0; // con la música apagada, hasta cuándo queda despierta por un sonido de menú
    let uiPend = null;
    let enGarage = false;
    let introPend = null; // { dur, t }: pedida antes de que el sonido estuviera listo
    let sleepT = 0;
    let acc = 0;
    let lastState = null;
    let lastPar = '';
    const st = { state: 'menu', speed: 0, rpm: 0, rpmMax: 12500, gear: 0 };

    const hidden = () => typeof document !== 'undefined' && document.hidden;
    const ahora = () => (globalThis.performance ? performance.now() : Date.now());

    // la apertura arranca cuando el sonido puede sonar; lo que se demoró en estar listo se descuenta, para llegar con la imagen
    function lanzarIntro() {
      if (!introPend || !nodo || ctx.state !== 'running') return;
      const { dur, t } = introPend;
      const pasó = (ahora() - t) / 1000;
      introPend = null;
      nodo.post({ intro: Math.max(3.5, dur - pasó), cima: Math.max(1.4, dur * 0.4 - pasó) });
    }
    function acordar() {
      const a = armonia.next();
      nodo.post({ acorde: a });
      TUNE.sonando = a.region + ' ' + a.nombre;
      proximo = ctx.currentTime + a.dura * knob('lentitud', 0.4, 2);
    }
    function tick() {
      if (!nodo || !awake || ctx.state !== 'running') return;
      const p = parametros(st, vol);
      const j = JSON.stringify(p);
      if (j !== lastPar) {
        lastPar = j;
        nodo.post({ par: p });
      }
      if (ctx.currentTime >= proximo) acordar();
      lanzarIntro();
      if (!vol && ahora() > uiHasta) refresh();
    }
    // decide si tiene que sonar; dormida no gasta nada y al volver sigue donde estaba
    function refresh() {
      if (!ctx) return;
      const want = !paused && !hidden() && (vol > 0 || ahora() < uiHasta);
      clearTimeout(sleepT);
      if (want) {
        if (ctx.state !== 'running') {
          const p = ctx.resume();
          if (p && p.then) p.then(tick, () => {});
        }
        if (!awake) fundir(1, 0.3);
        awake = true;
        tick();
      } else {
        if (awake) fundir(0, 0.12);
        awake = false;
        sleepT = setTimeout(() => {
          if (!awake) ctx.suspend().catch(() => {});
        }, 900);
      }
    }
    function fundir(v, tau) {
      fader.gain.cancelScheduledValues(ctx.currentTime);
      fader.gain.setTargetAtTime(v, ctx.currentTime, tau);
    }
    async function armar_() {
      const semilla = num(TUNE.semilla, 0) || Math.floor(Math.random() * 4294967295) + 1;
      armonia = createHarmony(rng(semilla));
      const n = await crearNodo(ctx, semilla, listas);
      if (!n) return;
      n.node.connect(fader);
      nodo = n;
      nodo.post({ par: parametros(st, vol) });
      if (enGarage) nodo.post({ garage: true, ya: true });
      acordar();
      if (uiPend && !introPend && ahora() - uiPend.t < 1500) nodo.post(uiPend.m);
      uiPend = null;
      tick();
    }

    return {
      resume() {
        if (!ctx) {
          const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
          if (!AC) return;
          try {
            ctx = new AC({ latencyHint: 'balanced', sampleRate: SR });
          } catch (e) {
            ctx = new AC({ latencyHint: 'balanced' });
          }
          fader = ctx.createGain();
          fader.gain.value = 0;
          fader.connect(ctx.destination);
          armar_().catch((e) => console.warn('música:', e));
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refresh);
          setInterval(tick, 1000); // respaldo grueso, por si nadie llama a frame()
        }
        refresh();
      },
      setVolume(v) {
        const was = vol;
        vol = clamp(num(v, vol), 0, 1);
        if (vol === was || !ctx) return;
        if (vol > 0 !== was > 0) {
          if (!vol) uiHasta = Math.max(uiHasta, ahora() + 2500); // que la cola termine sola
          refresh();
        } else tick();
      },
      setPaused(p) {
        p = !!p;
        if (p === paused) return;
        paused = p;
        refresh();
      },
      // true: la música se va en 1,2 s y queda en silencio total. false: vuelve sola en 8 s. Se queda como se la dejó:
      // si del garage se vuelve al menú, también hay que llamar a garage(false). Llamarla repetida no hace nada
      garage(si) {
        si = !!si;
        if (si === enGarage) return;
        enGarage = si;
        if (si) introPend = null;
        if (nodo) nodo.post({ garage: si });
      },
      // dur: s que tarda la imagen en llegar al menú. Se puede llamar antes de que el contexto arranque
      intro(dur) {
        introPend = { dur: clamp(num(dur, 6), 3, 20), t: ahora() };
        if (ctx) tick();
      },
      // kind: 'move' (dir +1 baja, −1 sube) | 'change' (dir +1/−1) | 'select' | 'back' | 'open'
      ui(kind, dir) {
        const m = { ui: kind, dir: dir < 0 ? -1 : 1, par: { tipo: tipoUi() } }; // el tipo va con el blip: cambiarlo tiene efecto ya
        if (!ctx || !nodo) {
          uiPend = { m, t: ahora() }; // todavía cargando: suena el último, si no es viejo
          return;
        }
        if (!vol) {
          uiHasta = ahora() + 9000;
          if (!awake) refresh();
        }
        nodo.post(m);
      },
      frame(dt, a) {
        if (a) {
          st.state = a.state;
          st.speed = a.speed;
          st.rpm = a.rpm;
          st.rpmMax = a.rpmMax;
          st.gear = a.gear;
        }
        acc += num(dt, 0.016);
        if (acc < 0.4 && st.state === lastState) return;
        acc = 0;
        lastState = st.state;
        tick();
      },
    };
  };

  // para pruebas (corren en node, sin navegador)
  NG.musicParts = { core, tablas, parametros, harmony: (seed) => createHarmony(rng(seed)) };
})();
