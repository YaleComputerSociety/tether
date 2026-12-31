#!/usr/bin/env bash
# One-time, repeatable setup so GitHub Actions can deploy main without stored keys.
# Requires a Google Cloud project owner (gcloud, cloud-sql-proxy, psql) and a
# repository admin (gh). Existing secrets and data are never replaced.
set -euo pipefail
export CLOUDSDK_CORE_PROJECT=yalies CLOUDSDK_RUN_REGION=us-central1 CLOUDSDK_CORE_DISABLE_PROMPTS=1
repo=YaleComputerSociety/tether
sql=yalies-sql-prod
runtime=tether-run@yalies.iam.gserviceaccount.com
deployer=tether-deploy@yalies.iam.gserviceaccount.com
repo_id=$(gh api "repos/$repo" --jq .id)
number=$(gcloud projects describe yalies --format='value(projectNumber)')
pool=projects/$number/locations/global/workloadIdentityPools/github

exists() { "$@" >/dev/null 2>&1; }
retry() { # IAM can take a minute to recognize a new account.
  for _ in {1..12}; do
    "$@" >/dev/null 2>&1 && return
    sleep 5
  done
  "$@" >/dev/null
}

# Two identities: one the app runs as, one CI deploys with.
for account in tether-run tether-deploy; do
  exists gcloud iam service-accounts describe "$account@yalies.iam.gserviceaccount.com" ||
    gcloud iam service-accounts create "$account"
done

# Its own database on the Yalies server, with a login that owns nothing else. A
# temporary admin creates them because `gcloud sql users create` makes admins.
if ! exists gcloud secrets describe tether-database-url; then
  password=$(openssl rand -hex 32) admin_password=$(openssl rand -hex 32)
  gcloud sql users create tether-setup --instance $sql --password "$admin_password"
  cloud-sql-proxy --gcloud-auth --port 6543 "yalies:us-central1:$sql" >/dev/null 2>&1 &
  proxy=$!
  trap 'kill $proxy; gcloud sql users delete tether-setup --instance $sql' EXIT
  export PGPASSWORD=$admin_password PGHOST=127.0.0.1 PGPORT=6543 PGUSER=tether-setup PGDATABASE=postgres
  for _ in {1..20}; do pg_isready -q && break || sleep 1; done
  psql -qX -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE tether LOGIN PASSWORD '$password';
GRANT tether TO "tether-setup" WITH SET TRUE;
CREATE DATABASE tether OWNER tether;
SET ROLE tether;
REVOKE ALL ON DATABASE tether FROM PUBLIC;
RESET ROLE;
REVOKE tether FROM "tether-setup" GRANTED BY "tether-setup";
SQL
  ip=$(gcloud sql instances describe $sql --format=json |
    jq -r '.ipAddresses[] | select(.type == "PRIVATE") | .ipAddress')
  printf 'postgres://tether:%s@%s:5432/tether?sslmode=require' "$password" "$ip" |
    gcloud secrets create tether-database-url --data-file=-
fi

for secret in tether-database-url tether-signing-key yalies-tether-client-secret; do
  retry gcloud secrets add-iam-policy-binding $secret \
    --member "serviceAccount:$runtime" --role roles/secretmanager.secretAccessor
done
retry gcloud --project yalemoji secrets add-iam-policy-binding yalemoji-tether-api-key \
  --member "serviceAccount:$runtime" --role roles/secretmanager.secretAccessor

# A placeholder so that every real release, including the first, goes through CI.
exists gcloud run services describe tether ||
  gcloud run deploy tether --image us-docker.pkg.dev/cloudrun/container/hello \
    --service-account $runtime --allow-unauthenticated

# CI may update this one service, push to this one repository and act as the app.
exists gcloud artifacts repositories describe tether --location us-central1 ||
  gcloud artifacts repositories create tether --location us-central1 --repository-format docker
retry gcloud run services add-iam-policy-binding tether \
  --member "serviceAccount:$deployer" --role roles/run.developer
retry gcloud artifacts repositories add-iam-policy-binding tether --location us-central1 \
  --member "serviceAccount:$deployer" --role roles/artifactregistry.writer
retry gcloud iam service-accounts add-iam-policy-binding $runtime \
  --member "serviceAccount:$deployer" --role roles/iam.serviceAccountUser

# Only this workflow, on main, in the production environment, can sign in as CI.
action=create-oidc
exists gcloud iam workload-identity-pools providers describe tether-main \
  --workload-identity-pool github --location global && action=update-oidc
gcloud iam workload-identity-pools providers $action tether-main \
  --workload-identity-pool github --location global \
  --issuer-uri https://token.actions.githubusercontent.com \
  --attribute-mapping 'google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition "assertion.repository_id == '$repo_id' && assertion.ref == 'refs/heads/main' && assertion.environment == 'production' && assertion.workflow_ref == '$repo/.github/workflows/ci.yml@refs/heads/main'"
retry gcloud iam service-accounts add-iam-policy-binding $deployer \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/$pool/attribute.repository_id/$repo_id"

# Leave an existing environment alone so reviewers added later are kept.
exists gh api "repos/$repo/environments/production" ||
  gh api -X PUT "repos/$repo/environments/production" --input - >/dev/null \
    <<<'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
policies=repos/$repo/environments/production/deployment-branch-policies
gh api "$policies" --jq '.branch_policies[].name' | grep -qx main ||
  gh api -X POST "$policies" -f name=main >/dev/null
gh variable set GCP_WIF_PROVIDER --repo $repo --env production --body "$pool/providers/tether-main"
gh variable set GCP_DEPLOY_ACCOUNT --repo $repo --env production --body $deployer
echo 'Ready. Merging to main deploys.'
