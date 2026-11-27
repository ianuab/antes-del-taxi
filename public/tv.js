'use strict';
/* ============================================================
   Antes del Taxi: pantalla grande (TV).
   Habla con el servidor de Ian por Socket.IO siguiendo el protocolo
   de DISENO.md. Con ?demo=1 usa un servidor falso local (abajo del todo)
   que parte del "estado" de ejemplo de DISENO.md.
   ============================================================ */

const DEMO = new URLSearchParams(location.search).has('demo');
const MS_PASO = 150;   // DISENO.md: la ficha avanza 150 ms por casilla
const MS_EXTRA = 1200; // y el servidor espera 1200 ms más antes de aplicar la casilla
const MS_DADOS = 900;  // la ficha empieza a caminar cuando los dados ya casi han caído
const MS_CARTA_SUERTE = 3800;
const COMPRABLES = ['local', 'transporte', 'servicio'];
const CLAVE_SALA = 'adt_tv_sala';

const S = {
  tablero: null,          // contenido de /tablero.json
  socket: null,
  sala: null,             // último evento "sala"
  estado: null,           // último evento "estado"
  casillas: [],           // elemento DOM de cada casilla, por id
  fichas: new Map(),      // jugadorId → elemento de la ficha
  posForzada: new Map(),  // jugadorId → casilla donde dibujarla mientras se anima
  lobby: new Map(),       // jugadorId → <li> del lobby
  feed: [],
  vueltas: 0,             // vueltas acumuladas de los dados (para que giren al tirar)
  saltos: new Map(),      // jugadorId → temporizador del movimiento casilla a casilla
  carta: { clave: null, suerteHasta: 0, comprada: null },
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

function chipFicha(j) {
  const chip = crear('span', 'chip-ficha', j.ficha);
  chip.style.setProperty('--color', j.color);
  return chip;
}

function jugador(id) {
  return S.estado && S.estado.jugadores.find((j) => j.id === id);
}

function nombreDe(id) {
  if (!id) return 'la banca';
  const j = jugador(id);
  return j ? `${j.ficha} ${j.nombre}` : 'alguien';
}

let temporizadorToast;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(temporizadorToast);
  temporizadorToast = setTimeout(() => { t.hidden = true; }, 4000);
}

function mostrar(nombre) {
  for (const p of document.querySelectorAll('.pantalla')) {
    p.classList.toggle('activa', p.id === `pantalla-${nombre}`);
  }
}

function irAFase(fase) {
  if (fase === 'jugando') mostrar('partida');
  else if (fase === 'fin') mostrar('final');
  else mostrar('lobby');
}

function reloj(segundos) {
  const s = Math.max(0, Math.floor(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// ============================================================
// Tablero
// ============================================================

/** Fila, columna (1..11) y lado de la casilla `id`. Sentido horario desde abajo a la derecha. */
function celda(id) {
  if (id <= 10) return { fila: 11, col: 11 - id, lado: id % 10 === 0 ? 'esquina' : 'abajo' };
  if (id <= 20) return { fila: 11 - (id - 10), col: 1, lado: id === 20 ? 'esquina' : 'izq' };
  if (id <= 30) return { fila: 1, col: 1 + (id - 20), lado: id === 30 ? 'esquina' : 'arriba' };
  return { fila: 1 + (id - 30), col: 11, lado: 'der' };
}

// Mismas proporciones que grid-template-columns/rows en tv.css
const PESOS = [1.6, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.6];
const TOTAL_PESOS = PESOS.reduce((a, b) => a + b, 0);

/** Centro de la fila/columna `i` (1..11) en % del tablero. */
function centroPct(i) {
  let inicio = 0;
  for (let k = 0; k < i - 1; k++) inicio += PESOS[k];
  return ((inicio + PESOS[i - 1] / 2) / TOTAL_PESOS) * 100;
}

function textoPrecio(c) {
  if (c.tipo === 'local' || c.tipo === 'transporte' || c.tipo === 'servicio') return { texto: euros(c.precio) };
  if (c.tipo === 'impuesto') return { texto: `−${euros(c.importe)}`, negativo: true };
  if (c.tipo === 'salida') return { texto: `+${euros(c.cobro)}` };
  return null;
}

function construirTablero() {
  const tablero = $('#tablero');
  const capa = $('#capa-fichas');
  const { casillas, grupos } = S.tablero;

  for (const c of casillas) {
    const { fila, col, lado } = celda(c.id);
    const el = crear('div', `casilla pos-${c.id} tipo-${c.tipo} ${lado === 'esquina' ? 'esquina' : `lado-${lado}`}`);
    el.style.gridArea = `${fila} / ${col}`;
    el.dataset.id = c.id;

    const grupo = c.grupo && grupos[c.grupo];
    if (grupo) {
      el.style.setProperty('--grupo', grupo.color);
      el.title = grupo.nombre;
      el.append(crear('div', 'franja'));
    }

    const contenido = crear('div', 'contenido');
    contenido.append(crear('span', 'emoji', c.emoji));
    const textos = crear('div', 'textos');
    const nombre = crear('span', 'nombre', c.nombre);
    // Palabras largas (Razzmatazz) no caben en las casillas estrechas de arriba y abajo
    const palabraMasLarga = Math.max(...c.nombre.split(/\s+/).map((p) => p.length));
    if (palabraMasLarga >= 9 && (lado === 'abajo' || lado === 'arriba')) nombre.classList.add('largo');
    textos.append(nombre);
    const precio = textoPrecio(c);
    if (precio) textos.append(crear('span', `precio${precio.negativo ? ' negativo' : ''}`, precio.texto));
    contenido.append(textos);
    el.append(contenido);

    tablero.insertBefore(el, capa);
    S.casillas[c.id] = el;
  }
}

// ---------- Dados ----------
const PUNTOS = { 1: [5], 2: [3, 7], 3: [3, 5, 7], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
// Giro del cubo [rotateX, rotateY] para dejar la cara n de frente
const GIRO = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };

function construirDados() {
  for (const sel of ['#dado1', '#dado2']) {
    const cubo = $(sel);
    for (let n = 1; n <= 6; n++) {
      const cara = crear('div', `cara cara-${n}`);
      for (const p of PUNTOS[n]) {
        const punto = crear('span', 'punto');
        punto.style.gridArea = `${Math.ceil(p / 3)} / ${((p - 1) % 3) + 1}`;
        cara.append(punto);
      }
      cubo.append(cara);
    }
  }
  mostrarDados(3, 4);
}

/** Deja la cara d1/d2 de frente. Con `girar`, suma dos vueltas para que rueden (~1 s). */
function mostrarDados(d1, d2, girar = false) {
  if (girar) S.vueltas += 2;
  const v = S.vueltas * 360;
  [[$('#dado1'), d1, 1], [$('#dado2'), d2, -1]].forEach(([cubo, n, sentido]) => {
    const [rx, ry] = GIRO[n] || GIRO[1];
    cubo.style.transform = `rotateX(-16deg) rotateY(20deg) rotateX(${rx + v * sentido}deg) rotateY(${ry + v}deg)`;
    if (girar) reiniciarAnimacion(cubo.parentElement, 'lanzado');
  });
}

function reiniciarAnimacion(el, clase) {
  if (!el) return;
  el.classList.remove(clase);
  void el.offsetWidth;
  el.classList.add(clase);
}

// ---------- Fichas ----------
// Tras "dados", el servidor no cambia `posicion` hasta que acaba la animación.
// Mientras tanto dibujamos la ficha en el destino (F2: casilla a casilla).
// El destino forzado se olvida cuando llega un "estado" que ya no está en "animando".
function forzarPosicion(jugadorId, casilla) {
  const f = { casilla, visto: false };
  S.posForzada.set(jugadorId, f);
  setTimeout(() => { if (S.posForzada.get(jugadorId) === f) S.posForzada.delete(jugadorId); }, 15000);
}

function revisarForzadas(e) {
  for (const [id, f] of S.posForzada) {
    const animando = e.turno && e.turno.jugadorId === id && e.turno.fase === 'animando';
    if (animando) f.visto = true;
    else if (f.visto) S.posForzada.delete(id);
  }
}

function posicionVisible(j) {
  const f = S.posForzada.get(j.id);
  return f ? f.casilla : j.posicion;
}

/** La ficha salta casilla a casilla de `desde` a `hasta` (150 ms por casilla). */
function animarMovimiento(d) {
  const id = d.jugadorId;
  const n = S.tablero.casillas.length;
  clearTimeout(S.saltos.get(id));
  clearInterval(S.saltos.get(id));
  forzarPosicion(id, d.desde);
  if (S.estado) pintarFichas(S.estado);
  const total = (((d.hasta - d.desde) % n) + n) % n;
  if (!total) return; // Sin batería: los dados no mueven la ficha

  S.saltos.set(id, setTimeout(() => {
    let paso = 0;
    const ficha = S.fichas.get(id);
    if (ficha) ficha.classList.add('en-ruta');
    const reloj = setInterval(() => {
      const f = S.posForzada.get(id);
      paso++;
      if (!f || paso > total) {
        clearInterval(reloj);
        if (ficha) ficha.classList.remove('en-ruta');
        return;
      }
      f.casilla = (d.desde + paso) % n;
      if (S.estado) pintarFichas(S.estado);
      reiniciarAnimacion(ficha, 'salto');
      Sonido.paso();
    }, MS_PASO);
    S.saltos.set(id, reloj);
  }, MS_DADOS));
}

function pintarFichas(e) {
  const capa = $('#capa-fichas');
  const porCasilla = new Map();
  const vivos = new Set();

  for (const j of e.jugadores) {
    vivos.add(j.id);
    let f = S.fichas.get(j.id);
    if (!f) {
      f = crear('div', 'ficha');
      capa.append(f);
      S.fichas.set(j.id, f);
    }
    f.textContent = j.ficha;
    f.style.setProperty('--color', j.color);
    f.classList.toggle('activa', !!e.turno && e.turno.jugadorId === j.id);
    f.classList.toggle('en-carcel', !!j.enCarcel);
    f.classList.toggle('arruinado', !!j.arruinado);

    const pos = posicionVisible(j);
    if (!porCasilla.has(pos)) porCasilla.set(pos, []);
    porCasilla.get(pos).push(f);
  }

  for (const [id, f] of S.fichas) {
    if (!vivos.has(id)) { f.remove(); S.fichas.delete(id); }
  }
  for (const [pos, fichas] of porCasilla) colocarFichas(pos, fichas);
}

// Las fichas se acercan a la franja (hacia el centro) para no tapar el nombre ni el precio
const HACIA_DENTRO = {
  abajo: [0, -2.4], arriba: [0, 2.4], izq: [2.8, 0], der: [-2.8, 0],
  0: [-2.6, -2.6], 10: [2.6, -2.6], 20: [2.6, 2.6], 30: [-2.6, 2.6], // esquinas: en diagonal
};

/** Coloca las fichas de una casilla en círculo, cerca de la franja. Todo en % del tablero. */
function colocarFichas(pos, fichas) {
  const { fila, col, lado } = celda(pos);
  const [dx, dy] = HACIA_DENTRO[lado === 'esquina' ? pos : lado];
  const x = centroPct(col) + dx;
  const y = centroPct(fila) + dy;
  const radio = fichas.length === 1 ? 0 : (lado === 'esquina' ? 2.6 : 1.7);
  fichas.forEach((f, i) => {
    const ang = (2 * Math.PI * i) / fichas.length - Math.PI / 2;
    f.style.left = `${x + radio * Math.cos(ang)}%`;
    f.style.top = `${y + radio * Math.sin(ang)}%`;
  });
}

// ---------- Propiedades ----------
function pintarPropiedades(e) {
  const props = e.propiedades || {};
  const reformas = S.tablero.reglas.reformas;
  S.casillas.forEach((el, id) => {
    const p = props[id];
    const dueno = p && e.jugadores.find((j) => j.id === p.dueno);
    let marca = el.querySelector('.marca-dueno');
    el.classList.toggle('con-dueno', !!dueno);
    if (!dueno) {
      if (marca) marca.remove();
      el.style.removeProperty('--dueno');
      return;
    }
    el.style.setProperty('--dueno', dueno.color);
    if (!marca) {
      marca = crear('span', 'marca-dueno');
      el.append(marca);
    }
    const reforma = reformas.find((r) => r.nivel === p.nivel);
    marca.textContent = dueno.ficha + (reforma ? reforma.emoji : '');
    marca.title = `De ${dueno.nombre}${reforma ? ` (${reforma.nombre})` : ''}`;
  });
}

// ---------- Lateral ----------
const TEXTO_FASE = {
  tirar: 'Le toca tirar',
  animando: 'Moviendo la ficha',
  decidir: 'Decide qué hace',
  carcel: 'Está sin batería',
};

function pintarTurno(e) {
  const caja = $('#turno');
  const t = e.turno;
  const j = t && jugador(t.jugadorId);
  if (!j) { caja.hidden = true; return; }
  caja.hidden = false;
  caja.style.setProperty('--color', j.color);
  $('#turno-ficha').textContent = j.ficha;
  $('#turno-nombre').textContent = j.nombre;
  $('#turno-fase').textContent = t.fase === 'decidir' && t.autoFinEn != null
    ? `Siguiente turno en ${t.autoFinEn} s`
    : (TEXTO_FASE[t.fase] || '');

  const espera = t.fase === 'tirar' || t.fase === 'decidir' || t.fase === 'carcel';
  const total = S.tablero.reglas.turno_segundos;
  const quedan = Math.max(0, Math.min(total, t.quedan ?? total));
  const relojTurno = $('#turno-reloj');
  $('#turno-segundos').textContent = espera ? quedan : '…';
  relojTurno.style.setProperty('--p', espera ? quedan / total : 1);
  relojTurno.classList.toggle('urgente', espera && quedan <= 10);
  relojTurno.classList.toggle('pausa', !espera);
}

function pintarRanking(e) {
  const locales = {};
  for (const p of Object.values(e.propiedades || {})) locales[p.dueno] = (locales[p.dueno] || 0) + 1;

  const orden = [...e.jugadores].sort((a, b) =>
    (a.arruinado - b.arruinado) || ((b.patrimonio ?? b.dinero) - (a.patrimonio ?? a.dinero)));

  const filas = orden.map((j) => {
    const li = crear('li');
    li.dataset.id = j.id;
    li.style.setProperty('--color', j.color);
    li.classList.toggle('es-turno', !!e.turno && e.turno.jugadorId === j.id);
    li.classList.toggle('arruinado', !!j.arruinado);

    const textos = crear('div', 'r-textos');
    textos.append(crear('span', 'r-nombre', j.nombre));
    const n = locales[j.id] || 0;
    const detalles = [`💶 ${euros(j.dinero)} en efectivo`, n === 0 ? 'sin locales' : n === 1 ? '1 local' : `${n} locales`];
    if (j.enCarcel) detalles.push('sin batería');
    if (j.conectado === false) detalles.push('desconectado');
    if (j.arruinado) detalles.splice(0, detalles.length, 'En bancarrota');
    textos.append(crear('span', 'r-detalle', detalles.join(', ')));

    // El número grande es el patrimonio (decide quién gana) y cuenta poco a poco al cambiar
    const c = contador(j.id, j.patrimonio ?? j.dinero);
    li.classList.toggle('sube', c.enCurso && c.hasta > c.desde);
    li.classList.toggle('baja', c.enCurso && c.hasta < c.desde);
    li.append(chipFicha(j), textos, crear('span', 'r-dinero', euros(c.valor)));
    return li;
  });
  $('#ranking').replaceChildren(...filas);
}

// ---------- Contador animado del dinero ----------
const MS_CONTADOR = 1000;
const contadores = new Map(); // jugadorId → { desde, hasta, t0 }
let rafContadores = null;

function valorContador(c) {
  const p = Math.min(1, (performance.now() - c.t0) / MS_CONTADOR);
  return Math.round(c.desde + (c.hasta - c.desde) * (1 - (1 - p) ** 3));
}

/** Valor que hay que enseñar ahora mismo: cuenta poco a poco hasta el valor nuevo. */
function contador(id, valor) {
  let c = contadores.get(id);
  if (!c) {
    c = { desde: valor, hasta: valor, t0: 0 };
    contadores.set(id, c);
  } else if (c.hasta !== valor) {
    c.desde = valorContador(c);
    c.hasta = valor;
    c.t0 = performance.now();
    animarContadores();
  }
  return { ...c, valor: valorContador(c), enCurso: performance.now() - c.t0 < MS_CONTADOR };
}

function animarContadores() {
  if (rafContadores) return;
  const paso = () => {
    let quedan = false;
    for (const [id, c] of contadores) {
      const enCurso = performance.now() - c.t0 < MS_CONTADOR;
      const li = document.querySelector(`#ranking li[data-id="${id}"]`);
      if (li) {
        li.querySelector('.r-dinero').textContent = euros(valorContador(c));
        li.classList.toggle('sube', enCurso && c.hasta > c.desde);
        li.classList.toggle('baja', enCurso && c.hasta < c.desde);
      }
      if (enCurso) quedan = true;
    }
    rafContadores = quedan ? requestAnimationFrame(paso) : null;
  };
  rafContadores = requestAnimationFrame(paso);
}

// ---------- Confeti y monedas ----------
const sinMovimiento = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function centroDe(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Punto de la pantalla de un jugador (su fila del ranking) o de la banca (el logo). */
function puntoDe(jugadorId) {
  const chip = jugadorId && document.querySelector(`#ranking li[data-id="${jugadorId}"] .chip-ficha`);
  return centroDe(chip || $('#centro .placa'));
}

function confeti(x, y, colores, n = 80) {
  if (sinMovimiento()) return;
  const capa = $('#efectos');
  const escala = Math.min(innerWidth, innerHeight) / 900;
  for (let i = 0; i < n; i++) {
    const p = crear('span', 'confeti');
    p.style.setProperty('--c', colores[i % colores.length]);
    p.style.left = `${x}px`;
    p.style.top = `${y}px`;
    capa.append(p);
    const ang = Math.random() * Math.PI * 2;
    const v = (110 + Math.random() * 280) * escala;
    const dx = Math.cos(ang) * v;
    const dy = Math.sin(ang) * v - 170 * escala;
    const giro = (Math.random() - 0.5) * 1080;
    p.animate([
      { transform: 'translate(0, 0) rotate(0deg) scale(.4)', opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${giro / 2}deg) scale(1)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${dx * 1.3}px, ${dy + 340 * escala}px) rotate(${giro}deg) scale(.9)`, opacity: 0 },
    ], { duration: 1500 + Math.random() * 800, easing: 'cubic-bezier(.2, .7, .4, 1)' }).onfinish = () => p.remove();
  }
}

function monedas(deId, aId, importe) {
  if (sinMovimiento() || !$('#pantalla-partida').classList.contains('activa')) return;
  const capa = $('#efectos');
  const o = puntoDe(deId);
  const d = puntoDe(aId);
  const dx = d.x - o.x;
  const dy = d.y - o.y;
  const arco = -Math.min(240, 90 + Math.hypot(dx, dy) * 0.25);
  const n = Math.min(10, Math.max(3, Math.round(importe / 40)));
  for (let i = 0; i < n; i++) {
    const m = crear('span', 'moneda', '€');
    m.style.left = `${o.x}px`;
    m.style.top = `${o.y}px`;
    capa.append(m);
    const lio = (Math.random() - 0.5) * 70;
    m.animate([
      { transform: 'translate(0, 0) scale(.3)', opacity: 0 },
      { transform: `translate(${lio}px, ${lio / 2}px) scale(1)`, opacity: 1, offset: 0.1 },
      { transform: `translate(${dx / 2 + lio}px, ${dy / 2 + arco}px) scale(1.3)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(.8)`, opacity: 1, offset: 0.92 },
      { transform: `translate(${dx}px, ${dy}px) scale(.3)`, opacity: 0 },
    ], { duration: 1150, delay: i * 75, easing: 'ease-in-out', fill: 'backwards' }).onfinish = () => m.remove();
  }
  const texto = crear('span', 'importe-volando', euros(importe));
  texto.style.left = `${o.x + dx / 2}px`;
  texto.style.top = `${o.y + dy / 2 + arco}px`;
  capa.append(texto);
  texto.animate([
    { transform: 'translate(-50%, -20%) scale(.6)', opacity: 0 },
    { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.2 },
    { transform: 'translate(-50%, -60%) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translate(-50%, -140%) scale(.9)', opacity: 0 },
  ], { duration: 1700, easing: 'ease-out' }).onfinish = () => texto.remove();
}

function pintarPartida(e) {
  $('#restante').textContent = reloj(e.restanteS);
  pintarPropiedades(e);
  pintarFichas(e);
  pintarTurno(e);
  pintarRanking(e);
  revisarCarta(e);
}

// ---------- Carta grande ----------
function datosAlquiler(c) {
  const R = S.tablero.reglas;
  if (c.tipo === 'local') {
    return [['Precio', euros(c.precio)], ['Alquiler', euros(c.alquiler)],
      ['Con todo el grupo', euros(c.alquiler * R.grupo_completo_x)]];
  }
  if (c.tipo === 'transporte') {
    return [['Precio', euros(c.precio)], ['Alquiler', R.alquiler_transporte.map((x) => formatoNum.format(x)).join(' / ') + ' €']];
  }
  return [['Precio', euros(c.precio)], ['Alquiler', `dados × ${R.multiplicador_servicio[0]}`],
    ['Con los 2', `dados × ${R.multiplicador_servicio[1]}`]];
}

function abrirCarta({ clase, cabecera, colorCabecera, emoji, nombre, datos = [], estado = '' }) {
  const carta = $('#carta');
  carta.className = `carta ${clase || ''}`;
  carta.style.setProperty('--cabecera', colorCabecera || 'var(--suave)');
  $('#carta-cabecera').textContent = cabecera;
  $('#carta-emoji').textContent = emoji;
  $('#carta-nombre').textContent = nombre;
  $('#carta-datos').replaceChildren(...datos.flatMap(([k, v]) => [crear('dt', null, k), crear('dd', null, v)]));
  ponerEstadoCarta(estado);
  carta.hidden = false;
  reiniciarAnimacion(carta.querySelector('.carta-giro'), 'carta-giro');
}

function ponerEstadoCarta(texto, dueno, sello = false) {
  const el = $('#carta-estado');
  if (el.textContent === texto && !sello) return;
  el.textContent = texto;
  el.classList.toggle('con-dueno', !!dueno);
  if (dueno) el.style.setProperty('--dueno', dueno.color);
  if (sello) reiniciarAnimacion(el, 'sello');
}

function cerrarCarta() {
  $('#carta').hidden = true;
  S.carta.clave = null;
  S.carta.comprada = null;
}

/** Enseña la carta del local cuando alguien cae en uno y está decidiendo; la quita al acabar. */
function revisarCarta(e) {
  if (Date.now() < S.carta.suerteHasta) return; // hay una carta de Plan B / WhatsApp en pantalla
  const t = e.turno;
  const j = t && jugador(t.jugadorId);
  const c = j && S.tablero.casillas[j.posicion];
  const toca = !!c && t.fase === 'decidir' && COMPRABLES.includes(c.tipo) && !S.posForzada.has(j.id);
  const clave = toca ? `${j.id}:${c.id}` : null;

  if (clave !== S.carta.clave) {
    if (!clave) return cerrarCarta();
    S.carta.clave = clave;
    S.carta.comprada = null;
    // El "pago" del alquiler llega justo antes que este "estado": lo enseñamos en la carta
    const pago = S.carta.ultimoPago;
    S.carta.alquiler = pago && pago.de === j.id && pago.a && Date.now() - pago.t < 3000 ? pago : null;
    const grupo = c.grupo && S.tablero.grupos[c.grupo];
    abrirCarta({
      cabecera: grupo ? grupo.nombre : (c.tipo === 'transporte' ? 'Transporte' : 'Servicio'),
      colorCabecera: grupo ? grupo.color : null,
      emoji: c.emoji,
      nombre: c.nombre,
      datos: datosAlquiler(c),
    });
  }
  // Estado: libre, de alguien o recién comprado
  const p = (e.propiedades || {})[c.id];
  const dueno = p && jugador(p.dueno);
  if (S.carta.comprada === c.id && dueno) return;
  const alquiler = S.carta.alquiler;
  if (alquiler && dueno && alquiler.a === dueno.id) {
    ponerEstadoCarta(`${j.nombre} paga ${euros(alquiler.importe)} a ${dueno.ficha} ${dueno.nombre}`, dueno, !alquiler.visto);
    alquiler.visto = true;
  } else if (dueno) {
    ponerEstadoCarta(`De ${dueno.ficha} ${dueno.nombre}`, dueno);
  } else {
    ponerEstadoCarta(t.puedeComprar ? `¿${j.nombre} lo compra?` : 'Libre');
  }
}

function abrirCartaSuerte(d) {
  const whatsapp = d.mazo === 'whatsapp';
  S.carta.clave = 'suerte';
  S.carta.suerteHasta = Date.now() + MS_CARTA_SUERTE;
  abrirCarta({
    clase: 'suerte',
    cabecera: whatsapp ? 'Grupo de WhatsApp' : 'Plan B',
    colorCabecera: whatsapp ? '#3ccf7a' : '#a98bff',
    emoji: whatsapp ? '💬' : '🎲',
    nombre: d.texto,
    estado: nombreDe(d.jugadorId),
  });
  setTimeout(() => {
    if (Date.now() < S.carta.suerteHasta || S.carta.clave !== 'suerte') return;
    cerrarCarta();
    if (S.estado && S.estado.fase === 'jugando') revisarCarta(S.estado);
  }, MS_CARTA_SUERTE + 50);
}

// ---------- Lobby ----------
function pintarLobby(e) {
  const ul = $('#lista-lobby');
  const vacio = ul.querySelector('.vacio');
  if (e.jugadores.length === 0 && !vacio) ul.append(crear('li', 'vacio', 'Todavía no hay nadie. Escanead el QR.'));
  if (e.jugadores.length > 0 && vacio) vacio.remove();

  const ids = new Set(e.jugadores.map((j) => j.id));
  for (const [id, li] of S.lobby) {
    if (!ids.has(id)) { li.remove(); S.lobby.delete(id); }
  }
  for (const j of e.jugadores) {
    let li = S.lobby.get(j.id);
    if (!li) {
      li = crear('li');
      li.append(chipFicha(j), crear('span', null, j.nombre));
      ul.append(li);
      S.lobby.set(j.id, li);
    }
    li.classList.toggle('desconectado', j.conectado === false);
  }

  const n = e.jugadores.length;
  $('#btn-empezar').disabled = n < 2;
  $('#nota-lobby').textContent = n < 2
    ? `Hacen falta al menos 2 jugadores (${n} de 2).`
    : `${n} jugadores dentro. Caben hasta 6.`;
}

// ---------- Último evento ----------
function evento(texto) {
  if (!texto) return;
  const ev = $('#evento');
  ev.textContent = texto;
  ev.classList.remove('nuevo');
  void ev.offsetWidth; // reinicia la animación
  ev.classList.add('nuevo');
  S.feed.unshift(texto);
  S.feed.length = Math.min(S.feed.length, 4);
  $('#feed').replaceChildren(...S.feed.slice(1).map((t) => crear('li', null, t)));
}

// ============================================================
// Eventos del servidor
// ============================================================

function onSala(d) {
  S.sala = d;
  if (!DEMO) sessionStorage.setItem(CLAVE_SALA, d.codigo);
  $('#qr').src = d.qr;
  $('#url-sala').textContent = String(d.url || '').replace(/^https?:\/\//, '');
  $('#codigo-sala').textContent = d.codigo;
  $('#codigo-partida').textContent = d.codigo;
  irAFase(d.fase);
}

function onEstado(e) {
  if (!S.sala || !e) return;
  S.estado = e;
  irAFase(e.fase);
  revisarForzadas(e);
  if (e.fase === 'jugando') pintarPartida(e);
  else if (e.fase !== 'fin') pintarLobby(e);
}

// Los textos de compras, pagos y cartas ya llegan como "aviso" del servidor:
// estos eventos solo disparan animaciones.

function onDados(d) {
  S.carta.suerteHasta = 0; // una tirada nueva termina el momento de la carta anterior
  cerrarCarta();
  Sonido.dados();
  mostrarDados(d.d1, d.d2, true);
  animarMovimiento(d);
  evento(`${nombreDe(d.jugadorId)} saca ${d.d1} y ${d.d2}${d.dobles ? ': ¡dobles!' : ''}`);
}

function onCompra(d) {
  const comprador = jugador(d.jugadorId);
  if (!comprador) return;
  const c = S.tablero.casillas[d.casilla];
  const grupo = c && c.grupo && S.tablero.grupos[c.grupo];
  const el = S.casillas[d.casilla];
  Sonido.compra();
  if (el) {
    const { x, y } = centroDe(el);
    confeti(x, y, [grupo ? grupo.color : '#ffd23c', comprador.color, '#ffd23c', '#ffffff']);
  }
  if (S.carta.clave === `${d.jugadorId}:${d.casilla}`) {
    S.carta.comprada = d.casilla;
    ponerEstadoCarta(`¡Comprado por ${comprador.ficha} ${comprador.nombre}!`, comprador, true);
  }
}

function onPago(d) {
  S.carta.ultimoPago = { ...d, t: Date.now() };
  Sonido.moneda();
  monedas(d.de, d.a, d.importe); // el contador del ranking se anima solo al llegar el "estado"
}

function onCarta(d) {
  Sonido.carta();
  abrirCartaSuerte(d);
}

function onError(d) {
  const msg = (d && d.msg) || 'Error del servidor';
  if (!S.sala) sessionStorage.removeItem(CLAVE_SALA); // no se ha podido recuperar la sala
  toast(msg);
}

function escuchar(socket) {
  socket.on('connect', () => {
    $('#conexion').hidden = true;
    const guardada = S.sala ? S.sala.codigo : sessionStorage.getItem(CLAVE_SALA);
    if (guardada && !DEMO) socket.emit('recuperar_sala', { codigo: guardada, origen: location.origin });
  });
  socket.on('disconnect', () => { $('#conexion').hidden = false; });
  socket.on('sala', onSala);
  socket.on('estado', onEstado);
  socket.on('dados', onDados);
  socket.on('compra', onCompra);
  socket.on('pago', onPago);
  socket.on('carta', onCarta);
  socket.on('aviso', (texto) => { if (S.estado && S.estado.fase === 'jugando') evento(texto); });
  socket.on('error_juego', onError);
  socket.on('fin', onFin);
}

// ============================================================
// Final: podio
// ============================================================

function onFin(r) {
  mostrar('final');
  if (!r || !Array.isArray(r.ranking) || !r.ranking.length) return;
  const primeraVez = !S.finPintado;
  S.finPintado = true;

  const podio = r.ranking.slice(0, 3).map((j) => {
    const li = crear('li', `puesto-${j.puesto}`);
    li.style.setProperty('--color', j.color);
    const escalon = crear('div', 'podio-escalon');
    escalon.append(crear('span', null, `${j.puesto}º`), crear('small', null, euros(j.patrimonio ?? j.dinero)));
    li.append(chipFicha(j), crear('span', 'podio-nombre', j.nombre), escalon);
    return li;
  });
  $('#podio').replaceChildren(...podio);

  const g = r.ganador || r.ranking[0];
  const u = r.ultimo || r.ranking[r.ranking.length - 1];
  $('#final-ganador').textContent = `🥂 ${g.ficha} ${g.nombre} elige el primer sitio de la noche`;
  $('#final-ultimo').textContent = u && u.id !== g.id ? `😬 ${u.ficha} ${u.nombre} cumple la consecuencia pactada` : '';
  $('#final-resto').replaceChildren(...r.ranking.slice(3).map((j) =>
    crear('li', null, `${j.puesto}º ${j.ficha} ${j.nombre}: ${euros(j.patrimonio ?? j.dinero)}`)));

  if (primeraVez) {
    Sonido.claxon();
    Sonido.fanfarria();
    setTimeout(() => confeti(innerWidth / 2, innerHeight * 0.42, [g.color, '#ffd23c', '#ffffff', '#45ff9a'], 170), 2400);
  }
}

// ============================================================
// Sonidos (Web Audio, sin archivos). Se activan con el primer clic.
// ============================================================

const Sonido = (() => {
  let ctx = null;
  const activar = () => {
    try {
      ctx = ctx || new AudioContext();
      if (ctx.state === 'suspended') ctx.resume();
    } catch { /* sin audio */ }
  };
  addEventListener('pointerdown', activar);
  addEventListener('keydown', activar);

  function tono(freq, ini, dur, { tipo = 'sine', vol = 0.14, hasta = null } = {}) {
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + ini;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = tipo;
    o.frequency.setValueAtTime(freq, t);
    if (hasta) o.frequency.exponentialRampToValueAtTime(hasta, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  return {
    dados() { for (let i = 0; i < 9; i++) tono(160 + Math.random() * 260, i * 0.07, 0.05, { tipo: 'square', vol: 0.05 }); },
    paso() { tono(950, 0, 0.05, { tipo: 'triangle', vol: 0.07 }); },
    compra() { [523, 659, 784, 1047].forEach((f, i) => tono(f, i * 0.08, 0.28, { tipo: 'triangle', vol: 0.12 })); },
    moneda() { tono(1320, 0, 0.12, { vol: 0.09 }); tono(1760, 0.08, 0.22, { vol: 0.09 }); },
    carta() { tono(380, 0, 0.3, { vol: 0.1, hasta: 950 }); },
    turno() { tono(660, 0, 0.12, { vol: 0.07 }); tono(880, 0.1, 0.16, { vol: 0.07 }); },
    claxon() { [0, 0.34].forEach((ini) => { tono(392, ini, 0.26, { tipo: 'square', vol: 0.06 }); tono(494, ini, 0.26, { tipo: 'square', vol: 0.06 }); }); },
    fanfarria() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tono(f, 1 + i * 0.14, 0.32, { tipo: 'triangle', vol: 0.12 })); },
  };
})();

// ============================================================
// Pantalla de configuración
// ============================================================

function minutosHasta(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const ahora = new Date();
  const fin = new Date(ahora);
  fin.setHours(h, m, 0, 0);
  if (fin <= ahora) fin.setDate(fin.getDate() + 1);
  return Math.max(1, Math.round((fin - ahora) / 60000));
}

function textoDuracion(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function crearSala(minutos) {
  if (!S.socket) return toast('Todavía no hay conexión con el servidor');
  S.socket.emit('crear_sala', { minutos, origen: location.origin });
}

function configurarPantallas() {
  const input = $('#hora-salida');
  const ahora = new Date(Date.now() + 75 * 60000);
  ahora.setMinutes(Math.ceil(ahora.getMinutes() / 15) * 15);
  input.value = `${String(ahora.getHours()).padStart(2, '0')}:${String(ahora.getMinutes()).padStart(2, '0')}`;

  const actualizar = () => {
    if (!input.value) { $('#duracion-config').textContent = ''; return; }
    const min = minutosHasta(input.value);
    $('#duracion-config').textContent = min > 600
      ? 'Como mucho 10 horas de partida: elegid una hora más cercana.'
      : `La partida durará ${textoDuracion(min)}.`;
  };
  input.addEventListener('input', actualizar);
  actualizar();

  $('#form-config').addEventListener('submit', (ev) => {
    ev.preventDefault();
    crearSala(Math.min(600, minutosHasta(input.value)));
  });
  for (const b of document.querySelectorAll('[data-minutos]')) {
    b.addEventListener('click', () => crearSala(Number(b.dataset.minutos)));
  }
  $('#btn-empezar').addEventListener('click', () => S.socket && S.socket.emit('empezar'));
  $('#btn-otra').addEventListener('click', () => {
    sessionStorage.removeItem(CLAVE_SALA);
    location.reload();
  });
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
  configurarPantallas();
  try {
    const r = await fetch('/tablero.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    S.tablero = await r.json();
  } catch (err) {
    toast('No se ha podido cargar /tablero.json. ¿Está el servidor en marcha?');
    return;
  }
  construirTablero();
  construirDados();
  try {
    S.socket = await conectar();
  } catch (err) {
    toast('No hay conexión con el servidor. Para probar sin él, abre esta página con ?demo=1');
    return;
  }
  escuchar(S.socket);
  if (DEMO) toast('Modo demo: datos de prueba, sin servidor');
}

iniciar();

// ============================================================
// MODO DEMO (?demo=1): servidor falso con la misma interfaz que un socket.
// Parte del "estado" de ejemplo de DISENO.md y simula turnos con los
// eventos "dados", "compra" y "pago". No es la lógica real: solo sirve
// para ver el frontend sin el servidor de Ian.
// ============================================================

function servidorDemo() {
  const oyentes = {};
  const enviar = (ev, datos) => setTimeout(() => {
    for (const fn of oyentes[ev] || []) fn(datos === undefined ? undefined : structuredClone(datos));
  }, 0);
  const socket = {
    on(ev, fn) { (oyentes[ev] ||= []).push(fn); },
    emit(ev, datos) { setTimeout(() => recibir(ev, datos || {}), 40); },
  };

  // Estado de ejemplo de DISENO.md, más dos jugadores para llenar el ranking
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
  const EXTRA = [
    { id: 'j3', nombre: 'Marta', color: '#ffd23c', ficha: '🚲', dinero: 1500, posicion: 5,
      enCarcel: false, powerbank: false, arruinado: false, conectado: true, patrimonio: 1500 },
    { id: 'j4', nombre: 'Pau', color: '#3ccf7a', ficha: '🛴', dinero: 1500, posicion: 10,
      enCarcel: false, powerbank: false, arruinado: false, conectado: false, patrimonio: 1500 },
  ];

  const casillas = S.tablero.casillas;
  const reglas = S.tablero.reglas;
  let sala = null;
  let estado = null;
  let finEn = 0;
  let limite = 0;
  let autoFin = null;
  let pendiente = null;
  let mazoDemo = 0;

  const dado = () => 1 + Math.floor(Math.random() * 6);
  const buscar = (id) => estado.jugadores.find((j) => j.id === id);
  const luego = (ms, fn) => { clearTimeout(pendiente); pendiente = setTimeout(fn, ms); };
  const aviso = (texto) => enviar('aviso', texto);
  const CARTAS_DEMO = [
    { mazo: 'whatsapp', texto: 'Bizum de un amigo: +50 € (carta de prueba)' },
    { mazo: 'planb', texto: 'Encuentras 20 € en la chaqueta (carta de prueba)' },
  ];

  function recalcular() {
    for (const j of estado.jugadores) {
      let total = j.dinero;
      for (const [id, p] of Object.entries(estado.propiedades)) {
        if (p.dueno === j.id) total += casillas[id].precio + p.nivel * Math.round(casillas[id].precio * reglas.coste_reforma_pct);
      }
      j.patrimonio = total;
    }
  }

  function emitirEstado() {
    if (estado.fase === 'jugando') {
      recalcular();
      estado.restanteS = Math.max(0, Math.ceil((finEn - Date.now()) / 1000));
      if (estado.turno) {
        estado.turno.quedan = Math.max(0, Math.ceil((limite - Date.now()) / 1000));
        estado.turno.autoFinEn = autoFin ? Math.max(0, Math.ceil((autoFin - Date.now()) / 1000)) : null;
      }
    }
    enviar('estado', estado);
  }

  /** autoFinMs: como el servidor, en "decidir" sin nada que decidir el turno acaba solo. */
  function fijarFase(fase, extraMs = 0, autoFinMs = null) {
    estado.turno.fase = fase;
    limite = Date.now() + extraMs + reglas.turno_segundos * 1000;
    autoFin = autoFinMs ? Date.now() + autoFinMs : null;
    emitirEstado();
  }

  function recibir(ev, d) {
    if (ev === 'crear_sala') {
      sala = { codigo: 'TAXI', url: `${d.origen || location.origin}/?sala=TAXI`, qr: qrDemo(), minutos: d.minutos || 15, fase: 'lobby' };
      estado = { fase: 'lobby', restanteS: sala.minutos * 60, turno: null, jugadores: [], propiedades: {} };
      enviar('sala', sala);
      emitirEstado();
      llegadas([...EJEMPLO.jugadores, ...EXTRA]);
    } else if (ev === 'empezar') {
      if (!estado || estado.jugadores.length < 2) return enviar('error_juego', { msg: 'Hacen falta al menos 2 jugadores' });
      empezar();
    }
  }

  function llegadas(lista) {
    lista.forEach((plantilla, i) => setTimeout(() => {
      if (!estado || estado.fase !== 'lobby') return;
      const j = { ...plantilla, dinero: reglas.dinero_inicial, posicion: 0, enCarcel: false, conectado: true };
      estado.jugadores.push(j);
      enviar('aviso', `${j.ficha} ${j.nombre} se ha unido`);
      emitirEstado();
    }, 700 + i * 900));
  }

  function empezar() {
    estado = structuredClone(EJEMPLO);
    estado.jugadores.push(...structuredClone(EXTRA));
    estado.restanteS = sala.minutos * 60;
    finEn = Date.now() + estado.restanteS * 1000;
    sala.fase = 'jugando';
    enviar('sala', sala);
    enviar('aviso', '🚕 ¡Empieza la previa!');
    limite = Date.now() + estado.turno.quedan * 1000;
    emitirEstado();
    setInterval(emitirEstado, 1000);
    // Como en el ejemplo: Ian está en Sutton, libre, y decide comprar
    luego(2500, () => decidir(buscar('j1'), casillas[31]));
  }

  function empezarTurno(j) {
    estado.turno = { jugadorId: j.id, fase: 'tirar', quedan: reglas.turno_segundos, puedeComprar: false, autoFinEn: null };
    aviso(`Turno de ${j.ficha} ${j.nombre}`);
    fijarFase(j.enCarcel ? 'carcel' : 'tirar');
    luego(2200, () => (j.enCarcel ? salirCarcel(j) : tirar(j)));
  }

  function siguiente() {
    const i = estado.jugadores.findIndex((j) => j.id === estado.turno.jugadorId);
    for (let k = 1; k <= estado.jugadores.length; k++) {
      const j = estado.jugadores[(i + k) % estado.jugadores.length];
      if (!j.arruinado) return empezarTurno(j);
    }
  }

  function pagar(de, a, importe, motivo) {
    if (de) de.dinero -= importe;
    if (a) a.dinero += importe;
    enviar('pago', { de: de ? de.id : null, a: a ? a.id : null, importe, motivo });
  }

  function salirCarcel(j) {
    j.enCarcel = false;
    pagar(j, null, 50, 'Salir de Sin batería');
    aviso(`🔋 ${j.nombre} sale de Sin batería: paga 50 €`);
    tirar(j);
  }

  function tirar(j) {
    const d1 = dado();
    const d2 = dado();
    const pasos = d1 + d2;
    const desde = j.posicion;
    const hasta = (desde + pasos) % casillas.length;
    enviar('dados', { jugadorId: j.id, d1, d2, dobles: d1 === d2, desde, hasta });
    const ms = pasos * MS_PASO + MS_EXTRA;
    fijarFase('animando', ms);
    luego(ms, () => {
      j.posicion = hasta;
      if (desde + pasos >= casillas.length) {
        pagar(null, j, casillas[0].cobro, casillas[0].nombre);
        aviso(`${j.nombre} pasa por la Salida y cobra ${casillas[0].cobro} €`);
      }
      const c = casillas[hasta];
      aviso(`${j.nombre} cae en ${c.emoji} ${c.nombre}`);
      aplicar(j, c);
    });
  }

  function aplicar(j, c) {
    const p = estado.propiedades[c.id];
    const comprable = c.tipo === 'local' || c.tipo === 'transporte' || c.tipo === 'servicio';
    if (comprable && !p && j.dinero >= c.precio) {
      estado.turno.puedeComprar = true;
      fijarFase('decidir');
      luego(2600, () => decidir(j, c));
      return;
    }
    if (comprable && p && p.dueno !== j.id) {
      const dueno = buscar(p.dueno);
      const importe = c.alquiler || (c.tipo === 'transporte' ? reglas.alquiler_transporte[0] : 4 * 7);
      pagar(j, dueno, importe, `Alquiler de ${c.nombre}`);
      aviso(`${j.nombre} paga ${importe} € a ${dueno.nombre} por ${c.nombre}`);
    }
    if (c.tipo === 'impuesto') {
      pagar(j, null, c.importe, c.nombre);
      aviso(`${j.nombre} paga ${c.importe} € (${c.nombre})`);
    }
    if (c.tipo === 'carta') {
      const carta = CARTAS_DEMO[mazoDemo++ % CARTAS_DEMO.length];
      enviar('carta', { jugadorId: j.id, mazo: c.mazo, texto: carta.texto });
      aviso(`${j.nombre}: ${carta.texto}`);
    }
    if (c.tipo === 've_carcel') {
      j.posicion = 10;
      j.enCarcel = true;
      aviso(`📵 ${j.nombre} se queda sin batería`);
    }
    fijarFase('decidir', 0, 2000);
    luego(2000, siguiente);
  }

  function decidir(j, c) {
    estado.turno.puedeComprar = false;
    if (Math.random() < 0.75) {
      estado.propiedades[c.id] = { dueno: j.id, nivel: 0 };
      pagar(j, null, c.precio, `Compra de ${c.nombre}`);
      enviar('compra', { jugadorId: j.id, casilla: c.id });
      aviso(`${j.ficha} ${j.nombre} compra ${c.emoji} ${c.nombre} por ${c.precio} €`);
      fijarFase('decidir', 0, 2000);
      luego(2000, siguiente);
    } else {
      aviso(`${j.nombre} pasa`);
      siguiente();
    }
  }

  /** QR de mentira (no se puede escanear) para ver el lobby en modo demo. */
  function qrDemo() {
    const n = 25;
    let semilla = 11;
    const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
    const libre = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8) || (x > 7 && x < 17 && y > 10 && y < 14);
    let modulos = '';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) if (!libre(x, y) && azar() < 0.5) modulos += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
    }
    const ojo = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">${ojo(0, 0)}${ojo(n - 7, 0)}${ojo(0, n - 7)}${modulos}<text x="12.5" y="13.2" font-family="sans-serif" font-weight="900" font-size="2.6" text-anchor="middle">DEMO</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  setTimeout(() => enviar('connect'), 0);
  return socket;
}
