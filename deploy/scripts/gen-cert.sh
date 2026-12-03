#!/usr/bin/env bash
# Self-signed certificate: CN and SAN contain the host name, and the SAN also contains the IP.
#   VM1:    sudo ./deploy/scripts/gen-cert.sh bscs25083-web    192.168.83.10 /etc/ssl/lab
#   Docker:       ./deploy/scripts/gen-cert.sh bscs25083-docker 192.168.83.30 ./docker/certs
# (run the Docker one from the repo root, or pass ./certs when you are inside docker/)
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <hostname> <ip> <output-dir>" >&2
  exit 1
fi
HOST="$1"; IP="$2"; OUT="$3"

mkdir -p "$OUT"
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout "$OUT/web.key" -out "$OUT/web.crt" \
  -subj "/CN=${HOST}" \
  -addext "subjectAltName=DNS:${HOST},IP:${IP}"
chmod 600 "$OUT/web.key"

openssl x509 -in "$OUT/web.crt" -noout -subject -issuer -dates -ext subjectAltName
