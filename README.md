# 🚕 Antes del Taxi

Juego de tablero multijugador (estilo Monopoly clásico) sobre la noche de Barcelona: compra
discotecas, bares y locales de comida y cobra alquiler a tus amigos mientras dura la previa.
La TV muestra el tablero y cada jugador usa su móvil como mando escaneando un QR.

- 📖 Diseño completo, reglas, reparto y **protocolo**: [`DISENO.md`](DISENO.md)
- 🗺️ Casillas: [`tablero.json`](tablero.json) · Cartas: [`cartas.json`](cartas.json)
- 🌐 Publicado en: https://antes-del-taxi.onrender.com (TV en `/tv`)
- 🕰️ Versión anterior (mapa en tiempo real): rama `version-mapa`

## Ejecutar en local
```bash
npm install
npm start      # TV: http://localhost:3000/tv · Móvil: http://localhost:3000
```

## Equipo
- **Ian**: backend (`server.js`, `game.js`) y despliegue en Render
- **Joan**: frontend (`public/tv.*`, `public/movil.*`)
