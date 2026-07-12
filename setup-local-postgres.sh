#!/usr/bin/env bash
#
# setup-local-postgres.sh
# -----------------------------------------------------------------------------
# Provision a clean, reboot-persistent local Postgres (Docker) for dev/test and
# configure this project's database + backend/.env against it.
#
#   * Removes the discontinued `temp` stack (Milvus/MinIO/etcd/Postgres) + its
#     volumes, backing up the Postgres databases first as a safety net.
#   * Creates a shared `dev-postgres` instance (postgres:16, restart: always)
#     on :5432 under ~/dev-postgres/ — reuse it for any local project by adding
#     more roles/databases (see the "PROJECT SETUP" section for the pattern).
#   * Creates the `app` role + `stock` database, seeds the watchlists, and writes
#     POSTGRES_CONN into backend/.env.
#
# Idempotent: safe to re-run. No sudo required (uses your docker group access).
# Credentials below are LOCALHOST-DEV ONLY — change them if you like.
# -----------------------------------------------------------------------------
set -euo pipefail

# Must run as your normal (docker-group) user. Running as root/sudo makes
# backend/.env and ~/dev-postgres root-owned, which breaks the app.
if [[ ${EUID:-$(id -u)} -eq 0 ]]; then
    echo "ERROR: do NOT run with sudo/root — run as your normal user (you're in the docker group)." >&2
    exit 1
fi

# ---- config ----------------------------------------------------------------
INSTANCE_DIR="$HOME/dev-postgres"        # shared local Postgres lives here
CONTAINER="dev-postgres"
IMAGE="postgres:16"
PORT=5432
VOLUME="dev_pgdata"
SUPERUSER="postgres"
SUPERPASS="postgres"                     # superuser for the shared instance (localhost only)

APP_USER="app"
APP_PASS="local_dev_pw"                  # this project's role password (localhost only)
APP_DB="stock"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_ENV="$SCRIPT_DIR/backend/.env"
CONN="postgresql://${APP_USER}:${APP_PASS}@localhost:${PORT}/${APP_DB}"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

# update-or-append KEY=value in an env file (comments any pre-existing key line)
env_set() {
    local file="$1" key="$2" val="$3" tmp
    tmp="$(mktemp)"
    if [[ -f "$file" ]] && grep -qE "^[[:space:]]*${key}=" "$file"; then
        awk -v k="$key" -v v="$val" 'BEGIN{re="^[[:space:]]*" k "="} $0 ~ re {print k "=" v; next} {print}' "$file" > "$tmp"
    else
        [[ -f "$file" ]] && cat "$file" > "$tmp"
        printf '%s=%s\n' "$key" "$val" >> "$tmp"
    fi
    # write in place so the file keeps its existing owner/permissions (mv would
    # replace it with a fresh temp file owned by whoever ran the script)
    cat "$tmp" > "$file"
    rm -f "$tmp"
}

command -v docker >/dev/null || { echo "docker not found" >&2; exit 1; }

# ---- 1. drop the discontinued `temp` stack (Milvus/MinIO/etcd/Postgres) -----
TEMP_COMPOSE="$HOME/temp/docker-compose.yml"
if docker ps -a --format '{{.Names}}' | grep -qx temp-postgres-1; then
    BK="$HOME/temp-postgres-backup-$(date +%Y%m%d-%H%M%S).sql"
    say "Backing up temp-postgres-1 databases -> $BK (safety net)"
    if docker exec temp-postgres-1 pg_dumpall -U interview > "$BK" 2>/dev/null; then
        echo "    backup written ($(wc -c < "$BK") bytes)"
    else
        rm -f "$BK"; echo "    (could not back up — container may be stopped; continuing)"
    fi
fi
say "Removing the discontinued 'temp' stack (Milvus/MinIO/etcd/Postgres) + its volumes"
if [[ -f "$TEMP_COMPOSE" ]]; then
    docker compose -f "$TEMP_COMPOSE" down -v --remove-orphans || true
else
    # fallback: remove every container/volume labelled with the `temp` compose project
    ids="$(docker ps -aq --filter 'label=com.docker.compose.project=temp' || true)"
    [[ -n "$ids" ]] && docker rm -f $ids >/dev/null || true
    vols="$(docker volume ls -q --filter 'label=com.docker.compose.project=temp' || true)"
    [[ -n "$vols" ]] && docker volume rm $vols >/dev/null 2>&1 || true
fi
echo "    temp stack removed"

# ---- 2. shared dev-postgres instance (restart: always) ---------------------
say "Creating shared Postgres instance at $INSTANCE_DIR (restart: always, :$PORT)"
mkdir -p "$INSTANCE_DIR"
cat > "$INSTANCE_DIR/docker-compose.yml" <<YML
services:
  postgres:
    image: ${IMAGE}
    container_name: ${CONTAINER}
    restart: always
    environment:
      POSTGRES_USER: ${SUPERUSER}
      POSTGRES_PASSWORD: ${SUPERPASS}
    ports:
      - "${PORT}:5432"
    volumes:
      - ${VOLUME}:/var/lib/postgresql/data
volumes:
  ${VOLUME}:
YML
docker compose -f "$INSTANCE_DIR/docker-compose.yml" up -d

# Poll a real authenticated query (not just pg_isready): the official image runs a
# temporary server during first-boot init, so pg_isready can report ready a moment
# before the real socket is up. A successful SELECT means the post-init server is live.
say "Waiting for Postgres to accept connections"
for i in $(seq 1 60); do
    if docker exec -e PGPASSWORD="$SUPERPASS" "$CONTAINER" psql -U "$SUPERUSER" -tAc 'SELECT 1' >/dev/null 2>&1; then echo "    ready"; break; fi
    sleep 1
    [[ $i -eq 60 ]] && { echo "Postgres did not become ready" >&2; exit 1; }
done

# ---- 3. PROJECT SETUP: role + database -------------------------------------
# (Reuse this block's pattern for other local projects with a different USER/DB.)
say "Creating role '$APP_USER' and database '$APP_DB'"
docker exec -e PGPASSWORD="$SUPERPASS" "$CONTAINER" psql -U "$SUPERUSER" -tc \
    "SELECT 1 FROM pg_roles WHERE rolname='$APP_USER'" | grep -q 1 \
  || docker exec -e PGPASSWORD="$SUPERPASS" "$CONTAINER" psql -U "$SUPERUSER" -c \
    "CREATE ROLE $APP_USER LOGIN PASSWORD '$APP_PASS'"
docker exec -e PGPASSWORD="$SUPERPASS" "$CONTAINER" psql -U "$SUPERUSER" -tc \
    "SELECT 1 FROM pg_database WHERE datname='$APP_DB'" | grep -q 1 \
  || docker exec -e PGPASSWORD="$SUPERPASS" "$CONTAINER" createdb -U "$SUPERUSER" -O "$APP_USER" "$APP_DB"

# ---- 4. schema + seed the watchlists ---------------------------------------
say "Creating watchlists schema and seeding sector lists"
docker exec -i -e PGPASSWORD="$APP_PASS" "$CONTAINER" psql -U "$APP_USER" -d "$APP_DB" -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS watchlists (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    symbols    JSONB NOT NULL DEFAULT '[]',
    position   INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO watchlists (id,name,symbols,position) VALUES
    ('51689a2e-9200-4044-b1ba-40145d7447d2','AI Cloud','["MSFT","AMZN","GOOG","GOOGL","META","ORCL","IBM","BABA","BIDU","DOCN","NET"]'::jsonb,0),
    ('ed76e33c-de99-4858-8799-4e4586620c10','AI Neocloud & Miners','["CRWV","NBIS","IREN","APLD","CORZ","WULF","CIFR","HUT","CLSK","BTDR"]'::jsonb,1),
    ('186d1d51-f027-4a97-bdd2-7a9845c9c0cb','AI Chips & Accelerators','["NVDA","AMD","AVGO","MRVL","INTC","QCOM","ARM","MPWR","RMBS"]'::jsonb,2),
    ('9004e768-e484-49c2-bbde-efcfe7d1d68f','Foundry / Memory / Storage','["TSM","MU","WDC","SNDK","STX","GFS","UMC"]'::jsonb,3),
    ('98fed1b2-d4bb-42f6-885e-aac65ce7358e','Semi Equip / EDA / Test','["ASML","AMAT","LRCX","KLAC","TER","ONTO","FORM","CAMT","NVMI","COHU","ACLS","ENTG","MKSI","AEIS","SNPS","CDNS","KEYS","AMKR","ASX"]'::jsonb,4),
    ('2813ecc8-7788-408b-9455-86160a68f48a','Servers / ODM / EMS','["DELL","HPE","SMCI","CLS","JBL","FLEX","SANM"]'::jsonb,5),
    ('60bac0c9-f0fe-4eb6-9bd9-20258eaa5b5e','Networking & Optics','["ANET","CSCO","CIEN","COHR","LITE","FN","GLW","APH","TEL","CRDO","ALAB","MTSI","SMTC","NOK","ERIC"]'::jsonb,6),
    ('734a489c-7911-4d8d-a913-ecf8b647f159','Data Center REITs','["EQIX","DLR","IRM","AMT","CCI","SBAC","DBRG","BX","BN","BAM","BIP","BIPC","KKR","ARES","GDS","VNET"]'::jsonb,7),
    ('e1932b95-3e4a-4070-bc3b-f34677e0f0ff','Power / Utilities / Nuclear','["CEG","VST","TLN","NRG","NEE","D","AEP","EXC","DTE","SO","DUK","ETR","PEG","PCG","XEL","PPL","FE","SRE","CNP","EIX","FTS","EMA","H","TAC","BEP","BEPC","CCJ","BWXT","LEU","SMR","OKLO","UEC","NXE"]'::jsonb,8),
    ('8c881d5d-5023-40d0-a7f0-fe3c7de8605b','Electrical & Cooling','["VRT","ETN","ABB","HUBB","NVT","ROK","JCI","TT","CARR","MOD","AAON","GNRC","CAT","CMI","GEV","BE","PLUG"]'::jsonb,9),
    ('81c6e940-dc17-4a55-95d4-6948c5711576','Construction / EPC / Grid','["PWR","EME","FIX","MTZ","STRL","IESC","MYRG","FLR","J","ACM","APG","AGX","KBR","GVA","TPC"]'::jsonb,10),
    ('0b609db7-7d3c-47dc-a29c-a248f800692b','Gas / Pipelines / Fuel','["WMB","KMI","ET","EPD","ENB","TRP","LNG","EQT","BKR","HAL","SLB","XOM","CVX"]'::jsonb,11),
    ('841d105f-02e6-4c5c-bc2f-a2bed63e8b82','Water / Thermal / Support','["XYL","ECL","PNR","WMS","MWA","BMI","WTS"]'::jsonb,12)
ON CONFLICT (id) DO UPDATE
    SET name=EXCLUDED.name, symbols=EXCLUDED.symbols, position=EXCLUDED.position, updated_at=now();
SQL

# ---- 5. point backend/.env at the local DB ---------------------------------
say "Updating $BACKEND_ENV"
if [[ -f "$BACKEND_ENV" ]]; then
    env_set "$BACKEND_ENV" POSTGRES_CONN "$CONN"
    # neutralise any stale DATABASE_URL so it can't take precedence unexpectedly
    if grep -qE '^[[:space:]]*DATABASE_URL=' "$BACKEND_ENV"; then
        sed -i 's/^[[:space:]]*DATABASE_URL=/# DATABASE_URL=/' "$BACKEND_ENV"
    fi
    echo "    POSTGRES_CONN set"
else
    echo "    backend/.env not found at $BACKEND_ENV — set POSTGRES_CONN=$CONN manually" >&2
fi

say "Done."
echo "  Instance : $CONTAINER (postgres:16, restart: always) on localhost:$PORT"
echo "  Superuser: $SUPERUSER / $SUPERPASS"
echo "  Project  : role '$APP_USER' / db '$APP_DB' -> $(docker exec -e PGPASSWORD="$APP_PASS" "$CONTAINER" psql -U "$APP_USER" -d "$APP_DB" -tAc 'SELECT count(*) FROM watchlists') watchlists seeded"
echo "  .env     : POSTGRES_CONN=$CONN"
echo ""
echo "  Start the backend and it will serve watchlists from this DB."
