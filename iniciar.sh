#!/bin/sh
# Abre SpotyFree en Mac y Linux. Acepta las mismas opciones que servidor.py:
#   sh iniciar.sh --red

carpeta=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1

for python in python3 python; do
  if "$python" -c 'import sys; sys.exit(sys.version_info < (3, 8))' >/dev/null 2>&1; then
    exec "$python" "$carpeta/servidor.py" "$@"
  fi
done

cat <<'FIN'

  SpotyFree necesita Python 3.8 o más nuevo y no se encontró en esta computadora.

  Mac:             https://www.python.org/downloads/
  Debian, Ubuntu:  sudo apt install python3
  Fedora:          sudo dnf install python3

  Después de instalarlo, volvé a ejecutar: sh iniciar.sh

FIN
exit 1
