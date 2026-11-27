'use strict';
// Lógica del juego "Antes del Taxi" (sin red). server.js la conecta a Socket.IO.
// Todos los números salen de tablero.json ("reglas") y cartas.json.

const crypto = require('crypto');
const tablero = require('./tablero.json');
const cartas = require('./cartas.json');

const R = tablero.reglas;
const CASILLAS = tablero.casillas;
const N = CASILLAS.length;
const MAX_JUGADORES = 6;
const COLORES = ['#ff4fd8', '#3cf0ff', '#ffd23c', '#3ccf7a', '#ff9a3c', '#a98bff'];
const FICHAS = ['🚕', '🛵', '🚲', '🛴', '🚌', '🚗'];
const FASES_ESPERA = ['tirar', 'decidir', 'carcel']; // fases en las que se espera al jugador
const MS_AUTO_FIN = 2000; // en "decidir" sin nada que decidir, el turno acaba solo
const COMPRABLES = ['local', 'transporte', 'servicio'];
const CARCEL = CASILLAS.find((c) => c.tipo === 'carcel').id;
const MULTA_CARCEL = CASILLAS[CARCEL].multa;
const CARTA_POWERBANK = cartas.planb.find((c) => c.accion === 'salir_carcel');
const barajar = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const k = Math.floor(Math.random() * (i + 1));
    [a[i], a[k]] = [a[k], a[i]];
  }
  return a;
};
const GRUPOS = {}; // grupo → [ids de casilla]
for (const c of CASILLAS) if (c.grupo) (GRUPOS[c.grupo] = GRUPOS[c.grupo] || []).push(c.id);

class Partida {
  /**
   * @param {string} codigo
   * @param {number} minutos  duración de la partida
   * @param {object} opciones { emitir(evento, datos), dado(), msPaso, msExtra, msAuto, msAutoFin, turnoSegundos, ahora() }
   */
  constructor(codigo, minutos, opciones = {}) {
    this.codigo = codigo;
    this.minutos = minutos;
    this.emitirFn = opciones.emitir || (() => {});
    this.dado = opciones.dado || (() => 1 + Math.floor(Math.random() * 6));
    this.msPaso = opciones.msPaso ?? 150;
    this.msExtra = opciones.msExtra ?? 1200;
    this.msAuto = opciones.msAuto ?? 1500; // espera antes de jugar por un desconectado
    this.msAutoFin = opciones.msAutoFin ?? MS_AUTO_FIN;
    this.turnoMs = (opciones.turnoSegundos ?? R.turno_segundos) * 1000;
    this.ahora = opciones.ahora || Date.now;

    this.fase = 'lobby'; // lobby | jugando | fin
    this.jugadores = [];
    this.propiedades = {}; // { [casillaId]: { dueno, nivel } }
    this.turno = null; // { jugadorId, fase, desde, limite, autoFin, doblesSeguidos, dobles, ultimaTirada }
    this.finEn = null;
    this.temporizador = null;
    this.resultado = null; // datos de `fin`
    this.mazos = { planb: barajar(cartas.planb), whatsapp: barajar(cartas.whatsapp) };
    this.tratos = []; // { id, de, a, doy: {dinero, casillas}, pido: {dinero, casillas}, expira }
    this.siguienteTrato = 1;
  }

  // ---------- utilidades ----------
  emitir(evento, datos) { this.emitirFn(evento, datos); }
  aviso(texto) { this.emitir('aviso', texto); }
  emitirEstado() { this.emitir('estado', this.estadoPublico()); }
  jugador(id) { return this.jugadores.find((j) => j.id === id); }
  jugadorTurno() { return this.turno && this.jugador(this.turno.jugadorId); }

  // ---------- lobby ----------
  unirse(nombre, jugadorId) {
    const existente = jugadorId && this.jugador(jugadorId);
    if (existente) {
      existente.conectado = true;
      this.aviso(`${existente.nombre} ha vuelto`);
      this.emitirEstado();
      return { ok: true, jugador: existente, reconectado: true };
    }
    if (this.fase !== 'lobby') return { ok: false, msg: 'La partida ya ha empezado' };
    if (this.jugadores.length >= MAX_JUGADORES) return { ok: false, msg: 'La sala está llena (máx. 6)' };

    const limpio = String(nombre || '').trim().slice(0, 16) || `Jugador ${this.jugadores.length + 1}`;
    const usados = new Set(this.jugadores.map((j) => j.color));
    const i = COLORES.findIndex((c) => !usados.has(c));
    const j = {
      id: 'j' + crypto.randomBytes(5).toString('hex'),
      nombre: limpio,
      color: COLORES[i],
      ficha: FICHAS[i],
      dinero: R.dinero_inicial,
      posicion: 0,
      enCarcel: false,
      turnosCarcel: 0,
      powerbank: false,
      arruinado: false,
      conectado: true,
    };
    this.jugadores.push(j);
    this.aviso(`${j.ficha} ${j.nombre} se ha unido`);
    this.emitirEstado();
    return { ok: true, jugador: j, reconectado: false };
  }

  desconectar(jugadorId) {
    const j = this.jugador(jugadorId);
    if (!j || !j.conectado) return;
    j.conectado = false;
    if (this.fase === 'jugando') this.aviso(`${j.nombre} se ha desconectado (juega solo)`);
    this.emitirEstado();
  }

  empezar() {
    if (this.fase !== 'lobby') return { ok: false, msg: 'La partida ya ha empezado' };
    if (this.jugadores.length < 2) return { ok: false, msg: 'Hacen falta al menos 2 jugadores' };
    this.fase = 'jugando';
    this.finEn = this.ahora() + this.minutos * 60 * 1000;
    this.aviso('🚕 ¡Empieza la previa!');
    this.empezarTurno(this.jugadores[0]);
    return { ok: true };
  }

  // ---------- turnos ----------
  empezarTurno(j) {
    this.turno = {
      jugadorId: j.id, fase: null, desde: 0, limite: 0, autoFin: null,
      doblesSeguidos: 0, dobles: false, ultimaTirada: 0,
    };
    this.aviso(`Turno de ${j.ficha} ${j.nombre}`);
    this.fijarFase(j.enCarcel ? 'carcel' : 'tirar');
  }

  /**
   * Cambia turno.fase y reinicia la cuenta atrás. extraMs = tiempo de animación antes de contar.
   * En "decidir", si no puede comprar ni reformar, el turno acaba solo a los MS_AUTO_FIN.
   */
  fijarFase(fase, extraMs = 0) {
    if (this.fase !== 'jugando') return;
    clearTimeout(this.temporizador);
    this.temporizador = null;
    const ahora = this.ahora();
    this.turno.fase = fase;
    this.turno.desde = ahora + extraMs;
    this.turno.limite = ahora + extraMs + this.turnoMs;
    this.turno.autoFin = null;
    if (fase === 'decidir' && !this.puedeComprar() && !this.hayReformaPosible(this.jugadorTurno())) {
      this.turno.autoFin = ahora + this.msAutoFin;
      this.programar(this.msAutoFin, () => this.terminarAccion());
    }
    this.emitirEstado();
  }

  siguienteTurno() {
    if (this.fase !== 'jugando') return;
    const i = this.jugadores.findIndex((j) => j.id === this.turno.jugadorId);
    for (let k = 1; k <= this.jugadores.length; k++) {
      const j = this.jugadores[(i + k) % this.jugadores.length];
      if (!j.arruinado) return this.empezarTurno(j);
    }
  }

  /** Devuelve un mensaje de error si el jugador no puede actuar ahora, o null. */
  comprobarTurno(jugadorId, fases) {
    if (this.fase !== 'jugando') return 'La partida no está en marcha';
    if (!this.turno || this.turno.jugadorId !== jugadorId) return 'No es tu turno';
    if (!fases.includes(this.turno.fase)) {
      if (this.turno.fase === 'animando') return 'Espera a que acabe el movimiento';
      if (this.turno.fase === 'tirar') return 'Primero tira los dados';
      if (this.turno.fase === 'carcel') return 'Estás en Sin batería';
      return 'Ya has tirado';
    }
    return null;
  }

  // ---------- acciones del jugador ----------
  tirar(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['tirar', 'carcel']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    const d1 = this.dado();
    const d2 = this.dado();
    const dobles = d1 === d2;
    this.turno.ultimaTirada = d1 + d2;
    if (this.turno.fase === 'carcel') return this.tirarEnCarcel(j, d1, d2, dobles);

    this.turno.dobles = dobles;
    if (dobles) this.turno.doblesSeguidos++;
    if (this.turno.doblesSeguidos >= 3) {
      // 3 dobles seguidos: no se mueve, va directo a Sin batería
      this.turno.dobles = false;
      this.animarDados(j, d1, d2, 0, () => {
        this.aviso(`${j.nombre} saca 3 dobles seguidos`);
        this.enviarACarcel(j);
        this.fijarFase('decidir');
      });
      return { ok: true, msg: `${d1} + ${d2}: ¡tercer doble seguido! Vas a Sin batería` };
    }
    this.animarDados(j, d1, d2, d1 + d2, () => this.aplicarCasilla(j));
    return { ok: true, msg: `Has sacado ${d1} + ${d2}` };
  }

  /** En Sin batería: dobles → sale y mueve; al tercer intento fallido paga la multa y mueve. */
  tirarEnCarcel(j, d1, d2, dobles) {
    this.turno.dobles = false; // salir con dobles no da otra tirada
    if (dobles) {
      this.salirCarcel(j, '¡dobles!');
      this.animarDados(j, d1, d2, d1 + d2, () => this.aplicarCasilla(j));
      return { ok: true, msg: `${d1} + ${d2}: ¡dobles! Sales de Sin batería` };
    }
    j.turnosCarcel++;
    if (j.turnosCarcel >= 3) {
      this.pagar(j, null, MULTA_CARCEL, 'Salir de Sin batería');
      if (j.arruinado) {
        if (this.fase === 'jugando') this.siguienteTurno();
        return { ok: true, msg: 'No puedes pagar la salida: te has arruinado' };
      }
      this.salirCarcel(j, `paga ${MULTA_CARCEL} € (tercer turno)`);
      this.animarDados(j, d1, d2, d1 + d2, () => this.aplicarCasilla(j));
      return { ok: true, msg: `${d1} + ${d2}: tercer turno, pagas ${MULTA_CARCEL} € y sales` };
    }
    this.animarDados(j, d1, d2, 0, () => {
      this.aviso(`${j.nombre} sigue sin batería (${j.turnosCarcel}/3)`);
      this.siguienteTurno();
    });
    return { ok: true, msg: `${d1} + ${d2}: no son dobles, sigues sin batería` };
  }

  pasar(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['decidir']);
    if (err) return { ok: false, msg: err };
    this.terminarAccion();
    return { ok: true };
  }

  comprar(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['decidir']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    const c = CASILLAS[j.posicion];
    if (!COMPRABLES.includes(c.tipo)) return { ok: false, msg: 'Esta casilla no se puede comprar' };
    if (this.propiedades[c.id]) return { ok: false, msg: 'Este sitio ya tiene dueño' };
    if (j.dinero < c.precio) return { ok: false, msg: `No tienes suficiente dinero (${c.precio} €)` };
    this.pagar(j, null, c.precio, `Compra de ${c.nombre}`);
    this.propiedades[c.id] = { dueno: j.id, nivel: 0 };
    this.emitir('compra', { jugadorId: j.id, casilla: c.id });
    this.aviso(`${j.ficha} ${j.nombre} compra ${c.emoji} ${c.nombre} por ${c.precio} €`);
    this.fijarFase('decidir'); // sigue en decidir (puede reformar o pasar; si no, acaba solo)
    return { ok: true, msg: `Has comprado ${c.nombre}` };
  }

  reformar(jugadorId, casillaId) {
    const err = this.comprobarTurno(jugadorId, ['tirar', 'decidir', 'carcel']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    const c = CASILLAS[casillaId];
    const p = this.propiedades[casillaId];
    if (!c || !p || p.dueno !== j.id) return { ok: false, msg: 'Ese local no es tuyo' };
    if (c.tipo !== 'local') return { ok: false, msg: 'Solo se reforman locales' };
    if (!this.tieneGrupo(j.id, c.grupo)) return { ok: false, msg: 'Necesitas todo el grupo de color' };
    if (p.nivel >= R.reformas.length) return { ok: false, msg: 'Ya tiene la reforma máxima' };
    const coste = this.costeReforma(casillaId);
    if (j.dinero < coste) return { ok: false, msg: `Necesitas ${coste} €` };
    const ref = R.reformas[p.nivel];
    this.pagar(j, null, coste, `Reforma de ${c.nombre}`);
    p.nivel += 1;
    this.emitir('reforma', { jugadorId: j.id, casilla: c.id, nivel: p.nivel });
    this.aviso(`${ref.emoji} ${j.nombre} pone ${ref.nombre} en ${c.nombre}: alquiler ×${ref.x}`);
    if (this.turno.fase === 'decidir') this.fijarFase('decidir'); // recalcula el fin automático
    else this.emitirEstado();
    return { ok: true, msg: `${ref.nombre} en ${c.nombre}` };
  }

  // ---------- tratos entre jugadores (en cualquier momento de la partida) ----------
  /** Normaliza { dinero, casillas } y comprueba que `dueno` lo tiene. Devuelve texto de error o null. */
  revisarLote(lote, dueno) {
    if (lote.dinero > dueno.dinero) return `${dueno.nombre} no tiene ${lote.dinero} €`;
    for (const id of lote.casillas) {
      const p = this.propiedades[id];
      if (!p || p.dueno !== dueno.id) return `${CASILLAS[id] ? CASILLAS[id].nombre : 'Ese sitio'} no es de ${dueno.nombre}`;
    }
    return null;
  }

  limpiarLote(lote) {
    const l = lote || {};
    const dinero = Math.max(0, Math.floor(Number(l.dinero) || 0));
    const casillas = [...new Set((Array.isArray(l.casillas) ? l.casillas : []).map(Number))]
      .filter((id) => Number.isInteger(id) && CASILLAS[id] && COMPRABLES.includes(CASILLAS[id].tipo));
    return { dinero, casillas };
  }

  describirLote(l) {
    const partes = l.casillas.map((id) => `${CASILLAS[id].emoji} ${CASILLAS[id].nombre}`);
    if (l.dinero) partes.push(`${l.dinero} €`);
    return partes.length ? partes.join(' + ') : 'nada';
  }

  proponerTrato(jugadorId, datos = {}) {
    if (this.fase !== 'jugando') return { ok: false, msg: 'La partida no está en marcha' };
    const de = this.jugador(jugadorId);
    const a = this.jugador(datos.a);
    if (!de || de.arruinado) return { ok: false, msg: 'No puedes hacer tratos' };
    if (!a || a.id === de.id || a.arruinado) return { ok: false, msg: 'Elige otro jugador' };
    if (this.tratos.some((t) => t.de === de.id)) return { ok: false, msg: 'Ya tienes un trato esperando respuesta' };
    const doy = this.limpiarLote(datos.doy);
    const pido = this.limpiarLote(datos.pido);
    if (!doy.dinero && !doy.casillas.length && !pido.dinero && !pido.casillas.length) {
      return { ok: false, msg: 'El trato está vacío' };
    }
    const err = this.revisarLote(doy, de) || this.revisarLote(pido, a);
    if (err) return { ok: false, msg: err };
    const t = { id: this.siguienteTrato++, de: de.id, a: a.id, doy, pido, expira: this.ahora() + R.trato_segundos * 1000 };
    this.tratos.push(t);
    this.emitir('trato', { tipo: 'propuesto', id: t.id, de: de.id, a: a.id });
    this.aviso(`🤝 ${de.nombre} propone a ${a.nombre}: ${this.describirLote(doy)} ⇄ ${this.describirLote(pido)}`);
    this.emitirEstado();
    return { ok: true, msg: `Trato enviado a ${a.nombre}` };
  }

  responderTrato(jugadorId, datos = {}) {
    const t = this.tratos.find((x) => x.id === Number(datos.id));
    if (!t) return { ok: false, msg: 'Ese trato ya no existe' };
    const esDestino = t.a === jugadorId;
    const esAutor = t.de === jugadorId;
    if (!esDestino && !esAutor) return { ok: false, msg: 'Este trato no es tuyo' };
    this.tratos = this.tratos.filter((x) => x !== t);
    const de = this.jugador(t.de), a = this.jugador(t.a);
    if (esAutor || !datos.acepta) {
      this.emitir('trato', { tipo: esAutor ? 'cancelado' : 'rechazado', id: t.id, de: t.de, a: t.a });
      this.aviso(esAutor ? `🤝 ${de.nombre} retira su trato` : `🙅 ${a.nombre} rechaza el trato de ${de.nombre}`);
      this.emitirEstado();
      return { ok: true, msg: esAutor ? 'Trato retirado' : 'Trato rechazado' };
    }
    // Aceptado: se vuelve a comprobar (puede haber cambiado algo mientras tanto)
    const err = (de.arruinado || a.arruinado) ? 'Uno de los dos está en bancarrota'
      : this.revisarLote(t.doy, de) || this.revisarLote(t.pido, a);
    if (err) {
      this.emitir('trato', { tipo: 'fallido', id: t.id, de: t.de, a: t.a });
      this.emitirEstado();
      return { ok: false, msg: `No se puede cerrar: ${err}` };
    }
    if (t.doy.dinero) this.pagar(de, a, t.doy.dinero, 'Trato');
    if (t.pido.dinero) this.pagar(a, de, t.pido.dinero, 'Trato');
    for (const id of t.doy.casillas) this.propiedades[id].dueno = a.id;
    for (const id of t.pido.casillas) this.propiedades[id].dueno = de.id;
    // Los tratos pendientes que dependían de estos locales ya no valen
    const movidos = new Set([...t.doy.casillas, ...t.pido.casillas]);
    this.tratos = this.tratos.filter((x) => ![...x.doy.casillas, ...x.pido.casillas].some((id) => movidos.has(id)));
    this.emitir('trato', { tipo: 'aceptado', id: t.id, de: t.de, a: t.a });
    this.aviso(`✅ ¡Trato cerrado! ${de.nombre} da ${this.describirLote(t.doy)} y ${a.nombre} da ${this.describirLote(t.pido)}`);
    if (this.turno && this.turno.fase === 'decidir') this.fijarFase('decidir');
    else this.emitirEstado();
    return { ok: true, msg: '¡Trato cerrado!' };
  }

  pagarSalida(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['carcel']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    if (j.dinero < MULTA_CARCEL) return { ok: false, msg: `No tienes ${MULTA_CARCEL} €` };
    this.pagar(j, null, MULTA_CARCEL, 'Salir de Sin batería');
    this.salirCarcel(j, `paga ${MULTA_CARCEL} €`);
    this.fijarFase('tirar');
    return { ok: true, msg: 'Has salido de Sin batería: ahora tira' };
  }

  usarPowerbank(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['carcel']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    if (!j.powerbank) return { ok: false, msg: 'No tienes powerbank' };
    j.powerbank = false;
    this.mazos.planb.push(CARTA_POWERBANK);
    this.salirCarcel(j, 'usa el powerbank 🔋');
    this.fijarFase('tirar');
    return { ok: true, msg: 'Powerbank usado: ahora tira' };
  }

  // ---------- movimiento y casillas ----------
  /**
   * Emite `dados`, mueve la ficha `pasos` casillas (0 = se queda) y, tras la animación
   * (pasos × msPaso + msExtra), actualiza la posición, cobra la Salida si pasa y llama a alLlegar().
   */
  animarDados(j, d1, d2, pasos, alLlegar) {
    const desde = j.posicion;
    const hasta = (((desde + pasos) % N) + N) % N;
    const pasaSalida = pasos > 0 && desde + pasos >= N;
    this.emitir('dados', { jugadorId: j.id, d1, d2, dobles: d1 === d2, desde, hasta });
    const ms = Math.abs(pasos) * this.msPaso + this.msExtra;
    this.fijarFase('animando', ms);
    this.programar(ms, () => {
      j.posicion = hasta; // la posición cambia en "estado" cuando la ficha ya ha llegado
      if (pasaSalida) this.cobrarSalida(j);
      alLlegar();
    });
  }

  programar(ms, fn) {
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => {
      this.temporizador = null;
      if (this.fase === 'jugando') fn();
    }, ms);
  }

  /** Mueve dinero y emite `pago`. de/a = jugador o null (banco). Si `de` no llega → bancarrota. */
  pagar(de, a, importe, motivo) {
    if (importe <= 0) return;
    const quiebra = de && de.dinero < importe;
    const real = quiebra ? Math.max(0, de.dinero) : importe; // paga lo que tiene
    if (de) de.dinero -= real;
    if (a) a.dinero += real;
    if (real > 0) this.emitir('pago', { de: de ? de.id : null, a: a ? a.id : null, importe: real, motivo });
    if (quiebra) this.arruinar(de);
  }

  /** Bancarrota: dinero a 0, sus propiedades vuelven al banco y pasa a espectador. */
  arruinar(j) {
    if (j.arruinado) return;
    j.dinero = 0;
    j.arruinado = true;
    j.enCarcel = false;
    if (j.powerbank) this.mazos.planb.push(CARTA_POWERBANK);
    j.powerbank = false;
    for (const [id, p] of Object.entries(this.propiedades)) if (p.dueno === j.id) delete this.propiedades[id];
    this.tratos = this.tratos.filter((t) => t.de !== j.id && t.a !== j.id);
    this.aviso(`💸 ${j.nombre} se ha arruinado: sus locales vuelven al banco`);
    const vivos = this.jugadores.filter((x) => !x.arruinado);
    if (vivos.length <= 1) this.terminar();
    else this.emitirEstado();
  }

  /** Fin de la partida: ranking por patrimonio y evento `fin`. */
  terminar() {
    if (this.fase === 'fin') return;
    this.fase = 'fin';
    clearTimeout(this.temporizador);
    this.temporizador = null;
    const ranking = this.jugadores
      .map((j) => ({ id: j.id, nombre: j.nombre, color: j.color, ficha: j.ficha,
        dinero: j.dinero, patrimonio: this.patrimonio(j), arruinado: j.arruinado }))
      .sort((x, y) => y.patrimonio - x.patrimonio);
    ranking.forEach((r, i) => { r.puesto = i + 1; });
    this.resultado = { ranking, ganador: ranking[0], ultimo: ranking[ranking.length - 1] };
    this.aviso(`🚕 ¡Ha llegado el taxi! Gana ${ranking[0].ficha} ${ranking[0].nombre}`);
    this.emitir('fin', this.resultado);
    this.emitirEstado();
  }

  cobrarSalida(j) {
    const cobro = CASILLAS[0].cobro;
    this.pagar(null, j, cobro, CASILLAS[0].nombre);
    this.aviso(`${j.nombre} pasa por la Salida y cobra ${cobro} €`);
  }

  enviarACarcel(j) {
    j.posicion = CARCEL;
    j.enCarcel = true;
    j.turnosCarcel = 0;
    if (this.turno && this.turno.jugadorId === j.id) this.turno.dobles = false;
    this.aviso(`📵 ${j.nombre} se queda sin batería`);
  }

  salirCarcel(j, como) {
    j.enCarcel = false;
    j.turnosCarcel = 0;
    this.aviso(`🔋 ${j.nombre} sale de Sin batería: ${como}`);
  }

  /** Alquiler de una propiedad con dueño, según tablero.json → reglas. */
  alquiler(casillaId) {
    const c = CASILLAS[casillaId];
    const p = this.propiedades[casillaId];
    if (c.tipo === 'local') {
      if (p.nivel > 0) return c.alquiler * R.reformas[p.nivel - 1].x;
      return c.alquiler * (this.tieneGrupo(p.dueno, c.grupo) ? R.grupo_completo_x : 1);
    }
    const n = CASILLAS.filter((o) => o.tipo === c.tipo && this.propiedades[o.id] &&
      this.propiedades[o.id].dueno === p.dueno).length;
    if (c.tipo === 'transporte') return R.alquiler_transporte[n - 1];
    if (c.tipo === 'servicio') return (this.turno.ultimaTirada || 0) * R.multiplicador_servicio[n - 1];
    return 0;
  }

  aplicarCasilla(j) {
    const c = CASILLAS[j.posicion];
    this.aviso(`${j.nombre} cae en ${c.emoji} ${c.nombre}`);
    switch (c.tipo) {
      case 'local':
      case 'transporte':
      case 'servicio': {
        const p = this.propiedades[c.id];
        if (p && p.dueno !== j.id) {
          const dueno = this.jugador(p.dueno);
          const importe = this.alquiler(c.id);
          this.pagar(j, dueno, importe, `Alquiler de ${c.nombre}`);
          this.aviso(`${j.nombre} paga ${importe} € a ${dueno.nombre} por ${c.nombre}`);
        }
        break;
      }
      case 'impuesto':
        this.pagar(j, null, c.importe, c.nombre);
        this.aviso(`${j.nombre} paga ${c.importe} € (${c.nombre})`);
        break;
      case 've_carcel':
        this.enviarACarcel(j);
        break;
      case 'carta':
        if (this.robarCarta(j, c.mazo)) return; // la carta ha movido la ficha y ya aplicó la nueva casilla
        break;
      default: // salida, carcel (de visita), parking: no pasa nada
        break;
    }
    this.fijarFase('decidir');
  }

  /** Roba una carta y ejecuta su acción. Devuelve true si ha movido la ficha (y ya aplicó la casilla). */
  robarCarta(j, mazo) {
    const m = this.mazos[mazo];
    const carta = m.shift();
    if (!carta) return false;
    if (carta.accion !== 'salir_carcel') m.push(carta); // el powerbank se lo queda el jugador
    this.emitir('carta', { jugadorId: j.id, mazo, texto: carta.texto });
    this.aviso(`${j.nombre}: ${carta.texto}`);
    const otros = this.jugadores.filter((o) => o.id !== j.id && !o.arruinado);
    switch (carta.accion) {
      case 'dinero':
        if (carta.importe > 0) this.pagar(null, j, carta.importe, carta.texto);
        else this.pagar(j, null, -carta.importe, carta.texto);
        return false;
      case 'cobrar_a_todos':
        for (const o of otros) this.pagar(o, j, carta.importe, carta.texto);
        return false;
      case 'pagar_a_todos':
        for (const o of otros) if (!j.arruinado) this.pagar(j, o, carta.importe, carta.texto);
        return false;
      case 'carcel':
        this.enviarACarcel(j);
        return false;
      case 'salir_carcel':
        j.powerbank = true;
        return false;
      case 'ir_a':
        return this.moverA(j, carta.casilla);
      case 'transporte_cercano': {
        let k = j.posicion;
        do k = (k + 1) % N; while (CASILLAS[k].tipo !== 'transporte');
        return this.moverA(j, k);
      }
      case 'mover':
        j.posicion = (((j.posicion + carta.pasos) % N) + N) % N;
        this.aplicarCasilla(j);
        return true;
      default:
        return false;
    }
  }

  /** Avanza directamente hasta `destino` (cobra la Salida si pasa por ella) y aplica la casilla. */
  moverA(j, destino) {
    if (j.arruinado || this.fase !== 'jugando') return false;
    if (destino <= j.posicion) this.cobrarSalida(j);
    j.posicion = destino;
    this.aplicarCasilla(j);
    return true;
  }

  /** Fin de la acción del jugador: vuelve a tirar si sacó dobles, si no siguiente turno. */
  terminarAccion() {
    const j = this.jugadorTurno();
    if (this.turno.dobles && !j.enCarcel && !j.arruinado) {
      this.turno.dobles = false;
      this.aviso(`${j.nombre} ha sacado dobles: vuelve a tirar`);
      this.fijarFase('tirar');
    } else {
      this.siguienteTurno();
    }
  }

  /** ¿Puede comprar la casilla en la que está? (libre, comprable y con dinero suficiente) */
  puedeComprar() {
    if (!this.turno || this.turno.fase !== 'decidir') return false;
    const j = this.jugadorTurno();
    const c = CASILLAS[j.posicion];
    return COMPRABLES.includes(c.tipo) && !this.propiedades[c.id] && j.dinero >= c.precio;
  }

  costeReforma(casillaId) {
    return Math.round(CASILLAS[casillaId].precio * R.coste_reforma_pct);
  }

  tieneGrupo(jugadorId, grupo) {
    return GRUPOS[grupo].every((id) => this.propiedades[id] && this.propiedades[id].dueno === jugadorId);
  }

  /** ¿Puede hacer alguna reforma ahora? (grupo completo, nivel < máximo y dinero suficiente) */
  hayReformaPosible(j) {
    if (!j) return false;
    return Object.entries(this.propiedades).some(([id, p]) => {
      const c = CASILLAS[id];
      return p.dueno === j.id && c.tipo === 'local' && p.nivel < R.reformas.length &&
        this.tieneGrupo(j.id, c.grupo) && j.dinero >= this.costeReforma(id);
    });
  }

  // ---------- reloj ----------
  /** Lo llama server.js cada segundo: tiempo agotado, turnos automáticos y estado. */
  tick() {
    if (this.fase === 'jugando' && this.finEn && this.ahora() >= this.finEn) {
      this.terminar(); // se acaba el tiempo: gana el mayor patrimonio
      return;
    }
    const caducados = this.tratos.filter((t) => this.ahora() >= t.expira);
    if (caducados.length) {
      this.tratos = this.tratos.filter((t) => !caducados.includes(t));
      for (const t of caducados) {
        this.emitir('trato', { tipo: 'caducado', id: t.id, de: t.de, a: t.a });
        this.aviso(`⌛ El trato de ${this.jugador(t.de).nombre} a ${this.jugador(t.a).nombre} ha caducado`);
      }
    }
    if (this.fase === 'jugando' && this.turno && FASES_ESPERA.includes(this.turno.fase)) {
      const ahora = this.ahora();
      const j = this.jugadorTurno();
      if (ahora >= this.turno.limite) {
        this.aviso(`⏱️ Se acaba el tiempo de ${j.nombre}`);
        this.autoJugar();
      } else if (!j.conectado && ahora - this.turno.desde >= this.msAuto) {
        this.autoJugar();
      }
    }
    this.emitirEstado();
  }

  autoJugar() {
    const id = this.turno.jugadorId;
    if (this.turno.fase === 'tirar') this.tirar(id);
    else if (this.turno.fase === 'decidir') this.pasar(id);
    else if (this.turno.fase === 'carcel') this.tirar(id); // intenta sacar dobles
  }

  destruir() {
    clearTimeout(this.temporizador);
    this.temporizador = null;
  }

  // ---------- estado público (contrato con el frontend) ----------
  patrimonio(j) {
    let total = j.dinero;
    for (const [id, p] of Object.entries(this.propiedades)) {
      if (p.dueno !== j.id) continue;
      const c = CASILLAS[id];
      total += c.precio + p.nivel * this.costeReforma(id);
    }
    return total;
  }

  estadoPublico() {
    const ahora = this.ahora();
    let restanteS = this.minutos * 60;
    if (this.finEn) restanteS = Math.max(0, Math.ceil((this.finEn - ahora) / 1000));
    if (this.fase === 'fin') restanteS = 0;

    let turno = null;
    if (this.turno && this.fase === 'jugando') {
      turno = {
        jugadorId: this.turno.jugadorId,
        fase: this.turno.fase,
        quedan: Math.max(0, Math.ceil((this.turno.limite - ahora) / 1000)),
        puedeComprar: this.turno.fase === 'decidir' && this.puedeComprar(),
        autoFinEn: this.turno.autoFin ? Math.max(0, Math.ceil((this.turno.autoFin - ahora) / 1000)) : null,
      };
    }

    return {
      fase: this.fase,
      restanteS,
      turno,
      jugadores: this.jugadores.map((j) => ({
        id: j.id,
        nombre: j.nombre,
        color: j.color,
        ficha: j.ficha,
        dinero: j.dinero,
        posicion: j.posicion,
        enCarcel: j.enCarcel,
        powerbank: j.powerbank,
        arruinado: j.arruinado,
        conectado: j.conectado,
        patrimonio: this.patrimonio(j),
      })),
      propiedades: this.propiedades,
      tratos: this.tratos.map((t) => ({
        id: t.id, de: t.de, a: t.a, doy: t.doy, pido: t.pido,
        quedan: Math.max(0, Math.ceil((t.expira - ahora) / 1000)),
      })),
    };
  }
}

module.exports = { Partida, tablero, cartas };
