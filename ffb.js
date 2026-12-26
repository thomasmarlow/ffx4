// ESTELA: force feedback. Manda (fuerza, volante, km/h) al puente local de servidor.mjs.
// fuerza: -1..1, positiva = empuja el volante a la derecha (la inversión para el daemon la hace el servidor).
// steer: -1..1, positivo = derecha.
(() => {
  const NG = (globalThis.NG = globalThis.NG || {});

  NG.createFFB = () => {
    const loc = globalThis.location;
    const usable = !!loc && loc.protocol === 'http:' &&
      (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') && typeof WebSocket === 'function';
    const data = new Float32Array(3); // little-endian en cualquier Mac
    let ws = null, timer = 0, delay = 1000, last = -Infinity, closed = !usable;
    // sendN: un solo buffer y una vista por cada N posible, para no crear objetos en cada cuadro
    const many = new Float32Array(11);
    const views = [];
    for (let n = 1; n <= 8; n++) views[n] = many.subarray(0, n + 3);

    function open() {
      if (closed) return;
      try {
        ws = new WebSocket(`ws://${loc.host}/ffb`);
      } catch {
        retry();
        return;
      }
      ws.onopen = () => { delay = 1000; };
      ws.onclose = retry;
      ws.onerror = () => {}; // después viene onclose
    }
    function retry() {
      ws = null;
      if (closed) return;
      clearTimeout(timer);
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 5000);
    }
    open();

    return {
      get connected() { return !!ws && ws.readyState === 1; },
      send(force, steer, kmh) {
        if (!ws || ws.readyState !== 1 || ws.bufferedAmount !== 0) return;
        const now = performance.now();
        if (now - last < 8) return;
        last = now;
        data[0] = force;
        data[1] = steer;
        data[2] = kmh;
        try { ws.send(data); } catch { /* se reconecta solo */ }
      },
      // forces: Float32Array de 1..8 muestras que cubren el último cuadro, en orden; dt: duración del cuadro (s).
      // El servidor las reparte en el tiempo. Un mensaje por llamada.
      sendN(forces, steer, kmh, dt = 1 / 60) {
        if (!ws || ws.readyState !== 1 || ws.bufferedAmount !== 0 || !forces) return;
        const n = Math.min(forces.length, 8);
        if (!n) return;
        const skip = forces.length - n; // si sobran, quedan las más nuevas
        for (let i = 0; i < n; i++) many[i] = forces[skip + i];
        many[n] = steer;
        many[n + 1] = kmh;
        many[n + 2] = dt;
        try { ws.send(views[n]); } catch { /* se reconecta solo */ }
      },
      close() {
        closed = true;
        clearTimeout(timer);
        if (ws) ws.close();
        ws = null;
      },
    };
  };
})();
