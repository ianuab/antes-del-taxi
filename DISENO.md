# 🚕 Antes del Taxi — Documento de diseño (versión tablero)

Juego de tablero tipo Monopoly clásico (40 casillas, dados, turnos) ambientado en la noche de
Barcelona. Los terrenos son discotecas, bares y locales de comida. Hackató de Tecnologia Web (UAB).
**No usamos el nombre, el logo ni la estética de Monopoly** (marca registrada): diseño propio,
nocturno, con el amarillo/negro del taxi como acento.

> La versión anterior (mapa en tiempo real, sin tablero) está guardada en la rama `version-mapa`.

## 1. Formato (estilo Jackbox)
- **TV / portátil (`/tv`)**: tablero, fichas, dados, dinero, ranking, cuenta atrás del turno.
  Crea la sala y muestra un QR + código de 4 letras.
- **Móviles (`/`)**: escanean el QR y hacen de mando: tirar, comprar/pasar, reformar, ver sus locales.
  Sin instalar nada. 2–6 jugadores.
- Al crear la sala: «¿A qué hora os vais?» (o Demo 5 / 15 / 30 min). Al acabar el tiempo, gana el
  mayor patrimonio. También se acaba si solo queda 1 jugador sin arruinarse.

## 2. Tablero
Las 40 casillas, con su orden, precios y alquileres, están en **`tablero.json`**, y las 16 cartas en
**`cartas.json`**. Es la única fuente de verdad: el servidor y el frontend leen de ahí.
El servidor sirve el archivo en `/tablero.json`.

| Tipo | Qué pasa |
|---|---|
| `salida` (0) | Cobras 200 € cada vez que pasas o caes |
| `local` (22, en 8 grupos) | Libre → comprar o pasar. De otro → pagas el alquiler |
| `transporte` (4) | 200 €. Alquiler 25/50/100/200 según cuántos tenga el dueño |
| `servicio` (2) | 150 €. Alquiler = dados × 4 (× 10 si el dueño tiene los 2) |
| `carta` (6) | Robas una carta de `planb` o `whatsapp` y se ejecuta su `accion` |
| `impuesto` (2) | Pagas `importe` al banco |
| `carcel` (10) | «Sin batería». De visita no pasa nada |
| `parking` (20) | «Terraza». No pasa nada |
| `ve_carcel` (30) | «¡Se te muere el móvil!» → a Sin batería (sin cobrar la Salida) |

## 3. Reglas (no añadir más)
- Se empieza con **1.500 €**. Turno: tirar 2 dados → la ficha avanza → efecto de la casilla.
- **Dobles** → vuelves a tirar. 3 dobles seguidos → Sin batería.
- **Sin batería**: sales si pagas 50 €, si sacas dobles o con la carta powerbank. Al tercer turno
  sales pagando 50 € obligatoriamente.
- Casilla libre: **COMPRAR o PASAR** (sin subastas).
- Alquiler automático. Si el dueño tiene **todo el grupo**, el alquiler base es × 2.
- **Reformas** (en lugar de casas y hoteles), solo con el grupo completo y en tu turno:
  1 🪑 Terraza (alquiler × 5) · 2 🎧 DJ (× 15) · 3 💎 Zona VIP (× 30). Cada nivel cuesta el 50 %
  del precio del local.
- **Bancarrota**: si te quedas en negativo y no puedes pagar, tus propiedades vuelven al banco y
  pasas a ser espectador.
- **Turno máximo de 40 s** con cuenta atrás visible (en rojo los últimos 10 s). Si no tiras, se tira
  solo; si no decides, se pasa. Si alguien se desconecta, su turno es automático y al volver
  recupera su jugador (`jugadorId` en localStorage).
- **Fuera de alcance**: hipotecas, subastas e intercambios (solo si sobra tiempo).
- **Fase 2 opcional**: reloj 20:00 → 06:00. Los bares cobran × 2 antes de las 00:00 y las
  discotecas × 2 después.

## 4. Animaciones y UX
- **TV**: tablero cuadrado con 11 casillas por lado (esquinas más grandes), una franja del color del
  grupo, emoji, nombre y precio. Centro del tablero: logo, dados, último evento.
  Ranking lateral con color, dinero, nº de locales y el jugador del turno destacado.
- Dados 3D en CSS (~1 s girando).
- La ficha **salta casilla a casilla** (150 ms por casilla).
- Caer en un local → **flip** de su carta en grande. Comprar → confeti del color del grupo y la
  casilla se marca con el color del dueño. Pagar → monedas que vuelan + contador animado.
- **Móvil**: botón enorme «🎲 TIRAR» en tu turno (vibración al empezar); tarjeta COMPRAR/PASAR;
  «Mis locales» con botón Reformar; si no es tu turno, «Turno de Joan… 32 s».
- **Final**: «¡Ha llegado el taxi!», podio, el ganador elige el primer sitio real de la noche y el
  último cumple la consecuencia pactada.

## 5. Arquitectura y reparto
| Archivo | Responsable | Qué hace |
|---|---|---|
| `server.js` | **Ian** | Express + Socket.IO, salas, QR (librería `qrcode`), sirve `/tablero.json` |
| `game.js` | **Ian** | Clase `Partida`: turnos, dados, movimiento, compras, alquileres, cartas, cárcel, reformas, bancarrota, fin |
| `public/tv.html`, `tv.css`, `tv.js` | **Joan** | Pantalla grande: tablero, fichas animadas, dados 3D, ranking, QR |
| `public/index.html`, `movil.css`, `movil.js` | **Joan** | Mando del jugador |
| `tablero.json`, `cartas.json` | los dos (avisar antes de tocarlo) | Datos |

Servidor autoritativo: los dados se tiran en el servidor y los clientes solo envían acciones.
Puerto: `process.env.PORT || 3000`. JavaScript vanilla, sin frameworks.

## 6. Protocolo Socket.IO (contrato entre backend y frontend: NO cambiar sin avisar)

### Cliente → servidor
| Quién | Evento | Datos |
|---|---|---|
| TV | `crear_sala` | `{ minutos, origen }` (origen = `location.origin`) |
| TV | `empezar` | — |
| TV | `recuperar_sala` | `{ codigo, origen }` (si recarga la página) |
| Móvil | `unirse` | `{ codigo, nombre, jugadorId }` |
| Móvil | `tirar` | — |
| Móvil | `comprar` / `pasar` | — (sobre la casilla en la que está) |
| Móvil | `reformar` | `{ casilla }` |
| Móvil | `pagar_salida` | — (pagar 50 € para salir de Sin batería) |
| Móvil | `usar_powerbank` | — |

### Servidor → clientes
| Evento | A quién | Datos |
|---|---|---|
| `sala` | TV | `{ codigo, url, qr, minutos, fase }` |
| `unido` | móvil | `{ jugadorId, color, ficha, fase }` |
| `error_juego` | móvil | `{ msg }` |
| `estado` | sala | ver ejemplo abajo (se envía cada vez que cambia algo y 1 vez/s por la cuenta atrás) |
| `dados` | sala | `{ jugadorId, d1, d2, dobles, desde, hasta }` → la TV anima dados y ficha |
| `carta` | sala | `{ jugadorId, mazo, texto }` |
| `pago` | sala | `{ de, a, importe, motivo }` (`de`/`a` = jugadorId o `null` = banco) |
| `compra` | sala | `{ jugadorId, casilla }` |
| `aviso` | sala | texto para el feed |
| `resultado` | móvil | `{ ok, msg }` respuesta a su acción |
| `fin` | sala | `{ ranking, ganador, ultimo }` |

Después de `dados`, el servidor espera `pasos × 150 ms + 1200 ms` (animación) antes de aplicar el
efecto de la casilla y pasar `turno.fase` a `decidir`.

### Ejemplo de `estado` (Joan puede usarlo como dato falso mientras Ian termina el servidor)
```json
{
  "fase": "jugando",
  "restanteS": 812,
  "turno": { "jugadorId": "j1", "fase": "decidir", "quedan": 31, "puedeComprar": true },
  "jugadores": [
    { "id": "j1", "nombre": "Ian", "color": "#ff4fd8", "ficha": "🚕", "dinero": 1340, "posicion": 31,
      "enCarcel": false, "powerbank": false, "arruinado": false, "conectado": true, "patrimonio": 1640 },
    { "id": "j2", "nombre": "Joan", "color": "#3cf0ff", "ficha": "🛵", "dinero": 1210, "posicion": 10,
      "enCarcel": true, "powerbank": false, "arruinado": false, "conectado": true, "patrimonio": 1480 }
  ],
  "propiedades": { "6": { "dueno": "j1", "nivel": 0 }, "23": { "dueno": "j2", "nivel": 1 } }
}
```
`turno.fase`: `tirar` (esperando dados) · `animando` · `decidir` (comprar/pasar/reformar) ·
`carcel` (pagar o intentar dobles).

### Notas para el frontend (F1 backend)
1. **Fin del turno.** Tras mover, `turno.fase` pasa siempre a `decidir`.
   - Si `puedeComprar` es `true` o el jugador tiene alguna reforma posible, el turno solo acaba
     cuando el móvil envía `pasar` (o al agotarse los 40 s). El móvil debe mostrar COMPRAR/PASAR
     o «Terminar turno».
   - Si no hay nada que decidir, el turno pasa solo a los **2 s**. El móvil puede mostrar igualmente
     «Terminar turno» para acabar antes (`pasar`).
2. **Campo `turno.autoFinEn`**: segundos que faltan para ese fin automático (número), o `null` si
   el turno no acabará solo. Sirve para mostrar «Siguiente turno en 2…». Ejemplo:
   `"turno": { "jugadorId": "j1", "fase": "decidir", "quedan": 38, "puedeComprar": false, "autoFinEn": 2 }`.
3. **`posicion` en `estado` cambia al acabar la animación**, no al tirar. La TV debe animar la ficha
   de `dados.desde` a `dados.hasta` al recibir `dados`.
4. **`error_juego` también llega a la TV**: por ejemplo, `empezar` con menos de 2 jugadores o
   `recuperar_sala` de una sala que ya no existe.
5. **En el lobby `turno` es `null`** y `restanteS` vale `minutos × 60`.
6. **El servidor genera `jugadorId`, `color` y `ficha`.** Si el móvil envía un `jugadorId` que no
   es de esa sala, se ignora y se crea un jugador nuevo: guardad siempre el `jugadorId` que llega
   en `unido`.

### Notas F2
1. **Comprar** emite `compra` y después `pago` (jugador → banco). Todo movimiento de dinero emite `pago`.
2. **Fallar dobles en Sin batería**: llega `dados` con `desde === hasta` y, tras la animación, el turno pasa sin entrar en `decidir`.
3. **Ir a Sin batería** (casilla 30 o 3 dobles): la ficha salta a la casilla 10 en `estado`, no camina. Con 3 dobles, `dados` llega con `desde === hasta`.
4. Tras `pagar_salida` o `usar_powerbank`, `turno.fase` pasa a `tirar`.

## 7. Fases de trabajo (parar y probar al final de cada una)
| Fase | Ian (backend) | Joan (frontend) |
|---|---|---|
| F1 | Salas + QR + unirse + turnos + dados + movimiento + Salida | Tablero de 40 casillas en la TV leyendo `/tablero.json` + lobby con QR + móvil (unirse, botón TIRAR) |
| F2 | Comprar/pasar, alquileres, impuestos, Sin batería | Animación de dados y ficha casilla a casilla, flip de carta, comprar/pasar en el móvil |
| F3 | Cartas, reformas, bancarrota, desconexiones | Monedas/confeti, cuenta atrás de 40 s, «Mis locales» y Reformar |
| F4 | Tiempo límite y `fin` | Pantalla final, pulido, sonidos |

Cuando una fase funciona en local: commit → push → Render: Manual Deploy → Deploy latest commit
(https://antes-del-taxi.onrender.com).


## 8. Mejoras (rama `mejoras`, no desplegada en la presentación)

### Reformas
En tu turno (fases `tirar`, `decidir` o `carcel`), con el grupo de color completo:
`reformar { casilla }` → nivel 1 🪑 Terraza (alquiler ×5), 2 🎧 DJ (×15), 3 💎 Zona VIP (×30).
Cuesta el 50 % del precio del local. Emite `reforma { jugadorId, casilla, nivel }` + `aviso`.
En el móvil: botón dentro de «Mis locales».

### Tratos entre jugadores (en cualquier momento, no solo en tu turno)
| Dirección | Evento | Datos |
|---|---|---|
| Móvil → S | `proponer_trato` | `{ a: jugadorId, doy: { dinero, casillas: [ids] }, pido: { dinero, casillas: [ids] } }` |
| Móvil → S | `responder_trato` | `{ id, acepta }` (el autor también puede usarlo para retirar el suyo) |
| S → sala | `trato` | `{ tipo: propuesto \| aceptado \| rechazado \| cancelado \| caducado \| fallido, id, de, a }` |

- `estado.tratos` = `[{ id, de, a, doy, pido, quedan }]`. Caducan a los `reglas.trato_segundos` (30 s).
- 1 trato pendiente por jugador. Al aceptarlo se vuelve a comprobar que todo sigue siendo de quien
  era y que hay dinero; si no, `fallido`.
- Los locales cambian de dueño con su nivel de reforma.
- En el móvil: sección «🤝 Tratos» (formulario + trato pendiente) y una tarjeta Aceptar/Rechazar
  que aparece encima de todo cuando te proponen uno. En la TV sale en el feed.
- Pruebas: `node pruebas/prueba-tratos.js`.
