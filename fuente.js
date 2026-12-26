// FFx4 — tipografía de píxeles de todo el juego (menú, display del volante y carteles del circuito).
//
// La letra de los rótulos de videocasetera (PLAY ▶, SP 0:00:00, REC ●): alta, angosta, de trazo de una sola celda,
// monoespaciada y bien separada, con las esquinas recortadas en escalón.
//   NG.PIX        la principal: mayúsculas de 5×9 celdas cada 7
//   NG.PIX.small  misma API y mismo trazo, petisa (5×7) y de ancho según la letra, para renglones chicos
//
//   cellW, cellH, advance      celdas por glifo y paso entre letras
//   capTop, capH, baseline     primera fila de las mayúsculas, su alto y la fila donde apoyan (en celdas)
//   measure(text, scale, opts?)                   ancho en px
//   draw(ctx, text, x, y, scale, color, opts)     y = borde de arriba de la celda (las tildes viven ahí);
//                                                 la mayúscula ocupa de y + capTop·scale a y + baseline·scale. Devuelve el ancho.
//   toSVG(text, scale, color, opts)               string
//   toElement(text, scale, color, opts)           <svg> para el DOM; color puede ser 'currentColor'
//   glyph(ch)                                     filas del glifo ('#' prendido, '.' apagado)
// Las minúsculas se dibujan como mayúsculas; la única minúscula propia es la x del nombre: "FFx4".
// opts: { bold: bool (doble pasada corrida una celda), slant: 0|1, gap: 0..1 (default 0.12), glow: bool,
//         align: 'left'|'center'|'right', shadow: color|null }
(() => {
  'use strict';
  const NG = (globalThis.NG = globalThis.NG || {});

  // Filas de las mayúsculas, de arriba a abajo, separadas por '/'; ':n' repite la fila. Una fila de más baja del renglón.
  const BIG = {
    A: '.###./#...#:3/#####/#...#:4', B: '####./#...#:3/####./#...#:3/####.', C: '.###./#...#/#....:5/#...#/.###.',
    D: '###../#..#./#...#:5/#..#./###..', E: '#####/#....:3/####./#....:3/#####', F: '#####/#....:3/####./#....:4',
    G: '.####/#....:3/#..##/#...#:3/.####', H: '#...#:4/#####/#...#:4', I: '.###./..#..:7/.###.',
    J: '..###/...#.:6/#..#./.##..', K: '#...#:2/#..#./#.#../##.../#.#../#..#./#...#:2', L: '#....:8/#####',
    M: '#...#/##.##/#.#.#:2/#...#:5', N: '#...#/##..#:2/#.#.#:3/#..##:2/#...#', O: '.###./#...#:7/.###.',
    P: '####./#...#:3/####./#....:4', Q: '.###./#...#:6/#.#.#/.###./...##', R: '####./#...#:3/####./#.#../#..#./#...#:2',
    S: '.###./#...#/#....:2/.###./....#:2/#...#/.###.', T: '#####/..#..:8', U: '#...#:8/.###.', V: '#...#:6/.#.#.:2/..#..',
    W: '#...#:5/#.#.#:2/##.##/#...#', X: '#...#:2/.#.#.:2/..#../.#.#.:2/#...#:2', Y: '#...#:3/.#.#.:2/..#..:4',
    Z: '#####/....#:2/...#./..#../.#.../#....:2/#####', x: '.:4/#...#/.#.#./..#../.#.#./#...#',
    0: '.###./#...#/#..##:2/#.#.#/##..#:2/#...#/.###.', 1: '..#../.##../..#..:6/.###.',
    2: '.###./#...#/....#:2/...#./..#../.#.../#..../#####', 3: '.###./#...#/....#:2/..##./....#:2/#...#/.###.',
    4: '#..#.:4/#####/...#.:4', 5: '#####/#....:2/####./....#:4/####.', 6: '..##./.#.../#....:2/####./#...#:3/.###.',
    7: '#####/....#:2/...#.:2/..#..:4', 8: '.###./#...#:2/.#.#./..#../.#.#./#...#:2/.###.', 9: '.###./#...#:3/.####/....#:2/...#./.##..',
    ' ': '.....', '.': '.:8/..#..', ',': '.:8/..#../.#...', ':': '.:3/..#../.:2/..#..', ';': '.:3/..#../.:4/..#../.#...',
    '!': '..#..:6/.:2/..#..', '¡': '..#../.:2/..#..:6', '?': '.###./#...#/....#/...#./..#..:2/.:2/..#..', '¿': '..#../.:2/..#..:2/.#.../#..../#...#/.###.',
    "'": '..#..:2/.#...', '"': '.#.#.:3', '-': '.:4/.###.', '_': '.:8/#####', '+': '.:2/..#..:2/#####/..#..:2',
    '/': '....#:2/...#.:2/..#../.#...:2/#....:2', '%': '##..#:2/...#.:2/..#../.#...:2/#..##:2', '°': '..#../.#.#./..#..',
    '(': '...#./..#../.#...:5/..#../...#.', ')': '.#.../..#../...#.:5/..#../.#...', '<': '....#/...#./..#../.#.../#..../.#.../..#../...#./....#',
    '>': '#..../.#.../..#../...#./....#/...#./..#../.#.../#....', '=': '.:3/#####/./#####', '*': '.:2/#.#.#/.###./#####/.###./#.#.#',
    '#': '.#.#.:2/#####/.#.#.:3/#####/.#.#.:2', '&': '.##../#..#.:2/.##../.#.../#.#.#/#..#.:2/.##.#', '·': '.:4/..#..',
    '←': '.:2/..#../.#.../#####/.#.../..#..', '→': '.:2/..#../...#./#####/...#./..#..',
    '↑': '..#../.###./#.#.#/..#..:6', '↓': '..#..:6/#.#.#/.###./..#..',
    '«': '..#.#:2/.#.#.:2/#.#../.#.#.:2/..#.#:2', '»': '#.#..:2/.#.#.:2/..#.#/.#.#.:2/#.#..:2',
    '█': '#####:9', '▶': '#..../##.../###../####./#####/####./###../##.../#....', '◀': '....#/...##/..###/.####/#####/.####/..###/...##/....#',
    '‖': '##.##:9', '●': '.:2/.###./#####:3/.###.', '■': '.:2/#####:5', '▮': '.###.:9', '▯': '.###./.#.#.:7/.###.',
  };
  const SMALL = {
    A: '.###./#...#:2/#####/#...#:3', B: '####./#...#:2/####./#...#:2/####.', C: '.###./#...#/#....:3/#...#/.###.',
    D: '###../#..#./#...#:3/#..#./###..', E: '#####/#....:2/####./#....:2/#####', F: '#####/#....:2/####./#....:3',
    G: '.####/#....:2/#..##/#...#:2/.####', H: '#...#:3/#####/#...#:3', I: '###/.#.:5/###', J: '..###/...#.:4/#..#./.##..',
    K: '#...#/#..#./#.#../##.../#.#../#..#./#...#', L: '#....:6/#####', M: '#...#/##.##/#.#.#:2/#...#:3', N: '#...#/##..#:2/#.#.#/#..##:2/#...#',
    O: '.###./#...#:5/.###.', P: '####./#...#:2/####./#....:3', Q: '.###./#...#:4/#.#.#/.###./...##', R: '####./#...#:2/####./#.#../#..#./#...#',
    S: '.###./#...#/#..../.###./....#/#...#/.###.', T: '#####/..#..:6', U: '#...#:6/.###.', V: '#...#:5/.#.#./..#..', W: '#...#:3/#.#.#:2/##.##/#...#',
    X: '#...#:2/.#.#./..#../.#.#./#...#:2', x: '.:2/#...#/.#.#./..#../.#.#./#...#', Y: '#...#:2/.#.#./..#..:4', Z: '#####/....#/...#./..#../.#.../#..../#####',
    0: '.###./#...#/#..##/#.#.#/##..#/#...#/.###.', 1: '..#../.##../..#..:4/.###.', 2: '.###./#...#/....#/...#./..#../.#.../#####',
    3: '.###./#...#/....#/..##./....#/#...#/.###.', 4: '#..#.:3/#####/...#.:3', 5: '#####/#..../####./....#:3/####.',
    6: '..##./.#.../#..../####./#...#:2/.###.', 7: '#####/....#/...#.:2/..#..:3', 8: '.###./#...#/.#.#./..#../.#.#./#...#/.###.', 9: '.###./#...#:2/.####/....#/...#./.##..',
    ' ': '...', '.': '.:6/#', ',': '.:6/.#/#.', ':': '.:2/#/.:2/#', ';': '.:2/.#/.:3/.#/#.', '!': '#:4/./#:2', '¡': '#:2/./#:4',
    '?': '.###./#...#/....#/...#./..#.././..#..', '¿': '..#../.:1/..#../.#.../#..../#...#/.###.', "'": '#:2', '"': '#.#:2', '-': '.:3/###', '_': '.:6/#####',
    '+': './..#../..#../#####/..#../..#..', '/': '....#/....#/...#./..#../.#.../#..../#....', '%': '##..#/##..#/...#./..#../.#.../#..##/#..##', '°': '.#./#.#/.#.',
    '(': '..#/.#./#..:3/.#./..#', ')': '#../.#./..#:3/.#./#..', '<': '...#/..#./.#../#.../.#../..#./...#', '>': '#.../.#../..#./...#/..#./.#../#...', '=': '.:2/####/./####',
    '*': './#.#.#/.###./#####/.###./#.#.#', '#': '.#.#.:2/#####/.#.#./#####/.#.#.:2', '&': '.##../#..#.:2/.##../#.#.#/#..#./.##.#', '·': '.:3/#',
    '←': './..#..../.#...../#######/.#...../..#....', '→': './....#../.....#./#######/.....#./....#..', '↑': '..#../.###./#.#.#/..#..:4', '↓': '..#..:4/#.#.#/.###./..#..',
    '«': '..#..#/.#..#./#..#..:3/.#..#./..#..#', '»': '#..#../.#..#./..#..#:3/.#..#./#..#..', '█': '#####:7', '▶': '#.../##../###./####/###./##../#...', '◀': '...#/..##/.###/####/.###/..##/...#',
    '‖': '#.#:7', '●': './.###./#####:3/.###.', '■': './#####:5', '▮': '###:7', '▯': '###/#.#:5/###',
  };
  // tildes: dos filas arriba de la mayúscula y una de aire
  const MARKS = { '´': ['...#.', '..#..'], '¨': ['.....', '.#.#.'], '~': ['.##.#', '#..#.'] };
  const COMPOSED = { 'Á': 'A´', 'É': 'E´', 'Í': 'I´', 'Ó': 'O´', 'Ú': 'U´', 'Ü': 'U¨', 'Ñ': 'N~' };
  const ALIAS = { '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '−': '-', 'º': '°', '►': '▶', '◄': '◀', '•': '·', '⏸': '‖', '\u00a0': ' ' };
  const TOP = 3;      // filas de tilde

  // la barra '/' es un glifo aparte: acá solo separa filas
  const unpack = (s) => {
    const out = [];
    for (const part of s.split('/')) {
      const m = /^([.#]+):(\d)$/.exec(part);
      for (let i = m ? +m[2] : 1; i > 0; i--) out.push(m ? m[1] : part);
    }
    return out;
  };

  function make(src, H, mono, space) {
    const W = 5, cellH = TOP + H + 1, baseline = TOP + H;
    const G = new Map();
    const pad = (s, w) => (s + '.'.repeat(w)).slice(0, w);
    const add = (ch, rows, mark) => {
      const w = mono ? W : Math.max(...rows.map((r) => r.length));
      const out = [];
      for (let y = 0; y < cellH; y++) {
        let r = y >= TOP ? rows[y - TOP] || '' : '';
        if (mark && y < 2) r = MARKS[mark][y].slice(w < W ? (W - w) >> 1 : 0);      // la I angosta: la tilde se centra
        out.push(pad(r, w));
      }
      G.set(ch, { rows: out, w });
    };
    for (const ch in src) add(ch, unpack(src[ch]));
    for (const ch in COMPOSED) add(ch, unpack(src[COMPOSED[ch][0]]), COMPOSED[ch][1]);

    const find = (ch) => G.get(ch) || G.get(ALIAS[ch]) || G.get(ch.toUpperCase()) || G.get('?');
    const lean = (y) => Math.floor((baseline - 1 - y) / 3);          // inclinación: un píxel entero cada tres filas
    const LEAN = lean(TOP);

    // Celdas prendidas de un texto, en celdas: [x, y, x, y…]. Se guarda: medir y dibujar de nuevo no cuesta nada.
    const cache = new Map();
    function lay(text, o) {
      // minúsculas → mayúsculas, salvo la x suelta entre mayúsculas o números (FFx4)
      text = String(text).replace(/(\p{Ll}?)x(?=(\p{Ll}?))/gu, (m, a, b) => (a || b ? a + 'X' : m));
      const slant = !!(o && o.slant), bold = !!(o && o.bold);
      const key = (slant ? '/' : '|') + (bold ? 'b' : ' ') + text;
      let L = cache.get(key);
      if (L) return L;
      const cells = [];
      let x = 0;
      for (const ch of text) {
        const g = find(ch);
        for (let y = 0; y < cellH; y++) {
          const r = g.rows[y], dx = x + (slant ? lean(y) : 0);
          for (let i = 0; i < g.w + (bold ? 1 : 0); i++) if (r[i] === '#' || (bold && r[i - 1] === '#')) cells.push(dx + i, y);
        }
        x += g.w + space;
      }
      L = { cells, w: Math.max(0, x - space) + (x && slant ? LEAN : 0) + (x && bold ? 1 : 0), paths: new Map() };
      if (cache.size > 600) cache.clear();
      cache.set(key, L);
      return L;
    }

    // hueco entre puntos: en píxeles físicos enteros cuando el punto es grande, para que quede nítido (dpr: solo en el DOM)
    function hole(scale, gap, dpr) {
      const k = dpr || 1, g = (gap == null ? 0.12 : gap) * scale * k;
      return g <= 0 ? 0 : (scale * k >= 5 ? Math.max(1, Math.round(g)) : g) / k;
    }

    function measure(text, scale, opts) { return lay(text, opts).w * (scale || 1); }

    function draw(ctx, text, x, y, scale, color, opts) {
      const o = opts || {}, L = lay(text, o), w = L.w * scale;
      if (!L.cells.length) return w;
      const d = scale - hole(scale, o.gap), C = L.cells;
      x = Math.round(o.align === 'center' ? x - w / 2 : o.align === 'right' ? x - w : x);
      y = Math.round(y);
      let p = null;
      if (typeof Path2D !== 'undefined') {
        const k = scale + ':' + d;
        p = L.paths.get(k);
        if (!p) {
          p = new Path2D();
          for (let i = 0; i < C.length; i += 2) p.rect(C[i] * scale, C[i + 1] * scale, d, d);
          if (L.paths.size > 7) L.paths.clear();
          L.paths.set(k, p);
        }
      }
      const fill = (dx, dy) => {
        if (p) { ctx.translate(dx, dy); ctx.fill(p); ctx.translate(-dx, -dy); }
        else for (let i = 0; i < C.length; i += 2) ctx.fillRect(dx + C[i] * scale, dy + C[i + 1] * scale, d, d);
      };
      ctx.save();
      if (o.shadow) { ctx.fillStyle = o.shadow; fill(x + scale, y + scale); }
      ctx.fillStyle = color;
      if (o.glow) { ctx.shadowColor = color; ctx.shadowBlur = Math.max(4, scale * 2.5); }
      fill(x, y);
      ctx.restore();
      return w;
    }

    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');
    const num = (v) => +v.toFixed(3);
    function toSVG(text, scale, color, opts) {
      const o = opts || {}, L = lay(text, o), C = L.cells, d = num(1 - hole(scale, o.gap, globalThis.devicePixelRatio) / scale), s = o.shadow ? 1 : 0;
      let path = '';
      if (d >= 1) {                                       // sin huecos: tiras horizontales
        for (let i = 0; i < C.length;) {
          let n = 1;
          while (C[i + n * 2] === C[i] + n && C[i + n * 2 + 1] === C[i + 1]) n++;
          path += 'M' + C[i] + ' ' + C[i + 1] + 'h' + n + 'v1h-' + n + 'z';
          i += n * 2;
        }
      } else for (let i = 0; i < C.length; i += 2) path += 'M' + C[i] + ' ' + C[i + 1] + 'h' + d + 'v' + d + 'h-' + d + 'z';
      const WW = Math.max(1, L.w) + s, HH = cellH + s, col = esc(color || 'currentColor');
      const shift = o.align === 'center' ? 'margin-left:' + -num(L.w * scale / 2) + 'px;' : o.align === 'right' ? 'margin-left:' + -num(L.w * scale) + 'px;' : '';
      return '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' + esc(text) + '" width="' + num(WW * scale) + '" height="' + num(HH * scale) +
        '" viewBox="0 0 ' + WW + ' ' + HH + '" style="display:block;flex:none;overflow:visible;' + shift +
        (o.glow ? 'filter:drop-shadow(0 0 ' + num(Math.max(2, scale * 1.2)) + 'px ' + col + ')' : '') + '">' +
        (s ? '<path transform="translate(1 1)" fill="' + esc(o.shadow) + '" d="' + path + '"/>' : '') +
        '<path fill="' + col + '" d="' + path + '"/></svg>';
    }
    function toElement(text, scale, color, opts) {
      const t = document.createElement('template');
      t.innerHTML = toSVG(text, scale, color, opts);
      return t.content.firstChild;
    }

    return { cellW: W, cellH, advance: W + space, capTop: TOP, capH: H, baseline, measure, draw, toSVG, toElement,
      glyph: (ch) => find(String(ch)).rows.slice(), chars: () => [...G.keys()].join('') };
  }

  NG.PIX = make(BIG, 9, true, 2);
  NG.PIX.small = make(SMALL, 7, false, 1);
})();
