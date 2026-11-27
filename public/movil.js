// =====================================================================
//  movil.js — Mando del jugador: unirse, comprar, vender y reclamos.
// =====================================================================
(() => {
  const socket = io();
  const $ = (id) => document.getElementById(id);
  const ver = (id) => ['unirse', 'espera', 'juego', 'fin'].forEach((p) => $(p).classList.toggle('oculto', p !== id));

  let catalogo = null, estado = null, yo = null, sala = null, unido = false;
  const COLOR_TIPO = { bar: '#ffb03c', disco: '#c46bff', comida: '#ff5f5f' };

  // Identificador estable: si recargas o se corta la conexión, vuelves a ser tú
  let jugadorId = null;
  try { jugadorId = localStorage.getItem('adt-id'); } catch (_) {}
  if (!jugadorId) {
    jugadorId = 'j' + Math.random().toString(36).slice(2, 10);
    try { localStorage.setItem('adt-id', jugadorId); } catch (_) {}
  }

  const params = new URLSearchParams(location.search);
  if (params.get('sala')) $('codigo').value = params.get('sala').toUpperCase();
  try { $('nombre').value = localStorage.getItem('adt-nombre') || ''; } catch (_) {}
  if ($('codigo').value) setTimeout(() => $('nombre').focus(), 200);

  function unirse() {
    const codigo = $('codigo').value.trim().toUpperCase();
    const nombre = $('nombre').value.trim();
    if (codigo.length !== 4) return ($('error').textContent = 'El código tiene 4 letras');
    if (!nombre) return ($('error').textContent = 'Pon tu nombre');
    try { localStorage.setItem('adt-nombre', nombre); } catch (_) {}
    socket.emit('unirse', { codigo, nombre, jugadorId });
  }
  $('form-unirse').addEventListener('submit', (e) => { e.preventDefault(); unirse(); });

  // ------------------------------------------------------------- red
  socket.on('connect', () => { if (unido) unirse(); }); // reconexión automática
  socket.on('catalogo', (c) => { catalogo = c; });
  socket.on('error_juego', (d) => { $('error').textContent = d.msg; ver('unirse'); unido = false; });

  socket.on('unido', (d) => {
    unido = true;
    sala = d.codigo;
    $('error').textContent = '';
    const f = $('ficha-espera');
    f.style.background = d.color;
    f.textContent = ($('nombre').value.trim()[0] || '?').toUpperCase();
    $('punto').style.background = d.color;
    $('punto').style.color = d.color;
    $('mi-nombre').textContent = $('nombre').value.trim();
    ver(d.fase === 'jugando' ? 'juego' : 'espera');
  });

  socket.on('empieza', () => ver('juego'));

  socket.on('resultado', (r) => toast(r.msg, !r.ok));

  socket.on('estado', (e) => {
    if (!unido || !catalogo) return;
    estado = e;
    yo = e.jugadores.find((j) => j.id === jugadorId);
    if (e.fase === 'jugando') {
      if ($('juego').classList.contains('oculto') && !$('espera').classList.contains('oculto')) ver('juego');
      pintar();
    }
  });

  socket.on('fin', (r) => {
    if (!unido) return;
    const pos = r.ranking.findIndex((j) => j.id === jugadorId) + 1;
    $('mi-puesto').textContent = pos ? pos + '.º' : '';
    let txt = '';
    if (r.ganador && r.ganador.id === jugadorId) txt = '👑 ¡Has ganado! Eliges el primer sitio de la noche.';
    else if (r.ultimo && r.ultimo.id === jugadorId) txt = '😬 Te toca cumplir la consecuencia pactada…';
    else if (r.ganador) txt = `👑 ${r.ganador.nombre} elige el primer sitio.`;
    $('fin-texto').textContent = txt;
    ver('fin');
    unido = false;
  });

  // ------------------------------------------------------------ toast
  let tToast = null;
  function toast(msg, mal) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('mal', !!mal);
    t.classList.add('ver');
    clearTimeout(tToast);
    tToast = setTimeout(() => t.classList.remove('ver'), 1800);
    if (navigator.vibrate) navigator.vibrate(mal ? [40, 40, 40] : 30);
  }

  // ----------------------------------------------------------- pintar
  let firmaLista = '', firmaPortero = '', dineroAnterior = null;

  function pintar() {
    const e = estado;
    $('hora').textContent = e.hora;
    $('hora').classList.toggle('cierre', e.cierre);
    if (yo) {
      const d = Math.round(yo.dinero);
      const el = $('dinero');
      el.textContent = d + ' €';
      if (dineroAnterior !== null && d !== dineroAnterior) {
        el.classList.toggle('sube', d > dineroAnterior);
        el.classList.toggle('baja', d < dineroAnterior);
      }
      dineroAnterior = d;
      const pos = e.jugadores.indexOf(yo) + 1;
      $('sub-dinero').textContent = `Patrimonio ${yo.patrimonio} € · ${pos}.º de ${e.jugadores.length}`;
    }
    pintarPortero(e);
    pintarLista(e);
  }

  function pintarPortero(e) {
    const caja = $('portero');
    const ev = e.evento;
    const firma = ev ? `${ev.jugadorId}|${ev.eleccion}|${ev.jugadorId === jugadorId}` : '';
    if (firma === firmaPortero) {
      const c = caja.querySelector('.cuenta');
      if (c && ev) c.textContent = ev.quedan + ' s';
      return;
    }
    firmaPortero = firma;
    if (!ev) { caja.classList.add('oculto'); return; }
    caja.classList.remove('oculto');
    caja.innerHTML = '';
    const h = document.createElement('h3');
    const p = document.createElement('p');
    caja.append(h, p);
    if (ev.eleccion) {
      const l = catalogo.locales.find((x) => x.id === ev.eleccion);
      h.textContent = '🚪 ¡Decidido!';
      p.textContent = `La cola va a ${l ? l.nombre : '?'}`;
    } else if (ev.jugadorId === jugadorId) {
      if (navigator.vibrate) navigator.vibrate([100, 60, 100]);
      h.textContent = '🚪 ¡ERES EL PORTERO!';
      p.innerHTML = 'Elige adónde va la cola de 20 personas. Te quedan <span class="cuenta"></span>';
      p.querySelector('.cuenta').textContent = ev.quedan + ' s';
      const op = document.createElement('div');
      op.className = 'opciones';
      for (const l of catalogo.locales) {
        const b = document.createElement('button');
        b.className = 'btn sec';
        b.textContent = catalogo.tipos[l.tipo].emoji + ' ' + l.nombre;
        b.onclick = () => socket.emit('decision_portero', { localId: l.id });
        op.appendChild(b);
      }
      caja.appendChild(op);
    } else {
      h.textContent = `🚪 ${ev.nombre} es el portero`;
      p.innerHTML = '¡Convéncele en voz alta de que mande la cola a tu local! <span class="cuenta"></span>';
      p.querySelector('.cuenta').textContent = ev.quedan + ' s';
    }
  }

  function textoMult(m) {
    if (m >= 3) return ['🔥 ×3 ahora', 'hot'];
    if (m <= 0.2) return ['💤 ×0,2', 'frio'];
    if (m < 1) return ['×' + String(m).replace('.', ','), 'frio'];
    return ['×1', ''];
  }

  function pintarLista(e) {
    const dinero = yo ? yo.dinero : 0;
    const filas = catalogo.locales.map((l) => {
      const s = e.locales.find((x) => x.id === l.id);
      const coste = Math.round(s.dueno ? s.precio * 1.5 : s.precio);
      return { l, s, coste, mio: s.dueno === jugadorId, puedo: dinero >= coste };
    });
    // Mis locales primero; luego los que están en su mejor hora; luego el resto
    filas.sort((a, b) => (b.mio - a.mio) || (b.s.mult - a.s.mult) || (a.coste - b.coste));

    const firma = filas.map((f) => [f.l.id, f.s.dueno, f.s.precio, f.s.mult, f.s.reclamo && f.s.reclamo.tipo, f.s.protegido, f.puedo,
      f.mio ? Object.values(catalogo.reclamos).map((r) => dinero >= r.coste).join('') : ''].join(':')).join('|');

    if (firma === firmaLista) {
      // Solo actualizar números (personas dentro y segundos de reclamo)
      for (const f of filas) {
        const d = document.querySelector(`[data-dentro="${f.l.id}"]`);
        if (d) d.textContent = f.s.dentro;
        const r = document.querySelector(`[data-rec="${f.l.id}"]`);
        if (r && f.s.reclamo) r.textContent = `${catalogo.reclamos[f.s.reclamo.tipo].emoji} ${catalogo.reclamos[f.s.reclamo.tipo].nombre} activo · ${f.s.reclamo.quedan} s`;
      }
      return;
    }
    firmaLista = firma;

    const lista = $('lista');
    lista.innerHTML = '';
    let seccionActual = null;
    const jugadores = Object.fromEntries(e.jugadores.map((j) => [j.id, j]));

    for (const f of filas) {
      const sec = f.mio ? 'Tus locales' : 'La ciudad';
      if (sec !== seccionActual) {
        seccionActual = sec;
        const h = document.createElement('div');
        h.className = 'seccion';
        h.textContent = sec;
        lista.appendChild(h);
      }
      const { l, s } = f;
      const dueno = s.dueno ? jugadores[s.dueno] : null;
      const card = document.createElement('div');
      card.className = 'local' + (f.mio ? ' mio' : '');
      card.style.setProperty('--c', dueno ? dueno.color : COLOR_TIPO[l.tipo]);

      const [tm, cls] = textoMult(s.mult);
      card.innerHTML = `
        <div class="top">
          <div class="emoji">${catalogo.tipos[l.tipo].emoji}</div>
          <div class="info"><div class="nom"></div><div class="det"></div></div>
          <span class="badge ${cls}">${tm}</span>
        </div>`;
      card.querySelector('.nom').textContent = l.nombre;
      const det = card.querySelector('.det');
      det.innerHTML = `${l.zona} · 👥 <span data-dentro="${l.id}">${s.dentro}</span> · `;
      det.append(dueno ? (f.mio ? 'Tuyo' : 'De ' + dueno.nombre) : 'En venta');

      const acc = document.createElement('div');
      acc.className = 'acciones';
      const boton = (texto, clase, fn, activo = true) => {
        const b = document.createElement('button');
        b.className = 'btn ' + clase;
        b.textContent = texto;
        b.disabled = !activo;
        b.onclick = fn;
        acc.appendChild(b);
      };

      if (f.mio) {
        if (s.reclamo) {
          const r = document.createElement('div');
          r.className = 'activo-rec';
          r.dataset.rec = l.id;
          r.textContent = `${catalogo.reclamos[s.reclamo.tipo].emoji} ${catalogo.reclamos[s.reclamo.tipo].nombre} activo · ${s.reclamo.quedan} s`;
          card.appendChild(r);
        } else {
          for (const [tipo, r] of Object.entries(catalogo.reclamos)) {
            boton(`${r.emoji} ${r.nombre} ${r.coste}€`, 'rec', () => socket.emit('reclamo', { localId: l.id, tipo }), dinero >= r.coste);
          }
        }
        boton(`Vender ${Math.round(s.precio * 0.7)} €`, 'sec', () => socket.emit('vender', { localId: l.id }));
      } else if (s.dueno) {
        boton(s.protegido ? '🔒 Protegido' : `Quitárselo · ${f.coste} €`, 'peligro', () => socket.emit('comprar', { localId: l.id }), f.puedo && !s.protegido);
      } else {
        boton(`Comprar · ${f.coste} €`, '', () => socket.emit('comprar', { localId: l.id }), f.puedo);
      }
      card.appendChild(acc);
      lista.appendChild(card);
    }
  }
})();
