'use strict';
/* ============================================================
   Antes del Taxi: mando del móvil.
   Protocolo de DISENO.md. Con ?demo=1 usa un servidor falso local
   (abajo del todo) para probar sin el servidor de Ian.
   ============================================================ */

const PARAMS = new URLSearchParams(location.search);
const DEMO = PARAMS.has('demo');
const CLAVE = { id: 'adt_jugadorId', nombre: 'adt_nombre', codigo: 'adt_codigo' };
const COMPRABLES = ['local', 'transporte', 'servicio'];

const S = {
  tablero: null,
  socket: null,
  yo: null,          // { jugadorId, color, ficha } del evento "unido"
  estado: null,
  eraMiTurno: false,
  enviando: false,   // esperando "resultado" de una acción
  ultimaAccion: null,
  nota: null,        // lo último que me ha pasado en este turno: { texto, color }
  dinero: null,
};

// ---------- utilidades ----------
const $ = (sel) => document.querySelector(sel);
const formatoNum = new Intl.NumberFormat('es-ES');
const euros = (n) => `${formatoNum.format(n)} €`;

function crear(tag, clase, texto) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto != null) e.textContent = texto;
  return e;
}

function pintarChip(el, j) {
  el.textContent = j.ficha;
  el.style.setProperty('--color', j.color);
}

let temporizadorToast;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(temporizadorToast);
  temporizadorToast = setTimeout(() => { t.hidden = true; }, 3500);
}

function mostrar(nombre) {
  for (const p of document.querySelectorAll('.pantalla')) {
    p.classList.toggle('activa', p.id === `p-${nombre}`);
  }
}

function irAFase(fase) {
  if (fase === 'jugando') mostrar('juego');
  else if (fase === 'fin') mostrar('fin');
  else mostrar('espera');
}

function vibrar(patron) {
  if (navigator.vibrate) navigator.vibrate(patron);
}

// Que la pantalla no se apague mientras el móvil hace de mando
let bloqueoPantalla = null;
async function mantenerPantalla() {
  try {
    if ('wakeLock' in navigator && !bloqueoPantalla && document.visibilityState === 'visible') {
      bloqueoPantalla = await navigator.wakeLock.request('screen');
      bloqueoPantalla.addEventListener('release', () => { bloqueoPantalla = null; });
    }
  } catch { /* el navegador no lo permite: no pasa nada */ }
}
document.addEventListener('visibilitychange', () => { if (S.yo) mantenerPantalla(); });

// ============================================================
// Unirse
// ============================================================

function guardado() {
  return {
    id: localStorage.getItem(CLAVE.id),
    nombre: localStorage.getItem(CLAVE.nombre) || '',
    codigo: localStorage.getItem(CLAVE.codigo) || '',
  };
}

function unirse(codigo, nombre) {
  const g = guardado();
  // Solo reutilizamos el jugadorId si es de esta misma sala
  const jugadorId = g.codigo === codigo ? g.id : null;
  localStorage.setItem(CLAVE.nombre, nombre);
  localStorage.setItem(CLAVE.codigo, codigo);
  $('#btn-unirse').disabled = true;
  S.socket.emit('unirse', { codigo, nombre, jugadorId });
}

function configurarFormulario() {
  const g = guardado();
  const codigo = $('#codigo');
  codigo.value = (PARAMS.get('sala') || g.codigo || '').toUpperCase().slice(0, 4);
  $('#nombre').value = g.nombre;
  codigo.addEventListener('input', () => {
    codigo.value = codigo.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  });
  $('#form-unirse').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!S.socket) return toast('Todavía no hay conexión con el servidor');
    const c = codigo.value.trim();
    const n = $('#nombre').value.trim();
    if (c.length !== 4) return toast('El código tiene 4 letras');
    if (!n) return toast('Escribe tu nombre');
    unirse(c, n);
  });
}

/** Al abrir la página (o al reconectar) volvemos a entrar con el mismo jugador. */
function reentrar() {
  const g = guardado();
  const salaUrl = (PARAMS.get('sala') || '').toUpperCase();
  if (S.yo) return unirse(g.codigo, g.nombre);
  if (g.id && g.codigo && g.nombre && (!salaUrl || salaUrl === g.codigo)) unirse(g.codigo, g.nombre);
}

// ============================================================
// Pintar
// ============================================================

function pintarEspera(e) {
  pintarChip($('#espera-ficha'), S.yo);
  const yo = e.jugadores.find((j) => j.id === S.yo.jugadorId);
  $('#titulo-espera').textContent = yo ? `Ya estás dentro, ${yo.nombre}` : 'Ya estás dentro';
  const items = e.jugadores.map((j) => {
    const li = crear('li');
    const chip = crear('span', 'chip-ficha');
    pintarChip(chip, j);
    li.append(chip, crear('span', null, j.nombre));
    return li;
  });
  $('#espera-lista').replaceChildren(...items);
}

const PANELES = ['tirar', 'animando', 'decidir', 'carcel', 'otro'];

function pintarCuenta(sel, quedan) {
  const el = $(sel);
  el.textContent = quedan;
  el.parentElement.classList.toggle('urgente', quedan <= 10);
}

// ---------- Tarjeta de la casilla ----------
const CABECERA_TIPO = {
  transporte: 'Transporte', servicio: 'Servicio', impuesto: 'Pagas al banco', carta: 'Carta',
  salida: 'Salida', carcel: 'De visita', parking: 'Descanso', ve_carcel: 'Sin batería',
};

function descripcion(c) {
  switch (c.tipo) {
    case 'impuesto': return `Pagas ${euros(c.importe)} al banco`;
    case 'carta': return 'Mira la carta en la tele';
    case 'salida': return `Cobras ${euros(c.cobro)} al pasar`;
    case 'carcel': return 'Solo estás de visita';
    case 'parking': return 'Aquí no pasa nada';
    case 've_carcel': return 'Te vas a Sin batería';
    default: return '';
  }
}

function datosAlquiler(c) {
  const R = S.tablero.reglas;
  if (c.tipo === 'local') {
    return [['Precio', euros(c.precio)], ['Alquiler', euros(c.alquiler)],
      ['Con todo el grupo', euros(c.alquiler * R.grupo_completo_x)]];
  }
  if (c.tipo === 'transporte') {
    return [['Precio', euros(c.precio)], ['Alquiler', `${R.alquiler_transporte.join(' / ')} €`]];
  }
  return [['Precio', euros(c.precio)], ['Alquiler', `dados × ${R.multiplicador_servicio[0]}`]];
}

function pintarDecidir(e, yo, t, quedan) {
  const c = S.tablero.casillas[yo.posicion];
  if (!c) return;
  const grupo = c.grupo && S.tablero.grupos[c.grupo];
  const comprable = COMPRABLES.includes(c.tipo);
  $('.tarjeta').style.setProperty('--cabecera', grupo ? grupo.color : 'var(--suave)');
  $('#tarjeta-cabecera').textContent = grupo ? grupo.nombre : (CABECERA_TIPO[c.tipo] || 'Casilla');
  $('#tarjeta-emoji').textContent = c.emoji;
  $('#tarjeta-nombre').textContent = c.nombre;
  const datos = comprable ? datosAlquiler(c) : [];
  $('#tarjeta-datos').replaceChildren(...datos.flatMap(([k, v]) => [crear('dt', null, k), crear('dd', null, v)]));

  // Nota de abajo: lo que acaba de pasar, o qué significa la casilla
  const p = (e.propiedades || {})[c.id];
  const dueno = p && e.jugadores.find((j) => j.id === p.dueno);
  let nota = S.nota ? S.nota.texto : '';
  let color = S.nota ? S.nota.color : null;
  if (!nota) {
    if (t.puedeComprar) nota = `Si lo compras te quedan ${euros(yo.dinero - c.precio)}`;
    else if (dueno) { nota = dueno.id === yo.id ? 'Es tuyo' : `Es de ${dueno.ficha} ${dueno.nombre}`; color = dueno.color; }
    else if (comprable && yo.dinero < c.precio) nota = 'No te llega el dinero';
    else nota = descripcion(c);
  }
  const notaEl = $('#tarjeta-nota');
  notaEl.textContent = nota;
  notaEl.classList.toggle('con-color', !!color);
  if (color) notaEl.style.setProperty('--nota-color', color);

  $('#botones-compra').hidden = !t.puedeComprar;
  $('#btn-pasar').hidden = !!t.puedeComprar;
  if (comprable) $('#btn-comprar').textContent = `Comprar por ${euros(c.precio)}`;
  const cuenta = $('#decidir-cuenta');
  cuenta.textContent = t.autoFinEn != null ? `Siguiente turno en ${t.autoFinEn} s` : `${quedan} s para decidir`;
  cuenta.classList.toggle('urgente', t.autoFinEn == null && quedan <= 10);
}

// ---------- Mis locales (sin botón Reformar) ----------
function alquilerActual(c, p, props, yoId) {
  const R = S.tablero.reglas;
  const casillas = S.tablero.casillas;
  const cuantos = (tipo) => casillas.filter((o) => o.tipo === tipo && props[o.id] && props[o.id].dueno === yoId).length;
  if (c.tipo === 'local') {
    if (p.nivel > 0 && R.reformas[p.nivel - 1]) return euros(c.alquiler * R.reformas[p.nivel - 1].x);
    const grupo = casillas.filter((o) => o.grupo === c.grupo);
    const completo = grupo.every((o) => props[o.id] && props[o.id].dueno === yoId);
    return euros(c.alquiler * (completo ? R.grupo_completo_x : 1));
  }
  if (c.tipo === 'transporte') return euros(R.alquiler_transporte[Math.max(0, cuantos('transporte') - 1)]);
  return `dados × ${R.multiplicador_servicio[Math.max(0, cuantos('servicio') - 1)]}`;
}

function detalleLocal(c, props, yoId) {
  const casillas = S.tablero.casillas;
  if (c.tipo !== 'local') {
    const total = casillas.filter((o) => o.tipo === c.tipo).length;
    const mios = casillas.filter((o) => o.tipo === c.tipo && props[o.id] && props[o.id].dueno === yoId).length;
    return `${mios} de ${total} ${c.tipo === 'transporte' ? 'transportes' : 'servicios'}`;
  }
  const grupo = S.tablero.grupos[c.grupo];
  const delGrupo = casillas.filter((o) => o.grupo === c.grupo);
  const mios = delGrupo.filter((o) => props[o.id] && props[o.id].dueno === yoId).length;
  return mios === delGrupo.length ? `${grupo.nombre} completo: alquiler doble` : `${mios} de ${delGrupo.length} en ${grupo.nombre}`;
}

function pintarMisLocales(e, yo) {
  const props = e.propiedades || {};
  const mios = Object.entries(props)
    .filter(([, p]) => p.dueno === yo.id)
    .map(([id, p]) => ({ c: S.tablero.casillas[id], p }))
    .filter((x) => x.c)
    .sort((a, b) => a.c.id - b.c.id);
  $('#mis-locales-n').textContent = mios.length;
  const items = mios.map(({ c, p }) => {
    const li = crear('li');
    const grupo = c.grupo && S.tablero.grupos[c.grupo];
    if (grupo) li.style.setProperty('--grupo', grupo.color);
    const textos = crear('div', 'll-textos');
    textos.append(crear('span', 'll-nombre', c.nombre), crear('span', 'll-detalle', detalleLocal(c, props, yo.id)));
    const alquiler = crear('span', 'll-alquiler', alquilerActual(c, p, props, yo.id));
    alquiler.append(crear('small', null, 'de alquiler'));
    li.append(crear('span', 'll-franja'), crear('span', 'll-emoji', c.emoji), textos, alquiler);
    // Reformas: solo locales con el grupo completo
    const R = S.tablero.reglas;
    if (p.nivel > 0 && R.reformas[p.nivel - 1]) textos.firstChild.append(crear('span', 'll-nivel', R.reformas[p.nivel - 1].emoji.repeat(1)));
    const delGrupo = c.grupo ? S.tablero.casillas.filter((o) => o.grupo === c.grupo) : [];
    const completo = c.tipo === 'local' && delGrupo.every((o) => props[o.id] && props[o.id].dueno === yo.id);
    if (completo && p.nivel < R.reformas.length) {
      const sig = R.reformas[p.nivel];
      const coste = Math.round(c.precio * R.coste_reforma_pct);
      const t = e.turno;
      const enTurno = !!t && t.jugadorId === yo.id && ['tirar', 'decidir', 'carcel'].includes(t.fase);
      const b = crear('button', 'btn-reformar', enTurno ? `${sig.emoji} Poner ${sig.nombre} · ${euros(coste)} (alquiler ×${sig.x})` : `${sig.emoji} ${sig.nombre}: solo en tu turno`);
      b.type = 'button';
      b.disabled = !enTurno || yo.dinero < coste || S.enviando;
      b.addEventListener('click', () => { vibrar(40); accion('reformar', { casilla: c.id }); });
      li.classList.add('con-reforma');
      li.append(b);
    }
    return li;
  });
  if (!items.length) items.push(crear('li', 'vacio', 'Todavía no tienes locales: cómpralos cuando caigas en uno libre.'));
  $('#lista-locales').replaceChildren(...items);
}

function pintarJuego(e, yo) {
  pintarMisLocales(e, yo);
  pintarTratos(e, yo);
  // Barra superior
  $('.barra').style.setProperty('--color', yo.color);
  pintarChip($('#yo-ficha'), yo);
  $('#yo-nombre').textContent = yo.nombre;
  const dinero = $('#yo-dinero');
  dinero.textContent = euros(yo.dinero);
  if (S.dinero != null && yo.dinero !== S.dinero) {
    dinero.classList.remove('sube', 'baja');
    void dinero.offsetWidth;
    dinero.classList.add(yo.dinero > S.dinero ? 'sube' : 'baja');
  }
  S.dinero = yo.dinero;

  const casilla = S.tablero.casillas[yo.posicion];
  let dondeEstoy = casilla ? `Estás en ${casilla.emoji} ${casilla.nombre}` : '';
  if (yo.enCarcel) dondeEstoy = '🪫 Estás sin batería';
  else if (casilla && casilla.tipo === 'carcel') dondeEstoy += ', de visita';
  $('#mi-casilla').textContent = dondeEstoy;

  // ¿De quién es el turno?
  const t = e.turno;
  const miTurno = !!t && t.jugadorId === yo.id;
  if (miTurno && !S.eraMiTurno) vibrar([160, 80, 160]);
  if (!miTurno) S.nota = null;
  S.eraMiTurno = miTurno;

  const total = S.tablero.reglas.turno_segundos;
  const quedan = t ? Math.max(0, Math.min(total, t.quedan ?? total)) : total;
  const panel = miTurno && PANELES.includes(t.fase) ? t.fase : 'otro';
  for (const p of PANELES) $(`#panel-${p}`).hidden = p !== panel;

  if (panel === 'tirar') {
    pintarCuenta('#tirar-quedan', quedan);
    $('#btn-tirar').disabled = S.enviando;
  } else if (panel === 'decidir') {
    pintarDecidir(e, yo, t, quedan);
  } else if (panel === 'carcel') {
    $('#btn-powerbank').hidden = !yo.powerbank;
    pintarCuenta('#carcel-quedan', quedan);
  } else if (panel === 'otro') {
    const otro = t && e.jugadores.find((j) => j.id === t.jugadorId);
    if (otro) {
      pintarChip($('#otro-ficha'), otro);
      $('#otro-nombre').textContent = otro.nombre;
      const espera = t.fase !== 'animando';
      const cuenta = $('#otro-cuenta');
      cuenta.textContent = espera ? `${quedan} s` : 'Moviendo ficha…';
      cuenta.classList.toggle('pequena', !espera);
      cuenta.classList.toggle('urgente', espera && quedan <= 10);
    }
  }
  for (const b of document.querySelectorAll('.zona-accion button')) b.disabled = S.enviando;
}

// ============================================================
// Acciones y eventos del servidor
// ============================================================

let temporizadorEnvio;
function accion(evento, datos) {
  if (S.enviando || !S.socket) return;
  S.enviando = true;
  S.ultimaAccion = evento;
  for (const b of document.querySelectorAll('.zona-accion button')) b.disabled = true;
  S.socket.emit(evento, datos);
  clearTimeout(temporizadorEnvio);
  temporizadorEnvio = setTimeout(terminarEnvio, 4000); // por si no llega "resultado"
}

function terminarEnvio() {
  S.enviando = false;
  clearTimeout(temporizadorEnvio);
  for (const b of document.querySelectorAll('.zona-accion button')) b.disabled = false;
}

function onUnido(d) {
  S.yo = d;
  localStorage.setItem(CLAVE.id, d.jugadorId);
  $('#btn-unirse').disabled = false;
  mantenerPantalla();
  if (S.estado) onEstado(S.estado);
  irAFase(d.fase);
}

function onEstado(e) {
  if (!S.yo || !e) return;
  S.estado = e;
  const yo = e.jugadores.find((j) => j.id === S.yo.jugadorId);
  if (!yo) return;
  irAFase(e.fase);
  if (e.fase === 'jugando') pintarJuego(e, yo);
  else if (e.fase === 'lobby') pintarEspera(e);
}

function onError(d) {
  $('#btn-unirse').disabled = false;
  if (!S.yo) {
    localStorage.removeItem(CLAVE.id); // el jugador guardado ya no sirve
    mostrar('unirse');
  }
  toast((d && d.msg) || 'Error del servidor');
}

function onResultado(r) {
  terminarEnvio();
  if (!r) return;
  if (!r.ok && r.msg) toast(r.msg);
  else if (r.ok && r.msg && S.ultimaAccion === 'tirar') $('#texto-dados').textContent = r.msg;
  else if (r.ok && r.msg) toast(r.msg);
  if (S.estado) onEstado(S.estado);
}

// ---------- Tratos entre jugadores ----------
function textoLote(l) {
  const partes = (l.casillas || []).map((id) => {
    const c = S.tablero.casillas[id];
    return c ? `${c.emoji} ${c.nombre}` : '';
  });
  if (l.dinero) partes.push(euros(l.dinero));
  return partes.length ? partes.join(' + ') : 'nada';
}

function casillasDe(e, jugadorId) {
  return Object.entries(e.propiedades || {})
    .filter(([, p]) => p.dueno === jugadorId)
    .map(([id]) => S.tablero.casillas[id])
    .filter(Boolean)
    .sort((a, b) => a.id - b.id);
}

function pintarChecks(cont, casillas, nombre) {
  const marcados = new Set([...cont.querySelectorAll('input:checked')].map((i) => Number(i.value)));
  const firma = casillas.map((c) => c.id).join(',');
  if (cont.dataset.firma === firma) return; // no repintar mientras se edita
  cont.dataset.firma = firma;
  if (!casillas.length) { cont.replaceChildren(crear('span', 'vacio', `${nombre} no tiene locales`)); return; }
  cont.replaceChildren(...casillas.map((c) => {
    const l = crear('label');
    const grupo = c.grupo && S.tablero.grupos[c.grupo];
    if (grupo) l.style.setProperty('--grupo', grupo.color);
    const i = crear('input');
    i.type = 'checkbox';
    i.value = c.id;
    i.checked = marcados.has(c.id);
    l.append(i, `${c.emoji} ${c.nombre}`);
    return l;
  }));
}

function pintarTratos(e, yo) {
  const tratos = e.tratos || [];
  const otros = e.jugadores.filter((j) => j.id !== yo.id && !j.arruinado);

  // 1) Trato que me proponen
  const entrante = tratos.find((t) => t.a === yo.id);
  const caja = $('#trato-entrante');
  if (entrante) {
    if (caja.dataset.id !== String(entrante.id)) { caja.dataset.id = entrante.id; vibrar([120, 60, 120, 60, 120]); }
    const de = jugadorDe(entrante.de);
    $('#te-de').textContent = de ? `${de.ficha} ${de.nombre}` : 'Alguien';
    $('#te-doy').textContent = textoLote(entrante.doy);
    $('#te-pido').textContent = textoLote(entrante.pido);
    $('#te-quedan').textContent = `Caduca en ${entrante.quedan} s`;
    caja.hidden = false;
  } else {
    caja.hidden = true;
    caja.dataset.id = '';
  }

  // 2) Mi trato pendiente
  const mio = tratos.find((t) => t.de === yo.id);
  $('#mi-trato').hidden = !mio;
  $('#form-trato').hidden = !!mio || yo.arruinado;
  if (mio) {
    const a = jugadorDe(mio.a);
    $('#mt-a').textContent = a ? a.nombre : '…';
    $('#mt-quedan').textContent = `${mio.quedan} s`;
    $('#mt-texto').textContent = `Das ${textoLote(mio.doy)} · pides ${textoLote(mio.pido)}`;
  }
  $('#tratos-n').hidden = !entrante;

  // 3) Formulario
  const sel = $('#ft-jugador');
  const firmaSel = otros.map((j) => j.id + j.nombre).join('|');
  if (sel.dataset.firma !== firmaSel) {
    const actual = sel.value;
    sel.dataset.firma = firmaSel;
    sel.replaceChildren(...otros.map((j) => { const o = crear('option', null, `${j.ficha} ${j.nombre}`); o.value = j.id; return o; }));
    if (otros.some((j) => j.id === actual)) sel.value = actual;
  }
  const otro = otros.find((j) => j.id === sel.value);
  pintarChecks($('#ft-doy'), casillasDe(e, yo.id), 'Tú');
  pintarChecks($('#ft-pido'), otro ? casillasDe(e, otro.id) : [], otro ? otro.nombre : 'Nadie');
}

function iniciarTratos() {
  $('#ft-jugador').addEventListener('change', () => {
    $('#ft-pido').dataset.firma = '';
    if (S.estado && S.yo) onEstado(S.estado);
  });
  $('#form-trato').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const leer = (sel) => [...document.querySelectorAll(`${sel} input:checked`)].map((i) => Number(i.value));
    const datos = {
      a: $('#ft-jugador').value,
      doy: { casillas: leer('#ft-doy'), dinero: Number($('#ft-doy-dinero').value) || 0 },
      pido: { casillas: leer('#ft-pido'), dinero: Number($('#ft-pido-dinero').value) || 0 },
    };
    if (!datos.a) return toast('No hay nadie con quien tratar');
    S.ultimaAccion = 'proponer_trato';
    S.socket.emit('proponer_trato', datos);
    $('#ft-doy-dinero').value = '';
    $('#ft-pido-dinero').value = '';
    for (const i of document.querySelectorAll('#form-trato input[type=checkbox]')) i.checked = false;
  });
  const responder = (acepta) => {
    const id = Number($('#trato-entrante').dataset.id);
    if (!id) return;
    S.ultimaAccion = 'responder_trato';
    S.socket.emit('responder_trato', { id, acepta });
    $('#trato-entrante').hidden = true;
  };
  $('#te-aceptar').addEventListener('click', () => { vibrar(40); responder(true); });
  $('#te-rechazar').addEventListener('click', () => responder(false));
  $('#mt-retirar').addEventListener('click', () => {
    const mio = S.estado && (S.estado.tratos || []).find((t) => soyYo(t.de));
    if (mio) S.socket.emit('responder_trato', { id: mio.id, acepta: false });
  });
}

function soyYo(id) { return !!S.yo && id === S.yo.jugadorId; }
function esMiTurno() { return !!S.estado && !!S.estado.turno && soyYo(S.estado.turno.jugadorId); }
function jugadorDe(id) { return S.estado && S.estado.jugadores.find((j) => j.id === id); }

function onDados(d) {
  if (!soyYo(d.jugadorId)) return;
  S.nota = null;
  $('#texto-dados').textContent = `Has sacado ${d.d1} y ${d.d2}${d.dobles ? ': ¡dobles!' : ''}`;
}

// Lo que me pasa en mi turno se enseña en la tarjeta
function onPago(d) {
  if (!esMiTurno()) return;
  if (soyYo(d.de)) {
    const a = jugadorDe(d.a);
    S.nota = { texto: a ? `Pagas ${euros(d.importe)} a ${a.ficha} ${a.nombre}` : `Pagas ${euros(d.importe)}`, color: a ? a.color : null };
  } else if (soyYo(d.a) && !d.de) {
    S.nota = { texto: `Cobras ${euros(d.importe)}`, color: '#45ff9a' };
  }
}

function onCarta(d) {
  if (soyYo(d.jugadorId)) S.nota = { texto: d.texto, color: d.mazo === 'whatsapp' ? '#3ccf7a' : '#a98bff' };
}

function onCompra(d) {
  if (!soyYo(d.jugadorId)) return;
  S.nota = { texto: '¡Es tuyo!', color: S.yo.color };
  vibrar(60);
}

function escuchar(socket) {
  socket.on('connect', () => { $('#conexion').hidden = true; reentrar(); });
  socket.on('disconnect', () => { $('#conexion').hidden = false; });
  socket.on('unido', onUnido);
  socket.on('estado', onEstado);
  socket.on('error_juego', onError);
  socket.on('resultado', onResultado);
  socket.on('dados', onDados);
  socket.on('pago', onPago);
  socket.on('carta', onCarta);
  socket.on('compra', onCompra);
  socket.on('fin', onFin);
}

function onFin(r) {
  mostrar('fin');
  if (!r || !Array.isArray(r.ranking) || !S.yo) return;
  const yo = r.ranking.find((j) => j.id === S.yo.jugadorId);
  if (!yo) return;
  const g = r.ganador || r.ranking[0];
  const u = r.ultimo || r.ranking[r.ranking.length - 1];
  const gano = yo.id === g.id;
  const ultimo = !gano && u && yo.id === u.id;
  $('#fin-emoji').textContent = gano ? '🏆' : ultimo ? '😬' : '🚕';
  $('#titulo-fin').textContent = gano ? '¡Has ganado!' : `Has quedado ${yo.puesto}º de ${r.ranking.length}`;
  const reto = $('#fin-reto');
  reto.textContent = gano ? 'Eliges el primer sitio de la noche' : ultimo ? 'Te toca cumplir la consecuencia pactada' : '';
  reto.classList.toggle('ultimo', ultimo);
  $('#fin-nota').textContent = `${gano ? 'Tu' : `Gana ${g.ficha} ${g.nombre}. Tu`} patrimonio: ${euros(yo.patrimonio ?? yo.dinero)}. ¡Al taxi!`;
  if (!S.finVibrado) vibrar(gano ? [200, 100, 200, 100, 500] : [300]);
  S.finVibrado = true;
}

function configurarBotones() {
  $('#btn-tirar').addEventListener('click', () => { vibrar(40); accion('tirar'); });
  $('#btn-intentar').addEventListener('click', () => { vibrar(40); accion('tirar'); });
  $('#btn-comprar').addEventListener('click', () => accion('comprar'));
  $('#btn-pasar-compra').addEventListener('click', () => accion('pasar'));
  $('#btn-pasar').addEventListener('click', () => accion('pasar'));
  $('#btn-pagar-salida').addEventListener('click', () => accion('pagar_salida'));
  $('#btn-powerbank').addEventListener('click', () => accion('usar_powerbank'));
  iniciarTratos();
}

// ============================================================
// Arranque
// ============================================================

function cargarScript(src) {
  return new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => ko(new Error(`No se ha podido cargar ${src}`));
    document.head.append(s);
  });
}

async function conectar() {
  if (DEMO) return servidorDemo();
  await cargarScript('/socket.io/socket.io.js');
  return window.io();
}

async function iniciar() {
  configurarFormulario();
  configurarBotones();
  try {
    const r = await fetch('/tablero.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    S.tablero = await r.json();
  } catch {
    toast('No se ha podido cargar el tablero. Recarga la página.');
    return;
  }
  try {
    S.socket = await conectar();
  } catch {
    toast('No hay conexión con el servidor. Recarga la página.');
    return;
  }
  escuchar(S.socket);
  if (DEMO) toast('Modo demo: escribe cualquier código de 4 letras');
}

iniciar();

// ============================================================
// MODO DEMO (?demo=1): servidor falso para probar el mando sin el
// servidor de Ian. Parte del "estado" de ejemplo de DISENO.md: tú eres
// j2 (empiezas en Sin batería) y juegas contra Ian, que juega solo.
// Imita los eventos del servidor real, pero no es la lógica real.
// ============================================================

function servidorDemo() {
  const oyentes = {};
  const enviar = (ev, datos) => setTimeout(() => {
    for (const fn of oyentes[ev] || []) fn(datos === undefined ? undefined : structuredClone(datos));
  }, 0);
  const socket = {
    on(ev, fn) { (oyentes[ev] ||= []).push(fn); },
    emit(ev, datos) { setTimeout(() => recibir(ev, datos || {}), 60); },
  };

  const YO = 'j2';
  const EJEMPLO = {
    fase: 'jugando',
    restanteS: 812,
    turno: { jugadorId: 'j1', fase: 'decidir', quedan: 31, puedeComprar: true },
    jugadores: [
      { id: 'j1', nombre: 'Ian', color: '#ff4fd8', ficha: '🚕', dinero: 1340, posicion: 31,
        enCarcel: false, powerbank: false, arruinado: false, conectado: true, patrimonio: 1640 },
      { id: 'j2', nombre: 'Joan', color: '#3cf0ff', ficha: '🛵', dinero: 1210, posicion: 10,
        enCarcel: true, powerbank: false, arruinado: false, conectado: true, patrimonio: 1480 },
    ],
    propiedades: { 6: { dueno: 'j1', nivel: 0 }, 23: { dueno: 'j2', nivel: 1 } },
  };
  const casillas = S.tablero.casillas;
  const reglas = S.tablero.reglas;
  const N = casillas.length;
  let estado = null;
  let finEn = 0;
  let limite = 0;
  let autoFin = null;
  let pendiente = null;
  let intentos = 0;

  const dado = () => 1 + Math.floor(Math.random() * 6);
  const buscar = (id) => estado.jugadores.find((j) => j.id === id);
  const luego = (ms, fn) => { clearTimeout(pendiente); pendiente = setTimeout(fn, ms); };
  const aviso = (texto) => enviar('aviso', texto);
  const turnoDe = () => buscar(estado.turno.jugadorId);
  const esMiTurno = (...fases) => !!estado && estado.fase === 'jugando' &&
    estado.turno.jugadorId === YO && fases.includes(estado.turno.fase);
  const responder = (ok, msg = '') => enviar('resultado', { ok, msg });

  function emitirEstado() {
    if (estado.fase === 'jugando') {
      estado.restanteS = Math.max(0, Math.ceil((finEn - Date.now()) / 1000));
      estado.turno.quedan = Math.max(0, Math.ceil((limite - Date.now()) / 1000));
      estado.turno.autoFinEn = autoFin ? Math.max(0, Math.ceil((autoFin - Date.now()) / 1000)) : null;
    }
    enviar('estado', estado);
  }

  function fijarFase(fase, extraMs = 0) {
    estado.turno.fase = fase;
    limite = Date.now() + extraMs + reglas.turno_segundos * 1000;
    autoFin = null;
    const j = turnoDe();
    const c = casillas[j.posicion];
    estado.turno.puedeComprar = fase === 'decidir' && COMPRABLES.includes(c.tipo) &&
      !estado.propiedades[c.id] && j.dinero >= c.precio;
    if (fase === 'decidir' && !estado.turno.puedeComprar) {
      autoFin = Date.now() + 2000;
      luego(2000, siguiente);
    } else if (fase === 'decidir' && j.id !== YO) {
      luego(2200, () => (Math.random() < 0.7 ? comprar(j) : siguiente()));
    } else if (fase !== 'animando') {
      // Si no haces nada en 40 s, se juega solo (como en el servidor)
      luego(j.id === YO ? reglas.turno_segundos * 1000 : 2500, () => {
        if (estado.turno.fase === 'tirar' || estado.turno.fase === 'carcel') tirar(j);
        else siguiente();
      });
    }
    emitirEstado();
  }

  function recibir(ev, d) {
    if (ev === 'unirse') {
      if (!estado) {
        const nombre = String(d.nombre || 'Joan').slice(0, 16);
        estado = {
          fase: 'lobby', restanteS: 900, turno: null, propiedades: {},
          jugadores: EJEMPLO.jugadores.map((j) => ({ ...j, nombre: j.id === YO ? nombre : j.nombre, dinero: reglas.dinero_inicial, posicion: 0, enCarcel: false })),
        };
        setTimeout(empezar, 3500);
      }
      enviar('unido', { jugadorId: YO, color: '#3cf0ff', ficha: '🛵', fase: estado.fase });
      emitirEstado();
      return;
    }
    if (!estado || estado.fase !== 'jugando') return responder(false, 'La partida no está en marcha');
    const yo = buscar(YO);
    if (ev === 'tirar') {
      if (!esMiTurno('tirar', 'carcel')) return responder(false, 'No es tu turno');
      return responder(true, tirar(yo));
    }
    if (ev === 'comprar') {
      if (!esMiTurno('decidir') || !estado.turno.puedeComprar) return responder(false, 'Ahora no puedes comprar');
      return responder(true, comprar(yo));
    }
    if (ev === 'pasar') {
      if (!esMiTurno('decidir')) return responder(false, 'Ahora no puedes pasar');
      responder(true);
      return siguiente();
    }
    if (ev === 'pagar_salida') {
      if (!esMiTurno('carcel')) return responder(false, 'No estás en Sin batería');
      pagar(yo, null, 50, 'Salir de Sin batería');
      salir(yo, 'paga 50 €');
      fijarFase('tirar');
      return responder(true, 'Has salido de Sin batería: ahora tira');
    }
    if (ev === 'usar_powerbank') return responder(false, 'No tienes powerbank');
    responder(false, 'Esto no se puede hacer');
  }

  function empezar() {
    const nombre = buscar(YO).nombre;
    estado = structuredClone(EJEMPLO);
    buscar(YO).nombre = nombre;
    finEn = Date.now() + estado.restanteS * 1000;
    setInterval(emitirEstado, 1000);
    // Como en el ejemplo: Ian está en Sutton (libre) decidiendo
    fijarFase('decidir');
  }

  function empezarTurno(j) {
    estado.turno = { jugadorId: j.id, fase: 'tirar', quedan: reglas.turno_segundos, puedeComprar: false, autoFinEn: null };
    aviso(`Turno de ${j.ficha} ${j.nombre}`);
    fijarFase(j.enCarcel ? 'carcel' : 'tirar');
  }

  function siguiente() {
    const i = estado.jugadores.findIndex((j) => j.id === estado.turno.jugadorId);
    empezarTurno(estado.jugadores[(i + 1) % estado.jugadores.length]);
  }

  function pagar(de, a, importe, motivo) {
    if (de) de.dinero -= importe;
    if (a) a.dinero += importe;
    enviar('pago', { de: de ? de.id : null, a: a ? a.id : null, importe, motivo });
  }

  function salir(j, como) {
    j.enCarcel = false;
    intentos = 0;
    aviso(`🔋 ${j.nombre} sale de Sin batería: ${como}`);
  }

  /** Devuelve el mensaje de "resultado", como el servidor. */
  function tirar(j) {
    const d1 = dado();
    const d2 = dado();
    if (j.enCarcel) {
      if (d1 === d2) { salir(j, '¡dobles!'); mover(j, d1, d2, d1 + d2); return `${d1} + ${d2}: ¡dobles! Sales de Sin batería`; }
      intentos++;
      if (intentos >= 3) {
        pagar(j, null, 50, 'Salir de Sin batería');
        salir(j, 'paga 50 € (tercer turno)');
        mover(j, d1, d2, d1 + d2);
        return `${d1} + ${d2}: tercer turno, pagas 50 € y sales`;
      }
      mover(j, d1, d2, 0);
      return `${d1} + ${d2}: no son dobles, sigues sin batería`;
    }
    mover(j, d1, d2, d1 + d2);
    return `Has sacado ${d1} + ${d2}`;
  }

  function mover(j, d1, d2, pasos) {
    const desde = j.posicion;
    const hasta = (desde + pasos) % N;
    enviar('dados', { jugadorId: j.id, d1, d2, dobles: d1 === d2, desde, hasta });
    const ms = pasos * 150 + 1200;
    fijarFase('animando', ms);
    luego(ms, () => {
      if (!pasos) { aviso(`${j.nombre} sigue sin batería (${intentos}/3)`); return siguiente(); }
      j.posicion = hasta;
      if (desde + pasos >= N) {
        pagar(null, j, casillas[0].cobro, casillas[0].nombre);
        aviso(`${j.nombre} pasa por la Salida y cobra ${casillas[0].cobro} €`);
      }
      aplicar(j, casillas[hasta]);
    });
  }

  function aplicar(j, c) {
    aviso(`${j.nombre} cae en ${c.emoji} ${c.nombre}`);
    const p = estado.propiedades[c.id];
    if (COMPRABLES.includes(c.tipo) && p && p.dueno !== j.id) {
      const dueno = buscar(p.dueno);
      const importe = c.alquiler || reglas.alquiler_transporte[0];
      pagar(j, dueno, importe, `Alquiler de ${c.nombre}`);
      aviso(`${j.nombre} paga ${importe} € a ${dueno.nombre} por ${c.nombre}`);
    } else if (c.tipo === 'impuesto') {
      pagar(j, null, c.importe, c.nombre);
      aviso(`${j.nombre} paga ${c.importe} € (${c.nombre})`);
    } else if (c.tipo === 'carta') {
      const texto = 'Bizum de un amigo: +50 € (carta de prueba)';
      enviar('carta', { jugadorId: j.id, mazo: c.mazo, texto });
      pagar(null, j, 50, texto);
    } else if (c.tipo === 've_carcel') {
      j.posicion = 10;
      j.enCarcel = true;
      aviso(`📵 ${j.nombre} se queda sin batería`);
    }
    fijarFase('decidir');
  }

  function comprar(j) {
    const c = casillas[j.posicion];
    pagar(j, null, c.precio, `Compra de ${c.nombre}`);
    estado.propiedades[c.id] = { dueno: j.id, nivel: 0 };
    enviar('compra', { jugadorId: j.id, casilla: c.id });
    aviso(`${j.ficha} ${j.nombre} compra ${c.emoji} ${c.nombre} por ${c.precio} €`);
    fijarFase('decidir');
    return `Has comprado ${c.nombre}`;
  }

  setTimeout(() => enviar('connect'), 0);
  return socket;
}
