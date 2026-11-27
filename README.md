# 🚕 Antes del Taxi

El Monopoly de la previa: compra bares, discotecas y locales de comida de Barcelona y gana dinero
mientras dura la previa. Todo es simultáneo, sin turnos. Proyecto de Tecnologia Web (UAB).

- **Pantalla grande (TV/portátil):** `/tv` → crea la sala, muestra el QR y el mapa.
- **Móviles:** escanean el QR (o entran en `/` con el código de 4 letras). No hay que instalar nada.

## Reglas en 1 minuto
1. La noche va de **20:00 a 06:00** y dura los minutos reales que elijáis («¿A qué hora os vais?»).
2. **Compra locales** desde el móvil. Puedes quitárselo a otro jugador pagando su precio × 1,5.
3. **La hora manda:** 🍺 bares ×3 hasta las 00:00 · 🪩 discotecas ×3 de 00:00 a 04:00 · 🍔 comida ×3 de 03:00 a 06:00.
4. **Reclamos:** 📣 RR. PP. (50 €, atracción ×1,5) · 🎟️ 2×1 (80 €, ×2 pero cobras un 30 % menos) · 🎧 DJ (150 €, ×3).
5. **🚪 Portero:** 3 veces por noche un jugador decide adónde va una cola de 20 personas. Los demás le convencen en voz alta.
6. Gana quien tenga más **patrimonio** (dinero + 70 % del precio de sus locales) cuando llega el taxi.

## Arquitectura
- `server.js`: Express + Socket.IO. Salas por código, QR (librería `qrcode`), bucle a 10 Hz.
- `game.js`: clase `Partida` (economía, personas, reclamos, Portero). Parámetros en `CONFIG`, `TIPOS`, `RECLAMOS`.
- `locales.json`: los 12 locales (nombre, tipo, posición en el mapa 1000×600, zona).
- `public/tv.*`: pantalla grande con mapa en `<canvas>`. `public/index.html` + `movil.*`: mando del jugador.

## Protocolo
| Dirección | Evento | Datos |
|---|---|---|
| S → todos | `catalogo` | `{ locales, tipos, reclamos }` al conectar |
| TV → S | `crear_sala` | `{ minutos, origen }` |
| S → TV | `sala` | `{ codigo, url, qr, minutos }` |
| TV → S | `empezar` / `recuperar_sala` | — / `{ codigo, origen }` |
| Móvil → S | `unirse` | `{ codigo, nombre, jugadorId }` (el id se guarda en el móvil → reconexión) |
| S → móvil | `unido` / `error_juego` | `{ codigo, jugadorId, color, fase }` / `{ msg }` |
| Móvil → S | `comprar` / `vender` | `{ localId }` |
| Móvil → S | `reclamo` | `{ localId, tipo: rrpp \| dosx1 \| dj }` |
| Móvil → S | `decision_portero` | `{ localId }` |
| S → móvil | `resultado` | `{ ok, msg }` |
| S → sala | `estado` (10/s) | `{ fase, hora, h, progreso, locales, personas, jugadores, evento }` |
| S → sala | `aviso` | texto para el feed de la TV |
| S → sala | `empieza` / `fin` | — / `{ ranking, ganador, ultimo, mejorLocal }` |

## Ejecutar
```bash
npm install
npm start        # http://localhost:3000/tv  (pantalla)  ·  http://localhost:3000 (móvil)
```
Para probar en local con móviles reales, los móviles deben estar en la misma wifi y usar la IP del ordenador.

## Siguientes pasos (visión)
Evento Inspección · tratos con letra pequeña · locales reales de cualquier barrio con OpenStreetMap ·
inversores que llegan tarde · el Ayuntamiento para quien se arruina.
