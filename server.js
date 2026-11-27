// =====================================================================
//  server.js — Salas (una por pantalla/TV), conexión de móviles por QR
//  y bucle de juego a 10 Hz. El servidor es el árbitro.
// =====================================================================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Partida, TIPOS, RECLAMOS, LOCALES } = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));
app.get('/tv', (_req, res) => res.sendFile(__dirname + '/public/tv.html'));
app.get('/salud', (_req, res) => res.send('ok'));

const salas = new Map(); // codigo → { codigo, tv: socketId, partida }
const TICK_MS = 100;

function nuevoCodigo() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => letras[Math.floor(Math.random() * letras.length)]).join(''); } while (salas.has(c));
  return c;
}

const limpiar = (s, n = 14) => String(s ?? '').replace(/[<>]/g, '').trim().slice(0, n);

io.on('connection', (socket) => {
  // Datos estáticos (locales, tipos, reclamos) para TV y móviles
  socket.emit('catalogo', { locales: LOCALES, tipos: TIPOS, reclamos: RECLAMOS });

  // ---------------------------------------------------------- TV
  socket.on('crear_sala', async ({ minutos, origen } = {}) => {
    const codigo = nuevoCodigo();
    const m = Math.min(120, Math.max(1, Number(minutos) || 5));
    const partida = new Partida(m);
    salas.set(codigo, { codigo, tv: socket.id, partida });
    socket.join(codigo);
    socket.data.sala = codigo;
    socket.data.esTv = true;
    const url = `${String(origen || '').replace(/\/$/, '')}/?sala=${codigo}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: '#0b0620', light: '#ffffff' } });
    socket.emit('sala', { codigo, url, qr, minutos: m });
  });

  socket.on('empezar', () => {
    const s = salas.get(socket.data.sala);
    if (!s || !socket.data.esTv || s.partida.fase !== 'lobby') return;
    s.partida.fase = 'jugando';
    io.to(s.codigo).emit('empieza');
  });

  // ------------------------------------------------------- móvil
  socket.on('unirse', ({ codigo, nombre, jugadorId } = {}) => {
    codigo = limpiar(codigo, 4).toUpperCase();
    const s = salas.get(codigo);
    if (!s) return socket.emit('error_juego', { msg: 'No existe esa sala. Revisa el código de la pantalla.' });
    if (s.partida.fase === 'fin') return socket.emit('error_juego', { msg: 'Esa partida ya ha terminado.' });
    const id = limpiar(jugadorId, 40) || socket.id;
    const j = s.partida.unir(id, limpiar(nombre) || 'Anónimo');
    if (!j) return socket.emit('error_juego', { msg: 'La sala está llena.' });
    socket.join(codigo);
    socket.data.sala = codigo;
    socket.data.jugadorId = id;
    socket.emit('unido', { codigo, jugadorId: id, color: j.color, fase: s.partida.fase });
  });

  const accion = (nombre, fn) => socket.on(nombre, (d = {}) => {
    const s = salas.get(socket.data.sala);
    if (!s || !socket.data.jugadorId) return;
    const r = fn(s.partida, socket.data.jugadorId, d);
    socket.emit('resultado', r);
  });
  accion('comprar', (p, jid, d) => p.comprar(jid, d.localId));
  accion('vender', (p, jid, d) => p.vender(jid, d.localId));
  accion('reclamo', (p, jid, d) => p.reclamo(jid, d.localId, d.tipo));
  accion('decision_portero', (p, jid, d) => p.decisionPortero(jid, d.localId));

  socket.on('disconnect', () => {
    const s = salas.get(socket.data.sala);
    if (!s) return;
    if (socket.data.jugadorId) s.partida.desconectar(socket.data.jugadorId);
    // Si se cierra la TV, la sala se borra a los 10 minutos (por si recarga)
    if (socket.data.esTv) setTimeout(() => {
      const actual = salas.get(s.codigo);
      if (actual && actual.tv === socket.id) salas.delete(s.codigo);
    }, 10 * 60 * 1000);
  });

  // La TV puede recuperar su sala si recarga la página
  socket.on('recuperar_sala', async ({ codigo, origen } = {}) => {
    const s = salas.get(limpiar(codigo, 4).toUpperCase());
    if (!s) return socket.emit('sala_perdida');
    s.tv = socket.id;
    socket.join(s.codigo);
    socket.data.sala = s.codigo;
    socket.data.esTv = true;
    const url = `${String(origen || '').replace(/\/$/, '')}/?sala=${s.codigo}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: '#0b0620', light: '#ffffff' } });
    socket.emit('sala', { codigo: s.codigo, url, qr, minutos: s.partida.duracionS / 60, fase: s.partida.fase });
  });
});

// ------------------------------------------------------- bucle de juego
setInterval(() => {
  for (const s of salas.values()) {
    const p = s.partida;
    const antes = p.fase;
    p.actualizar(TICK_MS / 1000);
    for (const texto of p.sacarAvisos()) io.to(s.codigo).emit('aviso', texto);
    io.to(s.codigo).emit('estado', p.estado());
    if (antes === 'jugando' && p.fase === 'fin') io.to(s.codigo).emit('fin', p.resumenFinal());
  }
}, TICK_MS);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Antes del Taxi en http://localhost:${PORT}  (TV: /tv)`));
