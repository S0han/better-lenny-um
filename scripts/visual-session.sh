#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${CONTROL_UI_PORT:-4173}"
UI_PID=""
UI_OPENED="0"

cleanup() {
  if [[ -n "${UI_PID}" ]] && kill -0 "${UI_PID}" >/dev/null 2>&1; then
    kill -TERM "${UI_PID}" >/dev/null 2>&1 || true
  fi

  curl -sf -X POST "http://localhost:${PORT}/api/admin/shutdown" >/dev/null 2>&1 || true

  if [[ -f "${ROOT_DIR}/.pc-live/control-ui.pid" ]]; then
    PID_FROM_FILE="$(cat "${ROOT_DIR}/.pc-live/control-ui.pid" 2>/dev/null || true)"
    if [[ -n "${PID_FROM_FILE}" ]] && kill -0 "${PID_FROM_FILE}" >/dev/null 2>&1; then
      kill -TERM "${PID_FROM_FILE}" >/dev/null 2>&1 || true
    fi
  fi

  if command -v lsof >/dev/null 2>&1; then
    UI_PORT_PIDS="$(lsof -ti tcp:${PORT} 2>/dev/null || true)"
    if [[ -n "${UI_PORT_PIDS}" ]]; then
      for P in ${UI_PORT_PIDS}; do
        kill -TERM "${P}" >/dev/null 2>&1 || true
      done
    fi
  fi

  # Keep hosted test browser alive across visual sessions by default.
  # Set KILL_BROWSER_HOST_ON_EXIT=1 when you explicitly want to close it.
  if [[ "${KILL_BROWSER_HOST_ON_EXIT:-0}" = "1" ]] && [[ -f "${ROOT_DIR}/.pc-live/browser-server.json" ]]; then
    BROWSER_PID="$(node -e 'const fs=require("fs");try{const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(p.pid||""));}catch(e){process.stdout.write("");}' "${ROOT_DIR}/.pc-live/browser-server.json" 2>/dev/null || true)"
    if [[ -n "${BROWSER_PID}" ]] && kill -0 "${BROWSER_PID}" >/dev/null 2>&1; then
      kill -TERM "${BROWSER_PID}" >/dev/null 2>&1 || true
    fi
  fi
}

trap cleanup EXIT INT TERM

cd "${ROOT_DIR}"
USE_HOSTED_BROWSER="${USE_HOSTED_BROWSER:-1}" node "scripts/runWithControlUi.js" &
UI_PID="$!"

for _ in $(seq 1 40); do
  if curl -sf "http://localhost:${PORT}/api/state" >/dev/null 2>&1; then
    if [[ "${UI_OPENED}" = "0" ]]; then
      if [[ "${OSTYPE:-}" == darwin* ]]; then
        open "http://localhost:${PORT}/" >/dev/null 2>&1 || true
      elif [[ "${OSTYPE:-}" == msys* ]] || [[ "${OSTYPE:-}" == cygwin* ]]; then
        cmd.exe /c start "http://localhost:${PORT}/" >/dev/null 2>&1 || true
      else
        xdg-open "http://localhost:${PORT}/" >/dev/null 2>&1 || true
      fi
      UI_OPENED="1"
    fi
    break
  fi
  sleep 0.25
done

wait "${UI_PID}"
