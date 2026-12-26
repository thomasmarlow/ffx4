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
    float sq(float x) { return x * x; }   // pow() con base negativa da NaN, y el bloom lo desparrama
    vec3 ngSky(vec3 d) {
      float y = abs(d.y);
      float ahead = 0.5 + 0.5 * d.x / max(length(d.xz), 1e-3);
      float a = 0.42 + 0.58 * ahead * ahead;
      float dn = smoothstep(0.02, -0.12, d.y);       // debajo del horizonte cae antes: arriba y abajo se distinguen
      vec3 c = mix(vec3(0.0024, 0.0044, 0.0120), vec3(0.0005, 0.0009, 0.0030), smoothstep(0.0, 0.60, y));
      c += uGlow * a * (0.125 * exp(-y * 26.0) + 0.055 * exp(-y * mix(5.5, 12.0, dn)));
      return c * mix(1.0, 0.72, dn);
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
      w = max(w, 1e-5);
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
    const pal = [0x1f7dff, 0x12c9d8, 0x4a5cff, 0x8a4dff, 0x2a6bff].map((h) => new THREE.Color(h));
    const LEN = 3200;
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
    glow: [0.02, 1, 0, 0], soft: [0.02, 0.35, 0, 0], tail: [0.02, 0, 1, 0],
    glass: [0.003, 0, 0, 1.7], lamp: [0.02, -1, 0, 0],      // acento negativo = luz blanca (faros)
    // familia pesada (tercer valor negativo): -1 = laca negra con reflejos, -2 = vidrio oscuro con casco detrás
    lac: [0.010, 0, -1, 1], satin: [0.030, 0, -1, 0.42], smoke: [0.002, 0, -2, 1.25], hole: [0.0012, 0, 0, 0], pin: [0.01, 0.34, 0, 0], bowl: [0.05, -0.16, 0, 0.8],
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
  // Prototipos (LMP): diseños propios. u = distancia desde el eje trasero de la física; q = -1..1 a lo ancho.
  // Piel = altura H(u, q) que mezcla el lomo central C(u) con los guardabarros F(u), más costados con los pasarruedas.
  // =====================================================================
  const PU = { uF: 3.3, uR: 0.3, zf: 0.80, zr: 0.79, wf: 0.32, wr: 0.38, rf: 0.325, rr: 0.345 };
  const SILL = 0.085;

  const LMP = {
    // Cola larga: baja, lisa, ruedas traseras carenadas y una cola interminable para la recta
    larga: {
      uN: 4.25, uT: -1.35, spat: true, bow: 0.34, bowT: 0.10, v0: 0.36, v1: 0.74, sh: 0.70, drop: 0.075,
      W: [[-1.35, 0.76], [-0.8, 0.89], [0, 0.98], [0.8, 1.0], [2, 0.97], [3, 1.0], [3.7, 0.985], [4.05, 0.93], [4.25, 0.84]],
      F: [[-1.35, 0.52], [-0.7, 0.67], [0.3, 0.80], [1.0, 0.74], [1.9, 0.635], [2.5, 0.665], [3.25, 0.775], [3.7, 0.665], [4.05, 0.43], [4.25, 0.25]],
      C: [[-1.35, 0.52], [-0.6, 0.665], [0.3, 0.75], [1.2, 0.70], [2.2, 0.655], [2.7, 0.625], [3.3, 0.50], [3.8, 0.355], [4.1, 0.255], [4.25, 0.20]],
      T: [[-0.5, 0.67], [0.3, 0.855], [0.9, 0.99], [1.45, 1.055], [1.95, 1.03], [2.45, 0.86], [2.98, 0.565]],
      B: [[-0.5, 0.14], [0.3, 0.36], [1.0, 0.54], [1.6, 0.60], [2.2, 0.575], [2.7, 0.43], [2.98, 0.16]],
    },
    // Carga alta: cola corta, alerón enorme, trompa hundida entre guardabarros y túneles a la vista
    carga: {
      uN: 4.18, uT: -0.62, bow: 0.12, bowT: 0, v0: 0.44, v1: 0.63, sh: 0.76, drop: 0.055,
      W: [[-0.62, 0.97], [0, 1.0], [1.0, 1.0], [1.7, 0.93], [2.4, 0.93], [2.95, 1.0], [3.7, 1.0], [4.18, 0.95]],
      F: [[-0.62, 0.75], [-0.1, 0.80], [0.4, 0.815], [1.0, 0.755], [1.8, 0.61], [2.4, 0.625], [2.95, 0.755], [3.4, 0.775], [3.8, 0.69], [4.08, 0.50], [4.18, 0.35]],
      C: [[-0.62, 0.64], [0.2, 0.68], [1.0, 0.685], [2.0, 0.655], [2.7, 0.615], [3.2, 0.43], [3.8, 0.30], [4.18, 0.22]],
      T: [[-0.1, 0.68], [0.4, 0.86], [0.9, 1.02], [1.45, 1.07], [1.95, 1.04], [2.4, 0.875], [2.88, 0.56]],
      B: [[-0.1, 0.30], [0.4, 0.40], [1.0, 0.54], [1.6, 0.585], [2.2, 0.56], [2.6, 0.46], [2.88, 0.20]],
    },
    // Cuña: plana y filosa, burbuja angosta, toma en el techo y dos derivas
    cuna: {
      uN: 4.36, uT: -0.75, lineal: true, bow: 0.10, bowT: 0, v0: 0.50, v1: 0.60, sh: 0.90, drop: 0.022,
      W: [[-0.75, 0.98], [0.3, 1.0], [3.3, 1.0], [4.36, 0.90]],
      F: [[-0.75, 0.735], [0.3, 0.765], [1.2, 0.72], [2.6, 0.665], [3.05, 0.725], [3.5, 0.715], [4.36, 0.17]],
      C: [[-0.75, 0.70], [0.3, 0.715], [1.3, 0.685], [2.7, 0.62], [3.3, 0.49], [4.36, 0.145]],
      T: [[0.0, 0.70], [0.5, 0.90], [1.0, 1.04], [1.5, 1.08], [1.95, 1.045], [2.45, 0.86], [3.0, 0.545]],
      B: [[0.0, 0.20], [0.5, 0.36], [1.0, 0.46], [1.6, 0.50], [2.2, 0.48], [2.7, 0.34], [3.0, 0.10]],
    },
    // Barqueta: abierta y redonda, guardabarros llenos y toma alta detrás de la cabeza, a la manera de los 70
    barqueta: {
      uN: 4.15, uT: -0.85, open: true, bow: 0.30, bowT: 0.10, v0: 0.30, v1: 0.76, sh: 0.62, drop: 0.095,
      W: [[-0.85, 0.86], [0, 0.97], [0.5, 0.985], [1.6, 0.90], [2.5, 0.92], [3.2, 0.985], [3.8, 0.95], [4.15, 0.80]],
      F: [[-0.85, 0.60], [-0.3, 0.75], [0.3, 0.845], [1.0, 0.735], [1.9, 0.595], [2.6, 0.655], [3.25, 0.80], [3.7, 0.69], [4.0, 0.46], [4.15, 0.29]],
      C: [[-0.85, 0.60], [0, 0.665], [1.0, 0.665], [2.0, 0.63], [2.7, 0.59], [3.3, 0.44], [3.8, 0.33], [4.15, 0.24]],
    },
  };

  // Familia pesada (grupo C de fines de los 80, diseños propios). Lomo casi plano, flancos a plomo, cabina mínima y todo lo demás
  // motor y cola. Las mismas curvas que LMP; sh/drop = hombro duro; T y B = burbuja; el resto lo arma buildHeavy.
  const HEAVY = {
    // Guadaña: cola larguísima, todo tapado, casi sin alerón. Hecha para 430
    guadana: {
      uN: 4.34, uT: -1.72, spat: true, bow: 0.20, bowT: 0.06, v0: 0.46, v1: 0.72, sh: 0.90, drop: 0.050, flank: 0.030,
      W: [[-1.72, 0.80], [-1.0, 0.92], [0, 1.0], [2.0, 0.995], [3.3, 1.0], [3.9, 0.975], [4.34, 0.86]],
      F: [[-1.72, 0.575], [-0.9, 0.665], [0.3, 0.745], [1.2, 0.705], [2.2, 0.655], [3.15, 0.730], [3.6, 0.655], [4.0, 0.44], [4.34, 0.215]],
      C: [[-1.72, 0.565], [-0.9, 0.640], [0.3, 0.690], [1.2, 0.675], [2.2, 0.630], [2.8, 0.575], [3.4, 0.430], [3.95, 0.275], [4.34, 0.185]],
      T: [[-1.05, 0.63], [-0.3, 0.745], [0.5, 0.905], [1.15, 1.010], [1.60, 1.035], [2.0, 1.005], [2.45, 0.845], [2.98, 0.555]],
      B: [[-1.05, 0.06], [-0.3, 0.20], [0.5, 0.36], [1.15, 0.475], [1.6, 0.505], [2.1, 0.485], [2.6, 0.375], [2.98, 0.13]],
    },
    // Verdugo: cola corta, pontones altos, canal hundido, túneles y alerón descomunales
    verdugo: {
      uN: 4.22, uT: -0.86, bow: 0.10, bowT: 0, v0: 0.50, v1: 0.62, sh: 0.93, drop: 0.034, flank: 0.012,
      W: [[-0.86, 0.985], [0.3, 1.0], [1.3, 1.0], [2.0, 0.955], [2.6, 0.965], [3.0, 1.0], [3.8, 1.0], [4.22, 0.975]],
      F: [[-0.86, 0.755], [0.2, 0.805], [1.0, 0.775], [1.8, 0.690], [2.45, 0.690], [2.95, 0.780], [3.45, 0.785], [3.85, 0.690], [4.10, 0.520], [4.22, 0.380]],
      C: [[-0.86, 0.600], [0.2, 0.655], [1.0, 0.665], [2.0, 0.640], [2.7, 0.590], [3.2, 0.430], [3.8, 0.280], [4.22, 0.200]],
      T: [[-0.35, 0.65], [0.3, 0.815], [0.95, 0.990], [1.45, 1.050], [1.95, 1.020], [2.4, 0.860], [2.90, 0.555]],
      B: [[-0.35, 0.16], [0.3, 0.33], [0.95, 0.48], [1.5, 0.525], [2.1, 0.505], [2.55, 0.415], [2.90, 0.17]],
    },
    // Yunque: baja, cuadrada, casi bruta. Flancos verticales, trompa a pique y joroba con la toma del turbo
    yunque: {
      uN: 4.12, uT: -1.05, lineal: true, bow: 0.05, bowT: 0, v0: 0.54, v1: 0.58, sh: 0.965, drop: 0.016, flank: 0,
      W: [[-1.05, 1.0], [3.6, 1.0], [4.12, 0.965]],
      F: [[-1.05, 0.790], [0.4, 0.800], [1.5, 0.745], [2.5, 0.720], [2.85, 0.775], [3.65, 0.750], [4.12, 0.440]],
      C: [[-1.05, 0.735], [0.4, 0.745], [1.4, 0.700], [2.6, 0.640], [2.95, 0.560], [3.7, 0.440], [4.12, 0.330]],
      T: [[0.55, 0.72], [0.80, 0.960], [1.10, 1.035], [1.95, 1.040], [2.40, 0.870], [2.92, 0.600]],
      B: [[0.55, 0.47], [0.80, 0.50], [1.10, 0.52], [1.95, 0.515], [2.40, 0.475], [2.92, 0.36]],
    },
  };

  const DEFS = [
    { id: 'formula', nombre: 'FFx4', clase: 'formula', uF: null, uR: 0, zf: WH.zf, zr: WH.zr, wf: WH.wf, wr: WH.wr, rf: 0.36, rr: 0.36, tail: [-0.70, 0.42], tcam: [0.62, 1.30] },
    Object.assign({ id: 'larga', nombre: 'HALCYON LT', clase: 'lmp', tail: [-1.42, 0.45], tcam: [1.15, 1.27] }, PU, { zr: 0.73, wr: 0.34 }),
    Object.assign({ id: 'carga', nombre: 'T-9 SPRINT', clase: 'lmp', tail: [-0.70, 0.56], tcam: [1.15, 1.29] }, PU),
    Object.assign({ id: 'cuna', nombre: 'KEIL', clase: 'lmp', tail: [-0.82, 0.60], tcam: [1.25, 1.36] }, PU),
    Object.assign({ id: 'barqueta', nombre: 'TIPO 71', clase: 'lmp', tail: [-0.92, 0.48], tcam: [0.95, 1.38] }, PU),
    Object.assign({ id: 'guadana', nombre: 'MK XII', clase: 'lmp', heavy: true, tail: [-1.80, 0.47], tcam: [1.10, 1.27] }, PU, { zr: 0.75, wr: 0.36 }),
    Object.assign({ id: 'verdugo', nombre: 'V10/R', clase: 'lmp', heavy: true, tail: [-0.94, 0.55], tcam: [1.10, 1.28] }, PU),
    Object.assign({ id: 'yunque', nombre: 'BRUTE 7T', clase: 'lmp', heavy: true, tail: [-1.12, 0.62], tcam: [1.25, 1.38] }, PU),
  ];
  // nombres de modelo de la casa: dos letras iguales, x, número (como FFx4). Los id no se tocan: están guardados en los ajustes
  NG.BODIES = DEFS.map((d) => ({ id: d.id, nombre: d.nombre, name: d.nombre, clase: d.clase }));

  function buildProto(THREE, merge, xr, id) {
    // misma chapa negra que la familia pesada y la mitad de luz en los contornos: menos juguete
    const M = Object.assign({}, MAT, { body: MAT.lac, glow: [0.02, 0.42, 0, 0], soft: [0.02, 0.15, 0, 0], glass: [0.002, 0, -2, 1.25] });
    const D = LMP[id], X = (u) => u + xr;
    const b = Builder(THREE, merge), t = Builder(THREE, merge), c = Builder(THREE, merge);
    const W = curve(D.W, D.lineal), F = curve(D.F, D.lineal), C = curve(D.C, D.lineal);
    const H = (u, q) => {
      const a = Math.abs(q), y = C(u) + (F(u) - C(u)) * sstep(D.v0, D.v1, a), k = clamp((a - D.sh) / (1 - D.sh), 0, 1);
      return y - Math.min(D.drop, (y - SILL) * 0.4) * (1 - Math.sqrt(1 - k * k));
    };
    const bx = (u, q) => X(u - D.bow * q * q * sstep(3.3, D.uN, u) + D.bowT * q * q * sstep(0.2, D.uT, u));
    const at = (u, q, l) => [bx(u, q), H(u, q) + (l || 0), q * W(u)];
    const run = (a, z, n, fn) => { const o = []; for (let i = 0; i <= n; i++) o.push(fn(a + (z - a) * i / n)); return o; };

    // --- piel ---
    const us = run(D.uT, D.uN, 32, (u) => u), arcs = [[PU.uF, PU.rf + 0.035], [PU.uR, D.spat ? 0 : PU.rr + 0.035]];
    for (const [ua, ra] of arcs) if (ra) for (let i = 0; i <= 12; i++) us.push(ua + ra * Math.cos(Math.PI * i / 12) * (i % 12 ? 1 : 0.9995));
    for (const [ua, ra] of arcs) if (ra) us.push(ua - ra - 0.001, ua + ra + 0.001);
    us.push(1.0, 2.6);
    us.sort((p, q) => p - q);
    const U = us.filter((u, i) => i === 0 || u - us[i - 1] > 2e-4);
    const qs = [0, 0.17, 0.32, 0.40, 0.46, 0.51, 0.56, 0.61, 0.66, 0.72, 0.79, 0.86, 0.92, 0.96, 0.985, 1], Q = qs.slice(1).reverse().map((q) => -q).concat(qs);
    const cut = (j, i) => (U[j] + U[j + 1]) / 2 > 1.0 && (U[j] + U[j + 1]) / 2 < 2.6 && Math.abs(Q[i] + Q[i + 1]) / 2 < 0.52;
    b.grid(U.map((u) => Q.map((q) => at(u, q))), M.body, cut, surfN(at, U, Q));
    const low = (u) => {
      for (let i = 0; i < 2; i++) { const [ua, ra] = arcs[i], d = Math.abs(u - ua); if (ra && d < ra) return (i ? PU.rr : PU.rf) + Math.sqrt(ra * ra - d * d); }
      return SILL + 0.10 * sstep(0.1, D.uT, u);
    };
    const side = (u, k, q) => {
      const y1 = H(u, 1), y0 = Math.min(low(u), y1 - 0.012), y = y1 + (y0 - y1) * k, e = clamp((y1 - y) / (y1 - SILL), 0, 1);
      return [bx(u, 1), y, q * (W(u) + 0.018 * Math.sin(Math.PI * e) - 0.055 * e * e)];
    };
    for (const q of [-1, 1]) {
      b.grid(U.map((u) => [0, 0.3, 0.65, 1].map((k) => side(u, k, q))), M.body);
      b.line(run(D.uT + 0.15, D.uN - 0.12, 22, (u) => at(u, q * (D.sh - 0.02), 0.004)), 0.0075, M.glow);        // cresta de los guardabarros
      b.line([[X(PU.uR + (D.spat ? 0.55 : 0.45)), SILL + 0.012, q * 0.955], [X(PU.uF - 0.42), SILL + 0.012, q * 0.955]], 0.008, M.soft);    // zócalo
      for (const [ua, ra] of [arcs[0], D.spat ? [PU.uR, 0.36] : arcs[1]]) {
        const r0 = ua > 1 ? PU.rf : PU.rr, z = (u) => W(u) + 0.012;
        b.line(run(0.06, Math.PI - 0.06, 14, (a) => [X(ua + (ra + 0.004) * Math.cos(a)), r0 + (ra + 0.004) * Math.sin(a), q * z(ua + ra * Math.cos(a))]), 0.006, D.spat && ua < 1 ? M.soft : M.glow);
        b.box(X(ua), 0.25, q * 0.58, 0.74, 0.34, 0.012, M.matte);          // fondo del pasarruedas
      }
    }
    // frente, cola y piso
    b.grid([Q.map((q) => at(D.uN, q)), Q.map((q) => { const p = at(D.uN, q); return [p[0] + 0.012, (p[1] + SILL) / 2, p[2]]; }), Q.map((q) => { const p = at(D.uN, q); return [p[0] - 0.02, SILL, p[2]]; })], M.body);
    const yb = SILL + 0.10;
    b.grid([Q.map((q) => at(D.uT, q)), Q.map((q) => { const p = at(D.uT, q); return [p[0] + 0.05, yb, p[2] * 0.985]; })], M.matte);
    b.box(X((D.uN + D.uT) / 2 + 0.05), 0.066, 0, D.uN - D.uT - 1.1, 0.014, 1.74, M.carbon);

    // --- habitáculo: bañera, tablero ---
    b.box(X(1.8), 0.12, 0, 1.7, 0.02, 1.04, M.matte);
    for (const q of [-1, 1]) b.box(X(1.8), 0.38, q * 0.515, 1.64, 0.52, 0.012, M.matte);
    b.box(X(1.0), 0.40, 0, 0.012, 0.56, 1.03, M.matte);
    b.loft([sec(X(2.68), 0.50, 0.40, 0.615, 0.96, 0.12), sec(X(2.50), 0.505, 0.42, 0.655, 0.94, 0.16), sec(X(2.36), 0.505, 0.46, 0.640, 0.94, 0.2)], M.matte);
    b.line(run(-0.44, 0.44, 8, (z) => [X(2.44 - 0.10 * z * z), 0.653 - 0.03 * z * z, z]), 0.0022, M.soft);

    // --- cabina ---
    if (!D.open) {
      const T = curve(D.T), Bw = curve(D.B), u0 = D.T[0][0], u1 = D.T[D.T.length - 1][0];
      const dome = (u, a, o) => {
        const y0 = Math.min(C(u), T(u)) - 0.03, cs = Math.cos(a), sn = Math.max(Math.sin(a), 0);
        return [X(u), y0 + (T(u) + o - y0) * Math.pow(sn, 0.80), Math.sign(cs) * (Bw(u) + o) * Math.pow(Math.abs(cs), 0.72)];
      };
      const A = (a, z, n) => run(a, z, n, (v) => v);
      const skin = (ua, ub, n, aa, ab, m, o, mat) => t.grid(run(ua, ub, n, (u) => A(aa, ab, m).map((a) => dome(u, a, o))), mat);
      skin(u0, u1, 22, 0, Math.PI, 14, 0, M.glass);
      skin(u0, 0.98, 9, 0, Math.PI, 14, 0.007, M.body);                       // del parante trasero hacia atrás
      skin(0.96, 1.98, 7, 1.02, Math.PI - 1.02, 6, 0.007, M.body);            // techo
      for (const q of [-1, 1]) {
        const e = (a) => (q > 0 ? a : Math.PI - a);
        t.line(run(u0 + 0.35, 1.98, 12, (u) => dome(u, e(1.02), 0.010)), 0.006, M.glow);
        t.line(run(1.98, u1 - 0.12, 8, (u) => dome(u, e(1.02 - 0.60 * (u - 1.98) / (u1 - 2.1)), 0.004)), 0.010, M.body);      // parante delantero
        t.line(run(1.0, 2.1, 6, (u) => dome(u, e(0.12), 0.006)), 0.005, M.soft);
        t.box(X(2.42), 0.79, q * 0.70, 0.07, 0.07, 0.17, M.body);             // espejos
        t.rod([X(2.44), 0.76, q * 0.68], [X(2.40), 0.66, q * 0.60], 0.009, M.carbon, 4);
      }
      t.line(run(-0.33, 0.33, 6, (z) => { const p = dome(1.98, Math.PI / 2, 0); return [p[0] - 0.12 * z * z, p[1] - 0.20 * z * z, z]; }), 0.009, M.body);

      // visto de adentro: marco finito, borde del techo y puertas
      const top = (z) => [X(1.96 - 0.35 * z * z), 1.053 - 0.20 * z * z, z];
      c.line(run(-0.42, 0.42, 12, top), 0.015, M.carbon);
      c.line(run(-0.40, 0.40, 12, (z) => { const p = top(z); return [p[0] + 0.012, p[1] - 0.013, z]; }), 0.0016, M.soft);
      c.grid(run(0, 1, 3, (k) => run(-0.42, 0.42, 10, (z) => { const p = top(z); return [p[0] - 0.8 * k, p[1] + 0.02 * k, z]; })), M.matte);
      for (const q of [-1, 1]) {
        const P = new THREE.CatmullRomCurve3([[1.90, 1.018, 0.42], [2.18, 0.91, 0.505], [2.48, 0.76, 0.535], [2.72, 0.635, 0.50]].map((p) => new THREE.Vector3(X(p[0]), p[1], q * p[2])));
        c.add(new THREE.TubeGeometry(P, 12, 0.0125, 6, false), M.carbon);
        c.line([[X(2.56), 0.705, q * 0.545], [X(1.8), 0.70, q * 0.56], [X(1.0), 0.72, q * 0.54]], 0.018, M.carbon);
        c.line([[X(2.54), 0.722, q * 0.540], [X(1.8), 0.719, q * 0.553], [X(1.0), 0.739, q * 0.534]], 0.0018, M.soft);
        c.box(X(1.8), 0.66, q * 0.545, 1.6, 0.10, 0.02, M.matte);
      }
    }

    const lamp = (u, q, r, k) => { const p = at(u, q, -r * 0.35); b.ball(p[0], p[1], p[2], r * (k || 0.9), r, r, M.lamp); };
    const wing = (u, y, half, ch, tilt) => {
      b.box(X(u), y, 0, ch, 0.026, half * 2, M.body, -tilt);
      b.line([[X(u - ch / 2 * Math.cos(tilt)), y + ch / 2 * Math.sin(tilt) + 0.012, -half], [X(u - ch / 2 * Math.cos(tilt)), y + ch / 2 * Math.sin(tilt) + 0.012, half]], 0.006, M.glow);
    };
    // placa vertical a z constante, contorno [u, y]; filo de luz en los tramos pedidos
    const fin = (pts, z, th, edge) => {
      const s = new THREE.Shape(pts.map((p) => new THREE.Vector2(X(p[0]), p[1])));
      const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false }); g.translate(0, 0, z - th / 2);
      b.add(g, M.body);
      if (edge) b.line(edge.map((i) => [X(pts[i][0]), pts[i][1] + 0.004, z]), 0.007, M.glow);
    };
    const tail = (y, half, h, u) => b.box(X(u), y, 0, 0.018, h, half * 2, M.tail);

    if (id === 'larga') {
      for (const q of [-1, 1]) {
        lamp(3.98, q * 0.70, 0.058); lamp(3.90, q * 0.83, 0.050);
        b.line(run(3.72, 4.10, 5, (u) => at(u, q * 0.60, 0.004)), 0.004, M.soft);
        fin([[-1.52, 0.50], [-0.35, 0.68], [-0.80, 0.80], [-1.30, 0.90], [-1.56, 0.90]], q * 0.70, 0.016, [1, 2, 3, 4]);
        b.box(X(1.02), 0.44, q * 0.985, 0.34, 0.15, 0.03, M.matte);         // toma lateral
        b.line(run(0.75, 2.75, 10, (u) => { const p = side(u, 0.42, q); return [p[0], p[1], p[2] + q * 0.004]; }), 0.0045, M.soft);
      }
      wing(-1.40, 0.835, 0.70, 0.26, 0.10);
      tail(0.435, 0.66, 0.050, -1.36);
      b.line([[X(-1.365), 0.375, -0.64], [X(-1.365), 0.375, 0.64]], 0.004, M.soft);
      b.line(run(3.05, 4.18, 9, (u) => at(u, 0, 0.004)), 0.0055, M.glow);
    } else if (id === 'carga') {
      b.box(X(3.98), 0.062, 0, 0.92, 0.018, 1.98, M.carbon);                // labio
      b.line([[X(4.445), 0.066, -0.98], [X(4.445), 0.066, 0.98]], 0.007, M.glow);
      b.grid([[-0.62, 0.21], [-0.2, 0.225], [0.2, 0.225], [0.62, 0.21]].map((p) => [[X(4.20), p[1], p[0]], [X(4.21), 0.10, p[0]]]), M.matte);   // boca
      for (const q of [-1, 1]) {
        lamp(3.99, q * 0.68, 0.052); lamp(3.96, q * 0.80, 0.052); lamp(3.89, q * 0.90, 0.036);
        b.box(X(4.02), 0.26, q * 0.99, 0.30, 0.010, 0.10, M.carbon, 0.28); b.box(X(3.98), 0.38, q * 0.99, 0.26, 0.010, 0.09, M.carbon, 0.32);
        for (let i = 0; i < 5; i++) b.line(run(0.67, 0.86, 3, (v) => at(3.12 + i * 0.075, q * v, 0.005)), 0.0032, M.soft);   // branquias
        b.box(X(1.30), 0.43, q * 0.965, 0.44, 0.26, 0.05, M.matte);         // radiador
        b.line([[X(1.53), 0.30, q * 0.985], [X(1.53), 0.56, q * 0.985]], 0.005, M.glow);
        fin([[-0.98, 0.52], [-0.40, 0.52], [-0.40, 0.86], [-0.50, 1.16], [-1.00, 1.16]], q * 0.965, 0.018, [2, 3, 4]);
        b.box(X(-0.62), 0.84, q * 0.26, 0.16, 0.42, 0.016, M.carbon, -0.15);
        // túneles de efecto suelo
        const arc = (r, u) => run(0, Math.PI, 12, (a) => [X(u), 0.10 + r * 0.98 * Math.sin(a), q * 0.47 + r * 1.12 * Math.cos(a)]);
        b.grid([arc(0.32, -0.66), arc(0.30, -0.35), arc(0.12, 0.35)], M.matte);
        b.line(arc(0.325, -0.665), 0.006, M.soft);
        for (const z of [0.33, 0.61]) b.box(X(-0.48), 0.20, q * z, 0.40, 0.24, 0.008, M.carbon);
      }
      wing(-0.70, 1.045, 0.955, 0.40, 0.13); b.box(X(-0.93), 1.115, 0, 0.17, 0.018, 1.91, M.body, -0.50);
      tail(0.565, 0.86, 0.045, -0.635);
      b.line(run(3.05, 4.12, 8, (u) => at(u, 0.36, 0.004)), 0.0045, M.soft); b.line(run(3.05, 4.12, 8, (u) => at(u, -0.36, 0.004)), 0.0045, M.soft);
    } else if (id === 'cuna') {
      for (const q of [-1, 1]) {
        const y = (u, v) => at(u, q * v, 0.006);
        b.line([y(3.99, 0.62), y(3.99, 0.94)], 0.017, M.lamp);              // faros en tira
        b.line([y(3.93, 0.62), y(3.93, 0.94)], 0.004, M.soft);
        b.line(run(3.3, 4.30, 6, (u) => at(u, q * 0.47, 0.004)), 0.006, M.glow);
        fin([[0.35, 0.74], [-0.95, 0.70], [-1.02, 1.06], [-0.62, 1.06]], q * 0.90, 0.020, [0, 3, 2, 1]);
        b.box(X(1.25), 0.46, q * 0.985, 0.62, 0.17, 0.03, M.matte);
        b.line([[X(0.93), 0.555, q * 1.004], [X(1.58), 0.555, q * 1.004], [X(1.70), 0.37, q * 1.004], [X(0.93), 0.37, q * 1.004]], 0.0045, M.soft);
      }
      b.box(X(4.10), 0.060, 0, 0.62, 0.014, 1.84, M.carbon); b.line([[X(4.41), 0.064, -0.90], [X(4.41), 0.064, 0.90]], 0.007, M.glow);
      wing(-0.84, 0.965, 0.89, 0.30, 0.09);
      tail(0.60, 0.95, 0.032, -0.765); tail(0.515, 0.95, 0.012, -0.76);
      // toma de techo
      t.loft([sec(X(1.42), 0.125, 1.05, 1.205, 0.8, 0.3), sec(X(0.95), 0.14, 0.98, 1.215, 0.7, 0.35), sec(X(0.35), 0.10, 0.80, 1.05, 0.5, 0.4), sec(X(-0.25), 0.03, 0.68, 0.76, 0.5, 0.4)], M.body);
      t.box(X(1.424), 1.132, 0, 0.010, 0.105, 0.20, M.matte);
      t.line([[X(1.42), 1.212, 0], [X(0.95), 1.222, 0], [X(0.35), 1.056, 0], [X(-0.25), 0.766, 0]], 0.006, M.glow);
    } else {
      for (const q of [-1, 1]) {
        lamp(3.93, q * 0.66, 0.062); lamp(3.86, q * 0.81, 0.062);
        b.line(run(0.80, 2.80, 12,(u) => { const p = side(u, 0.30, q); return [p[0], p[1], p[2] + q * 0.004]; }), 0.0055, M.glow);
        fin([[-1.00, 0.55], [-0.35, 0.73], [-0.75, 0.86], [-1.04, 0.88]], q * 0.72, 0.016, [1, 2, 3]);
        b.box(X(0.95), 0.50, q * 0.95, 0.26, 0.13, 0.05, M.matte);
      }
      wing(-0.90, 0.80, 0.715, 0.24, 0.12);
      for (const z of [-0.52, -0.38, 0.38, 0.52]) b.ball(X(-0.86), 0.50, z, 0.018, 0.048, 0.048, M.tail);   // cuatro redondas
      tail(0.50, 0.26, 0.022, -0.862);
      b.box(X(4.05), 0.16, 0, 0.16, 0.09, 0.62, M.matte);
      b.line(run(2.72, 4.08, 9, (u) => at(u, 0, 0.004)), 0.0055, M.glow);
      // trompetas de admisión bajo la toma
      for (let i = 0; i < 6; i++) for (const q of [-1, 1]) t.rod([X(0.62 - i * 0.14), 0.62, q * 0.20], [X(0.62 - i * 0.14), 0.745, q * 0.225], 0.026, M.carbon, 8);
      t.loft([sec(X(0.98), 0.155, 0.93, 1.20, 0.75, 0.35), sec(X(0.75), 0.16, 0.72, 1.215, 0.7, 0.35), sec(X(0.2), 0.14, 0.70, 1.13, 0.6, 0.4), sec(X(-0.42), 0.06, 0.64, 0.84, 0.5, 0.4)], M.body);
      t.box(X(0.986), 1.07, 0, 0.010, 0.19, 0.23, M.matte);
      t.line([[X(0.98), 1.207, 0], [X(0.75), 1.222, 0], [X(0.2), 1.137, 0], [X(-0.42), 0.847, 0]], 0.0065, M.glow);
      const hoop = run(0, Math.PI, 12, (a) => [X(1.02), 0.62 + 0.40 * Math.pow(Math.sin(a), 0.7), 0.30 * Math.cos(a)]);
      t.line(hoop, 0.020, M.carbon);
      t.ball(X(1.45), 0.80, 0, 0.15, 0.135, 0.125, M.body, 16, 12);
      t.line(run(-1.25, 1.25, 10, (a) => [X(1.45 + 0.150 * Math.cos(a)), 0.822, 0.128 * Math.sin(a)]), 0.008, M.glow);
      // parabrisas bajo: solo el filo
      const scr = run(-0.50, 0.50, 14, (z) => [X(2.60 - 1.3 * z * z), 0.715 - 0.06 * z * z, z]);
      b.line(scr, 0.0045, M.soft);
      b.grid([scr, scr.map((p) => [p[0] + 0.10, 0.60, p[2] * 1.04])], M.glass);
      for (const q of [-1, 1]) { b.box(X(2.30), 0.735, q * 0.66, 0.06, 0.06, 0.15, M.body); b.rod([X(2.32), 0.70, q * 0.65], [X(2.30), 0.60, q * 0.62], 0.009, M.carbon, 4); }
    }
    const body = b.build(), top = t.build();
    c.rod([X(1.0), 0.3, 0], [X(1.0), 0.31, 0], 0.01, M.matte, 4);          // nunca vacía
    return { body, top, inner: c.build(), full: merge([body.clone(), top.clone()], false) };
  }

  // Prototipo pesado: chapa negra que se lee por reflejos; luz propia solo en faros, cola y unos filetes.
  function buildHeavy(THREE, merge, xr, def) {
    const id = def.id, D = HEAVY[id], X = (u) => u + xr;
    const b = Builder(THREE, merge), t = Builder(THREE, merge), c = Builder(THREE, merge);
    const W = curve(D.W, D.lineal), F = curve(D.F, D.lineal), C = curve(D.C, D.lineal), T = curve(D.T), Bw = curve(D.B);
    const H = (u, q) => {
      const a = Math.abs(q), y = C(u) + (F(u) - C(u)) * sstep(D.v0, D.v1, a), k = clamp((a - D.sh) / (1 - D.sh), 0, 1);
      return y - D.drop * (1 - Math.sqrt(1 - k * k));
    };
    const bx = (u, q) => X(u - D.bow * q * q * sstep(3.3, D.uN, u) + D.bowT * q * q * sstep(0.2, D.uT, u));
    const at = (u, q, l) => [bx(u, q), H(u, q) + (l || 0), q * W(u)];
    const run = (a, z, n, fn) => { const o = []; for (let i = 0; i <= n; i++) o.push(fn(a + (z - a) * i / n)); return o; };
    const LAC = M.lac, SAT = M.satin, HOLE = M.hole, PIN = M.pin;

    // --- piel: lomo y flancos en paños grandes ---
    const us = run(D.uT, D.uN, 34, (u) => u), arcs = [[PU.uF, PU.rf + 0.030], [PU.uR, D.spat ? 0 : PU.rr + 0.030]];
    for (const [ua, ra] of arcs) if (ra) { for (let i = 0; i <= 14; i++) us.push(ua + ra * Math.cos(Math.PI * i / 14) * (i % 14 ? 1 : 0.9995)); us.push(ua - ra - 0.001, ua + ra + 0.001); }
    us.push(1.0, 2.6); if (D.lineal) for (const p of D.F.concat(D.C)) us.push(p[0] - 0.012, p[0] + 0.012);
    const U = us.filter((u) => u >= D.uT && u <= D.uN).sort((p, q) => p - q).filter((u, i, a) => i === 0 || u - a[i - 1] > 2e-4);
    const qs = [0, 0.2, 0.36, 0.44, 0.49, 0.53, 0.56, 0.59, 0.62, 0.66, 0.70, 0.76, 0.84, D.sh, D.sh + (1 - D.sh) * 0.4, D.sh + (1 - D.sh) * 0.72, D.sh + (1 - D.sh) * 0.92, 1], Q = qs.slice(1).reverse().map((q) => -q).concat(qs);
    const cut = (j, i) => { const u = (U[j] + U[j + 1]) / 2; return u > 1.0 && u < 2.6 && Math.max(Math.abs(Q[i]), Math.abs(Q[i + 1])) * W(u) < Math.min(0.53, Bw(u) + 0.015); };
    b.grid(U.map((u) => Q.map((q) => at(u, q))), LAC, cut, surfN(at, U, Q));
    const low = (u) => {
      for (let i = 0; i < 2; i++) { const [ua, ra] = arcs[i], d = Math.abs(u - ua); if (ra && d < ra) return (i ? PU.rr : PU.rf) + Math.sqrt(ra * ra - d * d); }
      return SILL - 0.015 + 0.10 * sstep(0.0, D.uT, u);
    };
    const wall = (u, e, q, l) => [bx(u, 1), 0, q * (W(u) + D.flank * Math.sin(Math.PI * e) - 0.030 * e * e * e + (l || 0))];      // e = 0 hombro, 1 zócalo
    const side = (u, k, q, l) => {
      const y1 = H(u, 1), y0 = Math.min(low(u), y1 - 0.012), y = y1 + (y0 - y1) * k, p = wall(u, clamp((y1 - y) / (y1 - 0.07), 0, 1), q, l);
      p[1] = y; return p;
    };
    // sobre el flanco, a altura fija
    const flank = (u, y, q, l) => { const y1 = H(u, 1), p = wall(u, clamp((y1 - y) / (y1 - 0.07), 0, 1), q, l); p[1] = y; return p; };
    const patch = (u0, u1, v0, v1, l, m, q, nu, nv) => b.grid(run(u0, u1, nu || 6, (u) => run(v0, v1, nv || 3, (v) => at(u, q * v, l))), m);
    const inset = (u0, u1, y0, y1, q, m, l) => b.grid(run(u0, u1, 6, (u) => [0, 0.5, 1].map((k) => flank(u, (Array.isArray(y0) ? y0[0] + (y0[1] - y0[0]) * (u - u0) / (u1 - u0) : y0) * (1 - k) + (Array.isArray(y1) ? y1[0] + (y1[1] - y1[0]) * (u - u0) / (u1 - u0) : y1) * k, q, l || 0.004))), m);
    const gap = (pts) => b.line(pts, 0.0042, HOLE);               // junta entre paneles
    for (const q of [-1, 1]) {
      b.grid(U.map((u) => [0, 0.04, 0.2, 0.45, 0.7, 0.92, 1].map((k) => side(u, k, q))), LAC);
      for (const [ua, ra] of arcs) if (ra) {
        const r0 = ua > 1 ? PU.rf : PU.rr, arc = (r, l) => run(0.02, Math.PI - 0.02, 16, (a) => { const u = ua + r * Math.cos(a); return flank(u, Math.min(r0 + r * Math.sin(a), H(u, 1) - 0.008), q, l); });
        b.grid([arc(ra, 0.001), arc(ra, 0.001).map((p) => [p[0], p[1], p[2] - q * 0.26])], HOLE);      // labio hacia adentro: la rueda queda hundida
        b.line(arc(ra + 0.012, 0.003), 0.010, SAT);
        if (ua > 1) b.box(X(ua - 0.03), 0.18, q * 0.56, 0.62, 0.30, 0.012, HOLE); else b.box(X(ua), 0.30, q * 0.54, 0.76, 0.50, 0.012, HOLE);
      }
      // zócalo de carbono, filete del color del auto y juntas: trompa / puerta / capot motor
      b.grid(run(PU.uR + 0.45, PU.uF - 0.42, 8, (u) => [flank(u, 0.150, q, 0.004), flank(u, 0.060, q, 0.030), [X(u), 0.050, q * 0.86]]), SAT);
      b.line(run(PU.uR + 0.50, PU.uF - 0.46, 8, (u) => flank(u, 0.066, q, 0.034)), 0.0032, PIN);
      gap(run(0, 1, 6, (k) => side(2.62, k, q, 0.001))); gap(run(0, 1, 6, (k) => side(1.08, k * 0.72, q, 0.001)));
      gap(run(1.08, 2.62, 6, (u) => flank(u, 0.235, q, 0.001)));
      gap(run(Bw(2.62) / W(2.62) + 0.02, 1, 10, (v) => at(2.62, q * v, 0.001))); gap(run(Bw(1.0) / W(1.0) + 0.02, 1, 10, (v) => at(1.0, q * v, 0.001)));
      b.box(X(1.80), 0.42, q * (W(1.8) + 0.004), 0.13, 0.022, 0.012, HOLE);        // manija
      // bocas de combustible y gancho
      const f = at(0.78, q * 0.80, 0); b.rod([f[0], f[1] - 0.01, f[2]], [f[0], f[1] + 0.008, f[2]], 0.055, SAT, 14); b.rod([f[0], f[1] + 0.006, f[2]], [f[0], f[1] + 0.011, f[2]], 0.032, HOLE, 12);
    }
    // frente, culata y piso
    b.grid([Q.map((q) => at(D.uN, q)), Q.map((q) => { const p = at(D.uN, q); return [p[0] + 0.016, p[1] * 0.62 + 0.075 * 0.38, p[2]]; }), Q.map((q) => { const p = at(D.uN, q); return [p[0] - 0.02, 0.075, p[2]]; })], LAC);
    const yb = 0.17, xt = (q) => at(D.uT, q)[0];
    b.grid([Q.map((q) => at(D.uT, q)), Q.map((q) => { const p = at(D.uT, q); return [p[0] + 0.06, yb, p[2] * 0.985]; })], HOLE);
    b.line(Q.map((q) => { const p = at(D.uT, q, -0.004); return [p[0] - 0.006, p[1], p[2]]; }), 0.011, LAC);      // canto de la cola: ataja la luz
    b.box(X((D.uN + D.uT) / 2 + 0.1), 0.052, 0, D.uN - D.uT - 0.9, 0.016, 1.70, SAT);

    // plancha horizontal por contorno [u, z] (media): se espeja
    const plan = (h, y, th, m) => {
      const p = h.concat(h.slice().reverse().map((k) => [k[0], -k[1]])), s = new THREE.Shape(p.map((k) => new THREE.Vector2(X(k[0]), -k[1])));
      const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); b.add(g, m);
    };
    const plate = (pts, z, th, m) => {
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map((p) => new THREE.Vector2(X(p[0]), p[1]))), { depth: th, bevelEnabled: false });
      g.translate(0, 0, z - th / 2); b.add(g, m);
    };
    const pin = (pts) => b.line(pts, 0.0034, PIN);
    // perfil de ala: cuerda ch, espesor real, ángulo tilt
    const foil = (u, y, half, ch, tilt, th) => {
      const n = 9, up = [], dn = [];
      for (let i = 0; i <= n; i++) {
        const s = (1 - Math.cos(Math.PI * i / n)) / 2, tk = th * (1.48 * Math.sqrt(s) - 0.63 * s - 1.76 * s * s + 1.42 * s * s * s - 0.51 * s * s * s * s), cam = -0.10 * ch * 4 * s * (1 - s);
        up.push([s, cam + tk * ch * 5]); dn.push([s, cam - tk * ch * 5]);
      }
      const P = up.concat(dn.reverse()).map(([s, e]) => { const x = ch / 2 - s * ch; return [X(u + x * Math.cos(tilt) + e * Math.sin(tilt)), y - x * Math.sin(tilt) + e * Math.cos(tilt)]; });
      b.grid(P.map((p) => [-1, -0.33, 0.33, 1].map((k) => [p[0], p[1], k * half])), LAC);
    };
    // ojo: faro redondo hundido; aro oscuro, cuenco apagado y un punto que no parpadea
    const eye = (u, v, q, r) => {
      const p = at(u, q * v, 0), p2 = at(u - 0.05, q * v, 0), fi = Math.atan2(p2[1] - p[1], p[0] - p2[0]), n = 18, tl = Math.PI / 2 - fi - 0.22;      // casi a ras de la chapa
      const x = p[0] + 0.010 * Math.sin(fi) + r * 0.10, y = p[1] + 0.012 + r * 0.14, z = p[2];
      const disc = (rr, dx, m) => b.grid([0, 1].map((k) => run(0, TAU, n, (a) => [x + dx - Math.sin(a) * rr * k * Math.sin(tl), y + Math.sin(a) * rr * k * Math.cos(tl), z + Math.cos(a) * rr * k])), m);
      b.line(run(0, TAU, n, (a) => [x + 0.012 - Math.sin(a) * r * 1.14 * Math.sin(tl), y + Math.sin(a) * r * 1.14 * Math.cos(tl), z + Math.cos(a) * r * 1.14]), 0.011, SAT);
      disc(r * 1.12, 0.004, HOLE); disc(r * 0.94, 0.012, M.bowl); disc(r * 0.42, 0.020, M.lamp);
    };
    // branquias: persianas sobre un hueco
    const louvre = (u0, u1, v0, v1, n, q) => {
      patch(u0, u1, v0, v1, 0.0025, HOLE, q, 6, 4);
      const st = (u1 - u0) / n;
      for (let i = 0; i < n; i++) b.grid([run(v0, v1, 4, (v) => at(u0 + st * (i + 0.95), q * v, 0.003)), run(v0, v1, 4, (v) => at(u0 + st * (i + 0.25), q * v, 0.022))], LAC);
    };
    // caverna: túnel de efecto suelo, negro, con labio que toma luz
    const cave = (z, rw, rh, dx, len, q) => {
      const arc = (k, u) => run(0, Math.PI, 14, (a) => [X(u), 0.095 + rh * k * Math.pow(Math.sin(a), 0.62), q * z + rw * k * Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.62)]);
      b.grid([arc(1, D.uT - dx), arc(0.96, D.uT + 0.10), arc(0.35, D.uT + len)], HOLE); b.line(arc(1.012, D.uT - dx - 0.004), 0.011, SAT);
    };
    const pipe = (x, y, z, r, len, up) => { b.rod([X(x), y, z], [X(x - len), y + (up || 0), z], r, SAT, 14); b.rod([X(x - len + 0.01), y + (up || 0), z], [X(x - len - 0.004), y + (up || 0) * 1.03, z], r * 0.80, HOLE, 14); };
    const bar = (y, z0, z1, h) => { for (const q of [-1, 1]) b.box(X(D.uT - 0.012), y, q * (z0 + z1) / 2, 0.014, h, z1 - z0, M.tail); };
    const hook = (u, y, z) => b.line(run(0, TAU, 10, (a) => [X(u) + 0.030 * Math.cos(a), y + 0.030 * Math.sin(a), z]), 0.008, SAT);

    // --- habitáculo ---
    b.box(X(1.8), 0.12, 0, 1.7, 0.02, 1.04, M.matte);
    for (const q of [-1, 1]) b.box(X(1.8), 0.38, q * 0.515, 1.64, 0.52, 0.012, M.matte);
    b.box(X(1.0), 0.40, 0, 0.012, 0.56, 1.03, M.matte);
    b.loft([sec(X(2.74), 0.52, 0.40, C(2.74) - 0.004, 0.98, 0.10), sec(X(2.60), 0.52, 0.40, C(2.60) + 0.004, 0.97, 0.12), sec(X(2.50), 0.505, 0.42, 0.650, 0.94, 0.16), sec(X(2.36), 0.505, 0.46, 0.640, 0.94, 0.2)], M.matte);

    // --- cabina: una ampolla de vidrio negro con el techo de chapa ---
    const u0 = D.T[0][0], u1 = D.T[D.T.length - 1][0], pw = D.lineal ? [0.62, 0.52] : [0.80, 0.70];
    const dome = (u, a, o) => {
      const y0 = Math.min(C(u), T(u)) - 0.03, cs = Math.cos(a), sn = Math.max(Math.sin(a), 0);
      return [X(u), y0 + (T(u) + o - y0) * Math.pow(sn, pw[0]), Math.sign(cs) * (Bw(u) + o) * Math.pow(Math.abs(cs), pw[1])];
    };
    const skin = (ua, ub, n, aa, ab, m, o, mt) => t.grid(run(ua, ub, n, (u) => run(aa, ab, m, (a) => dome(u, a, o))), mt);
    const RA = 0.98, uB = Math.max(u0, D.lineal ? 1.06 : 0.86);
    skin(uB, u1, 18, 0, Math.PI, 22, 0, M.smoke);
    skin(u0, uB, 10, 0, Math.PI, 22, 0.006, LAC);
    skin(uB - 0.01, 1.99, 7, RA, Math.PI - RA, 10, 0.006, LAC);
    for (const q of [-1, 1]) {
      const e = (a) => (q > 0 ? a : Math.PI - a);
      t.line(run(uB, 1.99, 8, (u) => dome(u, e(RA), 0.004)), 0.011, LAC);
      t.line(run(1.99, u1 - 0.10, 9, (u) => dome(u, e(RA - 0.66 * (u - 1.99) / (u1 - 2.09)), 0.003)), 0.017, LAC);        // parante grueso
      t.line(run(0.10, RA, 6, (a) => dome(1.28, e(a), 0.003)), 0.008, HOLE);        // ventanilla corrediza
      const y = T(2.42) - 0.09;
      t.box(X(2.36), y + 0.03, q * 0.735, 0.085, 0.085, 0.17, LAC); t.box(X(2.314), y + 0.03, q * 0.735, 0.006, 0.066, 0.145, M.smoke);
      t.rod([X(2.38), y + 0.02, q * 0.67], [X(2.44), H(2.44, 0.52), q * 0.52], 0.011, SAT, 6);
    }
    t.line(run(0, 1, 8, (k) => { const p = dome(u1 - 0.10 - 0.62 * k, Math.PI / 2 - 0.30 + 0.36 * k, 0.012); return p; }), 0.0065, SAT);      // limpiaparabrisas
    t.rod(dome(1.05, Math.PI / 2, 0), [X(0.98), T(1.05) + 0.17, 0], 0.005, SAT, 4);      // antena

    // visto de adentro: techo bajo, parantes gruesos, hombros
    const topL = (z) => [X(1.97 - 0.35 * z * z), 1.040 - 0.20 * z * z, z];
    c.line(run(-0.42, 0.42, 12, topL), 0.020, SAT);
    c.grid(run(0, 1, 3, (k) => run(-0.42, 0.42, 10, (z) => { const p = topL(z); return [p[0] - 0.8 * k, p[1] + 0.02 * k, z]; })), M.matte);
    for (const q of [-1, 1]) {
      const P = new THREE.CatmullRomCurve3([[1.90, 1.005, 0.42], [2.18, 0.90, 0.505], [2.48, 0.75, 0.535], [2.72, 0.625, 0.50]].map((p) => new THREE.Vector3(X(p[0]), p[1], q * p[2])));
      c.add(new THREE.TubeGeometry(P, 14, 0.018, 8, false), SAT);
      c.line([[X(2.56), 0.705, q * 0.545], [X(1.8), 0.70, q * 0.56], [X(1.0), 0.72, q * 0.54]], 0.020, SAT);
      c.box(X(1.8), 0.66, q * 0.545, 1.6, 0.10, 0.02, M.matte);
    }
    c.line(run(-0.46, 0.46, 8, (z) => [X(2.44 - 0.10 * z * z), 0.650 - 0.03 * z * z, z]), 0.007, SAT);

    if (id === 'guadana') {
      plan([[4.44, 0], [4.42, 0.45], [4.32, 0.78], [4.12, 0.965], [3.70, 0.975], [3.70, 0]], 0.046, 0.016, SAT);
      pin(run(-0.80, 0.80, 14, (z) => [X(4.445 - 0.19 * z * z * z * z - 0.03 * z * z), 0.062, z]));
      b.grid([[-0.40, 0.155], [0, 0.16], [0.40, 0.155]].map((p) => [[X(4.352), p[1], p[0]], [X(4.350), 0.085, p[0]]]), HOLE);       // boca angosta
      for (const q of [-1, 1]) {
        patch(3.83, 4.13, 0.60, 0.885, 0.003, HOLE, q, 6, 6); eye(3.97, 0.675, q, 0.066); eye(3.93, 0.815, q, 0.060);
        louvre(3.12, 3.46, 0.66, 0.86, 6, q);
        inset(0.62, 1.42, [0.52, 0.565], [0.34, 0.555], q, HOLE); b.line(run(0.62, 1.42, 6, (u) => flank(u, 0.52 + 0.045 * (u - 0.62) / 0.8, q, 0.006)), 0.007, SAT);      // toma NACA
        // rueda trasera tapada: disco apenas dibujado y sus tornillos
        gap(run(0.05, Math.PI - 0.05, 18, (a) => flank(PU.uR + 0.40 * Math.cos(a), 0.17 + 0.42 * Math.sin(a), q, 0.001)));
        gap(run(-1.0, 1.0, 10, (k) => flank(PU.uR + 0.40 * k, 0.17, q, 0.001)));
        plate([[-1.92, 0.40], [-0.70, 0.62], [-1.05, 0.80], [-1.62, 0.935], [-1.93, 0.935]], q * 0.765, 0.018, LAC);      // derivas bajas
        pin([[X(-0.72), 0.622, q * 0.765], [X(-1.05), 0.802, q * 0.765], [X(-1.62), 0.938, q * 0.765], [X(-1.93), 0.938, q * 0.765]]);
        cave(0.40, 0.30, 0.255, 0.10, 1.0, q);
        pipe(-1.60, 0.445, q * 0.115, 0.050, 0.20, 0);
      }
      foil(-1.80, 0.895, 0.756, 0.24, 0.05, 0.030);
      bar(0.505, 0.20, 0.745, 0.020); hook(4.40, 0.125, 0.52); hook(-1.80, 0.30, 0.0);
      louvre(-0.95, -0.35, 0.12, 0.40, 9, 1); louvre(-0.95, -0.35, 0.12, 0.40, 9, -1);
      gap(run(D.uT + 0.05, u0, 6, (u) => at(u, 0, 0.001)));
    } else if (id === 'verdugo') {
      plan([[4.52, 0], [4.52, 0.62], [4.46, 0.94], [4.34, 1.0], [3.68, 1.0], [3.68, 0]], 0.044, 0.018, SAT);
      pin(run(-0.94, 0.94, 14, (z) => [X(4.524 - 0.06 * sstep(0.6, 0.94, Math.abs(z))), 0.062, z]));
      b.grid(run(-0.46, 0.46, 6, (z) => [[X(4.236), 0.188, z], [X(4.232), 0.075, z]]), HOLE);
      for (const q of [-1, 1]) {
        plate([[4.50, 0.05], [4.34, 0.24], [4.02, 0.27], [4.02, 0.05]], q * 0.992, 0.014, SAT);      // cerco del labio
        for (const [u, y] of [[4.00, 0.36], [3.92, 0.49]]) b.box(X(u), y, q * 1.03, 0.30, 0.010, 0.10, SAT, 0.30);       // aletas
        inset(4.04, 4.17, [0.42, 0.33], [0.15, 0.15], q, HOLE, 0.003);
        patch(3.80, 4.15, 0.66, 0.945, 0.003, HOLE, q, 7, 6); eye(3.985, 0.735, q, 0.064); eye(3.975, 0.875, q, 0.064);
        louvre(3.05, 3.60, 0.67, 0.90, 9, q);
        // toma lateral enorme, detrás de la puerta, con su labio
        inset(0.80, 1.38, 0.60, 0.20, q, HOLE); b.box(X(1.40), 0.40, q * 1.012, 0.030, 0.44, 0.050, LAC, 0, q * 0.35); b.box(X(1.10), 0.40, q * 1.004, 0.62, 0.012, 0.016, SAT);
        louvre(0.02, 0.58, 0.67, 0.90, 9, q);
        plate([[-1.40, 0.30], [-0.70, 0.30], [-0.62, 0.78], [-0.86, 1.215], [-1.42, 1.215]], q * 0.985, 0.020, LAC);
        pin([[X(-0.62), 0.78, q * 0.985], [X(-0.86), 1.219, q * 0.985], [X(-1.42), 1.219, q * 0.985], [X(-1.42), 0.36, q * 0.985]]);
        plate([[-1.18, 0.98], [-0.86, 0.98], [-0.30, 0.62], [-0.72, 0.58]], q * 0.30, 0.020, SAT);        // soportes
        cave(0.49, 0.41, 0.365, 0.16, 1.25, q);
        for (const z of [0.33, 0.62]) plate([[-1.06, 0.06], [-0.55, 0.06], [-0.55, 0.36], [-1.0, 0.40]], q * z, 0.010, SAT);
        pipe(-0.76, 0.500, q * 0.105, 0.062, 0.26, 0.015);
      }
      foil(-1.05, 1.075, 0.975, 0.46, 0.16, 0.040); foil(-1.345, 1.165, 0.975, 0.17, 0.62, 0.034);
      bar(0.560, 0.24, 0.93, 0.026); hook(4.30, 0.13, 0.62); hook(-0.98, 0.42, 0.0);
      louvre(-0.72, -0.40, 0.10, 0.42, 5, 1); louvre(-0.72, -0.40, 0.10, 0.42, 5, -1);
    } else {
      plan([[4.34, 0], [4.34, 0.86], [4.24, 0.99], [3.68, 1.0], [3.68, 0]], 0.044, 0.020, SAT);
      pin(run(-0.86, 0.86, 4, (z) => [X(4.344), 0.064, z]));
      b.grid(run(-0.60, 0.60, 6, (z) => [[X(4.146), 0.285, z], [X(4.142), 0.090, z]]), HOLE); for (const y of [0.145, 0.205]) b.box(X(4.150), y, 0, 0.012, 0.008, 1.18, SAT);
      for (const q of [-1, 1]) {
        patch(3.76, 4.06, 0.62, 0.95, 0.003, HOLE, q, 6, 6); eye(3.925, 0.705, q, 0.072); eye(3.925, 0.865, q, 0.072);
        louvre(2.98, 3.58, 0.62, 0.92, 7, q);
        for (let i = 0; i < 5; i++) b.box(X(2.42 + i * 0.075), 0.43, q * 1.002, 0.030, 0.36, 0.022, i % 2 ? SAT : HOLE, 0.20);      // salida de aire detrás de la rueda
        inset(0.86, 1.50, 0.645, 0.25, q, HOLE); for (const y of [0.35, 0.45, 0.55]) b.box(X(1.18), y, q * 1.004, 0.64, 0.014, 0.020, SAT);
        b.box(X(1.52), 0.45, q * 1.015, 0.035, 0.42, 0.050, LAC);
        louvre(-0.02, 0.62, 0.62, 0.92, 7, q);
        plate([[-1.34, 0.26], [-0.86, 0.26], [-0.70, 0.79], [-0.98, 1.045], [-1.36, 1.045]], q * 0.985, 0.024, LAC);
        pin([[X(-0.70), 0.794, q * 0.985], [X(-0.98), 1.049, q * 0.985], [X(-1.36), 1.049, q * 0.985]]);
        cave(0.52, 0.36, 0.30, 0.10, 1.0, q);
        pipe(-0.92, 0.470, q * 0.155, 0.078, 0.30, 0.030);                      // dos escapes de turbo, a la vista
      }
      foil(-1.17, 0.985, 0.973, 0.38, 0.14, 0.050);
      bar(0.655, 0.10, 0.96, 0.030); hook(4.24, 0.16, 0.70); hook(-1.16, 0.36, 0.0);
      // joroba: toma del turbo detrás del techo, y capot con aletas
      const hump = [sec(X(1.30), 0.215, 0.98, 1.170, 0.90, 0.22), sec(X(1.05), 0.235, 0.86, 1.185, 0.86, 0.25), sec(X(0.35), 0.250, 0.70, 1.080, 0.74, 0.34), sec(X(-0.60), 0.200, 0.68, 0.860, 0.66, 0.4), sec(X(-0.98), 0.160, 0.68, 0.755, 0.66, 0.4)];
      t.loft(hump, LAC); t.box(X(1.303), 1.098, 0, 0.010, 0.105, 0.36, HOLE); t.box(X(1.306), 1.098, 0, 0.014, 0.105, 0.012, SAT);
      for (let i = 0; i < 6; i++) for (const q of [-1, 1]) t.box(X(0.10 - i * 0.13), 0.80 - i * 0.012, q * 0.30, 0.018, 0.075, 0.13, SAT);
    }
    const body = b.build(), top = t.build();
    return { body, top, inner: c.build(), full: merge([body.clone(), top.clone()], false) };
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

  function buildSteering(THREE, merge) {
    // plano XY mirando a +Z (hacia el piloto)
    const b = Builder(THREE, merge);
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
  NG.FILTERS = [{ id: 'limpio', nombre: 'Clean' }, { id: 'casco', nombre: 'Helmet' }, { id: 'retro', nombre: 'Broadcast \'89' }, { id: 'fosforo', nombre: 'Phosphor' }];
  for (const f of NG.FILTERS) f.name = f.nombre;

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
    #ifdef FOSFORO
      uniform sampler2D tPersist; uniform float uPersist, uGrille;
    #endif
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
      float r2 = dot(p, p), rc = 0.25 * (uAspect * uAspect + 1.0);
      vec2 uv = toUv(p * (1.0 + uBarrel * r2) / (1.0 + uBarrel * rc));
      vec4 t0 = texture2D(tDiffuse, uv), bl = texture2D(tBloom, uv);
      vec3 gl = bl.rgb * bl.a;             // el bloom se suma acá (antes eran dos pasadas más a resolución completa)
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
        c += (uTone * 0.55 + vec3(0.02, 0.09, 0.12)) * uFrame * (0.13 * exp(-sq((e - 1.012) / 0.0050)) + 0.022 * exp(-abs(e - 1.012) * 22.0));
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
        // halación cálida alrededor de las luces
        c += (texture2D(tGlow1, uv).rgb * 0.7 + texture2D(tGlow2, uv).rgb) * vec3(1.0, 0.72, 0.55) * uWarm * (1.0 - 0.3 * disp);
      #endif

      gl_FragColor = vec4(max(c, 0.0), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>

      #ifdef RETRO
        vec3 g = gl_FragColor.rgb;
        g = mix(vec3(dot(g, vec3(0.30, 0.59, 0.11))), g, 0.90) * vec3(1.13, 1.06, 1.00) + vec3(0.030, 0.026, 0.034) * (1.0 - g);
        // píxeles: celdas de uPitch x uPitch px fijas a la pantalla (franjas rojo-verde-azul a lo ancho, líneas a lo alto, una
        // sola grilla para las dos). De media vale 1: no oscurece. Los negros quedan lisos; en el display, algo más suave
        vec2 cell = gl_FragCoord.xy * 6.2831853 / uPitch;
        vec3 tri = 1.0 + 0.15 * uPix * cos(cell.x - vec3(0.0, 2.0943951, 4.1887902));
        float row = 1.0 + (0.17 * uPix + 0.5 * uLines) * cos(cell.y);
        g *= mix(vec3(1.0), tri * row, (1.0 - 0.25 * disp) * smoothstep(0.04, 0.20, max(g.r, max(g.g, g.b))));
        gl_FragColor.rgb = g;              // a pantalla completa: sin marco ni viñeta
      #endif
      #ifdef FOSFORO
        vec3 gm = 1.0 + uGrille * cos((gl_FragCoord.x + vec3(0.0, 1.0, 2.0)) * 2.0943951);
        gl_FragColor.rgb *= mix(vec3(1.0), gm, (1.0 - disp) * smoothstep(0.06, 0.30, max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b))));   // solo en lo iluminado: los negros quedan lisos
        float cx = roundBox(p, vec2(0.5 * uAspect, 0.5) - 0.004, 0.045);
        gl_FragColor.rgb *= (1.0 - smoothstep(-0.006, 0.003, cx)) * (1.0 - 0.22 * smoothstep(-0.22, 0.0, cx));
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
    };
    const mk = (fs, uniforms, defines) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, defines: defines || {}, depthTest: false, depthWrite: false });
    const mats = { limpio: mk(LENS_FS, u), casco: mk(LENS_FS, u, { CASCO: 1 }), retro: mk(LENS_FS, u, { RETRO: 1 }), fosforo: mk(LENS_FS, u, { FOSFORO: 1 }) };
    const rt = (w, h) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });

    // ojo: 1x1 que sigue despacio a la luz media del cuadro (bandas del bloom + imagen), acotado: nunca un destello
    const eye = [rt(1, 1), rt(1, 1)];
    const eyeMat = mk(`uniform sampler2D tDiffuse, tPrev; uniform float uK, uAmt; varying vec2 vUv;
      void main(){ float s = 0.0;
        for (int y = 0; y < 6; y++) for (int x = 0; x < 10; x++) s += min(dot(texture2D(tDiffuse, (vec2(float(x), float(y)) + 0.5) / vec2(10.0, 6.0)).rgb, vec3(0.3, 0.5, 0.2)), 1.0);
        float want = clamp(pow(0.075 / max(s / 60.0, 0.004), uAmt), 0.72, 1.30);
        gl_FragColor = vec4(mix(texture2D(tPrev, vec2(0.5)).r, want, uK)); }`,
    { tDiffuse: { value: bloom.renderTargetsVertical[3].texture }, tPrev: { value: null }, uK: { value: 1 }, uAmt: { value: 0.3 } });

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
    let id = 'limpio', fresh = true, W = 1, H = 1, flip = 0;
    const L = {
      enabled: true, needsSwap: false, clear: false, renderToScreen: false, dt: 0.016, speed: 0, u,
      get id() { return id; },
      set(next) {
        if (!mats[next]) next = 'limpio';
        if (next === id) return;
        if (id === 'fosforo') { per[0].dispose(); per[1].dispose(); }
        id = next; fresh = true; L.fit();
      },
      barrel() {
        if (id === 'retro') return fx.retroBarrel * 3.56 / (u.uAspect.value * u.uAspect.value + 1);      // misma curvatura en las esquinas con cualquier formato
        return id === 'casco' ? fx.visorBarrel : id === 'fosforo' ? fx.crtBarrel : 0;
      },
      fit() { if (id === 'fosforo') for (const t of per) t.setSize(Math.max(1, Math.round(W / 3)), Math.max(1, Math.round(H / 3))); },
      setSize(w, h) { W = Math.round(w); H = Math.round(h); u.uRes.value.set(W, H, 1 / W, 1 / H); u.uAspect.value = W / H; fresh = true; bloom.setSize(W, H); L.fit(); },
      dispose() { for (const t of eye.concat(per)) t.dispose(); for (const k in mats) mats[k].dispose(); eyeMat.dispose(); perMat.dispose(); bloom.dispose(); },
      render(r, write) {
        runBloom(r);
        const a = flip, b = flip = 1 - flip;
        if (id === 'casco') {
          eyeMat.uniforms.tPrev.value = eye[a].texture; eyeMat.uniforms.uAmt.value = fx.eye;
          eyeMat.uniforms.uK.value = fresh ? 1 : 1 - Math.exp(-L.dt / 1.1);
          pass(r, eyeMat, eye[b]); u.tEye.value = eye[b].texture;
        } else if (id === 'fosforo') {
          const D = perMat.uniforms.uDecay.value;
          if (fresh) D.set(0, 0, 0); else D.set(Math.exp(-L.dt / fx.decayR), Math.exp(-L.dt / fx.decayG), Math.exp(-L.dt / fx.decayB));
          perMat.uniforms.tPrev.value = per[a].texture;
          pass(r, perMat, per[b]); u.tPersist.value = per[b].texture;
        }
        fresh = false;
        const k = L.speed;
        u.uBarrel.value = L.barrel();
        u.uStreak.value = fx.streak * k; u.uChroma.value = fx.chroma * k; u.uCA.value = id === 'casco' ? 0.0022 : 0;
        u.uFrame.value = fx.visorFrame; u.uReflex.value = fx.visorReflex * (L.inside ? 1 : 0.4);
        u.uSoft.value = fx.retroSoft; u.uBleed.value = fx.retroChroma; u.uWarm.value = fx.retroGlow; u.uLines.value = fx.retroLines; u.uPix.value = fx.retroMask; u.uPitch.value = Math.max(3, Math.round(H / 290));
        u.uPersist.value = fx.persist; u.uGrille.value = fx.mask;
        pass(r, mats[id], L.renderToScreen ? null : write);
      },
    };
    return L;
  }

  // =====================================================================
  // Texto de píxeles (NG.PIX, fuente.js). Las medidas se leen al momento: la fuente puede cambiar.
  // =====================================================================
  const INK = { cyan: '#35e2f5', white: '#ece8da', orange: '#ff8a2a', red: '#ff3a26', dim: '#2f9fb4' };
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
  // Menú dentro del mundo: planos de luz sujetos a la cámara, dibujados en la misma escena. Pasan por el bloom y por el
  // filtro como todo lo demás. Las texturas se redibujan solo cuando cambia `rev`; el foco y el medidor se mueven por uniforms.
  // Unidades: 1 = medio alto de pantalla. Los paneles se arman en celdas de fuente (CELL).
  // =====================================================================
  function createMenu(THREE, renderer, scene) {
    const CELL = 0.0076, CW = 200, K = 4;       // tamaño de celda, celdas de ancho del panel, px de textura por celda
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
    const TEXT = 'uniform sampler2D uT; uniform float uGain; void main(){ vec4 t = texture2D(uT, vUv); gl_FragColor = vec4(t.rgb * uGain, t.a) * uA; }';
    const text = (s, gain) => mk(TEXT, { uT: { value: s.t }, uGain: { value: gain } });

    // fondo atenuado (pausa y calibración): baja la exposición de la escena, no la tapa
    const dimM = mk('uniform float uDim; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, mix(1.0, uDim, uA)); }', { uDim: { value: 0.4 } }, true);
    const dim = plane(root, 1, 1, dimM, 900); dim.scale.set(12, 8, 1); dim.position.z = -0.5;

    // placa: azul profundo translúcido que se pierde hacia el centro, con filo cian a la izquierda y renglones tenues
    const plateM = mk(`uniform float uSoft; uniform vec2 uCells;
      void main(){
        vec2 p = vUv * uCells; float x = vUv.x, y = min(vUv.y, 1.0 - vUv.y);
        float body = mix(1.0, 1.0 - smoothstep(0.84, 1.0, x), uSoft) * smoothstep(0.0, 0.02, y);
        float edge = exp(-abs(p.x - 1.5) * 1.6) + (1.0 - uSoft) * exp(-abs(uCells.x - p.x - 1.5) * 1.6);
        float ends = exp(-min(p.y, uCells.y - p.y) * 1.8) * mix(1.0, 1.0 - smoothstep(0.1, 0.95, x), uSoft);
        gl_FragColor = vec4(vec3(0.0022, 0.0075, 0.0165) * body + vec3(0.02, 0.36, 0.44) * (edge * 0.75 + ends * 0.55), 0.93 * body + 0.05 * edge) * uA;
      }`, { uSoft: { value: 1 }, uCells: { value: new THREE.Vector2(CW, 200) } });
    const PW = CW * 1.13, plate = plane(left, PW, 200, plateM, 910);

    const title = sheet(CW, HT), titleM = text(title, 0.80), titleO = plane(left, CW, HT, titleM, 940);
    const MAXE = 40; let entH = 16;              // renglones como máximo; alto de renglón en celdas
    const tower = sheet(CW, MAXE * 15);
    const towerM = mk(`uniform sampler2D uT; uniform float uTop, uView, uGain, uTot; uniform vec2 uEdge;
      void main(){
        float v = uTop + (1.0 - vUv.y) * uView;                 // renglones visibles: ventana sobre la textura
        vec4 t = v < 0.0 || v > uTot ? vec4(0.0) : texture2D(uT, vec2(vUv.x, 1.0 - v / uTot));
        float f = mix(1.0, smoothstep(0.0, 0.09, 1.0 - vUv.y), uEdge.x) * mix(1.0, smoothstep(0.0, 0.09, vUv.y), uEdge.y);
        gl_FragColor = vec4(t.rgb * uGain, t.a) * uA * f;
      }`, { uT: { value: tower.t }, uTop: { value: 0 }, uView: { value: 1 }, uTot: { value: 1 }, uGain: { value: 1.05 }, uEdge: { value: new THREE.Vector2() } });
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
        vec3 k = abs(c) > 0.7 ? vec3(1.0, 0.25, 0.03) : vec3(0.036, 0.76, 0.92);
        gl_FragColor = vec4(k * mix(0.07, 1.1, on), 0.6) * seg * uA; }`, { uLevel: { value: 0 } });
    const meterO = plane(mid, MW - 40, 12, meterM, 945);

    const M = { rev: null, screen: '', focus: 0, key: '', meterY: 70, bar: 0, barV: 0, top: 0, topV: 0, view: 8, a: 0, t: 0, entry: [], level: 0, jump: true };
    const clear = (s) => s.g.clearRect(0, 0, s.c.width, s.c.height);
    const spring = (o, k, want, dt, w) => { const v = k + 'V', e = o[k] - want, d = Math.exp(-w * dt), b = o[v] + w * e; o[k] = want + (e + b * dt) * d; o[v] = (o[v] - w * b * dt) * d; };
    // los textos llegan en mayúsculas; los nombres de modelo recuperan su x chica (FFX4 -> FFx4, mismo ancho)
    const T = (s, str, x, y, sc, col, o) => pixText(s.g, String(str).replace(/\b([A-Z])\1X(\d{1,2})\b/g, '$1$1x$2'), x * K, y * K, sc * K, col, o);      // todo en celdas

    function drawTitle(m) {
      clear(title);
      const name = m.title || 'FFx4', sc = pixFit(name, 118, 26, { bold: true });
      T(title, name, PAD, 4, sc, INK.white, { bold: true });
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
        T(tower, lab, PAD + 6, y + dy, sc, on ? INK.white : '#c9cfc8', o);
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
        if (y1 + ls.length * st > HD && k > 0.6) continue;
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
        calib.g.fillStyle = on ? '#c4470f' : '#0d3440'; calib.g.fillRect(x * K, (MH - 18) * K, bw[i] * k * K, 15 * K);
        T(calib, r.label || '', x + bw[i] * k / 2, MH - 15 + (1 - k) * H / 2, k, on ? INK.white : INK.cyan, { align: 'center', bold: on });
        x += (bw[i] + 6) * k;
      });
      calib.t.needsUpdate = true;
    }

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
      M,
      // cuánto se ve (0..1): la usa la lente para apagar estrías y túnel
      get amount() { return M.a; },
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
        M.a = clamp(M.a + (on ? dt / 0.30 : -dt / 0.36), 0, 1);
        if (!M.t && on) M.a = 1;                                   // al abrir el juego ya está puesto
        root.visible = M.a > 0;
        if (!root.visible) { M.rev = null; return; }
        M.t += dt;
        const e = M.a * M.a * (3 - 2 * M.a), A = cam.aspect, isC = M.screen === 'calib', z = 1 / Math.tan(vfov * Math.PI / 360);
        root.position.copy(cam.position); root.quaternion.copy(cam.quaternion);
        left.visible = !isC; mid.visible = isC;
        dimM.uniforms.uDim.value = M.screen === 'menu' ? 1 : isC ? 0.30 : 0.42; dimM.uniforms.uA.value = e;
        for (const q of [plateM, titleM, towerM, barM, detailM, mplateM, calibM, meterM]) q.uniforms.uA.value = e;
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
        M.view = Math.min(E.length, Math.floor(rowsH / entH));
        const top = clamp(at - (M.view - 1) / 2, 0, E.length - M.view);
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
        const pz = M.screen === 'pause', th = 0.13 * z / 2.4, go = on ? 0 : 1 - e;       // entra fundiéndose en su lugar; solo al irse sale volando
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
    const HW = track.halfWidth || 7, WD = track.wallDist || 14, DS = track.ds || 2;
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
    const composer = new addons.EffectComposer(renderer, new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, depthBuffer: false }));
    const bloom = new addons.UnrealBloomPass(new THREE.Vector2(16, 16), O.bloomStrength, O.bloomRadius, O.bloomThreshold);
    composer.addPass({
      enabled: true, needsSwap: false, clear: true, renderToScreen: false, dispose() { msRT.dispose(); },
      setSize(w, h) { msRT.setSize(w, h); },
      render(r) { r.setRenderTarget(msRT); r.render(scene, camera); },
    });
    // umbral suave: con el escalón original las líneas finas "saltan" al cruzarlo
    if (bloom.highPassUniforms && bloom.highPassUniforms.smoothWidth) bloom.highPassUniforms.smoothWidth.value = 0.65;
    const glow = new THREE.Color(0x1f7dff);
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
          c += (uGlow * 0.7 + vec3(0.02, 0.10, 0.16)) * g * 0.065 * uStars;
          c += (uGlow * 0.6 + vec3(0.05, 0.22, 0.32)) * (0.30 * ngLine(d.y, 0.0013, w) + 0.05 * exp(-abs(d.y) * 160.0)) * uStars;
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
          vec3 c = vec3(0.0010, 0.0017, 0.0046);
          c += uGlow * vec3(0.55, 0.85, 1.0) * (grid(p, 25.0, 0.012, w) * 0.16 + grid(p, 100.0, 0.007, w) * 0.55
             + grid(p, 500.0, 0.0052, w) * 1.15 + 0.014 * (exp(-q5.x * 0.055) + exp(-q5.y * 0.055)));
          float F = pow(1.0 - clamp(-I.y, 0.0, 1.0), 6.0);
          c += ngSky(vec3(I.x, -I.y, I.z)) * F * 0.45;
          c = mix(c, ngSky(I), ngFog(dist));
          gl_FragColor = vec4(max(c + ngDither(gl_FragCoord.xy), 0.0), 1.0);
        }`,
    }));
    floor.frustumCulled = false; floor.renderOrder = -20;
    scene.add(floor);

    // ---------- pista: materiales ----------
    const roadMats = pair(() => ({
      side: THREE.FrontSide,
      defines: { HW: HW.toFixed(2), WD: WD.toFixed(2) },
      vertexShader: `
        attribute vec4 aT;  // s local, d, kap, trazada
        attribute vec3 aR;  // vector derecha
        attribute vec3 aU;  // normal de la pista
        attribute vec2 aK;  // piano izq, der
        attribute vec3 aC; attribute float aS;
        uniform float uS;
        varying vec4 vT; varying vec2 vK; varying vec3 vR, vU, vC, vW; varying float vS;
        void main(){ vT=aT; vR=aR; vU=aU; vK=aK; vC=aC; vS = aS - uS; vec4 w = modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + ARC + `
        uniform float uBlurS;
        varying vec4 vT; varying vec2 vK; varying vec3 vR, vU, vC, vW; varying float vS;
        float h2(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 57.31); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          float x0 = mod(i.x, 128.0), x1 = mod(i.x + 1.0, 128.0);
          return mix(mix(h2(vec2(x0,i.y)), h2(vec2(x1,i.y)), f.x), mix(h2(vec2(x0,i.y+1.0)), h2(vec2(x1,i.y+1.0)), f.x), f.y); }
        void main(){
          float s = vT.x, d = clamp(vT.y, -WD, WD), a = abs(d);
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          // lo transversal se funde con la velocidad (obturador largo): nada pasa titilando a 5-20 Hz
          float wd = fwidth(vT.y), ws0 = fwidth(s), ws = ws0 + uBlurS * 2.0, wk = ws0 + uBlurS * 3.5;
          vec3 cyan = vec3(0.045, 0.80, 1.0);
          float road = 1.0 - clamp((a - HW) / max(wd, 1e-4) + 0.5, 0.0, 1.0);

          // asfalto: grano, juntas, y la huella de goma sobre la trazada
          float grainFade = 1.0 - smoothstep(0.10, 0.50, max(ws, wd));
          float g = grainFade > 0.0 ? (vn(vec2(s*2.0, d*2.0 + 40.0)) - 0.5) * grainFade : 0.0;
          float rub = exp(-sq((d - vT.w) / 1.25));
          vec3 asph = vec3(0.0062, 0.0074, 0.0105) * (1.0 + 0.9*g) * (1.0 - 0.52*rub);
          asph += vec3(0.05, 0.14, 0.20) * (0.95 * ngCov(s/8.0, 0.012, ws/8.0) + 0.34 * ngCov((d+HW)/(HW*0.5), 0.0075, wd/(HW*0.5)) * step(a, HW-0.6));

          // escape
          vec3 run = vec3(0.0012, 0.0017, 0.0040);
          run += vC * (0.17 * ngCov(s/4.0, 0.014, ws/4.0) + 0.17 * ngCov((a-HW)/3.0, 0.014, wd/3.0));
          run += vC * 0.030 * exp(-(WD - a) * 0.75);
          vec3 c = mix(run, asph, road);

          // reflejos: cielo + línea de las paredes sobre el asfalto, en la terna de la pista (considera la curvatura)
          vec3 Up = normalize(vU), Rt = normalize(vR), Fw = cross(Up, Rt);
          float ry = max(-dot(I, Up), 1e-3), t = 1.1 / ry;
          float F = 0.02 + 0.75 * pow(max(1.0 - ry, 0.0), 5.0);
          float gloss = mix(0.35, 1.0 + 0.45*rub, road) * (1.0 + 0.5*g);
          c += ngSky(normalize(reflect(I, Up))) * F * 0.55 * gloss;
          float fw = dot(I, Fw) * t;
          float lat = d + dot(I, Rt) * t - 0.5 * vT.z * fw * fw;
          float sg = 0.35 + 0.050 * t;
          float q = (WD - abs(lat)) / sg;
          c += vC * exp(-q*q) * (0.35 / sg) * F * 0.95 * gloss * exp(-t / 110.0);

          // línea de borde + derrame de luz
          float e = a - (HW - 0.12);
          float hw = 0.075 + dist * 0.00042;
          float soft = 0.5 + 0.5 * smoothstep(2.0, 16.0, dist);   // pegada al auto ocupa mucha pantalla: más tenue, para que no destelle al asomar
          c += cyan * (1.75 * soft * ngLine(e, hw, wd) + 0.026 * exp(-abs(e) * 1.9));

          // pianos
          float kv = d > 0.0 ? vK.y : vK.x;
          if (kv > 0.01) {
            float w0 = HW + 0.10, w1 = w0 + 1.15 * kv;
            float m = ngLine(a - 0.5*(w0+w1), 0.5*(w1-w0), wd);
            float seg = ngCov(s/4.0, 0.5, wk/4.0);
            float ridge = 0.72 + 0.28 * smoothstep(w1, w0, a);
            vec3 warm = mix(vec3(0.050, 0.014, 0.004), vec3(1.0, 0.27, 0.035) * 0.92, seg) * ridge * (0.3 + 0.7 * soft);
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
      defines: { WD: WD.toFixed(2) },
      vertexShader: `
        attribute vec3 aT; attribute vec3 aC; attribute float aS;   // aT = s local, d, h
        uniform float uS;
        varying vec3 vT, vC, vW; varying float vS;
        void main(){ vT=aT; vC=aC; vS = aS - uS; vec4 w = modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + ARC + `
        uniform float uBlurS;
        varying vec3 vT, vC, vW; varying float vS;
        void main(){
          vec3 I = vW - cameraPosition; float dist = length(I); I /= dist;
          float a = min(abs(vT.y), WD + 0.35), h = vT.z, wd = fwidth(vT.y) + 1e-4, wh = fwidth(h) + 1e-4;
          float ws = fwidth(vT.x) + uBlurS * 2.0, lw = 0.055 + dist * 0.00042;
          vec3 N = normalize(cross(dFdx(vW), dFdy(vW)) + 1e-9); if (dot(N, I) > 0.0) N = -N;
          float nv = clamp(-dot(N, I), 0.0, 1.0);
          vec3 c = vec3(0.0030, 0.0042, 0.0085) * (0.9 - 0.35 * N.y);
          c += ngSky(reflect(I, N)) * (0.05 + 0.6 * pow(1.0 - nv, 4.0)) * 0.7;
          float mid = 1.0 - smoothstep(6.3, 6.7, a);
          c += vC * ngCov(vT.x / 8.0, 0.014, ws / 8.0) * mix(0.75, 0.38, mid);
          c += vC * (0.95 * ngLine(a - 6.5, lw, wd) + 0.40 * ngLine(a - 0.8, lw * 0.7, wd));
          c += vC * 0.022 * (exp(-abs(a - 6.5) * 0.9) + exp(-(WD + 0.35 - a) * 0.8));
          c += mix(vC, vec3(0.75, 0.92, 1.0), 0.25) * step(WD + 0.2, a) * ngLine(h + 0.24, 0.05 + dist * 0.00042, wh)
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
          vec3 c = vC * (fill + seam) * in1 + mix(vC, vec3(0.75, 0.92, 1.0), 0.30) * line * 1.55;
          gl_FragColor = vec4(c * (1.0 - ngFog(dist)) * ngArc(vS), 1.0);
        }`,
    });

    // ---------- pista: tramos en anillo reutilizable ----------
    const WE = WD + 0.35;                    // la losa sobresale apenas de la pared
    const half = [0.9, 2.5, 4.1, 5.6, HW, HW + 1.6, WD - 2.7, WD];     // columnas angostas: con torsión el cuadrilátero se dobla
    const cols = half.slice().reverse().map((v) => -v).concat(half), NC = cols.length;
    // perfil del vientre, de derecha a izquierda (así las caras miran para afuera): [d, h]
    const BEL = [[WD, 0], [WE, 0], [WE, -0.48], [6.5, -1.7], [-6.5, -1.7], [-WE, -0.48], [-WE, 0], [-WD, 0]], NV = BEL.length;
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
      const R = CHUNK * DS * 0.5 + WD + 5;               // esfera centrada en la mitad del tramo
      const road = new THREE.Mesh(mkGeo(roadIndex, ROWS * NC, { aT: 4, aR: 3, aU: 3, aK: 2, aC: 3, aS: 1 }, R), roadMats[0]);
      const belly = new THREE.Mesh(mkGeo(belIndex, ROWS * NV, { aT: 3, aC: 3, aS: 1 }, R), bellyMats[0]);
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
        const kl = kerb(k, -1), kr = kerb(k, 1);
        sector(s, _col);
        for (let i = 0; i < NC; i++) {
          const n = j * NC + i, d = cols[i];
          put3(g.position.array, n, x + f.rx * d, y + f.ry * d, z + f.rz * d);
          T[n * 4] = j * DS; T[n * 4 + 1] = d; T[n * 4 + 2] = kp; T[n * 4 + 3] = ln;
          put3(g.aR.array, n, f.rx, f.ry, f.rz); put3(g.aU.array, n, f.ux, f.uy, f.uz); put3(g.aC.array, n, _col.r, _col.g, _col.b);
          K[n * 2] = kl; K[n * 2 + 1] = kr; g.aS.array[n] = s;
        }
        for (let i = 0; i < NV; i++) {
          const n = j * NV + i, d = BEL[i][0], h = BEL[i][1];
          put3(b.position.array, n, x + f.rx * d + f.ux * h, y + f.ry * d + f.uy * h, z + f.rz * d + f.uz * h);
          put3(b.aT.array, n, j * DS, d, h); put3(b.aC.array, n, _col.r, _col.g, _col.b); b.aS.array[n] = s;
        }
        for (let q = 0; q < 2; q++) for (let i = 0; i < 2; i++) {
          const n = q * ROWS * 2 + j * 2 + i, d = q ? WD : -WD, h = i * WALL_T;
          put3(w.position.array, n, x + f.rx * d + f.ux * h, y + f.ry * d + f.uy * h, z + f.rz * d + f.uz * h);
          w.aT.array[n * 2] = j * DS; w.aT.array[n * 2 + 1] = h; w.aS.array[n] = s;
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
      void main(){
        vM = aMat;
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix; vC = iCol; vB = iBrake; vU = normalize(m[1].xyz); vR = normalize(m[2].xyz);
        #else
          vC = uCol; vB = uBrake; vU = uUp; vR = uSide;
        #endif
        vec4 w = m * vec4(position, 1.0);
        vN = mat3(m) * normal; vH = (m * vec4(${(1.45 + AX_R).toFixed(3)}, 0.80, 0.0, 1.0)).xyz;      // casco
        #ifdef RING
          float grow = 10.0;
        #else
          float grow = 0.07;
        #endif
        // las líneas de luz nunca bajan de ~2 px: más finas se cortan en guiones que caminan
        w.xyz += vN * max(vM.y, 0.0) * min(distance(w.xyz, cameraPosition) * 0.0009, grow);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`;
    // luz ambiente estilizada, compartida por carrocería y ruedas. "Arriba" (up) y "costado" (sd) son los de la pista
    const LIT = `
      vec3 ngLit(vec3 N, vec3 V, float alb, float gloss, vec3 up, vec3 sd) {
        float nv = clamp(dot(N, V), 0.0, 1.0);
        vec3 R = reflect(-V, N);
        float ru = dot(R, up);
        vec3 amb = mix(vec3(0.012, 0.038, 0.062), vec3(0.15, 0.22, 0.38), dot(N, up)*0.5+0.5);
        amb += uGlow * (0.55 * max(N.x, 0.0) + 0.12) + vec3(0.02, 0.10, 0.13) * abs(dot(N, sd));
        float F = 0.05 + 0.80 * pow(1.0 - nv, 4.0);
        vec3 env = ngSky(R) * 1.6 + vec3(0.30, 0.46, 0.70) * 0.22 * exp(-sq((ru - 0.62) / 0.20));
        env *= smoothstep(-0.25, 0.10, ru);
        env += vec3(0.02, 0.10, 0.13) * 0.45 * exp(-sq((ru + 0.06) / 0.10)) * abs(dot(R, sd));
        return alb * amb + env * gloss * (F + 0.10);
      }`;
    const CAR_FS = COMMON + LIT + `
      uniform float uAcc, uShow;
      varying vec4 vM; varying vec3 vN, vW, vC, vU, vR, vH; varying float vB;
      // laca casi negra: la forma la cuentan los reflejos. Las luces de la pista (canto de la pared y borde del asfalto) son
      // rectas infinitas a los costados: se busca a qué altura las cruza el rayo reflejado, y resbalan por la chapa
      vec3 ngLac(vec3 N, vec3 V, float alb, float gloss, vec3 up, vec3 sd, vec3 col) {
        float nv = clamp(dot(N, V), 0.0, 1.0); vec3 R = reflect(-V, N);
        float ru = dot(R, up), rs = abs(dot(R, sd)), F = 0.045 + 0.955 * pow(1.0 - nv, 5.0), h = ru / max(rs, 0.04) * 8.0, sideOn = smoothstep(0.04, 0.30, rs);
        float w = 0.10 + fwidth(h) * 0.6;
        vec3 lc = mix(uGlow * 2.0, vec3(0.42, 0.78, 0.95), 0.45);
        vec3 env = ngSky(R) * 2.4 * smoothstep(-0.12, 0.06, ru);
        env += lc * sideOn * (exp(-sq((h - 0.95) / w)) * min(1.0, 0.16 / w) + 0.10 * exp(-sq((h - 0.8) / 1.3)) + 0.55 * exp(-sq((h + 0.75) / (w * 1.4))) * min(1.0, 0.16 / w));
        env += vec3(0.34, 0.50, 0.70) * 0.42 * exp(-sq((ru - 0.70) / 0.16));      // claridad alta y pareja: modela lomos y techos
        env += col * 0.035 * smoothstep(0.0, -0.35, ru);                          // su propia luz en el asfalto
        return vec3(0.5, 0.75, 1.0) * alb * (0.10 + 0.12 * max(dot(N, up), 0.0)) + env * gloss * F;
      }
      void main(){
        vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
        vec3 N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
        vec3 c = vM.z < -0.5 ? ngLac(N, V, vM.x, vM.w, vU, vR, vC) : ngLit(N, V, vM.x, vM.w, vU, vR);
        #ifndef RING
        if (vM.z < -1.5) {
          // vidrio oscuro: detrás se adivina el casco (esfera trazada en el shader, con su paralaje; sin transparencias)
          vec3 o = vW - vH; float b = dot(o, -V), q = b * b - dot(o, o) + 0.0196, F = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
          if (q > 0.0 && b < 0.0) {
            vec3 n = normalize(o + V * (b + sqrt(q)));             // o - V·t, t = -b - raíz
            float up = dot(n, vU), fw = dot(n, cross(vU, vR));
            float visor = smoothstep(-0.12, -0.04, up) * (1.0 - smoothstep(0.34, 0.42, up)) * smoothstep(0.05, 0.25, fw);
            vec3 h = vec3(0.034, 0.042, 0.050) * (0.35 + 0.65 * max(up, 0.0)) + vC * 0.05 * ngLine(up - 0.52, 0.045, 0.02);
            h = mix(h, vec3(0.002, 0.003, 0.004) + vec3(0.10, 0.15, 0.20) * exp(-sq((up - 0.22) / 0.06)), visor);
            c += h * (1.0 - F) * smoothstep(0.0, 0.004, q) * 1.5;
          }
        }
        #endif
        float acc = uAcc;
        #ifdef RING
          acc *= mix(0.22, 1.0, smoothstep(12.0, 75.0, dist));   // se apaga al acercarse: que al salir de cuadro no dé un salto de luz
        #endif
        c += vC * max(vM.y, 0.0) * acc + vC * min(vM.w, 1.0) * 0.004;
        c += vec3(0.80, 0.93, 1.0) * max(-vM.y, 0.0) * 1.5;      // faros: luz fija
        #ifndef RING
          c += vec3(1.0, 0.020, 0.012) * max(vM.z, 0.0) * mix(0.75, 5.0, vB);
        #endif
        #ifdef OWN
          if (uShow > 0.0) {
            // vidriera (menú): dos paneles de luz largos arriba y a los costados, que dibujan la carrocería al girar
            vec3 r = reflect(-V, N); float ru = dot(r, vU), rs = dot(r, vR), fr = 0.10 + 0.90 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
            float band = exp(-sq((ru - 0.80) / 0.13)) + 0.8 * exp(-sq((abs(rs) - 0.86) / 0.10)) * smoothstep(0.0, 0.25, ru);
            if (vM.z < -0.5) fr = 0.05 + 0.95 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);      // chapa negra: el panel apenas la roza
            c += uShow * (vM.z < -1.5 ? 0.45 : vM.z < -0.5 ? 1.25 * vM.w : min(vM.w, 1.2)) * (vec3(0.55, 0.80, 1.0) * band * fr * 0.85 + vec3(0.010, 0.017, 0.026) * (vM.z < -0.5 ? 0.16 : 1.0) * (0.4 + 0.6 * max(dot(N, vU), 0.0)));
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
    const carMat = (col, ring) => mat({
      vertexShader: CAR_VS, fragmentShader: CAR_FS, side: THREE.DoubleSide,
      defines: ring ? { RING: 1 } : col === null ? {} : { OWN: 1 }, transparent: !!ring,
      uniforms: col === null ? { uAcc: { value: 1.55 } } : { uAcc: { value: 1.55 }, uCol: { value: new THREE.Color(col) }, uBrake: { value: 0 } },
    });

    // Carrocerías: cada una se arma la primera vez que hace falta y queda guardada (son 5: cambiar no acumula memoria).
    const MAXC = 64;                       // rivales máx. (el menú ofrece hasta 48)
    const kits = {}, LMPS = DEFS.filter((d) => d.clase === 'lmp'), rMat = carMat(null);
    function kit(def) {
      let k = kits[def.id];
      if (!k) {
        const g = def.heavy ? buildHeavy(THREE, addons.mergeGeometries, AX_R, def) : def.clase === 'lmp' ? buildProto(THREE, addons.mergeGeometries, AX_R, def.id) : buildCar(THREE, addons.mergeGeometries, AX_R);
        k = kits[def.id] = { def, geo: g, rivals: null, n: 0, xf: def.uF === null ? AX_F : def.uF + AX_R, xr: def.uR + AX_R };
      }
      return k;
    }
    function rivalKit(def) {
      const k = kit(def);
      if (!k.rivals) k.rivals = inst(k.geo.full, rMat, MAXC, { iCol: 3, iBrake: 1 });
      return k;
    }
    const pMat = carMat(0x9fefff);
    const player = new THREE.Group();
    const pBody = new THREE.Mesh(new THREE.BufferGeometry(), pMat), pTop = new THREE.Mesh(pBody.geometry, pMat), pInner = new THREE.Mesh(pBody.geometry, pMat);
    pBody.frustumCulled = pTop.frustumCulled = pInner.frustumCulled = false;
    player.add(pBody, pTop, pInner);
    scene.add(player);
    let pKit = null;
    const grid = [];                       // carrocerías que usan los rivales
    function setBody(id) {
      const def = DEFS.find((d) => d.id === id) || DEFS[0];
      if (pKit && pKit.def === def) return;
      pKit = kit(def);
      pBody.geometry = pKit.geo.body; pTop.geometry = pKit.geo.top;
      if (pKit.geo.inner) pInner.geometry = pKit.geo.inner;
      const lmp = def.clase === 'lmp';
      for (const k in kits) { kits[k].n = 0; if (kits[k].rivals) kits[k].rivals.count = 0; }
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
        attribute vec3 iCol; attribute vec2 iSpin;
        varying vec3 vL, vN, vNl, vW, vC, vU, vR; varying vec2 vS; varying float vO;
        void main(){ vO = gl_InstanceID < 4 ? 0.0 : 1.0; vL = position; vNl = normal; vC = iCol; vS = iSpin;
          mat4 m = modelMatrix * instanceMatrix; vec4 w = m * vec4(position,1.0);
          vU = normalize(m[1].xyz); vR = normalize(m[2].xyz);
          vN = mat3(m) * normal; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: COMMON + LIT + `
        varying vec3 vL, vN, vNl, vW, vC, vU, vR; varying vec2 vS; varying float vO;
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
          if (r > 0.345) alb *= 0.80 + 0.45 * ngCov(turn * 18.0, 0.5, w * 18.0);
          vec3 c = ngLit(N, V, alb, gl, vU, vR);
          c += vC * 1.45 * ngLine(r - 0.236, 0.0075, px) * step(0.3, abs(vL.z));
          c += vC * 0.16 * ngLine(r - 0.300, 0.0030, px) * face;
          c = mix(c, ngSky(-V), ngFog(dist));
          gl_FragColor = vec4(c, vO);
        }`,
    }), (MAXC + 1) * 4, { iCol: 3, iSpin: 2 });

    // ---------- charco de luz bajo cada auto (se dobla con la pista: iBend = curvatura vertical, torsión) ----------
    const poolGeo = new THREE.PlaneGeometry(9.5, 5.6, 8, 2); poolGeo.rotateX(-Math.PI / 2);
    const pools = inst(poolGeo, mat({
      depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: DECAL + `attribute vec3 iCol; attribute float iBrake; attribute vec2 iBend; varying vec2 vP; varying vec3 vC, vW; varying float vB;
        void main(){ vP = position.xz; vC = iCol; vB = iBrake;
          vec3 p = position; p.y += 0.03 + 0.5 * iBend.x * p.x * p.x + iBend.y * p.x * p.z;
          vec4 w = modelMatrix*instanceMatrix*vec4(p,1.0); vW = w.xyz; gl_Position = projectionMatrix*ngDecal(viewMatrix*w); }`,
      fragmentShader: COMMON + `varying vec2 vP; varying vec3 vC, vW; varying float vB;
        void main(){
          vec2 q = abs(vP) - vec2(2.3, 0.7); float d = length(max(q, 0.0)), dist = length(vW - cameraPosition);
          float fade = smoothstep(4.75, 3.2, abs(vP.x)) * smoothstep(2.8, 1.6, abs(vP.y)) * (1.0 - smoothstep(500.0, 900.0, dist));
          vec3 c = vC * 0.085 * exp(-d * 1.7);
          vec2 t = vP - vec2(-3.1, 0.0);
          c += vec3(1.0, 0.02, 0.012) * mix(0.04, 0.26, vB) * exp(-dot(t, t) * 1.1);
          gl_FragColor = vec4(c * fade * (1.0 - ngFog(dist)), 1.0);
        }`,
    }), MAXC + 1, { iCol: 3, iBrake: 1, iBend: 2 });
    pools.renderOrder = -10;

    // ---------- halo de la luz trasera (tamaño mínimo en píxeles: visible de lejos sin titilar) ----------
    const halos = inst(new THREE.PlaneGeometry(2, 2), mat({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: COMMON + `attribute vec3 iCol; attribute float iBrake; varying vec2 vP; varying vec3 vC; varying float vB, vA;
        void main(){
          vP = position.xy; vC = iCol; vB = iBrake;
          vec3 o = instanceMatrix[3].xyz, fwd = instanceMatrix[0].xyz;
          vec4 mv = viewMatrix * vec4(o, 1.0); float dist = length(mv.xyz);
          float behind = smoothstep(0.0, 0.35, dot(normalize(o - cameraPosition), fwd));
          vA = behind * (1.0 - ngFog(dist * 1.6));
          float size = 0.30 + 0.0052 * dist;
          mv.xy += position.xy * size;
          mv.xyz *= 1.0 - 0.35 / max(dist, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying vec2 vP; varying vec3 vC; varying float vB, vA;
        void main(){ float r = dot(vP, vP); float g = max(exp(-r*5.0) - 0.0068, 0.0);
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
      const t = trails[ti], q = t.p, up = 0.035 + 0.5 * c.kv * AX_R * AX_R;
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
          vec3 c = vec3(0.0016, 0.0026, 0.0060) * (1.0 + 1.5*(1.0 - y));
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
    const radius = (n) => WD + 12 + 0.5 * Math.hypot(tw.w[n], tw.l[n]);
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
    for (let i = 0; i < NARCH; i++) arches.push({ b: null, s: 0, x: 0, y: 0, z: 0, X: new THREE.Vector3(), Y: new THREE.Vector3(), Z: new THREE.Vector3() });
    const archMesh = inst(buildArch(THREE, addons.mergeGeometries, WD), carMat(null, true), NARCH, { iCol: 3, iBrake: 1 });
    archMesh.count = NARCH; archMesh.renderOrder = -14;
    function writeArch(i) {
      const a = arches[i];
      setM(archMesh, i, a.x, a.y, a.z, a.X, a.Y, a.Z, 1, 1, 1);
      archMesh.instanceMatrix.needsUpdate = true;
    }
    function buildArchAt(i, b) {
      const a = arches[i], k = b * ARCH + Math.floor(hash(b, 7) * 200) + 60;
      if (k > track.lastK - 2 || k < track.firstK) return;
      const f = track.frame(k * DS, F0);
      a.b = b; a.s = k * DS; a.x = f.px; a.y = f.py; a.z = f.pz;
      a.X.set(f.tx, f.ty, f.tz); a.Y.set(f.ux, f.uy, f.uz); a.Z.set(f.rx, f.ry, f.rz);
      sector(a.s, _col).multiplyScalar(0.8);
      const c = archMesh.geometry.attributes.iCol;
      c.setXYZ(i, _col.r, _col.g, _col.b); c.needsUpdate = true;
      writeArch(i);
    }

    // ---------- avisos en la pista: carteles de 300/200/100 m y flechas en la pared de afuera ----------
    // Salen de track.vlim y track.kap, una sola vez por muestra (hasta donde vlim es definitivo): sin costo por cuadro.
    const NSG = 900, SGK = 0.25;                                // carteles en anillo; frenada que cuenta: pierde > 25 %
    const signs = { n: 0, k: null, on: false, k0: 0, v0: 0, vm: 0, km: 0, end: -1e9, chev: -1e9 };
    const sgP = new Float64Array(NSG * 3), sgA = [];
    for (let i = 0; i < NSG; i++) sgA.push(null);
    const signTex = (() => {
      // Monolitos: 3 caras de 256x1024 con las cifras apiladas, y la marca de curva. Una sola textura, dibujada una vez.
      // Letra de cinta vieja: luz fría, corrida de costado y con su fantasma; líneas de barrido fijas. Nada de marcos ni colores.
      const c = document.createElement('canvas'); c.width = c.height = 1024;
      const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024);
      g.globalCompositeOperation = 'lighter';
      const K = 28, STEP = K * 9 + 44, TOP = 72;
      for (let i = 0; i < 3; i++) {
        const x = i * 256 + 58;
        g.save(); g.beginPath(); g.rect(i * 256 + 2, 0, 252, 1024); g.clip();
        String(300 - i * 100).split('').forEach((ch, j) => {
          const y = TOP + j * STEP, put = (dx, a, col) => { g.globalAlpha = a; pixText(g, ch, x + dx, y, K, col, { gap: 0 }); };
          put(30, 0.16, '#5f8f86');                             // fantasma, corrido
          for (let q = 1; q <= 8; q++) put(q * 1.8, 0.05, '#9fb8b2');      // arrastre
          put(0, 0.86, '#c6d2cd');
        });
        g.restore();
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      g.fillStyle = 'rgba(0,0,0,0.42)'; for (let y = 0; y < 1024; y += 14) g.fillRect(0, y, 768, 4);
      g.fillStyle = '#7d1610'; g.fillRect(512 + 58, TOP + 3 * STEP + 6, 140, 7);      // solo en el último: una raya roja, apagada
      // marca de curva: un solo trazo fino, quebrado hacia el lado de la curva
      g.fillStyle = '#93a39f'; g.beginPath(); g.moveTo(822, 70); g.lineTo(856, 70); g.lineTo(976, 512); g.lineTo(856, 954); g.lineTo(822, 954); g.lineTo(942, 512); g.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      return t;
    })();
    // tipos: 0-2 monolito de 300/200/100 (caja), 3 y 4 marca de curva en la pared, 5 su reflejo en el piso
    const signMesh = inst(new THREE.BoxGeometry(1, 1, 1), mat({
      side: THREE.DoubleSide, transparent: true,
      uniforms: { uTex: { value: signTex } },
      vertexShader: `attribute vec2 iInf; uniform float uS; varying vec2 vUv; varying vec3 vW, vN; varying float vK, vS;
        void main(){ vUv = uv; vN = normal; vK = iInf.x; vS = iInf.y - uS; vec3 p = position;
          // de lejos son algo más grandes (crecen hacia arriba): el número se lee desde más de 200 m
          if (vK < 2.5) { float g = clamp(length((modelMatrix*instanceMatrix*vec4(0.0,0.0,0.0,1.0)).xyz - cameraPosition) / 110.0, 1.0, 1.9); p.xy *= g; p.y += (g - 1.0) * 0.5; }
          vec4 w = modelMatrix*instanceMatrix*vec4(p,1.0); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: COMMON + `uniform sampler2D uTex; varying vec2 vUv; varying vec3 vW, vN; varying float vK, vS;
        void main(){
          float dist = length(vW - cameraPosition), front = step(0.5, vN.z);
          if (!gl_FrontFacing || (vK > 2.5 && front < 0.5)) discard;
          bool slab = vK < 2.5;
          // salen tarde de la oscuridad, pero con tiempo: a 430 km/h quedan casi 4 s
          // (el que tiene otro adelante aparece recién cuando el anterior está encima: nunca hay dos números para leer a la vez)
          bool next = fract(vK + 0.05) > 0.15 && vK < 6.0;
          float in1 = smoothstep(-30.0, -5.0, vS) * (1.0 - smoothstep(next ? 135.0 : slab ? 430.0 : 260.0, next ? 185.0 : slab ? 620.0 : 420.0, vS));
          if (in1 <= 0.0) discard;
          // de cerca se apaga: lo que pasa al costado del auto no titila
          float near = smoothstep(5.0, 30.0, dist);
          if (vK > 4.5) {                                          // reflejo: luz fria, estirada hacia el que mira
            float x = (vUv.x - 0.5) * 2.0, y = vUv.y;
            gl_FragColor = vec4(vec3(0.50, 0.62, 0.59), 0.075 * exp(-x * x * 5.0) * smoothstep(0.0, 0.7, y) * (1.0 - smoothstep(0.94, 1.0, y)) * near * in1 * (1.0 - ngFog(dist)));
            return;
          }
          vec2 q = vec2(clamp(vK > 3.5 ? 1.0 - vUv.x : vUv.x, 0.006, 0.994), vUv.y);
          vec3 col = texture2D(uTex, vec2((q.x + min(floor(vK + 0.5), 3.0)) / 4.0, q.y)).rgb * front, c; float A;
          if (slab) {
            // piedra que no devuelve luz: solo el canto vertical se adivina
            float e = min(vUv.x, 1.0 - vUv.x), w = fwidth(vUv.x);
            c = vec3(0.0010, 0.0014, 0.0018) + vec3(0.050, 0.066, 0.070) * (1.0 - smoothstep(w, w * 2.2, e)) * front + vec3(0.010, 0.0135, 0.015) * (1.0 - front);
            c += col * vec3(0.84, 1.0, 1.06) * mix(0.62, 1.0, smoothstep(60.0, 200.0, dist)) * mix(0.12, 1.0, near); A = 1.0;      // de cerca, menos luz: pesa la piedra
          } else { A = max(col.r, max(col.g, col.b)); c = col / max(A, 1e-3) * 0.36; A = min(A * 3.0, 1.0) * mix(0.10, 1.0, near); }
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
      let x = 1, z = 0;                                         // X del cartel = x·R + z·T
      if (kind >= 5) { x = 1; z = 0; } else if (kind > 2.5) { x = 0; z = side < 0 ? 1 : -1; } else { x = Math.cos(0.12); z = -Math.sin(0.12) * side; }
      sgA[i] = [f.rx * x + f.tx * z, f.ry * x + f.ty * z, f.rz * x + f.tz * z, f.ux, f.uy, f.uz, w, hgt, kind < 3 ? 1.5 : 0.001];
      if (kind >= 5) { sgA[i][3] = f.tx; sgA[i][4] = f.ty; sgA[i][5] = f.tz; }        // acostado sobre la pista
      a.setXY(i, kind, k * DS); a.needsUpdate = true;
      signMesh.count = Math.min(signs.n, NSG);
      writeSign(i);
    }
    function brakeZone(k0, km) {
      // curva de esta frenada: el pico de curvatura cerca de la velocidad mínima
      let kp = km, best = 0;
      for (let k = k0; k <= km + 20; k++) { const q = Math.abs(kapAt(k)); if (q > best) { best = q; kp = k; } }
      const dir = kapAt(kp) >= 0 ? 1 : -1, out = -dir;
      let prev = false;
      for (let i = 0; i < 3; i++) {
        const k = k0 - Math.round((300 - i * 100) / DS);
        if (k > signs.end && k >= track.firstK) {                                    // no pisa la curva anterior
          const nx = prev ? 0.2 : 0; prev = true;                 // +0,2: viene detrás de otro
          addSign(k, out * (WD + 3.4), 8.2, i + nx, 4.4, 17.6, out);
          if (k - 7 >= track.firstK) addSign(k - 7, out * (WD - 2.4), 0.035, 5 + nx, 4.2, 30, out);
        }
      }
      if (best > 0.004) {
        let a = kp, b = kp;
        while (a > kp - 110 && kapAt(a - 1) * dir > best * 0.35) a--;
        while (b < kp + 110 && kapAt(b + 1) * dir > best * 0.35) b++;
        for (let k = Math.max(a - 4, signs.chev + 9); k <= b; k += 9) { addSign(k, out * (WD - 0.06), 2.5, out < 0 ? 3 : 4, 2.6, 2.4, out); signs.chev = k; }
      }
      signs.end = km;
    }
    function scanSigns() {
      const S = signs, hi = track.lastK - 300;
      if (S.k === null) S.k = track.firstK;
      for (; S.k < hi; S.k++) {
        const v = track.vlim(S.k), w = track.vlim(S.k + 1), brake = (v * v - w * w) / (2 * DS) > 4;
        if (!S.on) { if (brake) { S.on = true; S.k0 = S.k; S.v0 = v; S.vm = w; S.km = S.k + 1; } continue; }
        if (w < S.vm) { S.vm = w; S.km = S.k + 1; }
        if (!brake && S.k - S.km > 12) {                        // terminó: 12 muestras sin bajar más
          S.on = false;
          if (S.vm < S.v0 * (1 - SGK)) brakeZone(S.k0, S.km);
        }
      }
    }

    function updateWorld(k, s, dt) {
      scanTrack();
      scanSigns();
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
    const wheelMat = carMat(0x9fefff);
    wheelMat.uniforms.uAcc.value = 1.0;
    const steerMesh = new THREE.Mesh(buildSteering(THREE, addons.mergeGeometries), wheelMat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.168, 0.105), new THREE.MeshBasicMaterial({ map: dtex, color: new THREE.Color(1, 1, 1).multiplyScalar(NG.PIX ? 0.80 : 0.5) }));      // emite como el menú: pasa por el bloom
    screen.material.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n gl_FragColor.a = -1.0;'); };
    screen.position.set(0, 0.0085, 0.0052);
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
    player.add(cockpit);

    const FONT = '"SF Pro Display","Helvetica Neue",Helvetica,Arial,sans-serif';
    const D = { gear: null, kmh: -1, led: 0, p: -1, pb: -1, msg: null, t: 1, dirty: true, peak: 0, pk: 0, pkT: 0 };
    const LEDS = NG.PIX ? 44 : 15;                              // tramos del cuentavueltas
    function text(s, x, y, px, wgt, col, al) { g2.font = wgt + ' ' + px + 'px ' + FONT; g2.fillStyle = col; g2.textAlign = al; g2.fillText(s, x, y); }
    function tri(x, y, up, col) { g2.fillStyle = col; g2.beginPath(); g2.moveTo(x - 11, y + (up ? 9 : -9)); g2.lineTo(x + 11, y + (up ? 9 : -9)); g2.lineTo(x, y + (up ? -10 : 10)); g2.fill(); }
    // Próxima frenada: flecha, velocidad de curva y barra de distancia que se achica hacia la flecha.
    // a = aparición (0..1), sev = cuánta velocidad hay que perder (0..1), px = largo de la barra ya redondeado
    const N = { a: 0, dir: 0, kmh: 0, dist: 0, sev: 0, on: false, key: '' };
    const NEXT_D = 300;                                  // m que representa la barra llena
    const SEV = [[0, 111, 227, 200], [0.22, 255, 196, 84], [0.5, 255, 92, 66]];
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
    function stepNext(dt, d) {
      const x = d.next, want = !!(x && x.dir && x.dist >= 0), cur = Math.abs(d.kmh || 0);
      const same = want && x.dir === N.dir && Math.abs(x.kmh - N.kmh) < 30 && x.dist < N.dist + 40;
      if (want && (same || N.a < 0.02)) {
        const sev = clamp((cur - x.kmh) / Math.max(cur, 30), 0, 1);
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
    const CYAN = INK.cyan, PALE = INK.white, ORG = INK.orange, RED = INK.red;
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
      g2.fillStyle = '#02070c'; g2.fillRect(0, 0, DW, DH);
      // cuentavueltas: regla de tramos finos con el pico marcado
      const sw = (X1 - X0) / LEDS;
      for (let i = 0; i < LEDS; i++) {                          // color fijo por tramo: en el corte no cambia nada de golpe
        alpha(i < D.led ? 0.9 : 0.16); g2.fillStyle = i >= LEDS - 4 ? RED : i >= LEDS * 0.72 ? ORG : CYAN;
        g2.fillRect(X0 + i * sw, 16, sw * 0.62, 26);
      }
      if (D.peak > 0) { alpha(1); g2.fillStyle = PALE; g2.fillRect(X0 + Math.min(D.peak, LEDS) * sw - sw * 0.38, 10, 5, 38); }
      rule(X0, 56, X1 - X0, 3, 0.55); rule(X0, 262, X1 - X0, 3, 0.55);
      rule(208, 74, 3, 172, 0.28); rule(500, 74, 3, 172, 0.28);
      // marcha | velocidad | pasados y perdidos
      const base = 248;
      tag('GEAR', X0, 72); put(gearText(), 174, base - 12.5 * pixH(), 12.5, PALE, { align: 'right' });      // entra "10": la unidad no se mueve
      tag('KM/H', 228, 72); put(String(D.kmh), 484, base - 12.5 * pixH(), 12.5, PALE, { align: 'right' });
      const p = '+' + D.p, b = '-' + D.pb, sm = { small: true, align: 'right' };
      const k3 = Math.min(6.5, 104 / Math.max(pixW(p, sm), pixW(b, sm), pixW('+88', sm)));
      tag('CARS', X1, 72, CYAN, 'right'); put(p, X1, 134, k3, PALE, sm); put(b, X1, base - 7 * k3, k3, INK.dim, sm);
      if (D.msg) {                                              // aviso: barra en negativo, como el foco del menú
        g2.fillStyle = '#c4470f'; g2.fillRect(X0, 280, X1 - X0, 104); g2.fillStyle = ORG; g2.fillRect(X0, 280, 8, 104);
        const k = pixFit(D.msg, X1 - X0 - 50, 76);
        put(D.msg, DW / 2 + 4, 332 - pixH() * k / 2, k, '#fff3dc', { align: 'center' });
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
      // pico de vueltas: queda marcado un segundo largo y baja parejo
      if (led >= D.pk) { D.pk = led; D.pkT = 1.2; } else if ((D.pkT -= dt) < 0) D.pk = Math.max(led, D.pk - dt * LEDS * 0.4);
      const peak = Math.round(D.pk), key = stepNext(dt, d) + (NG.PIX && peak !== D.peak ? '^' : '');
      if (!D.dirty && D.gear === d.gear && D.kmh === kmh && D.led === led && D.p === d.passed && D.pb === d.passedBy && D.msg === msg && N.key === key) return;
      if (D.t < (key || NG.PIX ? 1 / 32 : 1 / 15) && !D.dirty) return;     // con aviso, más seguido: la barra se mueve pareja
      D.t = 0; D.dirty = false; N.key = key.replace('^', ''); D.peak = peak;
      D.gear = d.gear; D.kmh = kmh; D.led = led; D.p = d.passed | 0; D.pb = d.passedBy | 0; D.msg = msg;
      drawDisplay();
    }

    // ---------- pose 3D de un auto ----------
    // Punto de la superficie bajo el auto (coordenadas de mundo, double) + terna girada por el desvío de rumbo.
    // kv y tau: curvatura vertical y torsión locales, para apoyar cada rueda y doblar el charco de luz.
    const mkPose = () => ({ x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 1, kv: 0, tau: 0, rel: 0, kap: 0, X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) });
    const pP = mkPose(), pR = mkPose(), smp = { x: 0, z: 0, th: 0, kap: 0 };
    function pose(s, d, psi, o) {
      const f = track.frame(s, F0), g = track.frame(s + 2, F1);
      track.sample(s, smp);
      let rel = psi - smp.th; rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      const c = Math.cos(rel), n = Math.sin(rel);
      o.kv = ((g.tx - f.tx) * f.ux + (g.ty - f.ty) * f.uy + (g.tz - f.tz) * f.uz) / 2;
      o.tau = ((g.rx - f.rx) * f.ux + (g.ry - f.ry) * f.uy + (g.rz - f.rz) * f.uz) / 2;
      // con torsión, la superficie fuera del eje sube o baja hacia adelante (hasta ~4 grados): tangente real en (s, d)
      const b = o.tau * d / clamp(1 - d * smp.kap, 0.4, 2), l = 1 / Math.sqrt(1 + b * b);
      const tx = (f.tx + f.ux * b) * l, ty = (f.ty + f.uy * b) * l, tz = (f.tz + f.uz * b) * l;
      o.x = f.px + f.rx * d; o.y = f.py + f.ry * d; o.z = f.pz + f.rz * d;
      o.X.set(tx * c + f.rx * n, ty * c + f.ry * n, tz * c + f.rz * n);
      o.Y.set((f.ux - f.tx * b) * l, (f.uy - f.ty * b) * l, (f.uz - f.tz * b) * l);
      o.Z.set(f.rx * c - tx * n, f.ry * c - ty * n, f.rz * c - tz * n);
      o.rx = f.rx; o.ry = f.ry; o.rz = f.rz; o.rel = rel; o.kap = smp.kap;
      return o;
    }
    const LIFT = 0.5 * 1.8 * 1.8;                          // la carrocería apoya en los ejes, no en el centro

    // ---------- estado por cuadro ----------
    const spinP = new Float64Array(2);                    // ángulo delantero / trasero del jugador
    const spinT = new Float64Array(MAXC), brk = new Float32Array(MAXC), wasOn = new Uint8Array(MAXC), gens = new Float64Array(MAXC);
    let pBrake = 0, ax = 0, ay = 0, look = 0, gaze = 0, chaseYaw = 0, lastCam = '', tint = false;
    // cámara de menú: órbita lenta; al arrancar, su última pose (en ejes del auto) se funde con la cámara de manejo
    const ORBIT = 30, BLEND = 0.75, MENU_X = 0.69, mPos = new THREE.Vector3(), mQuat = new THREE.Quaternion(), iQ = new THREE.Quaternion();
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
    function moveHead(dt, on, tun, st, gN) {     // on = se mueve la cabeza (casco y retro); tun = visión de túnel (solo casco)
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
    function wheel(n, c, lx, lz, w, r, st, col, ang, omega) {
      const cs = Math.cos(st), sn = Math.sin(st), h = r + 0.5 * c.kv * lx * lx + c.tau * lx * lz, q = r / 0.36;
      wX.copy(c.X).multiplyScalar(cs).addScaledVector(c.Z, sn); wZ.copy(c.Z).multiplyScalar(cs).addScaledVector(c.X, -sn);
      setM(wheels, n, c.x + c.X.x * lx + c.Z.x * lz + c.Y.x * h, c.y + c.X.y * lx + c.Z.y * lz + c.Y.y * h, c.z + c.X.z * lx + c.Z.z * lz + c.Y.z * h, wX, c.Y, wZ, q, q, w);
      const A = wheels.geometry.attributes;
      A.iCol.setXYZ(n, col.r, col.g, col.b);
      A.iSpin.setXY(n, ang, Math.abs(omega) * EXPO / TAU);
    }
    const wC = new THREE.Color();
    function carWheels(n, c, K, st, col, af, ar, wf, wr) {
      const w = K.def;
      if (w.clase === 'lmp') col = wC.copy(col).multiplyScalar(w.heavy ? 0.50 : 0.75);      // aros más apagados: se adivinan adentro del arco
      wheel(n, c, K.xf, -w.zf, w.wf, w.rf, st, col, af, wf);
      wheel(n + 1, c, K.xf, w.zf, w.wf, w.rf, st, col, af, wf);
      wheel(n + 2, c, K.xr, -w.zr, w.wr, w.rr, 0, col, ar, wr);
      wheel(n + 3, c, K.xr, w.zr, w.wr, w.rr, 0, col, ar, wr);
    }
    function pool(n, c, col, l, b) {
      const A = pools.geometry.attributes;
      setM(pools, n, c.x, c.y, c.z, c.X, c.Y, c.Z, 1, 1, 1);
      A.iCol.setXYZ(n, col.r * l, col.g * l, col.b * l); A.iBrake.setX(n, b); A.iBend.setXY(n, c.kv, c.tau);
    }

    const menu3d = createMenu(THREE, renderer, scene);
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

    R.frame = function (dt, f) {
      dt = clamp(dt || 0, 0, 0.1);
      // calibrar desde el menú: la vidriera sigue de fondo
      const st = f.car, cam = f.menu && f.menu.screen === 'calib' && lastCam === 'menu' ? 'menu' : f.cam || 'cockpit', s = f.proj.s, d = f.proj.d;
      const P = pose(s, d, st.psi, pP);
      if (!started || Math.abs(P.x - ox) > REBASE || Math.abs(P.y - oy) > REBASE || Math.abs(P.z - oz) > REBASE) rebase(P.x, P.y, P.z);
      updateWorld(Math.floor(s / DS), s, dt);
      started = true;
      U.uS.value = s; U.uUp.value.copy(P.Y); U.uSide.value.copy(P.Z);

      // color de sector: el horizonte acompaña muy de a poco
      sector(s, target);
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
      const lift = LIFT * P.kv + nod * 0.0013 + soft(bBody.hi[0] * 0.0012 + bBody.lo[0] * 0.0010, 0.010);
      player.position.set(P.x - ox + P.Y.x * lift, P.y - oy + P.Y.y * lift, P.z - oz + P.Y.z * lift);
      player.quaternion.setFromRotationMatrix(_bm.makeBasis(P.X, P.Y, P.Z)).multiply(_q.setFromEuler(_e.set(-ay * 0.00015 + br, 0, ax * 0.00015 + nod * 0.0016 + bp, 'YZX')));
      const menu = cam === 'menu', seat = cam === 'cockpit';
      if (lastCam === 'menu' && !menu) blend = 0;                 // mPos y mQuat quedaron del último cuadro del menú
      blend = menu ? 1 : Math.min(1, blend + dt / BLEND);
      const cock = seat && blend > 0.72;                          // hasta llegar a la butaca se ve el auto por fuera
      U.uShow.value = menu ? 1 : Math.max(0, 1 - blend * 1.5);
      setBody(f.body);
      pTop.visible = !cock; cockpit.visible = cock; pInner.visible = cock && !!pKit.geo.inner;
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
      for (let i = 0; i < grid.length; i++) grid[i].n = 0;
      for (let i = 0; i < nC; i++) {
        const c = cars[i];
        if (!c.active) { wasOn[i] = 0; trails[i + 1].n = 0; continue; }
        const gen = c.gen || 0;                            // reapareció: sin estela ni freno heredados
        if (gens[i] !== gen) { gens[i] = gen; wasOn[i] = 0; trails[i + 1].n = 0; }
        const b = c.braking ? 1 : 0;
        brk[i] = wasOn[i] ? brk[i] + (b - brk[i]) * eb : b; wasOn[i] = 1;
        cT.setHex(c.color);
        const K = grid.length > 1 ? grid[Math.floor(hash((c.id || 0) * 31 + 7, gen) * grid.length)] : grid[0];      // fija mientras no reaparezca
        const om = c.v / WR, q = pose(c.s, c.d, c.psi, pR), up = LIFT * q.kv, tx = AX_R + K.def.tail[0], ty = up + K.def.tail[1];
        spinT[i] = (spinT[i] + om * dt) % TAU;
        const rA = K.rivals.geometry.attributes, m = K.n++;
        setM(K.rivals, m, q.x + q.Y.x * up, q.y + q.Y.y * up, q.z + q.Y.z * up, q.X, q.Y, q.Z, 1, 1, 1);
        rA.iCol.setXYZ(m, cT.r, cT.g, cT.b); rA.iBrake.setX(m, brk[i]);
        setM(halos, n, q.x + q.X.x * tx + q.Y.x * ty, q.y + q.X.y * tx + q.Y.y * ty, q.z + q.X.z * tx + q.Y.z * ty, q.X, q.Y, q.Z, 1, 1, 1);
        hA.iCol.setXYZ(n, cT.r, cT.g, cT.b); hA.iBrake.setX(n, K.def.heavy ? brk[i] * 0.95 - 0.20 : brk[i]);      // los pesados: la barra sola, casi sin bola de luz
        pool(n + 1, q, cT, 1, brk[i]);
        carWheels((n + 1) * 4, q, K, c.steer || 0, cT, spinT[i], spinT[i], om, om);
        driveRival(trails[i + 1], dt, c.v);
        trail(n + 1, i + 1, q, c.v, cT);
        n++;
      }
      for (let i = 0; i < grid.length; i++) {
        const I = grid[i].rivals, a = I.geometry.attributes;
        I.count = grid[i].n; I.visible = I.count > 0;
        I.instanceMatrix.needsUpdate = a.iCol.needsUpdate = a.iBrake.needsUpdate = true;
      }
      halos.count = n; pools.count = n + 1; wheels.count = (n + 1) * 4;
      tGeo.setDrawRange(0, (n + 1) * TN * 6);
      tPos.needsUpdate = tCol.needsUpdate = tPush.needsUpdate = true;
      const pA = pools.geometry.attributes, wA = wheels.geometry.attributes;
      halos.instanceMatrix.needsUpdate = pools.instanceMatrix.needsUpdate = wheels.instanceMatrix.needsUpdate = true;
      hA.iCol.needsUpdate = hA.iBrake.needsUpdate = true;
      pA.iCol.needsUpdate = pA.iBrake.needsUpdate = pA.iBend.needsUpdate = wA.iCol.needsUpdate = wA.iSpin.needsUpdate = true;

      if (cock && f.display) updateDisplay(dt, f.display);

      // --- cámara (solidaria a la terna del auto: su "arriba" es la normal de la pista) ---
      const fov = menu ? 42 : f.fov || 60, near = cam === 'chase' || menu ? 0.4 : 0.15;
      lens.set(f.filter || 'limpio');
      const casco = lens.id === 'casco' && !menu, neck = casco || (lens.id === 'retro' && !menu), on3 = f.speedFx !== false && !menu;
      const vu = clamp((st.speed * 3.6 - fx.v0) / (fx.v1 - fx.v0), 0, 1);
      fast += ((on3 ? fx.over * (1 - Math.pow(1 - vu, 1.6)) * sstep(0, 0.35, vu) : 0) - fast) * ease(dt, 0.45);
      if (fast < 1e-4) fast = 0;
      // la lente agranda el centro: se abre el campo lo mismo, para que el volante y la pista queden del mismo tamaño
      const wide = 1 + lens.barrel() * 0.25 * (camera.aspect * camera.aspect + 1);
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
      bloom.strength = O.bloomStrength * (1 + fx.speedBloom * fast) * (lens.id === 'fosforo' ? 1.15 : 1);
      const slip = st.speed > 4 ? Math.atan2(st.vy, Math.max(Math.abs(st.vx), 4)) : 0;
      look += (clamp(slip * 0.35 + (st.r || 0) * 0.05, -0.12, 0.12) - look) * ease(dt, 0.18);
      // mirada: ángulo hacia el punto de la pista 30 m adelante, sobre o bajo el plano del auto
      track.frame(s + 30, F1);
      const rise = ((F1.px - P.x + P.rx * d) * P.Y.x + (F1.py - P.y + P.ry * d) * P.Y.y + (F1.pz - P.z + P.rz * d) * P.Y.z) / 30;
      gaze += (clamp(rise * O.gaze, -0.06, 0.13) - gaze) * ease(dt, 0.30);
      if (menu) {
        // elipse de ~9 m alrededor del auto, siguiendo la cinta y sin llegar a las paredes. Sobre el asfalto pasa por encima
        // del alto de los rivales (1,2 m); en el escape, donde no anda nadie, baja
        orbit = (orbit + dt * TAU / ORBIT) % TAU;
        const dc = clamp(d + Math.sin(orbit) * 9.3 + clamp(-d, -4, 4) * 0.4, -WD + 1.5, WD - 1.5);
        // la familia pesada se mira de más abajo y más cerca: impone
        heavy += ((pKit.def.heavy ? 1 : 0) - heavy) * (lastCam === cam ? ease(dt, 0.4) : 1);
        const h = 1.28 - 0.46 * heavy + 0.12 * Math.sin(orbit * 2 + 0.6) + (0.52 + 0.40 * heavy) * (1 - sstep(7.6, 9.4, Math.abs(dc)));
        const c = track.frame(Math.max(2, s + Math.cos(orbit) * 8.6 /clamp(1 - dc * P.kap, 0.5, 1.8)), F1);
        camera.position.set(c.px + c.rx * dc + c.ux * h - ox, c.py + c.ry * dc + c.uy * h - oy, c.pz + c.rz * dc + c.uz * h - oz);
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
        const dc = clamp(d - Math.sin(chaseYaw) * back, -WD + 0.8, WD - 0.8);
        const c = track.frame(s - Math.cos(chaseYaw) * back / clamp(1 - d * P.kap, 0.45, 1.8), F1);
        camera.position.set(c.px + c.rx * dc + c.ux * 2 - ox, c.py + c.ry * dc + c.uy * 2 - oy, c.pz + c.rz * dc + c.uz * 2 - oz);
        camera.up.set(c.ux + P.Y.x, c.uy + P.Y.y, c.uz + P.Y.z).normalize();
        const h = 0.72 + gaze * 8;
        _v.set(P.x - ox + P.X.x * 5 + P.Y.x * h, P.y - oy + P.X.y * 5 + P.Y.y * h, P.z - oz + P.X.z * 5 + P.Y.z * h);
        camera.lookAt(_v);
      } else {
        let pitch;
        if (seat) {
          // la cabeza cede apenas unos cm con las fuerzas
          _v.set(EYE.x - ax * 0.00018, EYE.y, -ay * 0.00018);
          pitch = -Math.max(0.075, 0.475 - fov * Math.PI / 360);   // con fov chico baja la vista para no perder el display
        } else { _v.set(AX_R + pKit.def.tcam[0], pKit.def.tcam[1], 0); pitch = -0.10; }
        const hd = seat ? 1 : 0;                                  // la cabeza solo en el cockpit
        // cabezazo del sacudón (casco y retro): se suma al del chasis, un poco después
        const jolt = spring(shHead, neck ? kick * fx.head : 0, dt, 50);
        const hp = head.pitch[0] + soft(jolt * 0.0056, 0.024) + soft(bHead.y[0] * 0.0014, 0.006), hr = head.roll[0];
        _v.x += hd * (head.x[0] - soft(jolt * 0.0050, 0.020)); _v.y += hd * (head.y[0] + soft(bHead.y[0] * 0.0008, 0.006)); _v.z += hd * head.z[0];
        camera.position.copy(_v.applyQuaternion(player.quaternion).add(player.position));
        _cq.setFromEuler(_e.set(pitch + gaze * (seat ? 0.7 : 1) + hd * hp, -Math.PI / 2 - look - hd * head.yaw[0], -hd * hr, 'YXZ'));
        camera.quaternion.copy(player.quaternion).multiply(_cq);
      }
      if (blend < 1) {                                           // menú -> manejo: baja por arriba del auto hasta su lugar
        _v.copy(mPos).applyQuaternion(player.quaternion).add(player.position).addScaledVector(P.Y, 0.9 * Math.sin(Math.PI * go));
        camera.position.lerpVectors(_v, camera.position, go);
        camera.quaternion.slerpQuaternions(iQ.copy(player.quaternion).multiply(mQuat), camera.quaternion, go);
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
      // borde izquierdo de la pantallita del volante, para cualquier giro (se toma su diagonal): el panel de pausa no la tapa
      let right = -0.36;
      if (f.menu && cock) {
        player.updateMatrixWorld(); camera.updateMatrixWorld();
        _v.set(-0.10, 0, 0).applyMatrix4(cockpit.matrixWorld).project(camera);
        right = Math.min(right, _v.x * camera.aspect - 0.04);
      }
      menu3d.update(dt, f.menu, camera, vfov, shift, (1 + 0.25 * lens.barrel()) / wide, lens.id === 'casco', lens.barrel(), right);
      const calm = 1 - menu3d.amount;                            // con el menú a la vista: sin estrías ni túnel
      lens.dt = dt; lens.inside = cock; lens.speed = fast * calm; lens.u.uTunnel.value = tunnel * calm;
      lens.u.uSway.value.set(-head.z[0] * 1.6 - head.yaw[0] * 0.8, head.y[0] * 1.5 + head.pitch[0] * 1.2);

      composer.render(dt);
    };
    R.lens = lens; R.head = head; R.menu = menu3d;
    R.drawsMenu = true;                                          // el menú va dentro de la escena (f.menu)

    R.resize();
    return R;
  };
})();
