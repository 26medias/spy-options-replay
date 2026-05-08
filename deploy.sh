#!/usr/bin/env bash
# Deploy spy-options-replay.
#
#   ./deploy.sh --api          # Cloud Function (gen2) at $REGION/$FUNCTION_NAME
#   ./deploy.sh --frontend     # Vite build → gs://$GCP_DEPLOY_BUCKET
#   ./deploy.sh --api --frontend
#
# --api also rewrites frontend/.env's VITE_API_BASE to the new function URL,
# so a follow-up --frontend bakes in the fresh endpoint.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"

FUNCTION_NAME="${FUNCTION_NAME:-findata-api}"
REGION="${REGION:-us-central1}"
RUNTIME="${RUNTIME:-nodejs22}"
GCP_PROJECT_FLAG=()
[[ -n "${GCP_PROJECT:-}" ]] && GCP_PROJECT_FLAG=(--project "$GCP_PROJECT")

usage() {
    cat <<EOF >&2
Usage: $(basename "$0") [--api] [--frontend]

Targets:
  --api        Deploy backend as a Google Cloud Function (gen2, $RUNTIME, $REGION).
               Reads MASSIVE_API_KEY (and optional CORS_ORIGIN) from backend/.env.
               Writes the deployed URL to frontend/.env as VITE_API_BASE.
  --frontend   Build the Vite frontend and rsync dist/ to gs://\$GCP_DEPLOY_BUCKET.

Env overrides: FUNCTION_NAME, REGION, RUNTIME, GCP_PROJECT
EOF
    exit 1
}

require() {
    command -v "$1" >/dev/null 2>&1 || { echo "missing required command: $1" >&2; exit 1; }
}

# Read a KEY=value from a .env file without sourcing it (avoids exporting
# unrelated keys into the deploy environment, and tolerates surrounding quotes).
env_get() {
    local file="$1" key="$2" line value
    [[ -f "$file" ]] || return 1
    line="$(/usr/bin/grep -E "^[[:space:]]*${key}=" "$file" | tail -1)" || true
    [[ -n "$line" ]] || return 1
    value="${line#*=}"
    value="${value%$'\r'}"
    # Strip a single pair of surrounding single or double quotes
    [[ "$value" == \"*\" ]] && value="${value:1:${#value}-2}"
    [[ "$value" == \'*\' ]] && value="${value:1:${#value}-2}"
    printf '%s' "$value"
}

# Update or append KEY=value in a .env file (in-place, no backup left behind).
env_set() {
    local file="$1" key="$2" value="$3" tmp
    tmp="$(mktemp)"
    if [[ -f "$file" ]] && /usr/bin/grep -qE "^[[:space:]]*${key}=" "$file"; then
        /usr/bin/awk -v k="$key" -v v="$value" '
            BEGIN { re = "^[[:space:]]*" k "=" }
            $0 ~ re { print k "=" v; next }
            { print }
        ' "$file" > "$tmp"
    else
        [[ -f "$file" ]] && cat "$file" > "$tmp"
        printf '%s=%s\n' "$key" "$value" >> "$tmp"
    fi
    mv "$tmp" "$file"
}

deploy_api() {
    require gcloud
    require npm

    local key cors
    if ! key="$(env_get "$BACKEND/.env" MASSIVE_API_KEY)" || [[ -z "$key" ]]; then
        echo "MASSIVE_API_KEY not found in $BACKEND/.env" >&2
        exit 1
    fi
    cors="$(env_get "$BACKEND/.env" CORS_ORIGIN || true)"
    [[ -z "$cors" ]] && cors='*'

    echo "==> Installing backend deps (so the buildpack has a lockfile match)"
    (cd "$BACKEND" && npm install --no-audit --no-fund --silent)

    echo "==> Deploying $FUNCTION_NAME (gen2, $RUNTIME, $REGION)"
    # ^|^ delimiter lets values contain commas safely.
    gcloud functions deploy "$FUNCTION_NAME" \
        "${GCP_PROJECT_FLAG[@]}" \
        --gen2 \
        --runtime="$RUNTIME" \
        --region="$REGION" \
        --source="$BACKEND" \
        --entry-point=handler \
        --trigger-http \
        --allow-unauthenticated \
        --set-env-vars="^|^MASSIVE_API_KEY=${key}|CORS_ORIGIN=${cors}"

    local url
    url="$(gcloud functions describe "$FUNCTION_NAME" \
        "${GCP_PROJECT_FLAG[@]}" \
        --gen2 --region="$REGION" \
        --format='value(serviceConfig.uri)')"
    if [[ -z "$url" ]]; then
        echo "deploy succeeded but could not read function URL" >&2
        exit 1
    fi

    echo "==> Function URL: $url"
    env_set "$FRONTEND/.env" VITE_API_BASE "$url"
    echo "==> Wrote VITE_API_BASE=$url to $FRONTEND/.env"
}

deploy_frontend() {
    require gcloud
    require npm

    local bucket
    if ! bucket="$(env_get "$FRONTEND/.env" GCP_DEPLOY_BUCKET)" || [[ -z "$bucket" ]]; then
        echo "GCP_DEPLOY_BUCKET not found in $FRONTEND/.env" >&2
        exit 1
    fi

    echo "==> Building frontend (VITE_API_BASE=$(env_get "$FRONTEND/.env" VITE_API_BASE || echo '<unset>'))"
    (cd "$FRONTEND" && npm install --no-audit --no-fund --silent && npm run build)

    echo "==> Syncing $FRONTEND/dist → gs://$bucket"
    gcloud storage rsync "$FRONTEND/dist" "gs://$bucket" \
        "${GCP_PROJECT_FLAG[@]}" \
        --recursive \
        --delete-unmatched-destination-objects

    # index.html is unhashed — keep it uncached so deploys propagate immediately.
    # Vite-emitted assets/* are content-hashed and safe to cache long-term.
    echo "==> Setting cache-control on index.html and hashed assets"
    gcloud storage objects update "gs://$bucket/index.html" \
        "${GCP_PROJECT_FLAG[@]}" \
        --cache-control='no-cache, max-age=0' >/dev/null
    if gcloud storage ls "gs://$bucket/assets/" "${GCP_PROJECT_FLAG[@]}" >/dev/null 2>&1; then
        gcloud storage objects update "gs://$bucket/assets/**" \
            "${GCP_PROJECT_FLAG[@]}" \
            --cache-control='public, max-age=31536000, immutable' >/dev/null
    fi

    echo "==> Frontend deployed → https://$bucket/"
}

(( $# == 0 )) && usage

do_api=0
do_front=0
for arg in "$@"; do
    case "$arg" in
        --api)      do_api=1 ;;
        --frontend) do_front=1 ;;
        -h|--help)  usage ;;
        *) echo "unknown arg: $arg" >&2; usage ;;
    esac
done

if (( do_api ));   then deploy_api;      fi
if (( do_front )); then deploy_frontend; fi
