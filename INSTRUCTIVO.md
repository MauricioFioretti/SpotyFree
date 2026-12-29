# Instructivo de SpotyFree

SpotyFree es un reproductor de música que se abre en el navegador y se instala como una aplicación en Android, iPhone y computadoras. No hace falta crear una cuenta.

- Si solo querés usarla en el teléfono, seguí la sección 1.
- Si copiaste la carpeta a otra computadora, seguí la sección 2.

## 1. Instalarla en el teléfono

Dirección de la aplicación: **https://mauriciofioretti.github.io/SpotyFree/**

**Android (Chrome)**

1. Abrí la dirección en Chrome.
2. Tocá el menú de los tres puntos y elegí **Instalar app** o **Agregar a la pantalla principal**.
3. Confirmá. El ícono aparece junto a tus otras aplicaciones.

**iPhone (Safari)**

1. Abrí la dirección en Safari.
2. Tocá el botón **Compartir** (el cuadrado con la flecha hacia arriba).
3. Elegí **Agregar a Inicio**. Si aparece la opción **Abrir como app web**, dejala activada.
4. Tocá **Agregar** y abrí SpotyFree desde el ícono nuevo.

En iPhone conviene instalarla antes de descargar música: Safari puede borrar lo guardado por un sitio que no se usa durante 7 días, y las aplicaciones agregadas a la pantalla de inicio no tienen ese límite.

Cuando haya una versión nueva, la aplicación muestra un aviso: tocá **Actualizar**. Tus listas y descargas se conservan.

## 2. Usarla en otra computadora

Lo único que hace falta es Python 3.8 o más nuevo.

**Windows**

1. Instalá Python desde https://www.python.org/downloads/. En la primera pantalla marcá **Add python.exe to PATH**.
2. Copiá la carpeta `SpotyFree` completa, por ejemplo al Escritorio. También podés bajarla de GitHub con **Code > Download ZIP** y descomprimirla.
3. Hacé doble clic en `iniciar.bat`.
4. Se abre el navegador con la aplicación. Dejá abierta la ventana negra mientras la uses; para cerrar SpotyFree, cerrá esa ventana.

**Mac y Linux**

Abrí una terminal dentro de la carpeta y ejecutá:

```sh
sh iniciar.sh
```

La música descargada y las listas quedan guardadas en cada navegador, no en la carpeta. Para llevarlas a otro equipo, mirá la sección 6.

### Abrirla en el teléfono desde tu computadora

Con el teléfono y la computadora en la misma red wifi, abrí una terminal en la carpeta y ejecutá:

```sh
python servidor.py --red
```

En pantalla aparece la dirección para escribir en el teléfono. Así se puede escuchar música, pero no instalar la aplicación ni abrirla sin conexión: para eso los teléfonos exigen una dirección `https`, como la de la sección 1.

## 3. Primeros pasos

| Quiero | Cómo |
|---|---|
| Buscar música | **Buscar**, y escribí un tema, un artista o un género. |
| Agregar desde un enlace | Copiá un enlace de YouTube, Audius o archive.org y pegalo en **Buscar**. |
| Armar una lista | **Biblioteca > Listas > Nueva lista**. Para sumar temas, tocá los tres puntos de un tema y elegí **Agregar a una lista**. |
| Descargar | Tocá los tres puntos del tema y elegí **Descargar**. Queda en **Biblioteca > Descargas** y suena sin conexión. |
| Usar mi propia música | **Biblioteca > Archivos propios > Importar archivos**. Acepta MP3, FLAC, M4A, OGG y WAV. |

## 4. Qué música hay y con qué calidad

| Fuente | Qué ofrece | Calidad | ¿Se descarga? |
|---|---|---|---|
| Internet Archive | Discos de sellos libres, recitales y grabaciones de dominio público | FLAC sin pérdida o MP3 | Sí |
| Audius | Artistas independientes | MP3 de 320 kbps | Solo los temas que el artista habilitó |
| Jamendo (opcional) | Artistas independientes con licencia Creative Commons | MP3 o FLAC | Según el tema |
| YouTube | Casi todo, incluidos los artistas comerciales | La de YouTube | No |
| Tus archivos | Lo que ya tengas | La del archivo | Ya queda guardado |

Los artistas comerciales no suelen estar en las fuentes libres. Para escucharlos está YouTube, que funciona con su reproductor oficial: puede mostrar anuncios, se detiene al bloquear la pantalla y no permite descargar.

En **Ajustes > Calidad de sonido** podés elegir la calidad al escuchar y al descargar. **Máxima** usa FLAC cuando existe: suena igual que el original, pero un tema ocupa unos 30 MB. Si vas a usar datos móviles, elegí **Alta** o **Ahorro de datos**.

## 5. Claves opcionales

Las claves se guardan solo en tu navegador. No las publiques ni las subas a GitHub.

**Buscar en YouTube.** Sin clave podés pegar enlaces. Con una clave gratuita también podés buscar, unas 100 veces por día.

1. Entrá a https://console.cloud.google.com/ con una cuenta de Google y creá un proyecto.
2. En **APIs y servicios > Biblioteca** buscá **YouTube Data API v3** y habilitala.
3. En **APIs y servicios > Credenciales** elegí **Crear credenciales > Clave de API**.
4. Editá la clave: en restricciones de aplicación elegí sitios web y agregá `https://mauriciofioretti.github.io/*` y, si también la usás en tu computadora, `http://localhost:8080/*`. En restricciones de API dejá solo **YouTube Data API v3**.
5. Copiá la clave, pegala en **Ajustes > Clave de YouTube** y tocá **Guardar**.

**Jamendo.** Registrate en https://devportal.jamendo.com/, creá una aplicación, copiá el **Client ID**, pegalo en **Ajustes > Client ID de Jamendo** y tocá **Guardar**. Es gratis para uso no comercial.

## 6. Pasar tus listas a otro equipo

1. En el equipo viejo: **Ajustes > Exportar biblioteca**. Se guarda un archivo.
2. Pasá ese archivo al equipo nuevo.
3. En el equipo nuevo: **Ajustes > Importar biblioteca** y elegí el archivo.

Se copian las listas y los Me gusta. La música descargada no viaja en ese archivo: hay que volver a descargarla.

## 7. Problemas frecuentes

| Problema | Qué hacer |
|---|---|
| `iniciar.bat` dice que falta Python | Instalalo como indica la sección 2, con **Add python.exe to PATH** marcado, y volvé a probar. |
| La pantalla queda en blanco al abrir `index.html` con doble clic | No se puede abrir así. Usá `iniciar.bat` o `iniciar.sh`. |
| En iPhone no suena después de cerrar y volver a abrir la aplicación | Es un fallo conocido de iOS. Cerrá la aplicación del todo, deslizándola hacia arriba, y volvé a abrirla. |
| En iPhone, la pantalla bloqueada deja de responder tras una pausa larga | También es de iOS. Abrí la aplicación y tocá reproducir. |
| No aparece el ecualizador en iPhone | Está desactivado a propósito: en iPhone, el ecualizador corta el sonido al bloquear la pantalla. |
| Un video de YouTube no se reproduce | Puede que su dueño no permita verlo fuera de YouTube: probá con otra versión del tema. En la computadora, fijate que la dirección empiece con `http://localhost`; con un número, como `127.0.0.1`, YouTube bloquea muchos videos. |
| Un tema tarda en empezar | Internet Archive a veces demora varios segundos. Esperá un momento; la aplicación reintenta sola. |
| **Descargar** aparece apagado | El artista no habilitó la descarga de ese tema, o es de YouTube. |
| No encuentro a un artista conocido | Mirá la sección 4 y activá la búsqueda de YouTube. |

## 8. Publicar cambios

Para quien modifique el código. Hace falta Git y acceso al repositorio.

```sh
python herramientas/generar_sw.py
git add -A
git commit -m "Descripción del cambio"
git push
```

El primer comando es obligatorio: actualiza la lista de archivos que se guardan para usar sin conexión. Si te lo salteás, los teléfonos siguen mostrando la versión anterior. GitHub publica el cambio en uno o dos minutos.

La estructura del código está en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md), y el historial de fallos y soluciones en [ROADMAP.md](ROADMAP.md).
