#!/bin/sh
set -eu

echo "Recolectando archivos estáticos con WhiteNoise..."
python manage.py collectstatic --noinput

echo "Aplicando migraciones en base de datos PostgreSQL..."
python manage.py migrate --noinput

echo "Verificando roles base de la aplicación..."
python manage.py ensure_roles

echo "Iniciando Gunicorn WSGI en puerto ${PORT:-8000}..."
exec gunicorn config.wsgi:application \
  --bind 0.0.0.0:${PORT:-8000} \
  --workers "${GUNICORN_WORKERS:-1}" \
  --threads "${GUNICORN_THREADS:-4}" \
  --timeout "${GUNICORN_TIMEOUT:-120}"
