#!/bin/bash
# Runs as root on every boot of the Tether VM. Values come from instance metadata,
# secrets from Secret Manager. Never print secrets: this output is logged.
set -euo pipefail
meta() {
  curl -sf -H 'Metadata-Flavor: Google' \
    "http://metadata.google.internal/computeMetadata/v1/instance/attributes/$1"
}
secret() {
  gcloud secrets versions access latest --project "$1" --secret "$2"
}

if ! command -v docker >/dev/null || ! command -v caddy >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  # Caddy starts only once DNS points here, so do not start it on install.
  ln -sf /dev/null /etc/systemd/system/caddy.service
  apt-get install -yq docker.io caddy unattended-upgrades
  rm /etc/systemd/system/caddy.service
  systemctl daemon-reload
fi

disk=/dev/disk/by-id/google-data
mkdir -p /mnt/data
# Format only a blank disk. blkid exits 2 when it finds no filesystem.
status=0
blkid -p "$disk" >/dev/null || status=$?
if [ "$status" = 2 ]; then mkfs.ext4 -q "$disk"; fi
mountpoint -q /mnt/data || mount "$disk" /mnt/data
mkdir -p /mnt/data/tether
chown 1000:1000 /mnt/data/tether
chmod 700 /mnt/data/tether

project=$(meta project)
image=$(meta image)
umask 077
{
  meta env
  echo
  echo "SIGNING_KEY=$(secret "$project" tether-signing-key)"
  echo "YALIES_TETHER_CLIENT_SECRET=$(secret "$project" yalies-tether-client-secret)"
  echo "YALEMOJI_API_KEY=$(secret yalemoji yalemoji-tether-api-key)"
} >/run/tether.env

gcloud auth print-access-token |
  docker login -u oauth2accesstoken --password-stdin "https://${image%%/*}" 2>/dev/null
docker pull -q "$image"
docker rm -f tether 2>/dev/null || true
docker run -d --name tether --restart always --env-file /run/tether.env \
  -v /mnt/data/tether:/data -p 127.0.0.1:4000:4000 "$image"
rm /run/tether.env
docker logout "https://${image%%/*}"
docker image prune -af >/dev/null

for _ in $(seq 30); do
  curl -sf localhost:4000/healthz >/dev/null && break
  sleep 1
done
curl -sf localhost:4000/healthz >/dev/null && echo "TETHER healthy $image" ||
  { echo 'TETHER unhealthy'; docker logs --tail 20 tether; }

umask 022
meta caddyfile >/etc/caddy/Caddyfile
host=$(meta host)
ip=$(curl -sf -H 'Metadata-Flavor: Google' \
  http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)
# Requesting a certificate before DNS is ready would burn Let's Encrypt attempts.
echo "TETHER waiting for $host to resolve to $ip"
until getent ahostsv4 "$host" | grep -q "^$ip "; do sleep 20; done
systemctl enable caddy
systemctl restart caddy
echo "TETHER serving https://$host"
