'use strict';
// node pruebas/prueba-tratos.js — tratos entre jugadores y reformas (sin red)
const assert = require('assert');
const { Partida } = require('../game');
const ok = (t) => console.log('  ✔', t);
let t0 = 1000;
const p = new Partida('TEST', 5, { msPaso: 0, msExtra: 0, ahora: () => t0 });
const a = p.unirse('Ian').jugador, b = p.unirse('Joan').jugador;
p.empezar();
// Ian tiene Bar Marsella (6) y Bar Calders (8); Joan tiene Dow Jones (9)
p.propiedades[6] = { dueno: a.id, nivel: 0 };
p.propiedades[8] = { dueno: a.id, nivel: 0 };
p.propiedades[9] = { dueno: b.id, nivel: 0 };

assert.equal(p.proponerTrato(a.id, { a: a.id }).ok, false); ok('no puedes tratar contigo');
assert.equal(p.proponerTrato(a.id, { a: b.id }).ok, false); ok('trato vacío rechazado');
assert.equal(p.proponerTrato(a.id, { a: b.id, pido: { casillas: [6] } }).ok, false); ok('no puedes pedir algo que no es suyo');
assert.equal(p.proponerTrato(a.id, { a: b.id, doy: { dinero: 99999 } }).ok, false); ok('no puedes dar dinero que no tienes');

// Ian ofrece 150 € por Dow Jones → completa el grupo celeste
assert.equal(p.proponerTrato(a.id, { a: b.id, doy: { dinero: 150 }, pido: { casillas: [9] } }).ok, true);
assert.equal(p.proponerTrato(a.id, { a: b.id, doy: { dinero: 1 } }).ok, false); ok('solo un trato pendiente por jugador');
assert.equal(p.estadoPublico().tratos.length, 1);
assert.equal(p.responderTrato(a.id === b.id ? '' : 'otro', { id: 1, acepta: true }).ok, false); ok('un tercero no puede responder');
const dA = a.dinero, dB = b.dinero;
assert.equal(p.responderTrato(b.id, { id: 1, acepta: true }).ok, true);
assert.equal(p.propiedades[9].dueno, a.id);
assert.equal(a.dinero, dA - 150); assert.equal(b.dinero, dB + 150);
assert.equal(p.estadoPublico().tratos.length, 0); ok('trato aceptado: local y dinero cambian de manos');

// Caducidad
p.proponerTrato(b.id, { a: a.id, doy: { dinero: 10 } });
t0 += 31000; p.tick();
assert.equal(p.estadoPublico().tratos.length, 0); ok('el trato caduca a los 30 s');

// Rechazo
p.proponerTrato(b.id, { a: a.id, doy: { dinero: 10 } });
assert.equal(p.responderTrato(a.id, { id: 3, acepta: false }).ok, true);
assert.equal(p.estadoPublico().tratos.length, 0); ok('trato rechazado');

// Reformas: Ian tiene todo el celeste. Le toca a Ian (primer jugador)
assert.equal(p.turno.jugadorId, a.id);
const antes = p.alquiler(6);
const r = p.reformar(a.id, 6);
assert.equal(r.ok, true, r.msg);
assert.equal(p.propiedades[6].nivel, 1);
assert.ok(p.alquiler(6) > antes); ok(`reforma Terraza: alquiler ${antes} → ${p.alquiler(6)}`);
assert.equal(p.reformar(b.id, 6).ok, false); ok('no puedes reformar fuera de tu turno');
p.propiedades[11] = { dueno: a.id, nivel: 0 };
assert.equal(p.reformar(a.id, 11).ok, false); ok('sin grupo completo no se reforma');
p.destruir();
console.log('Tratos y reformas: OK');
