'use strict';
// Prueba rápida: node pruebas/prueba.js
// 1) Partida sin red con dados trucados.  2) Servidor real + 3 clientes socket.io (TV + 2 móviles).

const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const { Partida, tablero, cartas } = require('../game');

const R = tablero.reglas;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (t) => console.log('  ✔', t);

// ---------------------------------------------------------------- 1) Partida sin red
async function pruebaPartida() {
  console.log('1) Partida sin red');
  const eventos = [];
  let tiradas = [];
  const p = new Partida('TEST', 5, {
    emitir: (ev, d) => eventos.push([ev, d]),
    dado: () => tiradas.shift(),
    msPaso: 0, msExtra: 0, msAutoFin: 40,
  });
  assert.equal(p.empezar().ok, false);
  const a = p.unirse('Ian').jugador;
  const b = p.unirse('Joan').jugador;
  assert.notEqual(a.color, b.color);
  assert.equal(p.unirse('Ian', a.id).reconectado, true);
  assert.equal(p.empezar().ok, true);
  ok('lobby, unirse, reconectar y empezar');

  assert.equal(p.tirar(b.id).ok, false);
  tiradas = [4, 6];
  assert.equal(p.tirar(a.id).ok, true);
  assert.equal(p.estadoPublico().turno.fase, 'animando');
  await esperar(5);
  assert.equal(a.posicion, 10);
  assert.equal(p.estadoPublico().turno.fase, 'decidir');
  assert.equal(p.estadoPublico().turno.autoFinEn, 1);
  p.pasar(a.id);
  assert.equal(p.turno.jugadorId, b.id);
  await esperar(60); // el fin automático pendiente no debe saltarse a Joan
  assert.equal(p.turno.jugadorId, b.id);
  assert.equal(p.turno.fase, 'tirar');
  assert.equal(p.estadoPublico().turno.autoFinEn, null);
  ok('no puedes tirar fuera de turno; mover 4+6; pasar → turno de Joan (sin doble salto)');

  tiradas = [2, 2];
  p.tirar(b.id);
  await esperar(5);
  p.pasar(b.id);
  assert.equal(p.turno.jugadorId, b.id);
  assert.equal(p.turno.fase, 'tirar');
  ok('dobles → vuelve a tirar');

  b.posicion = 37;
  tiradas = [1, 2];
  const dinero = b.dinero;
  p.tirar(b.id);
  await esperar(5);
  assert.equal(b.posicion, 0);
  assert.equal(b.dinero, dinero + tablero.casillas[0].cobro);
  assert.ok(eventos.some(([ev, d]) => ev === 'pago' && d.a === b.id && d.de === null));
  ok('pasar por la Salida cobra ' + tablero.casillas[0].cobro + ' €');

  await esperar(60); // nada que decidir → fin automático
  assert.equal(p.turno.jugadorId, a.id);
  ok('decidir sin nada que hacer → el turno pasa solo');

  const e = p.estadoPublico();
  for (const k of ['fase', 'restanteS', 'turno', 'jugadores', 'propiedades']) assert.ok(k in e, k);
  for (const k of ['jugadorId', 'fase', 'quedan', 'puedeComprar', 'autoFinEn']) assert.ok(k in e.turno, k);
  for (const k of ['id', 'nombre', 'color', 'ficha', 'dinero', 'posicion', 'enCarcel', 'powerbank',
    'arruinado', 'conectado', 'patrimonio']) assert.ok(k in e.jugadores[0], k);
  assert.equal(e.jugadores[0].dinero, R.dinero_inicial);
  ok('estado tiene la forma del contrato');
  p.destruir();
}

// ---------------------------------------------------------------- 1b) Reglas F2 sin red
async function pruebaF2() {
  console.log('1b) Reglas F2: comprar, alquileres, impuestos, Sin batería');
  const C = tablero.casillas;
  const eventos = [];
  const tiradas = [];
  const p = new Partida('F2', 30, {
    emitir: (ev, d) => eventos.push([ev, d]),
    dado: () => tiradas.shift(),
    msPaso: 0, msExtra: 0, msAutoFin: 60,
  });
  const a = p.unirse('Ian').jugador;
  const b = p.unirse('Joan').jugador;
  p.empezar();
  const tirada = async (j, d1, d2) => {
    tiradas.push(d1, d2);
    const r = p.tirar(j.id);
    assert.ok(r.ok, r.msg);
    await esperar(5);
    return r;
  };
  const ini = R.dinero_inicial;

  // Comprar
  await tirada(a, 1, 2); // 0 → 3 Pizza Gràcia
  let e = p.estadoPublico();
  assert.equal(e.turno.puedeComprar, true);
  assert.equal(e.turno.autoFinEn, null);
  assert.equal(p.comprar(b.id).ok, false);
  assert.equal(p.comprar(a.id).ok, true);
  assert.equal(a.dinero, ini - C[3].precio);
  assert.equal(p.propiedades[3].dueno, a.id);
  assert.ok(eventos.some(([ev, d]) => ev === 'compra' && d.casilla === 3 && d.jugadorId === a.id));
  e = p.estadoPublico();
  assert.equal(e.turno.puedeComprar, false);
  assert.equal(e.turno.fase, 'decidir');
  assert.equal(e.turno.autoFinEn, 1);
  assert.equal(p.comprar(a.id).ok, false);
  p.pasar(a.id);
  ok('comprar: descuenta precio, emite compra, sigue en decidir con fin automático');

  // Alquiler simple
  await tirada(b, 1, 2); // 0 → 3, de Ian
  assert.equal(b.dinero, ini - C[3].alquiler);
  assert.equal(a.dinero, ini - C[3].precio + C[3].alquiler);
  assert.ok(eventos.some(([ev, d]) => ev === 'pago' && d.de === b.id && d.a === a.id && d.importe === C[3].alquiler));
  assert.equal(p.estadoPublico().turno.puedeComprar, false);
  p.pasar(b.id);
  ok('alquiler simple pagado al dueño');

  // Cálculos de alquiler
  p.propiedades[1] = { dueno: a.id, nivel: 0 };
  assert.equal(p.alquiler(3), C[3].alquiler * R.grupo_completo_x);
  assert.equal(p.hayReformaPosible(a), true);
  p.propiedades[3].nivel = 2;
  assert.equal(p.alquiler(3), C[3].alquiler * R.reformas[1].x);
  p.propiedades[3].nivel = 0;
  p.propiedades[5] = { dueno: a.id, nivel: 0 };
  assert.equal(p.alquiler(5), R.alquiler_transporte[0]);
  p.propiedades[15] = { dueno: a.id, nivel: 0 };
  p.propiedades[25] = { dueno: a.id, nivel: 0 };
  assert.equal(p.alquiler(5), R.alquiler_transporte[2]);
  p.propiedades[12] = { dueno: a.id, nivel: 0 };
  p.turno.ultimaTirada = 7;
  assert.equal(p.alquiler(12), 7 * R.multiplicador_servicio[0]);
  p.propiedades[28] = { dueno: a.id, nivel: 0 };
  assert.equal(p.alquiler(12), 7 * R.multiplicador_servicio[1]);
  ok('alquileres: grupo completo ×2, reformas, transporte 1-4, servicio dados×4/×10');

  // Servicio de verdad: Joan cae en VTC (28) con un 5
  p.empezarTurno(b);
  b.posicion = 23;
  let d0 = b.dinero;
  await tirada(b, 1, 4);
  assert.equal(b.posicion, 28);
  assert.equal(b.dinero, d0 - 5 * R.multiplicador_servicio[1]);
  ok('cae en servicio: paga dados × multiplicador');

  // Impuesto
  p.empezarTurno(b);
  b.posicion = 0;
  d0 = b.dinero;
  await tirada(b, 1, 3); // → 4 Entrada VIP
  assert.equal(b.dinero, d0 - C[4].importe);
  ok(`impuesto ${C[4].nombre}: −${C[4].importe} €`);

  // ¡Se te muere el móvil! → Sin batería, sin cobrar la Salida, y el turno acaba solo
  p.empezarTurno(b);
  b.posicion = 27;
  d0 = b.dinero;
  await tirada(b, 1, 2); // → 30
  assert.equal(b.posicion, 10);
  assert.equal(b.enCarcel, true);
  assert.equal(b.dinero, d0);
  assert.equal(p.estadoPublico().jugadores[1].enCarcel, true);
  await esperar(90);
  assert.equal(p.turno.jugadorId, a.id);
  ok('casilla 30 → Sin batería y el turno pasa');

  // En Sin batería: falla los dobles
  p.empezarTurno(b);
  assert.equal(p.turno.fase, 'carcel');
  assert.equal(p.pasar(b.id).ok, false);
  await tirada(b, 1, 2);
  assert.equal(b.posicion, 10);
  assert.equal(b.turnosCarcel, 1);
  assert.equal(p.turno.jugadorId, a.id);
  ok('Sin batería: sin dobles se queda y pasa el turno');

  // Pagar 50 €
  p.empezarTurno(b);
  d0 = b.dinero;
  assert.equal(p.usarPowerbank(b.id).ok, false);
  assert.equal(p.pagarSalida(b.id).ok, true);
  assert.equal(b.dinero, d0 - C[10].multa);
  assert.equal(b.enCarcel, false);
  assert.equal(p.turno.fase, 'tirar');
  ok('pagar_salida: −50 € y a tirar');

  // Powerbank
  p.enviarACarcel(b);
  b.powerbank = true;
  p.empezarTurno(b);
  assert.equal(p.usarPowerbank(b.id).ok, true);
  assert.equal(b.powerbank, false);
  assert.equal(b.enCarcel, false);
  assert.equal(p.turno.fase, 'tirar');
  ok('usar_powerbank: sale gratis');

  // Sale con dobles: se mueve y no vuelve a tirar
  p.enviarACarcel(b);
  p.empezarTurno(b);
  await tirada(b, 3, 3); // 10 → 16
  assert.equal(b.enCarcel, false);
  assert.equal(b.posicion, 16);
  p.pasar(b.id);
  assert.equal(p.turno.jugadorId, a.id);
  ok('sale con dobles, avanza y no repite tirada');

  // Tercer turno: paga 50 € obligatoriamente y avanza
  p.enviarACarcel(b);
  b.turnosCarcel = 2;
  p.empezarTurno(b);
  d0 = b.dinero;
  await tirada(b, 1, 2); // 10 → 13 Paradiso (libre)
  assert.equal(b.enCarcel, false);
  assert.equal(b.posicion, 13);
  assert.equal(b.dinero, d0 - C[10].multa);
  p.pasar(b.id);
  ok('tercer turno sin dobles: paga 50 € y avanza');

  // 3 dobles seguidos → Sin batería
  p.empezarTurno(a);
  a.posicion = 1;
  await tirada(a, 1, 1); // → 3 (suyo)
  p.pasar(a.id);
  assert.equal(p.turno.fase, 'tirar');
  await tirada(a, 3, 3); // → 9
  p.pasar(a.id);
  assert.equal(p.turno.jugadorId, a.id);
  await tirada(a, 2, 2);
  assert.equal(a.posicion, 10);
  assert.equal(a.enCarcel, true);
  p.pasar(a.id);
  assert.equal(p.turno.jugadorId, b.id);
  ok('3 dobles seguidos → Sin batería sin moverse');

  // Sin dinero no puede comprar
  p.empezarTurno(b);
  b.posicion = 36;
  b.dinero = 100;
  await tirada(b, 1, 2); // → 39 Eclipse (400 €)
  assert.equal(p.estadoPublico().turno.puedeComprar, false);
  assert.equal(p.comprar(b.id).ok, false);
  ok('sin dinero suficiente no puede comprar');

  // Desconectado en Sin batería: el turno automático intenta dobles
  p.enviarACarcel(b);
  p.empezarTurno(b);
  tiradas.push(2, 5);
  p.autoJugar();
  await esperar(5);
  assert.equal(b.turnosCarcel, 1);
  ok('turno automático en Sin batería intenta dobles');
  p.destruir();

  // Bancarrota: 3 jugadores, Joan no puede pagar el alquiler
  const ev3 = [];
  const t3 = [];
  const q = new Partida('BANC', 30, { emitir: (ev, d) => ev3.push([ev, d]), dado: () => t3.shift(), msPaso: 0, msExtra: 0, msAutoFin: 30 });
  const [x, y, z] = ['Ian', 'Joan', 'Pau'].map((n) => q.unirse(n).jugador);
  q.empezar();
  q.propiedades[39] = { dueno: x.id, nivel: 0 };
  q.propiedades[37] = { dueno: y.id, nivel: 0 };
  q.empezarTurno(y);
  y.posicion = 36;
  y.dinero = 10;
  const dx = x.dinero;
  t3.push(1, 2);
  q.tirar(y.id);
  await esperar(5); // → 39 Eclipse, alquiler 50
  assert.equal(y.arruinado, true);
  assert.equal(y.dinero, 0);
  assert.equal(x.dinero, dx + 10);
  assert.equal(q.propiedades[37], undefined);
  assert.equal(q.fase, 'jugando');
  await esperar(50);
  assert.equal(q.turno.jugadorId, z.id);
  q.pasar(z.id);
  q.empezarTurno(x);
  q.terminarAccion();
  assert.equal(q.turno.jugadorId, z.id, 'se salta al arruinado');
  ok('bancarrota: dinero 0, locales al banco, se salta su turno');

  // Solo queda 1 → fin
  q.empezarTurno(z);
  z.posicion = 36;
  z.dinero = 5;
  t3.push(1, 2);
  q.tirar(z.id);
  await esperar(5);
  assert.equal(q.fase, 'fin');
  const fin = ev3.find(([ev]) => ev === 'fin')[1];
  assert.equal(fin.ganador.id, x.id);
  assert.equal(fin.ranking.length, 3);
  assert.ok(fin.ranking[0].patrimonio >= fin.ranking[1].patrimonio);
  assert.equal(q.estadoPublico().fase, 'fin');
  assert.equal(q.tirar(x.id).ok, false);
  ok('solo queda 1 sin arruinarse → fin con ranking');
  q.destruir();

  // Tiempo límite
  let reloj = 1000000;
  const ev4 = [];
  const w = new Partida('TIEM', 5, { emitir: (ev, d) => ev4.push([ev, d]), ahora: () => reloj });
  const w1 = w.unirse('Ian').jugador;
  const w2 = w.unirse('Joan').jugador;
  w.empezar();
  w2.dinero += 300;
  reloj += 4 * 60 * 1000;
  w.tick();
  assert.equal(w.fase, 'jugando');
  assert.equal(w.estadoPublico().restanteS, 60);
  reloj += 60 * 1000;
  w.tick();
  assert.equal(w.fase, 'fin');
  assert.equal(w.estadoPublico().restanteS, 0);
  const fw = ev4.find(([ev]) => ev === 'fin')[1];
  assert.equal(fw.ganador.id, w2.id);
  assert.equal(fw.ultimo.id, w1.id);
  ok('restanteS llega a 0 → fin con ganador por patrimonio');
  w.destruir();

  // Cartas
  const ev5 = [];
  const t5 = [];
  const k = new Partida('CART', 30, { emitir: (ev, d) => ev5.push([ev, d]), dado: () => t5.shift(), msPaso: 0, msExtra: 0, msAutoFin: 30 });
  const k1 = k.unirse('Ian').jugador;
  const k2 = k.unirse('Joan').jugador;
  k.empezar();
  const carta = async (j, desde, mazo, accion, extra = {}) => {
    k.mazos[mazo].unshift(cartas[mazo].find((c) => c.accion === accion && Object.entries(extra).every(([a, b]) => c[a] === b)));
    k.empezarTurno(j);
    j.posicion = desde;
    const casilla = tablero.casillas.findIndex((c, i) => i > desde && c.tipo === 'carta' && c.mazo === mazo);
    const dd = casilla - desde;
    t5.push(1, dd - 1);
    k.tirar(j.id);
    await esperar(5);
  };
  let din = k1.dinero;
  await carta(k1, 0, 'whatsapp', 'dinero', { importe: 50 }); // → 2
  assert.equal(k1.dinero, din + 50);
  assert.ok(ev5.some(([ev, d]) => ev === 'carta' && d.mazo === 'whatsapp'));
  din = k1.dinero;
  const din2 = k2.dinero;
  await carta(k1, 0, 'whatsapp', 'cobrar_a_todos');
  assert.equal(k1.dinero, din + 20);
  assert.equal(k2.dinero, din2 - 20);
  await carta(k1, 0, 'planb', 'ir_a', { casilla: 31 }); // 7 → Sutton
  assert.equal(k1.posicion, 31);
  assert.equal(k.estadoPublico().turno.puedeComprar, true);
  din = k1.dinero;
  await carta(k1, 30 - 30 + 20, 'planb', 'ir_a', { casilla: 0 }); // 22 → Salida
  assert.equal(k1.posicion, 0);
  assert.equal(k1.dinero, din + tablero.casillas[0].cobro);
  await carta(k1, 30, 'planb', 'transporte_cercano'); // 36 → 5 (pasa Salida)
  assert.equal(k1.posicion, 5);
  await carta(k1, 0, 'planb', 'mover'); // 7 → 4 impuesto
  assert.equal(k1.posicion, 4);
  await carta(k1, 0, 'planb', 'carcel');
  assert.equal(k1.enCarcel, true);
  k1.enCarcel = false;
  await carta(k1, 0, 'planb', 'salir_carcel');
  assert.equal(k1.powerbank, true);
  ok('cartas: dinero, cobrar a todos, ir a, Salida, transporte cercano, retroceder, cárcel, powerbank');
  k.destruir();
}

// ---------------------------------------------------------------- 2) Servidor + sockets
function cliente(url) {
  const s = io(url, { transports: ['websocket'], forceNew: true });
  s.ultimo = {};
  s.onAny((ev, d) => { s.ultimo[ev] = d; });
  return s;
}
function una(s, ev, ms = 8000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout esperando ' + ev)), ms);
    s.once(ev, (d) => { clearTimeout(t); res(d); });
  });
}

async function pruebaServidor() {
  console.log('2) Servidor + sockets');
  const PORT = 3999;
  const url = `http://localhost:${PORT}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise((res) => srv.stdout.on('data', (b) => { if (String(b).includes('escuchando')) res(); }));

    const salud = await (await fetch(url + '/salud')).json();
    assert.equal(salud.ok, true);
    const t = await (await fetch(url + '/tablero.json')).json();
    assert.equal(t.casillas.length, 40);
    ok('/salud y /tablero.json');

    const tv = cliente(url);
    tv.emit('crear_sala', { minutos: 15, origen: 'http://ejemplo.com' });
    const sala = await una(tv, 'sala');
    assert.match(sala.codigo, /^[A-Z]{4}$/);
    assert.equal(sala.url, `http://ejemplo.com/?sala=${sala.codigo}`);
    assert.ok(sala.qr.startsWith('data:image/png;base64,'));
    ok(`sala ${sala.codigo} con QR → ${sala.url}`);

    const m1 = cliente(url);
    const m2 = cliente(url);
    m1.emit('unirse', { codigo: sala.codigo.toLowerCase(), nombre: 'Ian' });
    const u1 = await una(m1, 'unido');
    m2.emit('unirse', { codigo: sala.codigo, nombre: 'Joan' });
    const u2 = await una(m2, 'unido');
    assert.notEqual(u1.jugadorId, u2.jugadorId);
    const m3 = cliente(url);
    m3.emit('unirse', { codigo: 'ZZZZ', nombre: 'X' });
    await una(m3, 'error_juego');
    m3.close();
    ok('2 jugadores unidos; código erróneo → error_juego');

    tv.emit('empezar');
    await una(tv, 'sala');
    const moviles = { [u1.jugadorId]: m1, [u2.jugadorId]: m2 };
    const otro = (id) => (id === u1.jugadorId ? m2 : m1);

    // Tirar fuera de turno
    const e0 = tv.ultimo.estado;
    assert.equal(e0.fase, 'jugando');
    otro(e0.turno.jugadorId).emit('tirar');
    assert.equal((await una(otro(e0.turno.jugadorId), 'resultado')).ok, false);
    ok('tirar fuera de turno → resultado ok:false');

    // Jugar 8 tiradas: compra si puede, pasa o deja que el turno acabe solo
    let autoProbado = false;
    let compras = 0;
    for (let i = 0; i < 8; i++) {
      const e = tv.ultimo.estado;
      assert.ok(['tirar', 'carcel'].includes(e.turno.fase), 'fase ' + e.turno.fase);
      const m = moviles[e.turno.jugadorId];
      const t0 = Date.now();
      m.emit('tirar');
      const d = await una(tv, 'dados');
      const pasos = d.hasta === d.desde ? 0 : (d.hasta - d.desde + 40) % 40;
      // esperar a que el servidor aplique la casilla (pasos × 150 + 1200 ms)
      while (tv.ultimo.estado.turno.fase !== 'animando') await esperar(10); // llega justo después de dados
      while (tv.ultimo.estado.turno.fase === 'animando') await esperar(30);
      const espera = Date.now() - t0;
      const minimo = pasos * 150 + 1200;
      assert.ok(espera >= minimo - 100, `espera ${espera} < ${minimo}`);
      const yo = tv.ultimo.estado.jugadores.find((j) => j.id === d.jugadorId);
      let como;
      if (tv.ultimo.estado.turno.fase !== 'decidir') {
        como = `sigue en Sin batería → turno de otro`;
      } else {
        if (!yo.enCarcel) assert.equal(yo.posicion, d.hasta);
        let compro = false;
        if (tv.ultimo.estado.turno.puedeComprar) {
          assert.equal(tv.ultimo.estado.turno.autoFinEn, null);
          m.emit('comprar');
          const [r, c] = await Promise.all([una(m, 'resultado'), una(tv, 'compra')]);
          assert.ok(r.ok, r.msg);
          assert.equal(c.casilla, d.hasta);
          await esperar(30);
          assert.equal(tv.ultimo.estado.propiedades[d.hasta].dueno, d.jugadorId);
          compras++;
          compro = true;
        }
        const autoFinEn = tv.ultimo.estado.turno.autoFinEn;
        if (autoFinEn !== null && !autoProbado) {
          // no pulsamos nada: el turno debe acabar solo a los 2 s
          assert.ok(autoFinEn <= 2, 'autoFinEn ' + autoFinEn);
          const t1 = Date.now();
          while (tv.ultimo.estado.turno.fase === 'decidir') await esperar(50);
          const ms = Date.now() - t1;
          assert.ok(ms >= 1800 && ms < 2600, 'autofin ' + ms);
          autoProbado = true;
          como = `auto en ${ms} ms`;
        } else {
          m.emit('pasar');
          assert.ok((await una(m, 'resultado')).ok);
          await esperar(50);
          como = 'pasar';
        }
        if (compro) como = 'compra + ' + como;
      }
      const dinero = tv.ultimo.estado.jugadores.find((j) => j.id === d.jugadorId).dinero;
      console.log(`     tirada ${i + 1}: ${d.d1}+${d.d2}${d.dobles ? ' (dobles)' : ''} ${d.desde}→${d.hasta} · ${dinero} € · ${como}`);
    }
    assert.ok(autoProbado, 'no se ha probado el fin automático');
    ok(`8 tiradas: animación respetada, ${compras} compras por socket y fin automático a los 2 s`);

    // Reconexión: el jugador del turno se desconecta → juega solo → vuelve
    const idTurno = tv.ultimo.estado.turno.jugadorId;
    const mDesc = moviles[idTurno];
    mDesc.close();
    const dAuto = await una(tv, 'dados', 6000);
    assert.equal(dAuto.jugadorId, idTurno);
    assert.equal(tv.ultimo.estado.jugadores.find((j) => j.id === idTurno).conectado, false);
    ok('desconectado → su turno se tira solo');

    const mVuelve = cliente(url);
    mVuelve.emit('unirse', { codigo: sala.codigo, nombre: 'otro nombre', jugadorId: idTurno });
    const uv = await una(mVuelve, 'unido');
    assert.equal(uv.jugadorId, idTurno);
    await esperar(1100);
    assert.equal(tv.ultimo.estado.jugadores.find((j) => j.id === idTurno).conectado, true);
    assert.equal(tv.ultimo.estado.jugadores.length, 2);
    ok('reconexión por jugadorId recupera el mismo jugador');

    // La TV recarga y recupera la sala
    const tv2 = cliente(url);
    tv2.emit('recuperar_sala', { codigo: sala.codigo, origen: 'http://ejemplo.com' });
    assert.equal((await una(tv2, 'sala')).fase, 'jugando');
    ok('recuperar_sala');

    for (const s of [tv, tv2, m1, m2, mVuelve]) s.close();
  } finally {
    srv.kill();
  }
}

(async () => {
  await pruebaPartida();
  await pruebaF2();
  await pruebaServidor();
  console.log('\n✅ Todo OK');
  process.exit(0);
})().catch((e) => {
  console.error('\n❌', e);
  process.exit(1);
});
