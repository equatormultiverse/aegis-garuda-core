#!/usr/bin/env bash
set -u

cd "$(dirname "$0")" || exit 1

if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

LOG_DIR="${LOG_DIR:-./.garuda_data}"
RUNNER_LOG="${LOG_DIR}/daemon_runner.log"
MAX_LOG_LINES="${MAX_LOG_LINES:-500}"
RESTART_DELAY="${RESTART_DELAY:-5}"
MAX_RAPID_CRASHES="${MAX_RAPID_CRASHES:-8}"
RAPID_WINDOW_SEC="${RAPID_WINDOW_SEC:-60}"

mkdir -p "$LOG_DIR"

prune_runner_log() {
  if [ -f "$RUNNER_LOG" ]; then
    local lines
    lines=$(wc -l < "$RUNNER_LOG" 2>/dev/null || echo 0)
    if [ "$lines" -gt "$MAX_LOG_LINES" ]; then
      tail -n "$MAX_LOG_LINES" "$RUNNER_LOG" > "${RUNNER_LOG}.tmp" && mv "${RUNNER_LOG}.tmp" "$RUNNER_LOG"
    fi
  fi
}

log_msg() {
  prune_runner_log
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" | tee -a "$RUNNER_LOG"
}

CRASH_TIMESTAMPS=()

record_rapid_crash_and_check() {
  local now filtered ts
  now=$(date +%s)
  filtered=()
  for ts in "${CRASH_TIMESTAMPS[@]:-}"; do
    if [ $((now - ts)) -le "$RAPID_WINDOW_SEC" ]; then
      filtered+=("$ts")
    fi
  done
  filtered+=("$now")
  CRASH_TIMESTAMPS=("${filtered[@]}")

  if [ "${#CRASH_TIMESTAMPS[@]}" -ge "$MAX_RAPID_CRASHES" ]; then
    log_msg "PERINGATAN: Terdeteksi ${#CRASH_TIMESTAMPS[@]} kali keluar cepat dalam ${RAPID_WINDOW_SEC}s. Menambah jeda aman 30s..."
    sleep 30
    CRASH_TIMESTAMPS=()
  fi
}

log_msg "Menjalankan Mercusuar watchdog (node daemon.js)..."

while true; do
  START_TS=$(date +%s)
  node daemon.js 2>&1 | tee -a "$RUNNER_LOG"
  EXIT_CODE=${PIPESTATUS[0]}
  END_TS=$(date +%s)
  UPTIME=$((END_TS - START_TS))

  if [ "$EXIT_CODE" -eq 0 ]; then
    log_msg "daemon.js keluar bersih (code 0). Menyalakan ulang dalam ${RESTART_DELAY}s..."
  else
    log_msg "daemon.js berhenti dengan kode ${EXIT_CODE} (uptime ${UPTIME}s). Menyalakan ulang dalam ${RESTART_DELAY}s..."
    if [ "$UPTIME" -lt 15 ]; then
      record_rapid_crash_and_check
    fi
  fi

  sleep "$RESTART_DELAY"
done
