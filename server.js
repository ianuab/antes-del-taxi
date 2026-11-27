'use strict';
// Servidor de "Antes del Taxi": Express + Socket.IO + salas con QR.
// La lógica del juego vive en game.js (clase Partida); aquí solo hay red.

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Partida, tablero } = require('./game');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // sin I ni O para no confundir
const SALA_VACIA_MS = 60 * 60 * 1000; // se borra una sala sin nadie conectado durante 1 h

const app = express();
const server = http.createServer(app);
const io = new Server(server);

/** codigo → { codigo, minutos, url, qr, partida, sockets: Map<jugadorId, socketId>, vaciaDesde } */
const salas = new Map();

// ---------- HTTP ----------
app.use(express.static(PUBLIC));
app.get('/tv', (req, res) => {
  const tv = path.join(PUBLIC, 'tv.html');
  if (fs.existsSync(tv)) return res.sendFile(tv);
  res.status(404).send('Todavía no hay tv.html. Mientras tanto usa <a href="/debug.html">/debug.html</a>');
});
app.get('/tablero.json', (req, res) => res.json(tablero));
app.get('/salud', (req, res) => res.json({ ok: true, salas: salas.size, uptimeS: Math.round(process.uptime()) }));

// ---------- utilidades ----------
function nuevoCodigo() {
  let codigo;
  do {
    codigo = Array.from({ length: 4 }, () => LETRAS[Math.floor(Math.random() * LETRAS.length)]).join('');
  } while (salas.has(codigo));
  return codigo;
}

function limpiarOrigen(origen, socket) {
  if (typeof origen === 'string' && /^https?:\/\/[^\s/]+$/.test(origen.replace(/\/$/, ''))) {
    return origen.replace(/\/$/, '');
  }
  const host = socket.handshake.headers.host || `localhost:${PORT}`;
  return `http://${host}`;
}

function datosSala(sala) {
  return { codigo: sala.codigo, url: sala.url, qr: sala.qr, minutos: sala.minutos, fase: sala.partida.fase };
}

function salaDe(socket) {
  return socket.data.codigo ? salas.get(socket.data.codigo) : null;
}

function cambiarDeSala(socket, codigo) {
  if (socket.data.codigo && socket.data.codigo !== codigo) socket.leave(socket.data.codigo);
  socket.join(codigo);
}

function entrarComoTv(socket, sala) {
  cambiarDeSala(socket, sala.codigo);
  socket.data = { rol: 'tv', codigo: sala.codigo };
  socket.emit('sala', datosSala(sala));
  socket.emit('estado', sala.partida.estadoPublico());
  if (sala.partida.resultado) socket.emit('fin', sala.partida.resultado);
}

// ---------- Socket.IO ----------
io.on('connection', (socket) => {
  socket.data = {};

  // --- TV ---
  socket.on('crear_sala', async (datos = {}) => {
    try {
      const minutos = Math.min(600, Math.max(1, Math.round(Number(datos.minutos) || 30)));
      const codigo = nuevoCodigo();
      const url = `${limpiarOrigen(datos.origen, socket)}/?sala=${codigo}`;
      const qr = await QRCode.toDataURL(url, { margin: 1, width: 400 });
      const partida = new Partida(codigo, minutos, { emitir: (ev, d) => io.to(codigo).emit(ev, d) });
      const sala = { codigo, minutos, url, qr, partida, sockets: new Map(), vaciaDesde: null };
      salas.set(codigo, sala);
      entrarComoTv(socket, sala);
      console.log(`[sala ${codigo}] creada (${minutos} min) → ${url}`);
    } catch (e) {
      console.error('crear_sala', e);
      socket.emit('error_juego', { msg: 'No se ha podido crear la sala' });
    }
  });

  socket.on('recuperar_sala', (datos = {}) => {
    const sala = salas.get(String(datos.codigo || '').toUpperCase());
    if (!sala) return socket.emit('error_juego', { msg: 'La sala ya no existe' });
    entrarComoTv(socket, sala);
  });

  socket.on('empezar', () => {
    const sala = salaDe(socket);
    if (!sala || socket.data.rol !== 'tv') return socket.emit('error_juego', { msg: 'No eres la TV de ninguna sala' });
    const r = sala.partida.empezar();
    if (!r.ok) return socket.emit('error_juego', { msg: r.msg });
    socket.emit('sala', datosSala(sala));
  });

  // --- Móvil ---
  socket.on('unirse', (datos = {}) => {
    const sala = salas.get(String(datos.codigo || '').trim().toUpperCase());
    if (!sala) return socket.emit('error_juego', { msg: 'No existe ninguna sala con ese código' });
    const r = sala.partida.unirse(datos.nombre, datos.jugadorId);
    if (!r.ok) return socket.emit('error_juego', { msg: r.msg });
    const j = r.jugador;
    cambiarDeSala(socket, sala.codigo);
    socket.data = { rol: 'jugador', codigo: sala.codigo, jugadorId: j.id };
    sala.sockets.set(j.id, socket.id);
    socket.emit('unido', { jugadorId: j.id, color: j.color, ficha: j.ficha, fase: sala.partida.fase });
    if (sala.partida.resultado) socket.emit('fin', sala.partida.resultado);
  });

  const ACCIONES = {
    tirar: (p, id) => p.tirar(id),
    comprar: (p, id) => p.comprar(id),
    pasar: (p, id) => p.pasar(id),
    reformar: (p, id, d) => p.reformar(id, Number(d && d.casilla)),
    pagar_salida: (p, id) => p.pagarSalida(id),
    usar_powerbank: (p, id) => p.usarPowerbank(id),
    proponer_trato: (p, id, d) => p.proponerTrato(id, d || {}),
    responder_trato: (p, id, d) => p.responderTrato(id, d || {}),
  };
  for (const [evento, accion] of Object.entries(ACCIONES)) {
    socket.on(evento, (datos) => {
      const sala = salaDe(socket);
      if (!sala || socket.data.rol !== 'jugador') {
        return socket.emit('resultado', { ok: false, msg: 'No estás en ninguna sala' });
      }
      try {
        const r = accion(sala.partida, socket.data.jugadorId, datos) || { ok: false };
        socket.emit('resultado', { ok: !!r.ok, msg: r.msg || '' });
      } catch (e) {
        console.error(`[sala ${sala.codigo}] ${evento}`, e);
        socket.emit('resultado', { ok: false, msg: 'Error en el servidor' });
      }
    });
  }

  socket.on('disconnect', () => {
    const sala = salaDe(socket);
    if (!sala || socket.data.rol !== 'jugador') return;
    const id = socket.data.jugadorId;
    // Solo si este era su socket actual (si recargó, ya tiene otro)
    if (sala.sockets.get(id) === socket.id) {
      sala.sockets.delete(id);
      sala.partida.desconectar(id);
    }
  });
});

// ---------- Reloj: 1 vez por segundo ----------
setInterval(() => {
  const ahora = Date.now();
  for (const [codigo, sala] of salas) {
    try {
      sala.partida.tick();
    } catch (e) {
      console.error(`[sala ${codigo}] tick`, e);
    }
    const conectados = io.sockets.adapter.rooms.get(codigo)?.size || 0;
    if (conectados > 0) sala.vaciaDesde = null;
    else if (!sala.vaciaDesde) sala.vaciaDesde = ahora;
    else if (ahora - sala.vaciaDesde > SALA_VACIA_MS) {
      sala.partida.destruir();
      salas.delete(codigo);
      console.log(`[sala ${codigo}] borrada por inactividad`);
    }
  }
}, 1000);

server.listen(PORT, () => {
  console.log(`🚕 Antes del Taxi escuchando en http://localhost:${PORT} (TV en /tv)`);
});
