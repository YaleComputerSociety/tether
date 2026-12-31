#!/usr/bin/env bash
# Releases an image to Cloud Run. CI runs this on every merge to main.
# The new revision starts without traffic, runs its migrations and must pass a health
# check before students reach it. If anything fails, the current release keeps serving.
set -euo pipefail
image=$1
export CLOUDSDK_CORE_PROJECT=yalies CLOUDSDK_RUN_REGION=us-central1

field() { gcloud run services describe tether --format=json | jq -r "$1"; }
healthy() { # url revision
  for _ in {1..20}; do
    [ "$(curl -s -m 10 "$1/health" | jq -r .revision 2>/dev/null)" = "$2" ] && return
    sleep 3
  done
  echo "$1 is not serving a healthy $2" >&2
  return 1
}

previous=$(field '.status.traffic[] | select(.percent == 100) | .revisionName')

gcloud run deploy tether --quiet --image "$image" --no-traffic --tag candidate \
  --service-account tether-run@yalies.iam.gserviceaccount.com \
  --min-instances 1 --max-instances 5 --cpu 1 --memory 512Mi --port 4000 \
  --network default --subnet default --vpc-egress private-ranges-only \
  --startup-probe httpGet.path=/health,periodSeconds=2,timeoutSeconds=2,failureThreshold=30 \
  --set-secrets "$(paste -sd, - <<'SECRETS'
DATABASE_URL=tether-database-url:latest
SIGNING_KEY=tether-signing-key:latest
YALIES_TETHER_CLIENT_SECRET=yalies-tether-client-secret:latest
YALEMOJI_API_KEY=projects/957172655899/secrets/yalemoji-tether-api-key:latest
SECRETS
)"

revision=$(field .status.latestReadyRevisionName)
[ "$revision" = "$(field .status.latestCreatedRevisionName)" ]
healthy "$(field '.status.traffic[] | select(.tag == "candidate") | .url')" "$revision"

gcloud run services update-traffic tether --quiet --to-revisions "$revision=100"
if ! healthy "$(field .status.url)" "$revision"; then
  gcloud run services update-traffic tether --quiet --to-revisions "$previous=100"
  exit 1
fi
echo "Released $revision (was $previous)"
