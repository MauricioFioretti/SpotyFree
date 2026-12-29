#!/usr/bin/env python3
"""Actualiza en sw.js la lista de archivos de la aplicación y su versión.

Hay que correrlo antes de cada publicación. Si no, quien ya tenga la aplicación
instalada sigue viendo la versión anterior.

    python herramientas/generar_sw.py               reescribe sw.js
    python herramientas/generar_sw.py --comprobar   no escribe; sale con error si está desactualizado
"""
import argparse
import hashlib
import re
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
SW = RAIZ / 'sw.js'
SUELTOS = ('index.html', 'manifest.webmanifest')
CARPETAS = ('css', 'js', 'icons')

# Los de texto se calculan con saltos de línea LF, para que dé lo mismo en Windows y en Linux.
# La misma lista está en sw.js.
DE_TEXTO = {'.css', '.html', '.js', '.json', '.svg', '.txt', '.webmanifest'}
BINARIOS = {'.gif', '.ico', '.jpeg', '.jpg', '.png', '.webp', '.woff', '.woff2'}

BLOQUE = re.compile(r'(// <generado>[^\n]*\n).*?(// </generado>)', re.DOTALL)


def leer(ruta):
    datos = ruta.read_bytes()
    return datos.replace(b'\r\n', b'\n') if ruta.suffix.lower() in DE_TEXTO else datos


def huella(datos):
    return hashlib.sha256(datos).hexdigest()[:16]


def listar():
    """Archivos de la aplicación como pares (ruta relativa con /, huella), siempre en el mismo orden."""
    rutas = [RAIZ / nombre for nombre in SUELTOS]
    for carpeta in CARPETAS:
        rutas += [ruta for ruta in (RAIZ / carpeta).rglob('*') if ruta.is_file()]
    archivos = []
    for ruta in rutas:
        relativa = ruta.relative_to(RAIZ)
        if any(parte.startswith('.') for parte in relativa.parts):
            continue
        # Un temporal que no se publica daría 404 e impediría instalar la aplicación.
        if ruta.suffix.lower() not in DE_TEXTO | BINARIOS:
            print(f'Aviso: se omite {relativa.as_posix()}', file=sys.stderr)
            continue
        archivos.append((relativa.as_posix(), huella(leer(ruta))))
    return sorted(archivos)


def generar(actual):
    """Texto que debería tener sw.js y su versión."""
    archivos = listar()
    codigo = BLOQUE.sub('', actual)
    version = huella('\n'.join([codigo, *map(' '.join, archivos)]).encode('utf-8'))
    lineas = [f"const VERSION = '{version}';", 'const ARCHIVOS = [']
    lineas += [f"  ['{ruta}', '{valor}']," for ruta, valor in archivos]
    lineas.append('];')
    nuevo = BLOQUE.sub(lambda m: m.group(1) + '\n'.join(lineas) + '\n' + m.group(2), actual)
    return nuevo, version, len(archivos)


def main():
    parser = argparse.ArgumentParser(description='Actualiza la lista de archivos y la versión de sw.js.')
    parser.add_argument('--comprobar', action='store_true',
                        help='no escribe; sale con error si sw.js está desactualizado')
    opciones = parser.parse_args()

    faltan = [nombre for nombre in SUELTOS + ('sw.js',) if not (RAIZ / nombre).is_file()]
    if faltan:
        sys.exit(f'Error: falta {", ".join(faltan)}')
    en_disco = SW.read_bytes()
    actual = en_disco.replace(b'\r\n', b'\n').decode('utf-8')
    if len(BLOQUE.findall(actual)) != 1:
        sys.exit('Error: sw.js tiene que tener un solo bloque entre // <generado> y // </generado>')

    nuevo, version, cantidad = generar(actual)
    if nuevo == actual:
        print(f'sw.js está al día: versión {version}, {cantidad} archivos')
    elif opciones.comprobar:
        sys.exit('sw.js está desactualizado. Correr: python herramientas/generar_sw.py')
    else:
        print(f'sw.js actualizado: versión {version}, {cantidad} archivos')
    if not opciones.comprobar and nuevo.encode('utf-8') != en_disco:
        SW.write_bytes(nuevo.encode('utf-8'))


if __name__ == '__main__':
    main()
