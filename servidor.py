#!/usr/bin/env python3
"""Servidor local de SpotyFree. Necesita Python 3.8 o más nuevo y nada más.

    python servidor.py                    abre la aplicación en esta computadora
    python servidor.py --red              además deja entrar desde otros equipos de la misma red
    python servidor.py --puerto 9000      usa otro puerto
    python servidor.py --sin-navegador    no abre el navegador
"""
import sys

if sys.version_info < (3, 8):
    sys.exit('SpotyFree necesita Python 3.8 o más nuevo: https://www.python.org/downloads/')

import argparse
import errno
import hashlib
import http.client
import os
import shutil
import socket
import socketserver
import subprocess
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

CARPETA = os.path.dirname(os.path.realpath(__file__))
IDENTIDAD = hashlib.sha256(CARPETA.encode('utf-8', 'replace')).hexdigest()[:16]
PUERTO = 8080
INTENTOS = 20

# Solo se sirven estos tipos. Van escritos acá porque en Windows salen del registro, y otro programa
# puede haber dejado .js como text/plain: con eso el navegador se niega a ejecutar los módulos.
TIPOS = {
    '.css': 'text/css; charset=utf-8',
    '.gif': 'image/gif',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
}


def buscar_archivo(direccion):
    """Ruta en disco del archivo pedido, o None si no existe o no se debe servir."""
    partes = [parte for parte in unquote(urlsplit(direccion).path).split('/') if parte] or ['index.html']
    if any(parte.startswith('.') or any(c in parte for c in '\\:\0') for parte in partes):
        return None
    if os.path.splitext(partes[-1])[1].lower() not in TIPOS:
        return None
    pedida = os.path.join(CARPETA, *partes)
    # La ruta real tiene que ser la pedida, letra por letra. Windows acepta otros nombres para lo mismo
    # (GIT~1 es .git) y no distingue mayúsculas; GitHub Pages sí, y conviene que el error se note acá.
    if os.path.realpath(pedida) != pedida or not os.path.isfile(pedida):
        return None
    return pedida


class Manejador(BaseHTTPRequestHandler):
    server_version = 'SpotyFree'
    sys_version = ''
    protocol_version = 'HTTP/1.1'
    disable_nagle_algorithm = True
    timeout = 60

    def do_GET(self):
        self.responder()

    def do_HEAD(self):
        self.responder()

    def responder(self):
        try:
            ruta = buscar_archivo(self.path)
            archivo = open(ruta, 'rb') if ruta else None
        except (OSError, ValueError):
            archivo = None
        if archivo is None:
            # Primero la respuesta: en Windows, un clic en la ventana deja en pausa todo lo que se imprima.
            self.send_error(404, 'Not Found', 'No existe en SpotyFree.')
            print(f'  No se encontró {self.path[:200]!r}', flush=True)
            return
        with archivo:
            self.send_response(200)
            self.send_header('Content-Type', TIPOS[os.path.splitext(ruta)[1].lower()])
            self.send_header('Content-Length', str(os.fstat(archivo.fileno()).st_size))
            self.end_headers()
            if self.command == 'GET':
                shutil.copyfileobj(archivo, self.wfile)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-SpotyFree', f'{IDENTIDAD} {"red" if self.server.en_red else "local"}')
        super().end_headers()

    def log_message(self, formato, *valores):
        pass


class Servidor(ThreadingHTTPServer):
    # En Windows, reutilizar la dirección deja que dos programas escuchen a la vez en el mismo puerto.
    allow_reuse_address = os.name != 'nt'
    # Python deja esperar solo 5 conexiones. El navegador abre muchas juntas al arrancar y Windows rechaza las que sobran.
    request_queue_size = 128

    def __init__(self, direccion, puerto, en_red):
        self.address_family = socket.AF_INET6 if ':' in direccion else socket.AF_INET
        self.en_red = en_red
        super().__init__((direccion, puerto), Manejador)

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # Sin pasar por HTTPServer, que busca el nombre del equipo en la red y puede demorar varios segundos.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def handle_error(self, request, client_address):
        # El navegador corta conexiones todo el tiempo y no es un error.
        if not isinstance(sys.exc_info()[1], (ConnectionError, socket.timeout)):
            super().handle_error(request, client_address)


def escuchar(puerto, en_red):
    """Abre el puerto y devuelve los servidores que lo atienden. Falla con OSError si está ocupado."""
    servidores = [Servidor('0.0.0.0' if en_red else '127.0.0.1', puerto, en_red)]
    # El navegador prueba localhost primero en ::1. Sin atenderlo, la conexión demora o entra a otro programa.
    try:
        servidores.append(Servidor('::1', puerto, en_red))
    except OSError as error:
        if error.errno in (errno.EADDRINUSE, errno.EACCES):
            servidores[0].server_close()
            raise
    return servidores


def ya_abierto(puerto, en_red):
    """Indica si en ese puerto ya está funcionando SpotyFree desde esta misma carpeta."""
    conexion = http.client.HTTPConnection('127.0.0.1', puerto, timeout=1)
    try:
        conexion.request('HEAD', '/')
        identidad, _, alcance = (conexion.getresponse().getheader('X-SpotyFree') or '').partition(' ')
        return identidad == IDENTIDAD and (alcance == 'red' or not en_red)
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conexion.close()


def iniciar(primero, en_red):
    """Devuelve (servidores, puerto). La lista queda vacía si SpotyFree ya estaba abierto en ese puerto."""
    for puerto in range(primero, min(primero + INTENTOS, 65536)):
        try:
            return escuchar(puerto, en_red), puerto
        except OSError:
            if ya_abierto(puerto, en_red):
                return [], puerto
    sys.exit(f'No hay ningún puerto libre desde el {primero}. Probá con otro: python servidor.py --puerto 9000')


def direccion_en_la_red():
    """Dirección de esta computadora en la red local, o None. No envía nada: solo mira qué conexión usaría."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as prueba:
        try:
            prueba.connect(('192.0.2.1', 9))
            return prueba.getsockname()[0]
        except OSError:
            return None


def sw_desactualizado():
    herramienta = os.path.join(CARPETA, 'herramientas', 'generar_sw.py')
    if not os.path.isfile(herramienta):
        return False
    return subprocess.run([sys.executable, herramienta, '--comprobar'], stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode != 0


def main():
    for salida in (sys.stdout, sys.stderr):
        salida.reconfigure(errors='replace', line_buffering=True)
    parser = argparse.ArgumentParser(description='Abre SpotyFree en esta computadora.')
    parser.add_argument('--red', action='store_true', help='deja entrar desde otros equipos de la misma red')
    parser.add_argument('--puerto', type=int, default=PUERTO, help=f'puerto (por defecto {PUERTO})')
    parser.add_argument('--sin-navegador', action='store_true', help='no abre el navegador')
    opciones = parser.parse_args()
    if not 0 < opciones.puerto < 65536:
        parser.error('el puerto va de 1 a 65535')

    servidores, puerto = iniciar(opciones.puerto, opciones.red)
    # Con localhost y no con 127.0.0.1: YouTube rechaza muchos videos si la página se abre por número de IP.
    direccion = f'http://localhost:{puerto}/'
    print(f'\n  SpotyFree {"está abierto" if servidores else "ya estaba abierto"} en {direccion}\n')
    if puerto != opciones.puerto:
        print(f'  El puerto {opciones.puerto} está ocupado y se usa el {puerto}. El navegador guarda las listas y las\n'
              '  descargas de cada dirección por separado: acá no aparecen las que hayas hecho en la otra.\n')
    if opciones.red:
        ip = direccion_en_la_red()
        if ip:
            print(f'  Desde el teléfono, en la misma red wifi: http://{ip}:{puerto}/\n'
                  '  Así se puede escuchar música, pero no instalar la aplicación ni usarla sin conexión, y YouTube\n'
                  '  rechaza muchos videos. Para todo eso hace falta la dirección https que figura en README.md.\n'
                  '  Si Windows pregunta por el firewall, permití el acceso en redes privadas.\n')
        else:
            print('  No se encontró una red local. Revisá que la computadora esté conectada al wifi.\n')
    if not opciones.sin_navegador:
        # En otro hilo, porque algunos navegadores de Linux no devuelven el control hasta cerrarse.
        apertura = threading.Thread(target=webbrowser.open, args=(direccion,), daemon=True)
        apertura.start()
        if not servidores:
            apertura.join(10)
    if not servidores:
        return
    if sw_desactualizado():
        print('  Hay archivos cambiados que sw.js todavía no registra y el navegador puede mostrar los viejos.\n'
              '  Para actualizarlo: python herramientas/generar_sw.py\n')
    print('  Dejá esta ventana abierta mientras lo uses. Para cerrarlo, cerrá la ventana o apretá Ctrl+C.\n')
    for otro in servidores[1:]:
        threading.Thread(target=otro.serve_forever, daemon=True).start()
    try:
        servidores[0].serve_forever()
    except KeyboardInterrupt:
        print('\n  SpotyFree se cerró.')
    finally:
        for servidor in servidores:
            servidor.server_close()


if __name__ == '__main__':
    main()
