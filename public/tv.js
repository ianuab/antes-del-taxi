// =====================================================================
//  tv.js — Pantalla grande: crea la sala, muestra el QR y dibuja el mapa.
// =====================================================================
(() => {
  const socket = io();
  const $ = (id) => document.getElementById(id);
  const ver = (id) => ['config', 'lobby', 'juego', 'fin'].forEach((p) => $(p).classList.toggle('oculto', p !== id));

  let catalogo = null;       // { locales, tipos, reclamos }
  let estado = null, estadoPrev = null, tEstado = 0;
  let codigo = null;
  const COLOR_TIPO = { bar: '#ffb03c', disco: '#c46bff', comida: '#ff5f5f' };

  // ------------------------------------------------------ configuración
  const ahora = new Date(Date.now() + 40 * 60000);
  $('hora-salida').value = String(ahora.getHours()).padStart(2, '0') + ':' + String(Math.floor(ahora.getMinutes() / 5) * 5).padStart(2, '0');

  function crear(minutos) {
    socket.emit('crear_sala', { minutos, origen: location.origin });
  }
  $('btn-hora').onclick = () => {
    const [hh, mm] = $('hora-salida').value.split(':').map(Number);
    const objetivo = new Date(); objetivo.setHours(hh, mm, 0, 0);
    let min = Math.round((objetivo - Date.now()) / 60000);
    if (min <= 0) min += 24 * 60;
    crear(Math.min(120, Math.max(3, min)));
  };
  document.querySelectorAll('.rapidas .btn').forEach((b) => (b.onclick = () => crear(Number(b.dataset.min))));
  $('btn-empezar').onclick = () => socket.emit('empezar');

  // ------------------------------------------------------------ red
  socket.on('connect', () => {
    const guardada = sessionStorage.getItem('adt-sala');
    if (guardada) socket.emit('recuperar_sala', { codigo: guardada, origen: location.origin });
  });
  socket.on('sala_perdida', () => { sessionStorage.removeItem('adt-sala'); ver('config'); });
  socket.on('catalogo', (c) => { catalogo = c; });

  socket.on('sala', (s) => {
    codigo = s.codigo;
    sessionStorage.setItem('adt-sala', codigo);
    $('qr').src = s.qr;
    $('qr-mini').src = s.qr;
    $('codigo').textContent = s.codigo;
    $('codigo-mini').textContent = s.codigo;
    $('url-corta').textContent = location.host;
    $('lobby-min').textContent = Math.round(s.minutos);
    ver(s.fase === 'jugando' ? 'juego' : 'lobby');
  });

  socket.on('empieza', () => { ver('juego'); redimensionar(); });

  socket.on('estado', (e) => {
    estadoPrev = estado;
    estado = e;
    tEstado = performance.now();
    if (e.fase === 'lobby') pintarLobby(e);
    else if (e.fase === 'jugando') pintarPanel(e);
  });

  socket.on('aviso', (texto) => {
    const li = document.createElement('li');
    li.textContent = texto;
    const feed = $('feed');
    feed.prepend(li);
    while (feed.children.length > 7) feed.lastChild.remove();
  });

  socket.on('fin', (r) => { sessionStorage.removeItem('adt-sala'); pintarFin(r); ver('fin'); });

  // ------------------------------------------------------------ lobby
  function pintarLobby(e) {
    const ul = $('lobby-jugadores');
    const claves = e.jugadores.map((j) => j.id + j.nombre).join('|');
    if (ul.dataset.k !== claves) {
      ul.dataset.k = claves;
      ul.innerHTML = '';
      for (const j of e.jugadores) {
        const li = document.createElement('li');
        li.style.color = j.color;
        li.textContent = j.nombre;
        ul.appendChild(li);
      }
    }
    const n = e.jugadores.length;
    $('btn-empezar').disabled = n < 1;
    $('btn-empezar').textContent = n < 1 ? 'Esperando jugadores…' : `¡Empezar la noche! (${n} ${n === 1 ? 'jugador' : 'jugadores'})`;
  }

  // ------------------------------------------------------------ panel
  function franja(h) {
    if (h < 24) return '🍺 Hora de bares';
    if (h < 27) return '🪩 Hora de discotecas';
    return '🍔 Hora del after';
  }
  function pintarPanel(e) {
    $('reloj').textContent = e.hora;
    $('reloj').classList.toggle('cierre', e.cierre);
    $('franja').textContent = e.cierre ? '🔥 ¡Cierre de la noche! Ingresos ×1,5' : franja(e.h);
    $('barra-progreso').style.width = e.progreso * 100 + '%';
    const m = Math.floor(e.restanteS / 60), s = e.restanteS % 60;
    $('restante').textContent = `Quedan ${m}:${String(s).padStart(2, '0')} para el taxi`;

    const ol = $('ranking');
    ol.innerHTML = '';
    e.jugadores.forEach((j, i) => {
      const li = document.createElement('li');
      li.style.color = j.color;
      if (!j.conectado) li.className = 'off';
      const pos = document.createElement('span'); pos.className = 'pos'; pos.textContent = i + 1;
      const n = document.createElement('span'); n.className = 'n'; n.textContent = j.nombre;
      const sm = document.createElement('small'); sm.textContent = `💶 ${j.dinero} € · 🏠 ${j.locales}${j.conectado ? '' : ' · ausente'}`;
      n.appendChild(sm);
      const v = document.createElement('span'); v.className = 'v'; v.textContent = j.patrimonio + ' €';
      li.append(pos, n, v);
      ol.appendChild(li);
    });

    const ev = $('evento');
    if (e.evento && e.evento.tipo === 'portero') {
      ev.classList.remove('oculto');
      if (e.evento.eleccion) {
        const l = catalogo.locales.find((x) => x.id === e.evento.eleccion);
        ev.innerHTML = `<div class="t">🚪 ¡Decidido!</div><div class="s"></div>`;
        ev.querySelector('.s').textContent = `La cola de 20 personas va a ${l ? l.nombre : '?'}`;
      } else {
        ev.innerHTML = `<div class="t">🚪 PORTERO</div><div class="s"></div><div class="cuenta">${e.evento.quedan}</div>`;
        ev.querySelector('.s').textContent = `${e.evento.nombre} decide adónde va la cola. ¡Convencedle en voz alta!`;
      }
    } else ev.classList.add('oculto');
  }

  // -------------------------------------------------------------- fin
  function pintarFin(r) {
    const podio = $('podio');
    podio.innerHTML = '';
    const orden = [1, 0, 2];
    const alturas = [210, 160, 120];
    const medallas = ['👑', '🥈', '🥉'];
    for (const i of orden) {
      const j = r.ranking[i];
      if (!j) continue;
      const d = document.createElement('div');
      d.className = 'escalon';
      d.style.color = j.color;
      d.style.height = alturas[i] + 'px';
      d.style.animationDelay = (0.3 + (2 - i) * 0.25) + 's';
      d.innerHTML = `<div class="medalla">${medallas[i]}</div><div class="n"></div><div class="v">${j.patrimonio} €</div>`;
      d.querySelector('.n').textContent = j.nombre;
      podio.appendChild(d);
    }
    const t = $('fin-textos');
    t.innerHTML = '';
    const linea = (txt) => { const d = document.createElement('div'); d.textContent = txt; t.appendChild(d); };
    if (r.ganador) linea(`👑 ${r.ganador.nombre} elige el primer sitio de la noche.`);
    if (r.ultimo) linea(`😬 ${r.ultimo.nombre} cumple la consecuencia pactada (¿la música del taxi?).`);
    if (r.mejorLocal) linea(`⭐ Local estrella: ${r.mejorLocal.nombre} (${Math.round(r.mejorLocal.ganado)} € generados).`);
  }

  // =========================================================== MAPA
  const canvas = $('mapa');
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, DPR = 1, escala = 1, ox = 0, oy = 0;
  const MAPA_W = 1000, MAPA_H = 600;

  function redimensionar() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    escala = Math.min(W / (MAPA_W + 80), H / (MAPA_H + 80));
    ox = (W - MAPA_W * escala) / 2; oy = (H - MAPA_H * escala) / 2;
  }
  window.addEventListener('resize', redimensionar);

  // Cielo según la hora: atardecer → noche cerrada → amanecer
  function colorCielo(h) {
    const puntos = [
      [20, [70, 30, 110], [255, 120, 80]],
      [22, [30, 14, 70], [120, 40, 140]],
      [25, [8, 6, 28], [30, 14, 70]],
      [28, [14, 10, 45], [60, 30, 100]],
      [30, [90, 60, 140], [255, 150, 120]],
    ];
    let a = puntos[0], b = puntos[puntos.length - 1];
    for (let i = 0; i < puntos.length - 1; i++) if (h >= puntos[i][0] && h <= puntos[i + 1][0]) { a = puntos[i]; b = puntos[i + 1]; break; }
    const k = (h - a[0]) / (b[0] - a[0] || 1);
    const mix = (x, y) => x.map((v, i) => Math.round(v + (y[i] - v) * k));
    return [mix(a[1], b[1]), mix(a[2], b[2])];
  }

  // Manzanas del Eixample (octógonos con chaflán), precalculadas
  const costa = (x) => 770 - x * 0.3; // línea de costa (y) para cada x
  const manzanas = [];
  for (let x = 10; x < MAPA_W; x += 46) for (let y = 10; y < MAPA_H; y += 46) {
    if (y + 36 > costa(x + 36) - 6) continue; // mar
    manzanas.push([x, y]);
  }
  function octogono(x, y, s, c) {
    ctx.beginPath();
    ctx.moveTo(x + c, y); ctx.lineTo(x + s - c, y); ctx.lineTo(x + s, y + c); ctx.lineTo(x + s, y + s - c);
    ctx.lineTo(x + s - c, y + s); ctx.lineTo(x + c, y + s); ctx.lineTo(x, y + s - c); ctx.lineTo(x, y + c);
    ctx.closePath();
  }

  function dibujar() {
    requestAnimationFrame(dibujar);
    if (!estado || estado.fase === 'lobby' || !catalogo || $('juego').classList.contains('oculto')) return;
    const t = performance.now() / 1000;
    const alfa = Math.min(1, (performance.now() - tEstado) / 100);

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const [arriba, abajo] = colorCielo(estado.h);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, `rgb(${arriba})`);
    g.addColorStop(1, `rgb(${abajo.map((v) => Math.round(v * 0.35))})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    ctx.setTransform(DPR * escala, 0, 0, DPR * escala, DPR * ox, DPR * oy);

    // mar
    ctx.beginPath();
    ctx.moveTo(-400, costa(-400)); ctx.lineTo(MAPA_W + 400, costa(MAPA_W + 400));
    ctx.lineTo(MAPA_W + 400, MAPA_H + 400); ctx.lineTo(-400, MAPA_H + 400); ctx.lineTo(-400, costa(-400)); ctx.closePath();
    const mar = ctx.createLinearGradient(0, 300, 0, 650);
    mar.addColorStop(0, 'rgba(30, 80, 160, 0.35)'); mar.addColorStop(1, 'rgba(10, 30, 90, 0.6)');
    ctx.fillStyle = mar; ctx.fill();
    ctx.fillStyle = 'rgba(160, 200, 255, 0.35)';
    ctx.font = '700 15px Manrope, sans-serif';
    ctx.save(); ctx.translate(935, 585); ctx.rotate(-0.29); ctx.fillText('Mediterrani', 0, 0); ctx.restore();

    // manzanas
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    for (const [x, y] of manzanas) { octogono(x, y, 36, 8); ctx.fill(); }

    // Diagonal
    ctx.strokeStyle = 'rgba(255, 210, 60, 0.16)';
    ctx.lineWidth = 9;
    ctx.beginPath(); ctx.moveTo(-40, 60); ctx.lineTo(MAPA_W + 40, 380); ctx.stroke();
    ctx.fillStyle = 'rgba(255, 210, 60, 0.35)';
    ctx.font = '700 12px Manrope, sans-serif';
    ctx.save(); ctx.translate(40, 70); ctx.rotate(0.3); ctx.fillText('Av. Diagonal', 0, 0); ctx.restore();

    // ---- personas
    const p = estado.personas, q = estadoPrev ? estadoPrev.personas : null;
    const contador = {};
    ctx.fillStyle = 'rgba(255, 244, 220, 0.9)';
    for (let i = 0; i < p.length; i += 3) {
      let x = p[i], y = p[i + 1];
      if (p[i + 2] === 1) {
        // dentro de un local: en espiral alrededor
        const k = (contador[x + ',' + y] = (contador[x + ',' + y] || 0) + 1);
        const ang = k * 2.4 + t * 0.6, r = 33 + Math.sqrt(k) * 4.5;
        x += Math.cos(ang) * r; y += Math.sin(ang) * r;
        ctx.globalAlpha = 0.95;
        ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill();
      } else {
        if (q && q[i + 2] === 0) { x = q[i] + (x - q[i]) * alfa; y = q[i + 1] + (y - q[i + 1]) * alfa; }
        ctx.globalAlpha = 0.7;
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // ---- locales
    const jugadores = Object.fromEntries(estado.jugadores.map((j) => [j.id, j]));
    for (const l of catalogo.locales) {
      const s = estado.locales.find((x) => x.id === l.id);
      const dueno = s.dueno ? jugadores[s.dueno] : null;
      const color = dueno ? dueno.color : COLOR_TIPO[l.tipo];
      const caliente = s.mult >= 3;

      // halo (más grande y latiendo si es su hora)
      const rHalo = 30 + (caliente ? 26 + Math.sin(t * 4) * 5 : 8);
      const halo = ctx.createRadialGradient(l.x, l.y, 10, l.x, l.y, rHalo);
      halo.addColorStop(0, color + (caliente ? 'aa' : '55'));
      halo.addColorStop(1, color + '00');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(l.x, l.y, rHalo, 0, Math.PI * 2); ctx.fill();

      // círculo
      ctx.beginPath(); ctx.arc(l.x, l.y, 24, 0, Math.PI * 2);
      ctx.fillStyle = '#140a30'; ctx.fill();
      ctx.lineWidth = dueno ? 5 : 2.5;
      ctx.setLineDash(dueno ? [] : [5, 4]);
      ctx.strokeStyle = color; ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '22px "Apple Color Emoji","Segoe UI Emoji",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(catalogo.tipos[l.tipo].emoji, l.x, l.y + 1);

      // nombre + dueño
      ctx.font = '800 14px Manrope, sans-serif';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#fff';
      ctx.fillText(l.nombre, l.x, l.y + 44);
      ctx.font = '700 11px Manrope, sans-serif';
      ctx.fillStyle = dueno ? dueno.color : 'rgba(255,255,255,0.55)';
      ctx.fillText(dueno ? dueno.nombre : `En venta · ${s.precio} €`, l.x, l.y + 58);

      // multiplicador de la hora
      if (s.mult !== 1) {
        ctx.font = '900 12px Unbounded, sans-serif';
        const txt = '×' + String(s.mult).replace('.', ',');
        ctx.fillStyle = caliente ? '#ffd23c' : 'rgba(255,255,255,0.35)';
        ctx.fillText(txt, l.x + 30, l.y - 20);
      }
      // reclamo activo
      if (s.reclamo) {
        ctx.font = '20px "Apple Color Emoji","Segoe UI Emoji",sans-serif';
        ctx.fillText(catalogo.reclamos[s.reclamo.tipo].emoji, l.x - 30, l.y - 22 + Math.sin(t * 6) * 3);
      }
      if (s.protegido) {
        ctx.font = '13px "Apple Color Emoji","Segoe UI Emoji",sans-serif';
        ctx.fillText('🔒', l.x + 26, l.y + 22);
      }
    }
  }
  redimensionar();
  requestAnimationFrame(dibujar);
})();
