// ESTELA — render.js (V2): escena three.js (r170). Ver CONTRATO.md.
// Script clásico; THREE y addons llegan por parámetro.
// La pista es una cinta 3D: todo se ubica con track.frame(). En cada punto, X = adelante, Y = normal de la pista
// (la "gravedad" va hacia -Y), Z = derecha. El piso de grilla del mundo está en y = 0.
(function () {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  // ---------- perillas ----------
  const DEF = {
    aheadDist: 1800,     // m de cinta dibujados hacia adelante, medidos sobre la pista (máx. ~2300: lo que garantiza ensure)
    behindDist: 900,     // m de cinta que quedan dibujados detrás (se ven desde rulos y tirabuzones)
    fogDist: 3800,       // m de niebla en línea recta: piso, torres y cinta lejana
    gaze: 0.5,           // 0..1: cuánto levanta la vista el piloto hacia donde se curva la pista (rulos, lomas)
    stars: 1,            // intensidad de estrellas y domo de referencia (0 = sin)
    bloomStrength: 0.7,
    bloomRadius: 0.55,
    bloomThreshold: 0.35,
    exposure: 1.0,
    maxPixelRatio: 1.5,
    msaa: 4,
    maxPixels: 2.0e6,   // tope de píxeles por cuadro (baja el pixelRatio en pantallas grandes)
    trails: 0.6,         // intensidad de las estelas de los autos (0 = sin)
    trailAccel: 1,       // cuánto depende la estela de la aceleración (0 = pareja, 1 = normal, 1.5 = exagerada)
  };

  const CHUNK = 32;                       // muestras por tramo
  const FADE = 420;                       // m: aparición gradual de la cinta en la punta
  const REBASE = 2000;
  const EXPO = 1 / 60;                    // s: desenfoque de movimiento analítico (evita estroboscopía)
  const TAU = Math.PI * 2;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const mod = (a, n) => ((a % n) + n) % n;
  const ease = (dt, tau) => 1 - Math.exp(-dt / tau);
  function hash(i, j) {
    let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = Math.imul(h ^ (h >>> 16), 2246822519);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }

  // ---------- GLSL compartido ----------
  const COMMON = /* glsl */`
    uniform vec3 uGlow;      // color del resplandor del horizonte
    uniform float uView;     // distancia de niebla
    uniform float uWet, uOsc, uFino;      // perillas de escena de cada filtro (LENTES.scene), las tres 0 en lo normal: piso espejado, ambiente apagado, líneas más finas
    float sq(float x) { return x * x; }   // pow() con base negativa da NaN, y el bloom lo desparrama
    vec3 ngSky(vec3 d) {
      float y = abs(d.y);
      float ahead = 0.5 + 0.5 * d.x / max(length(d.xz), 1e-3);
      float a = 0.42 + 0.58 * ahead * ahead;
      float dn = smoothstep(0.02, -0.12, d.y);       // debajo del horizonte cae antes: arriba y abajo se distinguen
      vec3 c = mix(vec3(0.0050, 0.0041, 0.0098), vec3(0.0010, 0.0008, 0.0024), smoothstep(0.0, 0.60, y));
      c += uGlow * a * (0.125 * exp(-y * 26.0) + 0.055 * exp(-y * mix(5.5, 12.0, dn)));
      return c * mix(1.0, 0.72, dn) * (1.0 - uOsc);
    }
    float ngFog(float dist) {
      float q = dist / uView;
      return max(1.0 - exp(-q * q * 4.4), smoothstep(0.70, 0.98, q));
    }
    // fracción de una franja periódica (período 1, ancho duty) dentro de una ventana w: antialias exacto
    float ngI(float x, float duty) { return floor(x) * duty + min(fract(x), duty); }
    float ngCov(float x, float duty, float w) {
      w = max(w, 1e-4);
      return (ngI(x + 0.5 * w + 0.5 * duty, duty) - ngI(x - 0.5 * w + 0.5 * duty, duty)) / w;
    }
    // línea aislada: distancia al centro, semiancho, ventana
    float ngLine(float d, float hw, float w) {
      w = max(w, 1e-5); hw *= 1.0 - uFino;
      return clamp((min(d + 0.5 * w, hw) - max(d - 0.5 * w, -hw)) / w, 0.0, 1.0);
    }
    float ngDither(vec2 p) { return (fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5) * 0.0009; }
  `;
  // ventana de cinta visible, medida sobre la pista
  const ARC = `
    uniform vec4 uArc;
    float ngArc(float ds) { return smoothstep(uArc.x, uArc.y, ds) * (1.0 - smoothstep(uArc.z, uArc.w, ds)); }`;
  // acerca un punto a la cámara sin moverlo en pantalla: calcomanías sobre la cinta sin pelearse en profundidad
  const DECAL = `
    vec4 ngDecal(vec4 mv) { mv.xyz *= 1.0 - min(0.004, 0.45 / max(length(mv.xyz), 1.0)); return mv; }`;

  // ---------- color por sector (deriva lenta a lo largo de la pista) ----------
  function makeSector(THREE) {
    // colores apagados: violeta gris, lavanda, blanco frío, violeta hondo, lila ceniza, blanco cálido, ámbar, arena.
    // Entre violeta y ámbar siempre hay un blanco: la mezcla nunca da rosa. Todos a la misma luz, para que ninguno encandile
    const pal = [0x9384c0, 0xb9add6, 0xe8e6f0, 0x7d6fae, 0xc8c0da, 0xece2d6, 0xd49c62, 0xe8dccd].map((h) => {
      const c = new THREE.Color(h), l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; return c.multiplyScalar(Math.min(1.15, 0.42 / l));
    });
    const LEN = 2600;
    return function (s, out) {
      const q = s / LEN, i = Math.floor(q), t = sstep(0.55, 1, q - i);
      return out.copy(pal[mod(i, pal.length)]).lerp(pal[mod(i + 1, pal.length)], t);
    };
  }

  // ---------- constructor de geometría (posición, normal, aMat) ----------
  // aMat = (albedo, acento emisivo, luz trasera, brillo)
  function Builder(THREE, mergeGeometries) {
    const parts = [];
    const B = {
      add(geo, m, flat) {
        let g = geo.index ? geo.toNonIndexed() : geo;
        if (flat || !g.attributes.normal) g.computeVertexNormals();
        for (const n of Object.keys(g.attributes)) if (n !== 'position' && n !== 'normal') g.deleteAttribute(n);
        const c = g.attributes.position.count, a = new Float32Array(c * 4);
        for (let i = 0; i < c; i++) { a[i * 4] = m[0]; a[i * 4 + 1] = m[1]; a[i * 4 + 2] = m[2]; a[i * 4 + 3] = m[3]; }
        g.setAttribute('aMat', new THREE.BufferAttribute(a, 4));
        parts.push(g);
        return B;
      },
      box(x, y, z, lx, ly, lz, m, rz, ry) {
        const g = new THREE.BoxGeometry(lx, ly, lz);
        if (rz) g.rotateZ(rz);
        if (ry) g.rotateY(ry);
        g.translate(x, y, z);
        return B.add(g, m);
      },
      rod(a, b, r, m, sides) {
        const A = new THREE.Vector3(a[0], a[1], a[2]), D = new THREE.Vector3(b[0], b[1], b[2]).sub(A);
        const L = D.length();
        if (L < 1e-5) return B;
        const g = new THREE.CylinderGeometry(r, r, L, sides || 5, 1);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), D.divideScalar(L)));
        g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
        return B.add(g, m);
      },
      // secs: [{x, p: [[z, y], ...]}]
      loft(secs, m) {
        const v = [], n = secs[0].p.length;
        const P = (s, i) => { const q = s.p[i % n]; v.push(s.x, q[1], q[0]); };
        for (let j = 0; j + 1 < secs.length; j++) for (let i = 0; i < n; i++) {
          P(secs[j], i); P(secs[j], i + 1); P(secs[j + 1], i + 1);
          P(secs[j], i); P(secs[j + 1], i + 1); P(secs[j + 1], i);
        }
        for (const s of [secs[0], secs[secs.length - 1]]) for (let i = 1; i + 1 < n; i++) { P(s, 0); P(s, i); P(s, i + 1); }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
        return B.add(g, m, true);
      },
      edge(secs, i, r, m, from, to) {
        for (let j = from || 0; j + 1 < (to === undefined ? secs.length : to); j++) {
          const a = secs[j], b = secs[j + 1];
          B.rod([a.x, a.p[i][1], a.p[i][0]], [b.x, b.p[i][1], b.p[i][0]], r, m, 4);
        }
        return B;
      },
      // malla curva: filas de puntos [x, y, z] del mismo largo, con normales suaves. skip(j, i) deja huecos
      // nf(j, i) = normal exacta [x, y, z]; sin ella se promedian las de los triángulos
      grid(rows, m, skip, nf) {
        const n = rows[0].length, v = [], ix = [];
        for (const r of rows) for (const p of r) v.push(p[0], p[1], p[2]);
        for (let j = 0; j + 1 < rows.length; j++) for (let i = 0; i + 1 < n; i++) {
          if (skip && skip(j, i)) continue;
          const a = j * n + i; ix.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
        g.setIndex(ix);
        if (nf) { const nn = []; for (let j = 0; j < rows.length; j++) for (let i = 0; i < n; i++) nn.push(...nf(j, i)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nn), 3)); } else g.computeVertexNormals();
        return B.add(g, m);
      },
      // línea de luz que sigue una curva: tubo de 4 caras con normales radiales (el shader lo ensancha de lejos)
      line(pts, r, m) {
        const v = [], nn = [], ring = [];
        const T = new THREE.Vector3(), A = new THREE.Vector3(), C = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
        pts.forEach((p, i) => {
          const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
          T.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
          A.crossVectors(T, Math.abs(T.y) > 0.8 ? Z : Y).normalize(); C.crossVectors(A, T);
          ring.push([A, C, A.clone().negate(), C.clone().negate()].map((q) => [p[0] + q.x * r, p[1] + q.y * r, p[2] + q.z * r, q.x, q.y, q.z]));
        });
        const put = (q) => { v.push(q[0], q[1], q[2]); nn.push(q[3], q[4], q[5]); };
        for (let j = 0; j + 1 < ring.length; j++) for (let i = 0; i < 4; i++) {
          const a = ring[j][i], b = ring[j][(i + 1) % 4], c = ring[j + 1][i], d = ring[j + 1][(i + 1) % 4];
          put(a); put(b); put(c); put(b); put(d); put(c);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
        g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nn), 3));
        return B.add(g, m);
      },
      ball(x, y, z, rx, ry, rz, m, a, b) {
        const g = new THREE.SphereGeometry(1, a || 10, b || 7);
        g.scale(rx, ry, rz); g.computeVertexNormals(); g.translate(x, y, z);
        return B.add(g, m);
      },
      build() { return mergeGeometries(parts, false); },
    };
    return B;
  }

  // curva por puntos [u, valor] (u creciente). suave = cúbica monótona (sin sobrepasos), si no, lineal
  function curve(p, lineal) {
    const n = p.length, d = [], t = [];
    for (let i = 0; i + 1 < n; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
    for (let i = 0; i < n; i++) t.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
    return (u) => {
      if (u <= p[0][0]) return p[0][1];
      if (u >= p[n - 1][0]) return p[n - 1][1];
      let i = 0;
      while (u > p[i + 1][0]) i++;
      const h = p[i + 1][0] - p[i][0], x = (u - p[i][0]) / h;
      if (lineal) return p[i][1] + d[i] * h * x;
      const x2 = x * x, x3 = x2 * x;
      return p[i][1] * (2 * x3 - 3 * x2 + 1) + t[i] * h * (x3 - 2 * x2 + x) + p[i + 1][1] * (3 * x2 - 2 * x3) + t[i + 1] * h * (x3 - x2);
    };
  }

  // normal de una superficie P(u, q) por diferencias finitas: en laderas empinadas los reflejos salen lisos, sin escalones
  const surfN = (P, U, Q) => (j, i) => {
    const u = U[j], q = Q[i], a = P(u + 0.010, q), b = P(u - 0.010, q), c = P(u, Math.min(q + 0.006, 1)), d = P(u, Math.max(q - 0.006, -1));
    const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2], X = c[0] - d[0], Y = c[1] - d[1], Z = c[2] - d[2];
    const nx = Y * z - Z * y, ny = Z * x - X * z, nz = X * y - Y * x, l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };

  // sección octogonal: x, semiancho, y0, y1, proporción de techo, chaflán, centro z
  function sec(x, hw, y0, y1, top, ch, zc) {
    const h = y1 - y0, c = zc || 0, k = ch === undefined ? 0.3 : ch;
    return { x, p: [
      [c + hw * 0.8, y0], [c + hw, y0 + h * 0.22], [c + hw, y1 - h * k], [c + hw * top, y1],
      [c - hw * top, y1], [c - hw, y1 - h * k], [c - hw, y0 + h * 0.22], [c - hw * 0.8, y0],
    ] };
  }

  const M = {
    body: [0.050, 0, 0, 0.9], carbon: [0.018, 0, 0, 0.45], matte: [0.012, 0, 0, 0.12],
    glow: [0.02, 1, 0, 0], soft: [0.02, 0.35, 0, 0],
    tail: [0.02, 0, 1, 0], brake: [0.004, 0, 2, 0], rain: [0.02, 0, 3, 0],      // rojos: posición (se aviva al frenar), solo freno, lluvia (fija)
    glass: [0.003, 0, 0, 1.7], lamp: [0.02, -1, 0, 0],      // acento negativo = luz blanca (faros)
    // familia pesada (tercer valor negativo): -1 = laca negra con reflejos, -2 = vidrio oscuro con casco detrás
    lac: [0.010, 0, -1, 1], satin: [0.030, 0, -1, 0.42], smoke: [0.002, 0, -2, 1.25], hole: [0.0012, 0, 0, 0], pin: [0.01, 0.34, 0, 0], bowl: [0.05, -0.16, 0, 0.8],
    // -3 pintura y -5 blanco: solo detalles del habitáculo. En el vidrio (-2) el primer valor es el corrimiento lateral del casco
    p1: [0, 0, -3, 0.85], num: [0, 0, -5, 0.4],
  };
  const MAT = M;
  const WH = { zf: 0.84,zr: 0.80, wf: 0.30, wr: 0.38 };

  function buildCar(THREE, merge, xr) {
    // u = distancia desde el eje trasero; x local = u + xr
    const X = (u) => u + xr;
    const S = (u, hw, y0, y1, t, c, z) => sec(X(u), hw, y0, y1, t, c, z);
    const b = Builder(THREE, merge);

    // trompa y monocasco hasta el borde del habitáculo
    const nose = [
      S(4.68, 0.10, 0.17, 0.25, 0.7), S(4.35, 0.145, 0.17, 0.34, 0.7), S(3.75, 0.185, 0.17, 0.47, 0.62),
      S(3.25, 0.25, 0.13, 0.575, 0.6), S(2.75, 0.315, 0.09, 0.655, 0.66), S(2.42, 0.36, 0.08, 0.69, 0.80, 0.2),
    ];
    b.loft(nose, M.body);
    b.edge(nose, 3, 0.0075, M.glow, 0, 5).edge(nose, 4, 0.0075, M.glow, 0, 5);
    // piso del habitáculo + bordes laterales (queda abierto arriba)
    b.loft([S(2.42, 0.36, 0.08, 0.44, 0.95, 0.1), S(1.05, 0.38, 0.08, 0.44, 0.95, 0.1)], M.matte);
    for (const q of [-1, 1]) {
      const rail = [S(2.44, 0.040, 0.40, 0.685, 0.5, 0.25, q * 0.318), S(1.75, 0.040, 0.40, 0.675, 0.5, 0.25, q * 0.345),
        S(1.0, 0.050, 0.40, 0.72, 0.5, 0.25, q * 0.315)];
      b.loft(rail, M.carbon);
      b.edge(rail, q > 0 ? 3 : 4, 0.0028, M.soft);
    }
    // apoyacabezas, toma de aire y cubierta del motor
    b.loft([S(1.16, 0.27, 0.40, 0.76, 0.7), S(0.98, 0.31, 0.30, 0.79, 0.7)], M.matte);
    const cover = [
      S(1.05, 0.155, 0.62, 0.99, 0.55, 0.35), S(0.80, 0.175, 0.40, 0.985, 0.42, 0.4), S(0.35, 0.20, 0.25, 0.87, 0.30, 0.5),
      S(-0.15, 0.155, 0.20, 0.66, 0.25, 0.5), S(-0.52, 0.085, 0.22, 0.47, 0.4, 0.4),
    ];
    b.loft(cover, M.body);
    b.box(X(1.056), 0.87, 0, 0.012, 0.12, 0.17, M.matte);
    b.box(X(0.10), 0.79, 0, 0.72, 0.17, 0.012, M.body, 0.33);           // aleta
    b.rod([X(0.46), 0.955, 0], [X(-0.23), 0.72, 0], 0.007, M.glow, 4);
    // pontones
    for (const q of [-1, 1]) {
      const pod = [
        S(2.16, 0.17, 0.26, 0.56, 0.8, 0.25, q * 0.53), S(1.80, 0.215, 0.16, 0.585, 0.8, 0.25, q * 0.53),
        S(1.10, 0.215, 0.10, 0.53, 0.75, 0.35, q * 0.49), S(0.50, 0.17, 0.09, 0.39, 0.7, 0.4, q * 0.36), S(0.02, 0.10, 0.10, 0.27, 0.7, 0.4, q * 0.23),
      ];
      b.loft(pod, M.body);
      b.edge(pod, q > 0 ? 2 : 5, 0.0085, M.glow);
      b.box(X(2.167), 0.42, q * 0.53, 0.012, 0.19, 0.25, M.matte);       // boca
      // espejos
      b.box(X(2.18), 0.735, q * 0.60, 0.05, 0.055, 0.15, M.body);
      b.rod([X(2.2), 0.70, q * 0.56], [X(2.25), 0.58, q * 0.36], 0.008, M.carbon, 4);
      // piso con filo de luz
      b.box(X(1.22), 0.062, q * 0.42, 3.05, 0.022, 0.68, M.carbon);
      b.box(X(1.22), 0.066, q * 0.768, 3.05, 0.014, 0.014, M.soft);
      b.box(X(2.45), 0.16, q * 0.66, 0.55, 0.19, 0.012, M.carbon, 0, q * 0.12);
    }
    // difusor
    b.box(X(-0.45), 0.15, 0, 0.45, 0.018, 1.02, M.carbon, -0.38);
    for (const z of [-0.5, -0.25, 0.25, 0.5]) b.box(X(-0.45), 0.13, z, 0.42, 0.17, 0.010, M.carbon);

    // alerón delantero
    b.box(X(4.46), 0.095, 0, 0.30, 0.016, 1.86, M.carbon, 0.05);
    for (const q of [-1, 1]) {
      b.box(X(4.30), 0.145, q * 0.56, 0.17, 0.012, 0.74, M.body, -0.24);
      b.box(X(4.17), 0.20, q * 0.58, 0.14, 0.012, 0.70, M.body, -0.42);
      b.box(X(4.38), 0.185, q * 0.935, 0.52, 0.21, 0.016, M.body);
      b.box(X(4.38), 0.294, q * 0.935, 0.52, 0.012, 0.018, M.glow);
      b.box(X(4.45), 0.16, q * 0.09, 0.20, 0.14, 0.014, M.carbon);
    }
    b.box(X(4.614), 0.098, 0, 0.012, 0.012, 1.86, M.glow);

    // alerón trasero
    for (const q of [-1, 1]) {
      b.box(X(-0.52), 0.66, q * 0.495, 0.46, 0.50, 0.016, M.body);
      b.box(X(-0.755), 0.66, q * 0.495, 0.014, 0.40, 0.022, M.tail);
      b.box(X(-0.52), 0.915, q * 0.495, 0.46, 0.012, 0.018, M.glow);
      b.box(X(-0.42), 0.50, q * 0.07, 0.12, 0.62, 0.012, M.carbon);
    }
    b.box(X(-0.44), 0.82, 0, 0.27, 0.022, 0.98, M.body, -0.16);
    b.box(X(-0.65), 0.88, 0, 0.17, 0.014, 0.98, M.body, -0.50);
    b.box(X(-0.50), 0.42, 0, 0.18, 0.014, 0.98, M.carbon, -0.25);
    b.box(X(-0.735), 0.915, 0, 0.012, 0.012, 0.98, M.soft);
    // luz trasera central
    b.box(X(-0.62), 0.30, 0, 0.10, 0.17, 0.11, M.carbon);
    b.box(X(-0.675), 0.30, 0, 0.014, 0.13, 0.075, M.tail);

    // suspensión
    for (const q of [-1, 1]) {
      const zf = q * (WH.zf - 0.13), zr = q * (WH.zr - 0.17);
      for (const [y, dy] of [[0.50, -0.02], [0.24, 0.02]]) {
        b.rod([X(3.60), y, zf], [X(3.92), y + dy, q * 0.17], 0.013, M.carbon, 4);
        b.rod([X(3.60), y, zf], [X(3.26), y + dy, q * 0.22], 0.013, M.carbon, 4);
        b.rod([X(0), y, zr], [X(0.42), y + dy, q * 0.20], 0.014, M.carbon, 4);
        b.rod([X(0), y, zr], [X(-0.28), y + dy, q * 0.11], 0.014, M.carbon, 4);
      }
      b.rod([X(3.60), 0.26, zf], [X(3.55), 0.52, q * 0.21], 0.011, M.carbon, 4);
      b.rod([X(0), 0.36, zr], [X(0), 0.36, 0], 0.022, M.carbon, 6);
    }
    const body = b.build();

    // halo + casco (se ocultan en cockpit)
    const t = Builder(THREE, merge);
    const V = (u, y, z) => new THREE.Vector3(X(u), y, z);
    const hoop = new THREE.CatmullRomCurve3([V(1.02, 0.80, -0.31), V(1.35, 0.90, -0.335), V(1.85, 0.945, -0.27), V(2.14, 0.945, 0),
      V(1.85, 0.945, 0.27), V(1.35, 0.90, 0.335), V(1.02, 0.80, 0.31)]);
    t.add(new THREE.TubeGeometry(hoop, 30, 0.028, 6, false), M.body);
    t.rod([X(2.14), 0.94, 0], [X(2.52), 0.66, 0], 0.020, M.body, 6);
    const helmet = new THREE.SphereGeometry(0.135, 16, 12);
    helmet.scale(1.12, 1, 0.92); helmet.translate(X(1.52), 0.80, 0);
    t.add(helmet, M.body);
    const visor = new THREE.TorusGeometry(0.133, 0.008, 4, 20, Math.PI * 0.9);
    visor.rotateZ(-Math.PI * 0.45); visor.rotateX(Math.PI / 2); visor.scale(1.12, 1, 0.95); visor.translate(X(1.525), 0.825, 0);
    t.add(visor, M.glow);
    const top = t.build();
    const tops = top.clone(), bodies = body.clone();
    return { body, top, full: merge([bodies, tops], false) };
  }

  // =====================================================================
  // Prototipos (LMP). u = distancia desde el eje trasero de la física; q = -1..1 a lo ancho.
  // Piel = altura H(u, q) que mezcla el lomo central C(u) con los guardabarros F(u), más costados con los pasarruedas.
  // Ejes y ruedas de cada uno están en DEFS: batallas de 2,65 a 2,80 centradas en la de la física (3,6), que no cambia.
  const SILL = 0.085;

  // Grupo C: siete siluetas propias. Losa baja, ancha y larga; burbuja chica y adelantada; guardabarros llenos y redondos;
  // flancos lisos con tomas grandes; alerón ancho en la punta de la cola. Pintadas (no negras): lo que impone es la proporción.
  // u = distancia desde el eje trasero de la física. W semiancho, F guardabarros, C lomo central, T techo, B ancho de la burbuja.
  // Proporciones de grupo-c-ref.md: atrás la carrocería termina 0,45-0,6 m después del eje; el flanco sube en diagonal desde la goma y
  // lo que sobresale va arriba (ala, derivas). uT = punta de la piel de arriba; lip = alto que le queda ahí al flanco; oN = trompa de
  // la primera versión: los detalles de adelante se escriben con esas medidas y se acortan solos (fr).
  // sh/drop = dónde empieza y cuánto cae el hombro; bow/bowT = redondeo de trompa y cola en planta; tuck = entrada del zócalo.
  // =====================================================================
  const GC = {
    // cola larga de Le Mans: la más larga y la más lisa, ruedas traseras con polleras
    larga: {
      uN: 4.17, uT: -0.95, oN: 4.40, lip: 0.17, hueco: 0.45, skirt: true, bow: 0.40, bowT: 0.06, v0: 0.34, v1: 0.78, sh: 0.72, drop: 0.085, flank: 0.022, tuck: 0.03,
      W: [[-0.95, 0.900], [-0.3, 0.97], [0.42, 0.995], [1.3, 1.0], [2.2, 0.99], [3.1, 1.0], [3.62, 0.985], [4.17, 0.82]],
      F: [[-0.95, 0.690], [-0.4, 0.765], [0.35, 0.810], [1.1, 0.785], [1.9, 0.742], [2.5, 0.728], [3.05, 0.742], [3.42, 0.680], [3.72, 0.520], [3.98, 0.345], [4.17, 0.225]],
      C: [[-0.95, 0.675], [-0.4, 0.735], [0.4, 0.755], [1.2, 0.735], [2.1, 0.650], [2.5, 0.590], [2.9, 0.520], [3.4, 0.405], [3.8, 0.300], [4.17, 0.212]],
      T: [[-0.80, 0.750], [-0.27, 0.830], [0.43, 0.945], [1.07, 1.025], [1.60, 1.040], [1.92, 0.985], [2.17, 0.790], [2.44, 0.545]],
      B: [[-0.80, 0.22], [-0.27, 0.36], [0.43, 0.50], [1.07, 0.585], [1.79, 0.595], [2.06, 0.555], [2.26, 0.470], [2.44, 0.32]],
    },
    // corta y redonda: guardabarros llenos, trompa roma, cola que cae
    carga: {
      uN: 3.97, uT: -0.02, oN: 4.30, lip: 0.34, bow: 0.44, bowT: 0.06, v0: 0.38, v1: 0.76, sh: 0.64, drop: 0.110, flank: 0.020, tuck: 0.04,
      W: [[-0.02, 0.950], [0.47, 1.0], [1.3, 0.985], [2.0, 0.965], [2.5, 0.970], [3.1, 1.0], [3.55, 0.985], [3.97, 0.80]],
      F: [[-0.02, 0.775], [0.42, 0.845], [1.0, 0.815], [1.7, 0.755], [2.2, 0.735], [2.65, 0.750], [3.05, 0.775], [3.42, 0.700], [3.68, 0.540], [3.86, 0.385], [3.97, 0.280]],
      C: [[-0.02, 0.690], [0.5, 0.745], [1.3, 0.725], [2.1, 0.665], [2.5, 0.620], [2.9, 0.550], [3.4, 0.420], [3.97, 0.262]],
      T: [[-0.30, 0.725], [0.07, 0.810], [0.63, 0.955], [1.15, 1.040], [1.62, 1.055], [1.92, 1.000], [2.19, 0.805], [2.44, 0.575]],
      B: [[-0.30, 0.22], [0.07, 0.36], [0.63, 0.50], [1.20, 0.580], [1.82, 0.590], [2.07, 0.550], [2.25, 0.475], [2.44, 0.34]],
    },
    // plana: trompa larga y baja de hombro cuadrado, cubierta trasera alta y pareja hasta el alerón
    cuna: {
      uN: 4.14, uT: -0.62, oN: 4.48, lip: 0.20, hueco: 0.46, tapa: 0.12, bow: 0.26, bowT: 0.03, v0: 0.42, v1: 0.74, sh: 0.82, drop: 0.062, flank: 0.010, tuck: 0.02, pw: [0.74, 0.62],
      W: [[-0.62, 0.965], [0.4, 1.0], [3.2, 1.0], [3.70, 0.985], [4.14, 0.90]],
      F: [[-0.62, 0.800], [0, 0.825], [0.5, 0.820], [1.4, 0.775], [2.2, 0.728], [2.7, 0.718], [3.15, 0.728], [3.5, 0.660], [3.80, 0.480], [4.02, 0.305], [4.14, 0.200]],
      C: [[-0.62, 0.785], [0, 0.795], [0.5, 0.785], [1.4, 0.740], [2.1, 0.640], [2.5, 0.575], [3.0, 0.475], [3.5, 0.345], [4.14, 0.188]],
      T: [[-0.45, 0.800], [0.11, 0.890], [0.66, 0.985], [1.20, 1.032], [1.62, 1.030], [1.92, 0.965], [2.15, 0.780], [2.44, 0.500]],
      B: [[-0.45, 0.34], [0.11, 0.45], [0.66, 0.535], [1.29, 0.580], [1.84, 0.580], [2.16, 0.510], [2.44, 0.36]],
    },
    // abierta: sin techo, arco y apoyacabeza del lado del piloto, capó largo y bajo
    barqueta: {
      uN: 4.05, uT: -0.04, oN: 4.32, lip: 0.33, hueco: 0.55, open: true, bow: 0.40, bowT: 0.05, v0: 0.38, v1: 0.74, sh: 0.68, drop: 0.095, flank: 0.018, tuck: 0.05,
      W: [[-0.04, 0.940], [0.47, 0.995], [1.5, 0.970], [2.3, 0.970], [3.1, 1.0], [3.60, 0.985], [4.05, 0.80]],
      F: [[-0.04, 0.765], [0.42, 0.830], [1.05, 0.785], [1.85, 0.722], [2.4, 0.715], [3.05, 0.765], [3.43, 0.690], [3.75, 0.500], [4.05, 0.265]],
      C: [[-0.04, 0.680], [0.5, 0.705], [1.0, 0.705], [1.8, 0.680], [2.5, 0.635], [2.9, 0.560], [3.4, 0.425], [4.05, 0.245]],
    },
    // la losa: una sola curva de punta a punta, trompa ancha con boca, cubierta trasera larga y alta, rueda a la vista
    guadana: {
      uN: 4.00, uT: -0.20, oN: 4.40, lip: 0.33, hueco: 0.58, bow: 0.42, bowT: 0.05, v0: 0.28, v1: 0.80, sh: 0.70, drop: 0.090, flank: 0.028, tuck: 0.02,
      W: [[-0.20, 0.960], [0.43, 1.0], [1.8, 0.99], [3.1, 1.0], [3.55, 0.985], [4.00, 0.81]],
      F: [[-0.20, 0.755], [0.4, 0.825], [1.2, 0.790], [2.0, 0.745], [2.55, 0.735], [3.1, 0.760], [3.45, 0.690], [3.72, 0.540], [3.90, 0.390], [4.00, 0.290]],
      C: [[-0.20, 0.735], [0.4, 0.775], [1.2, 0.750], [2.1, 0.665], [2.5, 0.610], [3.0, 0.520], [3.4, 0.425], [3.75, 0.335], [4.00, 0.272]],
      T: [[-0.62, 0.770], [-0.09, 0.850], [0.48, 0.955], [1.05, 1.040], [1.60, 1.060], [1.92, 1.000], [2.20, 0.790], [2.44, 0.555]],
      B: [[-0.62, 0.24], [-0.09, 0.39], [0.48, 0.52], [1.12, 0.595], [1.82, 0.605], [2.06, 0.565], [2.26, 0.480], [2.44, 0.33]],
    },
    // atmosférica: la más corta, cabina angosta en gota y muy adelantada, trompa en canal entre pontones, alerón alto
    verdugo: {
      uN: 4.00, uT: -0.05, oN: 4.42, lip: 0.36, hueco: 0.58, bow: 0.34, bowT: 0.03, v0: 0.44, v1: 0.66, sh: 0.76, drop: 0.085, flank: 0.008, tuck: 0.08, pw: [0.78, 0.74],
      W: [[-0.05, 0.975], [0.4, 1.0], [1.2, 0.975], [2.0, 0.945], [2.5, 0.955], [3.0, 1.0], [3.55, 0.995], [4.00, 0.87]],
      F: [[-0.05, 0.755], [0.35, 0.820], [0.95, 0.780], [1.7, 0.710], [2.2, 0.692], [2.7, 0.710], [3.13, 0.742], [3.46, 0.665], [3.73, 0.480], [4.00, 0.215]],
      C: [[-0.05, 0.640], [0.4, 0.675], [0.9, 0.685], [1.6, 0.650], [2.1, 0.585], [2.5, 0.535], [2.9, 0.470], [3.3, 0.365], [3.7, 0.265], [4.00, 0.195]],
      T: [[-0.52, 0.670], [-0.14, 0.750], [0.45, 0.890], [1.05, 1.005], [1.60, 1.028], [1.92, 0.965], [2.20, 0.740], [2.44, 0.470]],
      B: [[-0.52, 0.12], [-0.14, 0.24], [0.45, 0.41], [1.10, 0.530], [1.81, 0.555], [2.06, 0.505], [2.28, 0.390], [2.44, 0.26]],
    },
    // turbo: ancha de cadera, trompa roma, cubierta trasera alta y cuadrada, tomas como puertas
    yunque: {
      uN: 3.95, uT: -0.10, oN: 4.26, lip: 0.42, hueco: 0.50, tapa: 0.09, bow: 0.32, bowT: 0.02, v0: 0.46, v1: 0.74, sh: 0.80, drop: 0.075, flank: 0.012, tuck: 0.0, pw: [0.70, 0.60],
      W: [[-0.10, 0.985], [0.8, 1.0], [1.6, 0.985], [2.4, 0.985], [3.0, 1.0], [3.50, 0.990], [3.95, 0.85]],
      F: [[-0.10, 0.840], [0.45, 0.865], [1.0, 0.850], [1.7, 0.800], [2.3, 0.770], [2.75, 0.775], [3.08, 0.785], [3.42, 0.720], [3.68, 0.560], [3.95, 0.330]],
      C: [[-0.10, 0.820], [0.45, 0.835], [1.0, 0.810], [1.7, 0.745], [2.4, 0.675], [2.9, 0.595], [3.3, 0.500], [3.95, 0.315]],
      T: [[-0.06, 0.850], [0.35, 0.960], [0.90, 1.050], [1.65, 1.070], [1.92, 1.030], [2.18, 0.835], [2.44, 0.635]],
      B: [[-0.06, 0.44], [0.35, 0.525], [0.96, 0.585], [1.82, 0.590], [2.06, 0.565], [2.28, 0.495], [2.44, 0.40]],
    },
    // rotativo: liviano y afilado. Trompa en pala, recta y casi sin alto; guardabarros angostos con el capó hundido entre ellos
    sable: {
      uN: 4.08, uT: -0.12, oN: 4.25, lip: 0.28, hueco: 0.60, bow: 0.20, bowT: 0.03, v0: 0.42, v1: 0.63, sh: 0.86, drop: 0.045, flank: 0.006, tuck: 0.06, pw: [0.84, 0.74],
      W: [[-0.12, 0.930], [0.48, 0.985], [1.3, 0.965], [2.0, 0.945], [2.5, 0.950], [3.1, 0.985], [3.60, 0.975], [4.08, 0.88]],
      F: [[-0.12, 0.735], [0.42, 0.820], [1.0, 0.770], [1.7, 0.705], [2.3, 0.690], [2.7, 0.712], [3.08, 0.745], [3.42, 0.655], [3.75, 0.430], [4.08, 0.165]],
      C: [[-0.12, 0.640], [0.5, 0.700], [1.2, 0.695], [2.0, 0.645], [2.5, 0.590], [3.0, 0.475], [3.5, 0.320], [4.08, 0.150]],
      T: [[-0.50, 0.690], [-0.05, 0.780], [0.60, 0.925], [1.10, 1.012], [1.60, 1.032], [1.92, 0.970], [2.17, 0.765], [2.44, 0.500]],
      B: [[-0.50, 0.14], [-0.05, 0.28], [0.60, 0.43], [1.18, 0.540], [1.78, 0.555], [2.03, 0.510], [2.25, 0.410], [2.44, 0.27]],
    },
    // V8 biturbo de noche: ancho, bajo y macizo. Trompa roma y alta con una ranura de lado a lado, techo a un metro, hombros planos
    nacht: {
      uN: 4.10, uT: -0.32, oN: 4.20, lip: 0.27, hueco: 0.46, tapa: 0.07, bow: 0.30, bowT: 0.03, v0: 0.26, v1: 0.70, sh: 0.90, drop: 0.050, flank: 0.016, tuck: 0.0, pw: [0.66, 0.58],
      W: [[-0.32, 0.985], [0.4, 1.0], [3.2, 1.0], [3.70, 0.995], [4.10, 0.92]],
      F: [[-0.32, 0.760], [0, 0.790], [0.45, 0.805], [1.2, 0.770], [2.1, 0.718], [2.7, 0.698], [3.15, 0.702], [3.5, 0.655], [3.80, 0.515], [4.00, 0.385], [4.10, 0.300]],
      C: [[-0.32, 0.745], [0, 0.765], [0.5, 0.760], [1.3, 0.715], [2.1, 0.620], [2.5, 0.555], [3.0, 0.475], [3.5, 0.390], [3.9, 0.315], [4.10, 0.275]],
      T: [[-0.60, 0.765], [-0.14, 0.830], [0.50, 0.925], [1.10, 0.992], [1.62, 1.005], [1.92, 0.955], [2.18, 0.760], [2.44, 0.495]],
      B: [[-0.60, 0.34], [-0.14, 0.44], [0.50, 0.54], [1.14, 0.605], [1.81, 0.615], [2.07, 0.570], [2.27, 0.485], [2.44, 0.36]],
    },
    // V12 de 3,5: el más chico y redondo. Burbuja mínima; adelante, trompa fina de monocasco con un ala tendida entre los guardabarros
    mistral: {
      uN: 3.99, uT: -0.04, oN: 4.10, lip: 0.33, hueco: 0.60, bow: 0.44, bowT: 0.05, v0: 0.50, v1: 0.72, sh: 0.62, drop: 0.120, flank: 0.010, tuck: 0.12, pw: [0.95, 0.86],
      W: [[-0.04, 0.930], [0.4, 0.985], [1.1, 0.950], [1.9, 0.905], [2.5, 0.925], [3.1, 0.990], [3.55, 0.980], [3.99, 0.84]],
      F: [[-0.04, 0.740], [0.38, 0.815], [0.95, 0.760], [1.6, 0.675], [2.2, 0.655], [2.7, 0.690], [3.15, 0.735], [3.48, 0.665], [3.73, 0.500], [3.90, 0.345], [3.99, 0.250]],
      C: [[-0.04, 0.600], [0.4, 0.650], [0.9, 0.665], [1.6, 0.640], [2.1, 0.600], [2.6, 0.560], [3.0, 0.460], [3.3, 0.330], [3.6, 0.245], [3.99, 0.180]],
      T: [[-0.42, 0.690], [0.04, 0.800], [0.61, 0.925], [1.10, 1.005], [1.58, 1.022], [1.92, 0.955], [2.19, 0.745], [2.44, 0.490]],
      B: [[-0.42, 0.10], [0.04, 0.24], [0.61, 0.37], [1.19, 0.475], [1.76, 0.490], [2.01, 0.450], [2.25, 0.360], [2.44, 0.24]],
    },
    // boxer biturbo: facetado y funcional. Todo en planos (lin), cabina alta de paredes rectas, faros en cajas cuadradas
    orca: {
      uN: 4.02, uT: -0.03, oN: 4.20, lip: 0.37, lin: true, bow: 0.18, bowT: 0.0, v0: 0.44, v1: 0.70, sh: 0.86, drop: 0.055, flank: 0.0, tuck: 0.03, pw: [0.58, 0.50],
      W: [[-0.03, 0.960], [0.9, 1.0], [2.6, 1.0], [3.50, 0.990], [4.02, 0.87]],
      F: [[-0.03, 0.800], [0.30, 0.845], [0.80, 0.845], [1.45, 0.775], [2.35, 0.745], [2.80, 0.765], [3.30, 0.765], [3.72, 0.540], [4.02, 0.275]],
      C: [[-0.03, 0.720], [0.9, 0.750], [1.7, 0.725], [2.5, 0.650], [2.9, 0.570], [3.5, 0.415], [4.02, 0.255]],
      T: [[-0.38, 0.750], [0.40, 0.905], [0.95, 1.065], [1.72, 1.080], [1.94, 1.030], [2.44, 0.600]],
      B: [[-0.38, 0.34], [0.40, 0.49], [0.95, 0.580], [1.80, 0.585], [2.02, 0.560], [2.44, 0.40]],
    },
  };

  // Puesto de manejo: side = de qué lado va sentado (1 derecha, -1 izquierda), wheel = tipo de volante (buildSteering),
  // screen 'wheel' = pantalla en el volante (solo la fórmula). Los instrumentos de cada uno: createBoards.
  const SEAT = 0.20;
  // dónde va el casco, para el vidrio (ver CAR_VS): lado + 4·(altura en cm + 50) + 512·(adelanto en cm + 50)
  const glassCode = (def) => def.cabin.side + 1 + 4 * (Math.round(def.seat[1] * 100) + 50) + 512 * (Math.round(def.seat[0] * 100) + 50);
  const CABIN = {
    formula: { side: 0, wheel: 'plate', screen: 'wheel' }, larga: { side: -1, wheel: 'quartic' }, carga: { side: 1, wheel: 'dee' }, cuna: { side: -1, wheel: 'yoke' },
    barqueta: { side: 1, wheel: 'drilled' }, guadana: { side: 1, wheel: 'disc' }, verdugo: { side: -1, wheel: 'loops' }, yunque: { side: 1, wheel: 'tee' },
    sable: { side: 1, wheel: 'rotor' }, nacht: { side: -1, wheel: 'mono' }, mistral: { side: 0, wheel: 'rails' }, orca: { side: -1, wheel: 'lazo' },
  };
  for (const id in CABIN) CABIN[id].id = id;
  // Medidas de la carrocería para la que se armó cada habitáculo, cada 0,2 m desde u = 1: C, F, W, B = centro, guardabarros, medio ancho y
  // burbuja; T = techo sobre el marco; cx = dónde iba la butaca. buildCabin arma con esto y lleva todo junto al lugar nuevo (ver DEFS.seat)
  const BUTACA = {
    larga: { cx: -0.1, v0: 0.34, v1: 0.84, C: [0.729, 0.715, 0.698, 0.675, 0.649, 0.623, 0.597, 0.569, 0.542, 0.516], F: [0.773, 0.756, 0.734, 0.71, 0.694, 0.689, 0.686, 0.685, 0.69, 0.717], W: [0.999, 1, 1, 0.997, 0.994, 0.991, 0.99, 0.991, 0.994, 0.997], B: [0.59, 0.596, 0.598, 0.6, 0.599, 0.581, 0.55, 0.499, 0.412, 0.242], T: [1.016, 1.011, 0.94, 0.8, 0.636] },
    carga: { cx: 0, v0: 0.38, v1: 0.76, C: [0.718, 0.706, 0.694, 0.679, 0.661, 0.644, 0.627, 0.61, 0.587, 0.555], F: [0.785, 0.753, 0.717, 0.69, 0.683, 0.681, 0.68, 0.704, 0.746, 0.781], W: [0.992, 0.987, 0.982, 0.975, 0.968, 0.965, 0.966, 0.968, 0.973, 0.986], B: [0.549, 0.581, 0.59, 0.59, 0.59, 0.586, 0.561, 0.523, 0.45, 0.316], T: [1.046, 1.042, 0.965, 0.811, 0.641] },
    cuna: { cx: -0.04, v0: 0.42, v1: 0.8, C: [0.745, 0.729, 0.71, 0.68, 0.638, 0.597, 0.566, 0.542, 0.517, 0.489], F: [0.784, 0.763, 0.745, 0.727, 0.707, 0.691, 0.685, 0.686, 0.688, 0.696], W: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], B: [0.564, 0.58, 0.585, 0.584, 0.582, 0.576, 0.551, 0.513, 0.459, 0.377], T: [1.015, 1.013, 0.917, 0.76, 0.608] },
    barqueta: { cx: 0.02, v0: 0.38, v1: 0.8, C: [0.7, 0.693, 0.682, 0.668, 0.655, 0.643, 0.63, 0.614, 0.593, 0.558], F: [0.761, 0.735, 0.706, 0.68, 0.666, 0.667, 0.674, 0.685, 0.713, 0.755], W: [0.982, 0.975, 0.971, 0.97, 0.97, 0.97, 0.97, 0.971, 0.979, 0.991] },
    guadana: { cx: 0.06, v0: 0.28, v1: 0.88, C: [0.749, 0.735, 0.717, 0.692, 0.664, 0.637, 0.613, 0.591, 0.57, 0.551], F: [0.787, 0.77, 0.75, 0.727, 0.708, 0.7, 0.703, 0.712, 0.724, 0.752], W: [0.996, 0.994, 0.992, 0.991, 0.99, 0.991, 0.992, 0.994, 0.997, 0.999], B: [0.571, 0.595, 0.601, 0.603, 0.605, 0.604, 0.585, 0.553, 0.498, 0.403], T: [1.042, 1.038, 0.96, 0.817, 0.666] },
    verdugo: { cx: 0.12, v0: 0.44, v1: 0.66, C: [0.678, 0.665, 0.644, 0.62, 0.589, 0.551, 0.522, 0.498, 0.47, 0.436], F: [0.748, 0.715, 0.68, 0.655, 0.648, 0.646, 0.645, 0.659, 0.687, 0.712], W: [0.983, 0.975, 0.966, 0.957, 0.948, 0.945, 0.947, 0.952, 0.962, 0.986], B: [0.471, 0.522, 0.549, 0.552, 0.554, 0.555, 0.541, 0.504, 0.456, 0.381], T: [1.017, 1.013, 0.935, 0.794, 0.622] },
    yunque: { cx: -0.1, v0: 0.46, v1: 0.82, C: [0.795, 0.773, 0.748, 0.722, 0.699, 0.679, 0.66, 0.64, 0.619, 0.597], F: [0.83, 0.806, 0.775, 0.749, 0.734, 0.723, 0.716, 0.72, 0.746, 0.77], W: [0.998, 0.993, 0.987, 0.985, 0.985, 0.985, 0.985, 0.985, 0.989, 0.996], B: [0.589, 0.59, 0.59, 0.59, 0.59, 0.581, 0.56, 0.523, 0.461, 0.351], T: [1.065, 1.063, 0.992, 0.83, 0.681] },
    sable: { cx: 0.04, v0: 0.42, v1: 0.63, C: [0.694, 0.69, 0.68, 0.661, 0.64, 0.62, 0.604, 0.587, 0.558, 0.508], F: [0.735, 0.705, 0.674, 0.653, 0.65, 0.65, 0.65, 0.657, 0.693, 0.725], W: [0.974, 0.968, 0.962, 0.955, 0.948, 0.945, 0.946, 0.948, 0.954, 0.969], B: [0.496, 0.537, 0.551, 0.554, 0.555, 0.55, 0.524, 0.488, 0.432, 0.352], T: [1.011, 1.006, 0.925, 0.782, 0.632] },
    nacht: { cx: -0.07, v0: 0.26, v1: 0.7, C: [0.73, 0.711, 0.687, 0.652, 0.611, 0.571, 0.541, 0.515, 0.497, 0.483], F: [0.765, 0.745, 0.725, 0.701, 0.68, 0.667, 0.665, 0.665, 0.665, 0.67], W: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], B: [0.592, 0.609, 0.612, 0.614, 0.615, 0.604, 0.574, 0.534, 0.471, 0.374], T: [1.003, 1.001, 0.933, 0.802, 0.644] },
    mistral: { cx: -0.02, v0: 0.5, v1: 0.72, C: [0.658, 0.643, 0.621, 0.6, 0.578, 0.557, 0.546, 0.54, 0.522, 0.47], F: [0.711, 0.667, 0.625, 0.605, 0.602, 0.601, 0.6, 0.619, 0.658, 0.692], W: [0.956, 0.944, 0.93, 0.916, 0.906, 0.906, 0.911, 0.92, 0.933, 0.961], B: [0.428, 0.472, 0.486, 0.489, 0.49, 0.471, 0.436, 0.385, 0.311, 0.191], T: [0.998, 0.993, 0.906, 0.756, 0.591] },
    orca: { cx: -0.05, v0: 0.44, v1: 0.7, C: [0.739, 0.728, 0.716, 0.702, 0.684, 0.667, 0.65, 0.633, 0.609, 0.577], F: [0.795, 0.755, 0.738, 0.729, 0.72, 0.711, 0.702, 0.72, 0.746, 0.766], W: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0.998], B: [0.576, 0.585, 0.585, 0.585, 0.585, 0.568, 0.533, 0.465, 0.398, 0.33], T: [1.068, 1.064, 0.992, 0.813, 0.647] },
  };
  // Burbuja de los cerrados, vista de afuera: vidrio, techo y montantes salen de acá. dome(u, a, o): a = 0 a un costado,
  // pi/2 arriba; RA = canto del techo; roof(a) = borde de adelante del techo, que se atrasa hacia los costados: el parabrisas envuelve y el
  // montante cae al lado del piloto, no adelante; post(k, q) = montante, de la puerta (0) al techo (1)
  const RA = 1.02;
  function bubble(D, cx) {
    const T = curve(D.T, D.lin), B = curve(D.B, D.lin), C = curve(D.C, D.lin), pw = D.pw || [0.82, 0.72];
    const dome = (u, a, o) => { const y0 = Math.min(C(u), T(u)) - 0.03, cs = Math.cos(a), sn = Math.max(Math.sin(a), 0); return [u, y0 + (T(u) + o - y0) * Math.pow(sn, pw[0]), Math.sign(cs) * (B(u) + o) * Math.pow(Math.abs(cs), pw[1])]; };
    const mid = D.uk, tip = D.uk - (D.lin ? 0 : 0.11), base = D.uk + 0.80 * (D.us - D.uk);      // el facetado lleva el borde recto. El montante acompaña al vidrio: de perfil es la misma diagonal
    const roof = (a) => { const s = clamp(Math.abs(a - Math.PI / 2) / (Math.PI / 2 - RA), 0, 1); return mid - (mid - tip) * s * s; };
    const post = (k, q, o) => { const a = 0.13 + (RA - 0.13) * Math.pow(k, 0.70); return dome(base - (base - tip) * k, q > 0 ? a : Math.PI - a, o); };
    return { T, B, dome, roof, post, tip, base };
  }
  // Forma de cada tablero: dónde está su cara (u) en ese z e y, y hacia dónde mira (ny y nz; nx es -1). La usan la cabina y los instrumentos.
  // larga: envolvente, nace de las puertas | carga: capilla sola frente al piloto | barqueta: caño de lado a lado | guadana: espina central
  // que sube hacia el vidrio | verdugo: arco entre los bordes del monocasco y una cuña sobre el pontón | yunque: chapa plana. KEIL: su losa
  const DASH = {
    larga: (z) => [2.385 - 1.15 * z * z, 0, -2.3 * z], carga: (z) => [2.335 - 0.9 * (z - SEAT) * (z - SEAT), 0, -1.8 * (z - SEAT)], barqueta: () => [2.382, 0, 0],
    guadana: (z, y) => [1.90 + (y - 0.47) * 2.737, 2.737, 0], verdugo: (z, y) => (z > 0.1 ? [2.08 + (y - 0.572) * 2.04, 2.04, 0] : [2.337, 0, 0]), yunque: () => [2.328, 0, 0],
    // sable: capilla con forma de rotor | nacht: hoja que nace en el piloto y se afina hacia el acompañante | mistral: media luna |
    // orca: tres planos quebrados
    sable: (z, y) => [2.335 + (y - 0.58) * 0.30, 0.30, 0], nacht: (z, y) => { const d = Math.max(0, z + SEAT); return [2.345 - 0.75 * d * d + (y - 0.59) * 0.75, 0.75, -1.5 * d]; },
    mistral: (z, y) => [2.345 + (y - 0.60) * 0.45, 0.45, 0], orca: (z, y) => { const d = z + SEAT, a = Math.max(0, Math.abs(d) - 0.115); return [2.330 - 0.50 * a + (y - 0.60) * 0.20, 0.20, a > 0 ? -0.50 * Math.sign(d) : 0]; },
  };

  // Luz de cada habitáculo: una sola familia de color por auto, y de ahí salen instrumentos, filos y reflejos.
  // WHT pleno, LIL medio, ORG atención, RED zona alta, DIM apagado. line = filos de la cabina: el neón de la carrocería que entra;
  // glow = cuánto tiñe el instrumental lo que tiene alrededor. Lo que hace que una cabina pegue con el juego es que sus filos sean
  // los del auto y que el color propio sea poco, opaco y de cerca
  const LIGHT = {
    formula: { WHT: '#e9ebf0', LIL: '#aeb3bf', ORG: '#ffffff', RED: '#ff3a26', DIM: '#6d727d' },       // blanco frío
    larga: { WHT: '#f0ebf2', LIL: '#a79fbb', ORG: '#d9d3e2', RED: '#ffffff', DIM: '#5f596e', line: '#e9e0ff', glow: 0.55 },         // el mismo blanco lavanda del neón de afuera
    carga: { WHT: '#ea6a56', LIL: '#a8362a', ORG: '#dd4a38', RED: '#ff3a24', DIM: '#58221c', line: '#e6dff0', glow: 0.38 },         // led rojo
    cuna: { WHT: '#e2d8fb', LIL: '#a893d6', ORG: '#cbbbf2', RED: '#ffffff', DIM: '#65568c' },          // el único lila
    barqueta: { WHT: '#eeeaf0', LIL: '#9a93ab', ORG: '#f4f1f6', RED: '#e8503c', DIM: '#5f596e', line: '#e9e0ff', glow: 0.55 },      // ídem, con la zona roja
    guadana: { WHT: '#f1ecf6', LIL: '#b2a9c4', ORG: '#ffffff', RED: '#ffffff', DIM: '#686178', line: '#e9e0ff', glow: 0.55 },       // ídem
    verdugo: { WHT: '#eceae4', LIL: '#aaa3bd', ORG: '#d6d2dc', RED: '#ffffff', DIM: '#625d70', line: '#e9e0ff', glow: 0.7 },       // fósforo blanco
    yunque: { WHT: '#ffd6a0', LIL: '#c67f3a', ORG: '#ffac50', RED: '#ff6418', DIM: '#7d4f24' },        // ámbar
    sable: { WHT: '#f3ede6', LIL: '#a39cae', ORG: '#f0b878', RED: '#ff4a30', DIM: '#625c6c', line: '#e9e0ff', glow: 0.5 },        // hueso, con una punta de ámbar
    nacht: { WHT: '#d8a274', LIL: '#8d6a50', ORG: '#e8a868', RED: '#e8482c', DIM: '#5a4436', line: '#d9d0ee', glow: 0.32 },       // ámbar bajo, casi apagado: ojos hechos a la noche
    mistral: { WHT: '#f4f2f7', LIL: '#bab3c9', ORG: '#ffffff', RED: '#ff5a40', DIM: '#6c6679', line: '#f0eaff', glow: 0.6 },      // blanco de cristal
    orca: { WHT: '#efe9ee', LIL: '#a098a8', ORG: '#f2ecf0', RED: '#f04a34', DIM: '#5f5966', line: '#e9e0ff', glow: 0.5 },         // blanco y rojo
  };

  const DEFS = [
    { id: 'formula', nombre: 'FFx4', clase: 'formula', uF: null, uR: 0, zf: WH.zf, zr: WH.zr, wf: WH.wf, wr: WH.wr, rf: 0.36, rr: 0.36, tail: [-0.70, 0.42], tcam: [0.62, 1.30] },
    // uF, uR = ejes | zf, zr = media trocha | wf, wr, rf, rr = ancho y radio de goma | rimF, rimR = llanta (ver ruedas) | seat = [adelanto, altura]
    // del puesto de manejo respecto de la fórmula (ojos a 1,52 m del eje trasero de la física y 0,865 de alto). Medido sobre fotos de
    // perfil, el casco va 0,8-1,15 m detrás del eje delantero: acá 1,00-1,22, según el auto. Todo lo de la cabina se escribe desde el asiento
    { id: 'larga', nombre: 'HALCYON LT', clase: 'lmp', tail: [-1.00, 0.56], tcam: [2.20, 1.25], uF: 3.12, uR: 0.42, zf: 0.795, zr: 0.750, wf: 0.30, wr: 0.36, rf: 0.320, rr: 0.350, rimF: 2, rimR: 2, seat: [0.45, -0.115] },
    { id: 'carga', nombre: 'T-9 SPRINT', clase: 'lmp', tail: [-0.06, 0.52], tcam: [2.22, 1.26], uF: 3.12, uR: 0.47, zf: 0.785, zr: 0.765, wf: 0.31, wr: 0.38, rf: 0.320, rr: 0.350, rimF: 3, rimR: 3, seat: [0.42, -0.065] },
    { id: 'cuna', nombre: 'KEIL', clase: 'lmp', tail: [-0.68, 0.66], tcam: [2.32, 1.25], uF: 3.19, uR: 0.40, zf: 0.815, zr: 0.790, wf: 0.31, wr: 0.37, rf: 0.320, rr: 0.350, rimF: 7, rimR: 8, seat: [0.57, -0.130] },
    { id: 'barqueta', nombre: 'TIPO 71', clase: 'lmp', tail: [-0.08, 0.55], tcam: [1.36, 1.34], uF: 3.13, uR: 0.47, zf: 0.770, zr: 0.755, wf: 0.31, wr: 0.38, rf: 0.325, rr: 0.355, rimF: 1, rimR: 1, seat: [0.46, -0.040] },
    { id: 'guadana', nombre: 'MK XII', clase: 'lmp', tail: [-0.24, 0.54], tcam: [2.35, 1.25], uF: 3.15, uR: 0.45, zf: 0.805, zr: 0.780, wf: 0.32, wr: 0.38, rf: 0.325, rr: 0.355, rimF: 4, rimR: 4, seat: [0.55, -0.085] },
    { id: 'verdugo', nombre: 'V10/R', clase: 'lmp', tail: [-0.10, 0.50], tcam: [2.45, 1.24], uF: 3.18, uR: 0.38, zf: 0.810, zr: 0.785, wf: 0.32, wr: 0.38, rf: 0.320, rr: 0.350, rimF: 6, rimR: 6, seat: [0.66, -0.150] },
    { id: 'yunque', nombre: 'BRUTE 7T', clase: 'lmp', tail: [-0.14, 0.60], tcam: [2.20, 1.26], uF: 3.10, uR: 0.45, zf: 0.795, zr: 0.770, wf: 0.33, wr: 0.40, rf: 0.330, rr: 0.360, rimF: 5, rimR: 5, seat: [0.36, -0.045] },
    { id: 'sable', nombre: 'S4R', clase: 'lmp', tail: [-0.16, 0.50], tcam: [2.35, 1.24], uF: 3.13, uR: 0.48, zf: 0.765, zr: 0.750, wf: 0.29, wr: 0.35, rf: 0.315, rr: 0.345, rimF: 9, rimR: 9, seat: [0.55, -0.070] },
    { id: 'nacht', nombre: 'NACHT 8T', clase: 'lmp', tail: [-0.38, 0.58], tcam: [2.38, 1.22], uF: 3.20, uR: 0.40, zf: 0.815, zr: 0.800, wf: 0.33, wr: 0.40, rf: 0.325, rr: 0.355, rimF: 10, rimR: 10, seat: [0.63, -0.155] },
    { id: 'mistral', nombre: 'LV 35', clase: 'lmp', tail: [-0.08, 0.50], tcam: [2.40, 1.22], uF: 3.19, uR: 0.39, zf: 0.810, zr: 0.770, wf: 0.31, wr: 0.37, rf: 0.320, rr: 0.350, rimF: 11, rimR: 11, seat: [0.65, -0.100] },
    { id: 'orca', nombre: 'B6 KURZ', clase: 'lmp', tail: [-0.07, 0.54], tcam: [2.22, 1.27], uF: 3.12, uR: 0.47, zf: 0.785, zr: 0.765, wf: 0.31, wr: 0.38, rf: 0.320, rr: 0.355, rimF: 12, rimR: 12, seat: [0.42, -0.020] },
  ];
  // Parabrisas: [grados, u del pie, altura del pie, comba]. El pie es el del centro, hundido entre los guardabarros: de perfil no se ve. Medido sobre perfiles reales (la goma da la escala): nace
  // 0,1-0,4 m detrás del eje delantero, termina 0,6-1,1 m detrás, y va tendido entre 22 y 33 grados (962 y R90 22, 787B 25, 905 28 y redondo,
  // XJR-9 30, C9 33): sigue la línea de la trompa y el guardabarros
  const GLASSES = {
    larga: [24, 3.16, 0.555, 0.004], carga: [27, 3.14, 0.575, 0.010], cuna: [22, 3.26, 0.530, 0.001], guadana: [28, 3.16, 0.570, 0.006],
    verdugo: [26, 3.22, 0.510, 0.007], yunque: [25, 3.12, 0.625, 0.001], sable: [23, 3.21, 0.530, 0.003], nacht: [24, 3.24, 0.520, 0.004],
    mistral: [30, 3.14, 0.500, 0.014], orca: [23, 3.17, 0.600, 0],
  };
  // a qué distancia del centro van las luces de atrás: el resplandor de los rivales son dos manchas, una por lado
  const SPREAD = { formula: 0.001, larga: 0.64, carga: 0.74, cuna: 0.70, barqueta: 0.73, guadana: 0.755, verdugo: 0.36, yunque: 0.73, sable: 0.30, nacht: 0.70, mistral: 0.695, orca: 0.70 };
  for (const d of DEFS) {
    d.cabin = CABIN[d.id]; d.tail[2] = SPREAD[d.id];
    const D = GC[d.id], G = GLASSES[d.id];
    if (!G) continue;
    // la burbuja va con el asiento, y adelante la termina el parabrisas: una sola diagonal desde el capó hasta el borde del techo
    const [deg, u1, y1, bow] = G, sh = (p) => p.map(([u, v]) => [u + d.seat[0], v]), T = sh(D.T), top = Math.max(...T.map((p) => p[1])), B = sh(D.B), w = Math.max(...B.map((p) => p[1])), c = curve(D.C, D.lin);
    // el lomo del guardabarros sube parejo hasta detrás del eje, y ahí despega el vidrio (us, ys), a su misma altura
    // el guardabarros va bajo, apenas sobre la goma (en los reales, 0,67-0,74 m): cuanto más bajo, más largo se ve el vidrio
    const us = d.uF - 0.20, f = curve(D.F, D.lin), yf = Math.max(...D.F.filter((p) => p[0] > 2.6).map((p) => p[1])), ys = Math.max(yf - 0.035 - 0.4 * Math.max(0, yf - 0.745), 2 * d.rf + 0.064), low = yf - ys;
    D.F = D.F.filter((p) => p[0] < 2.55).map(([u, v]) => [u, v - low * sstep(1.3, 2.6, u)]).concat([[us, ys], [d.uF + 0.06, ys - 0.006], [d.uF + 0.30, f(d.uF + 0.30) - low * 0.8]], D.F.filter((p) => p[0] > d.uF + 0.45));
    D.dropF = Math.max(0.018, Math.min(D.drop, ys - 0.006 - 2 * d.rf - 0.034));     // y el hombro no pisa el arco de la rueda
    const yk = top - (D.lin ? 0.015 : 0.035), uk = us - (yk - ys) / Math.tan(deg * Math.PI / 180), L = (k) => ys + (yk - ys) * k + bow * 4 * k * (1 - k), dx = u1 - uk;
    D.T = T.filter((p) => p[0] < uk - 0.42).concat(D.lin ? [[uk - 0.36, top], [uk, yk], [us, ys], [u1, y1]] : [[uk - 0.30, top], [uk - 0.13, top - 0.010], [uk, yk], [uk + (us - uk) * 0.33, L(0.67)], [uk + (us - uk) * 0.67, L(0.33)], [us, ys], [us + (u1 - us) * 0.55, y1 + (ys - y1) * 0.56], [u1, y1]]);
    // vista de arriba: ojiva, ancha en los parantes y cerrada en el pie
    D.B = B.filter((p) => p[0] < uk - 0.30).concat([[uk - 0.16, w], [uk + dx * 0.20, w * 0.965], [uk + dx * 0.45, w * 0.86], [uk + dx * 0.70, w * 0.68], [uk + dx * 0.90, w * 0.46], [u1, w * 0.30]]);
    // el capó sube a buscar el pie del vidrio
    D.C = D.C.filter((p) => p[0] < uk).concat([[uk, c(uk)], [(uk + u1) / 2, Math.max(c((uk + u1) / 2), (c(uk) + y1) / 2 + 0.005)], [u1, y1 + 0.012], [u1 + 0.26, c(u1 + 0.26) + 0.42 * Math.max(0, y1 + 0.012 - c(u1))], [u1 + 0.56, c(u1 + 0.56)]], D.C.filter((p) => p[0] > u1 + 0.68));
    D.uk = uk; D.us = us;
  }
  // Los id no se tocan: están guardados en los ajustes
  NG.BODIES = DEFS.map((d) => ({ id: d.id, nombre: d.nombre, name: d.nombre, clase: d.clase }));

  // Arma un Grupo C a partir de sus curvas (GC): laca negra con filos de luz que dibujan la silueta y, aparte, el habitáculo.
  function buildGroupC(THREE, merge, xr, def) {
    const id = def.id, D = GC[id], P = def, X = (u) => u + xr, side0 = def.cabin.side;
    const b = Builder(THREE, merge), t = Builder(THREE, merge);
    const W = curve(D.W, D.lin), F = curve(D.F, D.lin), C = curve(D.C, D.lin), T = D.open ? null : curve(D.T, D.lin), Bw = D.open ? () => 0.53 : curve(D.B, D.lin);
    const H = (u, q) => {
      const a = Math.abs(q), y = C(u) + (F(u) - C(u)) * sstep(D.v0, D.v1, a), k = clamp((a - D.sh) / (1 - D.sh), 0, 1);
      return y - Math.min(D.dropF ? D.drop + (D.dropF - D.drop) * sstep(1.9, P.uF - 0.35, u) : D.drop, (y - SILL) * 0.45) * (1 - Math.sqrt(1 - k * k));
    };
    // el redondeo en planta empieza pasado el pasarruedas, y nunca tanto como para plegar la chapa
    const uA = P.uF + P.rf + 0.045, uE = P.uR - P.rr - (D.skirt ? 0.06 : 0.021);      // dónde termina cada pasarruedas, hacia afuera
    const bow = Math.min(D.bow, 0.56 * (D.uN - uA)), bowT = Math.min(D.bowT, 0.5 * (uE - D.uT));
    const bx = (u, q) => X(u - bow * q * q * sstep(uA, D.uN, u) + bowT * q * q * sstep(uE, D.uT, u));
    // medidas de la primera versión -> las de ahora: fr adelante (acompaña al eje y se acorta con la trompa), ra atrás
    const fr = (u) => P.uF + (u - 3.3) * (u > 3.3 ? (D.uN - P.uF) / (D.oN - 3.3) : 1), ra = (u) => u + P.uR - 0.3;
    const at = (u, q, l) => [bx(u, q), H(u, q) + (l || 0), q * W(u)];
    const run = (a, z, n, fn) => { const o = []; for (let i = 0; i <= n; i++) o.push(fn(a + (z - a) * i / n)); return o; };
    // acabado de siempre: laca negra y filos de luz del color del auto. NEON dibuja la silueta, DIM lo secundario
    const LAC = M.lac, SAT = M.satin, HOLE = M.hole, GLASS = [glassCode(def), 0, -2, 1.25], NEON = [0.02, 0.42, 0, 0], DIM = [0.02, 0.15, 0, 0];

    // --- piel ---
    const us = run(D.uT, D.uN, 40, (u) => u), arcs = [[P.uF, P.rf + 0.020], [P.uR, D.skirt ? 0 : P.rr + 0.020]];
    us.push(uE, uE - 0.02, uE - 0.05, uE - 0.09);
    for (const [ua, ra] of arcs) if (ra) { for (let i = 0; i <= 16; i++) us.push(ua + ra * Math.cos(Math.PI * i / 16) * (i % 16 ? 1 : 0.9995)); us.push(ua - ra - 0.001, ua + ra + 0.001); }
    // la cabina acompaña al asiento: el hueco va de cx + 1,0 hasta la base del parabrisas; lo de adelante es capó
    const cx = P.seat[0], uC = 2.31 + cx, uK = 1.0 + cx, uPd = Math.min(2.70, P.uF - 0.44), uPt = Math.min(1.12 + cx, 1.62);      // uPd, uPt = juntas de la puerta
    const uH = (D.open ? 2.42 : 2.6) + cx - BUTACA[def.id].cx;      // hasta dónde llega el habitáculo
    us.push(uK, uC, uH, uK + 0.3, uC - 0.2);
    const U = us.map((u) => clamp(u, D.uT, D.uN)).sort((p, q) => p - q).filter((u, i, a) => i === 0 || u - a[i - 1] > 2e-4);
    const r1 = 1 - D.sh, qs = [0, 0.12, 0.24, 0.36, 0.42, 0.48, 0.53, 0.56, 0.59, 0.63, 0.67, D.sh, D.sh + r1 * 0.22, D.sh + r1 * 0.44, D.sh + r1 * 0.64, D.sh + r1 * 0.80, D.sh + r1 * 0.91, D.sh + r1 * 0.975, 1]
      .sort((p, q) => p - q).filter((q, i, a) => i === 0 || q - a[i - 1] > 1e-3), Q = qs.slice(1).reverse().map((q) => -q).concat(qs);
    // el hueco del habitáculo tiene ancho parejo (z = 0,545, donde apoya el borde de la puerta) aunque la burbuja sea más angosta: si no, la chapa
    // corta el tablero y los flancos. Lo que falta hasta el pie del vidrio va en t, que desde la butaca no se dibuja
    const warp = (u, q) => { const a = Math.abs(q), e = 0.545 / W(u); return Math.sign(q) * (a <= 0.53 ? a / 0.53 * e : a >= D.sh ? a : e + (a - 0.53) / (D.sh - 0.53) * (D.sh - e)); };
    const atw = (u, q) => at(u, warp(u, q));
    const cut = (j, i) => { const u = (U[j] + U[j + 1]) / 2; return u > uK && u < uC && Math.max(Math.abs(Q[i]), Math.abs(Q[i + 1])) < 0.531; };
    // el habitáculo es más largo que el hueco: delante del parabrisas, hasta uH, la chapa va en t. Desde la butaca no se dibuja y no muerde el tablero
    const mate = (j, i) => { const u = (U[j] + U[j + 1]) / 2; return u > uC && u < uH && Math.max(Math.abs(Q[i]), Math.abs(Q[i + 1])) < 0.531; }, sk0 = U.map((u) => Q.map((q) => atw(u, q))), skN = surfN(atw, U, Q);
    b.grid(sk0, LAC, (j, i) => cut(j, i) || mate(j, i), skN); t.grid(sk0, LAC, (j, i) => !mate(j, i), skN);
    // canto del hueco: una cortina negra tapa lo que queda entre la chapa y el habitáculo
    for (const q of [-1, 1]) b.grid(U.filter((u) => u > uK - 1e-6 && u < uH + 1e-6).map((u) => { const p = at(u, q * 0.5455 / W(u), -0.001); return [p, [p[0], 0.28, p[2]]]; }), HOLE);
    if (!D.open) {
      const UH = U.filter((u) => u > uK - 1e-6 && u < uC + 1e-6), KH = [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1];
      for (const q of [-1, 1]) { const f = (u, k) => { const e = Math.min(0.54, Bw(u) + 0.008); return at(u, q * (e + (0.545 - e) * k) / W(u)); }; t.grid(UH.map((u) => KH.map((k) => f(u, k))), LAC, null, surfN(f, UH, KH)); }
    }
    // borde de abajo: detrás de la goma sube en diagonal hasta la punta. Abajo corto, arriba lo que haga falta
    const yb = H(D.uT, 1) - D.lip;
    const low = (u) => {
      for (let i = 0; i < 2; i++) { const [ua, ra] = arcs[i], d = Math.abs(u - ua); if (ra && d < ra) return (i ? P.rr : P.rf) + Math.sqrt(ra * ra - d * d); }
      const y = SILL - 0.010 + 0.05 * sstep(uA, D.uN, u);
      if (u > uE + 1e-6) return y;
      const y0 = D.skirt ? y : P.rr;                             // sin pollera, la chapa termina a la altura del eje: de ahí para abajo, goma
      return y0 + (yb - y0) * Math.pow(Math.max(0, uE - u) / (uE - D.uT), 0.6);
    };
    // flanco: panza suave y zócalo metido hacia adentro entre ejes (tuck)
    const tuck = (u) => D.tuck * sstep(P.uR + 0.38, P.uR + 0.85, u) * (1 - sstep(P.uF - 0.85, P.uF - 0.38, u));
    const wall = (u, y, q, l) => {
      const y1 = H(u, 1), e = clamp((y1 - y) / (y1 - 0.07), 0, 1);
      return [bx(u, 1), y, q * (W(u) + D.flank * Math.sin(Math.PI * e) - 0.035 * e * e * e - tuck(u) * sstep(0.25, 0.9, e) + (l || 0))];
    };
    const side = (u, k, q, l) => { const y1 = H(u, 1), y0 = Math.min(low(u), y1 - 0.012); return wall(u, y1 + (y0 - y1) * k, q, l); };
    const Ks = [0, 0.06, 0.16, 0.30, 0.45, 0.62, 0.78, 0.90, 1];
    const patch = (u0, u1, v0, v1, l, m, q, nu, nv) => b.grid(run(u0, u1, nu || 6, (u) => run(v0, v1, nv || 3, (v) => at(u, q * v, l))), m);
    const lin = (v, k) => (Array.isArray(v) ? v[0] + (v[1] - v[0]) * k : v);
    // boca en el flanco entre dos alturas, hundida y con labio
    const inlet = (u0, u1, yb, yt, q, lip) => {
      b.grid(run(0, 1, 16, (k) => run(0, 1, 10, (s) => wall(u0 + (u1 - u0) * k, lin(yb, k) + (lin(yt, k) - lin(yb, k)) * s, q, 0.007))), HOLE);
      const ring = run(0, 1, 7, (k) => wall(u0 + (u1 - u0) * k, lin(yt, k), q, 0.006)).concat(run(1, 0, 7, (k) => wall(u0 + (u1 - u0) * k, lin(yb, k), q, 0.006))); ring.push(ring[0]);
      b.line(ring, lip || 0.007, SAT);
    };
    const gap = (pts) => b.line(pts, 0.0036, HOLE);               // junta entre paneles
    for (const q of [-1, 1]) {
      b.grid(U.map((u) => Ks.map((k) => side(u, k, q))), LAC);
      // filos de luz: lomo de los guardabarros de punta a punta, canto de la cola y zócalo
      b.line(run(D.uT + 0.01, D.uN - 0.01, 44, (u) => at(u, q * (D.crest || D.sh - 0.02), 0.004)), 0.0075, NEON);
      b.line(run(0, 1, 5, (k) => { const p = side(D.uT, k, q, 0.003); return [p[0] - 0.004, p[1], p[2]]; }), 0.006, NEON);
      b.line(run(D.uT, uE, 12, (u) => side(u, 1, q, 0.004)), 0.006, NEON);      // la diagonal de atrás: deja la goma a la vista
      b.line(run(P.uR + (D.skirt ? 0.62 : 0.45), P.uF - 0.42, 8, (u) => wall(u, 0.112, q, 0.008)), 0.007, DIM);
      for (const [ua, ra] of arcs) if (ra) {
        const r0 = ua > 1 ? P.rf : P.rr;
        b.line(run(0.10, Math.PI - 0.10, 20, (a) => { const u = ua + (ra + 0.006) * Math.cos(a); return wall(u, Math.min(r0 + (ra + 0.006) * Math.sin(a), H(u, 1) - 0.004), q, 0.006); }), 0.007, NEON);
        const arc = (r, l) => run(0.02, Math.PI - 0.02, 18, (a) => wall(ua + r * Math.cos(a), Math.min(r0 + r * Math.sin(a), H(ua + r * Math.cos(a), 1) - 0.006), q, l));
        b.grid([arc(ra, 0.001), arc(ra, 0.001).map((p) => [p[0], p[1], p[2] - q * 0.26])], HOLE);      // la rueda queda adentro
        if (ua > 1) b.box(X(ua - 0.03), 0.18, q * 0.56, 0.62, 0.30, 0.012, HOLE); else b.box(X(ua + 0.03), 0.555, q * 0.54, 0.70, 0.41, 0.012, HOLE);
      }
      // zócalo y juntas de trompa, puerta y capó
      b.grid(run(P.uR + 0.44, P.uF - 0.40, 8, (u) => [wall(u, 0.115, q, 0.003), wall(u, 0.050, q, 0.022), [X(u), 0.046, q * 0.80]]), SAT);
      gap(run(0, 1, 8, (k) => side(uPd, k, q, 0.001))); gap(run(0, 1, 8, (k) => side(uPt, k, q, 0.001)));
      if (!D.open) gap(run(uPt, uPd, 8, (u) => wall(u, 0.20, q, 0.001)));
      for (const u of [uPd, uK]) {      // la parte que cae sobre el habitáculo es de `t`: desde adentro sería una varilla suelta
        const v0 = Math.min(0.97, Bw(u) / W(u) + 0.02), v1 = Math.min(0.98, 0.575 / W(u));
        gap(run(Math.max(v0, v1), 1, 12, (v) => at(u, q * v, 0.001))); if (v1 > v0) t.line(run(v0, v1, 5, (v) => at(u, q * v, 0.001)), 0.0036, HOLE);
      }
      b.box(X(uPt + 0.20), 0.56, wall(uPt + 0.20, 0.56, q, 0.004)[2], 0.12, 0.024, 0.010, HOLE);        // manija
    }
    // trompa: roma y redondeada hacia abajo; culata abierta; piso
    const face = (q, k, l) => { const p = at(D.uN, q), y0 = 0.100; return [p[0] + (0.042 * Math.sin(Math.PI * Math.min(1, k * 0.9 + 0.04)) - 0.03 * k * k) * (1 - Math.pow(Math.abs(q), 6)) + (l || 0), p[1] + (y0 - p[1]) * k, p[2]]; };
    // boca: hueco en la trompa de medio ancho w entre las fracciones k0 y k1 del alto; n travesaños
    const mouth = (w, k0, k1, n) => {
      const zs = run(-w, w, 12, (z) => z / W(D.uN));
      b.grid(run(k0, k1, 4, (k) => zs.map((q) => face(q, k, 0.005))), HOLE);
      for (let i = 1; i <= (n || 0); i++) b.line(zs.map((q) => face(q, k0 + (k1 - k0) * i / (n + 1), 0.010)), 0.006, SAT);
    };
    // labio: sigue la planta de la trompa, apenas más afuera
    const lipO = run(0, 1, 14, (q) => { const p = at(D.uN, q); return [p[0] - xr + 0.075 - 0.02 * q * q, Math.min(1.0, p[2] * 1.05)]; }).concat([[P.uF + 0.44, 0.985], [P.uF + 0.36, 0.995], [P.uF + 0.36, 0]]);
    b.grid([0, 0.12, 0.28, 0.46, 0.64, 0.82, 1].map((k) => Q.map((q) => face(warp(D.uN, q), k))), LAC);
    b.line(run(-1, 1, 32, (q) => at(D.uN, q, 0.003)), 0.0075, NEON);      // filo de la trompa
    // cola (vista en fotos: C9, 962, XJR-9, 787B, 905, R90CK, TS010): dos gajos cortos de carrocería, uno sobre cada goma, y entre ellos el
    // hueco abierto con la caja, la suspensión y los escapes. hueco = medio ancho del hueco; tapa = cuánto baja la chapa del medio
    const HW = W(D.uT), hu = D.hueco || 0.50, lid = D.tapa || 0.028, cr = 0.055, xt = (z) => X(D.uT) + bowT * Math.pow(z / HW, 2), yT = (z) => H(D.uT, Math.min(1, z / HW)), yh = yT(hu - cr) - lid;
    {
      const arc = (z0, y0, a0, a1) => run(a0, a1, D.lin ? 1 : 6, (a) => [y0 + cr * Math.sin(a), z0 + cr * Math.cos(a)]);
      const half = [[yb, HW * 0.975]].concat(arc(hu + cr, yb + cr, -Math.PI / 2, -Math.PI), arc(hu - cr, yh - cr, 0, Math.PI / 2), run(hu - cr - 0.01, 0, 6, (z) => [yT(z) - lid, z]));
      b.line(half.concat(half.slice(0, -1).reverse().map((p) => [p[0], -p[1]])).map(([y, z]) => [xt(z) - 0.006, y, z]), 0.0055, NEON);
      b.grid(run(-hu, hu, 14, (z) => [0, 1].map((k) => [xt(z), yT(Math.abs(z)) - lid * k, z])), LAC);
      for (const q of [-1, 1]) {
        b.grid(run(0, 1, 14, (s) => { const z = hu + (HW * 0.998 - hu) * s * s, d = z - hu, lo = yb + (d < cr ? cr - (D.lin ? d : Math.sqrt(cr * cr - (cr - d) * (cr - d))) : 0); return run(0, 1, 5, (k) => [xt(z) - 0.001, yT(z) + (lo - yT(z)) * k, q * z]); }), LAC);
        b.grid([0, 0.30].map((d) => [yT(hu) - 0.01, yb + cr * 0.5].map((y) => [xt(hu) + d, y, q * (hu + 0.004)])), HOLE);
        b.grid(run(hu, HW * 0.985, 4, (z) => [[xt(z) + 0.004, yb, q * z], [X(uE + 0.03), Math.min(0.40, yb), q * z]]), HOLE);
      }
      b.box(X(P.uR + 0.20), 0.04 + (C(P.uR + 0.2) - 0.04) / 2, 0, 0.012, C(P.uR + 0.2) - 0.08, 1.08, HOLE);      // fondo del hueco
    }
    b.line(Q.map((q) => { const p = at(D.uT, q, -0.006); return [p[0] - 0.004, p[1], p[2]]; }), 0.0085, NEON);
    b.box(X((P.uF + P.uR) / 2 + 0.2), 0.050, 0, P.uF - P.uR + 0.4, 0.016, 1.12, SAT); b.box(X((P.uF + P.uR) / 2 + 0.03), 0.050, 0, P.uF - P.uR - 0.70, 0.016, 1.62, SAT);
    for (const q of [-1, 1]) b.box(X(P.uF - 0.45), 0.24, q * 0.70, 0.012, 0.40, 0.36, HOLE);      // mamparo: desde la butaca no se ve el asfalto por los pasarruedas
    {
      // difusor: dos túneles, uno a cada lado de la caja y siempre entre las gomas (que se ven enteras por debajo de los gajos)
      const uD = P.uR - 0.56, us2 = run(P.uR + 0.12, uD, 12, (u) => u), z0 = 0.165, z1 = 0.95 * P.zr - P.wr / 2 - 0.005;
      const tun = (u) => { const y = 0.060 + 0.235 * Math.pow(clamp((P.uR + 0.12 - u) / (P.uR + 0.12 - uD), 0, 1), 1.4), r = Math.min(0.055, (y - 0.052) * 0.8), n = D.lin ? 1 : 5; return [[0.050, z0]].concat(run(Math.PI, Math.PI / 2, n, (a) => [y - r + r * Math.sin(a), z0 + r + r * Math.cos(a)]), run(Math.PI / 2, 0, n, (a) => [y - r + r * Math.sin(a), z1 - r + r * Math.cos(a)]), [[0.050, z1]]); };
      const box = [[0.15, 0.170, 0.16, 0.50], [-0.18, 0.150, 0.18, 0.46], [-0.42, 0.105, 0.21, 0.40], [-0.50, 0.075, 0.23, 0.37]].map(([u, w, a, z]) => sec(X(P.uR + u), w, a, z, 0.8, 0.3));
      b.loft(box, SAT); b.edge(box, 3, 0.003, DIM); b.edge(box, 4, 0.003, DIM);      // caja
      b.box(X(P.uR - 0.505), 0.300, 0, 0.012, 0.075, 0.040, M.rain);                 // luz de lluvia: siempre prendida, no cambia al frenar
      for (const q of [-1, 1]) {
        b.grid(us2.map((u) => tun(u).map(([y, z]) => [X(u), y, q * z])), LAC); b.line(tun(uD).map(([y, z]) => [X(uD) - 0.004, y, q * z]), 0.0045, [0.02, 0.26, 0, 0]);
        const zu = P.zr - P.wr / 2 - 0.02, V = [[-0.20, 0.45, 0.13, 0.00, 0.54, zu], [-0.20, 0.45, 0.13, -0.02, 0.36, zu], [-0.30, 0.25, 0.10, -0.02, 0.24, zu], [0.12, 0.25, 0.15, 0.00, 0.24, zu]];      // trapecios
        for (const [u, y, z, u2, y2, z2] of V) { const a = [X(P.uR + u), y, q * z], c = [X(P.uR + u2), y2, q * z2]; b.rod(a, c, 0.012, SAT, 8); b.line([a, c].map((p) => [p[0] - 0.012, p[1], p[2]]), 0.0025, DIM); }
        b.rod([X(P.uR), 0.35, q * 0.14], [X(P.uR), 0.35, q * zu], 0.026, SAT, 10);
      }
    }
    // luces: figuras de línea, no focos. TL = posición (se aviva al frenar), BR = se llena solo al frenar. Todo sobre la cara de la cola
    const TL = M.tail, BR = M.brake;
    const luz = (pts, r, m, dx) => { for (const q of [-1, 1]) b.line(pts.map(([y, z]) => [xt(z) - 0.008 - (dx || 0), y, q * z]), r, m); };
    // lente: hueco oscuro de medio alto h y medio ancho w con esquinas r, contorno encendido y relleno que aparece al frenar (n franjas)
    const lente = (y, z, h, w, r, n) => {
      const ring = (g) => { const o = [], a = Math.max(0.001, r - g), hh = h - g - a, ww = w - g - a; for (const [sy, sz, t] of [[1, 1, 0], [1, -1, 1], [-1, -1, 2], [-1, 1, 3]]) for (let i = 0; i <= 5; i++) { const s = (t + i / 5) * Math.PI / 2; o.push([y + sy * hh + a * Math.sin(s), z + sz * ww + a * Math.cos(s)]); } o.push(o[0]); return o; };
      const fan = (g, dx, m) => { const R = ring(g); for (const q of [-1, 1]) b.grid([0, 0.5, 1].map((k) => R.map((p) => { const zz = z + (p[1] - z) * k; return [xt(zz) - dx, y + (p[0] - y) * k, q * zz]; })), m, null, () => [-1, 0, 0]); };
      fan(-0.010, 0.003, HOLE); luz(ring(0), 0.0042, TL);
      if (!n) fan(0.013, 0.006, BR); else for (let i = 0; i < n; i++) luz([[y + h * ((2 * i + 1) / n - 1) * 0.86, z - w + 0.018], [y + h * ((2 * i + 1) / n - 1) * 0.86, z + w - 0.018]], Math.min(0.011, h / n * 0.42), BR);
    };

    // plancha horizontal por medio contorno [u, z]
    const plan = (h, y, th, m) => {
      const p = h.concat(h.slice().reverse().map((k) => [k[0], -k[1]])), s = new THREE.Shape(p.map((k) => new THREE.Vector2(X(k[0]), -k[1])));
      const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); b.add(g, m);
    };
    // deriva: polígono [u, y] parado en z, con las esquinas redondeadas (r) y el contorno encendido
    const deriva = (pts, z, r, th, m, w) => {
      const o = [], n = pts.length, h = (th || 0.018) / 2;
      pts.forEach((p, i) => {
        const a = pts[(i + n - 1) % n], c = pts[(i + 1) % n], la = Math.hypot(a[0] - p[0], a[1] - p[1]), lc = Math.hypot(c[0] - p[0], c[1] - p[1]), ka = Math.min(r, la * 0.48) / la, kc = Math.min(r, lc * 0.48) / lc;
        for (let j = 0; j <= 5; j++) { const s = j / 5, A = (1 - s) * (1 - s), B2 = s * s, K = A * ka + B2 * kc; o.push([X(p[0] * (1 - K) + a[0] * A * ka + c[0] * B2 * kc), p[1] * (1 - K) + a[1] * A * ka + c[1] * B2 * kc]); }
      });
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(o.map((p) => new THREE.Vector2(p[0], p[1]))), { depth: h * 2, bevelEnabled: false }); g.translate(0, 0, z - h); b.add(g, LAC);
      for (const e of h > 0.02 ? [-h, h] : [Math.sign(z) * h]) b.line(o.concat([o[0]]).map((p) => [p[0], p[1], z + e]), w || 0.0085, m || NEON);
    };
    const foil = (u, y, half, ch, tilt, th, m) => {
      const xe = X(u - ch / 2 * Math.cos(tilt)) - 0.004, ye = y + ch / 2 * Math.sin(tilt) + 0.004;
      b.line([[xe, ye, -half], [xe, ye, half]], 0.008, m ? DIM : NEON);
      const n = 9, up = [], dn = [];
      for (let i = 0; i <= n; i++) {
        const s = (1 - Math.cos(Math.PI * i / n)) / 2, tk = th * (1.48 * Math.sqrt(s) - 0.63 * s - 1.76 * s * s + 1.42 * s * s * s - 0.51 * s * s * s * s), cam = -0.10 * ch * 4 * s * (1 - s);
        up.push([s, cam + tk * ch * 5]); dn.push([s, cam - tk * ch * 5]);
      }
      const P = up.concat(dn.reverse()).map(([s, e]) => { const x = ch / 2 - s * ch; return [X(u + x * Math.cos(tilt) + e * Math.sin(tilt)), y - x * Math.sin(tilt) + e * Math.cos(tilt)]; });
      b.grid(P.map((p) => [-1, -0.33, 0.33, 1].map((k) => [p[0], p[1], k * half])), m || LAC);
    };
    // óptica: hueco oscuro al ras con el borde redondeado y los faros adentro
    // n = forma del hueco: 1 elipse, 0,55 almohadilla, 0,2 casi cuadrado
    const optic = (u0, u1, v0, v1, q, lamps, sq) => {
      const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, el = (a, k) => { const c = Math.cos(a), s = Math.sin(a), n = sq || 0.55; return at(um + (u1 - u0) / 2 * k * Math.sign(c) * Math.pow(Math.abs(c), n), q * (vm + (v1 - v0) / 2 * k * Math.sign(s) * Math.pow(Math.abs(s), n)), 0.006); };
      t.grid(run(0, 1, 7, (k) => run(0, TAU, 32, (a) => el(a, k))), HOLE); t.line(run(0, TAU, 28, (a) => el(a, 1)), 0.006, SAT);      // en t: desde la butaca se vería el dorso como una mancha en el guardabarros
      for (const [u, v, r] of lamps) {
        const p = at(u, q * v, 0), p2 = at(u - 0.05, q * v, 0), fi = Math.atan2(p2[1] - p[1], p[0] - p2[0]), tl = Math.PI / 2 - fi - 0.06, x = p[0] + 0.006, y = p[1] + 0.008 + r * 0.03;      // casi al ras: que desde la butaca no asome el dorso
        const disc = (rr, dx, m) => t.grid([0, 1].map((k) => run(0, TAU, 18, (a) => [x + dx - Math.sin(a) * rr * k * Math.sin(tl), y + Math.sin(a) * rr * k * Math.cos(tl), p[2] + Math.cos(a) * rr * k])), m);
        disc(r, 0.004, M.bowl); disc(r * 0.46, 0.012, M.lamp);
      }
    };
    const louvre = (u0, u1, v0, v1, n, q) => {
      patch(u0, u1, v0, v1, 0.0045, HOLE, q, 10, 9);
      const st = (u1 - u0) / n;
      for (let i = 0; i < n; i++) b.grid([run(v0, v1, 6, (v) => at(u0 + st * (i + 0.95), q * v, 0.005)), run(v0, v1, 6, (v) => at(u0 + st * (i + 0.30), q * v, 0.018))], LAC);
    };
    // toma NACA sobre el lomo: se abre hacia atrás
    const naca = (u0, u1, v, w, q) => b.grid(run(0, 1, 8, (k) => { const h = w * (0.10 + 0.90 * Math.pow(k, 0.7)); return [-1, 0, 1].map((s) => at(u0 + (u1 - u0) * k, q * (v + s * h), 0.004)); }), HOLE);
    const pipe = (x, y, z, r, len, up) => { b.rod([X(x), y, z], [X(x - len), y + (up || 0), z], r, SAT, 14); b.rod([X(x - len + 0.01), y + (up || 0), z], [X(x - len - 0.004), y + (up || 0) * 1.03, z], r * 0.80, HOLE, 14); b.line(run(0, TAU, 16, (a) => [X(x - len) - 0.012, y + (up || 0) + r * 0.94 * Math.sin(a), z + r * 0.94 * Math.cos(a)]), 0.0032, [0.02, 0.24, 0, 0]); };
    // --- bañera ---
    const uP = P.uF + 0.16, ub = (uK + uP) / 2;      // uP = pedales: entre las ruedas de adelante
    b.box(X(ub), 0.12, 0, uP - uK, 0.02, 1.04, M.matte); b.box(X(uP), 0.24, 0, 0.012, 0.26, 1.10, HOLE);
    b.box(X(uK), 0.40, 0, 0.012, 0.52, 1.03, M.matte);      // las paredes y el torpedo son del habitáculo: ver buildCabin

    const mirror = (u, y, z, foot) => { for (const q of [-1, 1]) {
      t.ball(X(u), y, q * z, 0.055, 0.045, 0.085, LAC, 12, 8); t.box(X(u - 0.052), y, q * z, 0.006, 0.066, 0.13, GLASS); t.rod([X(u), y - 0.02, q * (z - 0.03)], [X(foot[0]), foot[1], q * foot[2]], 0.010, SAT, 6);
    } };
    if (!D.open) {
      // --- burbuja: vidrio envolvente, techo de chapa redondeado ---
      const u0 = D.T[0][0], u1 = D.T[D.T.length - 1][0], pw = D.pw || [0.82, 0.72], K = bubble(D, cx), dome = (u, a, o) => { const p = K.dome(u, a, o); p[0] += xr; return p; };
      const AN = run(0, Math.PI, 26, (a) => a), dn = (us2, o) => { const f = (u, a) => dome(clamp(u, u0, u1), clamp(a, 0.002, Math.PI - 0.002), o); return (j, i) => { const u = us2[j], a = AN[i], p = f(u + 0.01, a), q = f(u - 0.01, a), r = f(u, a + 0.02), s = f(u, a - 0.02), x = p[0] - q[0], y = p[1] - q[1], z = p[2] - q[2], A = r[0] - s[0], B2 = r[1] - s[1], Z = r[2] - s[2], n = [y * Z - z * B2, z * A - x * Z, x * B2 - y * A], l = Math.hypot(...n) || 1; return n.map((v) => v / l); }; };
      const uB = Math.max(u0, 0.98 + cx), g = run(uB, u1, 22, (u) => u), r = run(u0, uB, 12, (u) => u), ks = run(0, 1, 8, (k) => k);
      t.grid(g.map((u) => AN.map((a) => dome(u, a, 0))), GLASS, null, dn(g, 0));
      t.grid(r.map((u) => AN.map((a) => dome(u, a, 0.006))), LAC, null, dn(r, 0.006));
      const TA = run(RA, Math.PI - RA, 14, (a) => a); t.grid(ks.map((k) => TA.map((a) => dome(uB - 0.01 + (K.roof(a) - uB + 0.01) * k, a, 0.006))), LAC);
      for (const q of [-1, 1]) {
        const e = (a) => (q > 0 ? a : Math.PI - a);
        // contorno de la burbuja: apoyo en la carrocería, canto del techo y parante
        const foot = (u) => {
          let lo = 0.01, hi = Math.PI / 2 - 0.001;                 // donde el vidrio sale de la chapa
          for (let i = 0; i < 18; i++) { const a = (lo + hi) / 2, p = dome(u, a, 0); if (p[1] > H(u, p[2] / W(u)) + 0.001) hi = a; else lo = a; }
          const p = dome(u, e(hi), 0.006); aF = hi; return [p[0], p[1] + 0.003, p[2]];
        };
        let aF = 0;
        let uz = u1; for (let i = 0; i < 80 && T(uz) < H(uz, 0) + 0.004; i++) uz -= 0.003;      // el pie, en el centro: ahí se cierra el contorno
        t.line(run(0, 1, 44, (k) => foot(u0 + 0.12 + (uz - u0 - 0.12) * (1 - (1 - k) * (1 - k)))), 0.0065, NEON);
        if (q > 0) { foot(uz); t.line(run(aF, Math.PI - aF, 10, (a) => { const p = dome(uz, a, 0.006); return [p[0], p[1] + 0.003, p[2]]; }), 0.0065, NEON); }
        t.line(run(Math.max(u0 + 0.40, 0.45 + cx), K.tip, 12, (u) => dome(u, e(RA), 0.009)), 0.0065, NEON);
        for (const [o, r0, m] of [[0.002, 0.013, LAC], [0.012, 0.0055, NEON]]) t.line(run(0, 1, 9, (k) => { const p = K.post(k, q, o); return [X(p[0]), p[1], p[2]]; }), r0, m);      // montante
        t.line(run(0.06, RA, 7, (a) => dome(1.42 + cx, e(a), 0.002)), 0.006, HOLE); t.line(run(uB, K.base - 0.03, 8, (u) => dome(u, e(0.30), 0.002)), 0.0045, HOLE);
      }
      t.line(TA.map((a) => dome(K.roof(a), a, 0.009)), 0.0065, NEON);        // borde de adelante del techo
      t.line(run(0, 1, 9, (k) => dome(u1 - 0.06 - 0.42 * k, Math.PI / 2 - 0.10 - side0 * 0.25 * k, 0.012)), 0.0055, SAT);      // limpiaparabrisas
      t.rod(dome(1.10 + cx, Math.PI / 2, 0), [X(1.04 + cx), T(1.10 + cx) + 0.15, 0], 0.0045, SAT, 4);
      mirror(2.22 + cx, H(2.24 + cx, 0.70) + 0.10, 0.72, [2.28 + cx, H(2.28 + cx, 0.64), 0.63]);      // sobre el arranque del guardabarros, a la altura del parabrisas
    } else {
      // abierto: parabrisas bajo envolvente, arco y carenado detrás del piloto
      const zs = side0 * SEAT, A = (u) => X(u + cx), scr = run(-0.56, 0.56, 18, (z) => [A(2.36 - 1.35 * z * z), 0.765 - 0.10 * z * z, z]);
      t.grid([scr, run(-0.56, 0.56, 18, (z) => { const u = 2.74 + cx - 1.35 * z * z; return [X(u), H(u, Math.abs(z) / W(u)) - 0.004, z]; })], GLASS); t.line(scr, 0.0065, NEON);      // desde adentro no se dibuja: taparía la pista
      t.line(run(0, Math.PI, 14, (a) => [A(1.03), 0.60 + 0.46 * Math.pow(Math.sin(a), 0.6), zs + 0.235 * Math.cos(a)]), 0.022, SAT); t.rod([A(1.03), 1.03, zs], [A(0.50), 0.70, zs], 0.016, SAT, 8);
      const fair = [sec(A(1.12), 0.190, 0.60, 0.900, 0.70, 0.40, zs), sec(A(0.75), 0.185, 0.60, 0.905, 0.62, 0.45, zs), sec(A(0.20), 0.130, 0.60, 0.830, 0.55, 0.5, zs), sec(X(0.02), 0.050, 0.60, 0.712, 0.5, 0.5, zs)];
      t.loft(fair, LAC); t.edge(fair, 3, 0.0065, NEON); t.edge(fair, 4, 0.0065, NEON);
      const hx = X(1.45 + P.seat[0]), hy = 0.80 + P.seat[1];
      t.ball(hx, hy, zs, 0.150, 0.138, 0.128, LAC, 18, 14); t.line(run(-1.25, 1.25, 12, (a) => [hx + 0.152 * Math.cos(a), hy + 0.058, zs + 0.122 * Math.sin(a)]), 0.006, NEON); t.grid(run(-0.30, 0.42, 4, (h) => run(-1.15, 1.15, 12, (a) => [hx + 0.154 * Math.cos(a) * Math.cos(h * 0.9), hy + 0.142 * Math.sin(h * 0.9), zs + 0.132 * Math.sin(a) * Math.cos(h * 0.9)])), M.smoke);
      t.box(A(1.30), 0.60, zs, 0.34, 0.26, 0.42, M.matte);
      t.grid(run(1.0, 2.26, 6, (u) => [0.015, 0.27, 0.53].map((z) => [A(u), H(u + cx, 0.5) + 0.004, -side0 * z])), SAT);        // tapa de la plaza vacía
      mirror(2.30 + cx, 0.82, 0.68, [2.34 + cx, H(2.34 + cx, 0.64), 0.63]);
    }

    // --- lo propio de cada uno ---
    if (id === 'larga') {
      plan(lipO, 0.064, 0.014, SAT); mouth(0.46, 0.30, 0.78);
      for (const q of [-1, 1]) {
        optic(fr(3.74), fr(4.08), 0.58, 0.87, q, [[fr(3.92), 0.655, 0.066], [fr(3.88), 0.785, 0.066]], 1);
        inlet(1.04, 1.72, [0.36, 0.44], [0.58, 0.53], q); naca(fr(3.38), fr(3.68), 0.34, 0.085, q); louvre(fr(3.06), fr(3.42), 0.66, 0.84, 6, q);
        // pollera: tapa la rueda de atrás; dos tomas NACA y los tornillos
        gap(run(0.04, Math.PI - 0.04, 20, (a) => wall(P.uR + 0.41 * Math.cos(a), 0.17 + 0.45 * Math.sin(a), q, 0.001))); gap(run(-1, 1, 8, (k) => wall(P.uR + 0.41 * k, 0.17, q, 0.001)));
        for (const [u, y] of [[-0.33, 0.27], [0.33, 0.27], [0, 0.56]]) b.rod(wall(P.uR + u, y, q, 0), wall(P.uR + u, y, q, 0.006), 0.016, SAT, 10);
        for (const y of [0.29, 0.41]) b.grid(run(0, 1, 8, (k) => [-1, 0, 1].map((s) => wall(P.uR + 0.14 - 0.26 * k, y + s * 0.036 * (0.10 + 0.90 * Math.pow(k, 0.7)), q, 0.005))), HOLE);
        b.line(run(0.10, Math.PI - 0.10, 20, (a) => wall(P.uR + 0.40 * Math.cos(a), 0.17 + 0.44 * Math.sin(a), q, 0.006)), 0.006, DIM);
        deriva([[0.00, 0.74], [-0.50, 0.905], [-1.04, 0.905], [-1.04, 0.62], [-0.72, 0.52]], q * 0.900, 0.07);      // prolonga el guardabarros
      }
      foil(-0.90, 0.872, 0.892, 0.30, 0.05, 0.030);      // lámina baja en la punta, entre las prolongaciones, bajo el techo
      lente(0.585, 0.705, 0.030, 0.085, 0.012); lente(0.585, 0.565, 0.030, 0.030, 0.030); pipe(-0.40, 0.50, 0.17, 0.062, 0.18); pipe(-0.40, 0.50, -0.17, 0.062, 0.18);      // barra y redondo
      for (const q of [-1, 1]) for (let i = 0; i < 2; i++) louvre(-0.74, -0.38, 0.16 + 0.24 * i, 0.36 + 0.24 * i, 5, q);
    } else if (id === 'carga') {
      plan(lipO, 0.060, 0.014, SAT); mouth(0.44, 0.30, 0.80, 1);
      for (const q of [-1, 1]) {
        optic(fr(3.72), fr(4.02), 0.60, 0.88, q, [[fr(3.88), 0.675, 0.062], [fr(3.84), 0.800, 0.062]]);
        inlet(0.96, 1.48, [0.20, 0.24], [0.62, 0.56], q, 0.010); for (let i = 0; i < 3; i++) b.box(X(1.22), 0.30 + i * 0.11, wall(1.22, 0.30 + i * 0.11, q, 0.006)[2], 0.50, 0.012, 0.012, SAT);
        louvre(ra(0.02), ra(0.58), 0.60, 0.82, 6, q); louvre(fr(3.02), fr(3.42), 0.62, 0.82, 5, q);
        deriva([[0.02, 0.62], [0.16, 0.92], [-0.02, 1.19], [-0.62, 1.19], [-0.72, 0.98], [-0.66, 0.60], [-0.34, 0.47]], q * 0.945, 0.17);      // tapas redondeadas enormes
      }
      foil(-0.44, 1.095, 0.935, 0.38, 0.14, 0.036); foil(-0.66, 0.76, 0.935, 0.13, 0.10, 0.030, SAT);      // sobre el techo
      lente(0.560, 0.790, 0.032, 0.046, 0.014); lente(0.560, 0.690, 0.032, 0.046, 0.014); pipe(-0.02, 0.44, 0.27, 0.058, 0.10); pipe(-0.02, 0.44, -0.27, 0.058, 0.10);      // dos celdas pegadas
    } else if (id === 'cuna') {
      plan(lipO, 0.060, 0.014, SAT); mouth(0.60, 0.34, 0.80);
      for (const q of [-1, 1]) {
        optic(fr(3.96), fr(4.18), 0.56, 0.92, q, [[fr(4.08), 0.645, 0.050], [fr(4.08), 0.740, 0.050], [fr(4.08), 0.835, 0.050]], 0.25);      // tres en línea, en una caja recta
        naca(fr(3.44), fr(3.82), 0.26, 0.10, q); inlet(0.90, 1.66, [0.28, 0.46], [0.62, 0.56], q); naca(ra(0.05), ra(0.46), 0.72, 0.075, q);
        louvre(fr(3.00), fr(3.44), 0.62, 0.86, 7, q); louvre(-0.46, -0.02, 0.14, 0.44, 5, q);
        deriva([[0.06, 0.79], [-0.30, 0.895], [-0.70, 0.905], [-0.70, 0.60], [-0.52, 0.52]], q * 0.955, 0.035);
      }
      foil(-0.53, 0.880, 0.948, 0.32, 0.05, 0.034);      // enrasada: un solo bloque con la cola, una ranura abajo
      for (const y of [0.690, 0.632]) luz([[y, 0.50], [y, 0.90]], 0.0046, TL); luz([[0.661, 0.51], [0.661, 0.89]], 0.013, BR);      // dos trazos largos; al frenar se llena el espacio entre ellos
      pipe(-0.10, 0.44, side0 * 0.30, 0.058, 0.16);
    } else if (id === 'barqueta') {
      plan(lipO, 0.060, 0.014, SAT); mouth(0.38, 0.26, 0.76);
      for (const q of [-1, 1]) {
        optic(fr(3.72), fr(4.03), 0.60, 0.87, q, [[fr(3.87), 0.735, 0.088]]);
        inlet(0.98, 1.56, [0.30, 0.36], [0.60, 0.54], q); naca(fr(3.40), fr(3.68), 0.32, 0.08, q); louvre(ra(0.05), ra(0.58), 0.62, 0.84, 6, q); louvre(fr(3.02), fr(3.36), 0.64, 0.84, 5, q);
        deriva([[-0.30, 0.89], [-0.30, 1.075], [-0.70, 1.075], [-0.70, 0.89]], q * 0.810, 0.03);
        // soporte central reticulado: dos cerchas que salen de la caja
        const z = q * 0.10, A = [0.16, 0.70], B2 = [-0.02, 0.60], E2 = [-0.40, 0.985], G = [-0.58, 0.985], m1 = [(A[0] + E2[0]) / 2, (A[1] + E2[1]) / 2], m2 = [(B2[0] + G[0]) / 2, (B2[1] + G[1]) / 2];
        for (const [p, s] of [[A, E2], [B2, G], [B2, m1], [m1, m2], [m2, E2]]) { b.rod([X(p[0]), p[1], z], [X(s[0]), s[1], z], 0.011, SAT, 8); b.line([[X(p[0]), p[1], z + q * 0.011], [X(s[0]), s[1], z + q * 0.011]], 0.004, NEON); }
        if (q > 0) for (const p of [m1, m2]) b.rod([X(p[0]), p[1], -z], [X(p[0]), p[1], z], 0.009, SAT, 8);
      }
      foil(-0.50, 1.000, 0.805, 0.36, 0.10, 0.032);      // suelta, lejos de la cola
      for (const z of [0.650, 0.730, 0.810]) lente(0.555, z, 0.027, 0.027, 0.027);      // tres redondos chicos
      pipe(-0.02, 0.42, 0.26, 0.045, 0.12); pipe(-0.02, 0.42, 0.37, 0.045, 0.12);
    } else if (id === 'guadana') {
      plan(lipO, 0.060, 0.014, SAT); mouth(0.56, 0.16, 0.80, 1);      // boca ancha con travesaño
      for (const q of [-1, 1]) {
        optic(fr(3.76), fr(4.12), 0.56, 0.86, q, [[fr(3.96), 0.640, 0.072], [fr(3.91), 0.775, 0.072]]);
        inlet(0.96, 1.56, [0.34, 0.42], [0.62, 0.58], q, 0.009); louvre(fr(3.04), fr(3.44), 0.64, 0.86, 6, q); naca(ra(-0.02), ra(0.46), 0.60, 0.10, q);
        deriva([[0.10, 0.77], [-0.30, 1.085], [-0.60, 1.085], [-0.50, 1.00], [-0.10, 0.66]], q * 0.230, 0.03, 0.022, NEON, 0.006);      // dos pilones que se echan hacia atrás
        deriva([[-0.24, 1.00], [-0.24, 1.17], [-0.78, 1.215], [-0.78, 1.00]], q * 0.935, 0.03);
      }
      foil(-0.44, 1.085, 0.926, 0.31, 0.05, 0.034); foil(-0.685, 1.135, 0.926, 0.16, 0.42, 0.030);      // alta, de doble elemento
      lente(0.530, 0.755, 0.064, 0.064, 0.064); luz(run(0, TAU, 20, (a) => [0.530 + 0.030 * Math.sin(a), 0.755 + 0.030 * Math.cos(a)]), 0.0040, TL, 0.006); pipe(-0.10, 0.47, 0.20, 0.056, 0.12); pipe(-0.10, 0.47, -0.20, 0.056, 0.12);      // un redondo solo, grande, con otro adentro
    } else if (id === 'verdugo') {
      plan(lipO.map((p) => [p[0] > 3.9 ? p[0] + 0.05 : p[0], p[1]]), 0.052, 0.016, SAT); mouth(0.40, 0.20, 0.80);
      for (const q of [-1, 1]) {
        optic(fr(3.66), fr(4.20), 0.76, 0.91, q, [[fr(4.06), 0.835, 0.046], [fr(3.86), 0.835, 0.046]]);      // uno detrás del otro, en una canaleta
        inlet(0.82, 1.38, [0.16, 0.20], [0.58, 0.44], q, 0.010); inlet(2.36, 2.70, [0.24, 0.16], [0.46, 0.56], q, 0.006); louvre(fr(3.04), fr(3.52), 0.70, 0.90, 7, q); louvre(ra(0.06), ra(0.58), 0.66, 0.90, 6, q);
        deriva([[0.12, 0.64], [0.02, 1.15], [-0.82, 1.15], [-0.82, 0.38], [-0.40, 0.34]], q * 0.975, 0.05);      // tapas gigantes: dos planos entre ellas
      }
      foil(-0.58, 1.085, 0.966, 0.42, 0.13, 0.038); foil(-0.44, 0.665, 0.966, 0.40, 0.08, 0.034);      // biplano
      // toma de aire chica en el techo
      t.loft([sec(X(1.92), 0.095, 0.98, 1.110, 0.80, 0.4), sec(X(1.60), 0.105, 0.93, 1.112, 0.70, 0.4), sec(X(0.85), 0.080, 0.76, 0.985, 0.55, 0.45), sec(X(0.05), 0.030, 0.62, 0.715, 0.5, 0.5)], LAC); t.box(X(1.924), 1.055, 0, 0.008, 0.078, 0.150, HOLE);
      // nada en los gajos: dos barras finas colgadas adentro del hueco, y la marca en la punta de cada gajo
      luz([[0.520, 0.21], [0.520, 0.50]], 0.0048, TL, -0.05); luz([[0.496, 0.22], [0.496, 0.49]], 0.012, BR, -0.05); luz([[0.400, 0.93], [0.400, 0.875], [0.455, 0.93], [0.400, 0.93]], 0.0038, TL);
      pipe(-0.02, 0.45, 0.10, 0.045, 0.12); pipe(-0.02, 0.45, -0.10, 0.045, 0.12);
    } else if (id === 'sable') {
      plan(lipO.map((p) => [p[0] > P.uF + 0.5 ? p[0] + 0.07 : p[0], p[1]]), 0.048, 0.012, SAT); mouth(0.22, 0.30, 0.86);
      b.line(run(-0.80, 0.80, 16, (z) => { const p = at(D.uN, z / W(D.uN)); return [p[0] + 0.142, 0.062, z]; }), 0.005, NEON);      // canto de la pala
      for (const q of [-1, 1]) {
        optic(3.52, 3.98, 0.795, 0.925, q, [[3.90, 0.860, 0.034], [3.79, 0.860, 0.034], [3.68, 0.860, 0.034]]);      // tres chicos en fila india
        inlet(1.04, 2.02, [0.38, 0.44], [0.46, 0.475], q, 0.005);      // tajo fino a lo largo de la puerta
        louvre(2.94, 3.32, 0.70, 0.82, 9, q); louvre(ra(0.08), ra(0.50), 0.70, 0.84, 6, q);
        deriva([[0.12, 0.78], [-0.30, 1.045], [-0.42, 1.045], [-0.04, 0.70]], q * 0.60, 0.015, 0.014, NEON, 0.0045);      // dos puntales finos
        deriva([[-0.36, 1.075], [-0.67, 1.085], [-0.67, 0.80], [-0.55, 0.80]], q * 0.905, 0.03);      // las tapas cuelgan
      }
      foil(-0.52, 1.055, 0.900, 0.27, 0.06, 0.024);
      // adentro del hueco: dos cuadrados junto a la caja y el tercer freno arriba, al medio
      lente(0.470, 0.300, 0.030, 0.062, 0.008); luz([[0.600, 0], [0.600, 0.055]], 0.013, BR); luz([[0.622, 0], [0.622, 0.062]], 0.0036, TL);
      pipe(-0.06, 0.42, 0.44, 0.070, 0.16);      // un escape solo, gordo, a un costado
      t.loft([sec(X(1.95), 0.070, 0.97, 1.080, 0.8, 0.4, -0.22), sec(X(1.60), 0.075, 0.92, 1.070, 0.7, 0.4, -0.22), sec(X(1.00), 0.040, 0.80, 0.930, 0.6, 0.45, -0.18)], LAC); t.box(X(1.954), 1.040, -0.22, 0.008, 0.055, 0.11, HOLE);
    } else if (id === 'nacht') {
      plan(lipO, 0.058, 0.018, SAT); mouth(0.76, 0.34, 0.66);      // ranura de lado a lado
      for (const q of [-1, 1]) {
        optic(3.80, 4.01, 0.46, 0.93, q, [[3.92, 0.560, 0.044], [3.92, 0.690, 0.044], [3.92, 0.820, 0.044]], 0.25);
        for (const u of [2.30, 2.42, 2.54]) inlet(u, u + 0.055, 0.20, 0.52, q, 0.005);      // agallas detrás de la rueda
        inlet(0.92, 1.62, [0.47, 0.52], [0.655, 0.645], q, 0.008); louvre(fr(3.00), fr(3.42), 0.56, 0.88, 5, q); louvre(-0.24, 0.10, 0.12, 0.44, 5, q); louvre(ra(0.00), ra(0.50), 0.62, 0.86, 5, q);
        deriva([[-0.02, 0.77], [-0.24, 1.020], [-0.76, 1.020], [-0.76, 0.42], [-0.58, 0.34], [-0.40, 0.40]], q * 0.955, 0.05);
      }
      foil(-0.56, 0.985, 0.948, 0.34, 0.09, 0.036); foil(-0.52, 0.855, 0.948, 0.40, 0.05, 0.034);      // doble piso, cerrado y bajo
      luz([[0.625, 0.50], [0.625, 0.885], [0.600, 0.920], [0.500, 0.925]], 0.0050, TL); luz([[0.595, 0.51], [0.595, 0.875]], 0.012, BR);      // un trazo que cruza el gajo y dobla hacia abajo en la esquina
      pipe(-0.10, 0.42, 0.22, 0.066, 0.14); pipe(-0.10, 0.42, -0.22, 0.066, 0.14);
    } else if (id === 'mistral') {
      plan(lipO.map((p) => [Math.min(p[0], P.uF + 0.66), p[1]]), 0.050, 0.014, SAT); mouth(0.60, 0.02, 0.92);
      // trompa de monocasco: un cono fino que sale de la burbuja; a los lados el canal queda abierto, con un ala tendida
      // el tramo que cae sobre el habitáculo (hasta uH) va en t
      const kc = (uH - 3.20) / 0.40, mx = (a, b) => a + (b - a) * kc, corte = sec(X(uH), mx(0.220, 0.160), mx(0.245, 0.19), mx(0.478, 0.385), mx(0.65, 0.62), mx(0.36, 0.38));
      for (const [B2, cone] of [[t, [sec(X(uC + 0.02), 0.245, 0.27, 0.508, 0.67, 0.36), sec(X(3.20), 0.220, 0.245, 0.478, 0.65, 0.36), corte]], [b, [corte, sec(X(3.60), 0.160, 0.19, 0.385, 0.62, 0.38), sec(X(4.02), 0.100, 0.15, 0.275, 0.60, 0.40), sec(X(4.13), 0.055, 0.17, 0.235, 0.60, 0.40)]]]) { B2.loft(cone, LAC); B2.edge(cone, 3, 0.0055, NEON); B2.edge(cone, 4, 0.0055, NEON); }
      foil(3.98, 0.185, 0.770, 0.30, 0.10, 0.026); b.line([[X(4.128), 0.170, -0.77], [X(4.128), 0.170, 0.77]], 0.006, NEON);
      for (const q of [-1, 1]) {
        patch(3.30, 3.96, 0.10, 0.56, 0.004, HOLE, q, 10, 6);
        optic(3.62, 3.84, 0.80, 0.94, q, [[3.75, 0.870, 0.040]], 1);
        inlet(0.90, 1.36, [0.15, 0.18], [0.555, 0.480], q, 0.009); inlet(2.36, 2.74, [0.20, 0.13], [0.44, 0.54], q, 0.007); louvre(ra(0.08), ra(0.54), 0.70, 0.90, 5, q);
      }
      for (const z of [0.665, 0.725]) luz([[0.420, z], [0.620, z]], 0.0044, TL); luz([[0.430, 0.695], [0.610, 0.695]], 0.013, BR);      // atrás, trazos parados contra el hueco
      // el ala y sus apoyos son una sola pieza: sale de los guardabarros, dobla y cruza
      const hoop = []; for (const q of [-1, 1]) { const h = [[0.930, 0.70], [0.930, 0.80], [0.930, 0.90]].concat(run(0, Math.PI / 2, 8, (a) => [0.930 - 0.17 * (1 - Math.cos(a)), 0.90 + 0.17 * Math.sin(a)])).concat([[0.40, 1.07]]); if (q < 0) hoop.push(...h.map((p) => [-p[0], p[1]])); else hoop.push(...h.reverse()); }
      const hu = (y, k) => { const s = sstep(0.70, 1.07, y); return (0.08 - 0.34 * s) * (1 - k) + (-0.26 - 0.42 * s) * k; }, thk = (k) => 0.022 * Math.sin(Math.PI * Math.min(1, k * 1.4 + 0.08));
      for (const e of [-1, 1]) b.grid(run(0, 1, 6, (k) => hoop.map(([z, y]) => { const c = sstep(0.90, 1.07, y), th = e * Math.max(0.004, thk(k)); return [X(hu(y, k)), y + (0.04 * k + th) * c, z + Math.sign(z) * th * (1 - c)]; })), LAC);
      for (const k of [0, 1]) b.line(hoop.map(([z, y]) => [X(hu(y, k)) - (k ? 0.003 : -0.003), y + 0.04 * k * sstep(0.90, 1.07, y), z]), 0.0085, NEON);
      pipe(-0.01, 0.42, 0.11, 0.040, 0.12); pipe(-0.01, 0.42, -0.11, 0.040, 0.12);
    } else if (id === 'orca') {
      plan(lipO, 0.056, 0.016, SAT); mouth(0.30, 0.22, 0.74);
      for (const q of [-1, 1]) {
        b.grid(run(0.24, 0.70, 3, (k) => run(0.42, 0.64, 4, (z) => face(q * z / W(D.uN), k, 0.006))), HOLE);      // tomas de freno, cuadradas
        optic(3.46, 3.82, 0.575, 0.865, q, [[3.68, 0.645, 0.070], [3.68, 0.790, 0.070]], 0.16);
        naca(3.26, 3.58, 0.22, 0.10, q); inlet(0.98, 1.46, [0.50, 0.50], [0.70, 0.665], q, 0.012); naca(1.56, 2.10, 0.86, 0.045, q); louvre(fr(3.02), fr(3.36), 0.70, 0.84, 5, q);
        deriva([[0.40, 0.80], [-0.06, 1.075], [-0.64, 1.075], [-0.64, 0.66], [-0.36, 0.50], [-0.06, 0.60]], q * 0.940, 0.015);      // el guardabarros se prolonga en una deriva alta
        t.loft([sec(X(0.72), 0.110, 0.70, 0.905, 0.90, 0.12, q * 0.34), sec(X(0.44), 0.110, 0.70, 0.885, 0.90, 0.12, q * 0.34), sec(X(0.06), 0.090, 0.70, 0.755, 0.90, 0.12, q * 0.34)], M.carbon); t.box(X(0.724), 0.835, q * 0.34, 0.008, 0.105, 0.170, HOLE);      // cajas de aire de los turbos
      }
      foil(-0.44, 1.030, 0.932, 0.36, 0.13, 0.036);
      for (const y of [0.590, 0.505]) for (const z of [0.660, 0.745]) lente(y, z, 0.036, 0.036, 0.004);      // cuatro cuadrados
      pipe(-0.01, 0.42, 0.34, 0.060, 0.12); pipe(-0.01, 0.42, -0.34, 0.060, 0.12);
    } else {
      plan(lipO, 0.056, 0.016, SAT); mouth(0.62, 0.22, 0.84, 2);
      for (const q of [-1, 1]) {
        optic(fr(3.70), fr(4.02), 0.58, 0.88, q, [[fr(3.87), 0.655, 0.074], [fr(3.85), 0.805, 0.074]], 0.2);
        inlet(0.98, 1.68, [0.18, 0.22], [0.72, 0.60], q, 0.014); for (let i = 0; i < 4; i++) b.box(X(1.28), 0.28 + i * 0.10, wall(1.28, 0.28 + i * 0.10, q, 0.006)[2], 0.58, 0.014, 0.014, SAT);
        naca(0.62, 1.12, 0.72, 0.12, q); louvre(fr(2.98), fr(3.46), 0.60, 0.88, 6, q); louvre(0.00, 0.56, 0.56, 0.86, 6, q); louvre(-0.02, 0.36, 0.10, 0.42, 4, q);
        // tablones: dos placas gruesas paradas detrás de la cola, con un hueco en el medio; cada una cuelga de dos caños
        deriva([[-0.25, 0.52], [-0.25, 1.09], [-0.70, 1.09], [-0.70, 0.52]], q * 0.885, 0.03, 0.062);
        for (const [y, z] of [[0.60, 0.885], [0.74, 0.885]]) { b.rod([X(-0.06), y, q * z], [X(-0.27), y, q * z], 0.017, SAT, 10); b.line([[X(-0.10), y + 0.017, q * z], [X(-0.25), y + 0.017, q * z]], 0.004, DIM); }
        pipe(-0.06, 0.45, q * 0.17, 0.078, 0.14, 0.02);
      }
      foil(-0.48, 0.985, 0.855, 0.40, 0.12, 0.040);
      lente(0.575, 0.730, 0.105, 0.058, 0.016, 4);      // un bloque alto; al frenar se enciende en cuatro franjas
    }

    const body = b.build(), top = t.build();
    return { body, top, ...buildCabin(THREE, merge, xr, def), full: merge([body.clone(), top.clone()], false) };
  }

  // Habitáculo visto desde la butaca (solo en cockpit). La pantallita, el volante y el cuentavueltas de aguja van aparte (setCabin).
  function buildCabin(THREE, merge, xr, def) {
    const id = def.id, X = (u) => u + xr, c = Builder(THREE, merge), sd = def.cabin.side, zs = sd * SEAT, D = GC[id];
    const run = (a, z, n, fn) => { const o = []; for (let i = 0; i <= n; i++) o.push(fn(a + (z - a) * i / n)); return o; };
    const ALU = [0.16, 0, 0, 0.35], CRB = [0.030, 0, 0, 0.45], DRK = [0.014, 0, 0, 0.12], SAT = M.satin, P1 = M.lac, RED = P1, EDGE = [0.004, 0.16, 0, 0], DOT = [0.004, 0.30, 0, 0];
    const edge = (pts, m) => c.line(pts, 0.0013, m || EDGE), across = (u, y, a, z, f) => edge(run(a, z, 10, (q) => [X(u - (f || 0) * q * q), y, q]));      // filos de luz
    const toggles = (n, u, y, z0, dz) => { for (let i = 0; i < n; i++) { c.box(X(u) - 0.023, y + (i % 3 ? 0.010 : -0.010), z0 + i * dz, 0.002, 0.0030, 0.0030, DOT); c.rod([X(u), y, z0 + i * dz], [X(u) - 0.022, y + (i % 3 ? 0.010 : -0.010), z0 + i * dz], 0.0038, ALU, 6); c.rod([X(u) + 0.002, y, z0 + i * dz], [X(u) - 0.004, y, z0 + i * dz], 0.0085, DRK, 8); } };
    const lever = (u, z, h, m) => { c.rod([X(u), 0.34, z], [X(u - 0.03), h, z - sd * 0.015], 0.0085, ALU, 8); c.ball(X(u - 0.03), h + 0.012, z - sd * 0.015, 0.024, 0.026, 0.024, P1, 16, 12); edge(run(0, TAU, 16, (a) => [X(u - 0.03) + 0.0245 * Math.cos(a), h + 0.008, z - sd * 0.015 + 0.0245 * Math.sin(a)])); };
    // El habitáculo es un bloque rígido: se armó para la primera carrocería (BUTACA, con la butaca en R.cx) y se lleva entero al lugar de hoy.
    // sh = marco, puertas y paredes, en coordenadas de aquella; c = lo que va con el piloto, desde la butaca.
    const sh = Builder(THREE, merge), R = BUTACA[id], uC = D.open ? 2.42 : 2.6;
    const cv = (k) => curve(R[k].map((v, i) => [1 + 0.2 * i, v]), D.lin), cw = cv('W'), cf = cv('F'), cc = cv('C'), skin = (u, z) => cc(u) + (cf(u) - cc(u)) * sstep(R.v0, R.v1, z / cw(u)), sk = (u) => skin(u, 0.56);
    if (!D.open) {
      const cx = R.cx, topL = (z) => [X(1.97 + cx - 0.35 * z * z), R.T[1] - 0.006 - 0.20 * z * z, z];
      sh.line(run(-0.45, 0.45, 12, topL), 0.017, SAT);
      sh.grid(run(0, 1, 3, (k) => run(-0.45, 0.45, 10, (z) => { const p = topL(z); return [p[0] - 0.8 * k, p[1] + 0.02 * k, z]; })), DRK);
      for (const q of [-1, 1]) {
        const P = new THREE.CatmullRomCurve3([[1.90, 0.042, 0.45, 0], [2.18, 0.070, 0.530, 2], [2.48, 0.085, 0.550, 3], [2.76, 0.080, 0.500, 4]].map((p) => new THREE.Vector3(X(p[0] + cx), R.T[p[3]] - p[1], q * p[2])));
        sh.add(new THREE.TubeGeometry(P, 14, 0.0135, 8, false), SAT);      // el parante es carrocería: negro
      }
    } else sh.line(run(-0.56, 0.56, 18, (z) => [X(2.52 - 1.35 * z * z), 0.755 - 0.10 * z * z, z]), 0.0045, SAT);      // filo del parabrisas
    // borde de la puerta
    for (const q of [-1, 1]) {
      sh.line(run(1.0, 2.60, 10, (u) => [X(u), sk(u) + 0.008, q * 0.550]), 0.014, SAT);
      sh.grid(run(1.0, 2.60, 10, (u) => [sk(u), sk(u) - 0.10, 0.30].map((y, i) => [X(u), y, q * (0.544 - 0.012 * i)])), CRB);
      sh.line(run(1.2, 2.45, 12, (u) => [X(u), sk(u) - 0.095, q * 0.529]), 0.0013, EDGE);
    }
    // paredes, torpedo y la chapa que se ve de este lado del vidrio: son carrocería, van con el material de afuera (sin la luz de los instrumentos)
    const ch = Builder(THREE, merge);
    {
      const yS = Math.min(...run(1.0, 2.6, 8, (u) => skin(u, 0.54))) - 0.02, fw = Math.max(0, R.cx), eB = D.open ? null : cv('B'), LAC = M.lac;
      for (const q of [-1, 1]) {
        ch.box(X(1.86), (0.05 + yS) / 2, q * 0.520, 1.76, yS - 0.05, 0.012, M.matte); ch.box(X(2.64), (0.05 + yS) / 2, q * 0.575, 0.012, yS - 0.05, 0.13, M.hole);
        if (eB) ch.grid(run(1.0, uC, 16, (u) => { const e = clamp(eB(u) + 0.012, 0.36, 0.535); return run(0, 1, 4, (k) => { const z = e + (0.552 - e) * k; return [X(u), skin(u, z), q * z]; }); }), LAC);
      }
      ch.loft([[2.76, 0.52, 0.36, -0.006, 0.98, 0.10], [2.58, 0.525, 0.36, 0.003, 0.97, 0.12], [2.42, 0.525, 0.38, 0.006, 0.96, 0.14]].map(([u, w, y, l, k, ch]) => sec(X(u + fw), w, y, cc(u + fw) + l, k, ch)), M.matte);
      ch.grid(run(uC, 2.78, 6, (u) => run(-0.552, 0.552, 24, (z) => [X(u), skin(u, Math.abs(z)), z])), LAC);
      if (D.open) ch.grid(run(1.14, 2.30, 6, (u) => [0.015, 0.27, 0.53].map((z) => [X(u), skin(u, 0.5 * cw(u)) + 0.004, -sd * z])), LAC);        // tapa de la plaza vacía
    }

    const face = (z, y) => X(DASH[id](z, y)[0] + 0.002);
    if (id === 'larga') {                 // envolvente: una sola curva que nace de una puerta, pasa por delante y muere en la otra
      const T = (z) => 0.655 + 0.10 * z * z, Bo = (z) => 0.545 - 0.42 * z * z;
      c.grid(run(-0.54, 0.54, 40, (z) => [0, 0.33, 0.67, 1].map((k) => { const y = T(z) + (Bo(z) - T(z)) * k; return [face(z, y), y, z]; })), ALU);
      c.grid(run(-0.54, 0.54, 40, (z) => [[face(z), T(z), z], [face(z) + 0.05, T(z) + 0.006, z], [X(2.60), 0.640, z]]), P1);
      edge(run(-0.54, 0.54, 40, (z) => [face(z) - 0.003, T(z), z])); edge(run(-0.54, 0.54, 40, (z) => [face(z) - 0.003, Bo(z), z]));
      for (let i = 0; i < 7; i++) { const z = 0.02 + i * 0.045; toggles(1, DASH.larga(z)[0], 0.556, z, 0); } lever(1.98, -0.02, 0.56);
      c.box(X(2.10), 0.40, 0.30, 0.42, 0.22, 0.30, CRB); c.line([[X(1.0), 0.95, 0.40], [X(1.9), 1.0, 0.40]], 0.017, ALU);
    } else if (id === 'carga') {          // capilla: un solo bulto frente al piloto, con todo adentro. El resto queda vacío. Túnel al medio
      const pod = (k, g) => { const a = Math.PI * k, C = Math.cos(a), N = Math.sin(a); return k <= 1 ? [zs + 0.168 * g * Math.sign(C) * Math.pow(Math.abs(C), 0.55), 0.578 + 0.092 * g * Math.pow(N, 0.75)] : [zs + 0.168 * g * Math.sign(C) * Math.pow(Math.abs(C), 0.45), 0.578 - 0.048 * g * Math.pow(-N, 0.45)]; };
      const ks = run(0, 2, 56, (k) => k), at = (k, g, du) => { const p = pod(k, g); return [face(p[0]) + du, p[1], p[0]]; };
      c.grid(run(0, 1, 12, (g) => ks.map((k) => at(k, g, 0.003))), CRB); c.grid([[1, 0], [1.06, -0.016], [1.06, 0.03], [0.80, 0.26]].map(([g, du]) => ks.map((k) => at(k, g, du))), P1);
      edge(ks.map((k) => at(k, 1.065, -0.017))); c.rod([X(2.42), 0.56, zs], [X(2.62), 0.36, zs], 0.030, SAT, 14);
      for (const q of [-1, 1]) edge([[X(2.34), 0.481, -sd * 0.02 + q * 0.065], [X(1.55), 0.481, -sd * 0.02 + q * 0.065]]);
      c.box(X(2.0), 0.36, -sd * 0.02, 1.0, 0.24, 0.13, P1); c.box(X(2.36), 0.505, -sd * 0.02, 0.05, 0.06, 0.13, CRB); toggles(4, 2.335, 0.510, -sd * 0.02 - 0.045, 0.030); lever(2.02, -sd * 0.02, 0.60);
    } else if (id === 'cuna') {           // losa inclinada de lado a lado con testigos en línea
      c.grid([[2.62, 0.655], [2.40, 0.690], [2.33, 0.640], [2.35, 0.500]].map((p) => run(-0.52, 0.52, 6, (z) => [X(p[0] - 0.10 * z * z), p[1], z])), CRB);
      across(2.348, 0.501, -0.51, 0.51, 0.10); across(2.327, 0.641, -0.51, 0.51, 0.10);
      c.box(X(2.24), 0.46, 0.12, 0.20, 0.13, 0.24, DRK); toggles(6, 2.135, 0.485, 0.03, 0.036); lever(1.96, 0.02, 0.55, ALU);
    } else if (id === 'barqueta') {       // sin tablero: un caño del chasis de lado a lado y los instrumentos abrazados a él
      c.rod([X(2.415), 0.690, -0.54], [X(2.415), 0.690, 0.54], 0.017, ALU, 18); edge([[X(2.402), 0.7035, -0.53], [X(2.402), 0.7035, 0.53]]);
      for (const q of [-1, 1]) c.rod([X(2.415), 0.690, q * 0.36], [X(2.62), 0.42, q * 0.30], 0.012, ALU, 12);
      for (const [z, y] of [[zs, 0.612], [zs + 0.275, 0.640]]) { c.box(X(2.415), (0.690 + y) / 2, z, 0.012, 0.690 - y, 0.020, SAT); edge([[X(2.408), 0.690, z + 0.010], [X(2.408), y + 0.04, z + 0.010]]); }      // colgantes
      for (const z of [zs, zs + 0.275, zs - 0.27, zs - 0.362, zs - 0.462]) c.rod([X(2.415), 0.690, z - 0.009], [X(2.415), 0.690, z + 0.009], 0.0215, SAT, 18);      // abrazaderas
      toggles(3, 2.398, 0.690, 0.03, 0.032); lever(1.96, sd * 0.02, 0.60, DRK);
    } else if (id === 'guadana') {        // visera honda y larga, cajas negras donde iría el acompañante, jaula
      c.grid(run(0, 0.20, 3, (k) => run(-0.50, 0.50, 16, (z) => [X(2.32 + k - 0.08 * z * z), 0.755 - 0.16 * Math.pow(Math.abs(z - zs * 0.6) / 0.6, 2.4) - k * 0.20, z])), DRK);
      edge(run(-0.50, 0.50, 20, (z) => [X(2.318 - 0.08 * z * z), 0.756 - 0.16 * Math.pow(Math.abs(z - zs * 0.6) / 0.6, 2.4), z]));
      // debajo de la visera no hay tablero: solo la espina, que sube desde el piso hasta el vidrio
      const ys = run(0.40, 0.675, 14, (y) => y), wd = (y) => 0.082 - 0.10 * (y - 0.40);
      c.grid(ys.map((y) => [-1, -0.5, 0, 0.5, 1].map((k) => [face(0, y), y, k * wd(y)])), CRB);
      for (const q of [-1, 1]) { c.grid(ys.map((y) => [[face(0, y), y, q * wd(y)], [face(0, y) + 0.05, y - 0.12, q * (wd(y) + 0.022)], [face(0, y) + 0.10, y - 0.34, q * (wd(y) + 0.03)]]), P1); edge(ys.map((y) => [face(0, y) - 0.002, y + 0.0015, q * wd(y)])); }
      for (let i = 0; i < 6; i++) { const y = 0.505 + (i >> 1) * 0.016, z = (i % 2 ? 1 : -1) * 0.030, u = face(0, y); c.rod([u, y, z], [u - 0.006, y + 0.018, z], 0.0036, ALU, 6); c.box(u - 0.0065, y + 0.020, z, 0.003, 0.002, 0.003, DOT); }
      c.box(X(2.02), 0.40, -sd * 0.30, 0.50, 0.26, 0.34, CRB); for (let i = 0; i < 5; i++) c.box(X(1.92 + i * 0.05), 0.534, -sd * 0.30, 0.012, 0.012, 0.30, ALU);
      for (const q of [-1, 1]) c.line([[X(1.0), 1.055, q * 0.42], [X(1.84), 1.085, q * 0.42]], 0.018, SAT); c.line([[X(2.40), 0.62, -sd * 0.50], [X(1.10), 0.55, -sd * 0.50]], 0.018, SAT); lever(1.98, -sd * 0.02, 0.57);
    } else if (id === 'verdugo') {        // monocasco: carbono limpio, bordes altos a los lados de las piernas
      for (const q of [-1, 1]) edge([[X(2.62), 0.6415, zs + q * 0.237], [X(2.05), 0.6265, zs + q * 0.260], [X(1.45), 0.6055, zs + q * 0.268]]);
      edge(run(-0.24, 0.24, 10, (z) => [X(2.438), 0.656 - 0.35 * z * z, zs + z]));
      // arco de carbono entre los dos bordes: las piernas pasan por debajo y los instrumentos van en la clave
      const arch = (a, r) => [zs + (0.250 - 0.088 * r) * Math.cos(a), 0.480 + (0.170 - 0.082 * r) * Math.pow(Math.max(Math.sin(a), 0), 0.62)], as = run(0, Math.PI, 40, (a) => a);
      c.grid(as.map((a) => [0, 0.5, 1].map((r) => { const p = arch(a, r); return [X(2.339), p[1], p[0]]; })), CRB); c.grid(as.map((a) => [2.339, 2.44].map((u) => { const p = arch(a, 0); return [X(u), p[1], p[0]]; })), P1);
      c.grid(as.map((a) => [2.339, 2.42].map((u) => { const p = arch(a, 1); return [X(u), p[1], p[0]]; })), P1);
      for (const r of [0, 1]) edge(as.map((a) => { const p = arch(a, r); return [X(2.336), p[1], p[0]]; }));
      // cuña sobre el pontón, para el tubo de imagen
      const wy = [0.560, 0.665]; c.grid(wy.map((y) => [0.165, 0.26, 0.355].map((z) => [face(z, y), y, z])), CRB); for (const z of [0.165, 0.355]) c.grid(wy.map((y) => [[face(z, y), y, z], [X(2.42), 0.560 + (y - 0.560) * 0.6, z]]), P1);
      c.grid([[face(0.26, 0.665), 0.665], [X(2.50), 0.560]].map((p) => [0.165, 0.355].map((z) => [p[0], p[1], z])), P1); edge([[0.165, 0.565], [0.165, 0.665], [0.355, 0.665], [0.355, 0.565]].map(([z, y]) => [face(z, y) - 0.003, y + 0.001, z]));
      for (const q of [-1, 1]) c.loft([sec(X(2.62), 0.050, 0.40, 0.640, 0.7, 0.3, zs + q * 0.27), sec(X(2.05), 0.060, 0.38, 0.625, 0.7, 0.3, zs + q * 0.30), sec(X(1.30), 0.060, 0.38, 0.600, 0.7, 0.3, zs + q * 0.31)], CRB);
      c.grid(run(0, 0.22, 3, (k) => run(-0.24, 0.24, 8, (z) => [X(2.44 + k), 0.655 - 0.35 * z * z - 0.05 * k, zs + z])), CRB);
      c.box(X(2.25), 0.47, -sd * 0.26, 0.50, 0.20, 0.30, P1); c.box(X(2.02), 0.560, -sd * 0.17, 0.10, 0.030, 0.10, DRK); for (let i = 0; i < 4; i++) c.rod([X(2.00), 0.575, -sd * (0.14 + i * 0.022)], [X(2.00), 0.584, -sd * (0.14 + i * 0.022)], 0.007, i ? ALU : RED, 10);
    } else if (id === 'sable') {          // capilla con la forma del rotor: tres caras curvas y un vértice hacia abajo. Alrededor, casi nada
      const R3 = (a, r) => [zs + r * (1 + 0.15 * Math.cos(3 * (a + Math.PI / 2))) * Math.cos(a), 0.580 + r * (1 + 0.15 * Math.cos(3 * (a + Math.PI / 2))) * Math.sin(a)];
      const as = run(0, TAU, 72, (a) => a), at = (a, r, du) => { const p = R3(a, r); return [face(p[0], p[1]) + du, p[1], p[0]]; };
      c.grid([0.002, 0.03, 0.06, 0.078].map((r) => as.map((a) => at(a, r, 0.003))), CRB); c.grid([[0.078, 0.003], [0.082, -0.016], [0.087, -0.014], [0.088, 0.03], [0.050, 0.20]].map(([r, du]) => as.map((a) => at(a, r, du))), P1);
      edge(as.map((a) => at(a, 0.0845, -0.0165))); c.rod([X(2.40), 0.55, zs], [X(2.64), 0.40, zs], 0.022, SAT, 14);
      c.line([[X(2.36), 0.560, -0.50], [X(2.44), 0.590, -0.20], [X(2.46), 0.600, 0.06]], 0.013, ALU); edge([[X(2.348), 0.568, -0.50], [X(2.428), 0.598, -0.20], [X(2.448), 0.608, 0.06]]);
      c.grid(run(0, 1, 6, (k) => [[X(2.40 - 1.1 * k), 0.470 - 0.05 * k, -0.075], [X(2.40 - 1.1 * k), 0.500 - 0.05 * k, -0.02], [X(2.40 - 1.1 * k), 0.470 - 0.05 * k, 0.035]]), P1); edge([[X(2.38), 0.501, -0.02], [X(1.30), 0.451, -0.02]]);      // túnel en quilla
      toggles(3, 2.10, 0.492, -0.050, 0.030); lever(1.94, -0.02, 0.575, DRK);
    } else if (id === 'nacht') {          // hoja: nace ancha frente al piloto, dobla hacia él y se afina hasta desaparecer del otro lado
      const T = (d) => 0.660 - 0.10 * Math.max(0, d) - 0.9 * Math.pow(Math.max(0, -d - 0.10), 2), Bo = (d) => 0.530 + 0.078 * Math.pow(Math.max(0, d) / 0.52, 2), ds = run(-0.30, 0.52, 44, (d) => d), at = (d, y, du) => [face(zs + d, y) + (du || 0), y, zs + d];
      c.grid(ds.map((d) => [0, 0.33, 0.67, 1].map((k) => at(d, T(d) + (Bo(d) - T(d)) * k))), CRB); c.grid(ds.map((d) => [at(d, T(d)), at(d, T(d) + 0.006, 0.05), [X(2.62), 0.640, zs + d]]), P1); c.grid(ds.map((d) => [at(d, Bo(d)), at(d, Bo(d) - 0.004, 0.10)]), P1);
      edge(ds.map((d) => at(d, T(d), -0.002))); edge(ds.map((d) => at(d, Bo(d), -0.002)));
      c.box(X(1.96), 0.36, zs + 0.27, 0.90, 0.22, 0.16, P1); edge([[X(2.40), 0.471, zs + 0.195], [X(1.52), 0.471, zs + 0.195]]); edge([[X(2.40), 0.471, zs + 0.345], [X(1.52), 0.471, zs + 0.345]]); toggles(5, 2.10, 0.482, zs + 0.225, 0.024); lever(1.90, zs + 0.27, 0.575);
    } else if (id === 'mistral') {        // al medio y simétrico: una media luna fina de lado a lado, y nada más
      const K = (a, r) => { const C = Math.cos(a), N = Math.max(0, Math.sin(a)); return [C * (0.330 - 0.022 * r), 0.500 + 0.158 * Math.pow(N, 0.80) - r * 0.066 * Math.pow(N, 0.9)]; };
      const as = run(0, Math.PI, 56, (a) => a), at = (a, r, du) => { const p = K(a, r); return [face(p[0], p[1]) + (du || 0), p[1], p[0]]; };
      c.grid(as.map((a) => [0, 0.33, 0.67, 1].map((r) => at(a, r))), CRB); c.grid(as.map((a) => [at(a, 0), at(a, 0, 0.09)]), P1); c.grid(as.map((a) => [at(a, 1), at(a, 1, 0.07)]), P1);
      for (const r of [0, 1]) edge(as.map((a) => at(a, r, -0.002)));
      for (const q of [-1, 1]) { c.loft([sec(X(2.62), 0.050, 0.36, 0.600, 0.7, 0.3, q * 0.40), sec(X(2.10), 0.070, 0.34, 0.585, 0.7, 0.3, q * 0.41), sec(X(1.20), 0.075, 0.34, 0.560, 0.7, 0.3, q * 0.42)], CRB); edge([[X(2.60), 0.601, q * 0.365], [X(2.10), 0.586, q * 0.361], [X(1.25), 0.562, q * 0.367]]); }      // flancos del monocasco
      c.rod([X(2.02), 0.584, 0.40], [X(2.02), 0.640, 0.392], 0.0065, ALU, 8); c.ball(X(2.02), 0.648, 0.391, 0.016, 0.018, 0.016, P1, 14, 10); toggles(2, 1.86, 0.590, 0.392, 0.026);
    } else if (id === 'orca') {           // tres planos quebrados, como chapa plegada
      const V3 = (d, y, du) => [face(zs + d, y) + (du || 0), y, zs + d], poly = (a, m) => c.grid(run(0, 1, 6, (k) => run(0, 1, 6, (s) => V3(a[0][0] + (a[1][0] - a[0][0]) * k + ((a[3][0] - a[0][0]) * (1 - k) + (a[2][0] - a[1][0]) * k) * s, a[0][1] + (a[1][1] - a[0][1]) * k + ((a[3][1] - a[0][1]) * (1 - k) + (a[2][1] - a[1][1]) * k) * s))), m);
      const CE = [[-0.115, 0.650], [0.115, 0.650], [0.115, 0.535], [-0.115, 0.535]], RI = [[0.115, 0.650], [0.430, 0.605], [0.360, 0.545], [0.115, 0.535]], LE = [[-0.115, 0.650], [-0.290, 0.625], [-0.255, 0.560], [-0.115, 0.535]];
      for (const p of [CE, RI, LE]) { poly(p, CRB); edge([...p, p[0]].map(([d, y]) => V3(d, y, -0.002))); }
      c.grid([[-0.290, 0.625], [-0.115, 0.650], [0.115, 0.650], [0.430, 0.605]].map(([d, y]) => [V3(d, y), [X(2.62), 0.640, zs + d]]), P1);
      for (const [d, y] of [[-0.20, 0.575], [0.22, 0.570]]) c.rod([X(2.34), y, zs + d], [X(2.60), 0.42, zs + d * 0.8], 0.012, ALU, 10);
      c.line([[X(1.0), 0.985, -sd * 0.44], [X(1.88), 1.000, -sd * 0.44]], 0.015, SAT); c.box(X(2.00), 0.38, zs + 0.26, 0.70, 0.16, 0.13, P1); edge([[X(2.34), 0.461, zs + 0.195], [X(1.66), 0.461, zs + 0.195]]); toggles(4, 2.12, 0.472, zs + 0.220, 0.026); lever(1.92, zs + 0.26, 0.580, DRK);
    } else if (id === 'yunque') {         // taller: chapa, caños gruesos, presión de turbo y perilla grande
      c.box(X(2.43), 0.640, 0, 0.20, 0.060, 1.06, CRB); c.box(X(2.335), 0.600, 0, 0.010, 0.120, 1.04, P1); across(2.329, 0.6615, -0.52, 0.52); across(2.329, 0.5395, -0.52, 0.52);
      c.rod([X(2.325), 0.560, -sd * 0.15], [X(2.285), 0.560, -sd * 0.15], 0.020, P1, 20); edge(run(0, TAU, 18, (a) => [X(2.284), 0.560 + 0.0195 * Math.sin(a), -sd * 0.15 + 0.0195 * Math.cos(a)])); toggles(5, 2.325, 0.555, -sd * 0.22, -sd * 0.04);
      c.line(run(-0.42, 0.42, 10, (z) => [X(1.90 - 0.35 * z * z), 1.082 - 0.20 * z * z, z]), 0.013, ALU); c.line([[X(1.0), 1.03, -sd * 0.44], [X(1.90), 1.045, -sd * 0.44]], 0.014, ALU);
      c.line([[X(2.30), 0.62, -sd * 0.48], [X(1.2), 0.40, -sd * 0.14]], 0.016, ALU); lever(2.00, -sd * 0.01, 0.62, RED);
    }
    c.rod([X(1.0), 0.3, 0], [X(1.0), 0.31, 0], 0.01, DRK, 4);
    const own = c.build(), base = sh.build(), shell = ch.build(); own.translate(def.seat[0], def.seat[1], 0); for (const g of [base, shell]) g.translate(def.seat[0] - R.cx, 0, 0);
    return { inner: merge([base, own], false), shell };
  }

  function buildWheel(THREE) {
    const p = [[0.0, 0.26], [0.055, 0.26], [0.065, 0.20], [0.205, 0.33], [0.222, 0.44], [0.243, 0.475], [0.262, 0.49], [0.31, 0.50],
      [0.342, 0.46], [0.357, 0.38], [0.36, 0.28], [0.36, 0]];
    const pts = [];
    for (const q of p) pts.push(new THREE.Vector2(Math.max(q[0], 1e-4), q[1]));
    for (let i = p.length - 2; i >= 0; i--) pts.push(new THREE.Vector2(Math.max(p[i][0], 1e-4), -p[i][1]));
    const g = new THREE.LatheGeometry(pts, 36);
    g.rotateX(Math.PI / 2);
    g.deleteAttribute('uv');
    return g;
  }

  function buildSteering(THREE, merge, type) {
    // plano XY mirando a +Z (hacia el piloto)
    const b = Builder(THREE, merge), V = (x, y, z) => new THREE.Vector3(x, y, z);
    if (type !== 'plate') {
      const GRIP = [0.040, 0, 0, 0.30], ALU = [0.150, 0, 0, 0.40], CRB = [0.030, 0, 0, 0.50];
      // cada tubo lleva un filo de luz del lado del piloto: de noche el volante es esa línea y lo que refleja
      const LINE = [0.004, 0.13, 0, 0], ringL = (r, z, x) => { const o = []; for (let i = 0; i <= 40; i++) o.push([(x || 0) + r * Math.cos(TAU * i / 40), r * Math.sin(TAU * i / 40), z]); b.line(o, 0.0009, LINE); };
      const tube = (pts, r, closed, m) => {
        const k = new THREE.CatmullRomCurve3(pts, !!closed), n = closed ? Math.max(72, pts.length * 2) : 30; b.add(new THREE.TubeGeometry(k, n, r, 14, !!closed), m || GRIP);
        b.line(k.getPoints(n).map((p) => [p.x * (1 - r * 2.2), p.y * (1 - r * 2.2), p.z + r * 0.93]), 0.0009, [0.004, 0.20, 0, 0]);
      };
      const ringPts = (r, n, f) => { const o = []; for (let i = 0; i < n; i++) { const a = TAU * i / n; o.push(f ? f(a, r) : V(r * Math.cos(a), r * Math.sin(a), 0)); } return o; };
      const spoke = (a, r, w, z, m) => { const g = new THREE.BoxGeometry(r, w, 0.0045); g.translate(r / 2, 0, 0); g.rotateY(Math.atan2(-z, r)); g.rotateZ(a); g.translate(0, 0, z ? -Math.abs(z) : 0); b.add(g, m || ALU); };
      const hub = (r, z, m) => { b.rod([0, 0, z - 0.030], [0, 0, z], r, m || CRB, 20); for (let i = 0; i < 6; i++) { const a = TAU * i / 6; b.rod([Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72, z], [Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72, z + 0.004], 0.0042, ALU, 8); } };
      const top = (y, z) => b.box(0, y, z || 0, 0.020, 0.034, 0.034, M.num);      // marca de volante derecho
      const button = (x, y, z, m) => { b.rod([x, y, z], [x, y, z + 0.010], 0.0080, m || ALU, 12); };
      const legs = { col: [0, -0.01, -0.32] };
      if (type === 'quartic') {             // rectángulo de esquinas redondas, finito, colgado de cuatro alambres
        const sg = (v, n) => Math.sign(v) * Math.pow(Math.abs(v), n);
        tube(ringPts(1, 44, (a) => V(0.172 * sg(Math.cos(a), 0.52), 0.132 * sg(Math.sin(a), 0.52), 0)), 0.0095, true);
        for (const q of [-1, 1]) for (const y of [-1, 1]) { b.rod([q * 0.022, y * 0.008, -0.004], [q * 0.170, y * 0.030, 0], 0.0036, ALU, 8); b.line([[q * 0.030, y * 0.0092, 0.001], [q * 0.160, y * 0.0285, 0.0045]], 0.0008, LINE); }
        hub(0.026, 0.004); ringL(0.026, 0.005);
      } else if (type === 'disc') {         // centro macizo enorme, torneado como un plato hondo: labio, pared que baja, fondo con tornillos y cubo que asoma
        tube(ringPts(0.150, 28), 0.0125, true);
        const lathe = (pr, m) => b.grid(pr.map(([r, z]) => { const o = []; for (let i = 0; i <= 56; i++) o.push([r * Math.cos(TAU * i / 56), r * Math.sin(TAU * i / 56), z]); return o; }), m);
        lathe([[0.108, -0.034], [0.108, 0.002], [0.105, 0.006], [0.099, 0.006]], M.lac); lathe([[0.099, 0.006], [0.094, -0.001], [0.084, -0.022], [0.078, -0.030]], M.lac);
        lathe([[0.078, -0.030], [0.044, -0.034]], CRB); lathe([[0.044, -0.034], [0.041, -0.012], [0.036, -0.004]], M.lac); lathe([[0.036, -0.004], [0.026, 0.001], [0.014, 0.003], [0.0005, 0.0035]], M.lac);
        ringL(0.102, 0.0068); ringL(0.079, -0.0292); ringL(0.0375, -0.0035);
        for (let i = 0; i < 8; i++) { const a = TAU * (i + 0.5) / 8, C = Math.cos(a) * 0.061, N = Math.sin(a) * 0.061; b.rod([C, N, -0.034], [C, N, -0.0265], 0.0058, ALU, 6); b.rod([C, N, -0.0265], [C, N, -0.0258], 0.0020, [0.004, 0.32, 0, 0], 8); }
        for (const q of [-1, 1]) b.box(q * 0.126, 0, -0.004, 0.040, 0.074, 0.010, CRB);
        for (const q of [-1, 1]) for (const y of [-1, 1]) b.line([[q * 0.099, y * 0.036, 0.003], [q * 0.138, y * 0.036, 0.003]], 0.0008, LINE);
      } else if (type === 'dee') {          // cortado abajo, bien plano, con dos rayos anchos
        tube(ringPts(0.148, 36, (a, r) => V(r * Math.cos(a), Math.max(r * Math.sin(a), -0.072), 0)), 0.0160, true); hub(0.040, 0.010); ringL(0.040, 0.011); top(0.148);
        for (const q of [-1, 1]) {
          spoke(q > 0 ? 0.10 : Math.PI - 0.10, 0.142, 0.040, 0, CRB); for (const y of [-1, 1]) b.line([[q * 0.044, 0.004 + y * 0.020, 0.003], [q * 0.130, 0.013 + y * 0.020, 0.003]], 0.0008, LINE);
          b.rod([q * 0.020, -0.034, 0], [q * 0.052, -0.070, 0], 0.0070, ALU, 8); button(q * 0.074, 0.008, 0.003, q > 0 ? M.num : ALU); b.box(q * 0.092, 0.018, -0.030, 0.060, 0.046, 0.003, ALU);
        }
      } else if (type === 'yoke') {         // manubrio de avión: abierto arriba
        for (const q of [-1, 1]) { tube([V(q * 0.122, 0.082, 0.010), V(q * 0.140, 0.045, 0.006), V(q * 0.142, -0.005, 0), V(q * 0.122, -0.052, -0.004), V(q * 0.070, -0.066, -0.006), V(0, -0.062, -0.006)], 0.0155); b.ball(q * 0.1215, 0.084, 0.010, 0.0165, 0.013, 0.0165, ALU, 12, 8); button(q * 0.106, 0.030, 0.012, q < 0 ? M.num : ALU); spoke(q > 0 ? 0 : Math.PI, 0.138, 0.030, 0, CRB); }
        b.box(0, -0.030, 0, 0.110, 0.070, 0.018, CRB); for (let i = 0; i < 3; i++) button(-0.030 + i * 0.030, -0.036, 0.008);
      } else if (type === 'drilled') {      // aro fino a la antigua, rayos perforados
        tube(ringPts(0.166, 24), 0.0105, true); for (const a of [Math.PI / 6, Math.PI - Math.PI / 6, -Math.PI / 2]) { spoke(a, 0.163, 0.030, 0.022); for (let i = 0; i < 4; i++) { const r = 0.060 + i * 0.024, z = -0.022 * (1 - r / 0.163); b.rod([Math.cos(a) * r, Math.sin(a) * r, z - 0.0005], [Math.cos(a) * r, Math.sin(a) * r, z + 0.0032], 0.0095 - i * 0.0010, M.hole, 12); b.line(ringPts(0.0098 - i * 0.0010, 13).map((p) => [Math.cos(a) * r + p.x, Math.sin(a) * r + p.y, z + 0.0036]), 0.0006, LINE); } } hub(0.034, -0.016, ALU); ringL(0.034, -0.015); top(0.166);
      } else if (type === 'tee') {          // de máquina pesada: aro redondo y gordo, tres placas en T que se angostan hacia el aro y cubo hundido con tornillos
        tube(ringPts(0.142, 32), 0.0185, true);
        for (const a of [0, Math.PI, -Math.PI / 2]) {
          const C = Math.cos(a), N = Math.sin(a), at = (r, w, z) => [C * r - N * w, N * r + C * w, z], P = [[0.030, 0.034, -0.026], [0.080, 0.026, -0.014], [0.132, 0.017, -0.002]];
          b.grid(P.map(([r, w, z]) => [at(r, -w, z), at(r, 0, z + 0.003), at(r, w, z)]), M.lac); b.grid(P.map(([r, w, z]) => [at(r, -w, z), at(r, -w, z - 0.008), at(r, w, z - 0.008), at(r, w, z)]), CRB);
          for (const q of [-1, 1]) b.line(P.map(([r, w, z]) => at(r + (r < 0.04 ? 0.018 : 0), q * w, z + 0.001)), 0.0009, LINE);
        }
        b.rod([0, 0, -0.050], [0, 0, -0.018], 0.047, CRB, 40); b.rod([0, 0, -0.018], [0, 0, -0.012], 0.028, M.lac, 32); ringL(0.047, -0.017); ringL(0.028, -0.011);
        for (let i = 0; i < 6; i++) { const a = TAU * (i + 0.5) / 6, C = Math.cos(a) * 0.0375, N = Math.sin(a) * 0.0375; b.rod([C, N, -0.018], [C, N, -0.0145], 0.0044, ALU, 6); b.rod([C, N, -0.0145], [C, N, -0.0139], 0.0016, [0.004, 0.30, 0, 0], 8); }
      } else if (type === 'rotor') {        // aro de tres caras curvas, como el rotor del motor; tres rayos finos a los vértices
        tube(ringPts(0.142, 48, (a, r) => { const k = r * (1 + 0.085 * Math.cos(3 * (a + Math.PI / 2))); return V(k * Math.cos(a), k * Math.sin(a), 0); }), 0.0115, true); hub(0.028, 0.002); ringL(0.028, 0.003);
        for (const a of [-Math.PI / 2, Math.PI / 6, Math.PI * 5 / 6]) { spoke(a, 0.150, 0.016, 0, CRB); b.line([[Math.cos(a) * 0.032, Math.sin(a) * 0.032, 0.0028], [Math.cos(a) * 0.140, Math.sin(a) * 0.140, 0.0028]], 0.0008, LINE); }
      } else if (type === 'mono') {         // un solo brazo ancho, desde abajo; arriba el aro queda libre
        tube(ringPts(0.152, 32), 0.0150, true);
        const A = [[-0.004, 0.036, 0.002], [-0.060, 0.030, -0.002], [-0.142, 0.052, -0.004]]; b.grid(A.map(([y, w, z]) => [[-w, y, z], [-w * 0.5, y, z + 0.007], [w * 0.5, y, z + 0.007], [w, y, z]]), M.lac);
        b.rod([0, 0, -0.030], [0, 0, 0.006], 0.037, CRB, 32); b.rod([0, 0, 0.006], [0, 0, 0.009], 0.022, M.lac, 28); ringL(0.037, 0.0068); for (const q of [-1, 1]) b.line(A.slice(0).map(([y, w, z], i) => [q * w, i ? y : y - 0.018, z + 0.001]), 0.0009, LINE);
      } else if (type === 'rails') {        // aro chico cortado arriba y abajo, cruzado por dos barras paralelas
        tube(ringPts(0.132, 44, (a, r) => V(r * Math.cos(a), clamp(r * Math.sin(a) * 1.05, -0.092, 0.092), 0)), 0.0130, true);
        for (const y of [-0.019, 0.019]) { b.rod([-0.126, y, -0.002], [0.126, y, -0.002], 0.0058, CRB, 12); b.line([[-0.118, y, 0.0042], [0.118, y, 0.0042]], 0.0008, LINE); }
        b.box(0, 0, -0.008, 0.050, 0.052, 0.016, CRB); button(-0.012, 0, 0, ALU); button(0.012, 0, 0, M.num);
      } else if (type === 'lazo') {         // aro redondo; el carácter va en los rayos: dos chapas plegadas que se abren hacia el aro, caladas, y una base cuadrada con cuatro tornillos
        tube(ringPts(0.147, 36), 0.0138, true);
        const HO = (x) => 0.017 + 0.031 * Math.pow(x, 1.25), PZ = (x) => -0.013 + 0.012 * x, PX = (x) => 0.024 + 0.114 * x, st = [0, 0.25, 0.5, 0.75, 1];
        for (const q of [-1, 1]) {
          const at = (x, v, l) => [q * PX(x), HO(x) * v - 0.004 * x, PZ(x) + 0.006 * (1 - Math.abs(v)) + (l || 0)];
          b.grid(st.map((x) => [-1, -0.5, 0, 0.5, 1].map((v) => at(x, v))), M.lac); b.grid(st.map((x) => [at(x, -1), at(x, -1, -0.005), at(x, 1, -0.005), at(x, 1)]), CRB);
          const cut = [[0.36, 0], [0.88, 0.58], [0.88, -0.58]];      // calado triangular
          b.grid([[0.36, 0, 0], [0.62, -0.32, 0.32], [0.88, -0.58, 0.58]].map(([x, a, c]) => [a, (a + c) / 2, c].map((v) => at(x, v, 0.0012))), M.hole); b.line([...cut, cut[0]].map(([x, v]) => at(x, v, 0.0020)), 0.0007, LINE);
          for (const v of [-1, 1]) b.line(st.map((x) => at(x, v, 0.0010)), 0.0009, LINE);
        }
        b.box(0, 0, -0.012, 0.060, 0.060, 0.018, CRB); b.box(0, 0, -0.0015, 0.050, 0.050, 0.004, M.lac); b.line([[-0.030, -0.030], [0.030, -0.030], [0.030, 0.030], [-0.030, 0.030], [-0.030, -0.030]].map((p) => [p[0], p[1], -0.0025]), 0.0008, LINE);
        for (const x of [-1, 1]) for (const y of [-1, 1]) b.rod([x * 0.0175, y * 0.0175, 0], [x * 0.0175, y * 0.0175, 0.0035], 0.0036, ALU, 6);
      } else {                              // 'loops': dos empuñaduras cerradas, casi rectangulares y abiertas hacia arriba, unidas por un puente
        const sg = (v) => Math.sign(v) * Math.pow(Math.abs(v), 0.50);
        for (const q of [-1, 1]) {
          const cx = q * 0.112, el = (rx, ry, n, z) => { const o = []; for (let i = 0; i < n; i++) { const a = TAU * i / n, y = ry * sg(Math.sin(a)); o.push(V(cx + rx * sg(Math.cos(a)) * (1 + 0.12 * y / ry) + q * 0.016 * y / ry, y, z)); } return o; };
          const k = new THREE.CatmullRomCurve3(el(0.043, 0.074, 40, 0), true); b.add(new THREE.TubeGeometry(k, 60, 0.0145, 14, true), GRIP);
          b.line(new THREE.CatmullRomCurve3(el(0.0405, 0.0715, 40, 0.0138), true).getPoints(60).map((p) => [p.x, p.y, p.z]), 0.0009, [0.004, 0.20, 0, 0]); b.box(q * 0.103, 0.030, -0.034, 0.060, 0.044, 0.003, ALU);
        }
        b.box(0, 0, -0.006, 0.144, 0.030, 0.020, CRB); for (const y of [-1, 1]) b.line([[-0.058, y * 0.0150, 0.0045], [0.058, y * 0.0150, 0.0045]], 0.0008, LINE); for (const q of [-1, 0, 1]) button(q * 0.026, 0, 0.002, q ? ALU : M.num);
      }
      b.rod([0, 0, type === 'tee' || type === 'drilled' || type === 'disc' ? -0.05 : -0.02], legs.col, 0.020, M.matte, 10);
      return b.build();
    }
    const rr = (w, h, r) => {
      const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
      s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
      s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
      s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
      return s;
    };
    const plate = new THREE.ExtrudeGeometry(rr(0.215, 0.158, 0.028), { depth: 0.022, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2, curveSegments: 6 });
    plate.translate(0, -0.012, -0.022);
    b.add(plate, [0.034, 0, 0, 0.6]);
    for (const q of [-1, 1]) {
      const c = new THREE.CatmullRomCurve3([new THREE.Vector3(q * 0.092, 0.060, -0.010), new THREE.Vector3(q * 0.128, 0.058, -0.006),
        new THREE.Vector3(q * 0.143, 0.025, 0), new THREE.Vector3(q * 0.142, -0.025, 0), new THREE.Vector3(q * 0.130, -0.070, -0.004), new THREE.Vector3(q * 0.092, -0.080, -0.010)]);
      b.add(new THREE.TubeGeometry(c, 22, 0.0165, 12, false), [0.045, 0, 0, 0.55]);
      b.rod([q * 0.1475, 0.022, 0.0165], [q * 0.1465, -0.024, 0.0165], 0.0016, M.soft, 4);
      b.box(q * 0.105, 0.012, -0.036, 0.060, 0.050, 0.003, M.carbon);    // levas
    }
    for (let i = 0; i < 4; i++) {
      const g = new THREE.CylinderGeometry(0.0085, 0.0095, 0.010, 14);
      g.rotateX(Math.PI / 2); g.translate(-0.060 + i * 0.040, -0.070, 0.008);
      b.add(g, [0.035, 0, 0, 0.6]);
      b.box(-0.060 + i * 0.040, -0.0665, 0.0135, 0.0014, 0.006, 0.001, M.soft);
    }
    b.rod([0, 0, -0.02], [0, -0.01, -0.32], 0.024, M.matte, 10);
    return b.build();
  }

  // aro que abraza la cinta entera (pasa por debajo: en 3D no hay suelo donde apoyar)
  function buildArch(THREE, merge, wd) {
    const b = Builder(THREE, merge), w = wd + 1.7;
    const P = [[-w, -0.8], [-w, 6.4], [-w + 4.2, 10.4], [w - 4.2, 10.4], [w, 6.4], [w, -0.8], [w * 0.5, -3.0], [-w * 0.5, -3.0]];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], c = P[(i + 1) % P.length];
      b.rod([0, a[1], a[0]], [0, c[1], c[0]], 0.34, M.body, 4);
      const k = 0.972; // línea de luz hacia adentro
      b.rod([-0.05, a[1] * k, a[0] * k], [-0.05, c[1] * k, c[0] * k], 0.055, M.glow, 5);
    }
    return b.build();
  }

  // =====================================================================
  // Filtros: la "personalidad" de la lente. Un solo pase final (más un búfer chico según el filtro).
  // Óptica digital impecable: nada de mugre, rayones ni ruido, y nada que parpadee.
  // =====================================================================
  // En familias: nitidez, transmisión, cámara a bordo, fósforo, y el resto. Los id no se tocan: están guardados en los ajustes
  NG.FILTERS = [['limpio', 'Clean'], ['filo', 'Razor'], ['obsidiana', 'Obsidian'], ['espejo', 'Black Mirror'], ['apagon', 'Blackout'], ['filamento', 'Filament'], ['laca', 'Lacquer'], ['profundo', 'Deep Field'],
    ['amplio', 'Wide'], ['ancho', 'Wide Obsidian'], ['catedral', 'Cathedral'], ['vectorial', 'Vector'], ['vectespejo', 'Vector Mirror'], ['trazo', 'Hairline'],
    ['retro', 'Broadcast \'89'], ['betacam', 'Betacam'], ['kinescopio', 'Kinescope'],
    ['senal', 'Weak Signal'], ['fantasma', 'Ghosting'], ['deriva', 'Horizontal Hold'], ['lateral', 'Corner Loss'], ['encendido', 'Ignition Noise'],
    ['microondas', 'Microwave Link'], ['visual', 'Line of Sight'], ['bloques', 'Digital Link'], ['helicoptero', 'Helicopter Relay'], ['malenlace', 'Weak Link'],
    ['pez', 'Fisheye'], ['pezespejo', 'Fisheye Mirror'], ['mirilla', 'Keyhole'], ['cabeza', 'Head Cam'], ['pezdebil', 'Fisheye Weak'], ['pezenlace', 'Fisheye Link'], ['limite', 'Last Signal'],
    ['onboard', 'Onboard'], ['vivo', 'Onboard Live'],
    ['fosforo', 'Phosphor'], ['estela', 'Long Decay'], ['radar', 'P7 Radar'], ['monitor', 'Pit Monitor'],
    ['casco', 'Helmet'], ['tubo', 'Tube 480i'], ['nocturno', 'Low Light'], ['ambar', 'Mono Amber'], ['anamorfico', 'Anamorphic']].map(([id, nombre]) => ({ id, nombre, name: nombre }));
  // Qué lleva cada uno. def = bloques de LENS_FS | curve = de qué perilla de FX sale la curvatura (kc la multiplica; con norm vale igual en
  // cualquier formato) | eye = exposición automática [perilla, mínimo, máximo, segundos] | lag = estela de luz por color (s) | streak = destello
  // horizontal (1) o vertical (2) | blocks = compresión en movimiento | ca = aberración | neck = la cabeza acusa los golpes | inset = el
  // menú se corre de los bordes | zoom = cuánto más abre el campo, manejando | bloom, persist, grille, soft, bleed, warm, lines, pix = cuánto de cada cosa respecto de FX | a = uAmtA
  const LENTES = {
    limpio: {}, casco: { def: ['CASCO'], curve: 'visorBarrel', eye: ['eye', 0.72, 1.30, 1.1], ca: 0.0022, neck: 1, inset: 1 },
    retro: { def: ['RETRO'], curve: 'retroBarrel', norm: 1, neck: 1 }, fosforo: { def: ['FOSFORO'], curve: 'crtBarrel', lag: ['decayR', 'decayG', 'decayB'], bloom: 1.15 },
    onboard: { def: ['ONBOARD'], curve: 'onBarrel', norm: 1, eye: ['onEye', 0.58, 1.55, 0.75], blocks: 1, ca: 0.0030, neck: 1, inset: 1 },
    tubo: { def: ['TUBO'], curve: 'tubeBarrel' }, nocturno: { def: ['NOCTURNO'], lag: ['lag', 'lag', 'lag'] }, ambar: { def: ['AMBAR'] }, anamorfico: { def: ['ANAMORFICO'], streak: 1, ca: 0.0030 },
    // nitidez
    filo: { def: ['FILO'], bloom: 0.62 }, amplio: { def: ['AMPLIO'], curve: 'onBarrel', norm: 1, kc: 1.3, zoom: 1.28, neck: 1 },
    // transmisión: exteriores con el derrame vertical del sensor | señal al límite | enlace que se corta bajo los aros | monitor filmado
    betacam: { def: ['RETRO', 'BETACAM'], curve: 'retroBarrel', norm: 1, kc: 0.5, neck: 1, streak: 2, a: 24, soft: 0.7, bleed: 0.8, warm: 0.6, lines: 0.6, pix: 0.35 },
    senal: { def: ['RETRO', 'SENAL'], curve: 'retroBarrel', norm: 1, neck: 1, a: 1.8, soft: 1.7, bleed: 3.4, warm: 1.6 },
    microondas: { def: ['RETRO', 'SENAL'], curve: 'retroBarrel', norm: 1, kc: 0.8, neck: 1, a: 0.3, gate: 1, soft: 1.1, bleed: 1.5 },
    kinescopio: { def: ['RETRO', 'KINE'], curve: 'retroBarrel', norm: 1, neck: 1, soft: 1.5, bleed: 0.2, warm: 1.5, lines: 0, pix: 0 },
    // a bordo: la misma cámara, salida al aire | ojo de pez casi redondo, de exposición lenta
    vivo: { def: ['ONBOARD', 'RETRO', 'VIVO'], curve: 'onBarrel', norm: 1, kc: 0.9, eye: ['onEye', 0.62, 1.45, 0.75], blocks: 0.5, ca: 0.0025, neck: 1, inset: 1, soft: 0.8, warm: 0.8, pix: 0.8 },
    pez: { def: ['ONBOARD', 'PEZ'], curve: 'onBarrel', norm: 1, kc: 2.9, zoom: 1.34, eye: ['onEye', 0.50, 1.75, 2.6], blocks: 0.4, ca: 0.0045, neck: 1, inset: 1, circ: [0.82, 0.56] },
    // Oscuros, espejados y nítidos: lo contrario de perder señal. scene = qué cambia en el mundo, de 0 (como siempre) a 1: wet = asfalto como
    // espejo negro; mir = cuánto se reflejan en él autos, aros y filamentos; osc = cuánto se apaga el cielo y su claridad; fino = líneas más
    // finas; laca = carrocerías más pulidas; stars = estrellas. nit = [realce, centro blanco del neón, halo, contraste local] |
    // grad = [punto de negro, contraste, color, ganancia] | fill = en Vector, cuánto queda de lo que no es arista
    obsidiana: { def: ['NITIDO'], bloom: 0.90, nit: [0.60, 0.25, 0.70, 0.4], grad: [0.012, 0.26, 1.04, 1.08], scene: { wet: 1, mir: 0.9, osc: 0.25, fino: 0.15 } },
    espejo: { def: ['NITIDO'], bloom: 0.75, nit: [0.75, 0.45, 0.50, 0], grad: [0.014, 0.26, 1.0, 1.16], scene: { wet: 1, mir: 2.6, osc: 0.50, fino: 0.15, laca: 0.6 } },
    apagon: { def: ['NITIDO'], bloom: 0.95, nit: [0.40, 0.60, 0.90, 0], grad: [0.050, 0.42, 0.88, 1.24], scene: { wet: 1, mir: 1.3, osc: 1, fino: 0.10, stars: 0 } },
    filamento: { def: ['NITIDO'], bloom: 0.50, nit: [1.15, 1.2, 0.22, 0], grad: [0.012, 0.22, 0.62, 1.18], scene: { wet: 0.5, mir: 0.6, osc: 0.45, fino: 0.68 } },
    laca: { def: ['NITIDO'], bloom: 0.90, nit: [0.50, 0.20, 0.80, 0.5], grad: [0.008, 0.18, 1.0, 1.06], scene: { wet: 0.8, mir: 0.8, osc: 0.10, laca: 2.2 } },
    profundo: { def: ['NITIDO'], bloom: 0.80, nit: [0.95, 0.35, 0.60, 1.8], grad: [0.002, 0.06, 0.78, 1.42], scene: { wet: 0.4, mir: 0.6, fino: 0.30, laca: 0.8, stars: 2.4 } },
    ancho: { def: ['NITIDO'], curve: 'onBarrel', norm: 1, kc: 1.3, zoom: 1.28, neck: 1, bloom: 0.90, nit: [0.55, 0.25, 0.70, 0.4], grad: [0.012, 0.26, 1.04, 1.08], scene: { wet: 1, mir: 0.9, osc: 0.25, fino: 0.15 } },
    catedral: { def: ['NITIDO'], curve: 'onBarrel', norm: 1, kc: 1.5, zoom: 1.62, neck: 1, bloom: 0.80, nit: [0.55, 0.40, 0.55, 0], grad: [0.012, 0.24, 1.02, 1.14], scene: { wet: 0.9, mir: 1, osc: 0.55, fino: 0.25, stars: 1.4 } },
    vectespejo: { def: ['VECTORIAL'], curve: 'crtBarrel', lag: [0.09, 0.09, 0.09], bloom: 0.85, fill: 0.20, scene: { wet: 1, mir: 1.6, osc: 0.6 } },
    trazo: { def: ['VECTORIAL', 'NITIDO'], lag: [0.05, 0.05, 0.05], bloom: 0.65, fill: 0.55, nit: [0.3, 0.3, 0.5, 0], grad: [0.010, 0.20, 1.0, 1.10], scene: { wet: 0.8, mir: 0.9, osc: 0.45, fino: 0.45 } },
    pezespejo: { def: ['PEZ', 'NITIDO'], curve: 'onBarrel', norm: 1, kc: 2.7, zoom: 1.32, neck: 1, inset: 1, circ: [0.82, 0.56], ca: 0.0015, bloom: 0.90, nit: [0.10, 0.30, 0.70, 0], grad: [0.012, 0.24, 1.04, 1.10], scene: { wet: 1, mir: 1, osc: 0.35, fino: 0.10 } },
    // De acá para abajo, hijos de Weak Signal, Microwave Link y Fisheye. circ = radios del círculo visible, en altos de pantalla | src = de qué
    // depende la mala recepción (ver reception): lateral, mundo | swing = la señal va de lo primero (recepción buena) a lo segundo (mala) |
    // loss = cuánto llega a cortarse por eso, sin contar los aros | pose = cómo se mueve la cámara: helicóptero o cabeza | hold = guarda un cuadro
    fantasma: { def: ['RETRO', 'SENAL', 'ECO'], curve: 'retroBarrel', norm: 1, neck: 1, a: 0.9, soft: 1.3, bleed: 2.0, warm: 1.2 },
    deriva: { def: ['RETRO', 'SENAL', 'DERIVA'], curve: 'retroBarrel', norm: 1, neck: 1, a: 1.3, soft: 1.4, bleed: 2.4, warm: 1.3 },
    lateral: { def: ['RETRO', 'SENAL'], curve: 'retroBarrel', norm: 1, neck: 1, a: 2.6, soft: 1.8, bleed: 3.6, warm: 1.5, src: 'lateral', swing: [0.12, 1], loss: 0.42 },
    encendido: { def: ['RETRO', 'SENAL', 'MOTOR'], curve: 'retroBarrel', norm: 1, neck: 1, a: 0.8, soft: 1.3, bleed: 2.2, warm: 1.3 },
    visual: { def: ['RETRO', 'SENAL'], curve: 'retroBarrel', norm: 1, kc: 0.8, neck: 1, a: 1.7, gate: 1, soft: 1.4, bleed: 2.4, src: 'mundo', swing: [0.10, 1], loss: 0.55 },
    bloques: { def: ['ONBOARD', 'BLOQUES'], curve: 'onBarrel', norm: 1, kc: 0.55, eye: ['onEye', 0.70, 1.35, 0.75], blocks: 1, ca: 0.0010, neck: 1, inset: 1, gate: 1, src: 'mundo', loss: 0.40, hold: 1 },
    helicoptero: { def: ['RETRO', 'SENAL', 'POSE'], curve: 'retroBarrel', norm: 1, kc: 0.6, zoom: 1.06, neck: 1, a: 0.6, gate: 1, soft: 1.2, bleed: 1.8, pose: 'helicoptero' },
    malenlace: { def: ['RETRO', 'SENAL', 'TONO'], curve: 'retroBarrel', norm: 1, neck: 1, a: 1.6, gate: 1.15, soft: 1.6, bleed: 3.2, warm: 1.5 },
    mirilla: { def: ['ONBOARD', 'PEZ'], curve: 'onBarrel', norm: 1, kc: 2.0, zoom: 1.45, eye: ['onEye', 0.55, 1.60, 2.0], blocks: 0.3, ca: 0.0140, neck: 1, inset: 1, circ: [0.46, 0.42] },
    cabeza: { def: ['ONBOARD', 'PEZ', 'POSE'], curve: 'onBarrel', norm: 1, kc: 2.4, zoom: 1.30, eye: ['onEye', 0.60, 1.55, 1.2], blocks: 0.7, ca: 0.0050, neck: 1, inset: 1, circ: [0.92, 0.62], pose: 'cabeza' },
    pezdebil: { def: ['ONBOARD', 'PEZ', 'RETRO', 'SENAL'], curve: 'onBarrel', norm: 1, kc: 2.7, zoom: 1.30, eye: ['onEye', 0.55, 1.65, 2.6], ca: 0.0040, neck: 1, inset: 1, circ: [0.82, 0.56], a: 1.6, soft: 1.5, bleed: 3.0, warm: 1.3 },
    pezenlace: { def: ['ONBOARD', 'PEZ', 'RETRO', 'SENAL'], curve: 'onBarrel', norm: 1, kc: 2.7, zoom: 1.30, eye: ['onEye', 0.55, 1.65, 2.6], ca: 0.0040, neck: 1, inset: 1, circ: [0.82, 0.56], a: 0.35, gate: 1, soft: 1.0, bleed: 1.5 },
    limite: { def: ['ONBOARD', 'PEZ', 'RETRO', 'SENAL', 'TONO'], curve: 'onBarrel', norm: 1, kc: 2.7, zoom: 1.30, eye: ['onEye', 0.55, 1.65, 3.2], ca: 0.0050, neck: 1, inset: 1, circ: [0.80, 0.55], a: 2.1, gate: 1.15, soft: 1.7, bleed: 3.4, warm: 1.4, src: 'mundo', swing: [0.55, 1], loss: 0.45 },
    // fósforo: persistencia larguísima | P7 de radar: destello frío y cola ámbar | la cámara a bordo en un P4 de boxes | vectorial
    estela: { def: ['FOSFORO'], curve: 'crtBarrel', lag: [1.7, 0.75, 1.15], bloom: 1.15, persist: 1.9 },
    radar: { def: ['RADAR'], curve: 'crtBarrel', lag: [0.80, 0.80, 0.80], bloom: 1.05, persist: 1 },
    monitor: { def: ['FOSFORO', 'MONITOR'], curve: 'onBarrel', norm: 1, kc: 0.8, lag: [0.13, 0.13, 0.13], bloom: 1.1, grille: 0, neck: 1, inset: 1 },
    vectorial: { def: ['VECTORIAL'], curve: 'crtBarrel', lag: [0.09, 0.09, 0.09], bloom: 0.85 },
  };

  const FX = {            // perillas de los filtros (todas en vivo, en R.options.fx)
    shunt: 1,             // sacudón del auto entero al enganchar una marcha (0 = nada, 2 = doble); vale con cualquier filtro
    bump: 1,              // piso en la imagen: ondulaciones y pianos (0-2); las juntas no se ven, se sienten en el volante
    pull: 1,              // cuánto se abre o cierra el campo al acelerar o frenar fuerte (1 = hasta 2,2 grados; con los efectos de velocidad)
    // velocidad: empieza en v0, vale ~1 a 320 km/h y sigue creciendo hasta `over` en v1 (ahí queda)
    v0: 150, v1: 430, over: 1.3, streak: 0.055, chroma: 0.010, fov: 5, speedBloom: 0.25,
    // casco: lente, visera, cabeza (1 = normal, 0 = clavada), ojo y túnel por fuerza g
    visorBarrel: 0.055, visorFrame: 1, visorReflex: 0.15, head: 1, look: 1, eye: 0.30, tunnel: 0.75, tunnelG0: 4.5, tunnelG1: 10,
    // transmisión '89
    retroBarrel: 0.20, retroSoft: 1, retroChroma: 1, retroGlow: 0.30, retroLines: 0.055, retroMask: 1,   // retroMask: píxeles marcados (0-1.5)
    // fósforo: persistencia (s hasta caer a 1/e, por color) y cuánto se ve
    decayR: 0.070, decayG: 0.120, decayB: 0.105, persist: 1.0, mask: 0.06, crtBarrel: 0.045,
    // onboard: ojo de pez, cuánto respira la exposición y bloques de compresión | tubo: curvatura | baja luz: cola de las luces (s) y grano |
    // ámbar: cuánto se cuantiza | anamórfico: destellos y desenfoque de los bordes
    onBarrel: 0.42, onEye: 0.55, onBlocks: 1, tubeBarrel: 0.05, lag: 0.16, grain: 0.035, amberDither: 0.8, flare: 1, edgeBlur: 1,
  };

  const LENS_FS = /* glsl */`
    uniform sampler2D tDiffuse, tBloom, tGlow1, tGlow2;    // escena (alfa = máscara), bloom ya compuesto y dos de sus niveles
    uniform vec4 uRes;        // ancho, alto, 1/ancho, 1/alto (px)
    uniform vec2 uFocus;      // hacia dónde va el auto, en pantalla: de ahí salen las estrías
    uniform float uAspect, uBarrel, uStreak, uChroma, uCA;
    uniform vec3 uTone;
    varying vec2 vUv;
    float sq(float x) { return x * x; }
    float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
    #ifdef CASCO
      uniform sampler2D tEye; uniform float uTunnel, uFrame, uReflex; uniform vec2 uSway;
    #endif
    #ifdef RETRO
      uniform float uSoft, uBleed, uWarm, uLines, uPix, uPitch;
    #endif
    #if defined(FOSFORO) || defined(NOCTURNO) || defined(RADAR) || defined(VECTORIAL)
      uniform sampler2D tPersist; uniform float uPersist, uGrille;
    #endif
    uniform float uAmtA, uAmtB, uTime;      // perillas del filtro activo (ver FX). uTime va de 0 a 60: lo periódico usa vueltas enteras por minuto
    uniform vec2 uCirc, uTilt; uniform vec3 uMotor; uniform vec4 uPose; uniform float uTono, uSeed, uSel; uniform sampler2D tHold;
    uniform float uGate, uLive; uniform vec3 uTele;      // corte del enlace 0..1 | 1 = manejando, 0 = con el menú | velocidad, lateral y freno
    #ifdef ONBOARD
      uniform sampler2D tEye;
    #endif
    #if defined(ANAMORFICO) || defined(BETACAM)
      uniform sampler2D tStreak;
    #endif
    uniform float uFill;
    #ifdef NITIDO
      uniform vec4 uNit, uGrad;
    #endif
    float h2(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
    float turn(float n) { return uTime * n * 0.10471976; }      // n vueltas por minuto
    vec2 toUv(vec2 p) { return p / vec2(uAspect, 1.0) + 0.5; }
    float roundBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

    // imagen con estrías radiales y separación de color hacia los bordes. own = parte propia del auto (no se estira)
    vec3 grab(vec2 uv, vec3 here, float own, float disp) {
      vec2 q = uv - uFocus; float r = length(q * vec2(uAspect, 1.0));
      float edge = smoothstep(0.20, 0.95, r);
      float a = uStreak * edge * (1.0 - own), b = (uChroma * edge * (1.0 - 0.65 * own) + uCA * r * r) * (1.0 - disp);
      float px = (a + b) * length(q * uRes.xy);
      if (px < 0.6) return here;
      // pasos según el largo en píxeles: las líneas finas no se multiplican
      int n = int(clamp(ceil(px / 3.0), 3.0, 18.0));
      vec3 c = vec3(0.0), w = vec3(0.0);
      for (int i = 0; i < 18; i++) {
        if (i >= n) break;
        float t = (float(i) + 0.5) / float(n), k = t - 0.5;
        vec3 m = vec3(smoothstep(0.35, 1.0, t), 1.0 - abs(2.0 * t - 1.0), 1.0 - smoothstep(0.0, 0.65, t));   // rojo afuera, azul adentro
        m = mix(vec3(1.0), m * 2.0, b / (a + b)) + 0.02;
        c += texture2D(tDiffuse, uv - q * k * (a + b)).rgb * m; w += m;
      }
      return c / w;
    }

    void main() {
      vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
      vec2 pw = p;
      #ifdef POSE
        { float a = uPose.z, C = cos(a), S = sin(a); pw = mat2(C, S, -S, C) * p * uPose.w + uPose.xy; }      // la cámara se mueve: la imagen gira y se corre, los bordes de la lente no
      #endif
      float r2 = dot(pw, pw), rc = 0.25 * (uAspect * uAspect + 1.0);
      vec2 uv = toUv(pw * (1.0 + uBarrel * r2) / (1.0 + uBarrel * rc));
      #ifdef DERIVA
        uv.x += (vUv.y - 0.5) * uTilt.x + uTilt.y;      // se pierde el enganche horizontal: la imagen se inclina y vuelve. Cerca del horizonte casi no se mueve
      #endif
      #ifdef SENAL
        // sincronismo que respira: los renglones se corren despacio, unos pocos px. Con el enlace cortado, algunas bandas se van de lugar
        float sx = 0.0013 * sin(vUv.y * 6.0 + turn(11.0)) + 0.0007 * sin(vUv.y * 21.0 - turn(23.0)) + (h2(vec2(floor(vUv.y * 288.0), floor(uTime * 10.0))) - 0.5) * 0.0005, brk = 0.0;
        sx = sx * uAmtA + 0.018 * smoothstep(0.035, 0.0, vUv.y) * uAmtA;
        #ifdef MOTOR
          sx += 0.0020 * uMotor.z * sin(vUv.y * uMotor.y - uMotor.x);
        #endif
        if (uGate > 0.0) {
          float bd = floor(vUv.y * 17.0 + sin(vUv.y * 9.0)), tk = floor(uTime * 9.0), hb = h2(vec2(bd, tk));
          brk = uGate * smoothstep(0.45, 0.80, hb); sx += brk * (h2(vec2(tk, bd + 3.0)) - 0.5) * 0.055;
        }
        uv.x += sx * (1.0 - 0.85 * clamp(-texture2D(tDiffuse, uv).a, 0.0, 1.0));      // el tablero y el menú casi no se mueven
      #endif
      #ifdef KINE
        uv += vec2(sin(turn(13.0)) * 0.0005, sin(turn(19.0)) * 0.0007 + sin(turn(7.0)) * 0.0004) * uLive;      // la película pasea apenas en la ventanilla
      #endif
      vec4 t0 = texture2D(tDiffuse, uv), bl = texture2D(tBloom, uv);
      vec3 gl = bl.rgb * bl.a;             // el bloom se suma acá (antes eran dos pasadas más a resolución completa)
      #ifdef NITIDO
        gl *= mix(uNit.z, 1.0, clamp(-t0.a, 0.0, 1.0));      // halo contenido; el menú y el tablero conservan el suyo
      #endif
      float disp = clamp(-t0.a, 0.0, 1.0), own = 1.0 - clamp(t0.a, 0.0, 1.0);
      vec3 c = grab(uv, t0.rgb, own, disp) + gl;

      #ifdef CASCO
        vec2 n = p / vec2(0.5 * uAspect, 0.5); n.y /= n.y > 0.0 ? 1.03 : 1.12; n.x /= 1.015;
        float e = pow(pow(abs(n.x), 4.2) + pow(abs(n.y), 4.2), 1.0 / 4.2);       // 1 = borde de la visera
        // reflejo limpio de las luces más fuertes, del lado de adentro de la visera
        vec2 ruv = 0.5 + (uv - 0.5) * vec2(-0.62, 0.72) + uSway;
        vec3 rf = texture2D(tGlow1, ruv).rgb + 0.5 * texture2D(tGlow2, ruv).rgb;
        c += rf * uReflex * smoothstep(0.35, 1.0, e) * (1.0 - disp);
        c *= texture2D(tEye, vec2(0.5)).r * vec3(0.955, 1.0, 1.02);
        // túnel por fuerza g: el borde pierde color y luz; el centro y el display quedan
        float tn = uTunnel * smoothstep(0.16, 0.92, length(p * vec2(0.86, 1.0) - vec2(0.0, 0.02))) * (1.0 - disp);
        c = mix(c, vec3(lum(c)), min(tn * 1.15, 0.92)) * (1.0 - 0.90 * tn);
        // marco: oscuro, pulido, con un filo fino de luz
        float fr = smoothstep(0.985, 1.035, e) * uFrame;
        vec3 fc = vec3(0.0012, 0.0020, 0.0034) + rf * 0.10 * smoothstep(1.25, 1.0, e);
        c = mix(c, fc, fr);
        c += (uTone * 0.55 + vec3(0.07, 0.05, 0.12)) * uFrame * (0.13 * exp(-sq((e - 1.012) / 0.0050)) + 0.022 * exp(-abs(e - 1.012) * 22.0));
      #endif

      #ifdef FOSFORO
        vec3 ps = texture2D(tPersist, uv).rgb;
        c += max(ps - 0.6 * c, 0.0) * uPersist * (1.0 - disp) * (1.0 - own);
        // haz de vector: los fondos apagados bajan, las líneas quedan; verdes y cianes rinden un poco más
        float L = lum(c);
        c *= mix(1.0, mix(0.62, 1.06, smoothstep(0.004, 0.10, L)), 1.0 - disp);
        c = mix(c, vec3(0.10, 1.05, 0.72) * L, 0.10 * (1.0 - disp));
      #endif

      #ifdef RETRO
        // luma algo blanda y croma ancha y corrida, como una señal analógica sana
        // el display recibe casi el mismo tratamiento que el menú: sin eso parece pintado encima
        float s = uSoft * (1.0 - 0.4 * disp) * uRes.z * uRes.y / 900.0;
        vec3 l1 = texture2D(tDiffuse, uv - vec2(1.3 * s, 0.0)).rgb + gl, r1 = texture2D(tDiffuse, uv + vec2(1.3 * s, 0.0)).rgb + gl;
        float still = 1.0 - (1.0 - own) * smoothstep(0.0, 0.03, uStreak * smoothstep(0.20, 0.95, length((uv - uFocus) * vec2(uAspect, 1.0))));   // donde hay estrías ya está blando
        float y = mix(lum(c), 0.5 * (lum(l1) + lum(r1)), 0.55 * still);
        float bs = uBleed * s;
        vec3 ch = 0.30 * texture2D(tDiffuse, uv - vec2(7.0 * bs, 0.0)).rgb + 0.30 * texture2D(tDiffuse, uv - vec2(3.5 * bs, 0.0)).rgb + 0.60 * gl + 0.22 * c + 0.18 * r1;
        // la croma corrida solo suma color: nunca deja un borde más oscuro que el fondo (parecería suciedad)
        vec3 a0 = y * c / max(lum(c), 1e-4);
        c = mix(a0, max(y + ch - lum(ch), a0 * 0.92), 0.75 * still * (1.0 - 0.3 * disp));
        #ifdef ECO
          // multitrayecto: la misma señal llega otra vez, rebotada y más tarde. La copia va y viene, y cambia de distancia
          { float ex = 0.021 + 0.011 * sin(turn(4.0)) + 0.003 * sin(turn(11.0)), ew = 0.34 + 0.20 * sin(turn(7.0)) + 0.08 * sin(turn(17.0));
            vec4 e1 = texture2D(tDiffuse, uv - vec2(ex, 0.0)), e2 = texture2D(tDiffuse, uv - vec2(ex * 2.2, 0.0));      // alfa negativo = texto o instrumento: no hace eco
            c += (min(e1.rgb, 1.2) * ew * (1.0 - clamp(-e1.a, 0.0, 1.0)) + min(e2.rgb, 1.2) * ew * 0.45 * (1.0 - clamp(-e2.a, 0.0, 1.0))) * vec3(0.90, 0.80, 1.0) * (1.0 - 0.85 * disp) * uLive
              * (1.0 - uSel * smoothstep(0.55, 0.42, vUv.x) * smoothstep(0.70, 0.80, vUv.y)); }      // ni sobre el selector rápido, mientras está
        #endif
        // halación cálida alrededor de las luces
        c += (texture2D(tGlow1, uv).rgb * 0.7 + texture2D(tGlow2, uv).rgb) * vec3(1.0, 0.72, 0.55) * uWarm * (1.0 - 0.3 * disp);
      #endif

      #ifdef ONBOARD
        // sensor chico con gran angular: realce de bordes, exposición automática que respira, y en movimiento lo oscuro se parte en bloques
        vec2 ox = vec2(1.4 * uRes.z, 0.0), oy = vec2(0.0, 1.4 * uRes.w);
        vec3 nb = 0.25 * (texture2D(tDiffuse, uv + ox).rgb + texture2D(tDiffuse, uv - ox).rgb + texture2D(tDiffuse, uv + oy).rgb + texture2D(tDiffuse, uv - oy).rgb);
        #ifdef PEZ
          c = mix(c, nb + gl, 0.35 * uLive * (1.0 - disp));      // el centro va muy ampliado: ahí el realce marcaría los escalones
        #else
          c += clamp(t0.rgb - nb, -0.05, 0.25) * 0.55 * (1.0 - disp);
        #endif
        float bz = floor(uRes.y / 75.0), bq = uAmtB * (1.0 - own) * (1.0 - smoothstep(0.007, 0.028, lum(max(c, nb))));
        if (bq > 0.01) {
          vec2 b0 = (floor(uv * uRes.xy / bz) + 0.5) * bz * uRes.zw, bh = 0.25 * bz * uRes.zw;
          vec3 bk = 0.25 * (texture2D(tDiffuse, b0 + bh).rgb + texture2D(tDiffuse, b0 - bh).rgb + texture2D(tDiffuse, b0 + bh * vec2(1.0, -1.0)).rgb + texture2D(tDiffuse, b0 + bh * vec2(-1.0, 1.0)).rgb);
          c = mix(c, min(bk, 0.020) + gl, bq * 0.65);
        }
        #ifdef BLOQUES
          // enlace digital temprano: los bloques que no llegan quedan congelados en el último cuadro bueno, y vuelven de a uno. Cerca de donde
          // va el auto se pierden menos y vuelven antes
          if (uGate > 0.01) {
            vec2 gr = vec2(floor(20.0 * uAspect), 20.0), cl = floor(vUv * gr); float near = exp(-sq(length((vUv - uFocus) * vec2(uAspect, 1.0)) / 0.26));
            float fz = step(h2(cl + uSeed * 7.0), uGate * (0.68 - 0.48 * near)) * (1.0 - disp);      // siempre queda viva la tercera parte, y casi todo el centro
            vec2 sb = (floor(uv * gr * 6.0) + 0.5) / (gr * 6.0);
            c = mix(c, texture2D(tHold, sb).rgb * 0.92 + 0.6 * gl, fz);
          }
        #endif
        c *= texture2D(tEye, vec2(0.5)).r;
      #endif
      #ifdef TUBO
        // 240 renglones por campo: la imagen se lee por renglón; rojo y azul no convergen del todo hacia los costados
        float lp = max(2.0, floor(uRes.y / 240.0 + 0.5)), ly = gl_FragCoord.y / lp, lf = fract(ly) - 0.5;
        vec2 lu = vec2(uv.x, uv.y - lf * lp * uRes.w), cv = vec2((vUv.x - 0.5) * 0.0032 * (1.0 - 0.7 * disp), 0.0), q4 = vec2(0.0, 0.25 * lp * uRes.w);
        vec3 ln = 0.5 * (texture2D(tDiffuse, lu + q4).rgb + texture2D(tDiffuse, lu - q4).rgb);
        ln.r = 0.5 * (texture2D(tDiffuse, lu + cv + q4).r + texture2D(tDiffuse, lu + cv - q4).r); ln.b = 0.5 * (texture2D(tDiffuse, lu - cv + q4).b + texture2D(tDiffuse, lu - cv - q4).b);
        float str = smoothstep(0.0, 0.03, uStreak * smoothstep(0.20, 0.95, length((uv - uFocus) * vec2(uAspect, 1.0)))) * (1.0 - own);
        c = mix(ln + gl, c, 0.75 * str);
        c += (texture2D(tGlow1, uv).rgb * 0.45 + texture2D(tGlow2, uv).rgb * 0.35) * 0.35;      // el fósforo desborda
      #endif
      #ifdef NOCTURNO
        c += (texture2D(tGlow1, uv).rgb * 0.5 + texture2D(tGlow2, uv).rgb * 1.1) * 0.55 * (1.0 - 0.6 * disp);      // halo ancho alrededor de cada luz
        c += max(texture2D(tPersist, uv).rgb - 0.6 * c, 0.0) * (1.0 - disp) * (1.0 - own);
      #endif
      #ifdef ANAMORFICO
        // hacia los costados el mundo pierde foco en óvalos parados; lo propio (auto, menú) queda nítido
        float eb = uAmtB * smoothstep(0.55, 1.05, abs(p.x) / (0.5 * uAspect)) * (1.0 - own) * uRes.y / 900.0;
        if (eb > 0.02) {
          vec3 s8 = c; for (int i = 0; i < 10; i++) { float a = float(i) * 2.399963, q = sqrt((float(i) + 0.5) / 10.0); s8 += texture2D(tDiffuse, uv + vec2(cos(a) * 3.6, sin(a) * 7.0) * q * eb * uRes.zw).rgb + gl; }
          c = s8 / 11.0;
        }
        vec3 fl = texture2D(tStreak, uv).rgb; c += mix(fl, lum(fl) * vec3(1.05, 0.95, 1.10), 0.45) * uAmtA * (1.0 - 0.7 * disp);
      #endif

      #if defined(FILO) || defined(AMPLIO)
        {
          vec2 ax = vec2(uRes.z, 0.0), ay = vec2(0.0, uRes.w); vec3 nb = 0.25 * (texture2D(tDiffuse, uv + ax).rgb + texture2D(tDiffuse, uv - ax).rgb + texture2D(tDiffuse, uv + ay).rgb + texture2D(tDiffuse, uv - ay).rgb);
          #ifdef FILO
            c += clamp(t0.rgb - nb, -0.10, 0.50) * 1.15 * (1.0 - 0.6 * disp);
            c += t0.rgb * smoothstep(0.25, 1.2, lum(t0.rgb)) * 0.8 * (1.0 - disp);      // el neón, al blanco en el centro
          #else
            c += clamp(t0.rgb - nb, -0.05, 0.25) * 0.60 * (1.0 - disp);
          #endif
        }
      #endif
      #ifdef BETACAM
        // menos lo que es parejo a lo ancho: una línea acostada no hace velo, solo hacen columna las luces sueltas y las paradas
        { vec3 fl = vec3(0.0); for (int i = 0; i < 6; i++) fl += texture2D(tStreak, uv + vec2((float(i) - 2.5) * 0.052, 0.0)).rgb;
          vec3 sm = max(texture2D(tStreak, uv).rgb - fl * 0.158, 0.0) * vec3(1.05, 0.86, 0.96) * uAmtA * uLive; c += sm / (1.0 + 6.0 * lum(sm)) * (1.0 - 0.85 * disp); }    // la columna entera del sensor se carga con cada luz fuerte
      #endif
      #ifdef RADAR
        float late = lum(texture2D(tPersist, uv).rgb); late = max(late - 0.35 * lum(c), 0.0) * uPersist * (1.0 - disp) * (1.0 - own);
      #endif
      #ifdef VECTORIAL
        {
          // solo aristas: queda lo que es más claro que lo que tiene a los dos lados. Donde lo es en las cuatro direcciones hay un vértice: el haz se demora y brilla de más
          float R = 2.6 * uRes.y / 900.0, l0 = lum(t0.rgb), hm = 0.0, hn = 9.0;
          for (int i = 0; i < 4; i++) { float a = float(i) * 0.78539816; vec2 o = vec2(cos(a), sin(a)) * R * uRes.zw; float h = l0 - max(lum(texture2D(tDiffuse, uv + o).rgb), lum(texture2D(tDiffuse, uv - o).rgb)); hm = max(hm, h); hn = min(hn, h); }
          float ed = smoothstep(0.0015, 0.030, hm), vx = smoothstep(0.03, 0.25, hn), keep = max(disp, 0.0);
          vec3 q = max(c - gl, 0.0), hot = q / max(max(q.r, max(q.g, q.b)), 1e-3);
          q = q * mix(uFill, 1.25, ed) + hot * ed * 0.12 + (hot * 0.5 + 0.5) * vx * 1.1;
          q += max(texture2D(tPersist, uv).rgb - 0.6 * q, 0.0) * 0.35 * uPersist * (1.0 - own) + gl * 0.42;
          c = mix(q, c, keep);
        }
      #endif
      #ifdef NITIDO
        {
          vec2 ax = vec2(uRes.z, 0.0), ay = vec2(0.0, uRes.w);
          vec3 nb = 0.25 * (texture2D(tDiffuse, uv + ax).rgb + texture2D(tDiffuse, uv - ax).rgb + texture2D(tDiffuse, uv + ay).rgb + texture2D(tDiffuse, uv - ay).rgb);
          c += clamp(t0.rgb - nb, -0.08, 0.45) * uNit.x * (1.0 - 0.6 * disp);
          c += t0.rgb * smoothstep(0.25, 1.2, lum(t0.rgb)) * uNit.y * (1.0 - disp);      // el neón, al blanco en el centro
          if (uNit.w > 0.0) {      // contraste local: lo apenas más claro que su alrededor se despega
            float R = 9.0 * uRes.y / 900.0; vec2 a = vec2(0.7, 0.7) * R * uRes.zw, b = vec2(0.7, -0.7) * R * uRes.zw;
            float m = 0.25 * (lum(texture2D(tDiffuse, uv + a).rgb) + lum(texture2D(tDiffuse, uv - a).rgb) + lum(texture2D(tDiffuse, uv + b).rgb) + lum(texture2D(tDiffuse, uv - b).rgb)), l = lum(t0.rgb);
            c *= 1.0 + uNit.w * clamp((l - m) / (l + m + 0.02), -0.35, 0.45) * (1.0 - disp);
          }
        }
      #endif

      gl_FragColor = vec4(max(c, 0.0), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>

      #ifdef FILO
        { vec3 g = max(gl_FragColor.rgb - 0.022, 0.0) * 1.05; float L = dot(g, vec3(0.30, 0.59, 0.11)); g = mix(vec3(L), g, 1.12); g = mix(g, g * g * (3.0 - 2.0 * g), 0.30) * 1.06; gl_FragColor.rgb = max(g, 0.0); }      // negro absoluto
      #endif
      #ifdef NITIDO
        { vec3 g = max(gl_FragColor.rgb - uGrad.x * (1.0 - disp), 0.0) * uGrad.w; float L = dot(g, vec3(0.30, 0.59, 0.11)); g = max(mix(vec3(L), g, uGrad.z), 0.0); g = min(g, 1.0); g = mix(g, g * g * (3.0 - 2.0 * g), uGrad.y);
          gl_FragColor.rgb = g + (h2(gl_FragCoord.xy) - 0.5) * 0.0045 * smoothstep(0.0, 0.02, L); }      // trama fija de menos de un nivel: los degradados oscuros no hacen escalones
      #endif
      #ifdef ONBOARD
        { vec3 g = gl_FragColor.rgb; g = mix(vec3(dot(g, vec3(0.30, 0.59, 0.11))), g, 0.78) * vec3(1.03, 1.0, 1.02);
          g = g * 0.965 + vec3(0.020, 0.018, 0.023);
          float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) + 0.02, 0.34), v = length(p / vec2(0.62 * uAspect, 0.66));
          g *= (1.0 - 0.62 * smoothstep(0.55, 1.12, v)) * (1.0 - smoothstep(-0.035, 0.012, cx)); gl_FragColor.rgb = g; }
      #endif
      #ifdef TUBO
        { vec3 g = gl_FragColor.rgb; g = mix(vec3(dot(g, vec3(0.30, 0.59, 0.11))), g, 1.10) * vec3(1.05, 1.0, 0.965); g = max(g, 0.0); float L = max(g.r, max(g.g, g.b));
          float bw = mix(0.26, 0.52, smoothstep(0.05, 0.95, L)), beam = exp(-sq(lf / bw) * 0.5);      // el haz engorda con la luz
          vec3 ag = 1.0 + 0.20 * cos((gl_FragCoord.x + vec3(0.0, 1.0, 2.0)) * 2.0943951) * smoothstep(0.05, 0.25, L);      // rejilla: tiras verticales
          g *= mix(1.0, beam * mix(1.62, 1.12, smoothstep(0.05, 0.95, L)), 0.80 - 0.25 * disp) * ag;
          float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.002, 0.030); gl_FragColor.rgb = g * (1.0 - smoothstep(-0.005, 0.002, cx)); }
      #endif
      #ifdef NOCTURNO
        { vec3 g = gl_FragColor.rgb; float L = dot(g, mix(vec3(0.46, 0.40, 0.14), vec3(0.22, 0.66, 0.12), own)), red = clamp((g.r - max(g.g, g.b)) * 1.6 - 0.25, 0.0, 1.0);
          float x = 1.0 - pow(1.0 - min(L, 1.0), 2.1);                          // ganancia: lo oscuro sube, las luces se achatan
          vec2 gp = floor(gl_FragCoord.xy / max(1.0, floor(uRes.y / 700.0))); float t = floor(uTime * 24.0);
          float n = fract(sin(dot(gp + fract(t * 0.6180) * 97.0, vec2(12.9898, 78.233))) * 43758.5453) + fract(sin(dot(gp - fract(t * 0.7548) * 61.0, vec2(39.346, 11.135))) * 24634.634) - 1.0;
          x += n * uAmtA * (1.0 - 0.75 * x) * (1.0 - 0.7 * disp);
          vec3 k = mix(vec3(0.040, 0.034, 0.058), vec3(0.66, 0.61, 0.76), smoothstep(0.0, 0.70, x)); k = mix(k, vec3(1.0, 0.975, 0.985), smoothstep(0.62, 1.0, x));
          k = mix(k, vec3(1.0, 0.30, 0.18) * (0.35 + 0.65 * x), red * 0.75);     // el rojo de los frenos es lo único que conserva su color
          gl_FragColor.rgb = max(k, 0.0) * (1.0 - 0.42 * smoothstep(0.45, 1.1, length(p / vec2(0.62 * uAspect, 0.62)))); }
      #endif
      #ifdef AMBAR
        // una sola tinta: cinco tonos y trama fija a la pantalla. El valor sale del canal más fuerte: así un freno rojo no se pierde
        { vec3 g = gl_FragColor.rgb; float P = max(1.0, floor(uRes.y / 450.0 + 0.5)), v = mix(dot(g, vec3(0.30, 0.59, 0.11)), max(g.r, max(g.g, g.b)), 0.55 * (1.0 - own));      // en lo propio manda la luma: la barra del menú no se come la letra
          v = pow(smoothstep(0.045, 0.86, v), 0.82);
          vec2 q = mod(floor(gl_FragCoord.xy / P), 4.0), q2 = mod(q, 2.0), qh = floor(q / 2.0);
          float b2 = abs(q2.x - q2.y) * 2.0 + q2.y, bh = abs(qh.x - qh.y) * 2.0 + qh.y;      // Bayer 4 x 4
          float th = (b2 * 4.0 + bh + 0.5) / 16.0, qv = floor(v * 4.0 + th) / 4.0;
          v = mix(v, qv, uAmtA * (1.0 - 0.65 * disp));
          vec3 k = mix(vec3(0.020, 0.010, 0.006), vec3(0.56, 0.235, 0.050), smoothstep(0.0, 0.50, v)); k = mix(k, vec3(1.0, 0.63, 0.24), smoothstep(0.40, 0.80, v)); k = mix(k, vec3(1.0, 0.88, 0.68), smoothstep(0.80, 1.0, v));
          gl_FragColor.rgb = k; }
      #endif
      #ifdef ANAMORFICO
        { vec3 g = gl_FragColor.rgb; float L = dot(g, vec3(0.30, 0.59, 0.11)); g = mix(vec3(L), g, 0.92);
          g = mix(g, g * g * (3.0 - 2.0 * g), 0.38) + vec3(0.012, 0.009, 0.018) * (1.0 - L); g *= mix(vec3(0.98, 0.96, 1.05), vec3(1.05, 1.0, 0.94), smoothstep(0.1, 0.8, L));
          gl_FragColor.rgb = g * (1.0 - 0.38 * smoothstep(0.50, 1.15, length(p / vec2(0.60 * uAspect, 0.70)))); }
      #endif

      #ifdef RETRO
        vec3 g = gl_FragColor.rgb;
        g = mix(vec3(dot(g, vec3(0.30, 0.59, 0.11))), g, 0.90) * vec3(1.13, 1.06, 1.00) + vec3(0.030, 0.026, 0.034) * (1.0 - g);
        // píxeles: celdas de uPitch x uPitch px fijas a la pantalla (franjas rojo-verde-azul a lo ancho, líneas a lo alto, una
        // sola grilla para las dos). De media vale 1: no oscurece. Los negros quedan lisos; en el display, algo más suave
        vec2 cell = gl_FragCoord.xy * 6.2831853 / uPitch;
        vec3 tri = 1.0 + 0.15 * uPix * cos(cell.x - vec3(0.0, 2.0943951, 4.1887902));
        float row = 1.0 + (0.17 * uPix + 0.5 * uLines) * cos(cell.y);
        g *= mix(vec3(1.0), tri * row, (1.0 - 0.25 * disp) * smoothstep(0.04, 0.20, max(g.r, max(g.g, g.b))));
        #ifdef SENAL
          g = mix(g, vec3(dot(g, vec3(0.30, 0.59, 0.11))), 0.85 * brk * (1.0 - disp)) * (1.0 + 0.10 * uAmtA);      // en el corte se pierde el color, no la luz: nada destella. Lo blando se compensa con ganancia
          g += (h2(floor(gl_FragCoord.xy * vec2(0.5, 1.0)) + fract(floor(uTime * 15.0) * 0.618) * 91.0) - 0.5) * (0.020 * uAmtA + 0.05 * brk) * (1.0 - 0.7 * disp);
        #endif
        #ifdef MOTOR
          { float b = 0.5 + 0.5 * sin(vUv.y * uMotor.y - uMotor.x), b2 = 0.5 + 0.5 * sin(vUv.y * uMotor.y * 0.37 + uMotor.x * 0.61);      // interferencia del encendido: bandas anchas y suaves que suben con las vueltas
            float w = uMotor.z * (1.0 - 0.7 * disp); g *= 1.0 + w * (0.55 * b * b - 0.24 + 0.14 * b2); g += vec3(0.052, 0.038, 0.058) * b * b * (0.6 + 0.4 * b2) * w; }
        #endif
        #ifdef TONO
          { // la croma se desfasa: el color rota despacio y vuelve. El verde y el celeste no entran
            float Y = dot(g, vec3(0.299, 0.587, 0.114)), I = dot(g, vec3(0.596, -0.274, -0.322)), Q = dot(g, vec3(0.211, -0.523, 0.312)), C = cos(uTono), S = sin(uTono), i2 = I * C - Q * S, q2 = I * S + Q * C;
            vec3 h = max(vec3(Y + 0.956 * i2 + 0.621 * q2, Y - 0.272 * i2 - 0.647 * q2, Y - 1.106 * i2 + 1.703 * q2), 0.0); h.g = min(h.g, 0.5 * (h.r + h.b)); g = mix(h, g, 0.6 * disp); }
        #endif
        #ifdef BETACAM
          g = mix(g, g * g * (3.0 - 2.0 * g), 0.22) * vec3(0.95, 0.985, 1.02);      // video de exteriores: más contraste y menos cálido
        #endif
        #ifdef KINE
          { float v = mix(dot(g, vec3(0.30, 0.59, 0.11)), max(g.r, max(g.g, g.b)), 0.50 * (1.0 - own)), row2 = 1.0 + 0.10 * cos(cell.y) * smoothstep(0.05, 0.4, v) * (1.0 - 0.5 * disp);
            v = pow(max(v * 1.04 - 0.012, 0.0), 0.92) * row2; v += (h2(gl_FragCoord.xy + fract(floor(uTime * 24.0) * 0.618) * 71.0) - 0.5) * 0.014 * (1.0 - disp);
            g = mix(vec3(0.020, 0.018, 0.021), vec3(0.965, 0.935, 0.880), clamp(v, 0.0, 1.0)) * (1.0 - 0.50 * smoothstep(0.50, 1.12, length(p / vec2(0.60 * uAspect, 0.64)))); }
        #endif
        gl_FragColor.rgb = g;              // a pantalla completa: sin marco ni viñeta
      #endif
      #ifdef RADAR
        {
          vec3 g = gl_FragColor.rgb; float v = mix(dot(g, vec3(0.30, 0.59, 0.11)), max(g.r, max(g.g, g.b)), 0.45 * (1.0 - own)), z = clamp(late * 2.3, 0.0, 0.62);
          v = smoothstep(0.015, 1.0, v * 1.12);
          // barrido: una vuelta cada 7,5 s; lo que toca sube un poco y se apaga despacio
          vec2 q = (uv - uFocus) * vec2(uAspect, 1.0); float d = fract(atan(q.y, q.x) * 0.15915494 + uTime / 7.5), sw = smoothstep(0.0, 0.012, d) * exp(-d * 5.5) * smoothstep(0.05, 0.35, length(q)) * uLive * (1.0 - disp) * (1.0 - own);
          vec3 k = vec3(0.90, 0.93, 1.0) * v * (1.0 + 0.30 * sw) + vec3(1.0, 0.56, 0.20) * z * (1.0 - v) + vec3(0.050, 0.034, 0.022) * sw + vec3(0.010, 0.009, 0.012);
          float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.004, 0.060); gl_FragColor.rgb = k * (1.0 - smoothstep(-0.006, 0.003, cx)) * (1.0 - 0.30 * smoothstep(-0.26, 0.0, cx));
        }
      #endif
      #ifdef VECTORIAL
        { vec3 g = gl_FragColor.rgb; g = max(g - 0.010, 0.0); float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.004, 0.045); gl_FragColor.rgb = g * (1.0 - smoothstep(-0.006, 0.003, cx)); }
      #endif
      #ifdef FOSFORO
        vec3 gm = 1.0 + uGrille * cos((gl_FragCoord.x + vec3(0.0, 1.0, 2.0)) * 2.0943951);
        gl_FragColor.rgb *= mix(vec3(1.0), gm, (1.0 - disp) * smoothstep(0.06, 0.30, max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b))));   // solo en lo iluminado: los negros quedan lisos
        float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.004, 0.045);
        gl_FragColor.rgb *= (1.0 - smoothstep(-0.006, 0.003, cx)) * (1.0 - 0.22 * smoothstep(-0.22, 0.0, cx));
        #ifdef MONITOR
          { vec3 g = gl_FragColor.rgb; float v = mix(dot(g, vec3(0.30, 0.59, 0.11)), max(g.r, max(g.g, g.b)), 0.50 * (1.0 - own)), P = max(3.0, floor(uRes.y / 300.0 + 0.5));
            v = pow(v, 0.94) * (1.0 + 0.16 * cos(gl_FragCoord.y * 6.2831853 / P) * smoothstep(0.03, 0.30, v) * (1.0 - 0.4 * disp));
            float c2 = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.006, 0.12);
            gl_FragColor.rgb = (vec3(0.012, 0.012, 0.015) + vec3(0.90, 0.93, 1.0) * v) * (1.0 - smoothstep(-0.008, 0.004, c2)) * (1.0 - 0.40 * smoothstep(0.55, 1.10, length(p / vec2(0.62 * uAspect, 0.66)))); }
        #endif
      #endif
      #ifdef VIVO
        if (uLive > 0.01) {
          // gráfica de la casa: esquinas de cuadro, regla de velocidad con su marca, y el lateral en una fila de puntos. Sin una letra
          vec2 hb = vec2(0.5 * uAspect, 0.5) - vec2(0.115, 0.095), q = abs(p) - hb; float px = uRes.w, o = 0.0, w = max(0.0011, 0.8 * px);
          o += (step(abs(q.x), w) * step(-0.030, q.y) * step(q.y, w) + step(abs(q.y), w) * step(-0.030, q.x) * step(q.x, w)) * 0.55;
          vec2 r = p - vec2(-hb.x + 0.030, -hb.y + 0.030); float n = r.x / 0.0075, i = floor(n);
          if (i >= 0.0 && i < 40.0 && r.y > 0.0) { float tall = mod(i, 10.0) < 0.5 ? 0.017 : 0.010, on = step(i, uTele.x * 40.0); o += step(fract(n), 0.34) * step(r.y, tall) * mix(0.20, 0.85, on); }
          vec2 l = p - vec2(hb.x - 0.030 - 0.135, -hb.y + 0.030); float m = l.x / 0.015, j = floor(m);
          if (j >= 0.0 && j < 9.0) { float hit = 1.0 - smoothstep(0.4, 1.0, abs(j - 4.0 - uTele.y * 4.0)); o += (1.0 - smoothstep(0.0024, 0.0024 + px, length(vec2((fract(m) - 0.5) * 0.015, l.y - 0.006)))) * mix(0.25, 1.0, hit); }
          float tl = step(length(p - vec2(hb.x - 0.028, hb.y - 0.026)), 0.0050);     // la luz de cámara al aire: fija
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.93, 0.91, 0.95), clamp(o, 0.0, 1.0) * 0.72 * uLive); gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.42, 0.14), tl * 0.9 * uLive);
        }
      #endif
      #ifdef PEZ
        { float e = length(p / uCirc) * uLive;      // el círculo de la lente; con el menú a la vista se abre. Va al final: lo de afuera es negro, sin señal
          gl_FragColor.rgb *= (1.0 - 0.55 * smoothstep(0.66, 1.0, e)) * (1.0 - smoothstep(0.985, 1.020, e)); }
      #endif
      #ifdef DERIVA
        gl_FragColor.rgb *= smoothstep(-0.001, 0.003, uv.x) * smoothstep(1.001, 0.997, uv.x);
      #endif
    }`;

  function createLens(THREE, addons, renderer, bloom, msRT, fx, tone) {
    const VS ='varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const g1 = bloom.renderTargetsVertical[1].texture, g2 = bloom.renderTargetsVertical[2].texture;
    const u = {
      tDiffuse: { value: msRT.texture }, tBloom: { value: bloom.renderTargetsHorizontal[0].texture }, tGlow1: { value: g1 }, tGlow2: { value: g2 }, tEye: { value: null }, tPersist: { value: null },
      uRes: { value: new THREE.Vector4(1, 1, 1, 1) }, uFocus: { value: new THREE.Vector2(0.5, 0.5) }, uAspect: { value: 1.6 }, uBarrel: { value: 0 },
      uStreak: { value: 0 }, uChroma: { value: 0 }, uCA: { value: 0 }, uTone: { value: tone },
      uTunnel: { value: 0 }, uFrame: { value: 1 }, uReflex: { value: 0 }, uSway: { value: new THREE.Vector2() },
      uSoft: { value: 1 }, uBleed: { value: 1 }, uWarm: { value: 0 }, uLines: { value: 0 }, uPix: { value: 0 }, uPitch: { value: 3 }, uPersist: { value: 0 }, uGrille: { value: 0 },
      uAmtA: { value: 0 }, uAmtB: { value: 0 }, uTime: { value: 0 }, tStreak: { value: null }, uGate: { value: 0 }, uLive: { value: 1 }, uTele: { value: new THREE.Vector3() },
      uCirc: { value: new THREE.Vector2(1, 1) }, uTilt: { value: new THREE.Vector2() }, uMotor: { value: new THREE.Vector3(0, 12, 0) }, uPose: { value: new THREE.Vector4(0, 0, 0, 1) }, uTono: { value: 0 }, uSeed: { value: 0 }, uSel: { value: 0 }, tHold: { value: null }, uFill: { value: 0.05 }, uNit: { value: new THREE.Vector4() }, uGrad: { value: new THREE.Vector4(0, 0, 1, 1) },
    };
    const mk = (fs, uniforms, defines) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, defines: defines || {}, depthTest: false, depthWrite: false });
    const mats = {};
    for (const k in LENTES) mats[k] = mk(LENS_FS, u, Object.fromEntries((LENTES[k].def || []).map((d) => [d, 1])));
    const rt = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });

    // ojo: 1x1 que sigue despacio a la luz media del cuadro (bandas del bloom + imagen), acotado: nunca un destello
    const eye = [rt(1, 1), rt(1, 1)];
    const eyeMat = mk(`uniform sampler2D tDiffuse, tPrev; uniform float uK, uAmt; uniform vec2 uLim; varying vec2 vUv;
      void main(){ float s = 0.0;
        for (int y = 0; y < 6; y++) for (int x = 0; x < 10; x++) s += min(dot(texture2D(tDiffuse, (vec2(float(x), float(y)) + 0.5) / vec2(10.0, 6.0)).rgb, vec3(0.3, 0.5, 0.2)), 1.0);
        float want = clamp(pow(0.075 / max(s / 60.0, 0.004), uAmt), uLim.x, uLim.y);
        gl_FragColor = vec4(mix(texture2D(tPrev, vec2(0.5)).r, want, uK)); }`,
    { tDiffuse: { value: bloom.renderTargetsVertical[3].texture }, tPrev: { value: null }, uK: { value: 1 }, uAmt: { value: 0.3 }, uLim: { value: new THREE.Vector2(0.72, 1.30) } });

    // último cuadro que llegó bien (enlace digital)
    const hold = rt(1, 1), holdMat = mk('uniform sampler2D tIn; varying vec2 vUv; void main(){ gl_FragColor = vec4(min(texture2D(tIn, vUv).rgb, 4.0), 1.0); }', { tIn: { value: msRT.texture } });
    let holdT = 0;

    // destello anamórfico: dos pasadas horizontales sobre una copia chica de las luces, la segunda con pasos más largos
    const stk = [rt(1, 1), rt(1, 1)];
    const stkMat = mk(`uniform sampler2D tIn; uniform float uStep, uCut, uFall; uniform vec2 uDir; varying vec2 vUv;
      void main(){ vec3 c = vec3(0.0); float w = 0.0, x0 = dot(vUv, uDir);
        for (int i = -8; i <= 8; i++) { float k = exp(-abs(float(i)) * uFall), x = x0 + float(i) * uStep; w += k;
          c += max(texture2D(tIn, vUv + uDir * (x - x0)).rgb - uCut, 0.0) * k * smoothstep(-0.01, 0.06, x) * smoothstep(1.01, 0.94, x); }      // lo de afuera del cuadro no aporta
        gl_FragColor = vec4(c / w, 1.0); }`, { tIn: { value: null }, uStep: { value: 0 }, uCut: { value: 0 }, uFall: { value: 0.30 }, uDir: { value: new THREE.Vector2(1, 0) } });

    // fósforo: a un tercio de resolución, máximo entre las luces de ahora y lo anterior que se va apagando. Las luces se toman de
    // los niveles borrosos del bloom: nítidas, a 300 km/h dejarían un peine de copias (una por cuadro) en vez de una estela
    const per = [rt(1, 1), rt(1, 1)];
    const perMat = mk(`uniform sampler2D tG0, tG1, tMask, tPrev; uniform vec3 uDecay; varying vec2 vUv;
      void main(){ vec3 c = texture2D(tG0, vUv).rgb * 0.8 + texture2D(tG1, vUv).rgb * 1.7;
        c *= 0.55 / max(0.55, max(c.r, max(c.g, c.b)));               // tope: las luces de freno cercanas no tapan la vista
        c = c * clamp(texture2D(tMask, vUv).a, 0.0, 1.0);          // el auto propio y el display no dejan rastro
        gl_FragColor = vec4(max(c, texture2D(tPrev, vUv).rgb * uDecay - 0.0003), 1.0); }`,
    { tG0: { value: g1 }, tG1: { value: g2 }, tMask: { value: msRT.texture }, tPrev: { value: null }, uDecay: { value: new THREE.Vector3() } });

    const quad = bloom.fsQuad;
    const pass = (r, m, to) => { r.setRenderTarget(to); quad.material = m; quad.render(r); };
    // mismas pasadas que UnrealBloomPass.render, salvo la mezcla final sobre la imagen (la hace la lente)
    const DX = new THREE.Vector2(1, 0), DY = new THREE.Vector2(0, 1);
    function runBloom(r) {
      const hp = bloom.highPassUniforms, cu = bloom.compositeMaterial.uniforms;
      hp.tDiffuse.value = msRT.texture; hp.luminosityThreshold.value = bloom.threshold;
      pass(r, bloom.materialHighPassFilter, bloom.renderTargetBright);
      let from = bloom.renderTargetBright;
      for (let i = 0; i < bloom.nMips; i++) {
        const m = bloom.separableBlurMaterials[i], h = bloom.renderTargetsHorizontal[i], v = bloom.renderTargetsVertical[i];
        m.uniforms.colorTexture.value = from.texture; m.uniforms.direction.value = DX; pass(r, m, h);
        m.uniforms.colorTexture.value = h.texture; m.uniforms.direction.value = DY; pass(r, m, v);
        from = v;
      }
      cu.bloomStrength.value = bloom.enabled ? bloom.strength : 0; cu.bloomRadius.value = bloom.radius; cu.bloomTintColors.value = bloom.bloomTintColors;
      pass(r, bloom.compositeMaterial, bloom.renderTargetsHorizontal[0]);
    }
    let id = 'limpio', Z = LENTES.limpio, fresh = true, W = 1, H = 1, flip = 0;
    const of = (v, d) => (v === undefined ? d : v), knob = (v) => (typeof v === 'string' ? fx[v] : v);
    const L = {
      enabled: true, needsSwap: false, clear: false, renderToScreen: false, dt: 0.016, speed: 0, u, live: 1, gate: 0, sig: 0, rpm: 0, tilt: [0, 0, 0], phase: 0,     // live: 1 manejando, 0 con el menú
      get id() { return id; },
      get opt() { return Z; },
      set(next) {
        if (!mats[next]) next = 'limpio';
        if (next === id) return;
        if (Z.lag) { per[0].dispose(); per[1].dispose(); }
        if (Z.streak) { stk[0].dispose(); stk[1].dispose(); }
        if (Z.hold) hold.dispose();
        id = next; Z = LENTES[id]; fresh = true; L.gate = L.sig = 0; L.fit();
      },
      barrel() {
        if (!Z.curve) return 0;
        const k = of(Z.kc, 1);      // lo exagerado se modera con el menú a la vista, para que se lea derecho
        return fx[Z.curve] * (k > 1 ? 1 + (k - 1) * L.live : k) * (Z.norm ? 3.56 / (u.uAspect.value * u.uAspect.value + 1) : 1);      // norm: misma curvatura en las esquinas con cualquier formato
      },
      fit() {
        if (Z.hold) hold.setSize(Math.max(1, Math.round(W / 3)), Math.max(1, Math.round(H / 3)));
        if (Z.lag) for (const t of per) t.setSize(Math.max(1, Math.round(W / 3)), Math.max(1, Math.round(H / 3)));
        if (Z.streak) for (const t of stk) t.setSize(Math.max(1, Math.round(W / (Z.streak > 1 ? 3 : 8))), Math.max(1, Math.round(H / (Z.streak > 1 ? 10 : 4))));
      },
      setSize(w, h) { W = Math.round(w); H = Math.round(h); u.uRes.value.set(W, H, 1 / W, 1 / H); u.uAspect.value = W / H; fresh = true; bloom.setSize(W, H); L.fit(); },
      dispose() { for (const t of eye.concat(per, stk, hold)) t.dispose(); holdMat.dispose(); for (const k in mats) mats[k].dispose(); eyeMat.dispose(); stkMat.dispose(); perMat.dispose(); bloom.dispose(); },
      render(r, write) {
        runBloom(r);
        const a = flip, b = flip = 1 - flip;
        if (Z.eye) {
          const E = eyeMat.uniforms; E.tPrev.value = eye[a].texture; E.uAmt.value = fx[Z.eye[0]]; E.uLim.value.set(Z.eye[1], Z.eye[2]);
          E.uK.value = fresh ? 1 : 1 - Math.exp(-L.dt / Z.eye[3]);
          pass(r, eyeMat, eye[b]); u.tEye.value = eye[b].texture;
        }
        if (Z.lag) {
          const D = perMat.uniforms.uDecay.value;
          if (fresh) D.set(0, 0, 0); else D.set(Math.exp(-L.dt / knob(Z.lag[0])), Math.exp(-L.dt / knob(Z.lag[1])), Math.exp(-L.dt / knob(Z.lag[2])));
          perMat.uniforms.tPrev.value = per[a].texture;
          pass(r, perMat, per[b]); u.tPersist.value = per[b].texture;
        }
        if (Z.streak) {
          const S = stkMat.uniforms, v = Z.streak > 1, x = v ? 0 : 8 / W; S.uDir.value.set(v ? 0 : 1, v ? 1 : 0); S.uFall.value = v ? 0.07 : 0.30;
          S.tIn.value = g1; S.uStep.value = v ? 0.0085 : x * 1.5; S.uCut.value = v ? 0.03 : 0.05; pass(r, stkMat, stk[0]);
          S.tIn.value = stk[0].texture; S.uStep.value = v ? 0.042 : x * 6; S.uCut.value = 0; pass(r, stkMat, stk[1]); u.tStreak.value = stk[1].texture;
        }
        u.uTime.value = (u.uTime.value + L.dt) % 60;
        u.uAmtA.value = id === 'nocturno' ? fx.grain : id === 'ambar' ? fx.amberDither : id === 'anamorfico' ? 4.5 * fx.flare : of(Z.a, 0);
        const sw = Z.swing ? Z.swing[0] + (Z.swing[1] - Z.swing[0]) * L.sig : 1, turn = (n) => u.uTime.value * n * Math.PI / 30, live = L.live;      // turn: vueltas por minuto, como en el shader
        u.uAmtA.value *= sw;
        if (Z.hold) {                                              // se renueva mientras llega bien; si el corte sigue, cada 0,24 s
          const lost = Z.gate || Z.loss ? L.gate * live : 0; holdT += L.dt;
          if (fresh || lost < 0.02 || holdT > 0.24) { if (lost >= 0.02 || holdT > 0.24) u.uSeed.value = (u.uSeed.value + 1) % 97; pass(r, holdMat, hold); holdT = 0; }
          u.tHold.value = hold.texture;
        }
        u.uFill.value = of(Z.fill, 0.05); if (Z.nit) { u.uNit.value.fromArray(Z.nit); u.uGrad.value.fromArray(Z.grad); }
        if (Z.circ) u.uCirc.value.set(Z.circ[0] * Math.min(1, u.uAspect.value / 1.78), Z.circ[1]);
        { const k = Math.sin(turn(5)), v = Math.abs(k), e = clamp((v - 0.45) / 0.55, 0, 1); u.uTilt.value.set(0.15 * Math.sign(k) * e * e * (3 - 2 * e) * live, (0.006 * Math.sin(turn(9)) + 0.003 * Math.sin(turn(23))) * live); }
        L.phase = (L.phase + L.dt * (1.6 + 6.5 * L.rpm)) % (200 * Math.PI); u.uMotor.value.set(L.phase, 9 + 30 * L.rpm, (0.50 + 0.50 * L.rpm) * live);
        { const v = 0.42 * Math.sin(turn(3)) + 0.16 * Math.sin(turn(8)); u.uTono.value = (v > 0 ? v * 0.40 : v) * live; }      // para un lado tira a fucsia: ahí gira menos
        if (Z.pose === 'helicoptero') {                            // flota y se hamaca; cada tanto el camarógrafo corrige el encuadre
          const k = Math.sin(turn(4)), c = k * k * k; u.uPose.value.set((0.016 * Math.sin(turn(7)) + 0.014 * c) * live, (0.010 * Math.sin(turn(10) + 1) + 0.008 * c) * live, (0.024 * Math.sin(turn(6)) + 0.007 * Math.sin(turn(17))) * live, 1 - 0.055 * live);
        } else u.uPose.value.set(L.tilt[0] * live, L.tilt[1] * live, L.tilt[2] * live, 1 - 0.05 * live);
        u.uAmtB.value = Z.blocks ? Z.blocks * fx.onBlocks * clamp(L.speed * 1.4, 0, 1) : id === 'anamorfico' ? fx.edgeBlur : 0;
        u.uGate.value = Z.gate || Z.loss ? L.gate * L.live : 0; u.uLive.value = L.live;
        fresh = false;
        const k = L.speed;
        u.uBarrel.value = L.barrel();
        u.uStreak.value = fx.streak * k; u.uChroma.value = fx.chroma * k; u.uCA.value = of(Z.ca, 0);
        u.uFrame.value = fx.visorFrame; u.uReflex.value = fx.visorReflex * (L.inside ? 1 : 0.4);
        u.uSoft.value = fx.retroSoft * (1 + (of(Z.soft, 1) - 1) * sw); u.uBleed.value = fx.retroChroma * (1 + (of(Z.bleed, 1) - 1) * sw); u.uWarm.value = fx.retroGlow * of(Z.warm, 1); u.uLines.value = fx.retroLines * of(Z.lines, 1); u.uPix.value = fx.retroMask * of(Z.pix, 1); u.uPitch.value = Math.max(3, Math.round(H / 290));
        u.uPersist.value = fx.persist * of(Z.persist, 1); u.uGrille.value = fx.mask * of(Z.grille, 1);
        pass(r, mats[id], L.renderToScreen ? null : write);
      },
    };
    return L;
  }

  // =====================================================================
  // Texto de píxeles (NG.PIX, fuente.js). Las medidas se leen al momento: la fuente puede cambiar.
  // =====================================================================
  const INK = { cyan: '#c2a8ff', white: '#f1ecf4', orange: '#ff8a2a', red: '#ff3a26', dim: '#8f7bc4' };      // cyan: nombre viejo, hoy es lila
  const pixH = () => (NG.PIX ? NG.PIX.capH : 9);                              // alto de la mayúscula, en celdas
  const pixW = (s, o) => (NG.PIX ? (o && o.small && NG.PIX.small || NG.PIX).measure(s, 1, o) : s.length * 7);    // ancho, en celdas
  // y = borde de arriba de la mayúscula. o: { align, bold }
  function pixText(g, s, x, y, scale, col, o) {
    s = String(s);
    const F = NG.PIX && (o && o.small && NG.PIX.small || NG.PIX);       // small: la petisa, para rótulos
    if (F) { F.draw(g, s, x, y - F.capTop * scale, scale, col, Object.assign({ align: 'left' }, o)); return; }
    g.font = '600 ' + Math.round(scale * 11) + 'px Menlo,monospace'; g.fillStyle = col; g.textAlign = (o && o.align) || 'left'; g.textBaseline = 'alphabetic';
    g.fillText(s, x, y + scale * 8.5, pixW(s) * scale);
  }
  // la escala más grande (en medios px) con la que `s` entra en w x h
  const pixFit = (s, w, h, o) => Math.max(1, Math.floor(Math.min(w / Math.max(1, pixW(s, o)), h / pixH()) * 2) / 2);
  function pixWrap(s, w, o) {               // corta por palabras en renglones de hasta w celdas
    const out = []; let l = '';
    s = String(s || '');
    const ph = s.split(/\s+·\s+/);          // leyendas "esto · aquello": se corta entre partes, sin dejar puntos sueltos
    if (ph.length > 1 && ph.every((p) => pixW(p, o) <= w)) {
      for (const p of ph) { const t = l ? l + ' · ' + p : p; if (l && pixW(t, o) > w) { out.push(l); l = p; } else l = t; }
      out.push(l); return out;
    }
    for (const p of s.split(/\s+/)) {
      if (!p) continue;
      const t = l ? l + ' ' + p : p;
      if (l && pixW(t, o) > w) { out.push(l); l = p; } else l = t;
    }
    if (l) out.push(l);
    return out;
  }

  // =====================================================================
  // Instrumentos: un tablero propio por carrocería. Cada dato vive en su aparato; la única pantalla entera es la del volante
  // de la fórmula. Agujas, rodillos y lámparas se mueven por uniforms o rotación; los lienzos se redibujan solo si cambia su clave.
  // S = { gear, kmh, v (km/h suavizado), rpm (0..1.03 suavizado), led (0..1 zona útil), p, pb, msg, N (próxima frenada) }
  // =====================================================================
  function createBoards(THREE, merge, aniso, metal, eye, xr) {
    const BLK = '#040404', F = [0.028, 0, 0, 0.5], ALU = [0.15, 0, 0, 0.6], DRK = M.matte, SAT = M.satin;
    let P = LIGHT.formula;                         // colores del tablero que se está armando
    const lin = (h) => new THREE.Color(h);
    // alfa -1 = display (la lente no lo estira). clear: lo negro no se dibuja, queda la luz sola
    const lit = (map, col, k, clear) => {
      const m = new THREE.MeshBasicMaterial({ map: map || null, color: lin(col || '#ffffff').multiplyScalar(k || 0.80) });
      if (clear) Object.assign(m, { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor });
      const cut = clear ? ' if (max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)) < 0.012) discard;' : '';
      m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n' + cut + ' gl_FragColor.a = -1.0;'); };
      m.customProgramCacheKey = () => (clear ? 'luz' : 'placa');
      return m;
    };
    const mesh = (g, m) => { const o = new THREE.Mesh(g, m); o.frustumCulled = false; return o; };
    const canvas = (w, h) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso;
      return { c, g: c.getContext('2d'), t, w, h };
    };
    const put = (g, s, x, y, k, col, o) => pixText(g, s, x, y, k, col, Object.assign({ gap: 0.07 }, o));
    const mid = (g, s, x, yc, k, col, o) => put(g, s, x, yc - (o && o.small ? 7 : pixH()) * k / 2, k, col, Object.assign({ align: 'center' }, o));
    const gearS = (S) => (S.gear < 0 ? 'R' : S.gear === 0 ? 'N' : String(S.gear));
    const box = (g, x, y, w, h, col, a) => { g.globalAlpha = a === undefined ? 1 : a; g.fillStyle = col; g.fillRect(x, y, w, h); g.globalAlpha = 1; };
    const shade = (g, col, a, fn) => { g.globalAlpha = a; g.fillStyle = g.strokeStyle = col; fn(); g.globalAlpha = 1; };

    // --- piezas ---
    const LAMP_FS = `
      uniform float uV, uN, uAs, uO, uR; uniform vec3 cA, cB, cC; varying vec2 vUv;
      float cv(float d, float w){ return clamp(0.5 - d / max(w, 1e-5), 0.0, 1.0); }
      void main(){
        vec2 p = vUv;
        #ifdef VERT
          p = p.yx;
        #endif
        float x = p.x * uN, i = clamp(floor(x), 0.0, uN - 1.0), f = x - i - 0.5, q = (i + 0.5) / uN, y = p.y - 0.5, wx = fwidth(p.x) * uN, wy = fwidth(p.y);
        float on = clamp(uV * uN - i, 0.0, 1.0), m;
        #if MODE == 1
          m = cv(length(vec2(f, y / uAs)) - 0.36, wx);                              // lámparas redondas
        #elif MODE == 2
          float h = 0.42 + 0.58 * q, b = p.y - (h - 0.10 * smoothstep(0.0, 0.34, abs(f)));      // tubos de órgano
          m = cv(abs(f) - 0.34, wx) * cv(b, wy) * (0.55 + 0.45 * sqrt(max(1.0 - f * f * 7.0, 0.0)));
          m *= 1.0 - 0.9 * cv(abs(p.y - 0.17) - 0.022, wy) * cv(abs(f) - 0.20, wx);
        #else
          m = cv(abs(f) - 0.31, wx) * cv(abs(y) - 0.40, wy);
        #endif
        vec3 c = q > uR ? cC : q > uO ? cB : cA;
        gl_FragColor = vec4(vec3(0.0012) + c * m * mix(0.055, 0.85, on), -1.0);
      }`;
    // fila de luces: mode 0 barras, 1 redondas, 2 tubos
    const lamps = (w, h, n, mode, o) => {
      const q = o || {}, m = new THREE.ShaderMaterial({
        defines: Object.assign({ MODE: mode }, q.vert ? { VERT: 1 } : {}), fragmentShader: LAMP_FS,
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        uniforms: { uV: { value: 0 }, uN: { value: n }, uAs: { value: q.vert ? (h / n) / w : (w / n) / h }, uO: { value: q.org === undefined ? 0.70 : q.org }, uR: { value: q.red === undefined ? 0.90 : q.red }, cA: { value: lin(P.LIL) }, cB: { value: lin(P.ORG) }, cC: { value: lin(P.RED) } },
      });
      const e = mesh(new THREE.PlaneGeometry(w, h), m); e.set = (v) => { m.uniforms.uV.value = v; };
      return e;
    };
    // rodillo mecánico: la tira de cifras curvada sobre un cilindro, con su sombra
    const strip = (items) => {
      const n = items.length, k = canvas(64, 84 * n); k.g.fillStyle = '#0b0a0d'; k.g.fillRect(0, 0, k.w, k.h);
      items.forEach((s, i) => mid(k.g, s, 32, k.h - 84 * (i + 0.5), s.length > 1 ? 4.4 : 7, '#ffffff'));
      k.t.wrapT = THREE.RepeatWrapping; k.t.n = n; return k.t;
    };
    let DIGS = null;
    const drum = (tex, w, h, col) => {
      const m = new THREE.ShaderMaterial({
        uniforms: { uT: { value: tex }, uP: { value: 0 }, uN: { value: tex.n }, uC: { value: lin(col || P.WHT).multiplyScalar(0.55) } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform sampler2D uT; uniform float uP, uN; uniform vec3 uC; varying vec2 vUv;
          void main(){ float a = asin((vUv.y * 2.0 - 1.0) * 0.88); vec3 c = texture2D(uT, vec2(vUv.x, (uP + 0.5 + a * 0.62) / uN)).rgb;
            gl_FragColor = vec4(c * uC * pow(cos(a), 1.5) * smoothstep(0.0, 0.05, vUv.x) * smoothstep(1.0, 0.95, vUv.x), -1.0); }`,
      });
      const e = mesh(new THREE.PlaneGeometry(w, h), m); let p = 0;
      e.set = (want, dt) => { let d = (want - p) % tex.n; if (d > tex.n / 2) d -= tex.n; if (d < -tex.n / 2) d += tex.n; p += d * ease(dt, 0.07); m.uniforms.uP.value = p; };
      return e;
    };
    const counter = (n, w, h, col) => {            // n cifras en una ventanita
      const g = new THREE.Group(), ds = []; DIGS = DIGS || strip([...'0123456789']);
      for (let i = 0; i < n; i++) { const d = drum(DIGS, w * 0.94, h, col); d.position.x = (i - (n - 1) / 2) * w; g.add(d); ds.push(d); }
      g.set = (v, dt) => { v = Math.min(v, Math.pow(10, n) - 1); for (let i = 0; i < n; i++) ds[i].set(Math.floor(v / Math.pow(10, n - 1 - i)) % 10, dt); };
      return g;
    };
    // cifra de siete segmentos, con los apagados apenas visibles
    const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', R: 'eg', N: 'egc', '-': 'g', ' ': '' };
    const seg = (g, s, x, y, w, h, col) => {       // x = borde derecho
      const t = w * 0.19, H = h / 2, e = t * 0.16;
      g.save(); g.transform(1, 0, -0.07, 1, 0.07 * (y + h), 0);
      const bar = (a, b, c, d) => {                // de (a,b) a (c,d), con puntas
        const hz = b === d, L = hz ? c - a : d - b; g.save(); g.translate(a, b); if (!hz) g.rotate(Math.PI / 2);
        g.beginPath(); g.moveTo(e, 0); g.lineTo(e + t / 2, -t / 2); g.lineTo(L - e - t / 2, -t / 2); g.lineTo(L - e, 0); g.lineTo(L - e - t / 2, t / 2); g.lineTo(e + t / 2, t / 2); g.fill(); g.restore();
      };
      [...s].reverse().forEach((ch, i) => {
        const l = x - w - i * w * 1.34, r = l + w, P = { a: [l, y, r, y], g: [l, y + H, r, y + H], d: [l, y + h, r, y + h], f: [l, y, l, y + H], b: [r, y, r, y + H], e: [l, y + H, l, y + h], c: [r, y + H, r, y + h] };
        for (const k in P) { g.globalAlpha = SEG[ch] && SEG[ch].includes(k) ? 1 : 0.075; g.fillStyle = col; bar(...P[k]); }
      });
      g.restore(); g.globalAlpha = 1;
    };
    // cuenta en palotes: cinco trazos por grupo y un punto por cada diez. Hay que aprender a leerla
    const tally = (g, n, x, y, w, h, col, a) => shade(g, col, a, () => {
      const u = n % 10, t = Math.min(9, Math.floor(n / 10)), s = w / 11;
      for (let i = 0; i < u; i++) g.fillRect(x + (i + (i > 4 ? 1 : 0)) * s, y + h * 0.30, Math.max(2, s * 0.32), h * 0.70);
      for (let i = 0; i < t; i++) g.fillRect(x + i * s * 1.2, y, Math.max(3, s * 0.55), h * 0.14);
    });
    const chev = (g, x, y, w, h, r, col, a) => shade(g, col, a, () => {      // punta doble dentro de la caja x, y, w, h
      g.lineWidth = w * 0.20; g.lineJoin = 'miter';
      for (const o of [0, 0.42]) { const A = x + w * (r ? 0.10 + o : 0.90 - o), B = A + w * (r ? 0.36 : -0.36); g.beginPath(); g.moveTo(A, y); g.lineTo(B, y + h / 2); g.lineTo(A, y + h); g.stroke(); }
    });
    const cells = (g, x, y, w, h, n, f, r, col, a) => { const s = w / n; for (let i = 0; i < n; i++) box(g, r ? x + w - (i + 0.85) * s : x + (i + 0.15) * s, y, s * 0.7, h, col, 0.12 + 0.88 * a * clamp(f * n - i, 0, 1)); };

    // --- armado de un tablero ---
    function build(cb) {
      const { WHT, LIL, ORG, RED, DIM } = P = LIGHT[cb.id];
      // próxima frenada: lado, nivel y fracción de distancia que queda
      const nx = (S) => { const N = S.N, l = N.sev < 0.14 ? 0 : N.sev < 0.38 ? 1 : 2; return { a: sstep(0, 1, N.a), r: N.dir > 0, l, col: [LIL, ORG, RED][l], num: String(N.kmh), f: clamp(N.dist / 300, 0, 1) }; };
      const nk = (S) => { const n = nx(S); return S.msg || (n.a > 0.01 ? Math.round(n.a * 10) + '|' + n.r + n.num + n.l + '|' + Math.round(n.f * 24) : ''); };
      const warn = (g, w, h, S) => { box(g, 0, 0, w, h, ORG, 0.9); mid(g, S.msg, w / 2, h / 2, pixFit(S.msg, w * 0.90, h * 0.62), '#080504'); };
      const root = new THREE.Group(), ups = [], sd = cb.side, zs = sd * SEAT, solid = Builder(THREE, merge), E = new THREE.Vector3(eye.x, eye.y, zs);
      const X = (u) => u + xr, Z = (d) => zs - (sd || 1) * d;      // d = corrimiento desde el piloto hacia el medio del auto
      const n = new THREE.Vector3(), ax = new THREE.Vector3(), q = new THREE.Matrix4(), UP = new THREE.Vector3(0, 1, 0);
      // cada cosa va atornillada a la cara del tablero (DASH) y mira hacia donde mira esa cara: desde la butaca se ve
      // en escorzo. `lean` (0..1) la vuelca apenas hacia el piloto, solo en el reloj principal. `true` = la losa inclinada del KEIL, en su u
      const mount = (o, u, y, d, lean) => {
        const slab = lean === true || !DASH[cb.id], f = slab ? [u, 0.18, 0] : DASH[cb.id](Z(d), y); o.position.set(X(f[0]), y, Z(d));
        n.set(-1, f[1], f[2]).normalize(); if (!slab && lean) n.lerp(new THREE.Vector3().subVectors(E, o.position).normalize(), lean).normalize();
        ax.crossVectors(UP, n).normalize(); o.quaternion.setFromRotationMatrix(q.makeBasis(ax, new THREE.Vector3().crossVectors(n, ax), n)); root.add(o); return o;
      };
      const sz = (o, s) => { o.scale.setScalar(s); return o; };
      const part = (fn) => { const b = Builder(THREE, merge); fn(b); return mesh(b.build(), metal); };
      // caja con marco alrededor de algo de w x h
      const cased = (o, w, h, t, m, deep) => { const z = deep || 0.030; o.add(part((b) => { for (const s of [-1, 1]) { b.box(0, s * (h + t) / 2, -z / 2 + 0.006, w + 2 * t, t, z, m || F); b.box(s * (w + t) / 2, 0, -z / 2 + 0.006, t, h, z, m || F); } b.box(0, 0, -z, w + 2 * t, h + 2 * t, 0.004, DRK); })); return o; };
      // lienzo vivo: px por metro fijo; se redibuja si cambia la clave, a lo sumo 30 veces por segundo
      const live = (w, h, px, key, draw, o) => {
        const c = canvas(Math.round(w * px), Math.round(h * px)), g = new THREE.Group(), m = mesh(new THREE.PlaneGeometry(w, h), lit(c.t, null, o && o.k, o && o.clear)); let last = null, t = 1;
        if (o && o.clear) m.renderOrder = 5;
        g.add(m); g.face = m;
        ups.push((dt, S) => { t += dt; const k = key(S); if (k === last || t < 0.032) return; last = k; t = 0; c.g.globalAlpha = 1; c.g.fillStyle = o && o.clear ? '#000' : (o && o.bg) || BLK; c.g.fillRect(0, 0, c.w, c.h); draw(c.g, S, c.w, c.h); c.t.needsUpdate = true; });
        return g;
      };
      // reloj de aguja. a0 -> a1 en grados; v0 -> v1; big = cada cuánto va número; red = desde dónde es zona roja
      const dial = (r, o, val) => {
        const g = new THREE.Group(), c = canvas(384, 384), k = c.g, R = 192, A = (v) => (o.a0 + (o.a1 - o.a0) * (v - o.v0) / (o.v1 - o.v0)) * Math.PI / 180;
        k.fillStyle = o.bg || BLK; k.fillRect(0, 0, 384, 384);
        if (o.red !== undefined) { k.strokeStyle = RED; k.lineWidth = 15; k.beginPath(); k.arc(R, R, R * 0.90, -A(o.red), -A(o.v1), o.a1 > o.a0); k.stroke(); }
        for (let v = o.v0; v <= o.v1 + 1e-6; v += o.step) {
          const b = Math.abs(v / o.big - Math.round(v / o.big)) < 1e-6, a = A(v), i = b ? 0.76 : 0.85, hot = o.red !== undefined && v >= o.red - 1e-6;
          k.strokeStyle = hot ? RED : b ? WHT : LIL; k.lineWidth = b ? 9 : 4; k.beginPath(); k.moveTo(R + Math.cos(a) * R * i, R - Math.sin(a) * R * i); k.lineTo(R + Math.cos(a) * R * 0.94, R - Math.sin(a) * R * 0.94); k.stroke();
          if (b && o.num) mid(k, String(Math.round(v / (o.div || 1))), R + Math.cos(a) * R * (o.nr || 0.57), R - Math.sin(a) * R * (o.nr || 0.57), o.num, hot ? RED : WHT);
        }
        if (o.name) mid(k, o.name, R, R * 1.46, 3.4, DIM, { small: true });
        g.add(mesh(new THREE.CircleGeometry(r, 48), lit(c.t)));
        // capuchón: media caña que tapa los reflejos, con su filo
        if (o.hood) g.add(part((b) => { const A = [], L = []; for (let i = 0; i <= 24; i++) { const a = Math.PI * (0.08 + 0.84 * i / 24), C = Math.cos(a) * r * 1.13, N = Math.sin(a) * r * 1.13; A.push([C, N]); L.push([C, N, o.hood]); } b.grid([-0.004, o.hood * 0.5, o.hood].map((z) => A.map((p) => [p[0], p[1], z])), F); b.line(L, 0.0009, [0.004, 0.14, 0, 0]); }));
        g.add(part((b) => { b.add(new THREE.TorusGeometry(r * 1.03, r * 0.055, 8, 44), o.rim || SAT); b.rod([0, 0, -0.030], [0, 0, -0.003], r * 1.03, F, 32); }));
        const h = new THREE.Group(), w = r * (o.fat || 0.040), s = new THREE.Shape([[-r * 0.20, -w], [r * 0.84, -w * 0.30], [r * 0.84, w * 0.30], [-r * 0.20, w]].map((p) => new THREE.Vector2(p[0], p[1])));
        h.add(mesh(new THREE.ShapeGeometry(s), lit(null, o.needle || ORG, 0.95))); h.position.z = 0.004; g.add(h);
        const cap = mesh(new THREE.CircleGeometry(r * 0.11, 20), lit(null, '#17131f', 1)); cap.position.z = 0.0055; g.add(cap);
        ups.push((dt, S) => { h.rotation.z = A(clamp(val(S), o.v0, o.v1 * 1.01)); });
        return g;
      };
      // instrumento de cuadro: fondo apenas iluminado, arco ancho y aguja que nace abajo
      const vu = (w, h, o, val) => {
        const g = new THREE.Group(), c = canvas(512, Math.round(512 * h / w)), k = c.g, cx = 256, cy = c.h * 1.22, R = c.h * 0.98, S0 = 256 / w * 2, A = (v) => (o.a0 + (o.a1 - o.a0) * (v - o.v0) / (o.v1 - o.v0)) * Math.PI / 180;
        const gr = k.createRadialGradient(cx, c.h * 1.05, 20, cx, c.h * 0.8, 340); gr.addColorStop(0, '#ffc274'); gr.addColorStop(0.55, '#b06a2a'); gr.addColorStop(1, '#4a2810'); k.fillStyle = gr; k.fillRect(0, 0, 512, c.h);
        const INKD = '#140a05', arc = (r, v0, v1, lw, col) => { k.strokeStyle = col; k.lineWidth = lw; k.beginPath(); k.arc(cx, cy, r, -A(v0), -A(v1)); k.stroke(); };
        arc(R, o.v0, o.v1, 5, INKD); if (o.red !== undefined) arc(R + 9, o.red, o.v1, 20, '#c01408');
        for (let v = o.v0; v <= o.v1 + 1e-6; v += o.step) {
          const b = Math.abs(v / o.big - Math.round(v / o.big)) < 1e-6, a = A(v), l = b ? 30 : 16, C = Math.cos(a), N = Math.sin(a);
          k.strokeStyle = INKD; k.lineWidth = b ? 8 : 4; k.beginPath(); k.moveTo(cx + C * R, cy - N * R); k.lineTo(cx + C * (R - l), cy - N * (R - l)); k.stroke();
          if (b) mid(k, String(Math.round(v / (o.div || 1))), cx + C * (R - l - 28), cy - N * (R - l - 28), o.num, INKD, { small: true });
        }
        mid(k, o.name, cx, c.h - 26, 4, INKD, { small: true });
        g.add(mesh(new THREE.PlaneGeometry(w, h), lit(c.t, null, 0.62)));
        const L = (cy - 0) / S0, s = new THREE.Shape([[c.h * 0.24 / S0, -0.0026], [L * 0.84, -0.0012], [L * 0.84, 0.0012], [c.h * 0.24 / S0, 0.0026]].map((p) => new THREE.Vector2(p[0], p[1])));
        const e = new THREE.Group(); e.add(mesh(new THREE.ShapeGeometry(s), lit(null, '#050203', 1))); e.position.set(0, h / 2 - cy / S0, 0.003); g.add(e);
        cased(g, w, h, 0.006, SAT, 0.040); g.add(part((b) => { b.box(0, h / 2 + 0.008, 0.008, w + 0.014, 0.0025, 0.022, F); b.line([[-w / 2 - 0.007, h / 2 + 0.008, 0.0195], [w / 2 + 0.007, h / 2 + 0.008, 0.0195]], 0.0008, [0.004, 0.14, 0, 0]); }));      // visera
        ups.push((dt, Q) => { e.rotation.z = A(clamp(val(Q), o.v0, o.v1)); });
        return g;
      };
      const RPM = (S) => S.rpm * 12500, R0 = { v0: 0, v1: 13000, step: 500, big: 2000, div: 1000, red: 11500 };
      // tint y lamp: de qué color y desde dónde se reflejan los instrumentos en la cabina (ver CABIN en CAR_FS)
      const B = { root, wheel: cb.screen === 'wheel', tint: lin(WHT).multiplyScalar(P.glow || 1), line: lin(P.line || WHT), lamp: [new THREE.Vector3(X(2.27), 0.625, zs), new THREE.Vector3(X(2.27), 0.625, Z(0.32))] };
      if (B.wheel) B.lamp = [new THREE.Vector3(-0.05, 0.02, 0.05), new THREE.Vector3(0.05, 0.02, 0.05)];

      if (cb.id === 'formula') {                   // volante moderno: luces físicas arriba de la pantalla
        const l = lamps(0.170, 0.0125, 15, 1); l.position.set(0, 0.0710, 0.0075); root.add(l); ups.push((dt, S) => l.set(S.led));
      } else if (cb.id === 'larga') {              // órgano: tubos de luz para las vueltas, válvulas de cátodo para los números
        const l = sz(mount(lamps(0.250, 0.088, 18, 2), 2.345, 0.584, 0), 0.54), TS = 0.60; ups.push((dt, S) => l.set(S.led)); cased(l, 0.250, 0.088, 0.006);
        const tube = (w, h, d, fn, k) => {         // una válvula, detrás de su ventanita en el frente del banco
          const g = sz(mount(live(w, h, 1500, fn, (c, S, W, H) => {
            const s = fn(S); shade(c, ORG, 0.10, () => { c.lineWidth = 2; for (let i = 1; i < 6; i++) { c.beginPath(); c.moveTo(W * i / 6, H * 0.08); c.lineTo(W * i / 6, H * 0.92); c.stroke(); } });
            c.save(); c.shadowColor = LIL; c.shadowBlur = W * 0.22; mid(c, s, W / 2, H * 0.52, W * (s.length > 1 ? 0.070 : k), ORG); c.restore(); mid(c, s, W / 2, H * 0.52, W * (s.length > 1 ? 0.070 : k), WHT);
          }, { k: 0.75 }), 2.36, 0.592, d), TS); cased(g, w, h, 0.003, SAT);
          return g;
        };
        tube(0.060, 0.086, -0.270, gearS, 0.115);
        for (let i = 0; i < 3; i++) tube(0.038, 0.062, 0.265 + i * 0.0275, (S) => { const s = String(S.kmh).padStart(3, ' '); return s[i]; }, 0.125);
        // autos: palotes grabados en el frente del banco. El aviso de contramano se escribe en el mismo lugar
        mount(live(0.085, 0.034, 1900, (S) => S.msg || S.p + '/' + S.pb, (g, S, W, H) => { if (S.msg) { mid(g, S.msg, W / 2, H / 2, pixFit(S.msg, W, H), ORG); return; } tally(g, S.p, 2, 2, W - 4, H * 0.44, WHT, 0.9); tally(g, S.pb, 2, H * 0.54, W - 4, H * 0.44, LIL, 0.7); }, { clear: true }), 2.330, 0.598, 0.440);
        // próxima curva: dos tubos de neón doblados, uno a cada lado del órgano. Se enciende el del lado de la curva, más fuerte cuanto más cerca
        for (const r of [-1, 1]) { const g = mount(live(0.050, 0.044, 1500, (S) => { const v = nx(S); return v.a > 0.01 && (v.r ? 1 : -1) === r ? Math.round(v.a * (1.15 - v.f) * 20) + '|' + v.l : ''; }, (c, S, W, H) => { const v = nx(S); if (v.a > 0.01 && (v.r ? 1 : -1) === r) chev(c, 3, 5, W - 6, H - 10, v.r, v.col, clamp(v.a * (1.15 - v.f), 0.12, 1)); }, { clear: true }), 2.352, 0.584, -r * sd * 0.108); sz(g, 0.62); }
      } else if (cb.id === 'carga') {              // carrera de los 80: cuentavueltas enorme y números de siete segmentos
        mount(dial(0.056, Object.assign({ a0: 225, a1: -45, fat: 0.050, hood: 0.022 }, R0), RPM), 2.300, 0.592, 0, 0.22);
        const g1 = sz(mount(live(0.062, 0.084, 1700, gearS, (g, S, W, H) => { const s = gearS(S), w = s.length > 1 ? W * 0.36 : W * 0.56; seg(g, s, W * (s.length > 1 ? 0.92 : 0.76), H * 0.13, w, H * 0.74, ORG); }, { bg: '#060202', k: 0.85 }), 2.31, 0.570, -0.104), 0.56); cased(g1, 0.062, 0.084, 0.007);
        const g2 = sz(mount(live(0.112, 0.052, 1700, (S) => S.kmh, (g, S, W, H) => seg(g, String(S.kmh), W * 0.92, H * 0.16, W * 0.205, H * 0.68, ORG), { bg: '#060202', k: 0.85 }), 2.29, 0.561, 0.107), 0.56); cased(g2, 0.112, 0.052, 0.006);
        const g3 = sz(mount(live(0.112, 0.036, 1700, nk, (g, S, W, H) => {
          if (S.msg) { warn(g, W, H, S); return; }
          const v = nx(S), w = H * 0.86, y = H * 0.14; for (const r of [false, true]) chev(g, r ? W - w - 6 : 6, y, w, H * 0.54, r, v.a > 0.01 && r === v.r ? v.col : LIL, v.a > 0.01 && r === v.r ? 0.10 + 0.90 * v.a : 0.10);
          shade(g, v.col, v.a, () => { if (v.a > 0.3) seg(g, v.num, W * 0.655, y, W * 0.086, H * 0.54, v.l > 1 ? RED : ORG); }); cells(g, 6, H * 0.84, W - 12, H * 0.09, 18, v.f, v.r, v.col, v.a);
        }, { bg: '#060202' }), 2.29, 0.592, 0.102), 0.50); cased(g3, 0.112, 0.036, 0.006);
        const g4 = sz(mount(live(0.060, 0.050, 1700, (S) => S.p + '/' + S.pb, (g, S, W, H) => { seg(g, String(S.p), W * 0.92, H * 0.10, W * 0.19, H * 0.34, ORG); seg(g, String(S.pb), W * 0.92, H * 0.57, W * 0.19, H * 0.34, RED); mid(g, '+', W * 0.13, H * 0.27, 3, ORG, { small: true }); mid(g, '-', W * 0.13, H * 0.74, 3, RED, { small: true }); }, { bg: '#060202' }), 2.29, 0.610, -0.092), 0.42); cased(g4, 0.060, 0.050, 0.006);
      } else if (cb.id === 'cuna') {               // losa: una raya de luces de puerta a puerta, cinta de velocidad y una cifra sola
        const l = mount(lamps(0.98, 0.0072, 136, 1), 2.375, 0.7005, zs * sd, true); ups.push((dt, S) => l.set(S.led)); l.add(part((b) => { b.box(0, 0, -0.012, 1.0, 0.012, 0.020, F); }));
        sz(mount(live(0.088, 0.108, 1100, gearS, (g, S, W, H) => { const s = gearS(S); mid(g, s, W / 2, H / 2, s.length > 1 ? 7.6 : 12, WHT); }, { clear: true, k: 0.75 }), 2.300, 0.590, 0, true), 0.60);
        // cinta: el número pasa por la mira fija; el triángulo naranja es la velocidad de la próxima curva
        const TW = 0.215, TH = 0.050, span = 110, VM = 520, c = canvas(4096, 96), k = c.g; k.fillStyle = BLK; k.fillRect(0, 0, 4096, 96);
        for (let v = 0; v <= 460; v += 5) { const x = (v + 30) / VM * 4096, b = v % 20 === 0; box(k, x - (b ? 2.5 : 1.5), 0, b ? 5 : 3, b ? 24 : v % 10 ? 10 : 16, b ? WHT : LIL); if (b) mid(k, String(v), x, 63, 4.6, WHT); }
        c.t.repeat.x = span / VM; const tp = sz(mount(new THREE.Group(), 2.305, 0.592, 0.310, true), 0.85), face = mesh(new THREE.PlaneGeometry(TW, TH), lit(c.t)); tp.add(face); cased(tp, TW, TH, 0.006);
        const mark = mesh(new THREE.PlaneGeometry(0.0028, TH), lit(null, ORG, 0.9)); mark.position.z = 0.002; tp.add(mark);
        const bug = mesh(new THREE.ShapeGeometry(new THREE.Shape([[-0.0085, 0], [0.0085, 0], [0, -0.013]].map((p) => new THREE.Vector2(p[0], p[1])))), lit(null, ORG, 0.95)); bug.position.set(0, TH / 2, 0.003); tp.add(bug);
        ups.push((dt, S) => { c.t.offset.x = (S.v + 30 - span / 2) / VM; const v = nx(S); bug.visible = v.a > 0.5; bug.position.x = clamp((S.N.kmh - S.v) / span, -0.46, 0.46) * TW; });
        sz(mount(live(0.150, 0.066, 1300, nk, (g, S, W, H) => {
          if (S.msg) { warn(g, W, H, S); return; }
          const v = nx(S); if (v.a < 0.01) return; const w = H * 0.80; chev(g, v.r ? W - w - 2 : 2, H * 0.08, w, H * 0.70, v.r, v.col, v.a); cells(g, v.r ? 2 : w + 12, H * 0.40, W - w - 14, H * 0.06, 14, v.f, v.r, v.col, v.a);      // la velocidad de la curva la marca el triángulo de la cinta
        }, { clear: true }), 2.295, 0.590, -0.225, true), 0.62);
        mount(live(0.070, 0.034, 1900, (S) => S.p + '/' + S.pb, (g, S, W, H) => { tally(g, S.p, 2, 2, W - 4, H * 0.44, WHT, 0.8); tally(g, S.pb, 2, H * 0.54, W - 4, H * 0.44, DIM, 1); }, { clear: true }), 2.290, 0.592, 0.500, true);
      } else if (cb.id === 'barqueta') {           // todo mecánico: un reloj por dato, rodillos y libro de ruta
        // sin números: la zona roja del cuentavueltas queda arriba, y con la aguja vertical hay que cambiar
        mount(dial(0.050, Object.assign({ a0: 330, a1: 60, fat: 0.050, rim: ALU, hood: 0.018 }, R0), RPM), 2.375, 0.612, 0, 0.18);
        mount(dial(0.036, { a0: 225, a1: -45, v0: 0, v1: 450, step: 25, big: 150, rim: ALU, fat: 0.055 }, (S) => S.v), 2.375, 0.690, 0.270);
        mount(dial(0.021, { a0: 200, a1: -20, v0: 0, v1: 300, step: 50, big: 100, rim: ALU, fat: 0.08 }, (S) => (S.N.a > 0.05 ? S.N.dist * sstep(0, 1, S.N.a) : 0)), 2.375, 0.632, -0.275);
        const gt = strip(['R', 'N', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10']), gd = sz(mount(new THREE.Group(), 2.37, 0.690, -0.275), 0.70), dr = drum(gt, 0.047, 0.066); gd.add(dr); cased(gd, 0.047, 0.066, 0.008, ALU, 0.036); ups.push((dt, S) => dr.set(clamp(S.gear, -1, 10) + 1, dt));
        const rb = sz(mount(live(0.105, 0.078, 1500, nk, (g, S, W, H) => {
          const K = WHT;      // hoja negra, trazo de hueso
          if (S.msg) { const p = S.msg.split(' '); p.forEach((s, i) => mid(g, s, W / 2, H * (i + 1) / (p.length + 1), pixFit(s, W * 0.86, H * 0.30), RED)); return; }
          const v = nx(S); shade(g, K, 0.35, () => g.fillRect(W * 0.50, 10, 2, H - 20)); if (v.a < 0.01) { mid(g, '-', W * 0.75, H / 2, 6, K); shade(g, K, 0.5, () => { g.lineWidth = 9; g.beginPath(); g.moveTo(W * 0.25, H * 0.84); g.lineTo(W * 0.25, H * 0.16); g.stroke(); }); return; }
          const q = v.r ? 1 : -1, cx = W * 0.25 - q * W * 0.09, tx = cx + q * W * 0.17, c2 = v.l > 1 ? RED : K;     // croquis: tallo que dobla y punta
          shade(g, c2, v.a, () => { g.lineWidth = 11; g.lineJoin = 'round'; g.beginPath(); g.moveTo(cx, H * 0.86); g.lineTo(cx, H * 0.52); g.quadraticCurveTo(cx, H * 0.32, tx, H * 0.32); g.stroke(); g.beginPath(); g.moveTo(tx, H * 0.14); g.lineTo(tx + q * W * 0.10, H * 0.32); g.lineTo(tx, H * 0.50); g.fill(); });
          shade(g, c2, v.a, () => mid(g, v.num, W * 0.74, H * 0.42, 3.5, c2)); for (let i = 0; i < 3; i++) if (i < Math.ceil(v.f * 3)) box(g, W * (0.60 + i * 0.11), H * 0.76, W * 0.075, 7, K, v.a);
        }, { k: 0.60 }), 2.36, 0.690, 0.362), 0.64); cased(rb, 0.105, 0.078, 0.007, F, 0.040); rb.add(part((b) => { for (const s of [-1, 1]) b.rod([-0.064, s * 0.045, 0.001], [0.064, s * 0.045, 0.001], 0.0055, ALU, 10); }));
        for (const [y, key, s] of [[0.703, 'p', '+'], [0.677, 'pb', '-']]) { const g = sz(mount(new THREE.Group(), 2.36, y, 0.462), 0.66), k = counter(3, 0.021, 0.028); g.add(k); cased(g, 0.063, 0.028, 0.005, ALU); ups.push((dt, S) => k.set(S[key], dt)); g.add(part((b) => { b.box(-0.044, 0, 0.004, 0.011, 0.0024, 0.002, M.num); if (s === '+') b.box(-0.044, 0, 0.004, 0.0024, 0.011, 0.002, M.num); })); }
      } else if (cb.id === 'guadana') {            // proyección en el parabrisas: el tablero queda a oscuras
        const W0 = 0.50, H0 = 0.150, h = live(W0, H0, 1500, (S) => gearS(S) + '|' + S.kmh + '|' + Math.round(S.led * 90) + '|' + nk(S), (g, S, W, H) => {
          // vueltas: arco abierto hacia arriba, por debajo de los números
          const cx = W / 2, cy = -H * 1.62, R = H * 2.50, a0 = 0.67, n = 60;
          for (let i = 0; i < n; i++) { const a = Math.PI / 2 + a0 - 2 * a0 * (i + 0.5) / n, on = clamp(S.led * n - i, 0, 1), q = (i + 0.5) / n; shade(g, q > 0.90 ? RED : q > 0.70 ? ORG : LIL, 0.16 + 0.84 * on, () => { g.lineWidth = 7; g.beginPath(); g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.lineTo(cx + Math.cos(a) * (R + 22), cy + Math.sin(a) * (R + 22)); g.stroke(); }); }
          mid(g, gearS(S), cx, H * 0.36, S.gear > 9 ? 10 : 12, WHT); mid(g, String(S.kmh), W * 0.235, H * 0.33, 6.4, LIL);
          if (S.msg) { mid(g, S.msg, W * 0.775, H * 0.36, pixFit(S.msg, W * 0.36, H * 0.3), ORG); return; }
          const v = nx(S); if (v.a < 0.01) return; const w = H * 0.38;
          chev(g, v.r ? W * 0.985 - w : W * 0.635, H * 0.15, w, H * 0.38, v.r, v.col, v.a); cells(g, v.r ? W * 0.635 : W * 0.78, H * 0.33, W * 0.20, 7, 9, v.f, v.r, v.col, v.a);
        }, { clear: true, k: 0.62 });
        // apoyada en el vidrio: sigue su pendiente y su curva, corrida y torcida hacia el medio del auto. El vidrio tiene dos caras: hay una
        // segunda imagen, débil y desplazada
        const sheet = (du, dy) => {
          const g = new THREE.PlaneGeometry(1, 1, 24, 10), p = g.attributes.position, th = 0.60;
          for (let i = 0; i < p.count; i++) { const a = p.getX(i) * 2, b = p.getY(i) * 2, w = 1 + 0.10 * b, z = Z(0.045) + a * 0.175 * w, s = b * 0.098 - sd * a * 0.016 + 0.012 * a * a; p.setXYZ(i, X(2.60 + du - s * Math.cos(th) - 0.55 * z * z), 0.778 + dy + s * Math.sin(th), z); }
          return g;
        };
        h.face.geometry = sheet(0, 0); h.face.material.depthTest = false; h.face.renderOrder = 6; root.add(h);
        const twin = mesh(sheet(0.030, 0.0085), lit(h.face.material.map, null, 0.20, true)); twin.material.depthTest = false; twin.renderOrder = 6; root.add(twin);
        mount(live(0.070, 0.034, 1900, (S) => S.p + '/' + S.pb, (g, S, W, H) => { tally(g, S.p, 2, 2, W - 4, H * 0.44, WHT, 0.8); tally(g, S.pb, 2, H * 0.54, W - 4, H * 0.44, DIM, 1); }, { clear: true }), 2.385, 0.590, 0.200);
        solid.box(X(2.40), 0.683, Z(0), 0.10, 0.018, 0.12, F); solid.box(X(2.40), 0.693, Z(0), 0.040, 0.002, 0.08, [0.004, 0.22, 0, 0]);      // ranura del proyector
      } else if (cb.id === 'verdugo') {            // telemetría de fines de los 80: tubo de imagen, dos columnas de luz y la marcha en puntos
        for (const s of [-1, 1]) { const l = sz(mount(lamps(0.022, 0.118, 10, 0, { vert: true }), 2.30, 0.606, s * 0.044), 0.52); l.add(part((b) => { b.box(0, 0, -0.012, 0.034, 0.126, 0.020, F); })); ups.push((dt, S) => l.set(S.led)); }
        const gd = sz(mount(live(0.100, 0.112, 1500, gearS, (g, S, W, H) => {
          const s = gearS(S), P = NG.PIX, c = 9.4, wide = s.length > 1, k = wide ? 12.6 : c * 1.7, x0 = W / 2 - (wide ? 5.0 : 2.5) * k;
          if (!P) { mid(g, s, W / 2, H / 2, 10, ORG); return; }
          [...s].forEach((ch, j) => { const G = P.glyph(ch); if (!G) return; const rows = G.length > 9 ? G.slice(G.length - (P.cellH - P.capTop), G.length).slice(0, 9) : G; rows.forEach((r, y) => [...r].forEach((b, i) => { g.globalAlpha = b === '#' ? 1 : 0.07; g.fillStyle = ORG; g.beginPath(); g.arc(x0 + (i + 0.5 + j * 5) * k, H / 2 + (y - 4) * (wide ? 15 : 17), wide ? 5.2 : 6.6, 0, TAU); g.fill(); })); }); g.globalAlpha = 1;
        }, { bg: '#040405', k: 0.75 }), 2.30, 0.606, 0), 0.52); cased(gd, 0.100, 0.112, 0.006);
        // tubo: vidrio abombado en una caja honda
        const hist = new Float32Array(64); let hi = 0, ht = 0; ups.push((dt, S) => { if ((ht += dt) > 0.10) { ht = 0; hist[hi++ % 64] = S.rpm; } });
        const w = 0.150, h = 0.116, crt = sz(mount(live(w, h, 1500, (S) => S.kmh + '|' + S.p + '/' + S.pb + '|' + nk(S) + '|' + hi, (g, S, W, H) => {
          const x = W * 0.07, v = nx(S), row = (y, a, b, col) => { put(g, a, x, y, 2.4, DIM, { small: true }); put(g, b, W * 0.93, y, 2.4, col, { small: true, align: 'right' }); };
          put(g, 'SPD', x, H * 0.09, 2.4, DIM, { small: true }); put(g, String(S.kmh), W * 0.93, H * 0.07, 6.2, WHT, { align: 'right' }); row(H * 0.43, 'CARS', '+' + S.p + ' -' + S.pb, WHT);
          if (S.msg) { box(g, x, H * 0.56, W - 2 * x, H * 0.14, ORG); mid(g, S.msg, W / 2, H * 0.63, 2.5, BLK, { small: true }); } else if (v.a > 0.01) shade(g, v.col, v.a, () => { row(H * 0.57, 'NEXT ' + Math.round(v.f * 30) * 10 + 'M', (v.r ? '' : '<<') + v.num + (v.r ? '>>' : ''), v.col); }); else row(H * 0.57, 'NEXT', '---', DIM);
          shade(g, LIL, 0.85, () => { g.lineWidth = 3; g.beginPath(); for (let i = 0; i < 64; i++) { const y = H * 0.93 - clamp((hist[(hi + i) % 64] - 0.30) / 0.72, 0, 1) * H * 0.20; if (i) g.lineTo(x + (W - 2 * x) * i / 63, y); else g.moveTo(x, y); } g.stroke(); }); shade(g, RED, 0.45, () => g.fillRect(x, H * 0.755, W - 2 * x, 2));
        }, { bg: '#070609', k: 0.60 }), 2.20, 0.614, 0.460), 0.86);
        { const g = new THREE.PlaneGeometry(w, h, 12, 10), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const a = p.getX(i) / w * 2, b = p.getY(i) / h * 2; p.setXYZ(i, p.getX(i) * (1 - 0.05 * b * b), p.getY(i) * (1 - 0.06 * a * a), 0.010 * (1 - 0.5 * (a * a + b * b))); } crt.face.geometry = g; }
        cased(crt, w * 0.97, h * 0.96, 0.006, SAT, 0.060);      // embutido: del tablero asoma solo el vidrio
        // flecha de la próxima curva: una a cada lado de la marcha, por fuera de las columnas
        for (const r of [false, true]) sz(mount(live(0.060, 0.072, 1100, (S) => { const v = nx(S); return v.a > 0.01 && v.r === r ? Math.round(v.a * 10) + '' + v.l : ''; }, (g, S, W, H) => { const v = nx(S), on = v.a > 0.01 && v.r === r; if (on) chev(g, 2, 4, W - 4, H - 8, r, v.col, v.a); }, { clear: true }), 2.30, 0.606, (r ? -1 : 1) * sd * 0.078), 0.50);
      } else if (cb.id === 'sable') {              // rotor: las vueltas recorren su perímetro desde el vértice de abajo. Marcha al medio, el resto son señas
        const R3 = (a, r) => r * (1 + 0.15 * Math.cos(3 * (a + Math.PI / 2)));
        mount(live(0.168, 0.168, 2300, (S) => gearS(S) + '|' + S.kmh + '|' + Math.round(S.led * 72) + '|' + S.p + '/' + S.pb + '|' + nk(S), (g, S, W, H) => {
          const x = W / 2, y = H / 2, k = W / 0.168, n = 72, v = nx(S);
          for (let i = 0; i < n; i++) { const q = (i + 0.5) / n, a = -Math.PI / 2 - q * TAU, r = R3(a, 0.066) * k, on = clamp(S.led * n - i, 0, 1), C = Math.cos(a), N = Math.sin(a); shade(g, q > 0.90 ? RED : q > 0.76 ? ORG : WHT, 0.13 + 0.80 * on, () => { g.lineWidth = 3.4; g.beginPath(); g.moveTo(x + C * r, y - N * r); g.lineTo(x + C * (r - 0.0062 * k), y - N * (r - 0.0062 * k)); g.stroke(); }); }
          if (S.msg) { mid(g, S.msg, x, y, pixFit(S.msg, W * 0.56, H * 0.2), ORG); return; }
          mid(g, gearS(S), x, y - H * 0.055, S.gear > 9 ? 5.0 : 6.2, WHT); mid(g, String(S.kmh), x, y + H * 0.115, 2.6, LIL);
          tally(g, S.p, x - W * 0.075, y + H * 0.195, W * 0.15, H * 0.026, LIL, 0.8); tally(g, S.pb, x - W * 0.075, y + H * 0.235, W * 0.15, H * 0.026, DIM, 1);
          // próxima curva: se prende la cara del rotor de ese lado, más larga cuanto más cerca
          if (v.a > 0.01) shade(g, v.col, v.a, () => { g.lineWidth = 6; g.beginPath(); const s = v.r ? 1 : -1, L = 0.20 + 0.62 * (1 - v.f); for (let i = 0; i <= 16; i++) { const a = (v.r ? 0 : Math.PI) + s * (0.10 + L * (i / 8 - 1)), r = R3(a, 0.050) * k; if (i) g.lineTo(x + Math.cos(a) * r, y - Math.sin(a) * r); else g.moveTo(x + Math.cos(a) * r, y - Math.sin(a) * r); } g.stroke(); });
        }, { clear: true, k: 0.72 }), 0, 0.580, 0);
      } else if (cb.id === 'nacht') {              // de noche: cinco relojes en fila que se achican siguiendo la hoja. Sin cifras; se leen por el ángulo
        const N0 = { fat: 0.060, rim: SAT, needle: ORG };
        mount(dial(0.043, Object.assign({}, R0, N0, { a0: 235, a1: -20, step: 1000, big: 4000 }), RPM), 0, 0.594, 0.022);
        mount(dial(0.030, Object.assign({ a0: 225, a1: -45, v0: 0, v1: 450, step: 50, big: 150 }, N0), (S) => S.v), 0, 0.594, 0.110);
        mount(dial(0.021, Object.assign({ a0: 200, a1: -20, v0: 0, v1: 300, step: 100, big: 300 }, N0), (S) => (S.N.a > 0.05 ? S.N.dist * sstep(0, 1, S.N.a) : 0)), 0, 0.594, 0.172);
        mount(dial(0.015, Object.assign({ a0: 210, a1: -30, v0: 0, v1: 100, step: 50, big: 100 }, N0), (S) => S.p), 0, 0.594, 0.228);
        mount(dial(0.011, Object.assign({ a0: 210, a1: -30, v0: 0, v1: 100, step: 50, big: 100 }, N0), (S) => S.pb), 0, 0.594, 0.272);
        mount(live(0.040, 0.050, 1500, gearS, (g, S, W, H) => mid(g, gearS(S), W / 2, H / 2, S.gear > 9 ? 4.0 : 5.2, WHT), { clear: true, k: 0.75 }), 0, 0.594, -0.052);
        for (const r of [false, true]) mount(live(0.022, 0.018, 2200, (S) => { const v = nx(S); return v.a > 0.01 && v.r === r ? Math.round(v.a * 10) + '' + v.l + v.num : ''; }, (g, S, W, H) => { const v = nx(S); if (v.a > 0.01 && v.r === r) chev(g, 2, 2, W - 4, H - 4, r, v.col, v.a); }, { clear: true }), 0, 0.553, r ? -0.062 : 0.062);
        mount(live(0.120, 0.020, 1500, (S) => S.msg || '', (g, S, W, H) => { if (S.msg) mid(g, S.msg, W / 2, H / 2, pixFit(S.msg, W, H), RED); }, { clear: true }), 0, 0.640, 0);
      } else if (cb.id === 'mistral') {            // media luna: las vueltas suben por los dos lados a la vez y se encuentran arriba, donde está la marcha
        const K = (a, r) => { const C = Math.cos(a), N = Math.max(0, Math.sin(a)); return [C * (0.330 - 0.022 * r), 0.500 + 0.158 * Math.pow(N, 0.80) - r * 0.066 * Math.pow(N, 0.9)]; };
        const W0 = 0.60, H0 = 0.130, YC = 0.600;
        mount(live(W0, H0, 1500, (S) => gearS(S) + '|' + S.kmh + '|' + Math.round(S.led * 46) + '|' + S.p + '/' + S.pb + '|' + nk(S), (g, S, W, H) => {
          const k = W / W0, at = (a, r) => { const p = K(a, r); return [W / 2 + p[0] * k, H / 2 - (p[1] - YC) * k * 1.10]; }, v = nx(S), n = 46;
          for (const s of [-1, 1]) {
            for (let i = 0; i < n; i++) { const q = (i + 0.5) / n, a = Math.PI / 2 + s * (1 - q) * 1.02 + s * 0.135, on = clamp(S.led * n - i, 0, 1), A = at(a, 0.20), B2 = at(a, 0.44); shade(g, q > 0.90 ? RED : WHT, 0.11 + 0.80 * on, () => { g.lineWidth = 3; g.beginPath(); g.moveTo(...A); g.lineTo(...B2); g.stroke(); }); }
            const on = v.a > 0.01 && (v.r ? -1 : 1) === s; if (on) shade(g, v.col, v.a, () => { g.lineWidth = 5; g.beginPath(); for (let i = 0; i <= 20; i++) { const p = at(Math.PI / 2 + s * (0.20 + (0.12 + 0.78 * (1 - v.f)) * i / 20), 0.76); if (i) g.lineTo(...p); else g.moveTo(...p); } g.stroke(); });      // próxima curva: una raya que crece hacia ese lado
          }
          const c = at(Math.PI / 2, 0.50); if (S.msg) { mid(g, S.msg, c[0], c[1], pixFit(S.msg, W * 0.13, H * 0.3), RED); return; } mid(g, gearS(S), c[0], c[1], S.gear > 9 ? 4.0 : 5.4, WHT);        }, { clear: true, k: 0.72 }), 0, YC, 0);
        // velocidad y autos: grabados en los flancos del monocasco, acostados
        const lay = (w, h, key, fn, z) => { const o = live(w, h, 1700, key, fn, { clear: true, k: 0.70 }); o.position.set(X(2.18), 0.5925, z); o.quaternion.setFromRotationMatrix(q.makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0.029, 0).normalize(), new THREE.Vector3(-0.029, 1, 0).normalize())); root.add(o); };
        lay(0.070, 0.060, (S) => S.kmh, (g, S, W, H) => mid(g, String(S.kmh), W / 2, H / 2, 4.4, WHT), 0.408);
        lay(0.070, 0.060, (S) => S.p + '/' + S.pb, (g, S, W, H) => { tally(g, S.p, 6, H * 0.18, W - 12, H * 0.24, WHT, 0.9); tally(g, S.pb, 6, H * 0.56, W - 12, H * 0.24, LIL, 0.8); }, -0.408);
      } else if (cb.id === 'orca') {               // tres planos, tres datos: a la izquierda la marcha, al medio las vueltas en escalera, a la derecha la velocidad
        mount(live(0.200, 0.096, 1500, (S) => Math.round(S.led * 22) + '|' + nk(S), (g, S, W, H) => {
          for (let i = 0; i < 22; i++) { const q = i / 22, on = clamp(S.led * 22 - i, 0, 1), h = H * (0.10 + 0.52 * q * q), x = W * (0.02 + 0.96 * q); shade(g, q > 0.88 ? RED : WHT, 0.10 + 0.78 * on, () => { g.beginPath(); g.moveTo(x, H * 0.76); g.lineTo(x + h * 0.22, H * 0.76 - h); g.lineTo(x + h * 0.22 + W * 0.024, H * 0.76 - h); g.lineTo(x + W * 0.024, H * 0.76); g.fill(); }); }
          if (S.msg) { mid(g, S.msg, W * 0.34, H * 0.24, pixFit(S.msg, W * 0.6, H * 0.3), RED); return; }
          const v = nx(S); if (v.a > 0.01) { shade(g, v.col, v.a, () => { const w = W * 0.96 * (1 - v.f); g.fillRect(v.r ? W * 0.98 - w : W * 0.02, H * 0.88, w, 4); }); chev(g, W * 0.12, H * 0.30, H * 0.25, H * 0.22, v.r, v.col, v.a); shade(g, v.col, v.a, () => mid(g, v.num, W * 0.36, H * 0.41, 2.4, v.col)); }
        }, { clear: true, k: 0.75 }), 0, 0.594, 0);
        mount(live(0.050, 0.056, 1700, gearS, (g, S, W, H) => { const s = gearS(S), w = s.length > 1 ? W * 0.34 : W * 0.50; seg(g, s, W * (s.length > 1 ? 0.92 : 0.74), H * 0.12, w, H * 0.74, WHT); }, { clear: true, k: 0.75 }), 0, 0.597, -0.205);
        mount(live(0.088, 0.036, 1700, (S) => S.kmh, (g, S, W, H) => seg(g, String(S.kmh), W * 0.92, H * 0.14, W * 0.19, H * 0.70, WHT), { clear: true, k: 0.70 }), 0, 0.598, 0.215);
        mount(live(0.050, 0.024, 1900, (S) => S.p + '/' + S.pb, (g, S, W, H) => { tally(g, S.p, 2, 2, W - 4, H * 0.42, WHT, 0.8); tally(g, S.pb, 2, H * 0.54, W - 4, H * 0.42, RED, 0.8); }, { clear: true }), 0, 0.594, 0.310);
      } else if (cb.id === 'yunque') {             // taller: instrumentos de cuadro iluminados, paleta de aeropuerto y tablero de alarmas
        mount(vu(0.128, 0.068, Object.assign({ a0: 142, a1: 38, num: 7, name: 'R' }, R0, { v0: 3000, step: 500, big: 2000 }), RPM), 2.305, 0.600, 0, 0.12);
        mount(vu(0.088, 0.053, { a0: 134, a1: 46, v0: 0, v1: 450, step: 25, big: 150, num: 6, name: 'V' }, (S) => S.v), 2.305, 0.622, 0.280);
        const fl = sz(mount(live(0.066, 0.092, 1500, gearS, (g, S, W, H) => {
          for (const y of [0.02, 0.51]) box(g, W * 0.04, H * y, W * 0.92, H * 0.47, '#0e0906'); const s = gearS(S); mid(g, s, W / 2, H / 2, s.length > 1 ? 7.0 : 12.5, WHT); box(g, 0, H * 0.492, W, H * 0.016, '#000'); for (const x of [0, W * 0.95]) box(g, x, H * 0.44, W * 0.05, H * 0.12, '#3a2614');
        }, { bg: '#040302', k: 0.7 }), 2.305, 0.606, -0.275), 0.62); cased(fl, 0.066, 0.092, 0.009, SAT, 0.045);
        const an = sz(mount(live(0.190, 0.036, 1500, nk, (g, S, W, H) => {          // tres ventanas: izquierda, velocidad, derecha
          if (S.msg) { warn(g, W, H, S); return; }
          const v = nx(S), w = W / 3, on = v.a > 0.01; for (let i = 0; i < 3; i++) { const a = on && (i === 1 || (i === 2) === v.r) ? v.a : 0; box(g, i * w + 3, 3, w - 6, H - 6, v.col, 0.07 + 0.78 * a); if (i !== 1) chev(g, i * w + w * 0.28, H * 0.20, w * 0.44, H * 0.60, i === 2, '#0a0508', a > 0 ? 1 : 0.6); else if (on) shade(g, '#0a0508', v.a, () => mid(g, v.num, W / 2, H * 0.44, 3.2, '#0a0508')); }
          if (on) cells(g, w + 8, H * 0.80, w - 16, H * 0.10, 8, v.f, v.r, '#0a0508', v.a);
        }), 2.305, 0.578, 0.280), 0.52); cased(an, 0.190, 0.036, 0.006, SAT);
        for (const [y, key] of [[0.628, 'p'], [0.594, 'pb']]) { const g = sz(mount(new THREE.Group(), 2.305, y, 0.382), 0.70), k = counter(3, 0.021, 0.028, key === 'p' ? WHT : ORG); g.add(k); cased(g, 0.063, 0.028, 0.005, SAT); ups.push((dt, S) => k.set(S[key], dt)); g.add(part((b) => { b.box(-0.044, 0, 0.004, 0.011, 0.0024, 0.002, M.num); if (key === 'p') b.box(-0.044, 0, 0.004, 0.0024, 0.011, 0.002, M.num); })); }
      }
      solid.rod([X(1.0), 0.3, 0], [X(1.0), 0.31, 0], 0.01, DRK, 4); if (!B.wheel) root.add(mesh(solid.build(), metal));
      B.upd = (dt, S) => { for (const f of ups) f(dt, S); };
      return B;
    }
    const all = {};
    return { has: (cb) => !!all[cb.id], get: (cb) => all[cb.id] || (all[cb.id] = build(cb)) };
  }

  // =====================================================================
  // Entrada (f.intro): un hilo de luz cerrado, suspendido sobre laca negra. Con el gesto se abre, se acuesta y crece hasta ser el
  // horizonte; al pasar le llega la luz a "FFx4", que después viaja hasta el lugar del título del menú. Ahí el menú enciende
  // como un tubo y, detrás, el mundo entra en foco. Tres mallas con proyección propia dentro de la escena: van por el bloom y el filtro como todo.
  // Unidades: metros, ojo en (0, EYE, 0) mirando a -z, letras en z = -D.
  // =====================================================================
  function createIntro(THREE, renderer, scene) {
    const TN = 0.31, D = 5, EYE = 0.16, HOR = -0.10;             // tangente de medio campo; distancia; altura del ojo; horizonte (medios altos)
    const soft5 = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };
    const group = new THREE.Group(), empty = new THREE.Scene();
    group.visible = false; scene.add(group);
    const u = {
      uA: { value: 1 }, uAsp: { value: 1.6 }, uHz: { value: new THREE.Vector2(HOR, 0) }, uCam: { value: new THREE.Vector3(TN, EYE, 0) },      // tangente, alto del ojo, avance
      uBorn: { value: 0 }, uOpen: { value: 0 }, uWorld: { value: 0 }, uTone: { value: new THREE.Color() }, uAir: { value: 1 },
      uC: { value: new THREE.Vector3() }, uX: { value: new THREE.Vector3() }, uY: { value: new THREE.Vector3() }, uR: { value: 1 }, uDef: { value: 1 }, uPh: { value: new THREE.Vector4() }, uGain: { value: 1 },
      uFoc: { value: 0 }, tW: { value: null }, uName: { value: 1 },      // desenfoque del mundo (px), su imagen, y presencia del nombre
      uT: { value: null }, uBox: { value: new THREE.Vector4() }, uTo: { value: new THREE.Matrix4() }, uK: { value: 0 }, uLit: { value: 0 }, uInk: { value: new THREE.Color() }, uWord: { value: 1 },
    };
    // punto del mundo de la entrada -> pantalla; uHz = alto e inclinación del horizonte
    const PROJ = `uniform float uAsp; uniform vec2 uHz; uniform vec3 uCam;
      vec4 ipos(vec3 p){ float w = -p.z - uCam.z, x = p.x / (uAsp * uCam.x); return vec4(x, (p.y - uCam.y) / uCam.x + uHz.x * w + uHz.y * x, 0.0, w); }\n`;
    const DITH = 'float dith(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }\n';
    const mk = (vs, fs, src, dst, extra) => new THREE.ShaderMaterial({
      uniforms: Object.assign({}, u, extra), vertexShader: PROJ + vs, fragmentShader: DITH + fs, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: src, blendDst: dst, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const add = (g, m, order) => { const o = new THREE.Mesh(g, m); o.frustumCulled = false; o.renderOrder = order; group.add(o); return o; };

    // aire, piso y velo: rgb = luz propia; alfa = cuánto se ve del mundo de atrás
    add(new THREE.PlaneGeometry(2, 2), mk('varying vec2 vP; void main(){ vP = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }', `
      uniform float uA, uAsp, uBorn, uOpen, uWorld, uR, uAir, uFoc; uniform vec2 uHz; uniform vec3 uCam, uTone, uC; uniform sampler2D tW; varying vec2 vP;
      // el mundo fuera de foco: disco de radio uFoc (px) sobre la imagen ya dibujada, con el nivel de mipmap que cubre el hueco entre muestras
      vec3 soft(vec2 p, float R){
        vec2 px = 1.0 / vec2(textureSize(tW, 0)); float lod = max(0.0, log2(R * 0.32)), W = 0.0, n = clamp(floor(R * 4.5), 12.0, 48.0); vec3 s = vec3(0.0);      // menos muestras a medida que enfoca
        for (int i = 0; i < 48; i++) { if (float(i) >= n) break; float q = (float(i) + 0.5) / n, a = float(i) * 2.39996323, k = exp(-q * 2.4); s += k * textureLod(tW, p + vec2(cos(a), sin(a)) * sqrt(q) * R * px, lod).rgb; W += k; }
        return s / W;
      }
      void main(){
        float e = vP.y - uHz.x - uHz.y * vP.x, a = abs(e), x = vP.x * uAsp;
        float wide = mix(0.55, 3.2, uOpen), side = exp(-x * x / (wide * wide));
        vec3 lav = vec3(0.61, 0.58, 0.69), c = vec3(0.0);
        // el horizonte: apenas una diferencia de negro; al abrirse, la luz que queda en el borde del mundo
        c += lav * (0.0055 * exp(-a * 9.0) + 0.0030 * exp(-a * 2.2)) * side * uBorn;
        c += mix(uTone, lav, 0.55) * (0.060 * exp(-a * 13.0) + 0.026 * exp(-a * 3.4)) * side * uOpen;
        if (e < 0.0) {                                           // laca: devuelve muy poco, y más cuanto más rasante
          float t = uCam.y / max(-e * uCam.x, 1e-4); vec2 q = vec2(x * uCam.x * t - uC.x, uCam.z + t + uC.z);
          float r2 = 0.35 + uR * uR * 0.5;
          c += uTone * 0.030 * exp(-dot(q, q) / (2.0 * r2)) / (1.0 + uR * uR * 0.35) * uBorn;
          c *= 1.0 - 0.35 * smoothstep(0.0, 0.9, -e);
        }
        float w = uWorld;
        c *= uAir * uA;
        if (uFoc > 0.0) c += soft(vP * 0.5 + 0.5, uFoc) * mix(1.0, w, uA);      // con uFoc detrás no hay nada dibujado: el mundo llega por tW
        c += dith(gl_FragCoord.xy) * 0.0011 * (1.0 - w);
        gl_FragColor = vec4(max(c, 0.0), mix(1.0, w, uA));
      }`, THREE.OneFactor, THREE.SrcAlphaFactor), 890);

    // el hilo: cinta fina que siempre mira al ojo. Curva cerrada con dos ondas propias; al abrirse se vuelve círculo
    const NR = 720, ra = new Float32Array((NR + 1) * 6), ix = [];
    for (let i = 0; i <= NR; i++) { ra.set([i / NR * TAU, -1, 0, i / NR * TAU, 1, 0], i * 6); if (i < NR) { const k = i * 2; ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); } }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(ra, 3)); rg.setIndex(ix);
    const thread = (mir) => mk(`uniform vec3 uC, uX, uY; uniform float uR, uDef; uniform vec4 uPh; varying float vS, vB, vH;
      vec3 at(float a){
        float r = uR * (1.0 + uDef * (0.06 * sin(2.0 * a + uPh.x) + 0.025 * sin(3.0 * a - uPh.y)));
        float z = uR * uDef * (0.31 * sin(2.0 * a + uPh.z) + 0.05 * sin(3.0 * a + uPh.x * 0.7));
        return uC + (uX * cos(a) + uY * sin(a)) * r + cross(uX, uY) * z;
      }
      void main(){
        vec3 p = at(position.x), t = at(position.x + 0.004) - at(position.x - 0.004);
        float h = max(p.y, 0.0);
        ${mir ? 'p.y = -p.y; t.y = -t.y;' : ''}
        vec3 v = p - vec3(0.0, uCam.y, -uCam.z); float w = max(-v.z, 0.0);
        vec3 n = cross(t, v); float ln = length(n), end = ln / max(length(t) * length(v), 1e-6); n /= max(ln, 1e-6);      // end: 0 donde el hilo apunta al ojo

        float hw = 0.0125 * ${mir ? '(1.0 + 1.6 * h)' : '1.0'};
        vS = position.y; vH = h;
        vB = (0.58 + 0.42 * sin(position.x + uPh.w) * min(uDef * 1.2, 1.0)) * smoothstep(0.7, 3.6, w) * mix(1.0, smoothstep(${mir ? '0.0, 0.95' : '-0.05, 0.80'}, end), min(uDef * 2.0, 1.0));     // lo que pasa junto al ojo se pierde
        gl_Position = ipos(p + n * position.y * hw * max(w, 0.02));
      }`, `uniform float uA, uGain; uniform vec3 uTone; varying float vS, vB, vH;
      void main(){
        float d = vS * ${mir ? '9.0' : '12.5'}, s = 1.0 - vS * vS;
        float core = exp(-d * d * ${mir ? '0.30' : '0.55'}), halo = s * s / (1.0 + d * d * 0.55);
        vec3 c = mix(uTone, vec3(1.0, 0.96, 0.92), ${mir ? '0.15' : '0.45 * core'}) * core * ${mir ? '0.26 * exp(-vH * 0.9)' : '1.55'} + uTone * halo * ${mir ? '0.022' : '0.085'};
        gl_FragColor = vec4(c * vB * uGain * uA, 1.0);
      }`, THREE.OneFactor, THREE.OneFactor);
    add(rg, thread(true), 904); add(rg, thread(false), 905);      // debajo de la placa del menú (910): al encender, el panel tapa la línea

    // las letras: la textura lleva un margen de MG celdas. uTo = lugar final (plano del título del menú); uK = cuánto viajó
    const MG = 2, KT = 30, W = pixW('FFx4', { bold: true }), HC = pixH(), cv = document.createElement('canvas');
    cv.width = (W + MG * 2) * KT; cv.height = (HC + MG * 2) * KT;
    pixText(cv.getContext('2d'), 'FFx4', MG * KT, MG * KT, KT, '#ffffff', { bold: true });
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); u.uT.value = tex;
    const CAP = 0.40, cell = CAP / HC, BASE = 0.31;
    u.uBox.value.set(W * cell / 2, BASE, BASE + CAP, D);
    const wg = new THREE.PlaneGeometry(1, 1), F = (n) => Number(n).toFixed(5);
    const word = (mir) => mk(`uniform vec4 uBox; uniform mat4 uTo; uniform float uK; varying vec2 vUv; varying float vX, vH;
      void main(){
        vUv = uv;
        vec3 p = vec3((uv.x - 0.5) * ${F((W + MG * 2) * cell)}, ${F(BASE - MG * cell)} + uv.y * ${F((HC + MG * 2) * cell)}, -uBox.w);
        vX = p.x / uBox.x; vH = max(p.y, 0.0);
        ${mir ? 'p.y = -p.y;' : ''}
        vec4 a = ipos(p); a /= uBox.w;
        ${mir ? 'gl_Position = a;' : `vec4 b = uTo * vec4(uv.x * ${F(W + MG * 2)} - ${F(MG)}, ${F(HC + MG)} - uv.y * ${F(HC + MG * 2)}, 0.0, 1.0), o = uTo * vec4(${F(W / 2)}, ${F(HC / 2)}, 0.0, 1.0);
        gl_Position = mix(a, b / o.w, uK);`}
      }`, `uniform sampler2D uT; uniform float uA, uLit, uWord, uName; uniform vec3 uInk; varying vec2 vUv; varying float vX, vH;
      void main(){
        float l = clamp(uLit * 1.9 - abs(vX) * 0.9, 0.0, 1.0); l = l * l * l * (l * (l * 6.0 - 15.0) + 10.0);      // la luz llega del centro hacia afuera
        ${mir ? `float s = 0.0, k = 0.0, r = 0.012 + 0.085 * vH;            // se desenfoca con la altura
        for (int i = -4; i <= 4; i++) { float f = float(i) / 4.0, g = exp(-f * f * 2.2); s += g * texture2D(uT, vUv + vec2(0.0, f * r), 1.0 + vH * 3.0).a; k += g; }
        float a = s / k * 0.20 * exp(-vH * 1.5);
        gl_FragColor = vec4(uInk * a * l * uWord * uA, 1.0);` : `float a = texture2D(uT, vUv).a * l * uA * uName;
        gl_FragColor = vec4(uInk * a, a);`}
      }`, THREE.OneFactor, mir ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor);
    const wordR = add(wg, word(true), 953), wordO = add(wg, word(false), 954);

    const I = { on: false, solid: false, ready: false, age: 0, tc: -1, hold: 0, still: 0, k: 0, lit: -1, foc: 0, out: 1, heat: 0, near: 0, px: 0, py: 0, x: 0, xV: 0, y: 0, yV: 0, wait: 0 };
    // LAND: s en que el nombre llegó a la esquina (conviene que `dur` valga lo mismo: ahí nace el menú). Desde el encendido (I.lit, s): NAME = el
    // título del menú, ya a pleno, toma el lugar del nombre que viajó (de un cuadro al otro: superpuestos, engordan); FOCUS = el mundo entra en foco
    const LAND = 8.8, NAME = 0.44, FOCUS = [0.62, 2.02];
    const cold = new THREE.Color(0.66, 0.61, 0.80), warm = new THREE.Color(1.0, 0.66, 0.36), white = new THREE.Color('#f4f0e4').multiplyScalar(0.80), first = new THREE.Color(0.66, 0.60, 0.54);
    const to = (k, want, dt, w) => { const v = k + 'V', e = I[k] - want, d = Math.exp(-w * dt), b = I[v] + w * e; I[k] = want + (e + b * dt) * d; I[v] = (I[v] - w * b * dt) * d; };
    const X = u.uX.value, Y = u.uY.value, N = new THREE.Vector3(), Q = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), m4 = new THREE.Matrix4();
    return {
      I, group, empty, u,
      get lending() { return I.on && I.lit < NAME; },          // el nombre todavía lo pone la entrada
      // f = cuadro; prep() arma algo pesado y devuelve true si quedó trabajo; warm() calienta los shaders. Todo eso pasa en negro, antes de que nazca la luz
      begin(dt, f, prep, warmUp) {
        if (f.intro) {
          if (!I.on) Object.assign(I, { on: true, ready: false, age: 0, still: 0, k: 0, lit: -1, foc: 0, out: 1, wait: 0 });
          I.tc = f.intro.tc; I.hold = f.intro.hold || 0;
          I.still += ((I.hold > 0 || I.tc >= 0 ? 1 : 0) - I.still) * ease(dt, 0.45);      // desde el gesto contiene el aliento: su propio tiempo casi se detiene
          if (!I.ready) {
            if (I.tc >= 0) I.ready = true;                       // ya tocaron: lo que falte se arma en el menú
            else if (++I.wait > 1 && !prep()) { warmUp(); I.ready = true; I.wait = 0; }
          } else I.age += Math.min(dt, 0.034) * (1 - 0.85 * I.still * sstep(3.5, 5.5, I.age));      // si todavía estaba naciendo, termina de nacer
        } else if (I.on) {
          if (I.tc < 0) I.on = false; else { I.tc += dt; I.age += dt * 0.15; }
          if (f.cam !== 'menu') I.out -= dt / 0.35;              // arrancó antes de que terminara de disolverse
          else if (I.tc >= LAND) I.lit = Math.max(0, I.lit) + dt;      // ya hay menú y el nombre llegó: enciende
          if (I.lit >= FOCUS[1] || I.out <= 0) I.on = false;
        }
        group.visible = I.on; I.solid = false;
      },
      // titleM4: celdas del título -> pantalla, con la cámara del menú ya puesta
      update(dt, f, aspect, titleM4) {
        if (!I.on) return;
        // Puntuación: una sola cosa por vez y quietud entre una y otra. Segundos desde el gesto:
        //   0-2,6 el hilo se abre y se acuesta · quietud · 3,5-4,5 llega la luz a "FFx4" · quietud larga · 7,9-8,8 viaja a la esquina ·
        //   8,8-9,35 enciende el menú, como un tubo · 9,4-10,8 el mundo entra en foco
        // w: el giro arranca en una pose que no se parece a nada
        const tc = I.tc < 0 ? -1 : I.tc, go = tc >= 0, t = I.age, w = t + 27, beat = (a, b) => soft5(a, b, tc);
        // el puntero: atención, no control. Sin puntero, una deriva propia. Desde el gesto queda donde estaba: al pasar a pantalla completa el
        // puntero cambia de lugar sin que nadie lo mueva
        const p = f.pointer, held = go || I.hold > 0, here = p && p.inside && !held ? 1 : 0;
        if (!held) {
          I.px = here ? clamp(p.x, -1, 1) : 0.30 * Math.sin(t * 0.113) + 0.16 * Math.sin(t * 0.071 + 2); I.py = here ? clamp(p.y, -1, 1) : 0.22 * Math.sin(t * 0.089 + 1) + 0.12 * Math.sin(t * 0.047);
          I.near = here ? Math.exp(-((p.x * aspect) ** 2 + (p.y - 0.12) ** 2) * 1.5) : 0;
        }
        to('x', I.px, dt, 1.5); to('y', I.py, dt, 1.5);
        I.heat += ((go ? 0.25 : I.near) - I.heat) * ease(dt, go ? 3.0 : 1.1);
        const open = beat(0, 2.6), lay = beat(0, 2.1), born = go ? Math.max(soft5(0.4, 5.0, t), beat(0, 1.2)) : soft5(0.4, 5.0, t);
        const calm = 1 - lay;                                    // 0 con la línea ya plana: desde ahí nada respira ni deriva
        // hilo: gira y se deforma con períodos que no coinciden nunca (de 40 s a 2 min)
        const breath = (Math.sin(t * 0.52) * 0.5 + Math.sin(t * 0.337 + 1.3) * 0.5) * calm;
        const yaw = 0.7 + w * 0.067 + 0.35 * Math.sin(w * 0.083) + I.x * 0.55, tilt = 0.95 + 0.42 * Math.sin(w * 0.059 + 0.6) - I.y * 0.40;
        N.set(Math.sin(yaw) * Math.sin(tilt), Math.cos(tilt), Math.cos(yaw) * Math.sin(tilt));
        if (N.y < 0) N.negate();
        N.lerp(UP, lay).normalize();
        Q.set(1, 0, 0); X.copy(Q).addScaledVector(N, -Q.dot(N)).normalize(); Y.crossVectors(N, X);
        u.uR.value = 0.31 * (1 + 0.025 * breath) * Math.exp(open * 7.4);
        u.uDef.value = (1 - beat(0, 1.7)) * (0.85 + 0.15 * Math.sin(t * 0.041));
        u.uPh.value.set(w * 0.047, w * 0.063 + 1, w * 0.038 + 2.1, -w * 0.09);
        u.uC.value.set(I.x * 0.09 * calm, BASE + CAP / 2 + (0.018 * breath - 0.05 * I.heat + I.y * 0.03) * calm - 0.18 * lay, -D);
        // luz
        // el mundo llega oscuro y fuera de foco: primero gana luz, y el foco termina de cerrar un poco después
        const leave = beat(7.9, 8.9), fp = clamp((I.lit - FOCUS[0]) / (FOCUS[1] - FOCUS[0]), 0, 1), world = soft5(0, 0.72, fp), out = clamp(I.out, 0, 1);
        I.foc = fp > 0 ? Math.max(0.01, 30 * Math.pow(1 - soft5(0.05, 1, fp), 1.4) * out) : 0;      // radio en px para 1080 de alto
        u.uTone.value.copy(cold).lerp(warm, clamp(0.10 + 0.05 * breath + 0.72 * I.heat, 0, 1));
        u.uGain.value = born * (0.62 + 0.07 * breath + 0.20 * I.heat * calm - 0.12 * lay) * (1 - soft5(0, 0.32, fp));      // la línea se apaga en su lugar mientras el mundo todavía es una mancha
        u.uBorn.value = born; u.uOpen.value = beat(0.4, 2.6); u.uAir.value = 1 - world; u.uWorld.value = world;
        u.uLit.value = beat(3.5, 4.5);
        u.uInk.value.copy(first).lerp(white, beat(3.6, 4.6));
        u.uWord.value = 1 - beat(7.9, 8.5);
        // cámara: un avance de pocos centímetros mientras el hilo se abre; después, quieta
        u.uAsp.value = aspect; u.uCam.value.z = -0.22 + 0.34 * open;
        // en pantallas angostas las letras y el hilo se alejan
        u.uCam.value.x = TN * Math.max(1, 1.25 / aspect);
        I.k = leave;
        u.uTo.value.copy(titleM4); u.uK.value = leave;
        u.uName.value = I.lit < NAME ? 1 : 0; u.uA.value = out;
        wordO.visible = u.uLit.value > 0; wordR.visible = u.uLit.value > 0 && u.uWord.value > 0;
        I.solid = I.ready && world <= 0 && I.out >= 1;           // el mundo todavía no se ve: no hace falta dibujarlo
      },
    };
  }

  // =====================================================================
  // Menú dentro del mundo: planos de luz sujetos a la cámara, dibujados en la misma escena. Pasan por el bloom y por el
  // filtro como todo lo demás. Las texturas se redibujan solo cuando cambia `rev`; el foco y el medidor se mueven por uniforms.
  // Unidades: 1 = medio alto de pantalla. Los paneles se arman en celdas de fuente (CELL).
  // =====================================================================
  function createMenu(THREE, renderer, scene) {
    const CELL = 0.0076, CW = 200, K = 4;       // tamaño de celda, celdas de ancho del panel, px de textura por celda
    const INK = { cyan: '#bdb8ab', white: '#f4f0e4', orange: '#ff8a2a', red: '#ff8a2a', dim: '#807c72' };      // solo blanco (pleno, medio, apagado) y naranja, sobre negro
    const PAD = 8, HT = 40, HD = 50;            // celdas: margen, alto del título, alto del detalle
    const root = new THREE.Group(), left = new THREE.Group(), mid = new THREE.Group();
    root.visible = false; root.add(left, mid); scene.add(root);
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    // color premultiplicado; el alfa de la escena queda "propio": ni estrías ni túnel sobre el menú (ver alfa de msRT)
    const mk = (fs, uniforms, dim) => new THREE.ShaderMaterial({
      uniforms: Object.assign({ uA: { value: 0 } }, uniforms), depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: dim ? THREE.ZeroFactor : THREE.OneFactor, blendDst: dim ? THREE.SrcAlphaFactor : THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: dim ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uA; varying vec2 vUv;\n' + fs,
    });
    const sheet = (wc, hc) => {                  // lienzo de wc x hc celdas
      const c = document.createElement('canvas'); c.width = wc * K; c.height = hc * K;
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace; t.premultiplyAlpha = true; t.anisotropy = aniso;
      return { c, g: c.getContext('2d'), t, wc, hc };
    };
    const plane = (parent, w, h, m, order) => {
      const o = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
      o.scale.set(w * CELL, h * CELL, 1); o.renderOrder = order; o.frustumCulled = false; parent.add(o); return o;
    };
    // Falla de cinta, muy de vez en cuando (ver glitch): uGb = franja (centro, semialto, corrimiento, hasta dónde está dibujada),
    // uGc = (desalineación de color, brillo). En reposo no hace nada
    const TAP = `uniform vec4 uGb; uniform vec2 uGc;
      vec4 tap(sampler2D t, vec2 p){
        float b = step(abs(vUv.y - uGb.x), uGb.y); p.x += b * uGb.z;
        vec4 c = texture2D(t, p); c.r = texture2D(t, p + vec2(uGc.x, 0.0)).r; c.b = texture2D(t, p - vec2(uGc.x, 0.0)).b;
        return vec4(c.rgb * uGc.y, c.a) * mix(1.0, mix(0.10, 1.0, 1.0 - smoothstep(uGb.w - 0.03, uGb.w + 0.03, vUv.x)), b);
      }\n`;
    const calm = () => ({ uGb: { value: new THREE.Vector4(0, -1, 0, 2) }, uGc: { value: new THREE.Vector2(0, 1) } });
    const TEXT = TAP + 'uniform sampler2D uT; uniform float uGain; void main(){ vec4 t = tap(uT, vUv); gl_FragColor = vec4(t.rgb * uGain, t.a) * uA; }';
    const text = (s, gain) => mk(TEXT, Object.assign({ uT: { value: s.t }, uGain: { value: gain } }, calm()));

    // fondo atenuado (pausa y calibración): baja la exposición de la escena, no la tapa
    const dimM = mk('uniform float uDim; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, mix(1.0, uDim, uA)); }', { uDim: { value: 0.4 } }, true);
    const dim = plane(root, 1, 1, dimM, 900); dim.scale.set(12, 8, 1); dim.position.z = -0.5;

    // placa: negro translúcido que se pierde hacia el centro, con filo blanco a la izquierda y renglones tenues
    const plateM = mk(`uniform float uSoft; uniform vec2 uCells;
      void main(){
        vec2 p = vUv * uCells; float x = vUv.x, y = min(vUv.y, 1.0 - vUv.y);
        float body = mix(1.0, 1.0 - smoothstep(0.84, 1.0, x), uSoft) * smoothstep(0.0, 0.02, y);
        float edge = exp(-abs(p.x - 1.5) * 1.6) + (1.0 - uSoft) * exp(-abs(uCells.x - p.x - 1.5) * 1.6);
        float ends = exp(-min(p.y, uCells.y - p.y) * 1.8) * mix(1.0, 1.0 - smoothstep(0.1, 0.95, x), uSoft);
        gl_FragColor = vec4(vec3(0.0045, 0.0042, 0.0038) * body + vec3(0.36, 0.34, 0.30) * (edge * 0.75 + ends * 0.55), 0.95 * body + 0.05 * edge) * uA;
      }`, { uSoft: { value: 1 }, uCells: { value: new THREE.Vector2(CW, 200) } });
    const PW = CW * 1.13, plate = plane(left, PW, 200, plateM, 910);

    const title = sheet(CW, HT), titleM = text(title, 0.80), titleO = plane(left, CW, HT, titleM, 940);
    const MAXE = 40; let entH = 16;              // renglones como máximo; alto de renglón en celdas
    const tower = sheet(CW, MAXE * 15);
    // Encendido de tubo en buen estado: un amago tenue, casi se apaga, otro más firme, y queda. [cuánto sube o baja, desde, hasta] en s
    const TUBE = [[0.22, 0, 0.045], [-0.19, 0.055, 0.105], [0.50, 0.165, 0.215], [-0.40, 0.23, 0.29], [0.87, 0.32, 0.42]];
    const tube = (t) => TUBE.reduce((a, [d, x, y]) => a + d * sstep(x, y, t), 0);
    const towerM = mk(TAP + `uniform sampler2D uT; uniform float uTop, uView, uGain, uTot, uFire; uniform vec2 uEdge;
      float tube(float t){ return ${TUBE.map(([d, x, y]) => `${d.toFixed(3)} * smoothstep(${x.toFixed(3)}, ${y.toFixed(3)}, t)`).join(' + ')}; }
      void main(){
        float v = uTop + (1.0 - vUv.y) * uView;                 // renglones visibles: ventana sobre la textura
        float row = floor((1.0 - vUv.y) * uView), late = 0.07 * row / max(uView, 1.0) + 0.05 * fract(sin(row * 12.9898 + 4.1) * 43758.5453);
        vec4 t = v < 0.0 || v > uTot ? vec4(0.0) : tap(uT, vec2(vUv.x, 1.0 - v / uTot));
        float f = mix(1.0, smoothstep(0.0, 0.09, 1.0 - vUv.y), uEdge.x) * mix(1.0, smoothstep(0.0, 0.09, vUv.y), uEdge.y);
        gl_FragColor = vec4(t.rgb * uGain, t.a) * uA * f * tube(uFire - late);
      }`, Object.assign({ uFire: { value: 9 }, uT: { value: tower.t }, uTop: { value: 0 }, uView: { value: 1 }, uTot: { value: 1 }, uGain: { value: 1.05 }, uEdge: { value: new THREE.Vector2() } }, calm()));
    const towerO = plane(left, CW, 100, towerM, 940);
    // barra del foco: luz naranja que se desliza de renglón en renglón
    const barM = mk(`void main(){ float x = vUv.x, y = abs(vUv.y - 0.5) * 2.0;
        float b = (1.0 - smoothstep(0.86, 1.0, y)) * (1.0 - smoothstep(0.35, 1.0, x)), l = 1.0 - smoothstep(0.012, 0.016, x);
        gl_FragColor = vec4(vec3(0.62, 0.150, 0.018) * b * 0.62 + vec3(1.0, 0.27, 0.035) * l * (1.0 - smoothstep(0.86, 1.0, y)) * 1.3, 0.35 * b) * uA; }`, {});
    const barO = plane(left, CW, 16, barM, 930);
    const detail = sheet(CW, HD), detailM = text(detail, 1.05), detailO = plane(left, CW, HD, detailM, 940);

    // calibración: panel centrado y medidor vivo aparte
    const MW = 236, MH = 142, calib = sheet(MW, MH), calibM = text(calib, 0.9);
    const mplateM = mk(plateM.fragmentShader.split('varying vec2 vUv;\n')[1], { uSoft: { value: 0 }, uCells: { value: new THREE.Vector2(MW, MH) } });
    plane(mid, MW, MH, mplateM, 910); plane(mid, MW, MH, calibM, 940);
    const meterM = mk(`uniform float uLevel;
      void main(){ float n = 25.0, i = floor(vUv.x * n), f = fract(vUv.x * n), c = (i - 12.0) / 12.0;
        float seg = smoothstep(0.08, 0.14, f) * (1.0 - smoothstep(0.86, 0.92, f)) * smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
        float on = abs(c) < 0.01 ? 1.0 : clamp((abs(uLevel) - abs(c)) * 12.0 + 1.0, 0.0, 1.0) * step(0.0, uLevel * c);
        vec3 k = abs(c) > 0.7 ? vec3(0.9, 0.22, 0.03) : vec3(0.46, 0.44, 0.39);
        gl_FragColor = vec4(k * mix(0.07, 1.1, on), 0.6) * seg * uA; }`, { uLevel: { value: 0 } });
    const meterO = plane(mid, MW - 40, 12, meterM, 945);

    const M = { rev: null, screen: '', focus: 0, key: '', meterY: 70, bar: 0, barV: 0, top: 0, topV: 0, view: 8, a: 0, t: 0, entry: [], level: 0, jump: true };
    // fallas: una sola por vez, cada 4 a 13 s sin ritmo, de 0,14 a 0,36 s. 0 titilado leve (hasta 14 % menos de luz), 1 una franja se corre,
    // 2 los colores se desalinean y vuelven, 3 un renglón tarda en dibujarse
    const GL = M.glitch = { wait: 5, kind: -1, t: 0, dur: 0, m: null, y: 0, h: 0, amt: 0 }, MATS = [titleM, towerM, detailM, calibM];
    function glitch(dt, isC) {
      for (const q of MATS) { q.uniforms.uGb.value.set(0, -1, 0, 2); q.uniforms.uGc.value.set(0, 1); }
      if (GL.kind < 0) {
        if (M.a < 1 || (GL.wait -= dt) > 0) return;
        const r = Math.random; GL.kind = [0, 0, 1, 1, 2, 3][Math.floor(r() * 6)]; GL.t = 0; GL.dur = [0.34, 0.14, 0.24, 0.36][GL.kind];
        GL.m = isC ? calibM : GL.kind === 3 || r() < 0.7 ? towerM : r() < 0.5 ? titleM : detailM;
        const n = GL.m === towerM ? M.view : 6; let i = Math.floor(r() * n);
        if (GL.m === towerM && GL.kind === 3 && Math.abs(i - (M.bar - M.top)) < 0.6) i = (i + 1) % n;      // el renglón elegido siempre se lee
        GL.y = 1 - (i + 0.5) / n; GL.h = (GL.kind === 3 ? 0.5 : 0.18 + 0.4 * r()) / n; GL.amt = (r() < 0.5 ? -1 : 1) * (0.5 + 0.5 * r());
      }
      GL.t += dt; const k = GL.t / GL.dur;
      if (k >= 1) { GL.kind = -1; GL.wait = Math.random() < 0.15 ? 0.6 : 4 + 9 * Math.random(); return; }
      const env = Math.sin(Math.PI * k);
      if (GL.kind === 0) for (const q of MATS) q.uniforms.uGc.value.y = 1 - 0.14 * env * (0.55 + 0.45 * Math.cos(k * TAU * 2));
      else if (GL.kind === 2) for (const q of MATS) q.uniforms.uGc.value.x = 0.0035 * GL.amt * env;
      else GL.m.uniforms.uGb.value.set(GL.y, GL.h, GL.kind === 1 ? 0.014 * GL.amt : 0, GL.kind === 3 ? k * 1.1 : 2);
    }
    const clear = (s) => s.g.clearRect(0, 0, s.c.width, s.c.height);
    const spring = (o, k, want, dt, w) => { const v = k + 'V', e = o[k] - want, d = Math.exp(-w * dt), b = o[v] + w * e; o[k] = want + (e + b * dt) * d; o[v] = (o[v] - w * b * dt) * d; };
    // los textos llegan en mayúsculas; los nombres de modelo recuperan su x chica (FFX4 -> FFx4, mismo ancho)
    const T = (s, str, x, y, sc, col, o) => pixText(s.g, String(str).replace(/\b([A-Z])\1X(\d{1,2})\b/g, '$1$1x$2'), x * K, y * K, sc * K, col, o);      // todo en celdas

    function drawTitle(m) {
      clear(title);
      const name = m.title || 'FFx4', sc = pixFit(name, 118, 26, { bold: true });
      if (!M.lend) T(title, name, PAD, 4, sc, INK.white, { bold: true });      // lend: el nombre todavía viene en viaje (ver createIntro)
      const w = PAD + pixW(name, { bold: true }) * sc + 8, sub = pixWrap(m.subtitle, CW - w - PAD);
      sub.slice(0, 2).forEach((l, i) => T(title, l, w, 6 + i * (pixH() + 4), 1, INK.cyan));
      title.g.fillStyle = INK.cyan; title.g.fillRect(PAD * K, (HT - 6) * K, (CW - PAD * 2) * K, 2);
      title.g.fillStyle = INK.orange; title.g.fillRect(PAD * K, (HT - 7) * K, 40 * K, 4);
      title.t.needsUpdate = true;
    }
    function drawTower(m) {
      const rows = m.rows || [], E = M.entry = []; let sec = null;
      rows.forEach((r, i) => { if (r.section && r.section !== sec) { sec = r.section; E.push({ tag: String(sec) }); } E.push({ r, i }); });
      entH = Math.min(15, Math.floor(tower.hc / Math.max(1, E.length)));
      clear(tower);
      const off = Math.round((entH - pixH()) / 2), g = tower.g;
      E.forEach((e, j) => {
        const y = j * entH + off;
        if (e.tag) {
          T(tower, e.tag.toUpperCase(), PAD, y, 1, INK.cyan);
          const x = PAD + pixW(e.tag) + 6; g.fillStyle = INK.dim; g.fillRect(x * K, (y + pixH() / 2) * K, (CW - PAD - x) * K, 2);
          return;
        }
        const r = e.r, on = e.i === m.focus, act = r.kind === 'action', lab = String(r.label || r.id || ''), val = act ? String(r.value || '') : String(r.value === undefined || r.value === null ? '' : r.value);
        const o = on ? { bold: true } : {}, arrows = on && r.kind === 'choice' ? 18 : 0, room = CW - PAD * 2 - 6 - arrows;
        const sc = Math.min(1, (room - 6) / Math.max(1, pixW(lab, o) + pixW(val, o))), dy = (1 - sc) * pixH() / 2;
        T(tower, lab, PAD + 6, y + dy, sc, on ? INK.white : '#d2cdc0', o);
        if (val) T(tower, val, CW - PAD - arrows / 2, y + dy, sc, on ? '#ffe2b8' : INK.cyan, Object.assign({ align: 'right' }, o));
        if (arrows) for (const q of [-1, 1]) {
          const x = q > 0 ? CW - PAD - 5 : CW - PAD - arrows / 2 - pixW(val, o) * sc - 9;
          g.fillStyle = '#ffe2b8';
          for (let k = 0; k < 4; k++) g.fillRect((x + (q > 0 ? k : 3 - k)) * K, (y + pixH() / 2 - 3.5 + k) * K, K, (7 - 2 * k) * K);
        }
      });
      tower.t.needsUpdate = true;
      towerM.uniforms.uTot.value = tower.hc / entH;
    }
    function drawDetail(m) {
      clear(detail);
      const g = detail.g, r = (m.rows || [])[m.focus], w = CW - PAD * 2 - 6, x0 = PAD + 6;
      if (r && r.kind === 'choice' && r.options && r.options.length) {
        // opciones en fila; si no entran, la ventana se centra en la elegida
        const it = r.options.map((s, i) => ({ s: String(s), w: pixW(String(s), i === r.index ? { bold: true } : {}) })), gap = 9;
        let tot = -gap, at = 0;
        it.forEach((q, i) => { if (i === r.index) at = tot + gap + q.w / 2; tot += q.w + gap; });
        const sh = tot <= w ? 0 : clamp(at - w / 2, 0, tot - w);
        g.save(); g.beginPath(); g.rect(x0 * K, 0, w * K, 24 * K); g.clip();
        let x = x0 - sh;
        it.forEach((q, i) => {
          const on = i === r.index;
          if (!on && (x < x0 - 1 || x + q.w > x0 + w + 1)) { x += q.w + gap; return; }      // nada de palabras cortadas
          T(detail, q.s, x, 3, 1, on ? INK.orange : INK.dim, on ? { bold: true } : {});
          if (on) { g.fillStyle = INK.orange; g.fillRect(x * K, (6 + pixH()) * K, q.w * K, 1.5 * K); }
          x += q.w + gap;
        });
        g.restore();
      } else if (r && r.kind === 'slider') {
        const n = 25, k = clamp(+r.frac || 0, 0, 1) * n;
        for (let i = 0; i < n; i++) { g.globalAlpha = i < k - 0.01 ? 1 : 0.16; g.fillStyle = INK.orange; g.fillRect((x0 + i * w / n) * K, 3 * K, (w / n - 1.6) * K, 10 * K); }
        g.globalAlpha = 1;
      }
      // aviso y ayuda: la letra más grande con la que entran los dos en el lugar que queda
      const low = [[m.notice, INK.orange], [m.hint, INK.cyan]].filter((q) => q[0]), y1 = r && r.kind !== 'action' ? 21 : 4;
      for (const k of [1, 0.9, 0.8, 0.7, 0.6]) {
        const ls = []; for (const [s, col] of low) for (const l of pixWrap(s, w / k)) ls.push([l, col]);
        const st = pixH() * k + 2.5;
        if (y1 + ls.length * st > HD - 4 && k > 0.6) continue;
        ls.forEach(([l, col], i) => T(detail, l, x0, y1 + i * st, k, col));
        break;
      }
      detail.t.needsUpdate = true;
    }
    function drawCalib(c, m) {
      clear(calib);
      const w = MW - 28, cx = MW / 2, H = pixH();
      T(calib, c.total ? 'STEP ' + c.step + ' OF ' + c.total : m.title || '', cx, 8, 1, INK.cyan, { align: 'center' });
      let sc = 2, ls = pixWrap(c.text, w / sc, { bold: true });
      if (ls.length > 2 || ls.some((l) => pixW(l, { bold: true }) * sc > w)) { sc = 1.5; ls = pixWrap(c.text, w / sc, { bold: true }); }
      let y = 8 + H + 9;
      for (const l of ls.slice(0, 3)) { T(calib, l, cx, y, Math.min(sc, w / pixW(l, { bold: true })), INK.white, { align: 'center', bold: true }); y += (H + 3) * sc; }
      y += 3;
      const low = [[c.detail, INK.cyan], [m.notice, INK.orange], [c.canSkip ? (m.hint || 'You can skip this') : m.hint, INK.dim]];
      M.meterY = Math.min(MH - 62, Math.max(y + 4, 62));
      y = M.meterY + 18;
      const bt = m.rows || [], end = bt.length ? MH - 20 : MH - 3;
      for (const k of [1, 0.9, 0.8, 0.7]) {                       // detalle, aviso y ayuda: la letra más grande con la que entran
        const L = []; for (const [s, col] of low) if (s) for (const l of pixWrap(s, w / k)) L.push([l, col]);
        const st = H * k + 2.5;
        if (y + L.length * st > end && k > 0.7) continue;
        L.forEach(([l, col], i) => { if (y + i * st + H * k <= end + 1) T(calib, l, cx, y + i * st, k, col, { align: 'center' }); });
        break;
      }
      // botones del paso (Volver a empezar, Saltar...)
      const bw = bt.map((r) => pixW(r.label || '', { bold: true }) + 12), sum = bw.reduce((a, b) => a + b + 6, -6), k = Math.min(1, w / Math.max(1, sum));
      let x = cx - sum * k / 2;
      bt.forEach((r, i) => {
        const on = i === m.focus;
        calib.g.fillStyle = on ? '#c4470f' : '#2b2824'; calib.g.fillRect(x * K, (MH - 18) * K, bw[i] * k * K, 15 * K);
        T(calib, r.label || '', x + bw[i] * k / 2, MH - 15 + (1 - k) * H / 2, k, on ? INK.white : INK.cyan, { align: 'center', bold: on });
        x += (bw[i] + 6) * k;
      });
      calib.t.needsUpdate = true;
    }

    // --- selector rápido en carrera (f.quick): sin caja, flotando arriba a la izquierda. La opción, su valor debajo, y de lo que
    // hay antes y después apenas un atisbo. Seis renglones en un lienzo que se redibuja solo si cambia un texto; lo demás son uniforms
    const QW = 170, QH = 13, QC = 0.0050, quick = new THREE.Group(), qS = sheet(QW, QH * 6), qI = [], qK = { key: '', w: [0, 0, 0] };
    quick.visible = false; scene.add(quick);
    const qShade = mk('void main(){ vec2 p = (vUv - vec2(0.30, 0.52)) / vec2(0.70, 0.48); gl_FragColor = vec4(0.0, 0.0, 0.0, 0.42 * pow(max(1.0 - dot(p, p), 0.0), 1.5)) * uA; }', {});
    { const o = plane(quick, 1, 1, qShade, 925); o.scale.set(190 * QC, 78 * QC, 1); o.position.set(62 * QC, -8 * QC, -0.01); }
    // zona "propia" sin color: ahí la lente no estira nada, así a fondo las letras no se corren
    const qKeep = mk('void main(){ vec2 e = min(vUv, 1.0 - vUv) * vec2(8.0, 5.0); gl_FragColor = vec4(0.0, 0.0, 0.0, smoothstep(0.0, 1.0, min(e.x, e.y))) * uA; }', {});
    qKeep.blendSrc = THREE.ZeroFactor; qKeep.blendDst = THREE.OneFactor;
    { const o = plane(quick, 1, 1, qKeep, 924); o.scale.set(230 * QC, 84 * QC, 1); o.position.set(66 * QC, -8 * QC, -0.01); }
    // uRow = renglón del lienzo; uG = (hacia dónde se pierde en x, en y, cuánto es atisbo 0..1); uW = ancho del texto en celdas
    for (let i = 0; i < 6; i++) {
      const m = mk(`uniform sampler2D uT; uniform float uRow, uW; uniform vec3 uG;
        void main(){ vec4 t = texture2D(uT, vec2(vUv.x, (5.0 - uRow + vUv.y) / 6.0)); float x = vUv.x * ${QW}.0, g = 1.0;
          if (uG.x < 0.0) g = 1.0 - smoothstep(0.0, 26.0, uW - x); else if (uG.x > 0.0) g = 1.0 - smoothstep(0.0, 26.0, x);
          if (uG.y > 0.0) g = 1.0 - smoothstep(0.10, 0.80, vUv.y); else if (uG.y < 0.0) g = smoothstep(0.20, 0.90, vUv.y);
          gl_FragColor = vec4(t.rgb * 0.92, t.a) * uA * mix(1.0, g * (uG.x != 0.0 ? 0.24 : 0.34), uG.z); }`, { uT: { value: qS.t }, uRow: { value: i }, uW: { value: 1 }, uG: { value: new THREE.Vector3() } });
      const o = plane(quick, 1, 1, m, 940); o.scale.set(QW * QC, QH * QC, 1); qI.push({ o, m });
    }
    const easeOut = (t, d) => { const k = 1 - clamp((t === undefined || t === null ? 9 : t) / d, 0, 1); return k * k * k; };      // 1 al empezar, 0 al llegar: frena largo, no rebota
    // Las letras se deforman al revés que la lente, vértice por vértice: en la imagen final salen derechas con cualquier filtro
    const qLens = { value: new THREE.Vector2() };
    quick.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry = new THREE.PlaneGeometry(1, 1, 24, 6); o.material.uniforms.uQ = qLens;
      o.material.vertexShader = `uniform vec2 uQ; varying vec2 vUv; void main(){ vUv = uv; vec4 g = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec2 n = g.xy / g.w * vec2(uQ.y, 1.0); g.xy *= (1.0 + uQ.x * dot(n, n)) / (1.0 + uQ.x * (uQ.y * uQ.y + 1.0)); gl_Position = g; }`;
    });
    function drawQuick(dt, q, cam, vfov, visor, barrel, circ) {
      const a = q ? clamp(q.a === undefined ? 1 : q.a, 0, 1) : 0;
      quick.visible = a > 0.002; if (!quick.visible) return;
      const S = [q.prevLabel, q.label, q.nextLabel, q.prevValue, q.value, q.nextValue].map((s) => (s === undefined || s === null ? '' : String(s))), key = S.join('|');
      if (key !== qK.key) {
        qK.key = key; clear(qS);
        S.forEach((s, i) => { if (s) T(qS, s, 1, i * QH + 2, Math.min(1, (QW - 4) / Math.max(1, pixW(s, { bold: i === 1 }))), i < 3 ? INK.white : INK.orange, { bold: i === 1 }); qI[i].m.uniforms.uW.value = pixW(s) + 1; });
        qK.w = [3, 4, 5].map((i) => (S[i] ? pixW(S[i]) : 0)); qS.t.needsUpdate = true;
      }
      // vertical: el que entra viene desde donde se lo intuía. Horizontal: lo mismo con el valor
      const v = easeOut(q.moveT, 0.20) * Math.sign(q.moveDir || 0), h = easeOut(q.changeT, 0.18) * Math.sign(q.changeDir || 0), W = qK.w, GAP = 15;
      const row = (p) => (p < 0 ? 13 * p : 26 * p), sx = h > 0 ? h * (W[0] + GAP) : h * (W[1] + GAP), swap = 1 - Math.abs(v);
      for (let i = 0; i < 6; i++) {
        const { o, m } = qI[i], u = m.uniforms, L = i < 3, n = (i % 3) - 1, p = n + (L ? v : h), far = Math.min(1, Math.abs(p));
        const x = L ? 0 : sx + (n < 0 ? -W[0] - GAP : n > 0 ? W[1] + GAP : 0), y = L ? row(p) : 13;
        o.position.set((x + QW / 2) * QC, -y * QC, 0);
        u.uG.value.set(L ? 0 : Math.sign(p), L ? -Math.sign(p) : 0, far);
        u.uA.value = a * clamp(2 - Math.abs(p), 0, 1) * (L ? 1 : sstep(0.72, 1, swap)) * (S[i] ? 1 : 0);
      }
      qShade.uniforms.uA.value = qKeep.uniforms.uA.value = a;
      // esquina de arriba a la izquierda de la imagen final. Con lente redonda (circ = radios en altos de pantalla), adentro del círculo:
      // el renglón de arriba a media altura y el borde izquierdo donde el círculo todavía está claro
      const A = cam.aspect, z = 1 / Math.tan(vfov * Math.PI / 360), m = circ ? clamp(circ[1] / 0.56, 0.86, 1) : 1, X = circ ? -2 * circ[0] * Math.min(1, A / 1.78) * 0.56 : -A * (visor ? 0.76 : 0.86), Y = circ ? circ[1] * 1.02 - 0.10 * m : visor ? 0.66 : 0.80;
      qLens.value.set(barrel * 0.25, A);
      quick.position.set(X, Y, -z).applyQuaternion(cam.quaternion).add(cam.position); quick.quaternion.copy(cam.quaternion).multiply(qTilt); quick.scale.setScalar(m);
    }
    const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.10);

    // Zona segura: proyecta las esquinas hasta la pantalla final (con la deformación de la lente) y achica o corre el panel
    // hasta que entre entre lim[0] y lim[1] a lo ancho y ±yMax a lo alto (medios altos). glue = pegado al borde izquierdo.
    const _p = new THREE.Vector3();
    M.box = [0, 0, 0, 0];
    function bounds(o, pts, z, off, A, b) {
      const B = M.box, q = 1 + b * 0.25 * (A * A + 1); B[0] = B[2] = 9; B[1] = B[3] = -9;
      o.updateMatrix();
      for (const c of pts) {
        _p.set(c[0], c[1], c[2]).applyMatrix4(o.matrix);
        const sx = _p.x * z / -_p.z + off, sy = _p.y * z / -_p.z; let x = sx, y = sy;
        for (let i = 0; i < 8; i++) { const k = q / (1 + b * 0.25 * (x * x + y * y)); x = sx * k; y = sy * k; }
        B[0] = Math.min(B[0], x); B[1] = Math.max(B[1], x); B[2] = Math.min(B[2], y); B[3] = Math.max(B[3], y);
      }
      return B;
    }
    function fit(o, pts, z, off, A, b, lim, yMax, glue) {
      for (let i = 0; i < 5; i++) {
        let B = bounds(o, pts, z, off, A, b);
        const f = Math.min((lim[1] - lim[0]) / (B[1] - B[0]), 2 * yMax / (B[3] - B[2]));
        if (f < 1) { o.scale.multiplyScalar(f * 0.999); B = bounds(o, pts, z, off, A, b); }
        o.position.x += glue ? lim[0] - B[0] : Math.max(0, lim[0] - B[0]) - Math.max(0, B[1] - lim[1]);
        o.position.y += Math.max(0, -yMax - B[2]) - Math.max(0, B[3] - yMax);
      }
      bounds(o, pts, z, off, A, b);
    }

    return {
      M, root,
      quick: drawQuick,
      // cuánto se ve (0..1): la usa la lente para apagar estrías y túnel
      get amount() { return M.a; },
      // celdas del nombre -> pantalla, tal como lo dibuja drawTitle
      nameMatrix(cam, out) {
        const sc = pixFit('FFx4', 118, 26, { bold: true }), k = sc / CW, j = sc / HT;
        left.updateMatrix(); titleO.updateMatrix();
        return out.set(k, 0, 0, PAD / CW - 0.5, 0, -j, 0, 0.5 - 4 / HT, 0, 0, 1, 0, 0, 0, 0, 1).premultiply(titleO.matrix).premultiply(left.matrix).premultiply(cam.projectionMatrix);
      },
      // el nombre lo pone la entrada mientras dura; al devolverlo se redibuja el título
      lend(on) { if (!!M.lend === on) return; M.lend = on; if (!on && M.src && M.screen !== 'calib') drawTitle(M.src); },
      // sube las texturas de antemano: el primer cuadro del menú no se atrasa
      warm() { for (const s of [title, tower, detail]) { T(s, 'FFx4', 0, 0, 1, INK.white, { bold: true }); s.t.needsUpdate = true; renderer.initTexture(s.t); clear(s); } },
      // cam ya en su pose final; off = corrimiento de la proyección (en medios altos); mag = lo que agranda la lente
      // visor = filtro casco: un poco más chico y más adentro, para que la visera no tape las esquinas
      // barrel = deformación de la lente; right = hasta dónde puede llegar el panel de pausa (medios altos desde el centro)
      update(dt, m, cam, vfov, off, mag0, visor, barrel, right) {
        const on = !!m, mag = mag0 * (visor ? 0.93 : 1), edge = visor ? 0.905 : 0.945;
        if (on) {
          const scr = m.screen || 'menu';
          if (m.rev !== M.rev || scr !== M.screen || m !== M.src && m.rev === undefined) {
            if (M.a < 0.02 || scr !== M.screen) M.jump = true;
            M.rev = m.rev; M.screen = scr; M.src = m;
            if (scr === 'calib') {                                // el nivel también sube `rev`: se redibuja solo si cambió un texto
              const c = m.calib || {}, key = [c.step, c.total, c.text, c.detail, c.canSkip, m.notice, m.hint, m.focus, m.title, (m.rows || []).map((r) => r.label).join()].join('|');
              if (key !== M.key || M.jump) { M.key = key; drawCalib(c, m); M.jump = false; }
            } else { drawTitle(m); drawTower(m); drawDetail(m); }
            M.focus = m.focus | 0;
          }
          if (m.calib) M.level = clamp(+m.calib.level || 0, -1, 1);
        }
        const fire = on && M.fire >= 0;                            // después de la entrada enciende como un tubo (ver TUBE)
        M.a = fire ? 1 : clamp(M.a + (on && !M.lend ? dt / 0.30 : -dt / 0.36), 0, 1);
        if (!M.t && on && !M.lend) M.a = 1;                        // sin entrada, al abrir el juego ya está puesto
        root.visible = M.a > 0;
        if (!root.visible) { M.rev = null; if (!M.lend) return; M.screen = 'menu'; root.visible = !!M.pre; }      // pre: se dibuja invisible para que la placa compile. Con la entrada a la vista se encuadra igual: hace falta saber adónde va el nombre
        M.t += dt;
        const e = M.a * M.a * (3 - 2 * M.a), A = cam.aspect, isC = M.screen === 'calib', z = 1 / Math.tan(vfov * Math.PI / 360);
        root.position.copy(cam.position); root.quaternion.copy(cam.quaternion);
        left.visible = !isC; mid.visible = isC;
        dimM.uniforms.uDim.value = M.screen === 'menu' ? 1 : isC ? 0.30 : 0.42; dimM.uniforms.uA.value = e;
        for (const q of [plateM, titleM, towerM, barM, detailM, mplateM, calibM, meterM]) q.uniforms.uA.value = e;
        towerM.uniforms.uFire.value = fire ? M.fire : 9;
        if (fire) {                                                // cada bloque agarra un poco después que el de arriba; los renglones, en el shader
          titleM.uniforms.uA.value = tube(M.fire); plateM.uniforms.uA.value = tube(M.fire - 0.02); detailM.uniforms.uA.value = tube(M.fire - 0.13);
          barM.uniforms.uA.value = tube(M.fire - 0.05);
        } else glitch(dt, isC);
        const sway = Math.sin(M.t * 0.42) * 0.006, sway2 = Math.sin(M.t * 0.31 + 1) * 0.004;      // deriva lenta, apenas
        if (isC) {
          const hx = MW / 2 * CELL, hy = MH / 2 * CELL;
          mid.position.set(-off, -0.02, -z); mid.rotation.set(0, 0, 0); mid.scale.setScalar(mag);
          fit(mid, [[-hx, 0, 0], [hx, 0, 0], [0, hy, 0], [0, -hy, 0], [-hx, hy, 0], [hx, hy, 0], [-hx, -hy, 0], [hx, -hy, 0]], z, off, A, barrel, [-A * edge, A * edge], visor ? 0.86 : 0.94, false);
          mid.rotation.set(sway2, sway, 0);
          meterO.position.y = (MH / 2 - (M.meterY || 70) - 6) * CELL; meterM.uniforms.uLevel.value = M.level;
          return;
        }
        // foco y ventana
        const E = M.entry, at = Math.max(0, E.findIndex((q) => q.i === M.focus)), rowsH = 242 - HT - HD;                     // celdas que entran en el alto de la pantalla
        M.view = Math.min(E.length || 99, Math.floor(rowsH / entH));
        const top = clamp(at - (M.view - 1) / 2, 0, Math.max(0, E.length - M.view));
        if (M.jump) { M.bar = at; M.top = top; M.barV = M.topV = 0; M.jump = false; } else { spring(M, 'bar', at, dt, 24); spring(M, 'top', top, dt, 18); }
        const vh = M.view * entH, H = HT + vh + HD + 4, y0 = H / 2;
        towerM.uniforms.uTop.value = M.top; towerM.uniforms.uView.value = M.view;
        towerM.uniforms.uEdge.value.set(clamp(M.top * 2, 0, 1), clamp((E.length - M.view - M.top) * 2, 0, 1));
        titleO.position.set(2 * CELL, (y0 - HT / 2 - 3) * CELL, 0.08);
        towerO.scale.y = vh * CELL; towerO.position.set(0, (y0 - HT - vh / 2) * CELL, 0);
        barO.scale.y = (entH - 1) * CELL; barO.position.set(0, (y0 - HT - (M.bar - M.top + 0.5) * entH) * CELL, -0.02);
        detailO.position.set(0, (y0 - HT - vh - 4 - HD / 2) * CELL, 0.03);
        plate.scale.y = (H + 6) * CELL; plate.position.set((PW / 2 - CW / 2 - 5) * CELL, 0, -0.06); plateM.uniforms.uCells.value.set(PW, H + 6);
        // inclinado hacia la cámara; con campo más abierto se inclina menos, para que la perspectiva sea siempre la misma.
        // El borde izquierdo cae siempre en el mismo lugar de la pantalla
        // Se encuadra midiendo: en pausa termina antes de la pantallita del volante (`right`)
        const pz = M.screen === 'pause', th = 0.13 * z / 2.4, go = on || M.lend ? 0 : 1 - e;      // entra fundiéndose en su lugar; solo al irse sale volando
        if (pz) { plate.scale.x = (CW + 2) * CELL; plate.position.x = -4 * CELL; plateM.uniforms.uCells.value.x = CW + 2; } else plate.scale.x = PW * CELL;
        const x1 = (CW / 2 - PAD) * CELL, yb = (H / 2 + 3) * CELL, xp = plate.position.x - plate.scale.x / 2;
        left.position.set(-off - A * 0.5, 0, -z); left.rotation.set(0, th, 0, 'YXZ'); left.scale.setScalar(mag);
        // la lente curva los bordes: se miden también los puntos del medio, el título (más cerca) y la barra del foco
        const xt = (2 + PAD - CW / 2) * CELL, xf = -CW / 2 * CELL;
        fit(left, [[xp, yb, -0.06], [xp, 0, -0.06], [xp, -yb, -0.06], [xt, yb, 0.08], [xt, yb * 0.7, 0.08], [xf, 0, -0.02], [xf, yb * 0.5, -0.02], [x1, yb, 0.08], [x1, 0, 0], [x1, -yb, 0.03]], z, off, A, barrel, [-A * edge, pz ? Math.min(right, -0.3) : A * edge], visor ? 0.86 : 0.94, true);
        left.position.x -= go * 0.5; left.rotation.x = sway2; left.rotation.y += sway + go * 0.5;
      },
      dispose() { for (const s of [title, tower, detail, calib]) s.t.dispose(); },
    };
  }

  // =====================================================================
  NG.createRender = function ({ THREE, addons, canvas, track, options }) {
    const O = Object.assign({}, DEF, options || {});
    const fx = O.fx = Object.assign({}, FX, O.fx || {});
    const CAR = NG.CAR || {};
    const AX_F = CAR.a || 1.95, AX_R = -(CAR.b || (3.6 - AX_F)), WR = CAR.wheelRadius || 0.36;
    const HW = track.halfWidth || 7, WD = track.wallDist || 14, DS = track.ds || 2;      // nominales. El ancho y la concavidad reales cambian con s:
    const RUN = track.runoff || WD - HW, WDX = track.wallDistMax || WD;
    const hwAt = track.halfW || (() => HW), wdAt = track.wallD || (() => WD), bowlAt = track.bowl || (() => 0), secY = track.sectionY || (() => 0), secS = track.sectionSlope || (() => 0);
    const sector = makeSector(THREE);

    // ---------- renderer y post ----------
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = O.exposure;
    renderer.setClearColor(0x000000, 1);
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = true;
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.15, 8000);

    // Dos pasos: la escena (con MSAA) y la lente, que calcula el bloom a media resolución y arma la imagen final en una sola
    // pasada a resolución completa. Nada vuelve a escribir sobre msRT: recargar y resolver el multimuestreo es caro en GPU de
    // Apple. Los búferes propios del composer no se usan (three los crea recién al usarlos).
    const msRT = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: O.msaa, resolveDepthBuffer: false });
    let wRT = null;                                              // solo durante el final de la entrada
    const composer = new addons.EffectComposer(renderer, new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, depthBuffer: false }));
    const bloom = new addons.UnrealBloomPass(new THREE.Vector2(16, 16), O.bloomStrength, O.bloomRadius, O.bloomThreshold);
    composer.addPass({
      enabled: true, needsSwap: false, clear: true, renderToScreen: false, dispose() { msRT.dispose(); },
      setSize(w, h) { msRT.setSize(w, h); },
      render(r) {
        // entrada: mientras el mundo no se ve, se dibuja ella sola
        // y mientras entra en foco, el mundo va aparte: se dibuja en wRT (con mipmaps) y la entrada lo pone de fondo, desenfocado. El menú, nítido
        const N = R.intro, I = N.I, soft = I.on && !I.solid && I.foc > 0, to = I.solid || soft ? N.empty : scene, mr = R.menu.root;
        if (N.group.parent !== to) to.add(N.group);
        if (mr.parent !== to) to.add(mr);
        N.u.uFoc.value = 0;
        // el búfer se arma (y se rearma, si al tocar pasó a pantalla completa) antes de que arranque la apertura, con un primer dibujo del mundo:
        // así el cuadro en que aparece no se traba
        // Dos tamaños: a la mitad y sin multimuestreo mientras el desenfoque es grande (no se nota y cuesta mucho menos), entero para el final
        const stale = !wRT || wRT[1].width !== msRT.width || wRT[1].height !== msRT.height;
        if (soft || I.on && I.ready && I.tc < 0 && stale) {
          if (!wRT) wRT = [0, O.msaa].map((samples) => new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples, resolveDepthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }));
          if (stale) { wRT[0].setSize(msRT.width >> 1, msRT.height >> 1); wRT[1].setSize(msRT.width, msRT.height); }
          const w = wRT[I.foc > 7 ? 0 : 1];
          for (const q of soft ? [w] : wRT) { r.setRenderTarget(q); r.render(scene, camera); }
          if (soft) { N.u.tW.value = w.texture; N.u.uFoc.value = Math.max(0.01, I.foc * w.height / 1080); }
        } else if (wRT && !I.on) { N.u.tW.value = null; for (const q of wRT) q.dispose(); wRT = null; }      // terminó: no vuelve a hacer falta
        r.setRenderTarget(msRT); r.render(to, camera);
      },
    });
    // umbral suave: con el escalón original las líneas finas "saltan" al cruzarlo
    if (bloom.highPassUniforms && bloom.highPassUniforms.smoothWidth) bloom.highPassUniforms.smoothWidth.value = 0.65;
    const glow = new THREE.Color(0x9384c0);
    // El alfa de msRT marca lo propio: 1 = mundo, 0 = auto del jugador (las estrías de velocidad no lo tocan), -1 = display.
    const lens = createLens(THREE, addons, renderer, bloom, msRT, fx, glow);
    composer.addPass(lens);

    // ---------- uniforms compartidos ----------
    const U = {
      uGlow: { value: glow },
      uView: { value: O.fogDist },
      uS: { value: 0 },                               // s del jugador
      uArc: { value: new THREE.Vector4() },           // ventana de cinta visible: atrás (0, 1), adelante (1, 0)
      uUp: { value: new THREE.Vector3(0, 1, 0) },     // normal y derecha de la pista donde está el jugador
      uSide: { value: new THREE.Vector3(0, 0, 1) },
      uBlurXZ: { value: new THREE.Vector2() },        // m recorridos por cuadro en x, z del mundo
      uBlurS: { value: 0 },
      uTrail: { value: O.trails },
      uStars: { value: O.stars },
      uPR: { value: 1 },
      uWet: { value: 0 }, uOsc: { value: 0 }, uFino: { value: 0 }, uMir: { value: 0 }, uLaca: { value: 0 },      // ver LENTES.scene
      uRun: { value: 0 },                             // 0..1: recorrida lenta de la luz de la pista sobre el auto propio
      uShow: { value: 0 },                            // 0..1: luz de vidriera sobre el auto propio (cámara 'menu')
    };
    const mat = (o) => {
      // tope de brillo: ningún píxel suelto puede encender todo el bloom
      const i = o.fragmentShader.lastIndexOf('}');
      o.fragmentShader = o.fragmentShader.slice(0, i) + ' gl_FragColor.rgb = clamp(gl_FragColor.rgb, 0.0, 5.0); }';
      o.uniforms = Object.assign({}, U, o.uniforms);
      return new THREE.ShaderMaterial(o);
    };
    // materiales de la cinta: opaco, y con alfa para los tramos que están apareciendo o yéndose
    const pair = (mk) => {
      const o = mk(), f = mk();
      f.defines = Object.assign({ FADE: 1 }, f.defines); f.transparent = true;
      return [mat(o), mat(f)];
    };

    // ---------- cielo ----------
    const sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 64, 32), mat({
      side: THREE.BackSide, depthTest: false, depthWrite: false,
      vertexShader: `varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: COMMON + `
        uniform float uStars;
        varying vec3 vD;
        void main(){
          vec3 d = normalize(vD), c = ngSky(d);
          // domo de referencia fijo al mundo: meridianos y paralelos cada 15 grados, muy tenues, y filo del horizonte
          const float A = 0.2617994;
          float w = 0.7 * length(fwidth(vD)) / 3000.0, ch = max(length(d.xz), 1e-3), hw = 0.0011;
          float az = atan(d.z, d.x), el = asin(clamp(d.y, -1.0, 1.0));
          float dm = abs(fract(az / A + 0.5) - 0.5) * A * ch, dp = abs(fract(el / A + 0.5) - 0.5) * A;
          float g = (ngLine(dm, hw, w) * smoothstep(0.12, 0.45, ch) + ngLine(dp, hw, w)) * smoothstep(0.0, 0.05, d.y);
          c += (uGlow * 0.7 + vec3(0.09, 0.07, 0.16)) * g * 0.065 * uStars;
          c += (uGlow * 0.6 + vec3(0.20, 0.16, 0.32)) * (0.30 * ngLine(d.y, 0.0013, w) + 0.05 * exp(-abs(d.y) * 160.0)) * uStars;
          gl_FragColor = vec4(max(c + ngDither(gl_FragCoord.xy), 0.0), 1.0);
        }`,
    }));
    sky.frustumCulled = false; sky.renderOrder = -30;
    scene.add(sky);

    // estrellas: manchas suaves de tamaño fijo en píxeles y brillo constante (no titilan al girar)
    {
      const NS = 1100, p = new Float32Array(NS * 3), a = new Float32Array(NS * 4);
      for (let i = 0; i < NS; i++) {
        const y = 0.03 + 0.97 * hash(i, 1), r = Math.sqrt(1 - y * y), t = hash(i, 2) * TAU, m = hash(i, 3);
        const f = (0.05 + 0.30 * m * m * m * m) * sstep(0.02, 0.22, y), h = hash(i, 4);
        p.set([r * Math.cos(t) * 2900, y * 2900, r * Math.sin(t) * 2900], i * 3);
        a.set([f * (0.65 + 0.35 * h), f * 0.88, f * (1.1 - 0.2 * h), 4.2 + 2.6 * m * m], i * 4);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aS', new THREE.BufferAttribute(a, 4));
      const stars = new THREE.Points(g, mat({
        depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: `attribute vec4 aS; uniform float uPR; varying vec3 vC; void main(){ vC = aS.rgb; gl_PointSize = aS.w * uPR; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `uniform float uStars; varying vec3 vC; void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; gl_FragColor = vec4(vC * max(exp(-dot(p,p) * 4.0) - 0.018, 0.0) * uStars, 1.0); }`,
      }));
      stars.frustumCulled = false; stars.renderOrder = -29;
      sky.add(stars);
    }

    // ---------- piso infinito (y = 0 del mundo; el origen salta en múltiplos de 500, así la grilla no se corre) ----------
    const floorGeo = new THREE.PlaneGeometry(O.fogDist * 2.4, O.fogDist * 2.4, 8, 8);
    floorGeo.rotateX(-Math.PI / 2);
    const floor = new THREE.Mesh(floorGeo, mat({
      depthTest: false, depthWrite: false,
      vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: COMMON + `
        uniform vec2 uBlurXZ;
        varying vec3 vW;
        float grid(vec2 p, float per, float duty, vec2 w){ return 1.0 - (1.0 - ngCov(p.x/per, duty, w.x/per)) * (1.0 - ngCov(p.y/per, duty, w.y/per)); }
        void main(){
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          vec2 p = vW.xz, w = fwidth(p) + uBlurXZ * 1.5;
          vec2 q5 = abs(fract(p/500.0 + 0.5) - 0.5) * 500.0;
          vec3 c = vec3(0.0020, 0.0014, 0.0046);
          c += uGlow * vec3(0.85, 0.80, 1.0) * (grid(p, 25.0, 0.012, w) * 0.16 + grid(p, 100.0, 0.007, w) * 0.55
             + grid(p, 500.0, 0.0052, w) * 1.15 + 0.014 * (exp(-q5.x * 0.055) + exp(-q5.y * 0.055)));
          float F = pow(1.0 - clamp(-I.y, 0.0, 1.0), 6.0);
          c += ngSky(vec3(I.x, -I.y, I.z)) * F * (0.45 + 0.45 * uWet);
          c = mix(c, ngSky(I), ngFog(dist));
          gl_FragColor = vec4(max(c + ngDither(gl_FragCoord.xy), 0.0), 1.0);
        }`,
    }));
    floor.frustumCulled = false; floor.renderOrder = -20;
    scene.add(floor);

    // ---------- pista: materiales ----------
    const roadMats = pair(() => ({
      side: THREE.FrontSide,
      defines: { HW: 'vB.x', WD: '(vB.x + ' + RUN.toFixed(2) + ')' },
      vertexShader: `
        attribute vec2 aB; varying vec2 vB;      // medio ancho y concavidad en este s
        attribute vec4 aT;  // s local, d, kap, trazada
        attribute vec3 aR;  // vector derecha (del plano de la sección; la curva se calcula en el fragmento)
        attribute vec3 aU;  // normal de ese plano
        attribute vec2 aK;  // piano izq, der
        attribute vec3 aC; attribute float aS;
        uniform float uS;
        varying vec4 vT; varying vec2 vK; varying vec3 vR, vU, vC, vW; varying float vS;
        void main(){ vB=aB; vT=aT; vR=aR; vU=aU; vK=aK; vC=aC; vS = aS - uS; vec4 w = modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + ARC + `
        uniform float uBlurS, uMir;
        varying vec4 vT; varying vec2 vK, vB; varying vec3 vR, vU, vC, vW; varying float vS;
        float h2(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 57.31); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          float x0 = mod(i.x, 128.0), x1 = mod(i.x + 1.0, 128.0);
          return mix(mix(h2(vec2(x0,i.y)), h2(vec2(x1,i.y)), f.x), mix(h2(vec2(x0,i.y+1.0)), h2(vec2(x1,i.y+1.0)), f.x), f.y); }
        void main(){
          float s = vT.x, d = clamp(vT.y, -WD, WD), a = abs(d);
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          // lo transversal se funde con la velocidad (obturador largo): nada pasa titilando a 5-20 Hz
          float wd = fwidth(vT.y), ws0 = fwidth(s), ws = ws0 + uBlurS * 2.0, wk = ws0 + uBlurS * 3.5;
          vec3 edgeC = vec3(0.86, 0.82, 0.98);      // borde del asfalto: blanco lavanda en todos los sectores
          float road = 1.0 - clamp((a - HW) / max(wd, 1e-4) + 0.5, 0.0, 1.0);

          // asfalto: grano, juntas, y la huella de goma sobre la trazada
          float grainFade = 1.0 - smoothstep(0.10, 0.50, max(ws, wd));
          float g = grainFade > 0.0 ? (vn(vec2(s*2.0, d*2.0 + 40.0)) - 0.5) * grainFade * (1.0 - uWet) : 0.0;
          float rub = exp(-sq((d - vT.w) / 1.25));
          vec3 asph = vec3(0.0078, 0.0070, 0.0108) * (1.0 + 0.9*g) * (1.0 - 0.52*rub) * (1.0 - 0.75 * uWet);
          asph += vec3(0.13, 0.11, 0.19) * (0.95 * ngCov(s/8.0, 0.012, ws/8.0) + 0.34 * ngCov(d/3.5, 0.0075, wd/3.5) * step(a, HW-0.6)) * (1.0 - 0.45 * uWet);      // junta cada 3,5 m: en una explanada entran más, en una garganta menos
          // caño: la forma la cuentan las líneas que suben por los costados. bk = cuánto de caño hay, up = cuánto trepó este punto
          float bk = smoothstep(0.12, 1.1, vB.y), u = a / HW, climb = min(u * u, 1.6);
          if (bk > 0.0) {
            float lw = 0.018 + dist * 0.00030;
            asph += edgeC * bk * (0.10 * ngLine(a - HW*0.46, lw, wd) + 0.20 * ngLine(a - HW*0.66, lw, wd) + 0.36 * ngLine(a - HW*0.84, lw, wd));
            asph += (edgeC * 0.012 + vec3(0.13, 0.11, 0.19) * 1.6 * ngCov(s/8.0, 0.012, ws/8.0)) * bk * climb;
          }

          // escape
          vec3 run = vec3(0.0020, 0.0015, 0.0040);
          run += vC * (0.17 * ngCov(s/4.0, 0.014, ws/4.0) + 0.17 * ngCov((a-HW)/3.0, 0.014, wd/3.0));
          run += vC * 0.030 * exp(-(WD - a) * 0.75);
          vec3 c = mix(run, asph, road);

          // reflejos: cielo + línea de las paredes sobre el asfalto, en la terna de la pista (considera la curvatura)
          // sección: h y pendiente exactas en d; Up es la normal real, y el rayo reflejado se sigue en el plano de la sección
          vec3 U0 = normalize(vU), R0 = normalize(vR), Fw = cross(U0, R0);
          float sl = 2.0 * vB.y / (HW * HW) * sign(d) * min(a, HW), hh = a < HW ? vB.y * a * a / (HW * HW) : vB.y * (2.0 * a / HW - 1.0);
          vec3 Up = normalize(U0 - R0 * sl), Rf = reflect(I, Up);
          float ry = max(-dot(I, Up), 1e-3), ru = max(dot(Rf, U0), 1e-3), t = (vB.y * (2.0 * WD / HW - 1.0) + 1.1 - hh) / ru;      // hasta la altura de la línea de la pared
          // con uWet el asfalto es un espejo negro: sin grano, refleja parejo, y la línea de la pared se ve entera y nítida
          float F = mix(0.02 + 0.75 * pow(max(1.0 - ry, 0.0), 5.0), 0.08 + 0.92 * pow(max(1.0 - ry, 0.0), 4.0), uWet);
          float gloss = mix(mix(0.35, 1.0 + 0.45*rub, road) * (1.0 + 0.5*g), mix(0.80, 1.15, road), uWet);
          c += ngSky(Rf) * F * mix(0.55, 1.0, uWet) * gloss;
          float fw = dot(Rf, Fw) * t;
          float lat = d + dot(Rf, R0) * t - 0.5 * vT.z * fw * fw;
          float sg = 0.35 + 0.050 * t;
          float sm = max(0.085 * (1.0 - uFino) + 0.006 * t, 0.8 * min(fwidth(lat), 6.0)), pk = mix(0.35 / sg, min(0.30 / sm, 1.9) * (1.0 + 0.7 * max(uMir - 1.0, 0.0)), uWet); sg = mix(sg, sm, uWet);
          float q = (WD - abs(lat)) / sg;
          c += vC * exp(-q*q) * pk * F * 0.95 * gloss * exp(-t / mix(110.0, 260.0, uWet));
          if (bk > 0.0) {                                        // en el caño cada lado refleja además la línea de borde del otro
            float t2 = max(vB.y - hh, 0.0) / ru, f2 = dot(Rf, Fw) * t2, l2 = d + dot(Rf, R0) * t2 - 0.5 * vT.z * f2 * f2, s2 = 0.30 + 0.045 * t2, q2 = (HW - abs(l2)) / s2;
            c += edgeC * exp(-q2*q2) * (0.30 / s2) * F * 1.5 * gloss * bk * exp(-t2 / 90.0) * smoothstep(1.0, 0.8, u) * road;
          }

          // línea de borde + derrame de luz
          float e = a - (HW - 0.12);
          float hw = 0.075 + dist * 0.00042;
          float soft = 0.5 + 0.5 * smoothstep(2.0, 16.0, dist);   // pegada al auto ocupa mucha pantalla: más tenue, para que no destelle al asomar
          c += edgeC * (1.75 * soft * ngLine(e, hw, wd) + 0.026 * exp(-abs(e) * 1.9));

          // pianos
          float kv = d > 0.0 ? vK.y : vK.x;
          if (kv > 0.01) {
            float w0 = HW + 0.10, w1 = w0 + 1.15 * kv;
            float m = ngLine(a - 0.5*(w0+w1), 0.5*(w1-w0), wd);
            float seg = ngCov(s/4.0, 0.5, wk/4.0);
            float ridge = 0.72 + 0.28 * smoothstep(w1, w0, a);
            vec3 warm = mix(vec3(0.050, 0.014, 0.004), vec3(0.80, 0.33, 0.10) * 0.72, seg) * ridge * (0.3 + 0.7 * soft);
            c = mix(c, warm, m * min(kv * 3.0, 1.0));
          }
          c = mix(c, ngSky(I), ngFog(dist));
          float A = 1.0;
          #ifdef FADE
            A = ngArc(vS);
          #endif
          gl_FragColor = vec4(max(c + ngDither(gl_FragCoord.xy), 0.0), A);
        }`,
    }));

    // vientre de la cinta: losa oscura facetada con costillas, quillas y filos de luz
    const bellyMats = pair(() => ({
      side: THREE.FrontSide,
      defines: { WD: '(vB + ' + RUN.toFixed(2) + ')', KEEL: '(vB - 0.5)' },
      vertexShader: `
        attribute vec3 aT; attribute vec3 aC; attribute float aS, aB;   // aT = s local, d, h del perfil; aB = medio ancho
        uniform float uS;
        varying vec3 vT, vC, vW; varying float vS, vB;
        void main(){ vB=aB; vT=aT; vC=aC; vS = aS - uS; vec4 w = modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + ARC + `
        uniform float uBlurS;
        varying vec3 vT, vC, vW; varying float vS, vB;
        void main(){
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          float a = min(abs(vT.y), WD + 0.35), h = vT.z, wd = fwidth(vT.y) + 1e-4, wh = fwidth(h) + 1e-4;
          float ws = fwidth(vT.x) + uBlurS * 2.0, lw = 0.055 + dist * 0.00042;
          vec3 N = normalize(cross(dFdx(vW), dFdy(vW)) + 1e-9); if (dot(N, I) > 0.0) N = -N;
          float nv = clamp(-dot(N, I), 0.0, 1.0);
          vec3 c = vec3(0.0046, 0.0037, 0.0085) * (0.9 - 0.35 * N.y);
          c += ngSky(reflect(I, N)) * (0.05 + 0.6 * pow(1.0 - nv, 4.0)) * 0.7;
          float mid = 1.0 - smoothstep(KEEL - 0.2, KEEL + 0.2, a);
          c += vC * ngCov(vT.x / 8.0, 0.014, ws / 8.0) * mix(0.75, 0.38, mid);
          c += vC * (0.95 * ngLine(a - KEEL, lw, wd) + 0.40 * ngLine(a - 0.8, lw * 0.7, wd));
          c += vC * 0.022 * (exp(-abs(a - KEEL) * 0.9) + exp(-(WD + 0.35 - a) * 0.8));
          c += mix(vC, vec3(0.92, 0.88, 1.0), 0.25) * step(WD + 0.2, a) * ngLine(h + 0.24, 0.05 + dist * 0.00042, wh)
            * 1.35 * (1.0 - smoothstep(140.0, 420.0, dist));      // canto de 48 cm: lejos mide menos de un píxel
          c = mix(c, ngSky(I), ngFog(dist));
          float A = 1.0;
          #ifdef FADE
            A = ngArc(vS);
          #endif
          gl_FragColor = vec4(max(c + ngDither(gl_FragCoord.xy), 0.0), A);
        }`,
    }));

    const WALL_T = 1.3;
    const wallMat = mat({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec2 aT; attribute vec3 aC, aU; attribute float aS;
        uniform float uS;
        varying vec2 vT; varying vec3 vC, vW; varying float vS;
        void main(){ vT=aT; vC=aC; vS = aS - uS; vec4 w = modelMatrix*vec4(position,1.0);
          // de lejos la cara se estira: si midiera menos de un par de píxeles, la línea de luz se cortaría en guiones
          float up = step(0.5, aT.y) * max(0.0, distance(w.xyz, cameraPosition) * 0.0032 - 1.0);
          vT.y += up; w.xyz += aU * up; vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + ARC + `
        uniform float uBlurS;
        varying vec2 vT; varying vec3 vC, vW; varying float vS;
        void main(){
          // con MSAA los varyings se extrapolan fuera del triángulo: acotar antes de cualquier exp()
          float dist = length(vW - cameraPosition), y = clamp(vT.y, 0.0, 14.0);
          float wy = fwidth(vT.y), ws = fwidth(vT.x) + uBlurS * 2.0;
          float in1 = 1.0 - smoothstep(1.08, 1.12, y);
          float fill = 0.030 + 0.085 * exp(-abs(1.1 - y) * 4.0) + 0.045 * exp(-y * 5.0);
          float seam = ngCov(vT.x/8.0, 0.010, ws/8.0) * 0.55;
          float line = ngLine(y - 1.1, 0.028 + min(dist * 0.00030, 0.17), wy);
          vec3 c = vC * (fill + seam) * in1 + mix(vC, vec3(0.92, 0.88, 1.0), 0.30) * line * 1.55;
          gl_FragColor = vec4(c * (1.0 - ngFog(dist)) * ngArc(vS), 1.0);
        }`,
    });

    // ---------- pista: tramos en anillo reutilizable ----------
    // columnas a lo ancho: [fracción del medio ancho, metros de más]. Once franjas en el asfalto y tres en cada escape: siguen la
    // parábola a menos de 2 cm, y con torsión el cuadrilátero no se dobla
    const half = [[0.10, 0], [0.30, 0], [0.50, 0], [0.68, 0], [0.85, 0], [1, 0], [1, 1.6], [1, RUN - 2.7], [1, RUN]];
    const cols = half.slice().reverse().map((v) => [-v[0], -v[1]]).concat(half), NC = cols.length;
    // perfil del vientre, de derecha a izquierda (así las caras miran para afuera): [metros desde el borde, h, lado, acompaña la concavidad]
    const EG = RUN + 0.35;                   // la losa sobresale apenas de la pared
    const BEL = [[RUN, 0, 1, 1], [EG, 0, 1, 1], [EG, -0.48, 1, 1], [-0.5, -1.7, 1, 0], [-0.5, -1.7, -1, 0], [EG, -0.48, -1, 1], [EG, 0, -1, 1], [RUN, 0, -1, 1]], NV = BEL.length;
    const ROWS = CHUNK + 1;
    const mkIndex = (ix) => new THREE.BufferAttribute(new Uint16Array(ix), 1);
    const strip = (n, base, ix) => {
      for (let j = 0; j < CHUNK; j++) for (let i = 0; i + 1 < n; i++) {
        const a = base + j * n + i; ix.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
      }
      return ix;
    };
    const roadIndex = mkIndex(strip(NC, 0, [])), belIndex = mkIndex(strip(NV, 0, []));
    const wallIndex = mkIndex(strip(2, ROWS * 2, strip(2, 0, [])));

    const AHEAD = Math.ceil(O.aheadDist / DS), BEHIND = Math.ceil(O.behindDist / DS);
    U.uArc.value.set(-BEHIND * DS + 5, -BEHIND * DS + FADE * 0.6, AHEAD * DS - FADE, AHEAD * DS - 10);
    const arcFade = (ds) => { const a = U.uArc.value; return sstep(a.x, a.y, ds) * (1 - sstep(a.z, a.w, ds)); };
    const POOL = Math.ceil((AHEAD + BEHIND) / CHUNK) + 3;
    const chunks = [];
    const world = new THREE.Group();
    scene.add(world);
    function mkGeo(index, n, attrs, R) {
      const g = new THREE.BufferGeometry();
      g.setIndex(index);
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      for (const k in attrs) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * attrs[k]), attrs[k]));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R);
      return g;
    }
    for (let i = 0; i < POOL; i++) {
      const R = CHUNK * DS * 0.5 + WDX + 8;              // esfera centrada en la mitad del tramo
      const road = new THREE.Mesh(mkGeo(roadIndex, ROWS * NC, { aT: 4, aR: 3, aU: 3, aK: 2, aB: 2, aC: 3, aS: 1 }, R), roadMats[0]);
      const belly = new THREE.Mesh(mkGeo(belIndex, ROWS * NV, { aT: 3, aC: 3, aS: 1, aB: 1 }, R), bellyMats[0]);
      const wall = new THREE.Mesh(mkGeo(wallIndex, ROWS * 4, { aT: 2, aC: 3, aU: 3, aS: 1 }, R), wallMat);
      road.renderOrder = belly.renderOrder = -15;
      const g = new THREE.Group();
      g.visible = false;
      g.add(road, belly, wall);
      world.add(g);
      chunks.push({ c: null, x: 0, y: 0, z: 0, g, road, belly, wall });
    }
    const _col = new THREE.Color();
    const mkF = () => ({ px: 0, py: 0, pz: 0, tx: 1, ty: 0, tz: 0, rx: 0, ry: 0, rz: 1, ux: 0, uy: 1, uz: 0 });
    const F0 = mkF(), F1 = mkF();
    const kapAt = (k) => track.kap(clamp(k, track.firstK, track.lastK));
    function kerb(k, side) {        // side = +1 derecha. Adentro en la curva; afuera en entrada y salida.
      const kp = kapAt(k) * side;
      const inside = sstep(0.0036, 0.0075, kp);
      const out = Math.max(sstep(0.0045, 0.009, -kapAt(k - 13) * side), 0.8 * sstep(0.0055, 0.010, -kapAt(k + 13) * side));
      return Math.max(inside, out);
    }
    function put3(a, n, x, y, z) { a[n * 3] = x; a[n * 3 + 1] = y; a[n * 3 + 2] = z; }
    function buildChunk(C, c) {
      const k0 = c * CHUNK;
      track.frame((k0 + CHUNK / 2) * DS, F0);
      C.c = c; C.x = F0.px; C.y = F0.py; C.z = F0.pz;
      const g = C.road.geometry.attributes, w = C.wall.geometry.attributes, b = C.belly.geometry.attributes;
      const T = g.aT.array, K = g.aK.array;
      for (let j = 0; j < ROWS; j++) {
        const k = k0 + j, s = k * DS, kp = track.kap(k), ln = track.line ? track.line(k) || 0 : 0;
        const f = track.frame(s, F0), x = f.px - C.x, y = f.py - C.y, z = f.pz - C.z;
        const kl = kerb(k, -1), kr = kerb(k, 1), hw = hwAt(s), bw = bowlAt(s);
        const sec = (a) => (a <= hw ? bw * a * a / (hw * hw) : bw * (2 * a / hw - 1));      // altura de la superficie a |d| = a
        sector(s, _col);
        for (let i = 0; i < NC; i++) {
          const n = j * NC + i, d = cols[i][0] * hw + cols[i][1], h = bw ? sec(Math.abs(d)) : 0;
          put3(g.position.array, n, x + f.rx * d + f.ux * h, y + f.ry * d + f.uy * h, z + f.rz * d + f.uz * h);
          g.aB.array[n * 2] = hw; g.aB.array[n * 2 + 1] = bw;
          T[n * 4] = j * DS; T[n * 4 + 1] = d; T[n * 4 + 2] = kp; T[n * 4 + 3] = ln;
          put3(g.aR.array, n, f.rx, f.ry, f.rz); put3(g.aU.array, n, f.ux, f.uy, f.uz); put3(g.aC.array, n, _col.r, _col.g, _col.b);
          K[n * 2] = kl; K[n * 2 + 1] = kr; g.aS.array[n] = s;
        }
        for (let i = 0; i < NV; i++) {
          const n = j * NV + i, B = BEL[i], d = B[2] * (hw + B[0]), h = B[1] + (B[3] ? sec(hw + B[0]) : 0.45 * bw);
          put3(b.position.array, n, x + f.rx * d + f.ux * h, y + f.ry * d + f.uy * h, z + f.rz * d + f.uz * h);
          b.aB.array[n] = hw; put3(b.aT.array, n, j * DS, d, B[1]); put3(b.aC.array, n, _col.r, _col.g, _col.b); b.aS.array[n] = s;
        }
        for (let q = 0; q < 2; q++) for (let i = 0; i < 2; i++) {
          const n = q * ROWS * 2 + j * 2 + i, d = (q ? 1 : -1) * (hw + RUN), y0 = i * WALL_T, h = y0 + sec(hw + RUN);
          put3(w.position.array, n, x + f.rx * d + f.ux * h, y + f.ry * d + f.uy * h, z + f.rz * d + f.uz * h);
          w.aT.array[n * 2] = j * DS; w.aT.array[n * 2 + 1] = y0; w.aS.array[n] = s;
          put3(w.aC.array, n, _col.r, _col.g, _col.b); put3(w.aU.array, n, f.ux, f.uy, f.uz);
        }
      }
      for (const n in g) g[n].needsUpdate = true;
      for (const n in w) w[n].needsUpdate = true;
      for (const n in b) b[n].needsUpdate = true;
      placeChunk(C);
    }
    // visibilidad y versión (opaca / con alfa) de cada tramo según dónde cae en la ventana
    function shadeChunks(s) {
      const a = U.uArc.value;
      for (let i = 0; i < POOL; i++) {
        const C = chunks[i];
        if (C.c === null) continue;
        const d0 = C.c * CHUNK * DS - s, d1 = d0 + CHUNK * DS, f = d0 < a.y || d1 > a.z ? 1 : 0;
        C.g.visible = d1 > a.x && d0 < a.w;
        C.road.material = roadMats[f]; C.belly.material = bellyMats[f];
      }
    }

    // ---------- origen flotante (3D; pasos de 500 m, múltiplos de la grilla del piso) ----------
    let ox = 0, oy = 0, oz = 0, started = false;
    function placeChunk(C) { C.g.position.set(C.x - ox, C.y - oy, C.z - oz); }
    function rebase(x, y, z) {
      ox = Math.round(x / 500) * 500; oy = Math.round(y / 500) * 500; oz = Math.round(z / 500) * 500;
      for (let i = 0; i < POOL; i++) if (chunks[i].c !== null) placeChunk(chunks[i]);
      for (let n = 0; n < NT; n++) writeTower(n);
      for (let i = 0; i < Math.min(signs.n, NSG); i++) writeSign(i);
      for (const q of fils) placeFil(q);
      for (let i = 0; i < NARCH; i++) if (arches[i].b !== null) writeArch(i);
    }

    // ---------- autos: material ----------
    const CAR_VS = `
      attribute vec4 aMat;
      #ifdef USE_INSTANCING
        attribute vec3 iCol; attribute float iBrake;
      #else
        uniform vec3 uCol, uUp, uSide; uniform float uBrake;
      #endif
      varying vec4 vM; varying vec3 vN, vW, vC, vU, vR, vH; varying float vB;
      #ifdef ESPEJO
        varying float vAlt;
        #define POS vec3(position.x, -position.y, position.z)
        #define NOR vec3(normal.x, -normal.y, normal.z)
      #else
        #define POS position
        #define NOR normal
      #endif
      void main(){
        vM = aMat;
        #ifdef ESPEJO
          vAlt = position.y;
        #endif
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix; vC = iCol; vB = iBrake; vU = normalize(m[1].xyz); vR = normalize(m[2].xyz);
        #else
          vC = uCol; vB = uBrake; vU = uUp; vR = uSide;
        #endif
        vec4 w = m * vec4(POS, 1.0);
        vN = mat3(m) * NOR;
        vec3 hd = vec3(${(1.45 + AX_R).toFixed(3)}, 0.80, 0.0);                 // casco: el vidrio trae dónde va (glassCode)
        if (aMat.z < -1.5 && aMat.z > -2.5 && aMat.x > 1.0) { float k = floor(aMat.x + 0.5), a = floor(k / 512.0), b = floor((k - a * 512.0) / 4.0); hd += vec3((a - 50.0) * 0.01, (b - 50.0) * 0.01, (k - a * 512.0 - b * 4.0 - 1.0) * ${SEAT.toFixed(2)}); }
        vH = (m * vec4(hd, 1.0)).xyz;
        #ifdef RING
          float grow = 10.0;
        #else
          float grow = 0.07;
        #endif
        // las líneas de luz nunca bajan de ~2 px: más finas se cortan en guiones que caminan
        w.xyz += vN * clamp(max(vM.y, vM.z * 0.6), 0.0, 1.0) * min(distance(w.xyz, cameraPosition) * 0.0009, grow);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
        if (aMat.y < 0.0 && dot(cameraPosition - w.xyz, cross(vU, vR)) < 0.0) gl_Position = vec4(0.0, 0.0, 9.0, 1.0);      // faro visto de atrás: no se dibuja el dorso
      }`;
    // luz ambiente estilizada, compartida por carrocería y ruedas. "Arriba" (up) y "costado" (sd) son los de la pista
    const LIT = `
      vec3 ngLit(vec3 N, vec3 V, float alb, float gloss, vec3 up, vec3 sd) {
        float nv = clamp(dot(N, V), 0.0, 1.0);
        vec3 R = reflect(-V, N);
        float ru = dot(R, up);
        vec3 amb = mix(vec3(0.034, 0.028, 0.058), vec3(0.23, 0.20, 0.36), dot(N, up)*0.5+0.5);
        amb += uGlow * (0.55 * max(N.x, 0.0) + 0.12) + vec3(0.085, 0.072, 0.13) * abs(dot(N, sd));
        float F = 0.05 + 0.80 * pow(1.0 - nv, 4.0);
        vec3 env = ngSky(R) * 1.6 + vec3(0.46, 0.41, 0.68) * 0.22 * exp(-sq((ru - 0.62) / 0.20));
        env *= smoothstep(-0.25, 0.10, ru);
        env += vec3(0.085, 0.072, 0.13) * 0.45 * exp(-sq((ru + 0.06) / 0.10)) * abs(dot(R, sd));
        return alb * amb + env * gloss * (F + 0.10);
      }`;
    const CAR_FS = COMMON + LIT + `
      uniform float uAcc, uShow, uLaca;
      #ifdef ESPEJO
        uniform float uMir; varying float vAlt;
        #ifdef RING
          #define ALT 0.05
        #else
          #define ALT 0.85      // se pierde con la altura: cerca del piso, nítido; el techo, apenas
        #endif
      #endif
      #ifdef OWN
        uniform float uRun;
      #endif
      #ifdef CABIN
        uniform vec3 uIC, uIP[2];      // luz de los instrumentos y desde dónde sale
      #endif
      varying vec4 vM; varying vec3 vN, vW, vC, vU, vR, vH; varying float vB;
      // laca casi negra: la forma la cuentan los reflejos. Las luces de la pista (canto de la pared y borde del asfalto) son
      // rectas infinitas a los costados: se busca a qué altura las cruza el rayo reflejado, y resbalan por la chapa
      vec3 ngLac(vec3 N, vec3 V, float alb, float gloss, vec3 up, vec3 sd, vec3 col) {
        float nv = clamp(dot(N, V), 0.0, 1.0); vec3 R = reflect(-V, N);
        float ru = dot(R, up), rs = abs(dot(R, sd)), F = 0.045 + 0.955 * pow(1.0 - nv, 5.0), h = ru / max(rs, 0.04) * 8.0, sideOn = smoothstep(0.04, 0.30, rs);
        float w = 0.10 + fwidth(h) * 0.6;
        vec3 lc = mix(uGlow * 2.0, vec3(0.80, 0.77, 0.90), 0.45);
        vec3 env = ngSky(R) * 2.4 * smoothstep(-0.12, 0.06, ru);
        env += lc * sideOn * (exp(-sq((h - 0.95) / w)) * min(1.0, 0.16 / w) + 0.10 * exp(-sq((h - 0.8) / 1.3)) + 0.55 * exp(-sq((h + 0.75) / (w * 1.4))) * min(1.0, 0.16 / w));
        env += vec3(0.54, 0.51, 0.64) * 0.42 * exp(-sq((ru - 0.70) / 0.16));      // claridad alta y pareja: modela lomos y techos
        #if !defined(CABIN) && !defined(ADENTRO)
          env *= 1.0 + uLaca; F += 0.05 * uLaca * (1.0 - F);                       // carrocería más pulida (LENTES.scene.laca). El habitáculo no cambia
        #endif
        env += col * 0.035 * smoothstep(0.0, -0.35, ru);                          // su propia luz en el asfalto
        return vec3(0.78, 0.70, 1.0) * alb * (0.10 + 0.12 * max(dot(N, up), 0.0)) + env * gloss * F;
      }
      void main(){
        vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
        #ifdef ESPEJO
          // lo mismo, dado vuelta debajo del asfalto: de la laca negra solo llegan al espejo las luces. Cuanto más rasante la mirada, más refleja
          { vec3 e = vC * max(vM.y, 0.0) * uAcc;
            #ifdef RING
              e *= vB * mix(0.22, 1.0, smoothstep(12.0, 75.0, dist));
            #else
              e += vec3(0.95, 0.92, 1.0) * max(-vM.y, 0.0) * 1.5 * smoothstep(-0.05, 0.12, dot(V, cross(vU, vR)));
              if (vM.z > 0.0) e += vec3(1.0, 0.020, 0.012) * (vM.z < 1.5 ? mix(1.05, 3.4, vB) : vM.z < 2.5 ? 3.2 * vB : 1.0);
            #endif
            e *= smoothstep(0.0, 0.004, dot(V, vU)) * (1.0 - smoothstep(180.0, 320.0, dist));      // solo desde arriba de su propio piso y de cerca: el de otro tramo no se cuela a través de este
            gl_FragColor = vec4(min(e * min(uMir * (0.06 + 0.44 * pow(1.0 - min(abs(dot(V, vU)), 1.0), 4.0)), 0.48) * exp(-max(vAlt, 0.0) * ALT) * (1.0 - ngFog(dist)), 5.0), 1.0); return; }
        #endif
        vec3 N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
        #ifdef RING
          vec3 c = ngLit(N, V, vM.x, vM.w, vU, vR);
        #else
          // nada tiene color propio: todo es laca negra, más o menos pulida. La forma sale de los filos de luz y de los reflejos
          float gl = vM.z < -0.5 ? vM.w : vM.y != 0.0 || vM.w < 0.01 ? 0.0 : 0.22 + 0.70 * min(vM.w, 1.0);
          vec3 c = ngLac(N, V, vM.z < -0.5 ? min(vM.x, 0.010) : 0.004, gl, vU, vR, vC);
          #ifdef OWN
            // la luz de la pista recorre las superficies de adelante hacia atrás, muy despacio
            vec3 Rr = reflect(-V, N), fw0 = cross(vU, vR); float F0 = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
            c += (uGlow + 0.12) * gl * F0 * 0.30 * exp(-sq((dot(Rr, fw0) - mix(1.35, -1.35, uRun)) / 0.13)) * smoothstep(-0.3, 0.2, dot(Rr, vU));
          #endif
          #ifdef CABIN
            for (int i = 0; i < 2; i++) {
              vec3 L = uIP[i] - vW; float d = length(L); L /= max(d, 1e-3); float s = max(dot(Rr, L), 0.0);
              c += uIC * ((0.75 * pow(s, 60.0) + 0.16 * pow(s, 9.0)) * (0.08 + F0) * (0.25 + gl) + 0.0045 * max(dot(N, L), 0.0)) / (0.35 + d * d * 9.0);
            }
            if (vM.z < -4.0) c += vC * 0.05;     // marcas y botones: un punto de luz
          #endif
        #endif
        #ifndef RING
        if (vM.z < -1.5 && vM.z > -2.5) {
          // vidrio oscuro: detrás se adivina el casco (esfera trazada en el shader, con su paralaje; sin transparencias)
          vec3 o = vW - vH; float b = dot(o, -V), q = b * b - dot(o, o) + 0.0196, F = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
          if (q > 0.0 && b < 0.0) {
            vec3 n = normalize(o + V * (b + sqrt(q)));             // o - V·t, t = -b - raíz
            float up = dot(n, vU), fw = dot(n, cross(vU, vR));
            float visor = smoothstep(-0.12, -0.04, up) * (1.0 - smoothstep(0.34, 0.42, up)) * smoothstep(0.05, 0.25, fw);
            vec3 h = vec3(0.045, 0.041, 0.052) * (0.35 + 0.65 * max(up, 0.0)) + vC * 0.05 * ngLine(up - 0.52, 0.045, 0.02);
            h = mix(h, vec3(0.003, 0.0025, 0.004) + vec3(0.16, 0.145, 0.19) * exp(-sq((up - 0.22) / 0.06)), visor);
            c += h * (1.0 - F) * smoothstep(0.0, 0.004, q) * 1.5;
          }
        }
        #endif
        float acc = uAcc;
        #ifdef RING
          acc *= mix(0.22, 1.0, smoothstep(12.0, 75.0, dist));   // se apaga al acercarse: que al salir de cuadro no dé un salto de luz
        #endif
        c += vC * max(vM.y, 0.0) * acc + vC * min(vM.w, 1.0) * 0.004;
        c += vec3(0.95, 0.92, 1.0) * max(-vM.y, 0.0) * 1.5 * smoothstep(-0.05, 0.12, dot(V, cross(vU, vR)));      // faros: luz fija, solo hacia adelante
        #ifndef RING
          if (vM.z > 0.0) c += vec3(1.0, 0.020, 0.012) * (vM.z < 1.5 ? mix(1.05, 3.4, vB) : vM.z < 2.5 ? 3.2 * vB : 1.0);
        #endif
        #ifdef OWN
          if (uShow > 0.0) {
            // vidriera (menú): dos paneles de luz largos arriba y a los costados, que dibujan la carrocería al girar
            vec3 r = reflect(-V, N); float ru = dot(r, vU), rs = dot(r, vR), fr = 0.10 + 0.90 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
            float band = exp(-sq((ru - 0.80) / 0.13)) + 0.8 * exp(-sq((abs(rs) - 0.86) / 0.10)) * smoothstep(0.0, 0.25, ru);
            if (vM.z < -0.5) fr = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);      // chapa negra: el panel apenas la roza
            c += uShow * (vM.z < -1.5 ? 0.45 : vM.z < -0.5 ? 1.25 * vM.w : min(vM.w, 1.2)) * (vec3(0.82, 0.76, 1.0) * band * fr * 0.85 + vec3(0.017, 0.014, 0.026) * (vM.z < -0.5 ? 0.16 : 1.0) * (0.4 + 0.6 * max(dot(N, vU), 0.0)));
          }
        #endif
        c = mix(c, ngSky(-V), ngFog(dist));
        float A = 1.0;
        #ifdef RING
          A = vB;         // aros: iBrake lleva la aparición gradual
        #endif
        #ifdef OWN
          A = 0.0;         // auto propio: ver "alfa de msRT"
        #endif
        gl_FragColor = vec4(c, A);
      }`;
    const cabinU = { uIC: { value: new THREE.Vector3() }, uIP: { value: [new THREE.Vector3(), new THREE.Vector3()] } };
    const carMat = (col, ring, cabin) => mat({
      vertexShader: CAR_VS, fragmentShader: CAR_FS, side: THREE.DoubleSide,
      defines: ring ? { RING: 1 } : col === null ? {} : cabin ? { OWN: 1, CABIN: 1 } : { OWN: 1 }, transparent: !!ring,
      uniforms: col === null ? { uAcc: { value: 1.55 } } : Object.assign({ uAcc: { value: 1.55 }, uCol: { value: new THREE.Color(col) }, uBrake: { value: 0 } }, cabin ? cabinU : {}),
    });

    // Reflejo en el asfalto (LENTES.scene.mir): la misma geometría y las mismas matrices, dadas vuelta en el shader. Se dibuja después de la
    // pista y antes que todo lo demás, y solo donde la pista le queda adelante (prueba de profundidad al revés): así asoma "adentro" del piso
    const enPiso = (m) => { m.transparent = false; m.depthWrite = false; m.depthFunc = THREE.GreaterDepth; m.blending = THREE.CustomBlending; m.blendSrc = m.blendDst = THREE.OneFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor; return m; };
    const espejo = (col, ring) => { const m = enPiso(carMat(col, ring)); m.defines.ESPEJO = 1; return m; };
    const twin = (I, m) => { const t = new THREE.InstancedMesh(I.geometry, m, 1); t.instanceMatrix = I.instanceMatrix; t.count = 0; t.visible = false; t.frustumCulled = false; t.renderOrder = -14.5; scene.add(t); return t; };
    // Carrocerías: cada una se arma la primera vez que hace falta y queda guardada (son 5: cambiar no acumula memoria).
    const MAXC = 64;                       // rivales máx. (el menú ofrece hasta 48)
    const kits = {}, LMPS = DEFS.filter((d) => d.clase === 'lmp'), rMat = carMat(null), rMir = espejo(null);
    function kit(def) {
      let k = kits[def.id];
      if (!k) {
        const g = def.clase === 'lmp' ? buildGroupC(THREE, addons.mergeGeometries, AX_R, def) : buildCar(THREE, addons.mergeGeometries, AX_R);
        k = kits[def.id] = { def, geo: g, rivals: null, n: 0, xf: def.uF === null ? AX_F : def.uF + AX_R, xr: def.uR + AX_R };
      }
      return k;
    }
    function rivalKit(def) {
      const k = kit(def);
      if (!k.rivals) { k.rivals = inst(k.geo.full, rMat, MAXC, { iCol: 3, iBrake: 1 }); k.mir = twin(k.rivals, rMir); }
      return k;
    }
    const pMat = carMat(0xe9e0ff), wheelMat = carMat(0xe9e0ff, false, true);      // carrocería | habitáculo y volante (toman el color de su tablero)
    wheelMat.uniforms.uAcc.value = 1.0;
    const player = new THREE.Group();
    const pBody = new THREE.Mesh(new THREE.BufferGeometry(), pMat), pTop = new THREE.Mesh(pBody.geometry, pMat), pInner = new THREE.Mesh(pBody.geometry, wheelMat), pShell = new THREE.Mesh(pBody.geometry, pMat);
    pBody.frustumCulled = pTop.frustumCulled = pInner.frustumCulled = pShell.frustumCulled = false;
    player.add(pBody, pTop, pInner, pShell);
    { const m = carMat(0xe9e0ff); m.defines.ADENTRO = 1; for (const k in pMat.uniforms) m.uniforms[k] = pMat.uniforms[k]; pShell.material = m; }      // la chapa de adentro: igual que la de afuera, pero ningún filtro la pule
    const oMir = espejo(0xe9e0ff), pMir = [new THREE.Mesh(pBody.geometry, oMir), new THREE.Mesh(pBody.geometry, oMir)];      // el auto propio, visto de afuera
    oMir.uniforms.uBrake = pMat.uniforms.uBrake; oMir.uniforms.uCol = pMat.uniforms.uCol;
    for (const m of pMir) { m.frustumCulled = m.visible = false; m.renderOrder = -14.5; player.add(m); }
    scene.add(player);
    let pKit = null, setCabin = null;      // setCabin: arma el puesto de manejo (se define con el volante)
    const grid = [];                     // carrocerías que usan los rivales
    function setBody(id) {
      const def = DEFS.find((d) => d.id === id) || DEFS[0];
      if (pKit && pKit.def === def) return;
      pKit = kit(def);
      if (setCabin) setCabin(def.cabin);
      pBody.geometry = pMir[0].geometry = pKit.geo.body; pTop.geometry = pMir[1].geometry = pKit.geo.top;
      if (pKit.geo.inner) { pInner.geometry = pKit.geo.inner; pShell.geometry = pKit.geo.shell; }
      const lmp = def.clase === 'lmp';
      for (const k in kits) { kits[k].n = 0; if (kits[k].rivals) { kits[k].rivals.count = kits[k].mir.count = 0; kits[k].mir.visible = false; } }
      grid.length = 0;
      for (const d of lmp ? LMPS : [DEFS[0]]) grid.push(rivalKit(d));
    }
    const P_COL = pMat.uniforms.uCol.value;

    function inst(g, m, n, attrs) {
      for (const k in attrs) {
        const a = new THREE.InstancedBufferAttribute(new Float32Array(n * attrs[k]), attrs[k]);
        a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, a);
      }
      const I = new THREE.InstancedMesh(g, m, n);
      I.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      I.frustumCulled = false; I.count = 0;
      scene.add(I);
      return I;
    }
    setBody(DEFS[0].id);

    // ---------- ruedas (jugador + rivales). El dibujo gira en el shader, desenfocado según velocidad ----------
    const wheels = inst(buildWheel(THREE), mat({
      side: THREE.DoubleSide,
      vertexShader: `
        attribute vec3 iCol, iSpin;
        varying vec3 vL, vN, vNl, vW, vC, vU, vR; varying vec2 vS; varying float vO, vI; flat varying int vT;
        void main(){ vO = gl_InstanceID < 4 ? 0.0 : 1.0; vC = iCol; vS = iSpin.xy; vT = int(abs(iSpin.z) + 0.5); vI = iSpin.z * position.z;      // vI < 0: cara de adentro
          // el fondo de la llanta cambia con el tipo: tapa casi al ras, plato hondo o intermedio
          vec3 p = position, nn = normal; float r = length(p.xy), s = sign(p.z);
          if (vT > 0 && r < 0.236) {
            float z = vT == 2 ? 0.485 - 0.30 * r : vT == 7 || vT == 8 ? 0.47 : vT == 5 ? (r > 0.21 ? 0.40 : r > 0.1 ? 0.10 : 0.17) : vT == 1 ? (r > 0.21 ? 0.42 : r > 0.1 ? 0.22 : 0.27) : (r > 0.21 ? 0.42 : 0.31);
            p.z = s * z; nn = normalize(vec3(p.xy / max(r, 1e-4) * (vT == 2 ? 0.30 : r > 0.21 ? -0.7 : 0.0), s));
          }
          vL = p; vNl = nn;
          mat4 m = modelMatrix * instanceMatrix; vec4 w = m * vec4(p,1.0);
          vU = normalize(m[1].xyz); vR = normalize(m[2].xyz);
          vN = mat3(m) * nn; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: COMMON + LIT + `
        varying vec3 vL, vN, vNl, vW, vC, vU, vR; varying vec2 vS; varying float vO, vI; flat varying int vT;
        // n rayos: medio ancho hw (m) a distancia r. Devuelve (relleno, filo). turn y w en vueltas: girando se funden solos
        vec2 rays(float turn, float w, float n, float r, float hw) {
          float k = 6.2831853 * r / n, f = clamp(2.0 * hw / k, 0.0, 1.0), d = abs(fract(turn * n) - 0.5) * k, b = max(w * k * n, 1e-4);
          return vec2(ngCov(turn * n, f, w * n), ngLine(d - hw, 0.0022, b));
        }
        void main(){
          vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
          vec3 N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
          float r = length(vL.xy), px = length(fwidth(vL.xy));
          float turn = (atan(vL.y, vL.x) + vS.x) / 6.2831853;
          float w = px / max(r, 0.03) / 6.2831853 + vS.y;
          float face = smoothstep(0.25, 0.5, abs(normalize(vNl).z));
          float spoke = ngCov(turn * 7.0, 0.42, w * 7.0);
          float rim = 1.0 - smoothstep(0.232, 0.238, r);
          float alb = mix(0.028, mix(0.006, 0.060, spoke), rim);
          float gl = mix(0.10, 0.55 * spoke, rim);
          float neon = 0.0;                                      // filos encendidos de la llanta
          if (vT > 0) {
            #define RG(x, h) ngLine(r - (x), h, px)
            float disc = 1.0 - smoothstep(0.234, 0.238, r), m = 0.0, e = 0.0; vec2 k;
            // Cada llanta es el aro y un solo gesto. Las formas se ven por su relleno tenue, sin contornos: menos líneas, más silueta
            if (vT == 1) {                                       // cinco rayos anchos
              k = rays(turn, w, 5.0, r, 0.030); m = k.x; e = k.x * 0.105;
            } else if (vT == 2) {                                // disco liso
              m = 1.0; e = 0.040;
            } else if (vT == 3) {                                // malla: rombos parejos, apenas sugeridos (los dos juegos de rayos se cruzan siempre a 90 grados)
              float q = 0.159 * log(max(r, 0.02) / 0.15); vec2 a = rays(turn + q, w, 11.0, r, 0.0032), b = rays(turn - q, w, 11.0, r, 0.0032); m = max(a.x, b.x) * smoothstep(0.090, 0.110, r); e = m * 0.17;
            } else if (vT == 4) {                                // seis rayos finos
              k = rays(turn, w, 6.0, r, 0.0105); m = k.x; e = k.x * 0.19;
            } else if (vT == 5) {                                // plato hondo: el fondo, lejos
              m = 1.0; e = RG(0.098, 0.0028) * 0.60;
            } else if (vT == 6) {                                // aro ancho y centro vacío
              m = step(0.200, r); e = RG(0.214, 0.0080) * 0.34;
            } else if (vT == 9) {                                // tres rayos, como el rotor
              k = rays(turn, w, 3.0, r, 0.022); m = k.x; e = k.x * 0.13;
            } else if (vT == 10) {                               // tapa oscura con una corona de cortes cortos
              k = rays(turn, w, 14.0, r, 0.0075); m = 1.0; e = k.x * step(0.176, r) * step(r, 0.212) * 0.26;
            } else if (vT == 11) {                               // turbina: ocho hojas curvas y finas
              k = rays(turn + r * 0.75, w, 8.0, r, 0.0050); m = k.x; e = k.x * smoothstep(0.03, 0.06, r) * 0.22;
            } else if (vT == 12) {                               // cruz: cuatro rayos anchos
              k = rays(turn, w, 4.0, r, 0.036); m = k.x; e = k.x * 0.085;
            } else {                                             // tapa plana: 7 con tres cortes, 8 ciega
              k = rays(turn, w, 3.0, r, 0.034); m = vT == 7 ? 1.0 - k.x * step(0.105, r) * step(r, 0.180) : 1.0; e = m * 0.040;
            }
            e += (1.0 - smoothstep(0.013, 0.013 + px, r)) * 0.40;      // tuerca central: un punto
            m = max(m, step(r, 0.026)); neon = e * disc * face; alb = mix(0.022, 0.012 * m, disc); gl = mix(0.10, 0.75 * m, disc);
          }
          if (r > 0.345) alb *= 0.80 + 0.45 * ngCov(turn * 18.0, 0.5, w * 18.0);
          vec3 c = ngLit(N, V, alb, gl, vU, vR) + vC * neon * step(0.0, vI);
          c += vC * (vT > 0 ? 0.85 * step(0.0, vI) : 1.45) * ngLine(r - 0.236, vT > 0 ? 0.0040 : 0.0075, px) * step(0.3, abs(vL.z));
          if (vT == 0) c += vC * 0.16 * ngLine(r - 0.300, 0.0030, px) * face;
          c = mix(c, ngSky(-V), ngFog(dist));
          gl_FragColor = vec4(c, vO);
        }`,
    }), (MAXC + 1) * 4, { iCol: 3, iSpin: 3 });

    // ---------- charco de luz bajo cada auto (se dobla con la pista: iBend = curvatura vertical, torsión) ----------
    const poolGeo = new THREE.PlaneGeometry(9.5, 5.6, 8, 6); poolGeo.rotateX(-Math.PI / 2);
    const pools = inst(poolGeo, mat({
      depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: DECAL + `attribute vec3 iCol; attribute float iBrake; attribute vec3 iBend; varying vec2 vP; varying vec3 vC, vW; varying float vB;
        void main(){ vP = position.xz; vC = iCol; vB = iBrake;
          vec3 p = position; p.y += 0.03 + 0.5 * iBend.x * p.x * p.x + iBend.y * p.x * p.z + 0.5 * iBend.z * p.z * p.z;
          vec4 w = modelMatrix*instanceMatrix*vec4(p,1.0); vW = w.xyz; gl_Position = projectionMatrix*ngDecal(viewMatrix*w); }`,
      fragmentShader: COMMON + `varying vec2 vP; varying vec3 vC, vW; varying float vB;
        void main(){
          vec2 q = abs(vP) - vec2(2.3, 0.7); float d = length(max(q, 0.0)), dist = length(vW - cameraPosition);
          float fade = smoothstep(4.75, 3.2, abs(vP.x)) * smoothstep(2.8, 1.6, abs(vP.y)) * (1.0 - smoothstep(500.0, 900.0, dist));
          vec3 c = vC * 0.085 * exp(-d * 1.7);
          vec2 t = vP - vec2(-2.7, 0.0);
          c += vec3(1.0, 0.02, 0.012) * mix(0.04, 0.26, vB) * exp(-dot(t, t) * 1.1);
          gl_FragColor = vec4(c * fade * (1.0 - ngFog(dist)) * (1.0 - 0.72 * uWet), 1.0);      // sobre un espejo no queda charco: queda el reflejo
        }`,
    }), MAXC + 1, { iCol: 3, iBrake: 1, iBend: 3 });
    pools.renderOrder = -10;

    // ---------- halo de la luz trasera (tamaño mínimo en píxeles: visible de lejos sin titilar) ----------
    const halos = inst(new THREE.PlaneGeometry(2, 2), mat({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: COMMON + `attribute vec3 iCol; attribute float iBrake; varying vec2 vP, vD; varying vec3 vC; varying float vB, vA;
        void main(){
          vC = iCol; vB = iBrake;
          vec3 o = instanceMatrix[3].xyz, fwd = instanceMatrix[0].xyz;
          vec4 mv = viewMatrix * vec4(o, 1.0); float dist = length(mv.xyz);
          float behind = smoothstep(0.0, 0.35, dot(normalize(o - cameraPosition), fwd));
          vA = behind * (1.0 - ngFog(dist * 1.6));
          float size = 0.30 + 0.0052 * dist;
          vec2 sd = (viewMatrix * vec4(instanceMatrix[2].xyz, 0.0)).xy, q = position.xy * (size + abs(sd));      // la tercera columna trae la separación de las luces
          vP = q / size; vD = sd / size;
          mv.xy += q;
          mv.xyz *= 1.0 - 0.35 / max(dist, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying vec2 vP, vD; varying vec3 vC; varying float vB, vA;
        void main(){ vec2 a = vP - vD, b = vP + vD; float g = max(exp(-dot(a, a) * 5.0) - 0.0068, 0.0) + max(exp(-dot(b, b) * 5.0) - 0.0068, 0.0); g *= 0.60;
          gl_FragColor = vec4((vec3(1.0,0.03,0.018) * mix(0.32, 1.5, vB) + vC * 0.05) * g * vA, 1.0); }`,
    }), MAXC, { iCol: 3, iBrake: 1 });

    // ---------- estelas (puntos del mundo + vector derecha de la pista donde se dejaron) ----------
    // Cada punto guarda además el empuje (0..1) y el nivel de luz con que se dejó: la estela es un registro de cuánto
    // aceleraba el auto en cada lugar. 35 tramos (87 m) para que se lea el cambio.
    const TN = 36, TSTEP = 2.5, TLEN = (TN - 1) * TSTEP, TF = 8;
    const trails = [];
    for (let i = 0; i <= MAXC; i++) trails.push({ p: new Float64Array(TN * TF), h: 0, n: 0, v: 0, a: 0, push: 0, lvl: 0.4 });
    // empuje: mitad aceleración real, mitad "a fondo" (a 300 km/h un auto a fondo acelera poco, pero igual se tiene que ver).
    // thr = acelerador 0..1, o -1 si no se conoce (rivales: se deduce de la aceleración)
    function drive(t, dt, a, thr) {
      if (dt <= 0) return;
      const gas = (thr < 0 ? 1 : thr) * sstep(0.3, 2.2, a);
      const push = 0.55 * clamp(a / 12, 0, 1) + 0.45 * gas, brake = clamp(-a / 12, 0, 1);
      const lvl = clamp(1 + O.trailAccel * (0.40 + 1.75 * push - 0.22 * brake - 1), 0.12, 2.2);
      const e = ease(dt, 0.13);                              // los cambios de marcha y los toquecitos no la cortan
      t.push += (push * Math.min(O.trailAccel, 1) - t.push) * e; t.lvl += (lvl - t.lvl) * e;
    }
    function driveRival(t, dt, v) {
      if (dt <= 0) return;
      if (t.n === 0) { t.a = t.push = 0; t.lvl = 0.4; } else t.a += (clamp((v - t.v) / dt, -40, 20) - t.a) * ease(dt, 0.18);
      t.v = v;
      drive(t, dt, t.a, -1);
    }
    const tGeo = new THREE.BufferGeometry();
    const tPos = new THREE.BufferAttribute(new Float32Array((MAXC + 1) * (TN + 1) * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const tCol = new THREE.BufferAttribute(new Float32Array((MAXC + 1) * (TN + 1) * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const tPush = new THREE.BufferAttribute(new Float32Array((MAXC + 1) * (TN + 1) * 2), 1).setUsage(THREE.DynamicDrawUsage);
    {
      const ix = [];
      for (let c = 0; c <= MAXC; c++) for (let i = 0; i < TN; i++) {
        const a = (c * (TN + 1) + i) * 2; ix.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
      tGeo.setIndex(ix); tGeo.setAttribute('position', tPos); tGeo.setAttribute('aC', tCol); tGeo.setAttribute('aP', tPush);
    }
    const trailMesh = new THREE.Mesh(tGeo, mat({
      depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: DECAL + `attribute vec4 aC; attribute float aP; varying vec4 vC; varying vec3 vW; varying float vP; void main(){ vC = aC; vP = aP; vec4 w = modelMatrix*vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix*ngDecal(viewMatrix*w); }`,
      fragmentShader: COMMON + `uniform float uTrail; varying vec4 vC; varying vec3 vW; varying float vP;
        void main(){ float a = min(abs(vC.w), 1.0), w = fwidth(vC.w), dist = length(vW - cameraPosition), p = clamp(vP, 0.0, 1.0);
          // con empuje: línea más ancha, y halo alrededor (el relleno entre huellas casi no sube)
          float g = ngLine(a - 0.80, 0.046 + 0.034 * p, w) * 0.62 + 0.050 * (1.0 - 0.35 * p) * (1.0 - a*a)
                  + 0.16 * p * exp(-sq((a - 0.80) / 0.11));
          float m = max(vC.r, max(vC.g, vC.b));
          gl_FragColor = vec4(mix(vC.rgb, vec3(m), 0.16 * p) * g * uTrail * (1.0 - ngFog(dist)) * (1.0 - smoothstep(500.0, 900.0, dist)), 1.0); }`,
    }));
    trailMesh.frustumCulled = false; trailMesh.renderOrder = -11;
    scene.add(trailMesh);

    function trail(slot, ti, c, v, col) {
      // c = pose del auto; la estela nace en el eje trasero, sobre la superficie
      const t = trails[ti], q = t.p, up = 0.035 + 0.5 * c.kv * AX_R * AX_R + 0.5 * c.kl;
      const x = c.x + c.X.x * AX_R + c.Y.x * up, y = c.y + c.X.y * AX_R + c.Y.y * up, z = c.z + c.X.z * AX_R + c.Y.z * up;
      // despacio y sin acelerar, tenue; saliendo fuerte de una curva lenta brilla igual que a fondo en la recta
      const slow = sstep(6, 35, v), v0 = 0.72 * t.lvl * (slow * slow + (sstep(2, 14, v) - slow * slow) * Math.min(1, t.push * 1.6));
      let j = t.h * TF;
      const dd = t.n ? Math.hypot(x - q[j], y - q[j + 1], z - q[j + 2]) : 1e9;
      if (dd >= TSTEP) {
        if (dd > 30) { t.n = 1; t.h = 0; } else { t.h = (t.h + 1) % TN; if (t.n < TN) t.n++; }
        j = t.h * TF; q[j] = x; q[j + 1] = y; q[j + 2] = z; q[j + 3] = c.rx; q[j + 4] = c.ry; q[j + 5] = c.rz; q[j + 6] = t.push; q[j + 7] = v0;
      }
      // la luz queda fijada al dejarla (v0 = la de ahora); en vivo solo se apaga si el auto casi se detiene
      const P = tPos.array, C = tCol.array, amp = sstep(0.5, 6, v), base = slot * (TN + 1) * 2;
      let px = x, py = y, pz = z, nx = c.rx, ny = c.ry, nz = c.rz, acc = 0, push = t.push, lvl = v0;
      for (let i = 0; i <= TN; i++) {
        if (i > 0) {
          j = ((t.h - Math.min(i - 1, t.n - 1) + TN * 2) % TN) * TF;
          acc += Math.hypot(px - q[j], py - q[j + 1], pz - q[j + 2]);
          px = q[j]; py = q[j + 1]; pz = q[j + 2]; nx = q[j + 3]; ny = q[j + 4]; nz = q[j + 5]; push = q[j + 6]; lvl = q[j + 7];
        }
        const f = clamp(1 - acc / TLEN, 0, 1), a = f * Math.sqrt(f) * amp * lvl;
        for (let e = 0; e < 2; e++) {
          const n = base + i * 2 + e, sd = e ? 1 : -1, h = sd * 0.98;
          put3(P, n, px + nx * h - ox, py + ny * h - oy, pz + nz * h - oz);
          C[n * 4] = col.r * a; C[n * 4 + 1] = col.g * a; C[n * 4 + 2] = col.b * a; C[n * 4 + 3] = sd; tPush.array[n] = push;
        }
      }
    }

    // ---------- escenografía ----------
    // muestras de la cinta ya conocida, para que ninguna torre la atraviese
    const CS = 4, CN = 1024, cX = new Float64Array(CN), cY = new Float64Array(CN), cZ = new Float64Array(CN);
    let cLo = 0, cHi = -1;                                      // índices k/CS guardados
    const BLK = 24, PER = 7;                                    // muestras por bloque, torres por bloque
    const NB = Math.ceil((AHEAD + BEHIND) / BLK) + 3, NT = NB * PER;
    const blocks = new Array(NB).fill(null);
    // H = altura final, h = altura actual (crecen y se hunden despacio: nada aparece de golpe)
    const tw = { x: new Float64Array(NT), z: new Float64Array(NT), w: new Float32Array(NT), H: new Float32Array(NT), h: new Float32Array(NT), l: new Float32Array(NT), a: new Float32Array(NT) };
    const towerGeo = new THREE.BoxGeometry(1, 1, 1); towerGeo.translate(0, 0.5, 0);
    const towers = inst(towerGeo, mat({
      vertexShader: `
        attribute vec3 iCol; attribute vec4 iDim;
        varying vec3 vP, vN, vW, vC; varying vec4 vD;
        void main(){ vP = position; vN = normal; vC = iCol; vD = iDim; vec4 w = modelMatrix*instanceMatrix*vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + `
        varying vec3 vP, vN, vW, vC; varying vec4 vD;
        void main(){
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          vec3 m = vP * vD.xyz;
          bool sx = abs(vN.x) > 0.5;
          float u = sx ? m.z : m.x, hw = 0.5 * (sx ? vD.z : vD.x);
          float wu = fwidth(u), wy = fwidth(m.y), y = clamp(vP.y, 0.0, 1.0);
          float lw = 0.09 + dist * 0.00045;
          vec3 c = vec3(0.0027, 0.0021, 0.0060) * (1.0 + 1.5*(1.0 - y));
          if (abs(vN.y) < 0.5) {
            float g = vD.w > 0.5 ? pow(1.0 - y, 1.6) : pow(y, 2.2);
            float edge = ngLine(hw - abs(u) - lw, lw, wu);
            float band = ngCov(m.y / 12.0, 0.012, wy / 12.0);
            c += vC * (edge * (0.05 + 0.80 * g) + band * 0.20 * (0.15 + g));
            c += vC * 0.75 * ngLine(vD.y - m.y - lw, lw, wy);
            c += vC * 0.010 * g;
          } else {
            // azotea: marco de luz (se ven desde arriba)
            float e = min(0.5 * vD.x - abs(m.x), 0.5 * vD.z - abs(m.z)), we = max(fwidth(m.x), fwidth(m.z));
            c += vC * (0.75 * ngLine(e - lw, lw, we) + 0.012);
          }
          gl_FragColor = vec4(mix(c, ngSky(I), ngFog(dist)), 1.0);
        }`,
    }), NT, { iCol: 3, iDim: 4 });
    towers.count = NT;

    const _q = new THREE.Quaternion(), _e = new THREE.Euler();
    // matriz de instancia: columnas X·sx, Y·sy, Z·sz y posición relativa al origen flotante
    function setM(mesh, n, x, y, z, X, Y, Z, sx, sy, sz) {
      const a = mesh.instanceMatrix.array, i = n * 16;
      a[i] = X.x * sx; a[i + 1] = X.y * sx; a[i + 2] = X.z * sx; a[i + 3] = 0;
      a[i + 4] = Y.x * sy; a[i + 5] = Y.y * sy; a[i + 6] = Y.z * sy; a[i + 7] = 0;
      a[i + 8] = Z.x * sz; a[i + 9] = Z.y * sz; a[i + 10] = Z.z * sz; a[i + 11] = 0;
      a[i + 12] = x - ox; a[i + 13] = y - oy; a[i + 14] = z - oz; a[i + 15] = 1;
    }
    const tX = new THREE.Vector3(), tZ = new THREE.Vector3(), YAX = new THREE.Vector3(0, 1, 0);

    function writeTower(n) {
      const h = tw.h[n], on = h > 0.5, c = Math.cos(tw.a[n]), s = Math.sin(tw.a[n]);
      tX.set(c, 0, s); tZ.set(-s, 0, c);
      setM(towers, n, tw.x[n], on ? 0 : -900, tw.z[n], tX, YAX, tZ, on ? tw.w[n] : 1e-3, on ? h : 1e-3, on ? tw.l[n] : 1e-3);
      towers.geometry.attributes.iDim.array[n * 4 + 1] = Math.max(h, 0.001);
      towers.instanceMatrix.needsUpdate = towers.geometry.attributes.iDim.needsUpdate = true;
    }
    const radius = (n) => WDX + 9 + 0.5 * Math.hypot(tw.w[n], tw.l[n]);
    function cut(n, i) {                  // recorta la torre n si la muestra i de la cinta le pasa por encima
      const dx = cX[i] - tw.x[n], dz = cZ[i] - tw.z[n], r = radius(n);
      if (dx * dx + dz * dz >= r * r) return;
      const lim = cY[i] - 32;
      if (tw.H[n] > lim) tw.H[n] = lim < 12 ? 0 : lim;
    }
    function scanTrack() {                // guarda la cinta nueva; si pisa una torre ya puesta, la baja (a >1.8 km)
      const hi = Math.floor(track.lastK / CS);
      if (cHi < 0) { cLo = Math.ceil(track.firstK / CS); cHi = cLo - 1; }
      while (cHi < hi) {
        cHi++;
        const i = mod(cHi, CN), f = track.frame(cHi * CS * DS, F0);
        cX[i] = f.px; cY[i] = f.py; cZ[i] = f.pz;
        for (let n = 0; n < NT; n++) if (tw.H[n] > 0) cut(n, i);
      }
      if (cHi - cLo >= CN) cLo = cHi - CN + 1;
    }
    function buildBlock(i, b) {
      blocks[i] = b;
      const dens = 0.25 + 0.65 * sstep(0.35, 0.75, hash(Math.floor(b / 7), 91));   // zonas pobladas y zonas vacías
      const A = towers.geometry.attributes;
      for (let j = 0; j < PER; j++) {
        const n = i * PER + j, side = j & 1 ? 1 : -1, kind = j < 2 ? 0 : j < 5 ? 1 : 2;     // cerca / lejos / baja
        tw.h[n] = tw.H[n] = 0;
        if (hash(b, 10 + j) < dens) {
          const k = b * BLK + Math.floor(hash(b, 20 + j) * BLK), f = track.frame(k * DS, F0), fl = Math.hypot(f.tx, f.tz);
          const th = fl > 0.25 ? Math.atan2(f.tz, f.tx) : hash(b, 90 + j) * TAU, e = hash(b, 50 + j), u = hash(b, 30 + j), v = hash(b, 40 + j);
          const off = side * (kind === 0 ? 45 + 75 * u : kind === 1 ? 130 + 420 * u : 60 + 620 * u);
          tw.x[n] = f.px - Math.sin(th) * off; tw.z[n] = f.pz + Math.cos(th) * off;
          tw.w[n] = kind === 0 ? 6 + 9 * v : kind === 1 ? 14 + 26 * v : 24 + 46 * v;
          tw.l[n] = tw.w[n] * (0.5 + hash(b, 60 + j)); tw.a[n] = th + (hash(b, 70 + j) - 0.5) * 0.5;
          tw.H[n] = kind === 0 ? f.py * (0.45 + 0.9 * e) : kind === 1 ? 60 + 440 * e * e : 12 + 55 * e * e;
          for (let q = cLo; q <= cHi && tw.H[n] > 0; q++) cut(n, mod(q, CN));
          sector((b * BLK + 500) * DS, _col);
          const l = kind === 0 ? 0.9 : kind === 1 ? 0.7 : 0.5;
          A.iCol.setXYZ(n, _col.r * l, _col.g * l, _col.b * l);
          A.iDim.setXYZW(n, tw.w[n], 1, tw.l[n], hash(b, 80 + j) > 0.45 ? 1 : 0);
          if (!started) tw.h[n] = tw.H[n];
        }
        writeTower(n);
      }
      A.iCol.needsUpdate = true;
    }
    function growTowers(dt, k) {
      const e = ease(dt, 1.4);
      for (let i = 0; i < NB; i++) {
        if (blocks[i] === null) continue;
        const old = blocks[i] * BLK < k - BEHIND + 120;           // por salir de la ventana: se hunde
        for (let n = i * PER; n < (i + 1) * PER; n++) {
          const T = old ? 0 : tw.H[n], d = T - tw.h[n];
          if (d === 0) continue;
          tw.h[n] = Math.abs(d) < 0.1 ? T : tw.h[n] + d * e;
          writeTower(n);
        }
      }
    }

    const ARCH = 380, NARCH = Math.ceil((AHEAD + BEHIND) / ARCH) + 2;      // un aro cada ~760 m
    const arches = [];
    for (let i = 0; i < NARCH; i++) arches.push({ b: null, s: 0, w: 1, x: 0, y: 0, z: 0, X: new THREE.Vector3(), Y: new THREE.Vector3(), Z: new THREE.Vector3() });
    const archMesh = inst(buildArch(THREE, addons.mergeGeometries, WD), carMat(null, true), NARCH, { iCol: 3, iBrake: 1 });
    archMesh.count = NARCH; archMesh.renderOrder = -14;
    const archMir = twin(archMesh, espejo(null, true)); archMir.count = NARCH;
    function writeArch(i) {
      const a = arches[i];
      setM(archMesh, i, a.x, a.y, a.z, a.X, a.Y, a.Z, 1, 1, a.w);      // el aro se abre y se cierra con la pista
      archMesh.instanceMatrix.needsUpdate = true;
    }
    function buildArchAt(i, b) {
      const a = arches[i], k = b * ARCH + Math.floor(hash(b, 7) * 200) + 60;
      if (k > track.lastK - 2 || k < track.firstK) return;
      const f = track.frame(k * DS, F0);
      a.b = b; a.s = k * DS; a.w = (wdAt(a.s) + 1.7) / (WD + 1.7); a.x = f.px; a.y = f.py; a.z = f.pz;
      a.X.set(f.tx, f.ty, f.tz); a.Y.set(f.ux, f.uy, f.uz); a.Z.set(f.rx, f.ry, f.rz);
      sector(a.s, _col).multiplyScalar(0.8);
      const c = archMesh.geometry.attributes.iCol;
      c.setXYZ(i, _col.r, _col.g, _col.b); c.needsUpdate = true;
      writeArch(i);
    }

    // ---------- avisos en la pista: filamentos de frenada y marcas en la pared de afuera de la curva ----------
    // Salen de track.zone, una sola vez por zona: sin costo por cuadro.
    const NSG = 900;                                            // carteles en anillo
    const signs = { n: 0, i: 0, end: -1e9, chev: -1e9 };        // i = próxima zona por señalar; end = vértice de la última (k); chev = última flecha (s)
    const sgP = new Float64Array(NSG * 3), sgA = [];
    for (let i = 0; i < NSG; i++) sgA.push(null);
    const signTex = (() => {
      // marca de curva: un solo trazo fino, quebrado hacia el lado de la curva
      const c = document.createElement('canvas'); c.width = 128; c.height = 512;
      const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, 128, 512);
      g.fillStyle = '#a5a1ad'; g.beginPath(); g.moveTo(27, 35); g.lineTo(44, 35); g.lineTo(104, 256); g.lineTo(44, 477); g.lineTo(27, 477); g.lineTo(87, 256); g.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      return t;
    })();
    // tipos: 3 y 4, marca de curva en la pared (mirando a cada lado)
    const signMesh = inst(new THREE.PlaneGeometry(1, 1), mat({
      side: THREE.DoubleSide, transparent: true,
      uniforms: { uTex: { value: signTex } },
      vertexShader: `attribute vec2 iInf; uniform float uS; varying vec2 vUv; varying vec3 vW; varying float vK, vS;
        void main(){ vUv = uv; vK = iInf.x; vS = iInf.y - uS;
          vec4 w = modelMatrix*instanceMatrix*vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + `uniform sampler2D uTex; varying vec2 vUv; varying vec3 vW; varying float vK, vS;
        void main(){
          float dist = length(vW - cameraPosition);
          if (!gl_FrontFacing) discard;
          float in1 = smoothstep(-30.0, -5.0, vS) * (1.0 - smoothstep(260.0, 420.0, vS));
          if (in1 <= 0.0) discard;
          // de cerca se apaga: lo que pasa al costado del auto no titila
          float near = smoothstep(5.0, 30.0, dist);
          vec3 col = texture2D(uTex, vec2(vK > 3.5 ? 1.0 - vUv.x : vUv.x, vUv.y)).rgb, c;
          float A = max(col.r, max(col.g, col.b)); c = col / max(A, 1e-3) * 0.30; if (fract(vK) > 0.1) c = vec3(1.0, 0.46, 0.14) * 0.42;      // ámbar: habla de la curva que sigue
          A = min(A * 3.0, 1.0) * mix(0.10, 1.0, near);
          gl_FragColor = vec4(mix(c, ngSky(normalize(vW - cameraPosition)), ngFog(dist)), A * in1);
        }`,
    }), NSG, { iInf: 2 });
    signMesh.renderOrder = -13;
    const sX = new THREE.Vector3(), sY = new THREE.Vector3(), sZ = new THREE.Vector3();
    function writeSign(i) {
      const a = sgA[i];
      sX.set(a[0], a[1], a[2]); sY.set(a[3], a[4], a[5]); sZ.crossVectors(sX, sY);
      setM(signMesh, i, sgP[i * 3], sgP[i * 3 + 1], sgP[i * 3 + 2], sX, sY, sZ, a[6], a[7], a[8]);
      signMesh.instanceMatrix.needsUpdate = true;
    }
    function addSign(k, d, h, kind, w, hgt, side) {
      const i = signs.n++ % NSG, f = track.frame(k * DS, F0), a = signMesh.geometry.attributes.iInf;
      sgP[i * 3] = f.px + f.rx * d + f.ux * h; sgP[i * 3 + 1] = f.py + f.ry * d + f.uy * h; sgP[i * 3 + 2] = f.pz + f.rz * d + f.uz * h;
      const z = side < 0 ? 1 : -1;                              // de cara a la pista: su X es ±T
      sgA[i] = [f.tx * z, f.ty * z, f.tz * z, f.ux, f.uy, f.uz, w, hgt, 1];
      a.setXY(i, kind, k * DS); a.needsUpdate = true;
      signMesh.count = Math.min(signs.n, NSG);
      writeSign(i);
    }
    // Frenada: filamentos de luz. Nacen al ras de la pared de afuera, suben, cruzan por encima de la pista y bajan del lado de la
    // curva justo donde hay que doblar. Cuánto cruzaron dice cuánto falta; hacia dónde caen, el lado; cuántos son (1 a 3) y qué
    // tan ámbar, cuánto hay que frenar. Son trazos continuos: nada pasa titilando al costado
    const NF = 40, FN = 90, fils = [];
    const filM = (esp) => mat({      // esp: su reflejo en el asfalto. aH = de cada punto al suyo, del otro lado de la pista
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: {}, defines: esp ? { ESPEJO: 1 } : {},
      vertexShader: `attribute vec3 aT; attribute vec3 aQ; uniform float uS; varying vec3 vW; varying vec4 vQ; varying float vD;
        #ifdef ESPEJO
          attribute vec3 aH;
          #define POS (position - aH)
        #else
          #define POS position
        #endif
        void main(){ vec4 w = modelMatrix * vec4(POS, 1.0); vec3 V = w.xyz - cameraPosition; float dist = length(V);
          vec3 n = cross(aT, V); n /= max(length(n), 1e-4);
          float wd = max(0.16, dist * 0.0026); vD = 0.05 / wd;
          w.xyz += n * aQ.x * wd; vW = w.xyz; vQ = vec4(aQ, aQ.y - uS); gl_Position = projectionMatrix * viewMatrix * w; }`,
      // aQ = (lado del trazo, s en la pista, avance 0..1 + 2 x fuerza de la frenada en pasos de 1/8)
      fragmentShader: COMMON + `varying vec3 vW; varying vec4 vQ; varying float vD; uniform float uMir; uniform vec3 uUp;
        void main(){ float dist = length(vW - cameraPosition), sv = floor(vQ.z / 2.0) / 8.0, t = vQ.z - floor(vQ.z / 2.0) * 2.0;
          float in1 = smoothstep(-40.0, 0.0, vQ.w) * (1.0 - smoothstep(430.0, 660.0, vQ.w)) * smoothstep(0.0, 0.10, t) * (1.0 - smoothstep(0.94, 1.0, t));
          float core = exp(-sq(vQ.x / 0.30)) * 0.9 + 0.10 * (1.0 - abs(vQ.x));
          vec3 c = mix(vec3(0.80, 0.78, 0.88), vec3(1.0, 0.50, 0.16), clamp(smoothstep(0.15, 0.85, t) * (0.25 + sv), 0.0, 1.0));
          gl_FragColor = vec4(c * core * in1 * mix(0.35, 1.15, t) * mix(0.18, 1.0, smoothstep(6.0, 45.0, dist)) * (1.0 - ngFog(dist)), 1.0);
          #ifdef ESPEJO
            gl_FragColor.rgb *= 0.75 * min(uMir, 1.2) * (1.0 - smoothstep(220.0, 400.0, dist)) * (0.08 + 0.92 * pow(1.0 - min(abs(dot(normalize(vW - cameraPosition), uUp)), 1.0), 4.0));
          #endif
        }`,
    });
    const filMat = filM(false), filMir = enPiso(filM(true));
    for (let i = 0; i < NF; i++) {
      const g = new THREE.BufferGeometry(), ix = [];
      for (const [n, z] of [['position', 3], ['aT', 3], ['aQ', 3], ['aH', 3]]) g.setAttribute(n, new THREE.BufferAttribute(new Float32Array((FN + 1) * 2 * z), z));
      for (let j = 0; j < FN; j++) ix.push(j * 2, j * 2 + 1, j * 2 + 2, j * 2 + 1, j * 2 + 3, j * 2 + 2);
      g.setIndex(ix);
      const m = new THREE.Mesh(g, filMat); m.frustumCulled = false; m.visible = false; m.renderOrder = -5; scene.add(m);
      const r = new THREE.Mesh(g, filMir); r.frustumCulled = r.visible = false; r.renderOrder = -14.5; m.add(r);
      fils.push({ m, r, x: 0, y: 0, z: 0, s0: 1e9, s1: -1e9 });
    }
    let filN = 0;
    const placeFil = (q) => q.m.position.set(q.x - ox, q.y - oy, q.z - oz);
    function addFil(k0, k1, out, j, sev, lift, zi) {
      const q = fils[filN++ % NF], A = q.m.geometry.attributes, P = [];
      for (let i = 0; i <= FN; i++) {
        const t = i / FN, k = k0 + (k1 - k0) * t, f = track.frame(k * DS, F0), a = Math.PI * Math.pow(t, 1.55), d = out * (wdAt(k * DS) - 0.7 - j * 0.9) * Math.cos(a), h = secY(k * DS, d) + 1.15 + (10.5 + lift - j * 1.3) * Math.sin(a);
        P.push([f.px + f.rx * d + f.ux * h, f.py + f.ry * d + f.uy * h, f.pz + f.rz * d + f.uz * h, k * DS]);
        const w = 2 * (h - secY(k * DS, d)); P[i].push(f.ux * w, f.uy * w, f.uz * w);
      }
      [q.x, q.y, q.z] = P[0]; q.s0 = k0 * DS; q.s1 = k1 * DS; q.m.userData.zone = zi;
      for (let i = 0; i <= FN; i++) {
        const p = P[i], a = P[Math.max(0, i - 1)], b = P[Math.min(FN, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
        for (let e = 0; e < 2; e++) {
          const n = i * 2 + e; A.position.setXYZ(n, p[0] - q.x, p[1] - q.y, p[2] - q.z); A.aT.setXYZ(n, (b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l);
          A.aH.setXYZ(n, p[4], p[5], p[6]);
          A.aQ.setXYZ(n, e * 2 - 1, p[3], Math.min(i / FN, 0.999) + 2 * Math.round(clamp(sev, 0, 1) * 8));
        }
      }
      A.position.needsUpdate = A.aH.needsUpdate = A.aT.needsUpdate = A.aQ.needsUpdate = true; placeFil(q);
    }
    // Señales de una zona de frenada (track.zone: grado 1 a 3 según la secuencia entera). El grado se dice dos veces, con el mismo número:
    // cuántos filamentos avisan antes, y de a cuántas vienen las flechas de la pared adentro. Curva sin zona = se pasa a fondo: ninguna señal
    const WARN = 2.8, CHEV = 2.7, GAP = [17, 21, 26];           // s de aviso antes de frenar | m entre flechas de un grupo | m de grupo a grupo, por grado
    // Encadenadas: el aviso nunca se acorta. Si pisa la curva anterior se ven los dos, y los filamentos de la segunda cruzan más alto (LIFT2).
    // Y si la que sigue es más grave (worse), las flechas de la primera llegan hasta su vértice; de ahí en más ya hablan de la otra: su grado,
    // su lado, y en ámbar
    const LIFT2 = 6, CHAIN = 3.0;                               // m | s entre el vértice de una y la frenada de la otra
    const worse = (z) => { const y = track.zone(z.i + 1); return y && y.grade > z.grade && y.sBrake - z.sApex < CHAIN * (z.vApex + y.vIn) / 2 ? y : null; };
    function chevrons(s, s1, n, out, amber) {                    // siempre hay al menos un grupo, y ninguno sale incompleto
      const w = CHEV * (n - 1);
      do {
        for (let j = 0; j < n; j++) { const q = s + j * CHEV, wd = wdAt(q); addSign(q / DS, out * (wd - 0.06), 2.5 + secY(q, wd), (out < 0 ? 3 : 4) + (amber ? 0.25 : 0), 2.6, 2.4, out); }
        signs.chev = s + w; s += GAP[n - 1];
      } while (s + w <= s1);
    }
    function brakeZone(z) {
      const n = z.grade, out = -z.dir, y = worse(z);
      const a0 = Math.max(z.kBrake - Math.round(WARN * z.vIn / DS), track.firstK), a1 = z.kTurn, lift = a0 < signs.end + 4 ? LIFT2 : 0;
      if (a1 - a0 > 24) for (let j = 0; j < n; j++) addFil(a0 + j * 5, a1, out, j, [0.15, 0.5, 1][n - 1], lift, z.i);
      chevrons(Math.max(z.sTurn, signs.chev + GAP[n - 1] - CHEV * (n - 1)), y ? z.sApex : z.sExit, n, out);
      if (y) {
        const s = Math.max(z.sApex, signs.chev + 10), s1 = y.sTurn - 6;
        if (s + CHEV * (y.grade - 1) < s1) chevrons(s, s1, y.grade, -y.dir, true);
      }
      signs.end = z.kApex;
    }
    function scanSigns() {
      const S = signs, N = track.zoneCount, top = track.lastK - 4;
      for (S.i = Math.max(S.i, N - 256); S.i < N; S.i++) {
        const z = track.zone(S.i);
        if (!z || z.kExit < track.firstK) continue;
        if (z.kExit > top || (S.i === N - 1 && track.zoneK < z.kApex + 170)) break;      // todavía no se sabe si atrás viene otra
        brakeZone(z);
      }
    }

    let sNow = 0;
    function updateWorld(k, s, dt) {
      sNow = s; scanTrack();
      scanSigns();
      for (const q of fils) { q.m.visible = q.s1 > s - 40 && q.s0 < s + 660; q.r.visible = U.uMir.value > 0.01; }
      archMir.visible = U.uMir.value > 0.01;
      const c0 = Math.floor((k - BEHIND) / CHUNK), c1 = Math.floor((k + AHEAD) / CHUNK);
      for (let c = c0; c <= c1; c++) {
        const C = chunks[mod(c, POOL)];
        if (C.c === c || c * CHUNK < track.firstK || (c + 1) * CHUNK > track.lastK) continue;
        buildChunk(C, c);
      }
      shadeChunks(s);
      const b0 = Math.floor((k - BEHIND) / BLK), b1 = Math.floor((k + AHEAD) / BLK);
      for (let b = b0; b <= b1; b++) {
        const i = mod(b, NB);
        if (blocks[i] !== b && b * BLK >= track.firstK && (b + 1) * BLK < track.lastK) buildBlock(i, b);
      }
      growTowers(dt, k);
      const a0 = Math.floor((k - BEHIND) / ARCH), a1 = Math.floor((k + AHEAD) / ARCH);
      for (let b = a0; b <= a1; b++) { const i = mod(b, NARCH); if (arches[i].b !== b) buildArchAt(i, b); }
      const fa = archMesh.geometry.attributes.iBrake;
      for (let i = 0; i < NARCH; i++) fa.array[i] = arches[i].b === null ? 0 : arcFade(arches[i].s - s);
      fa.needsUpdate = true;
    }

    // ---------- volante 3D + display ----------
    const DW = 640, DH = 400;
    const dcv = document.createElement('canvas'); dcv.width = DW; dcv.height = DH;
    const g2 = dcv.getContext('2d');
    const dtex = new THREE.CanvasTexture(dcv);
    dtex.colorSpace = THREE.SRGBColorSpace;
    dtex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const cockpit = new THREE.Group();            // plano del volante mirando al piloto
    const spinner = new THREE.Group();
    const steerMesh = new THREE.Mesh(new THREE.BufferGeometry(), wheelMat), steers = {};      // un volante por carrocería: ver setCabin
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.168, 0.105), new THREE.MeshBasicMaterial({ map: dtex, color: new THREE.Color(1, 1, 1).multiplyScalar(NG.PIX ? 0.80 : 0.5) }));      // emite como el menú: pasa por el bloom
    screen.material.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n gl_FragColor.a = -1.0;'); };
    screen.position.set(0, 0.0085, 0.0062);
    steerMesh.frustumCulled = screen.frustumCulled = false;
    spinner.add(steerMesh, screen);
    cockpit.add(spinner);
    const EYE = new THREE.Vector3(1.52 + AX_R, 0.865, 0);
    const HUB = new THREE.Vector3(2.06 + AX_R, 0.665, 0);
    cockpit.position.copy(HUB);
    {
      // z local -> hacia el ojo (algo menos inclinado), x local -> derecha del auto
      const z = new THREE.Vector3().subVectors(EYE, HUB); z.y *= 0.9; z.normalize();
      const x = new THREE.Vector3(0, 0, 1), y = new THREE.Vector3().crossVectors(z, x);
      cockpit.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    }
    const post = new THREE.Group(), SP = new THREE.Vector3();      // puesto de manejo: volante e instrumentos se corren juntos con el asiento (def.seat)
    post.add(cockpit); player.add(post);
    // instrumentos: un tablero por carrocería (createBoards). dash = los que van fijos al auto; los de la fórmula giran con el volante
    const boards = createBoards(THREE, addons.mergeGeometries, dtex.anisotropy, wheelMat, EYE, AX_R), dash = new THREE.Group();
    post.add(dash);
    let seatC = null, board = null, idle = 0;
    setCabin = (cb) => {
      seatC = cb; const z = cb.side * SEAT, on = cb.screen === 'wheel', st = pKit.def.seat || [0, 0];
      SP.set(st[0], st[1], 0); post.position.copy(SP);
      EYE.z = HUB.z = z; HUB.y = on ? 0.665 : 0.574;
      cockpit.position.copy(HUB);
      const n = new THREE.Vector3().subVectors(EYE, HUB); n.y *= 0.9; n.normalize();
      const x = new THREE.Vector3(0, 0, 1);
      cockpit.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(n, x), n));
      steerMesh.geometry = steers[cb.wheel] || (steers[cb.wheel] = buildSteering(THREE, addons.mergeGeometries, cb.wheel));
      if (board) board.root.removeFromParent();
      board = boards.get(cb); (board.wheel ? spinner : dash).add(board.root);
      screen.visible = on;
      wheelMat.uniforms.uCol.value.copy(board.line);
    };
    setCabin(pKit.def.cabin);

    const FONT = '"SF Pro Display","Helvetica Neue",Helvetica,Arial,sans-serif';
    const D = { gear: null, kmh: -1, led: 0, p: -1, pb: -1, msg: null, t: 1, dirty: true };
    const LEDS = 15;                            // tramos del cuentavueltas
    function text(s, x, y, px, wgt, col, al) { g2.font = wgt + ' ' + px + 'px ' + FONT; g2.fillStyle = col; g2.textAlign = al; g2.fillText(s, x, y); }
    function tri(x, y, up, col) { g2.fillStyle = col; g2.beginPath(); g2.moveTo(x - 11, y + (up ? 9 : -9)); g2.lineTo(x + 11, y + (up ? 9 : -9)); g2.lineTo(x, y + (up ? -10 : 10)); g2.fill(); }
    // Próxima frenada: flecha, velocidad de curva y barra de distancia que se achica hacia la flecha.
    // a = aparición (0..1), sev = cuánta velocidad hay que perder (0..1), px = largo de la barra ya redondeado
    const N = { a: 0, dir: 0, kmh: 0, dist: 0, sev: 0, on: false, key: '' };
    const S = { gear: 0, kmh: 0, v: 0, rpm: 0, led: 0, p: 0, pb: 0, msg: '', N };      // lo que leen los tableros
    const NEXT_D = 300;                                  // m que representa la barra llena
    const SEV = [[0, 194, 168, 255], [0.22, 255, 196, 84], [0.5, 255, 92, 66]];
    function sevCol(v) {
      let i = v < SEV[1][0] ? 0 : 1;
      const a = SEV[i], b = SEV[i + 1], t = clamp((v - a[0]) / (b[0] - a[0]), 0, 1);
      return 'rgb(' + [1, 2, 3].map((q) => Math.round(a[q] + (b[q] - a[q]) * t)).join(',') + ')';
    }
    function drawNext(e, pad) {
      const col = sevCol(N.sev), r = N.dir > 0, y0 = 246, y1 = 384, ym = (y0 + y1) / 2, X = (x) => (r ? DW - x : x);
      g2.globalAlpha = e;
      g2.fillStyle = '#081622'; g2.fillRect(pad, y0 - 8, DW - pad * 2, y1 - y0 + 16);
      g2.strokeStyle = col; g2.lineWidth = 25; g2.lineJoin = 'miter'; g2.lineCap = 'butt';
      for (let i = 0; i < 2; i++) {
        const x = 52 + i * 52;
        g2.beginPath(); g2.moveTo(X(x + 56), y0 + 8); g2.lineTo(X(x), ym); g2.lineTo(X(x + 56), y1 - 8); g2.stroke();
      }
      const bx = 196, bw = DW - bx - pad - 20;            // zona de número y barra
      text(String(N.kmh), X(bx + bw / 2), 336, 112, 600, col, 'center');
      const fill = N.px, h = 22, yb = 354;
      g2.fillStyle = '#16303f'; g2.fillRect(r ? DW - bx - bw : bx, yb, bw, h);
      g2.fillStyle = col; g2.fillRect(r ? DW - bx - fill : bx, yb, fill, h);
      g2.globalAlpha = 1;
    }
    // lo que muestra el tablero: la frenada más grave de los próximos 4 s, no la primera
    const NX = { dir: 0, kmh: 0, dist: 0, grade: 0 };
    function worst(x, v) {
      let z = x && x.dir && x.grade && track.nextZone ? track.nextZone(sNow) : null, best = z;
      while (z && (z = track.zone(z.i + 1)) && z.sBrake < sNow + 4 * Math.max(v, 20)) if (z.grade > best.grade) best = z;
      if (!best || best.sApex - sNow <= x.dist + 1) return x;
      NX.dir = best.dir; NX.kmh = best.vApex * 3.6; NX.dist = best.sApex - sNow; NX.grade = best.grade; return NX;
    }
    function stepNext(dt, d) {
      const x = worst(d.next, Math.abs(d.kmh || 0) / 3.6), want = !!(x && x.dir && x.dist >= 0), cur = Math.abs(d.kmh || 0);
      const same = want && x.dir === N.dir && Math.abs(x.kmh - N.kmh) < 30 && x.dist < N.dist + 40;
      if (want && (same || N.a < 0.02)) {
        const sev = x.grade ? [0.08, 0.26, 0.60][x.grade - 1] : clamp((cur - x.kmh) / Math.max(cur, 30), 0, 1);      // con grado: el mismo que dicen los filamentos y las flechas
        if (N.a < 0.02) { N.sev = sev; N.kmh = Math.round(x.kmh / 5) * 5; } else {
          N.sev += (sev - N.sev) * ease(dt, 0.35);
          if (Math.abs(x.kmh - N.kmh) > 4) N.kmh = Math.round(x.kmh / 5) * 5;
        }
        N.dir = x.dir > 0 ? 1 : -1; N.dist = x.dist; N.on = true;
      } else N.on = false;                               // se fue, o viene otra: primero se desvanece esta
      N.a = clamp(N.a + (N.on ? dt : -dt) / 0.30, 0, 1);
      N.px = Math.round(clamp(N.dist / NEXT_D, 0, 1) * (DW - 196 - 22 - 20) / 2) * 2;
      return N.a > 0 ? N.a.toFixed(2) + '|' + N.dir + '|' + N.kmh + '|' + N.px + '|' + Math.round(N.sev * 40) : '';
    }
    // --- display: mismo sistema gráfico que el menú. Placa oscura, filetes cian, rótulos chicos arriba de cada dato, números
    // de trazo fino y claros, naranja solo para lo que hay que atender y rojo solo para frenar fuerte o el corte ---
    // Los lugares son siempre los mismos: el ojo aprende dónde mirar. Lo que no aplica queda apagado, no se corre nada.
    const CYAN = LIGHT.formula.LIL, PALE = LIGHT.formula.WHT, ORG = LIGHT.formula.ORG, RED = LIGHT.formula.RED;
    const TAG = 4.5, X0 = 22, X1 = DW - 22, NB_ = 30;          // escala de los rótulos, márgenes, tramos de la barra de distancia
    const put = (s, x, y, k, col, o) => pixText(g2, s, x, y, k, col, Object.assign({ gap: 0.07 }, o));
    const tag = (s, x, y, col, align) => put(s, x, y, TAG, col || CYAN, { small: true, align });
    const alpha = (a) => { g2.globalAlpha = a; };
    const rule = (x, y, w, h, a) => { alpha(a); g2.fillStyle = CYAN; g2.fillRect(x, y, w, h); alpha(1); };
    // punta fina de una celda de trazo, del alto de los números
    function tip(x, y, k, right, col) {
      g2.fillStyle = col;
      for (let r = 0; r < 9; r++) { const d = 4 - Math.abs(4 - r); g2.fillRect(x + (right ? d : 4 - d) * k, y + r * k, k * 1.25, k * 0.95); }
    }
    function gearText() { return D.gear < 0 ? 'R' : D.gear === 0 ? 'N' : String(D.gear); }
    function drawPix() {
      alpha(1);
      g2.fillStyle = '#040405'; g2.fillRect(0, 0, DW, DH);
      // las vueltas van afuera, en la fila de luces del volante (createBoards)
      rule(X0, 262, X1 - X0, 3, 0.55); rule(206, 20, 3, 226, 0.28); rule(452, 20, 3, 226, 0.28);
      // velocidad | marcha, enorme y al medio | pasados y perdidos
      const gt = gearText(), gk = gt.length > 1 ? 14 : 16;
      put(gt, 331, 131 - gk * pixH() / 2, gk, PALE, { align: 'center' });
      put(String(D.kmh), 190, 131 - 3.2 * pixH(), 6.5, CYAN, { align: 'right' });
      const p = '+' + D.p, b = '-' + D.pb, sm = { small: true, align: 'right' };
      const k3 = Math.min(5, 104 / Math.max(pixW(p, sm), pixW(b, sm), pixW('+88', sm)));
      put(p, X1, 88, k3, CYAN, sm); put(b, X1, 140, k3, LIGHT.formula.DIM, sm);
      if (D.msg) {                                              // aviso: barra en negativo, como el foco del menú
        g2.fillStyle = CYAN; g2.fillRect(X0, 280, X1 - X0, 104);
        const k = pixFit(D.msg, X1 - X0 - 50, 76);
        put(D.msg, DW / 2 + 4, 332 - pixH() * k / 2, k, '#040405', { align: 'center' });
      } else {
        // próxima frenada: rótulo, velocidad y puntas del lado de la curva; barra que se vacía hacia ese lado
        const a = sstep(0, 1, N.a), r = N.dir > 0, col = N.sev < 0.14 ? CYAN : N.sev < 0.38 ? ORG : RED, k = 9, y = 278, bw = (X1 - X0) / NB_;
        if (a < 0.99) { alpha((1 - a) * 0.45); tag('NEXT',X0, y + 24); put('---', X1, y, k, CYAN, { align: 'right' }); }
        if (a > 0.01) {
          alpha(a); tag('NEXT',r ? X0 : X1, y + 24, CYAN, r ? 'left' : 'right');
          for (let i = 0; i < 2; i++) tip(r ? X1 - 5 * k - i * 5 * k : X0 + i * 5 * k, y, k, r, col);
          put(String(N.kmh), r ? X1 - 13.5 * k : X0 + 13.5 * k, y, k, N.sev < 0.38 ? PALE : RED, { align: r ? 'right' : 'left' });
        }
        const f = clamp(N.dist / NEXT_D, 0, 1) * NB_;
        g2.fillStyle = a > 0.01 ? col : CYAN;
        for (let i = 0; i < NB_; i++) {
          alpha(0.16 + 0.84 * a * Math.round(clamp(f - i, 0, 1) * 4) / 4);
          g2.fillRect(r && a > 0.01 ? X1 - (i + 1) * bw + bw * 0.34 : X0 + i * bw, 374, bw * 0.66, 12);
        }
      }
      alpha(1);
      dtex.needsUpdate = true;
    }
    function drawDisplay() {
      if (NG.PIX) { drawPix(); return; }                       // sin fuente.js: el display anterior
      g2.fillStyle = '#03070d'; g2.fillRect(0, 0, DW, DH);
      const pad = 22, step = (DW - pad * 2) / LEDS;
      for (let i = 0; i < LEDS; i++) {
        const on = i < D.led;
        g2.fillStyle = i < 5 ? (on ? '#27d977' : '#0a2016') : i < 10 ? (on ? '#ff3b30' : '#26100f') : (on ? '#4d86ff' : '#0e1830');
        g2.beginPath(); g2.arc(pad + step * (i + 0.5), 36, 14.5, 0, TAU); g2.fill();
      }
      g2.textBaseline = 'alphabetic';
      g2.strokeStyle = '#123646'; g2.lineWidth = 2;
      g2.beginPath(); g2.moveTo(pad, 72); g2.lineTo(DW - pad, 72); g2.stroke();
      const gs = D.gear < 0 ? 'R' : D.gear === 0 ? 'N' : String(D.gear);
      // el aviso de curva ocupa la mitad de abajo: marcha y números se corren para arriba de a poco (e: 0 -> 1)
      const e = sstep(0, 0.6, N.a), e2 = sstep(0.55, 1, N.a);      // primero se corre lo demás, después aparece
      const mix = (a, b) => a + (b - a) * e;
      text(gs, DW / 2, mix(300, 222), mix(286, 186) * (gs.length > 1 ? 0.62 : 1), 600, '#d9f6ff', 'center');
      text(String(D.kmh), 208, mix(218, 188), 96, 500, '#d9f6ff', 'right');
      if (e < 0.98) { g2.globalAlpha = 1 - e; text('km/h', 206, mix(262, 214), 32, 400, '#5b93a6', 'right'); g2.globalAlpha = 1; }
      text(String(D.p), 604, mix(176, 142), mix(66, 56), 500, '#8fe6ff', 'right'); tri(462, mix(153, 123), true, '#8fe6ff');
      text(String(D.pb), 604, mix(262, 212), mix(66, 56), 500, '#e0a878', 'right'); tri(462, mix(239, 193), false, '#e0a878');
      if (e2 > 0.02 && !D.msg) drawNext(e2, pad);
      if (D.msg) {
        g2.fillStyle = '#0b2a38'; g2.fillRect(pad, 324, DW - pad * 2, 58);
        let px = 40; g2.font = '500 ' + px + 'px ' + FONT;
        while (px > 20 && g2.measureText(D.msg).width > DW - pad * 2 - 24) { px -= 2; g2.font = '500 ' + px + 'px ' + FONT; }
        text(D.msg, DW / 2, 353 + px * 0.35, px, 500, '#d9f6ff', 'center');
      }
      dtex.needsUpdate = true;
    }
    function updateDisplay(dt, d) {
      D.t += dt;
      const raw = clamp(((d.rpm / (d.rpmMax || 1)) - 0.58) / 0.385, 0, 1) * LEDS;
      let led = D.led;                                   // histéresis: sin titileo en el borde de un LED
      if (raw >= led + 1) led = Math.floor(raw); else if (raw < led - 0.7) led = Math.ceil(raw);
      if (raw >= LEDS - 0.02) led = LEDS;
      const kmh = Math.round(Math.abs(d.kmh || 0)), msg = d.msg || '';
      const key = stepNext(dt, d);
      // instrumentos del tablero: agujas con algo de peso, como relojes de verdad
      S.rpm += (clamp((d.rpm || 0) / (d.rpmMax || 1), 0, 1.03) - S.rpm) * ease(dt, 0.045); S.v += (Math.abs(d.kmh || 0) - S.v) * ease(dt, 0.09);
      S.led = clamp((S.rpm - 0.58) / 0.385, 0, 1); S.gear = d.gear | 0; S.p = d.passed | 0; S.pb = d.passedBy | 0; S.msg = msg;
      S.kmh = kmh;
      board.upd(dt, S);
      if (!board.wheel) { D.dirty = true; return; }      // sin pantalla en el volante: nada que redibujar
      if (!D.dirty && D.gear === d.gear && D.kmh === kmh && (NG.PIX || D.led === led) && D.p === d.passed && D.pb === d.passedBy && D.msg === msg && N.key === key) return;
      if (D.t < (key || NG.PIX ? 1 / 32 : 1 / 15) && !D.dirty) return;     // con aviso, más seguido: la barra se mueve pareja
      D.t = 0; D.dirty = false; N.key = key;
      D.gear = d.gear; D.kmh = kmh; D.led = led; D.p = d.passed | 0; D.pb = d.passedBy | 0; D.msg = msg;
      drawDisplay();
    }

    // ---------- pose 3D de un auto ----------
    // Punto de la superficie bajo el auto (coordenadas de mundo, double) + terna girada por el desvío de rumbo.
    // kv y tau: curvatura vertical y torsión locales, para apoyar cada rueda y doblar el charco de luz.
    const mkPose = () => ({ x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 1, kv: 0, tau: 0, kl: 0, rel: 0, kap: 0, X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) });
    const pP = mkPose(), pR = mkPose(), smp = { x: 0, z: 0, th: 0, kap: 0 };
    // La sección cóncava suma altura y rolido: r y u giran alrededor de la tangente. kl = curvatura a lo ancho. roll: rolido ya suavizado (jugador)
    function pose(s, d, psi, o, roll) {
      const f = track.frame(s, F0), g = track.frame(s + 2, F1);
      track.sample(s, smp);
      let rel = psi - smp.th; rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      const c = Math.cos(rel), n = Math.sin(rel);
      o.kv = ((g.tx - f.tx) * f.ux + (g.ty - f.ty) * f.uy + (g.tz - f.tz) * f.uz) / 2;
      o.tau = ((g.rx - f.rx) * f.ux + (g.ry - f.ry) * f.uy + (g.rz - f.rz) * f.uz) / 2;
      // con torsión, la superficie fuera del eje sube o baja hacia adelante (hasta ~4 grados): tangente real en (s, d)
      const bw = bowlAt(s), h = bw ? secY(s, d) : 0;
      const b = (o.tau * d + (secY(s + 2, d) - h) / 2) / clamp(1 - d * smp.kap, 0.4, 2), l = 1 / Math.sqrt(1 + b * b);
      const tx = (f.tx + f.ux * b) * l, ty = (f.ty + f.uy * b) * l, tz = (f.tz + f.uz * b) * l;
      const nx = (f.ux - f.tx * b) * l, ny = (f.uy - f.ty * b) * l, nz = (f.uz - f.tz * b) * l;
      const ph = roll === undefined ? (bw ? Math.atan(secS(s, d)) : 0) : roll, C = Math.cos(ph), S = Math.sin(ph);
      const rx = f.rx * C + nx * S, ry = f.ry * C + ny * S, rz = f.rz * C + nz * S;
      if (bw) { const hw = hwAt(s); o.kl = 2 * bw / (hw * hw) * C * C * C * (1 - sstep(hw, hw + 2.5, Math.abs(d))); } else o.kl = 0;
      o.x = f.px + f.rx * d + f.ux * h; o.y = f.py + f.ry * d + f.uy * h; o.z = f.pz + f.rz * d + f.uz * h;
      o.X.set(tx * c + rx * n, ty * c + ry * n, tz * c + rz * n);
      o.Y.set(nx * C - f.rx * S, ny * C - f.ry * S, nz * C - f.rz * S);
      o.Z.set(rx * c - tx * n, ry * c - ty * n, rz * c - tz * n);
      o.rx = rx; o.ry = ry; o.rz = rz; o.rel = rel; o.kap = smp.kap;
      return o;
    }
    // punto de la superficie en (s, d), subido h por su normal; cU = esa normal. Para las cámaras de afuera
    const cU = new THREE.Vector3();
    function above(s, d, h, out) {
      const c = track.frame(s, F1), y = secY(s, d), p = Math.atan(secS(s, d)), C = Math.cos(p), S = Math.sin(p);
      cU.set(c.ux * C - c.rx * S, c.uy * C - c.ry * S, c.uz * C - c.rz * S);
      return out.set(c.px + c.rx * d + c.ux * y + cU.x * h - ox, c.py + c.ry * d + c.uy * y + cU.y * h - oy, c.pz + c.rz * d + c.uz * y + cU.z * h - oz);
    }
    let pRoll = 0;
    const LIFT = 0.5 * 1.8 * 1.8, LIFTW = 0.5 * 0.8 * 0.8;      // la carrocería apoya en los ejes y en las ruedas, no en el centro

    // ---------- estado por cuadro ----------
    const spinP = new Float64Array(2);                    // ángulo delantero / trasero del jugador
    const spinT = new Float64Array(MAXC), brk = new Float32Array(MAXC), wasOn = new Uint8Array(MAXC), gens = new Float64Array(MAXC);
    let pBrake = 0, ax = 0, ay = 0, look = 0, gaze = 0, chaseYaw = 0, lastCam = '', tint = false;
    // cámara de menú: órbita lenta; al arrancar, su última pose (en ejes del auto) se funde con la cámara de manejo
    const ORBIT = 30, BLEND = 0.75, MENU_X = 0.69, mPos = new THREE.Vector3(), mQuat = new THREE.Quaternion(), iQ = new THREE.Quaternion();
    const dive = new THREE.Vector3(); let inside = true;
    let orbit = 0.62, blend = 1, mFov = 42, heavy = 0;
    // cabeza del piloto (filtro casco): cada eje es un resorte con amortiguamiento crítico, así acompaña y nunca rebota
    const head = { pitch: [0, 0], roll: [0, 0], yaw: [0, 0], x: [0, 0], y: [0, 0], z: [0, 0] };
    let gLoad = 0, tunnel = 0, fast = 0;
    // sacudón de transmisión (car.state.shunt, m/s², 3-6 Hz): chasis y cabeza lo siguen con resortes rápidos aparte, porque
    // los de la inercia lenta se lo comen. A 4,5 Hz: chasis ~20 ms de retraso, cabeza ~35 ms
    const shBody = [0, 0], shHead = [0, 0];
    function spring(q, want, dt, w) {            // solución exacta: estable con cualquier dt
      const e = q[0] - want, k = Math.exp(-w * dt), b = q[1] + w * e;
      q[0] = want + (e + b * dt) * k; q[1] = (q[1] - w * b * dt) * k;
      return q[0];
    }
    const soft = (v, m) => m * Math.tanh(v / m);              // tope suave: se acerca al límite sin golpearlo
    // suelo (car.state.bump en m/s², bumpPitch y bumpRoll en rad/s², kerb 0..1): ver el cálculo en R.frame
    const bBody = { hi: [0, 0], lo: [0, 0], pitch: [0, 0], roll: [0, 0] }, bHead = { y: [0, 0] }, pull = [0, 0];
    let axS = 0;                                              // aceleración muy suavizada: lo que ya "se acostumbró"
    // Choque: el auto cambia de velocidad de golpe y la cabeza sigue con la que traía, así que en ejes del auto sale despedida al
    // revés (golpe que frena -> adelante; golpe desde la izquierda, que empuja a la derecha -> a la izquierda). La devuelve un
    // cuello con rebote: pico a ~0,07 s, un vaivén y quieta a los ~0,5 s. Vale con cualquier filtro; escala con fx.head.
    const crash = { x: 0, xV: 0, z: 0, zV: 0, yaw: 0, yawV: 0 }, NECK = 15, NZ = 0.45;
    function stepCrash(dt, h) {
      if (h && (h.x || h.y || h.yaw)) {
        const m = Math.hypot(h.x || 0, h.y || 0), k = m > 1e-6 ? soft(m, 17) / m * 0.25 * Math.pow(Math.min(m / 10, 1), 0.25) * fx.head : 0;      // m/s del auto -> m/s de la cabeza: un roce apenas, un palo violento, con tope
        crash.xV = clamp(crash.xV - (h.x || 0) * k, -3.6, 3.6); crash.zV = clamp(crash.zV - (h.y || 0) * k, -3.2, 3.2);
        crash.yawV = clamp(crash.yawV - soft(h.yaw || 0, 3) * 0.55 * fx.head, -2, 2);
      }
      const n = Math.max(1, Math.ceil(dt / 0.004)), e = dt / n;
      for (let i = 0; i < n; i++) for (const q of ['x', 'z', 'yaw']) {
        crash[q + 'V'] -= (NECK * NECK * crash[q] + 2 * NZ * NECK * crash[q + 'V']) * e; crash[q] += crash[q + 'V'] * e;
      }
      crash.x = clamp(crash.x, -0.12, 0.12); crash.z = clamp(crash.z, -0.10, 0.10);
    }
    function moveHead(dt, on, tun, st, gN) {    // on = se mueve la cabeza (casco y retro); tun = visión de túnel (solo casco)
      // inercia lenta: frenando cabecea adelante, a fondo atrás. Las curvas de respuesta están pensadas para 6 g de frenada y
      // 5,5 g de costado: ahí llegan a ~80 % del tope, así entre 3 y 6 g la cabeza todavía se sigue moviendo
      const h = on ? fx.head : 0, a = ax, l = ay, n = clamp(gN - 9.81, -15, 80);
      spring(head.pitch, h * soft(a * 0.0016, a < 0 ? 0.085 : 0.036), dt, 7);
      spring(head.x, h * soft(-a * 0.0010, a < 0 ? 0.054 : 0.024), dt, 7);
      spring(head.roll, h * soft(l * 0.0015, 0.072), dt, 6.5);                   // se inclina hacia adentro de la curva
      spring(head.yaw, (on ? fx.look : 0) * soft((st.r || 0) * 0.050 + (st.steer || 0) * 0.14, 0.085), dt, 5);    // mira hacia el vértice
      spring(head.y, h * soft(-n * 0.0008, n > 0 ? 0.045 : 0.010), dt, 7);       // compresión
      spring(head.z, h * soft(-l * 0.0009, 0.044), dt, 6.5);                     // el cuerpo se va hacia afuera
      // piso: a la cabeza solo le llegan los pianos (las juntas del asfalto se sienten en el volante, no en la vista)
      spring(bHead.y, h * fx.bump * clamp(st.bump || 0, -15, 15) * (st.kerb || 0), dt, 45);
      // carga sostenida -> visión de túnel
      const g = Math.hypot(Math.max(0, gN - 9.81), 0.62 * l, 0.40 * a) / 9.81;
      gLoad += (g - gLoad) * ease(dt, g > gLoad ? 0.75 : 0.55);
      tunnel += ((tun ? fx.tunnel * sstep(fx.tunnelG0, fx.tunnelG1, gLoad) : 0) - tunnel) * ease(dt, 0.35);
    }
    const _v = new THREE.Vector3(), _cq = new THREE.Quaternion(), _bm = new THREE.Matrix4(), cT = new THREE.Color(), target = new THREE.Color();
    const wX = new THREE.Vector3(), wZ = new THREE.Vector3();

    // rueda en (lx, lz) local de la pose c, con giro de dirección st
    function wheel(n, c, lx, lz, w, r, st, col, ang, omega, rim) {
      const cs = Math.cos(st), sn = Math.sin(st), h = r + 0.5 * c.kv * lx * lx + c.tau * lx * lz + 0.5 * c.kl * lz * lz, q = r / 0.36;
      wX.copy(c.X).multiplyScalar(cs).addScaledVector(c.Z, sn); wZ.copy(c.Z).multiplyScalar(cs).addScaledVector(c.X, -sn);
      setM(wheels, n, c.x + c.X.x * lx + c.Z.x * lz + c.Y.x * h, c.y + c.X.y * lx + c.Z.y * lz + c.Y.y * h, c.z + c.X.z * lx + c.Z.z * lz + c.Y.z * h, wX, c.Y, wZ, q, q, w);
      const A = wheels.geometry.attributes;
      A.iCol.setXYZ(n, col.r, col.g, col.b);
      A.iSpin.setXYZ(n, ang, Math.abs(omega) * EXPO / TAU, rim || 0);
    }
    const wC = new THREE.Color();
    function carWheels(n, c, K, st, col, af, ar, wf, wr) {
      const w = K.def;
      if (w.clase === 'lmp') col = wC.copy(col).multiplyScalar(0.80);      // apenas más apagadas que los filos de la carrocería
      wheel(n, c, K.xf, -w.zf, w.wf, w.rf, st, col, af, wf, -w.rimF);      // negativo = lado izquierdo
      wheel(n + 1, c, K.xf, w.zf, w.wf, w.rf, st, col, af, wf, w.rimF);
      wheel(n + 2, c, K.xr, -w.zr, w.wr, w.rr, 0, col, ar, wr, -w.rimR);
      wheel(n + 3, c, K.xr, w.zr, w.wr, w.rr, 0, col, ar, wr, w.rimR);
    }
    function pool(n, c, col, l, b) {
      const A = pools.geometry.attributes;
      setM(pools, n, c.x, c.y, c.z, c.X, c.Y, c.Z, 1, 1, 1);
      A.iCol.setXYZ(n, col.r * l, col.g * l, col.b * l); A.iBrake.setX(n, b); A.iBend.setXYZ(n, c.kv, c.tau, c.kl);
    }

    const menu3d = createMenu(THREE, renderer, scene), intro = createIntro(THREE, renderer, scene);
    // Trabajo pesado de a una pieza por cuadro: carrocerías, tableros y volantes que falten. false = no queda nada
    function prebuild() {
      const d = DEFS.find((q) => !kits[q.id] || !kits[q.id].rivals || !steers[q.cabin.wheel] || !boards.has(q.cabin));
      if (!d) return false;
      if (!kits[d.id] || !kits[d.id].rivals) rivalKit(d); else if (!boards.has(d.cabin)) boards.get(d.cabin); else steers[d.cabin.wheel] = buildSteering(THREE, addons.mergeGeometries, d.cabin.wheel);
      return true;
    }
    const nameM4 = new THREE.Matrix4();
    const R = { renderer, scene, camera, composer, bloom, options: O };

    R.resize = function () {
      const w = canvas.clientWidth || globalThis.innerWidth, h = canvas.clientHeight || globalThis.innerHeight;
      if (!w || !h) return;
      const pr = Math.min(globalThis.devicePixelRatio || 1, O.maxPixelRatio, Math.sqrt(O.maxPixels / (w * h)));
      renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
      composer.setPixelRatio(pr); composer.setSize(w, h);
      U.uPR.value = pr;
      camera.aspect = w / h; camera.updateProjectionMatrix();
    };

    // aplica cambios hechos en R.options (bloom, exposición, pixelRatio, estelas, estrellas; gaze se lee en vivo).
    // Las distancias (ahead, behind, fog) son fijas al crear.
    R.apply = function () {
      bloom.strength = O.bloomStrength; bloom.radius = O.bloomRadius; bloom.threshold = O.bloomThreshold;
      bloom.enabled = O.bloomStrength > 0;
      renderer.toneMappingExposure = O.exposure; U.uTrail.value = O.trails; U.uStars.value = O.stars;
      R.resize();
    };

    const NADA = {}, ord = [];
    R.frame = function (dt, f) {
      { // perillas de escena del filtro: se acomodan en un cuarto de segundo, así cambiar de filtro andando no pega un salto
        const z = (LENTES[f.filter] || LENTES.limpio).scene || NADA, k = started ? ease(dt, 0.12) : 1;
        for (const [u, v] of [[U.uWet, z.wet], [U.uOsc, z.osc], [U.uFino, z.fino], [U.uMir, z.mir], [U.uLaca, z.laca]]) { u.value += ((v || 0) - u.value) * k; if (!v && u.value < 0.004) u.value = 0; }
        U.uStars.value = O.stars * (z.stars === undefined ? 1 : z.stars);
      }
      dt = clamp(dt || 0, 0, 0.1);
      // calibrar desde el menú: la vidriera sigue de fondo
      const st = f.car, cam = f.menu && f.menu.screen === 'calib' && lastCam === 'menu' ? 'menu' : f.cam || 'cockpit', s = f.proj.s, d = f.proj.d;
      const roll = Math.atan(secS(s, d));                        // trepado a la pared del caño: el auto y la cabeza ruedan con ella, sin temblar
      pRoll = started && Math.abs(roll - pRoll) < 0.4 ? pRoll + (roll - pRoll) * ease(dt, 0.06) : roll;
      const P = pose(s, d, st.psi, pP, pRoll);
      if (!started || Math.abs(P.x - ox) > REBASE || Math.abs(P.y - oy) > REBASE || Math.abs(P.z - oz) > REBASE) rebase(P.x, P.y, P.z);
      updateWorld(Math.floor(s / DS), s, dt);
      started = true;
      U.uS.value = s; U.uUp.value.copy(P.Y); U.uSide.value.copy(P.Z);

      // color de sector: el horizonte acompaña muy de a poco
      sector(s, target);
      target.multiplyScalar(Math.min(1, 0.26 / (0.2126 * target.r + 0.7152 * target.g + 0.0722 * target.b)));      // cielo y niebla: más bajo que las líneas
      if (!tint) { U.uGlow.value.copy(target); tint = true; } else U.uGlow.value.lerp(target, ease(dt, 4));

      U.uBlurXZ.value.set(Math.abs(P.X.x * st.vx + P.Z.x * st.vy) * EXPO, Math.abs(P.X.z * st.vx + P.Z.z * st.vy) * EXPO);
      U.uBlurS.value = st.speed * EXPO;

      // --- jugador ---
      const e1 = ease(dt, 0.11);
      // la oscilación de transmisión va aparte: ni la inercia lenta ni el brillo de la estela tienen que latir con ella
      const sh = st.shunt || 0, axs = (st.ax || 0) - sh, kick = clamp(sh * fx.shunt, -6, 6);
      ax += (clamp(axs, -70, 60) - ax) * e1; ay += (clamp(st.ay || 0, -70, 70) - ay) * e1;
      const nod = spring(shBody, kick, dt, 90);             // el chasis cabecea ~0,15° con un enganche brusco
      // suelo: la carrocería trabaja sobre las ruedas (que siguen apoyadas)
      // En el asfalto normal pasa solo lo lento (ondulaciones): hay 14-20 juntas por segundo y verlas todas marea.
      const bz = fx.bump * clamp(st.bump || 0, -15, 15), kb = clamp(st.kerb || 0, 0, 1);
      spring(bBody.hi, bz * kb, dt, 90); spring(bBody.lo, bz, dt, 8);
      const bp = soft(spring(bBody.pitch, fx.bump * clamp(st.bumpPitch || 0, -30, 30), dt, 8) * 0.0012, 0.006);
      const br = soft(spring(bBody.roll, fx.bump * clamp(st.bumpRoll || 0, -30, 30), dt, 8) * 0.0012, 0.006);
      axS += (clamp(axs, -60, 30) - axS) * ease(dt, 1.2);
      const lift = LIFT * P.kv + LIFTW * P.kl + nod * 0.0013 + soft(bBody.hi[0] * 0.0012 + bBody.lo[0] * 0.0010, 0.010);
      player.position.set(P.x - ox + P.Y.x * lift, P.y - oy + P.Y.y * lift, P.z - oz + P.Y.z * lift);
      player.quaternion.setFromRotationMatrix(_bm.makeBasis(P.X, P.Y, P.Z)).multiply(_q.setFromEuler(_e.set(-ay * 0.00015 + br, 0, ax * 0.00015 + nod * 0.0016 + bp, 'YZX')));
      const menu = cam === 'menu', seat = cam === 'cockpit';
      if (lastCam === 'menu' && !menu) blend = 0;                 // mPos y mQuat quedaron del último cuadro del menú
      blend = menu ? 1 : Math.min(1, blend + dt / BLEND);
      // bajada del menú a la butaca: sube, pasa por encima y entra desde arriba y un poco atrás del piloto, venga de donde venga.
      // Así nunca cruza la carrocería; el habitáculo aparece recién cuando la cámara toca el techo
      if (seat && blend < 1) {
        const g = blend * blend * blend * (blend * (blend * 6 - 15) + 10), k = 1 - g, a = k * k * k, b = 3 * k * k * g, c = 3 * k * g * g, e = g * g * g, ex = EYE.x + SP.x, ey = EYE.y + SP.y, ez = EYE.z;
        dive.set(a * mPos.x + b * mPos.x * 0.6 + c * (ex - 0.45) + e * ex, a * mPos.y + b * (mPos.y + 1.7) + c * (ey + 1.35) + e * ey, a * mPos.z + b * mPos.z * 0.6 + (c + e) * ez);
        inside = g > 0.5 && dive.y < 1.13;
      } else inside = true;
      const cock = seat && inside;
      U.uShow.value = menu ? 1 : Math.max(0, 1 - blend * 1.5);
      setBody(f.body);
      // en el menú se van armando de a una las que faltan, así cambiar de modelo andando no traba
      if ((menu || f.menu) && !intro.I.on && ++idle > 20) { idle = 0; prebuild(); }
      dash.visible = cock;
      pMir[0].visible = pMir[1].visible = !cock && cam !== 'tcam' && U.uMir.value > 0.01;
      pTop.visible = !cock; cockpit.visible = cock; pInner.visible = pShell.visible = cock && !!pKit.geo.inner;
      pMat.uniforms.uAcc.value = cock ? 0.55 : cam === 'tcam' && pKit.def.clase === 'lmp' ? 0.75 : 1.55;     // de cerca, las líneas propias más tenues
      spinner.rotation.z = -(f.wheelRad || 0);
      pBrake += ((st.brake > 0.04 ? 1 : 0) - pBrake) * ease(dt, 0.05);
      pMat.uniforms.uBrake.value = pBrake;
      const wF = (st.vx / WR) * (1 - (st.lockF || 0)), wR = (st.vx / WR) * (1 + 0.5 * (st.spinR || 0));
      spinP[0] = (spinP[0] + wF * dt) % TAU; spinP[1] = (spinP[1] + wR * dt) % TAU;
      carWheels(0, P, pKit, st.steer || 0, P_COL, spinP[0], spinP[1], wF, wR);
      pool(0, P, P_COL, 0.55, pBrake);
      drive(trails[0], dt, clamp(axs, -40, 20), clamp(st.throttle || 0, 0, 1));
      trail(0, 0, P, st.speed, P_COL);

      // --- rivales ---
      const cars = f.cars || [], nC = Math.min(cars.length, MAXC);
      const hA = halos.geometry.attributes, eb = ease(dt, 0.06);
      let n = 0;
      for (let i = nC; i < MAXC; i++) if (wasOn[i]) { wasOn[i] = 0; trails[i + 1].n = 0; }      // menos autos que antes (o ninguno): al volver, sin estela vieja
      for (let i = 0; i < grid.length; i++) grid[i].n = grid[i].nm = 0;
      // con piso espejado, de cerca a lejos: así los primeros de cada carrocería son los que se reflejan (hasta MIR m; más lejos no se nota)
      const MIR = 150, esp = U.uMir.value > 0.01; ord.length = nC; for (let i = 0; i < nC; i++) ord[i] = i;
      if (esp) ord.sort((a, b) => Math.abs(cars[a].s - s) - Math.abs(cars[b].s - s));
      for (let j = 0; j < nC; j++) {
        const i = ord[j], c = cars[i];
        if (!c.active) { wasOn[i] = 0; trails[i + 1].n = 0; continue; }
        const gen = c.gen || 0;                            // reapareció: sin estela ni freno heredados
        if (gens[i] !== gen) { gens[i] = gen; wasOn[i] = 0; trails[i + 1].n = 0; }
        const b = c.braking ? 1 : 0;
        brk[i] = wasOn[i] ? brk[i] + (b - brk[i]) * eb : b; wasOn[i] = 1;
        cT.setHex(c.color);
        cT.multiplyScalar(Math.max(1, 0.25 / (0.2126 * cT.r + 0.7152 * cT.g + 0.0722 * cT.b)));      // piso de luz: ninguno se hunde en el fondo
        const gy = 0.2126 * cT.r + 0.7152 * cT.g + 0.0722 * cT.b, ds = 0.26 * sstep(0.10, 0.22, cT.g / Math.max(cT.r, 1e-3));      // el filtro calienta los ámbar: se apagan un poco. El rojo queda entero
        cT.setRGB(cT.r + (gy - cT.r) * ds, cT.g + (gy - cT.g) * ds, cT.b + (gy - cT.b) * ds);
        const K = grid.length > 1 ? grid[Math.floor(hash((c.id || 0) * 31 + 7, gen) * grid.length)] : grid[0];      // fija mientras no reaparezca
        c.body = K.def.id;                                 // para el audio: cada carrocería suena distinto
        const om = c.v / WR, q = pose(c.s, c.d, c.psi, pR), up = LIFT * q.kv + LIFTW * q.kl, tx = AX_R + K.def.tail[0], ty = up + K.def.tail[1];
        spinT[i] = (spinT[i] + om * dt) % TAU;
        const rA = K.rivals.geometry.attributes, m = K.n++; if (esp && Math.abs(c.s - s) < MIR) K.nm = K.n;
        setM(K.rivals, m, q.x + q.Y.x * up, q.y + q.Y.y * up, q.z + q.Y.z * up, q.X, q.Y, q.Z, 1, 1, 1);
        rA.iCol.setXYZ(m, cT.r, cT.g, cT.b); rA.iBrake.setX(m, brk[i]);
        setM(halos, n, q.x + q.X.x * tx + q.Y.x * ty, q.y + q.X.y * tx + q.Y.y * ty, q.z + q.X.z * tx + q.Y.z * ty, q.X, q.Y, q.Z, 1, 1, K.def.tail[2]);
        hA.iCol.setXYZ(n, cT.r, cT.g, cT.b); hA.iBrake.setX(n, K.def.clase === 'lmp' ? brk[i] * 0.95 - 0.20 : brk[i]);      // los LMP: las luces solas, casi sin bola de luz
        pool(n + 1, q, cT, 1, brk[i]);
        carWheels((n + 1) * 4, q, K, c.steer || 0, cT, spinT[i], spinT[i], om, om);
        driveRival(trails[i + 1], dt, c.v);
        trail(n + 1, i + 1, q, c.v, cT);
        n++;
      }
      for (let i = 0; i < grid.length; i++) {
        const I = grid[i].rivals, a = I.geometry.attributes;
        I.count = grid[i].n; I.visible = I.count > 0;
        grid[i].mir.count = grid[i].nm; grid[i].mir.visible = grid[i].nm > 0;
        I.instanceMatrix.needsUpdate = a.iCol.needsUpdate = a.iBrake.needsUpdate = true;
      }
      halos.count = n; pools.count = n + 1; wheels.count = (n + 1) * 4;
      tGeo.setDrawRange(0, (n + 1) * TN * 6);
      tPos.needsUpdate = tCol.needsUpdate = tPush.needsUpdate = true;
      const pA = pools.geometry.attributes, wA = wheels.geometry.attributes;
      halos.instanceMatrix.needsUpdate = pools.instanceMatrix.needsUpdate = wheels.instanceMatrix.needsUpdate = true;
      hA.iCol.needsUpdate = hA.iBrake.needsUpdate = true;
      pA.iCol.needsUpdate = pA.iBrake.needsUpdate = pA.iBend.needsUpdate = wA.iCol.needsUpdate = wA.iSpin.needsUpdate = true;

      // una pasada cada 440 m o más: a fondo, menos de una cada tres segundos
      U.uRun.value = mod(s / 440, 1);
      if (cock && f.display) {
        updateDisplay(dt, f.display);
        player.updateMatrixWorld();
        for (let i = 0; i < 2; i++) cabinU.uIP.value[i].copy(board.lamp[i]).applyMatrix4(board.wheel ? cockpit.matrixWorld : post.matrixWorld);
        const l = 0.50 + 0.35 * S.led; cabinU.uIC.value.set(board.tint.r * l, board.tint.g * l, board.tint.b * l);
      }

      // --- cámara (solidaria a la terna del auto: su "arriba" es la normal de la pista) ---
      const fov = menu ? 42 : f.fov || 60, near = cam === 'chase' || menu ? 0.4 : 0.15;
      lens.set(f.filter || 'limpio');
      const casco = lens.id === 'casco' && !menu, neck = !!lens.opt.neck && !menu, inset = !!lens.opt.inset, on3 = f.speedFx !== false && !menu;
      const vu = clamp((st.speed * 3.6 - fx.v0) / (fx.v1 - fx.v0), 0, 1);
      fast += ((on3 ? fx.over * (1 - Math.pow(1 - vu, 1.6)) * sstep(0, 0.35, vu) : 0) - fast) * ease(dt, 0.45);
      if (fast < 1e-4) fast = 0;
      // la lente agranda el centro: se abre el campo lo mismo, para que el volante y la pista queden del mismo tamaño
      lens.live = menu ? 0 : sstep(0.35, 1, blend) * (1 - menu3d.amount) * (intro.I.on ? 0 : 1);
      const wide = (1 + lens.barrel() * 0.25 * (camera.aspect * camera.aspect + 1)) * (1 + ((lens.opt.zoom || 1) - 1) * lens.live);
      // tirón: acelerando fuerte el campo se abre un poco, frenando se cierra; pega al empezar y afloja si se mantiene
      const tug = 0.4 * ax + 0.6 * (ax - axS);
      spring(pull, on3 ? 2.2 * fx.pull * soft(tug / (tug > 0 ? 12 : 40), 1) : 0, dt, 8);
      if (menu) mFov = 2 * Math.atan(Math.tan((21 - 2.2 * heavy) * Math.PI / 180) * Math.max(1, 1.72 / camera.aspect)) * 180 / Math.PI;      // 42 grados; algo más en pantallas angostas (16:10: 45)
      const go = menu ? 0 : blend * blend * blend * (blend * (blend * 6 - 15) + 10);        // 0 = pose del menú, 1 = manejo
      const vfov = 2 * Math.atan(Math.tan((mFov + (fov + fx.fov * fast + pull[0] - mFov) * go) * Math.PI / 360) * wide) * 180 / Math.PI;
      if (Math.abs(camera.fov - vfov) > 1e-4 || camera.near !== near) { camera.fov = vfov; camera.near = near; camera.updateProjectionMatrix(); }
      // menú: la lista ocupa la izquierda, así que el auto va centrado en el resto (69 % del ancho). Se corre la proyección, no
      // la cámara, y vuelve al centro junto con la transición de arranque. La lente agranda el centro: se descuenta
      let shift = 0;                                             // corrimiento en medios altos de pantalla
      if (go < 1) {
        const A = camera.aspect, off = MENU_X - 0.5, k = (1 + lens.barrel() * off * off * A * A) / wide;
        camera.setViewOffset(A, 1, -off * k * (1 - go) * A, 0, A, 1); shift = 2 * off * k * (1 - go) * A;
      } else if (camera.view && camera.view.enabled) camera.clearViewOffset();
      moveHead(dt, neck, casco, st, 9.81 + P.kv * st.vx * st.vx);
      stepCrash(dt, menu ? null : f.hit);
      bloom.strength = O.bloomStrength * (1 + fx.speedBloom * fast) * (lens.opt.bloom || 1);
      const slip = st.speed > 4 ? Math.atan2(st.vy, Math.max(Math.abs(st.vx), 4)) : 0;
      look += (clamp(slip * 0.35 + (st.r || 0) * 0.05, -0.12, 0.12) - look) * ease(dt, 0.18);
      // mirada: ángulo hacia el punto de la pista 30 m adelante, sobre o bajo el plano del auto
      above(s + 30, d, 0, _v);
      const rise = ((_v.x + ox - P.x) * P.Y.x + (_v.y + oy - P.y) * P.Y.y + (_v.z + oz - P.z) * P.Y.z) / 30;
      gaze += (clamp(rise * O.gaze, -0.06, 0.13) - gaze) * ease(dt, 0.30);
      if (menu) {
        // elipse de ~9 m alrededor del auto, siguiendo la cinta y sin llegar a las paredes. Sobre el asfalto pasa por encima
        // del alto de los rivales (1,2 m); en el escape, donde no anda nadie, baja
        // después de la entrada se descubre siempre de tres cuartos adelante, sin la línea blanca del borde contra la cámara
        orbit = intro.I.solid ? -0.42 : (orbit + dt * TAU / ORBIT) % TAU;
        const hw = hwAt(s), dc = clamp(d + Math.sin(orbit) * 9.3 + clamp(-d, -4, 4) * 0.4, -hw - RUN + 1.5, hw + RUN - 1.5);
        // los Grupo C se miran de más abajo y más cerca: imponen
        heavy += ((pKit.def.clase === 'lmp' ? 1 : 0) - heavy) * (lastCam === cam ? ease(dt, 0.4) : 1);
        const h = 1.28 - 0.46 * heavy + 0.12 * Math.sin(orbit * 2 + 0.6) + (0.52 + 0.40 * heavy) * (1 - sstep(hw + 0.6, hw + 2.4, Math.abs(dc)));
        above(Math.max(2, s + Math.cos(orbit) * 8.6 / clamp(1 - dc * P.kap, 0.5, 1.8)), dc, h, camera.position);
        camera.up.copy(P.Y);
        camera.lookAt(_v.copy(player.position).addScaledVector(P.Y, 0.52).addScaledVector(P.X, 0.1));
        iQ.copy(player.quaternion).invert();
        mPos.copy(camera.position).sub(player.position).applyQuaternion(iQ); mQuat.copy(iQ).multiply(camera.quaternion);
      } else if (cam === 'chase') {
        // sigue al auto por la cinta: se para en (s - atrás, d) a 2 m de la superficie, con un retraso mínimo de rumbo
        const want = P.rel + slip * 0.5;
        if (lastCam !== cam) chaseYaw = want;
        let dy = want - chaseYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        chaseYaw += dy * ease(dt, 0.16);
        const back = 6.3 + ax * 0.008;
        const sc = s - Math.cos(chaseYaw) * back / clamp(1 - d * P.kap, 0.45, 1.8), wc = wdAt(sc) - 0.8, dc = clamp(d - Math.sin(chaseYaw) * back, -wc, wc);
        above(sc, dc, 2, camera.position);
        camera.up.copy(cU).add(P.Y).normalize();
        const h = 0.72 + gaze * 8;
        _v.set(P.x - ox + P.X.x * 5 + P.Y.x * h, P.y - oy + P.X.y * 5 + P.Y.y * h, P.z - oz + P.X.z * 5 + P.Y.z * h);
        camera.lookAt(_v);
      } else {
        let pitch;
        if (seat) {
          // la cabeza cede apenas unos cm con las fuerzas
          _v.set(EYE.x + SP.x - ax * 0.00018, EYE.y + SP.y, EYE.z - ay * 0.00018);
          pitch = -Math.max(0.075, 0.475 - fov * Math.PI / 360);   // con fov chico baja la vista para no perder el display
        } else { _v.set(AX_R + pKit.def.tcam[0], pKit.def.tcam[1], 0); pitch = -0.10; }
        const hd = seat ? 1 : 0;                                  // la cabeza solo en el cockpit
        // cabezazo del sacudón (casco y retro): se suma al del chasis, un poco después
        const jolt = spring(shHead, neck ? kick * fx.head : 0, dt, 50);
        const hp = head.pitch[0] + soft(jolt * 0.0056, 0.024) + soft(bHead.y[0] * 0.0014, 0.006), hr = head.roll[0];
        _v.x += hd * (head.x[0] - soft(jolt * 0.0050, 0.020)); _v.y += hd * (head.y[0] + soft(bHead.y[0] * 0.0008, 0.006)); _v.z += hd * head.z[0];
        _v.x += hd * crash.x; _v.z += hd * crash.z; _v.y -= hd * 0.22 * Math.hypot(crash.x, crash.z);
        camera.position.copy(_v.applyQuaternion(player.quaternion).add(player.position));
        _cq.setFromEuler(_e.set(pitch + gaze * (seat ? 0.7 : 1) + hd * (hp - crash.x * 1.7), -Math.PI / 2 - look - hd * (head.yaw[0] + crash.yaw), -hd * (hr + crash.z * 1.6), 'YXZ'));
        camera.quaternion.copy(player.quaternion).multiply(_cq);
      }
      if (!seat && !menu && (crash.x || crash.z || crash.yaw)) {      // cámaras de afuera: acompañan el golpe, menos
        camera.position.addScaledVector(P.X, crash.x * 1.5).addScaledVector(P.Z, crash.z * 1.5);
        camera.rotateX(-crash.x * 0.6); camera.rotateY(-crash.yaw * 0.4); camera.rotateZ(-crash.z * 0.8);
      }
      if (blend < 1) {                                           // menú -> manejo: baja por arriba del auto hasta su lugar
        if (seat) { _v.copy(dive).applyQuaternion(player.quaternion).add(player.position); camera.position.lerpVectors(_v, camera.position, go * go * go * go); } else {
          _v.copy(mPos).applyQuaternion(player.quaternion).add(player.position).addScaledVector(P.Y, 0.9 * Math.sin(Math.PI * go));
          camera.position.lerpVectors(_v, camera.position, go);
        }
        _cq.copy(camera.quaternion);                              // aparte: slerpQuaternions pisa el destino antes de leerlo
        camera.quaternion.slerpQuaternions(iQ.copy(player.quaternion).multiply(mQuat), _cq, go);
      }
      lastCam = cam;
      sky.position.copy(camera.position);
      // el piso acompaña en pasos enteros de grilla
      floor.position.set(Math.round(camera.position.x / 500) * 500, -oy, Math.round(camera.position.z / 500) * 500);

      // foco de las estrías: el punto hacia el que va el auto
      camera.updateMatrixWorld();
      _v.copy(P.X).multiplyScalar(400).add(camera.position).project(camera);
      const fo = lens.u.uFocus.value;
      fo.x += (clamp(0.5 + 0.5 * _v.x, 0.3, 0.7) - fo.x) * ease(dt, 0.12); fo.y += (clamp(0.5 + 0.5 * _v.y, 0.35, 0.75) - fo.y) * ease(dt, 0.12);
      const right = -0.36;                                       // hasta dónde llega el panel de pausa: fijo, igual con cualquier auto y cámara
      intro.begin(dt, f, prebuild, () => { renderer.compile(scene, camera); menu3d.warm(); });
      menu3d.lend(intro.lending); menu3d.M.pre = intro.I.on && !intro.I.ready; menu3d.M.fire = intro.I.on ? intro.I.lit : -1;
      menu3d.update(dt, intro.I.on && f.intro ? null : f.menu, camera, vfov, shift, (1 + 0.25 * lens.barrel()) / wide, inset, lens.barrel(), right);
      menu3d.quick(dt, f.menu || f.intro ? null : f.quick, camera, vfov, inset, lens.barrel(), lens.opt.circ);
      if (intro.I.on) intro.update(dt, f, camera.aspect, menu3d.nameMatrix(camera, nameM4));
      const calm = 1 - menu3d.amount;                            // con el menú a la vista: sin estrías ni túnel
      lens.dt = dt; lens.inside = cock; lens.speed = fast * calm; lens.u.uTunnel.value = tunnel * calm;
      lens.u.uSway.value.set(-head.z[0] * 1.6 - head.yaw[0] * 0.8, head.y[0] * 1.5 + head.pitch[0] * 1.2);

      { // recepción: de qué depende la señal en los filtros que la pierden
        const Z = lens.opt; let bad = 0, cut = 0;
        if (Z.gate) {                                            // enlace por microondas: se corta un instante al pasar bajo cada aro
          let past = 1e9; for (const a of arches) if (a.b !== null && s - a.s > -6) past = Math.min(past, s - a.s);
          const t = (past + 6) / Math.max(st.speed, 25), k = t / Z.gate; cut = sstep(0, 0.07, t) * (1 - sstep(0.22, 0.55, k));
        }
        if (Z.src === 'lateral') bad = sstep(6, 34, Math.abs(ay));      // en recta entra bien; doblando, la antena deja de apuntar
        else if (Z.src === 'mundo') {                            // hay que ver el cielo: rulos, invertidos, tramos cóncavos y rivales pegados la tapan
          let near = 1e9; for (const c of f.cars || []) if (c && c.active !== false) near = Math.min(near, Math.hypot(c.s - s, (c.d - d) * 2));
          bad = Math.max(1 - sstep(-0.15, 0.80, P.Y.y), 0.75 * sstep(0.10, 0.70, Math.abs(bowlAt(s))), 0.55 * (1 - sstep(4, 16, near)));
        }
        lens.sig += (bad - lens.sig) * ease(dt, bad > lens.sig ? 0.28 : 0.55);
        lens.gate = Math.max(cut, Z.loss ? Z.loss * sstep(0.35, 1, lens.sig) : 0);
        lens.rpm = clamp(S.rpm, 0, 1); lens.tilt[0] = clamp(-head.z[0] * 1.1 - ay * 0.0007, -0.05, 0.05); lens.tilt[1] = clamp(head.y[0] * 1.3 + ax * 0.0006, -0.035, 0.035); lens.tilt[2] = clamp(head.roll[0] * 1.2 - ay * 0.0016, -0.07, 0.07);
      }
      lens.u.uSel.value = f.quick && !f.menu ? clamp(f.quick.a === undefined ? 1 : f.quick.a, 0, 1) : 0;
      lens.u.uTele.value.set(clamp(st.speed * 3.6 / 420, 0, 1), clamp(ay / 40, -1, 1), clamp(st.brake || 0, 0, 1));
      composer.render(dt);
    };
    R.lens = lens; R.head = head; R.crash = crash; R.menu = menu3d; R.intro = intro;
    R.drawsMenu = true;                                          // el menú va dentro de la escena (f.menu)

    R.resize();
    return R;
  };
})();
