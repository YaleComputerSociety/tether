#!/bin/bash
# Creates or updates the single Tether VM. Safe to rerun: existing resources and
# secrets are kept. A redeploy restarts the VM, about two minutes of downtime.
set -euo pipefail
cd "$(dirname "$0")/.."

project=yalies region=us-central1 zone=us-central1-a host=tether.yalies.io
sa=tether-vm@$project.iam.gserviceaccount.com
repo=$region-docker.pkg.dev/$project/tether
g() { gcloud --project "$project" --quiet "$@"; }
exists() { g "$@" >/dev/null 2>&1; }

# Secrets. Values travel over stdin and are never printed.
if ! exists secrets describe tether-signing-key; then
  key=$(sed -n 's/^SIGNING_KEY=//p' .env)
  [ -n "$key" ] || { echo 'No SIGNING_KEY in .env'; exit 1; }
  printf %s "$key" | g secrets create tether-signing-key --data-file=-
fi
# Plaintext is for the Yalies backend. Tether only ever gets the hash.
if ! exists secrets describe tether-yalies-api-key; then
  printf 'tether_%s' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')" |
    g secrets create tether-yalies-api-key --data-file=-
fi
hash=$(g secrets versions access latest --secret tether-yalies-api-key |
  shasum -a 256 | cut -d' ' -f1)

# The VM identity reads only its own secrets and images.
exists iam service-accounts describe "$sa" ||
  g iam service-accounts create tether-vm --display-name 'Tether VM'
exists artifacts repositories describe tether --location $region ||
  g artifacts repositories create tether --location $region \
    --repository-format docker
grant() {
  for _ in 1 2 3 4 5 6; do
    "$@" --member "serviceAccount:$sa" >/dev/null 2>&1 && return
    sleep 5 # A new service account takes a moment to become grantable.
  done
  "$@" --member "serviceAccount:$sa" >/dev/null
}
for name in tether-signing-key yalies-tether-client-secret; do
  grant g secrets add-iam-policy-binding $name \
    --role roles/secretmanager.secretAccessor
done
grant gcloud --quiet --project yalemoji secrets add-iam-policy-binding \
  yalemoji-tether-api-key --role roles/secretmanager.secretAccessor
grant g artifacts repositories add-iam-policy-binding tether \
  --location $region --role roles/artifactregistry.reader

# Only the files the image needs leave this machine. .env never does.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"
cp -R Dockerfile package.json src sdk public "$work/src/"
tag=$repo/tether:$(date -u +%Y%m%d-%H%M%S)
g builds submit "$work/src" --tag "$tag" --suppress-logs
image=$repo/tether@$(g artifacts docker images describe "$tag" \
  --format='value(image_summary.digest)')

# A dedicated network: web ports only, no public SSH.
exists compute networks describe tether ||
  g compute networks create tether --subnet-mode auto
exists compute firewall-rules describe tether-web ||
  g compute firewall-rules create tether-web --network tether \
    --allow tcp:80,tcp:443 --source-ranges 0.0.0.0/0
exists compute addresses describe tether --region $region ||
  g compute addresses create tether --region $region
ip=$(g compute addresses describe tether --region $region \
  --format='value(address)')
exists compute disks describe tether-data --zone $zone ||
  g compute disks create tether-data --zone $zone --size 10GB \
    --type pd-balanced

cat >"$work/env" <<ENV
NODE_ENV=production
PORT=4000
PUBLIC_URL=https://$host
YALIES_API_URL=https://api.yalies.io
COURSETABLE_URL=https://api.coursetable.com
COURSETABLE_SCOPES=${COURSETABLE_SCOPES:-}
DB_PATH=/data/tether.sqlite
SESSION_SECONDS=3600
YALIES_API_KEY_HASH=$hash
ENV
files=startup-script=deploy/startup.sh,env=$work/env,caddyfile=Caddyfile
values=project=$project,image=$image,host=$host,enable-oslogin=TRUE

if exists compute instances describe tether --zone $zone; then
  g compute instances add-metadata tether --zone $zone \
    --metadata "$values" --metadata-from-file "$files"
  g compute instances stop tether --zone $zone
  g compute instances start tether --zone $zone
else
  g compute instances create tether --zone $zone --machine-type e2-micro \
    --image-family debian-12 --image-project debian-cloud \
    --boot-disk-size 20GB --network tether --address "$ip" \
    --service-account "$sa" --scopes cloud-platform \
    --disk name=tether-data,device-name=data,auto-delete=no \
    --deletion-protection \
    --metadata "$values" --metadata-from-file "$files"
fi
echo "Image: $image"
echo "DNS:   $host  A  $ip  (DNS only, not proxied)"
