#!/usr/bin/env bash
set -euo pipefail

run_backend=0
run_frontend=0

for arg in "$@"; do
    case "$arg" in
        --backend)  run_backend=1 ;;
        --frontend) run_frontend=1 ;;
        *) echo "Unknown argument: $arg" >&2; exit 1 ;;
    esac
done

if [[ $run_backend -eq 0 && $run_frontend -eq 0 ]]; then
    echo "Usage: $0 [--backend] [--frontend]" >&2
    exit 1
fi

cleanup() {
    kill 0
}
trap cleanup EXIT

if [[ $run_backend -eq 1 ]]; then
    (cd backend && PORT=5172 npm run dev) &
fi

if [[ $run_frontend -eq 1 ]]; then
    (cd frontend && npm run dev) &
fi

wait
