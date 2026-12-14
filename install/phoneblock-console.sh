#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# PhoneBlock Console - Proxmox VE Community-Scripts-style one-line installer.
#
#   bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/PhoneBlockAnswerServer/main/install/phoneblock-console.sh)"
#
# Creates an (unprivileged) Debian 12 LXC with the next free CT ID, installs
# the phoneblock-dongle engine (native APT package, no Docker) plus this
# console (FastAPI + React/Vite), pre-configures dialog mode + call recording
# and verifies that both services and the web UI respond.
#
# Overridable via environment: CT_ID, CT_STORAGE, CT_CPU, CT_RAM, CT_DISK,
# WEB_PORT, BRANCH.
# ---------------------------------------------------------------------------
set -euo pipefail
IFS=$'\n\t'

# ----------------------------- variables -----------------------------------
APP_NAME="phoneblock-console"
APP_DIR="/opt/phoneblock-console"
CT_NAME="phoneblock-console"
CT_CPU="${CT_CPU:-2}"
CT_RAM="${CT_RAM:-2048}"          # MB
CT_DISK="${CT_DISK:-8}"           # GB
CT_OSTYPE="debian-12"
CTID="${CT_ID:-}"                 # empty -> next free id
STORAGE="${CT_STORAGE:-}"         # empty -> auto thin-pool
BRANCH="${BRANCH:-main}"
WEB_PORT="${WEB_PORT:-8090}"
REPO_GIT="https://github.com/HatchetMan111/PhoneBlockAnswerServer.git"
LOG_FILE="/var/log/${APP_NAME}-install.log"

# ----------------------------- colours -------------------------------------
C_RESET='\033[0m'; C_RED='\033[0;31m'; C_GREEN='\033[0;32m'
C_YELLOW='\033[0;33m'; C_BLUE='\033[0;34m'; C_BOLD='\033[1m'
msg()   { printf "%b==>%b %s\n" "$C_BOLD" "$C_RESET" "$*"; }
ok()    { printf "%b  OK%b %s\n" "$C_GREEN" "$C_RESET" "$*"; }
warn()  { printf "%b  !!%b %s\n" "$C_YELLOW" "$C_RESET" "$*"; }
err()   { printf "%b  XX%b %s\n" "$C_RED" "$C_RESET" "$*" >&2; }

# --------------------- full error-chain reporting --------------------------
catch_errors() {
  local exit_code=$?
  local line=$1 cmd=$2
  echo
  err "------------------------------------------------------------------"
  err "INSTALLATION FEHLGESCHLAGEN"
  err "  Befehl : $cmd"
  err "  Zeile  : $line"
  err "  Exit   : $exit_code"
  if [[ -f "$LOG_FILE" ]]; then
    err "  Letzte 40 Zeilen Log ($LOG_FILE):"
    tail -n 40 "$LOG_FILE" | sed 's/^/    | /' >&2 || true
  fi
  err "------------------------------------------------------------------"
  err "Tipp: mit 'bash -x' erneut starten für einen vollständigen Trace:"
  err "  bash -x install/${APP_NAME}.sh"
  exit "$exit_code"
}
trap 'catch_errors ${LINENO} "$BASH_COMMAND"' ERR

# ----------------------------- helpers -------------------------------------
need_cmd() { command -v "$1" >/dev/null 2>&1 || { err "Benötigter Befehl fehlt: $1"; exit 1; }; }

next_free_id() {
  # Proxmox knows the next free id itself; fall back to a manual scan.
  if command -v pvesh >/dev/null 2>&1; then
    local id; id="$(pvesh get /cluster/nextid 2>/dev/null | tr -d '[:space:]')"
    [[ "$id" =~ ^[0-9]+$ ]] && { echo "$id"; return; }
  fi
  local i=100
  while pct status "$i" >/dev/null 2>&1 || qm status "$i" >/dev/null 2>&1; do
    i=$((i + 1))
  done
  echo "$i"
}

pick_storage() {
  # Prefer a thin pool (local-lvm) so containers never fill the host root.
  if [[ -n "$STORAGE" ]]; then echo "$STORAGE"; return; fi
  local s
  for s in local-lvm local-zfs; do
    if pvesm status -content rootdir 2>/dev/null | awk '{print $1}' | grep -qx "$s"; then
      echo "$s"; return
    fi
  done
  # Any active storage that can hold container rootfs.
  pvesm status -content rootdir 2>/dev/null | awk 'NR>1 && $2=="active"{print $1; exit}'
}

pick_template_storage() {
  # Templates need a storage with the "vztmpl" content type (usually "local").
  # local-lvm (thin pool) cannot hold templates, so pick a separate one.
  if pvesm status -content vztmpl 2>/dev/null | awk '{print $1}' | grep -qx local; then
    echo local; return
  fi
  # Any active storage that can hold templates.
  pvesm status -content vztmpl 2>/dev/null | awk 'NR>1 && $2=="active"{print $1; exit}'
}

# ----------------------------- preflight -----------------------------------
echo
msg "PhoneBlock Console - Installation"
echo "  Repo    : $REPO_GIT ($BRANCH)"
echo "  Log     : $LOG_FILE"
echo

if [[ $EUID -ne 0 ]]; then
  err "Dieses Skript muss als root auf dem Proxmox-Host laufen."
  exit 1
fi
for c in pct pveversion pvesm pveam; do need_cmd "$c"; done
pveversion -v 2>/dev/null | grep -qi "pve" || { err "Kein Proxmox VE erkannt."; exit 1; }

: > "$LOG_FILE" 2>/dev/null || LOG_FILE="/tmp/${APP_NAME}-install.log"

CTID="${CTID:-$(next_free_id)}"
STORAGE="$(pick_storage)"
[[ -n "$STORAGE" ]] || { err "Kein geeigneter Storage (rootdir) gefunden."; exit 1; }
TEMPLATE_STORAGE="$(pick_template_storage)"
[[ -n "$TEMPLATE_STORAGE" ]] || { err "Kein Storage für Templates (vztmpl) gefunden."; exit 1; }

msg "Container $CT_NAME (CT $CTID) auf $STORAGE, ${CT_CPU} vCPU / ${CT_RAM} MB / ${CT_DISK} GB"

# ----------------------------- template ------------------------------------
TEMPLATE="$(pveam available -section system 2>/dev/null \
  | awk -v o="$CT_OSTYPE" '$2 ~ ("^" o) {print $2; exit}')"
if [[ -z "$TEMPLATE" ]]; then
  msg "Lade Debian-12-Template herunter ..."
  pveam update >/dev/null 2>&1 || true
  TEMPLATE="$(pveam available -section system 2>/dev/null \
    | awk -v o="$CT_OSTYPE" '$2 ~ ("^" o) {print $2; exit}')"
fi
[[ -n "$TEMPLATE" ]] || { err "Kein Template für $CT_OSTYPE verfügbar."; exit 1; }
if ! pveam list "$TEMPLATE_STORAGE" 2>/dev/null | grep -qF "$TEMPLATE"; then
  msg "Importiere $TEMPLATE nach $TEMPLATE_STORAGE ..."
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi

# ----------------------------- create + start ------------------------------
if pct status "$CTID" >/dev/null 2>&1; then
  warn "Container $CTID existiert bereits - überspringe Erstellung (idempotent)."
else
  msg "Erstelle Container ..."
  pct create "$CTID" "$TEMPLATE_STORAGE:vztmpl/$TEMPLATE" \
    --hostname "$CT_NAME" \
    --cores "$CT_CPU" \
    --memory "$CT_RAM" \
    --rootfs "$STORAGE:$CT_DISK" \
    --net0 "name=eth0,bridge=vmbr0,ip=dhcp" \
    --nameserver "1.1.1.1 9.9.9.9" \
    --onboot 1 \
    --unprivileged 1 \
    --features "nesting=1" \
    --description "PhoneBlock Console - spam-call answerbot with recording (community-scripts)" \
    | tee -a "$LOG_FILE"
  ok "Container $CTID angelegt."
fi

msg "Starte Container ..."
pct start "$CTID" | tee -a "$LOG_FILE" || true
# Wait until the container has an IP.
for _ in $(seq 1 30); do
  ip="$(pct exec "$CTID" -- ip -4 -o addr show dev eth0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1 || true)"
  [[ -n "$ip" ]] && break
  sleep 2
done
[[ -n "${ip:-}" ]] || { err "Container erhielt keine IP (DHCP? vmbr0?)"; exit 1; }
ok "Container läuft, IP $ip."

# ----------------------------- install inside CT ---------------------------
msg "Installiere Abhängigkeiten, Engine und Konsole im Container ..."
INNER="$(mktemp)"
cat > "$INNER" <<'INNER'
set -euo pipefail
APP_DIR="$1"; WEB_PORT="$2"; REPO_GIT="$3"; BRANCH="${4:-main}"
export DEBIAN_FRONTEND=noninteractive

echo ">> apt: Basis-Pakete"
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl wget gnupg git \
  python3 python3-venv python3-pip nodejs npm

echo ">> apt: PhoneBlock-Engine (phoneblock-dongle)"
curl -fsSLo /usr/share/keyrings/phoneblock-dongle.gpg \
  https://haumacher.github.io/phoneblock/apt/phoneblock-dongle.gpg
echo "deb [signed-by=/usr/share/keyrings/phoneblock-dongle.gpg] https://haumacher.github.io/phoneblock/apt bookworm stable" \
  > /etc/apt/sources.list.d/phoneblock-dongle.list
apt-get update
apt-get install -y phoneblock-dongle

echo ">> git: Konsole klonen (Branch $BRANCH, atomar tauschen)"
NEW_DIR="${APP_DIR}.new.$$"
trap 'rm -rf "$NEW_DIR"' EXIT
git clone --depth 1 -b "$BRANCH" "$REPO_GIT" "$NEW_DIR"

echo ">> frontend: npm install + build"
cd "$NEW_DIR/frontend"
npm install --no-audit --no-fund
npm run build

# Swap the new build into place (a failed clone/build above leaves any
# previous installation untouched).
rm -rf "$APP_DIR"
mv "$NEW_DIR" "$APP_DIR"
trap - EXIT

# venv ERST am endgültigen Pfad anlegen: console-scripts (bin/uvicorn)
# enthalten die absolute Interpreter-Adresse. Wird ein venv verschoben,
# zeigt der Shebang auf den gelöschten .new-Pfad -> "Defekter Interpreter"
# -> systemd Crash-Loop ("activating") und die Web-UI bleibt tot.
echo ">> backend: venv + pip (endgültiger Pfad)"
rm -rf "$APP_DIR/.venv"
python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install --upgrade pip
"$APP_DIR/.venv/bin/pip" install -r "$APP_DIR/backend/requirements.txt"

echo ">> engine vorkonfigurieren: Dialog + Aufzeichnung"
systemctl stop phoneblock-dongle || true
CONF=/var/lib/phoneblock/dongle.conf
set_kv() { # file key value - replaces an existing (possibly empty) value
  if grep -q "^$2=" "$1"; then sed -i "s/^$2=.*/$2=$3/" "$1"; else echo "$2=$3" >> "$1"; fi
}
set_kv "$CONF" ab_mode dialog
set_kv "$CONF" rec_enabled 1
systemctl start phoneblock-dongle

echo ">> Konsole-Service installieren"
sed -i "s/--port 8090/--port ${WEB_PORT}/" "$APP_DIR/phoneblock-console.service"
cp "$APP_DIR/phoneblock-console.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable phoneblock-console
systemctl restart phoneblock-console
echo ">> im Container fertig"
INNER
pct push "$CTID" "$INNER" /root/pbc-inner.sh | tee -a "$LOG_FILE"
rm -f "$INNER"
pct exec "$CTID" -- bash /root/pbc-inner.sh "$APP_DIR" "$WEB_PORT" "$REPO_GIT" "$BRANCH" 2>&1 | tee -a "$LOG_FILE"
ok "Container-Installation abgeschlossen."

# ----------------------------- verification --------------------------------
msg "Verifikation ..."
fail=0

# Web UI first (with retries - the service may still be coming up).
# Achtung: curl -w gibt bei Verbindungsfehler bereits "000" aus - daher
# KEIN "|| echo 000" dranhaengen (ergibt "000000").
http_code() { # url
  local c
  c="$(pct exec "$CTID" -- curl -s -o /dev/null -w '%{http_code}' "$1" 2>/dev/null || true)"
  printf '%s' "${c:-000}"
}
code="000"
for _ in $(seq 1 15); do
  code="$(http_code "http://localhost:${WEB_PORT}/healthz")"
  [[ "$code" == "200" ]] && break
  sleep 2
done
if [[ "$code" == "200" ]]; then ok "Konsole Web-UI antwortet (HTTP $code, Port $WEB_PORT)"
else
  err "Konsole Web-UI: HTTP $code"
  err "Letzte Konsolen-Journalzeilen:"
  pct exec "$CTID" -- journalctl -u phoneblock-console -n 20 --no-pager 2>/dev/null | sed 's/^/    | /' || true
  fail=1
fi

for svc in phoneblock-dongle phoneblock-console; do
  state="$(pct exec "$CTID" -- systemctl is-active "$svc" 2>/dev/null || true)"
  if [[ "$state" == "active" ]]; then ok "Service $svc: active"
  else err "Service $svc: $state"; fail=1; fi
done

pbcode="000"
for _ in $(seq 1 10); do
  pbcode="$(http_code "http://localhost:8080/api/status")"
  [[ "$pbcode" == "200" ]] && break
  sleep 2
done
if [[ "$pbcode" == "200" ]]; then ok "PhoneBlock-Engine antwortet (HTTP $pbcode, Port 8080)"
else warn "Engine /api/status: HTTP $pbcode (evtl. noch nicht eingerichtet)"; fi

echo
if [[ "$fail" -eq 0 ]]; then
  printf "%b==========================================================%b\n" "$C_GREEN" "$C_RESET"
  printf "  %bPhoneBlock Console ist bereit.%b\n" "$C_BOLD" "$C_RESET"
  printf "  CT-ID   : %s\n" "$CTID"
  printf "  IP      : %s\n" "$ip"
  printf "  Web-UI  : %bhttp://%s:%s%b\n" "$C_BLUE" "$ip" "$WEB_PORT" "$C_RESET"
  printf "  Native  : http://%s:%s/pb/\n" "$ip" "$WEB_PORT"
  printf "==========================================================\n"
  msg "Nächster Schritt: Web-UI öffnen, Fritz!Box-Zugang + PhoneBlock-Login"
  msg "eingeben. Dialog-Modus + Aufzeichnung sind bereits vorkonfiguriert."
else
  err "Installation mit Fehlern beendet - siehe Ausgabe oben und $LOG_FILE"
  exit 1
fi