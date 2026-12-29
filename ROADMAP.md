# Hoja de ruta de SpotyFree

Qué se hizo, qué falló, cómo se resolvió y qué falta. Se actualiza con cada cambio.

Última actualización: 29 de diciembre de 2026.

## Estado

| Parte | Estado | Cómo se comprobó |
|---|---|---|
| Buscar y escuchar en Internet Archive y Audius | Lista | Con las fuentes reales |
| YouTube pegando un enlace | Lista | 6 videos comerciales en la dirección pública, desde una computadora: sonaron los 6, y en 4 hubo anuncios antes |
| Descargar y escuchar sin conexión | Lista | Un FLAC real, con la red cortada |
| Listas, Me gusta, historial y archivos propios | Lista | En navegador |
| Interfaz en teléfono y computadora | Lista | Con Edge y con el motor de Safari, a tamaño de teléfono |
| [Dirección pública](https://mauriciofioretti.github.io/SpotyFree/) | Lista | La prueba automática completa, y cada archivo publicado contra el del repositorio |
| Aviso de versión nueva | Lista | Al publicar una corrección, Edge y el motor de Safari la ofrecieron y se actualizaron |
| Buscar en YouTube y en Jamendo con clave | Sin confirmar | Solo con respuestas simuladas: falta probar con claves reales |
| Android y iPhone reales | Sin confirmar | Falta probar con la pantalla bloqueada y los botones del teléfono |

## Etapas

1. **Investigación.** Se probó cada fuente con pedidos reales, como los haría un navegador, y se buscaron los límites conocidos de cada teléfono.
2. **Diseño.** Se definió qué hace cada parte y cómo se conectan ([docs/ARQUITECTURA.md](docs/ARQUITECTURA.md)).
3. **Construcción.** Cinco partes en paralelo: fuentes, descargas y listas, motor de audio, interfaz e instalación.
4. **Integración.** Se unió todo, se probó de punta a punta y se corrigió lo que falló.
5. **Publicación.** Se subió el código a GitHub, se activó la página y se repitieron las pruebas en la dirección pública.

## Decisiones

- **Aplicación web instalable, no una aplicación de tienda.** El mismo código sirve para Android, iPhone y computadora, sin pagar cuentas de desarrollador.
- **Sin compilación.** Para usarla en otra PC alcanza con Python.
- **El sonido no se procesa.** El navegador reproduce el archivo tal como llega. El ecualizador y el fundido vienen apagados.
- **Solo fuentes y descargas permitidas.** Spotify quedó afuera porque su audio está cifrado y exige una cuenta paga. YouTube se usa con su reproductor oficial, porque sus reglas prohíben descargar o separar el audio. Openverse permite 10 búsquedas por día y ccMixter no admite el acceso desde otras páginas.

## Fallos y soluciones

### Sonido

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| Con ecualizador, el iPhone queda mudo al bloquear la pantalla | iOS suspende Web Audio en segundo plano ([WebKit 291892](https://bugs.webkit.org/show_bug.cgi?id=291892)) | En iPhone se usa siempre el reproductor nativo, sin ecualizador |
| Se oía un silencio de 18 a 46 ms entre temas | El reproductor tarda en arrancar, más si estuvo inactivo | El tema siguiente se prepara antes y arranca con la demora medida en cada equipo |
| El ecualizador saturaba aunque se compensara el control más alto | Las bandas vecinas se suman | Se compensa el pico de la curva completa |
| Un FLAC tardó 16 segundos en empezar | Demoras de los servidores de archive.org | Reintento a los 8 segundos y preparación del tema siguiente con 90 segundos de anticipación |
| Un tema elegido sin conexión daba un error falso al volver la red | Se guardaba el resultado del intento anterior | Se vuelve a buscar el audio al reconectar |

### Fuentes de música

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| No aparecía ningún recital | archive.org los clasifica con un tipo distinto al de los discos | Se piden los dos tipos |
| Algunas búsquedas no terminaban | archive.org deja pedidos sin responder | A los 3 segundos sale un segundo pedido y vale el primero que llega |
| Un disco enorme demoraba toda la búsqueda | Uno de 1.567 archivos tardó 53 segundos en abrir | Pasados 2 segundos, alcanza con la mitad de los discos |
| Aparecían discos comerciales como si fueran libres | Quien sube el archivo declara la licencia, y a veces es falsa | Se busca solo en sellos libres y recitales autorizados |
| Pocos temas de Audius se pueden descargar | Lo decide cada artista: lo permitían 14 de 200 temas de una muestra | El botón se habilita solo cuando está permitido |
| Audius rechazaba pedidos | Tiene un límite de pedidos seguidos | Se reintenta una vez y después se avisa |
| Duraciones equivocadas y textos con símbolos raros | Datos mal cargados en archive.org | Se usa la duración del archivo que suena y se repara el texto |

### Descargas

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| Un MP3 figuraba como FLAC | Se confiaba en el formato prometido por la fuente | Se revisa el contenido real del archivo |
| No se guardaban las carátulas de Internet Archive | El servidor de imágenes no permite copiarlas desde otra página y, en la dirección alternativa, el tipo de archivo llega escrito de otra forma | Se usa la dirección alternativa y se acepta esa variante |
| El espacio disponible informado era falso | El navegador informaba unos 10 GB con un límite real de 5 MB | Se muestra solo lo usado; si falta lugar, se frena la cola y se avisa |
| Descargas mostraba "0 %" y "No hay descargas" con una en curso | archive.org puede tardar más de 30 segundos en empezar a enviar | Ahora dice "Conectando con la fuente…" |

### Interfaz

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| Los filtros de Buscar mostraban un texto de programación | Una función del navegador no acepta listas de elementos | Se agregó una función propia que sí las acepta |
| Con YouTube y el teléfono apaisado, los menús quedaban fuera de la pantalla | No había lugar debajo del video | El menú se abre al costado |
| Al arrastrar un tema cerca del borde, caía un lugar más abajo | El desplazamiento automático era demasiado rápido | Ahora es gradual |
| Los avisos tapaban opciones del menú | Quedaban siempre por encima | Se cierran al abrir un menú |
| Durante un anuncio de YouTube, la barra avanzaba como si sonara el tema | YouTube informa el tiempo del anuncio | El tiempo corre recién cuando empieza el video |

### Instalación y uso en la computadora

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| YouTube rechazaba los videos comerciales | Los bloquea si la página se abre por número de IP: 4 de 4 fallaban con `127.0.0.1` y funcionaban con `localhost` | La versión local abre `localhost` |
| La aplicación a veces no cargaba en la computadora | El servidor aceptaba 5 conexiones en espera y rechazaba hasta 52 de 120 simultáneas | Ahora acepta 128: ninguna rechazada en tres pruebas |
| El servidor local se trababa al pedir archivos inexistentes | Escribía el aviso en pantalla antes de responder | Primero responde |
| Una pestaña podía no enterarse de una versión nueva | No se detectaba si la página había cargado sin pasar por el modo sin conexión | Se compara con la versión instalada |
| Si fallaba la primera instalación del modo sin conexión, no se reintentaba | El navegador descarta el intento | Se registra de nuevo al volver a la aplicación |

### Publicación y pruebas

| Qué pasaba | Por qué | Cómo se resolvió |
|---|---|---|
| El permiso para subir el código a GitHub venció tres veces | Cada código dura 15 minutos y no había nadie para aceptarlo | Se pidió uno nuevo con la persona presente |
| Una prueba daba por bueno un video de YouTube mientras pasaba el anuncio | El reloj del anuncio avanza igual que el del video | Ahora espera a que YouTube avise que empezó el video |
| archive.org no respondía a tiempo durante las pruebas | Todas las partes le pedían datos a la vez | Corren de a 4, y cada reintento muestra su motivo |

## Límites conocidos

No dependen de este proyecto:

- Los artistas comerciales no suelen estar en las fuentes libres. Se escuchan por YouTube, con sus anuncios y sin descarga.
- YouTube se detiene al bloquear la pantalla.
- archive.org a veces tarda varios segundos en empezar a enviar un tema.
- Algunas carátulas de Audius no cargan porque sus servidores fallan. Se muestra una imagen genérica.
- En iPhone, el volumen solo se cambia con los botones del teléfono.
- En iPhone hay fallos conocidos del sistema con el sonido al reabrir una aplicación instalada ([WebKit 295518](https://bugs.webkit.org/show_bug.cgi?id=295518)). La aplicación intenta recuperarse sola, pero falta confirmarlo en un equipo real.

## Próximos pasos

1. Probar en un Android y en un iPhone reales: pantalla bloqueada, botones de los auriculares y cambio de tema en segundo plano.
2. Probar la búsqueda de YouTube y de Jamendo con claves reales.
3. Ofrecer el archivo original de los temas de Audius que lo permiten: en los 4 que se probaron era WAV, sin pérdida.
4. Retomar una descarga a medias después de cerrar la aplicación. Hoy ese tema empieza de nuevo.
5. Pasar las listas de un equipo a otro sin exportar un archivo.

## Cómo anotar un fallo nuevo

Agregá una fila en la tabla que corresponda con qué pasaba, por qué y cómo se resolvió. Si todavía no tiene solución, va en Próximos pasos o en Límites conocidos.
