// =====================================================================
//  game.js — Lógica de una partida de "Antes del Taxi" (sin red).
//  La noche (20:00 → 06:00) se comprime en la duración real elegida.
//  Todo es simultáneo: no hay turnos.
// =====================================================================
const LOCALES = require('./locales.json');

const CONFIG = {
  DINERO_INICIAL: 1000,
  NUM_PERSONAS: 120,
  VELOCIDAD_PERSONA: 70,          // unidades de mapa por segundo
  ESTANCIA_MIN: 5, ESTANCIA_MAX: 12, // segundos reales dentro de un local
  INGRESO_POR_PERSONA: 1,         // € por segundo y persona (× multiplicador de hora)
  VENTA_BANCO: 0.7,               // vendes al banco por el 70 % del precio
  SOBREPRECIO_COMPRA: 1.5,        // comprar a otro jugador cuesta precio × 1,5
  SUBIDA_PRECIO: 1.2,             // cada cambio de dueño sube el precio un 20 %
  PROTECCION_S: 20,               // tras comprar, nadie te lo quita en 20 s
  PORTERO_S: 20,                  // segundos para decidir la cola
  PORTERO_COLA: 20,               // personas de la cola
  EVENTOS_EN: [0.22, 0.47, 0.72], // momentos de la noche con evento Portero
  CIERRE_DESDE: 0.9,              // último 10 %: "cierre de la noche" (ingresos × 1,5)
  MAPA_W: 1000, MAPA_H: 600,
};

const TIPOS = {
  bar:    { precio: 200, mantenimiento: 2, atractivo: 1.0, emoji: '🍺', nombre: 'Bar' },
  disco:  { precio: 400, mantenimiento: 4, atractivo: 1.2, emoji: '🪩', nombre: 'Discoteca' },
  comida: { precio: 150, mantenimiento: 1, atractivo: 0.8, emoji: '🍔', nombre: 'Comida rápida' },
};

const RECLAMOS = {
  rrpp: { coste: 50,  atraccion: 1.5, ingresos: 1.0, duracion: 30, nombre: 'RR. PP.', emoji: '📣' },
  dosx1:{ coste: 80,  atraccion: 2.0, ingresos: 0.7, duracion: 20, nombre: '2×1',     emoji: '🎟️' },
  dj:   { coste: 150, atraccion: 3.0, ingresos: 1.0, duracion: 15, nombre: 'DJ',      emoji: '🎧' },
};

const COLORES = ['#ff4fd8', '#3cf0ff', '#ffd23c', '#7cff6b', '#ff7a3c', '#a77bff', '#ff4f6d', '#4fffc3'];

// Multiplicador de ingresos/atracción según el tipo y la hora de la noche.
// h = hora decimal desde las 20:00 (20 … 30, donde 26 = 02:00)
function multiplicador(tipo, h) {
  if (tipo === 'bar')   return h < 24 ? 3 : h < 26 ? 1 : 0.2;
  if (tipo === 'disco') return h < 23 ? 0.2 : h < 24 ? 1 : h < 28 ? 3 : 1;
  /* comida */          return h < 27 ? 0.5 : 3;
}

const azar = (a, b) => a + Math.random() * (b - a);

class Partida {
  constructor(minutos) {
    this.duracionS = Math.max(1, minutos) * 60;
    this.t = 0;                   // segundos reales jugados
    this.fase = 'lobby';          // lobby | jugando | fin
    this.jugadores = new Map();   // id → jugador
    this.locales = LOCALES.map((l) => ({
      ...l,
      precio: TIPOS[l.tipo].precio,
      dueno: null,
      protegidoHasta: 0,
      reclamo: null,              // { tipo, hasta }
      dentro: 0,                  // personas dentro (se recalcula)
      ganado: 0,                  // € generados en total (para la pantalla final)
    }));
    this.personas = [];
    for (let i = 0; i < CONFIG.NUM_PERSONAS; i++) {
      const p = { x: azar(0, CONFIG.MAPA_W), y: azar(0, CONFIG.MAPA_H), destino: null, dentroHasta: 0 };
      this.elegirDestino(p);
      this.personas.push(p);
    }
    this.evento = null;           // { tipo:'portero', jugadorId, hasta, eleccion }
    this.eventosHechos = 0;
    this.avisos = [];             // mensajes para la TV: [{texto}]
  }

  // ------------------------------------------------------------ tiempo
  get progreso() { return Math.min(1, this.t / this.duracionS); }
  get horaDecimal() { return 20 + 10 * this.progreso; }                // 20 … 30
  get horaTexto() {
    const minutos = Math.floor((this.horaDecimal * 60)) % (24 * 60);
    return String(Math.floor(minutos / 60)).padStart(2, '0') + ':' + String(minutos % 60).padStart(2, '0');
  }
  get enCierre() { return this.progreso >= CONFIG.CIERRE_DESDE; }

  // ---------------------------------------------------------- jugadores
  unir(id, nombre) {
    let j = this.jugadores.get(id);
    if (j) { j.conectado = true; j.nombre = nombre || j.nombre; return j; } // reconexión
    if (this.jugadores.size >= COLORES.length) return null;
    j = { id, nombre, color: COLORES[this.jugadores.size], dinero: CONFIG.DINERO_INICIAL, conectado: true };
    this.jugadores.set(id, j);
    return j;
  }

  desconectar(id) {
    const j = this.jugadores.get(id);
    if (j) j.conectado = false; // sus locales siguen funcionando solos
  }

  patrimonio(j) {
    let v = j.dinero;
    for (const l of this.locales) if (l.dueno === j.id) v += l.precio * CONFIG.VENTA_BANCO;
    return Math.round(v);
  }

  // ----------------------------------------------------------- acciones
  // Devuelven { ok, msg } para mostrar en el móvil
  comprar(jid, localId) {
    if (this.fase !== 'jugando') return { ok: false, msg: 'La partida no está en marcha' };
    const j = this.jugadores.get(jid), l = this.local(localId);
    if (!j || !l) return { ok: false, msg: 'Local no válido' };
    if (l.dueno === jid) return { ok: false, msg: 'Ya es tuyo' };
    if (l.dueno && this.t < l.protegidoHasta) return { ok: false, msg: 'Recién comprado: protegido unos segundos' };
    const coste = Math.round(l.dueno ? l.precio * CONFIG.SOBREPRECIO_COMPRA : l.precio);
    if (j.dinero < coste) return { ok: false, msg: `Necesitas ${coste} €` };
    j.dinero -= coste;
    if (l.dueno) {
      const anterior = this.jugadores.get(l.dueno);
      if (anterior) anterior.dinero += coste;
      this.aviso(`💸 ${j.nombre} le quita ${l.nombre} a ${anterior ? anterior.nombre : '¿?'} por ${coste} €`);
    } else {
      this.aviso(`🔑 ${j.nombre} compra ${l.nombre}`);
    }
    l.dueno = jid;
    l.reclamo = null;
    l.precio = Math.round(l.precio * CONFIG.SUBIDA_PRECIO);
    l.protegidoHasta = this.t + CONFIG.PROTECCION_S;
    return { ok: true, msg: `${l.nombre} es tuyo` };
  }

  vender(jid, localId) {
    const j = this.jugadores.get(jid), l = this.local(localId);
    if (!j || !l || l.dueno !== jid) return { ok: false, msg: 'No es tuyo' };
    const pago = Math.round(l.precio * CONFIG.VENTA_BANCO);
    j.dinero += pago;
    l.dueno = null;
    l.reclamo = null;
    l.precio = TIPOS[l.tipo].precio;
    this.aviso(`🏷️ ${j.nombre} vende ${l.nombre}`);
    return { ok: true, msg: `Vendido por ${pago} €` };
  }

  reclamo(jid, localId, tipo) {
    if (this.fase !== 'jugando') return { ok: false, msg: 'La partida no está en marcha' };
    const j = this.jugadores.get(jid), l = this.local(localId), r = RECLAMOS[tipo];
    if (!j || !l || !r || l.dueno !== jid) return { ok: false, msg: 'Solo en tus locales' };
    if (l.reclamo && l.reclamo.hasta > this.t) return { ok: false, msg: 'Ya tiene un reclamo activo' };
    if (j.dinero < r.coste) return { ok: false, msg: `Necesitas ${r.coste} €` };
    j.dinero -= r.coste;
    l.reclamo = { tipo, hasta: this.t + r.duracion };
    this.aviso(`${r.emoji} ${r.nombre} en ${l.nombre}`);
    return { ok: true, msg: `${r.nombre} activo ${r.duracion} s` };
  }

  decisionPortero(jid, localId) {
    const e = this.evento;
    if (!e || e.tipo !== 'portero' || e.jugadorId !== jid || e.eleccion) return { ok: false, msg: 'No eres el portero' };
    if (!this.local(localId)) return { ok: false, msg: 'Local no válido' };
    this.resolverPortero(localId);
    return { ok: true, msg: 'La cola va para allá' };
  }

  // ------------------------------------------------------------ eventos
  lanzarPortero() {
    const conectados = [...this.jugadores.values()].filter((j) => j.conectado);
    if (!conectados.length) return;
    const j = conectados[Math.floor(Math.random() * conectados.length)];
    this.evento = { tipo: 'portero', jugadorId: j.id, nombre: j.nombre, hasta: this.t + CONFIG.PORTERO_S, eleccion: null };
    this.aviso(`🚪 ¡${j.nombre} es el PORTERO! Convencedle en voz alta`);
  }

  resolverPortero(localId) {
    const e = this.evento;
    const l = this.local(localId);
    e.eleccion = localId;
    e.hasta = this.t + 4; // se ve el resultado 4 s
    // Las personas más cercanas a la puerta forman la cola y van todas a ese local
    const cola = [...this.personas].sort(() => Math.random() - 0.5).slice(0, CONFIG.PORTERO_COLA);
    for (const p of cola) { p.destino = l; p.dentroHasta = 0; }
    this.aviso(`🚪 ${e.nombre} manda la cola de ${CONFIG.PORTERO_COLA} personas a ${l.nombre}`);
  }

  // ----------------------------------------------------------- personas
  atraccion(l) {
    let a = TIPOS[l.tipo].atractivo * multiplicador(l.tipo, this.horaDecimal);
    if (l.reclamo && l.reclamo.hasta > this.t) a *= RECLAMOS[l.reclamo.tipo].atraccion;
    return a;
  }

  elegirDestino(p) {
    let total = 0;
    const pesos = this.locales.map((l) => {
      const d = Math.hypot(l.x - p.x, l.y - p.y);
      const w = this.atraccion(l) / (1 + d / 350);
      total += w;
      return w;
    });
    let r = Math.random() * total;
    for (let i = 0; i < pesos.length; i++) {
      r -= pesos[i];
      if (r <= 0) { p.destino = this.locales[i]; break; }
    }
    if (!p.destino) p.destino = this.locales[0];
    p.dentroHasta = 0;
  }

  // ---------------------------------------------------------- un tick
  actualizar(dt) {
    if (this.fase !== 'jugando') return;
    this.t += dt;

    // Eventos Portero en momentos fijos de la noche
    if (this.eventosHechos < CONFIG.EVENTOS_EN.length && this.progreso >= CONFIG.EVENTOS_EN[this.eventosHechos] && !this.evento) {
      this.eventosHechos++;
      this.lanzarPortero();
    }
    if (this.evento && this.t >= this.evento.hasta) {
      if (!this.evento.eleccion) {
        // No decidió a tiempo → la cola va a un local al azar
        this.resolverPortero(this.locales[Math.floor(Math.random() * this.locales.length)].id);
        this.evento.nombre += ' (no se decidió)';
      } else {
        this.evento = null;
      }
    }

    // Mover personas
    for (const l of this.locales) l.dentro = 0;
    for (const p of this.personas) {
      const l = p.destino;
      const dx = l.x - p.x, dy = l.y - p.y, d = Math.hypot(dx, dy);
      if (p.dentroHasta > 0) {
        l.dentro++;
        if (this.t >= p.dentroHasta) this.elegirDestino(p);
      } else if (d < 14) {
        p.dentroHasta = this.t + azar(CONFIG.ESTANCIA_MIN, CONFIG.ESTANCIA_MAX);
        l.dentro++;
      } else {
        const v = Math.min(d, CONFIG.VELOCIDAD_PERSONA * dt);
        p.x += (dx / d) * v + azar(-0.6, 0.6);
        p.y += (dy / d) * v + azar(-0.6, 0.6);
      }
    }

    // Ingresos y mantenimiento
    const extra = this.enCierre ? 1.5 : 1;
    for (const l of this.locales) {
      if (!l.dueno) continue;
      const j = this.jugadores.get(l.dueno);
      if (!j) continue;
      const rec = l.reclamo && l.reclamo.hasta > this.t ? RECLAMOS[l.reclamo.tipo].ingresos : 1;
      const ingreso = l.dentro * CONFIG.INGRESO_POR_PERSONA * multiplicador(l.tipo, this.horaDecimal) * rec * extra * dt;
      const gasto = TIPOS[l.tipo].mantenimiento * dt;
      j.dinero += ingreso - gasto;
      l.ganado += ingreso;
      if (l.reclamo && l.reclamo.hasta <= this.t) l.reclamo = null;
    }

    // Si alguien entra en números rojos, el banco le vende su local más barato
    for (const j of this.jugadores.values()) {
      if (j.dinero >= 0) continue;
      const suyos = this.locales.filter((l) => l.dueno === j.id).sort((a, b) => a.precio - b.precio);
      if (suyos.length) {
        this.vender(j.id, suyos[0].id);
        this.aviso(`🏦 El banco embarga ${suyos[0].nombre} a ${j.nombre}`);
      }
    }

    if (this.t >= this.duracionS) this.fase = 'fin';
  }

  // -------------------------------------------------------- utilidades
  local(id) { return this.locales.find((l) => l.id === id); }

  aviso(texto) { this.avisos.push(texto); }
  sacarAvisos() { const a = this.avisos; this.avisos = []; return a; }

  ranking() {
    return [...this.jugadores.values()]
      .map((j) => ({ id: j.id, nombre: j.nombre, color: j.color, dinero: Math.round(j.dinero), patrimonio: this.patrimonio(j), conectado: j.conectado,
        locales: this.locales.filter((l) => l.dueno === j.id).length }))
      .sort((a, b) => b.patrimonio - a.patrimonio);
  }

  // Paquete compacto que se envía 10 veces por segundo
  estado() {
    const pts = [];
    for (const p of this.personas) {
      if (p.dentroHasta > 0) {
        // dentro: se dibujan agrupados alrededor del local
        pts.push(Math.round(p.destino.x), Math.round(p.destino.y), 1);
      } else {
        pts.push(Math.round(p.x), Math.round(p.y), 0);
      }
    }
    return {
      fase: this.fase,
      hora: this.horaTexto,
      h: Math.round(this.horaDecimal * 100) / 100,
      progreso: Math.round(this.progreso * 1000) / 1000,
      restanteS: Math.max(0, Math.round(this.duracionS - this.t)),
      cierre: this.enCierre,
      locales: this.locales.map((l) => ({
        id: l.id, dueno: l.dueno, precio: l.precio, dentro: l.dentro,
        mult: multiplicador(l.tipo, this.horaDecimal),
        reclamo: l.reclamo && l.reclamo.hasta > this.t ? { tipo: l.reclamo.tipo, quedan: Math.ceil(l.reclamo.hasta - this.t) } : null,
        protegido: l.dueno && this.t < l.protegidoHasta,
      })),
      personas: pts,
      jugadores: this.ranking(),
      evento: this.evento ? { tipo: this.evento.tipo, jugadorId: this.evento.jugadorId, nombre: this.evento.nombre,
        quedan: Math.max(0, Math.ceil(this.evento.hasta - this.t)), eleccion: this.evento.eleccion } : null,
    };
  }

  resumenFinal() {
    const ranking = this.ranking();
    return {
      ranking,
      ganador: ranking[0] || null,
      ultimo: ranking.length > 1 ? ranking[ranking.length - 1] : null,
      mejorLocal: [...this.locales].sort((a, b) => b.ganado - a.ganado)[0],
    };
  }
}

module.exports = { Partida, CONFIG, TIPOS, RECLAMOS, LOCALES };
