'use strict';
// Prueba rápida: node pruebas/prueba.js
// 1) Partida sin red con dados trucados.  2) Servidor real + 3 clientes socket.io (TV + 2 móviles).

const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const { Partida, tablero } = require('../game');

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
  tiradas = [3, 4];
  assert.equal(p.tirar(a.id).ok, true);
  assert.equal(p.estadoPublico().turno.fase, 'animando');
  await esperar(5);
  assert.equal(a.posicion, 7);
  assert.equal(p.estadoPublico().turno.fase, 'decidir');
  assert.equal(p.estadoPublico().turno.autoFinEn, 1);
  p.pasar(a.id);
  assert.equal(p.turno.jugadorId, b.id);
  await esperar(60); // el fin automático pendiente no debe saltarse a Joan
  assert.equal(p.turno.jugadorId, b.id);
  assert.equal(p.turno.fase, 'tirar');
  assert.equal(p.estadoPublico().turno.autoFinEn, null);
  ok('no puedes tirar fuera de turno; mover 3+4; pasar → turno de Joan (sin doble salto)');

  tiradas = [2, 2];
  p.tirar(b.id);
  await esperar(5);
  p.pasar(b.id);
  assert.equal(p.turno.jugadorId, b.id);
  assert.equal(p.turno.fase, 'tirar');
  ok('dobles → vuelve a tirar');

  b.posicion = 38;
  tiradas = [1, 3];
  const dinero = b.dinero;
  p.tirar(b.id);
  await esperar(5);
  assert.equal(b.posicion, 2);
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

    // Jugar 4 tiradas
    for (let i = 0; i < 4; i++) {
      const e = tv.ultimo.estado;
      assert.equal(e.turno.fase, 'tirar');
      const m = moviles[e.turno.jugadorId];
      const t0 = Date.now();
      m.emit('tirar');
      const d = await una(tv, 'dados');
      assert.equal((d.desde + d.d1 + d.d2) % 40, d.hasta);
      // esperar a que el servidor aplique la casilla (pasos × 150 + 1200 ms)
      while (tv.ultimo.estado.turno.fase !== 'decidir') await esperar(50);
      const espera = Date.now() - t0;
      const minimo = (d.d1 + d.d2) * 150 + 1200;
      assert.ok(espera >= minimo - 100, `espera ${espera} < ${minimo}`);
      const yo = tv.ultimo.estado.jugadores.find((j) => j.id === d.jugadorId);
      assert.equal(yo.posicion, d.hasta);
      const autoFinEn = tv.ultimo.estado.turno.autoFinEn;
      let como = 'pasar';
      if (autoFinEn !== null && i === 3) {
        // última tirada: no pulsamos nada y el turno debe acabar solo a los 2 s
        assert.ok(autoFinEn <= 2, 'autoFinEn ' + autoFinEn);
        const t1 = Date.now();
        while (tv.ultimo.estado.turno.fase === 'decidir') await esperar(50);
        como = `auto en ${Date.now() - t1} ms`;
      } else {
        m.emit('pasar');
        await una(m, 'resultado');
        await esperar(50);
      }
      console.log(`     tirada ${i + 1}: ${d.d1}+${d.d2}${d.dobles ? ' (dobles)' : ''} ${d.desde}→${d.hasta} (${espera} ms, autoFinEn=${autoFinEn}, ${como})`);
    }
    ok('4 tiradas con animación respetada, turnos alternos y fin automático');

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
  await pruebaServidor();
  console.log('\n✅ Todo OK');
  process.exit(0);
})().catch((e) => {
  console.error('\n❌', e);
  process.exit(1);
});
