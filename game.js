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
    this.turno = null; // { jugadorId, fase, desde, limite, autoFin, doblesSeguidos, dobles }
    this.finEn = null;
    this.temporizador = null;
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
    this.turno = { jugadorId: j.id, fase: null, desde: 0, limite: 0, autoFin: null, doblesSeguidos: 0, dobles: false };
    this.aviso(`Turno de ${j.ficha} ${j.nombre}`);
    this.fijarFase(j.enCarcel ? 'carcel' : 'tirar');
  }

  /**
   * Cambia turno.fase y reinicia la cuenta atrás. extraMs = tiempo de animación antes de contar.
   * En "decidir", si no puede comprar ni reformar, el turno acaba solo a los MS_AUTO_FIN.
   */
  fijarFase(fase, extraMs = 0) {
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
    const err = this.comprobarTurno(jugadorId, ['tirar']);
    if (err) return { ok: false, msg: err };
    const j = this.jugador(jugadorId);
    const d1 = this.dado();
    const d2 = this.dado();
    const dobles = d1 === d2;
    this.turno.dobles = dobles;
    if (dobles) this.turno.doblesSeguidos++;
    this.moverPasos(j, d1 + d2, { d1, d2, dobles });
    return { ok: true, msg: `Has sacado ${d1} + ${d2}` };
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
    return { ok: false, msg: 'Comprar llega en la fase 2' };
  }

  reformar(jugadorId /* , casilla */) {
    const err = this.comprobarTurno(jugadorId, ['tirar', 'decidir']);
    if (err) return { ok: false, msg: err };
    return { ok: false, msg: 'Las reformas llegan en la fase 3' };
  }

  pagarSalida(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['carcel']);
    if (err) return { ok: false, msg: err };
    return { ok: false, msg: 'Sin batería llega en la fase 2' };
  }

  usarPowerbank(jugadorId) {
    const err = this.comprobarTurno(jugadorId, ['carcel']);
    if (err) return { ok: false, msg: err };
    return { ok: false, msg: 'El powerbank llega en la fase 3' };
  }

  // ---------- movimiento y casillas ----------
  /** Mueve la ficha `pasos` casillas, emite `dados` y aplica la casilla tras la animación. */
  moverPasos(j, pasos, dados) {
    const desde = j.posicion;
    const hasta = (((desde + pasos) % N) + N) % N;
    const pasaSalida = pasos > 0 && desde + pasos >= N;
    this.emitir('dados', { jugadorId: j.id, d1: dados.d1, d2: dados.d2, dobles: dados.dobles, desde, hasta });
    const ms = Math.abs(pasos) * this.msPaso + this.msExtra;
    this.fijarFase('animando', ms);
    this.programar(ms, () => {
      j.posicion = hasta; // la posición cambia en "estado" cuando la ficha ya ha llegado
      if (pasaSalida) this.cobrarSalida(j);
      this.aplicarCasilla(j);
    });
  }

  programar(ms, fn) {
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => {
      this.temporizador = null;
      if (this.fase === 'jugando') fn();
    }, ms);
  }

  cobrarSalida(j) {
    const cobro = CASILLAS[0].cobro;
    j.dinero += cobro;
    this.emitir('pago', { de: null, a: j.id, importe: cobro, motivo: CASILLAS[0].nombre });
    this.aviso(`${j.nombre} pasa por la Salida y cobra ${cobro} €`);
  }

  aplicarCasilla(j) {
    const c = CASILLAS[j.posicion];
    this.aviso(`${j.nombre} cae en ${c.emoji} ${c.nombre}`);
    // F2/F3: locales, alquileres, impuestos, cartas, Sin batería...
    this.fijarFase('decidir');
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

  puedeComprar() {
    return false; // F2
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
    else if (this.turno.fase === 'carcel') this.siguienteTurno(); // F2: intentar dobles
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
    };
  }
}

module.exports = { Partida, tablero, cartas };
