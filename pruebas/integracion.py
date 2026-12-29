"""Prueba SpotyFree de punta a punta, con un navegador real y las fuentes de música reales.

Preparación, una sola vez:
    pip install playwright

Uso:
    python servidor.py --sin-navegador               (en otra terminal)
    python pruebas/integracion.py                    todas las partes
    python pruebas/integracion.py --parte audio      una sola parte
    python pruebas/integracion.py --url https://...  contra el sitio publicado

Usa Microsoft Edge. La parte "safari" usa WebKit: antes hay que correr "playwright install webkit".
"""
import argparse
import math
import struct
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

from playwright.sync_api import sync_playwright

ALBUM = 'archive:album:DWK217'
AUDIUS = 'YmJWK'
IPHONE = 'iPhone 15'

fallos = []


def comprobar(nombre, condicion, detalle=''):
    print(f"{'OK   ' if condicion else 'FALLA'} {nombre}{f' ({detalle})' if detalle != '' else ''}", flush=True)
    if not condicion:
        fallos.append(nombre)


def esperar(pagina, expresion, segundos=20, arg=None):
    """Espera a que una función asíncrona de JavaScript devuelva algo verdadero."""
    limite = time.time() + segundos
    valor = None
    while time.time() < limite:
        valor = pagina.evaluate(expresion, arg)
        if valor:
            return valor
        pagina.wait_for_timeout(250)
    return valor


def abrir(navegador, url, **opciones):
    contexto = navegador.new_context(**opciones)
    contexto.add_init_script("window.mod = ruta => import(new URL(ruta, document.baseURI).href)")
    pagina = contexto.new_page()
    pagina.errores = []
    pagina.on('pageerror', lambda e: pagina.errores.append(str(e)))
    pagina.goto(url, wait_until='load')
    return contexto, pagina


def parte_fuentes(p, url):
    navegador = p.chromium.launch(channel='msedge')
    _, pagina = abrir(navegador, url)
    grupos = pagina.evaluate("""async () => {
        const { search } = await mod('js/sources/index.js');
        const salida = [];
        for (const g of await search('jazz', { limit: 10 })) {
            const formato = g.tracks.find(t => t.formats.length)?.formats[0];
            let estado = 0, tipo = '';
            if (formato) {
                const r = await fetch(formato.url, { headers: { Range: 'bytes=0-15' } });
                estado = r.status; tipo = r.headers.get('content-type') || '';
                await r.body?.cancel();
            }
            salida.push({ source: g.source, temas: g.tracks.length, error: g.error, formato: formato?.label, estado, tipo });
        }
        return salida;
    }""")
    por_fuente = {g['source']: g for g in grupos}
    for fuente in ('audius', 'archive'):
        g = por_fuente.get(fuente, {})
        comprobar(f'Buscar en {fuente}', g.get('temas', 0) > 0 and not g.get('error'), g)
        comprobar(f'El audio de {fuente} admite adelantar', g.get('estado') == 206 and g.get('tipo', '').startswith('audio'), g.get('tipo'))
    secciones = pagina.evaluate("async () => (await (await mod('js/sources/index.js')).home()).map(s => [s.title, s.items.length])")
    comprobar('Inicio trae secciones con música', len([s for s in secciones if s[1]]) >= 3, secciones)
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def parte_audio(p, url):
    navegador = p.chromium.launch(channel='msedge', args=['--autoplay-policy=no-user-gesture-required'])
    _, pagina = abrir(navegador, url)
    pagina.evaluate("""async ([album, audius]) => {
        const { getAlbum, importFromUrl } = await mod('js/sources/index.js');
        const { player } = await mod('js/core/player.js');
        window.player = player;
        const { tracks } = await getAlbum(album);
        player.playTracks(tracks.slice(0, 3), 0);
    }""", [ALBUM, AUDIUS])
    avanzo = esperar(pagina, "() => player.position > 2 && player.playing")
    calidad = pagina.evaluate("() => player.quality")
    comprobar('Suena un FLAC de Internet Archive', avanzo, calidad)
    comprobar('La calidad mostrada es sin pérdida', bool(calidad and calidad['lossless']), calidad)
    pagina.evaluate("() => player.seek(120)")
    comprobar('Adelantar', esperar(pagina, "() => player.position > 121 && player.position < 140"), pagina.evaluate("() => player.position"))
    pagina.evaluate("() => player.seek(player.duration - 4)")
    comprobar('Pasa solo al tema siguiente', esperar(pagina, "() => player.index === 1 && player.playing && player.position > 1", 25))
    pagina.evaluate("() => { player.next(); player.prev(); player.next(); }")
    comprobar('Cambios rápidos de tema', esperar(pagina, "() => player.index === 2 && player.playing && player.position > 1", 25), pagina.evaluate("() => player.index"))
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def parte_descargas(p, url):
    navegador = p.chromium.launch(channel='msedge', args=['--autoplay-policy=no-user-gesture-required'])
    contexto, pagina = abrir(navegador, url)
    esperado = pagina.evaluate("""async album => {
        const { getAlbum } = await mod('js/sources/index.js');
        const { downloads } = await mod('js/core/downloads.js');
        const { tracks } = await getAlbum(album);
        const tema = tracks.filter(t => t.formats[0].lossless).sort((a, b) => a.formats[0].size - b.formats[0].size)[0];
        downloads.enqueue(tema);
        return { id: tema.id, bytes: tema.formats[0].size };
    }""", ALBUM)
    listo = "async id => (await mod('js/core/downloads.js')).downloads.getStatus(id).status === 'done'"
    comprobar('Descarga un FLAC', esperar(pagina, listo, 60, esperado['id']), esperado)
    # El service worker tiene que estar activo antes de cortar la conexión.
    pagina.evaluate("() => navigator.serviceWorker.ready.then(() => true)")
    contexto.set_offline(True)
    pagina.reload(wait_until='load')
    comprobar('Abre sin conexión', pagina.locator('[data-testid]').count() > 0)
    bytes_guardados = pagina.evaluate("async id => (await (await mod('js/core/downloads.js')).downloads.getBlob(id))?.size", esperado['id'])
    comprobar('El archivo guardado está completo', bytes_guardados == esperado['bytes'], bytes_guardados)
    pagina.evaluate("""async id => {
        const { downloads } = await mod('js/core/downloads.js');
        const { player } = await mod('js/core/player.js');
        window.player = player;
        player.playTracks([(await downloads.getAll()).find(d => d.id === id).track], 0);
    }""", esperado['id'])
    comprobar('Suena sin conexión', esperar(pagina, "() => player.playing && player.position > 1.5 && player.quality?.offline"), pagina.evaluate("() => player.quality"))
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def parte_biblioteca(p, url):
    navegador = p.chromium.launch(channel='msedge')
    _, pagina = abrir(navegador, url)
    lista = pagina.evaluate("""async album => {
        const { getAlbum } = await mod('js/sources/index.js');
        const { library } = await mod('js/core/library.js');
        const { tracks } = await getAlbum(album);
        const lista = await library.createPlaylist('Prueba', tracks.slice(0, 2));
        const suma = await library.addToPlaylist(lista.id, tracks.slice(1, 4));
        await library.moveInPlaylist(lista.id, 0, 2);
        await library.toggleLike(tracks[0]);
        return { id: lista.id, suma, primero: tracks[0].id, segundo: tracks[1].id };
    }""", ALBUM)
    comprobar('Agregar a una lista no duplica temas', lista['suma'] == {'added': 2, 'skipped': 1}, lista['suma'])
    pagina.reload(wait_until='load')
    leida = pagina.evaluate("""async d => {
        const { library } = await mod('js/core/library.js');
        await library.init();
        const l = await library.getPlaylist(d.id);
        return { temas: l.tracks.map(t => t.id), gusta: library.isLiked(d.primero) };
    }""", lista)
    comprobar('La lista y su orden siguen después de recargar', len(leida['temas']) == 4 and leida['temas'][0] == lista['segundo'] and leida['temas'][2] == lista['primero'], len(leida['temas']))
    comprobar('Me gusta sigue después de recargar', leida['gusta'])
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def esperar_fuente(pagina, fuente):
    """Espera los temas de una fuente. Si la fuente no responde, toca Reintentar, como haría una persona."""
    grupo = pagina.get_by_test_id(f'group-{fuente}')
    fila, error = grupo.get_by_test_id('track-row').first, grupo.get_by_test_id('source-error')
    motivos = []
    for _ in range(3):
        fila.or_(error).first.wait_for(timeout=20000)
        if fila.is_visible():
            return True, ' | '.join([f'reintentos: {len(motivos)}', *motivos])
        motivos.append(error.inner_text().replace('\n', ' '))
        error.get_by_role('button').click()
        pagina.wait_for_timeout(300)
    return False, motivos[-1]


def sin_desborde(pagina):
    return pagina.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")


def parte_pantallas(p, url):
    """Recorre la aplicación tocando la pantalla, como lo haría una persona con un teléfono."""
    navegador = p.chromium.launch(channel='msedge')
    _, pagina = abrir(navegador, url, viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    dato = pagina.get_by_test_id
    pagina.locator('[data-testid=album-card], [data-testid=track-card], [data-testid=track-row]').first.wait_for(timeout=20000)
    comprobar('Inicio muestra música', True)

    dato('nav-search').tap()
    dato('search-input').fill('jazz')
    for fuente in ('audius', 'archive'):
        comprobar(f'Resultados de {fuente} en pantalla', *esperar_fuente(pagina, fuente))
    fila = dato('group-audius').get_by_test_id('track-row').first
    fila.get_by_test_id('track-play').tap()
    pagina.evaluate("async () => { window.player = (await mod('js/core/player.js')).player; }")
    comprobar('Tocar un tema lo reproduce', esperar(pagina, "() => player.playing && player.position > 1", 25))
    comprobar('Se ve la calidad', any(c in dato('bar-quality').inner_text() for c in ('MP3', 'FLAC')), dato('bar-quality').inner_text())

    fila.get_by_test_id('track-menu').tap()
    dato('menu-add-to-playlist').tap()
    dato('picker-create').tap()
    dato('dialog-input').fill('Mi lista de prueba')
    dato('dialog-confirm').tap()
    dato('nav-library').tap()
    comprobar('Crear una lista desde un tema', esperar(pagina, "() => [...document.querySelectorAll('[data-testid=playlist-card]')].some(e => e.textContent.includes('Mi lista de prueba'))"))

    dato('mini-player').tap()
    dato('now-title').wait_for(timeout=5000)
    pagina.go_back()
    comprobar('Atrás cierra el reproductor completo', esperar(pagina, "() => !document.querySelector('[data-testid=now-title]')?.checkVisibility({ visibilityProperty: true })", 5))

    # Los títulos los escriben terceros: tienen que verse como texto y no ejecutarse.
    lista = pagina.evaluate("""async () => {
        const { library } = await mod('js/core/library.js');
        const malo = '<img src=x onerror="window.hackeado=1">' + 'M'.repeat(200);
        const tema = { id: 'audius:x', source: 'audius', sourceId: 'x', title: malo, artist: malo, album: malo, duration: 1, artwork: '', downloadable: false, license: '', permalink: '', formats: [] };
        return (await library.createPlaylist(malo, [tema])).id;
    }""")
    pagina.evaluate("id => { location.hash = '#/lista/' + encodeURIComponent(id); }", lista)
    dato('playlist-tracks').wait_for(timeout=10000)
    pagina.wait_for_timeout(500)
    comprobar('Un título malicioso no se ejecuta', pagina.evaluate("() => window.hackeado === undefined"))
    comprobar('Un título larguísimo no rompe la pantalla', sin_desborde(pagina))

    for ancho, alto in ((360, 740), (390, 844), (1280, 800)):
        pagina.set_viewport_size({'width': ancho, 'height': alto})
        for ruta in ('#/', '#/buscar', '#/biblioteca', '#/biblioteca/descargas', '#/ajustes'):
            pagina.evaluate("r => { location.hash = r; }", ruta)
            pagina.wait_for_timeout(250)
            if not sin_desborde(pagina):
                comprobar(f'Sin desplazamiento horizontal en {ruta} a {ancho} px', False)
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def parte_acciones(p, url):
    """Botones de uso diario: géneros, discos, Me gusta, cola, ajustes, exportar e importar."""
    navegador = p.chromium.launch(channel='msedge')
    contexto, pagina = abrir(navegador, url, viewport={'width': 1280, 'height': 800}, accept_downloads=True)
    dato = pagina.get_by_test_id
    pagina.evaluate("""async () => {
        window.player = (await mod('js/core/player.js')).player;
        window.library = (await mod('js/core/library.js')).library;
        window.ajuste = (await mod('js/core/settings.js')).getSetting;
    }""")

    dato('nav-search').click()
    dato('genre').first.click()
    dato('genre-title').wait_for(timeout=10000)
    pagina.locator('main [data-testid=album-card]').first.wait_for(timeout=25000)
    comprobar('Abrir un género', True, dato('genre-title').inner_text())

    pagina.evaluate("a => { location.hash = '#/disco/' + encodeURIComponent(a); }", ALBUM)
    fila = pagina.locator('main [data-testid=track-row]')
    fila.first.wait_for(timeout=25000)
    comprobar('Abrir un disco', fila.count() == 15, f'{fila.count()} temas')
    fila.first.get_by_test_id('track-play').click()
    comprobar('Suena desde el disco', esperar(pagina, "() => player.playing && player.position > 1", 30), pagina.evaluate("() => player.quality?.label"))

    dato('like').click()
    comprobar('Me gusta', esperar(pagina, "async () => (await library.getLikes()).length === 1", 5))
    antes = pagina.evaluate("() => player.queue.length")
    fila.nth(4).get_by_test_id('track-menu').click()
    dato('menu-queue').click()
    comprobar('Agregar a la cola', esperar(pagina, "n => player.queue.length === n + 1", 5, antes))
    fila.nth(5).get_by_test_id('track-menu').click()
    dato('menu-play-next').click()
    comprobar('Reproducir a continuación', esperar(pagina, "() => player.queue[player.index + 1].id.includes('_06_')", 5), pagina.evaluate("() => player.queue[player.index + 1].id"))

    dato('nav-settings').click()
    dato('streamQuality-high').click()
    comprobar('Cambiar la calidad', esperar(pagina, "() => ajuste('streamQuality') === 'high'", 5))
    posicion = pagina.evaluate("() => player.position")
    dato('eq-toggle').click()
    comprobar('El ecualizador no corta la música', esperar(pagina, "x => ajuste('eqEnabled') && player.playing && player.position > x + 2", 25, posicion))
    dato('key-youtube').fill('clave-de-prueba')
    dato('key-youtube-save').click()
    comprobar('Guardar una clave', esperar(pagina, "() => ajuste('youtubeApiKey') === 'clave-de-prueba'", 5))

    pagina.evaluate("async () => { await library.createPlaylist('Para exportar', await library.getLikes()); }")
    with pagina.expect_download(timeout=10000) as descarga:
        dato('export-library').click()
    archivo = descarga.value.path()
    texto = open(archivo, encoding='utf-8').read()
    comprobar('Exportar la biblioteca', 'Para exportar' in texto)
    comprobar('El archivo exportado no lleva claves', 'clave-de-prueba' not in texto)

    # Otro contexto es como otro equipo: arranca vacío.
    _, otra = abrir(navegador, url, viewport={'width': 1280, 'height': 800})
    otra.get_by_test_id('nav-settings').click()
    otra.get_by_test_id('import-library-input').set_input_files({'name': 'biblioteca.json', 'mimeType': 'application/json', 'buffer': texto.encode()})
    comprobar('Importarla en otro equipo', esperar(otra, """async () => {
        const { library } = await mod('js/core/library.js');
        return (await library.getPlaylists()).some(l => l.name === 'Para exportar') && (await library.getLikes()).length === 1;
    }""", 10))

    muestras = b''.join(struct.pack('<h', int(9000 * math.sin(i * 0.06))) for i in range(44100 * 3))
    wav = b'RIFF' + struct.pack('<I', 36 + len(muestras)) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 44100, 88200, 2, 16) + b'data' + struct.pack('<I', len(muestras)) + muestras
    otra.get_by_test_id('nav-library').click()
    otra.get_by_test_id('tab-local').click()
    otra.get_by_test_id('import-input').set_input_files({'name': 'Yo - Mi tema.wav', 'mimeType': 'audio/wav', 'buffer': wav})
    propia = otra.get_by_test_id('local-list').get_by_test_id('track-row').first
    propia.wait_for(timeout=10000)
    comprobar('Importar un archivo propio', 'Mi tema' in propia.inner_text(), propia.inner_text().replace('\n', ' | '))
    propia.get_by_test_id('track-play').click()
    comprobar('Suena un archivo propio', esperar(otra, "async () => (await mod('js/core/player.js')).player.position > 0.5", 10))
    comprobar('Sin errores de JavaScript', not pagina.errores and not otra.errores, pagina.errores + otra.errores)


def parte_youtube(p, url):
    navegador = p.chromium.launch(channel='msedge')
    _, pagina = abrir(navegador, url, viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    dato = pagina.get_by_test_id
    dato('nav-search').tap()
    dato('search-input').fill('https://www.youtube.com/watch?v=jNQXAC9IVRw')
    dato('import-result').wait_for(timeout=15000)
    comprobar('Pegar un enlace de YouTube', 'Me at the zoo' in dato('import-result').inner_text())
    dato('import-play').tap()
    marco = pagina.locator('#yt-stage iframe')
    marco.wait_for(timeout=20000)
    pagina.wait_for_timeout(1500)
    caja = marco.bounding_box()
    comprobar('El reproductor oficial se ve completo', caja and caja['width'] >= 200 and caja['height'] >= 200, caja)
    comprobar('Nada tapa el video', pagina.evaluate("""() => {
        const f = document.querySelector('#yt-stage iframe'), c = f.getBoundingClientRect();
        return [[.5, .5], [.1, .1], [.9, .9]].every(([x, y]) => document.elementFromPoint(c.left + c.width * x, c.top + c.height * y) === f);
    }"""))
    # El reloj también avanza durante un anuncio: el video empezó cuando la aplicación deja de marcar que está cargando.
    comprobar('El video suena', esperar(pagina, """async () => {
        const { player } = await mod('js/core/player.js');
        return player.playing && !player.loading && player.position > 1;
    }""", 40))
    comprobar('YouTube no ofrece descarga', pagina.evaluate("async () => !(await mod('js/core/player.js')).player.current.downloadable"))
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


def parte_safari(p, url):
    """Motor de Safari con pantalla de iPhone. En Windows no reproduce audio: prueba la interfaz y la compatibilidad."""
    navegador = p.webkit.launch()
    _, pagina = abrir(navegador, url, **p.devices[IPHONE])
    dato = pagina.get_by_test_id
    dato('nav-search').tap()
    dato('search-input').fill('jazz')
    comprobar('Buscar con el motor de Safari', *esperar_fuente(pagina, 'archive'))
    dato('nav-settings').tap()
    dato('eq-ios').wait_for(timeout=5000)
    comprobar('En iPhone se explica por qué no hay ecualizador', True)
    comprobar('Sin desplazamiento horizontal', sin_desborde(pagina))
    comprobar('Sin errores de JavaScript', not pagina.errores, pagina.errores)


PARTES = {
    'fuentes': parte_fuentes,
    'audio': parte_audio,
    'descargas': parte_descargas,
    'biblioteca': parte_biblioteca,
    'pantallas': parte_pantallas,
    'acciones': parte_acciones,
    'youtube': parte_youtube,
    'safari': parte_safari,
}


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    argumentos = argparse.ArgumentParser(description='Prueba SpotyFree de punta a punta.')
    argumentos.add_argument('--url', default='http://localhost:8080/')
    argumentos.add_argument('--parte', choices=PARTES)
    opciones = argumentos.parse_args()

    if opciones.parte:
        with sync_playwright() as p:
            try:
                PARTES[opciones.parte](p, opciones.url)
            except Exception as error:  # un paso que no llega a verse también es un fallo
                comprobar(f'La parte {opciones.parte} se cortó', False, str(error).split('\n')[0])
        return 1 if fallos else 0

    # Cada parte corre en su propio proceso, de a cuatro: con más pedidos juntos, archive.org empieza a demorarse.
    def correr(nombre):
        return subprocess.run([sys.executable, __file__, '--url', opciones.url, '--parte', nombre],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding='utf-8')

    codigo = 0
    with ThreadPoolExecutor(4) as grupo:
        for nombre, resultado in zip(PARTES, grupo.map(correr, PARTES)):
            print(f'\n== {nombre}\n{resultado.stdout.rstrip()}', flush=True)
            codigo = codigo or resultado.returncode
    print('\nTODO BIEN' if codigo == 0 else '\nHAY FALLOS')
    return codigo


if __name__ == '__main__':
    sys.exit(main())
