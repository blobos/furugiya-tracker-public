#!/usr/bin/env bash
# Virtual display + VNC bridge for the in-UI CAPTCHA solve surface.
#
#   bash python_app/vnc.sh          # start Xvfb(:99) + mutter + x11vnc(:5900) + noVNC(:6080)
#   bash python_app/vnc.sh stop     # stop everything this script started
#   bash python_app/vnc.sh status   # show what is running / listening
#
# The React UI embeds the noVNC page in a panel, and the headed scan browser is
# launched onto that same X display, so a human solves the challenge on the *real*
# browser and the solved cookies land in python_app/data/browser_profile as usual.
#
# Env overrides:
#   CAPTCHA_DISPLAY=:1        use this machine's real desktop session (no Xvfb/mutter)
#   CAPTCHA_SCREEN=1600x1000x24
#   VNC_PORT=5900  NOVNC_PORT=6080  NOVNC_WEB_DIR=/usr/share/novnc
#   VNC_STATE_DIR=...          where the pid/log files go (container: /tmp/vnc, never the
#                              tracker_data volume -- a stale pid there survives a restart)
#   NOVNC_BIND=0.0.0.0         websockify bind address; the container needs a non-loopback
#                              bind for the published 127.0.0.1:6080 mapping to reach it
#   START_WM=0                 skip the best-effort mutter WM (the image ships no WM, and
#                              Chromium does not need one)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Pid/log files must not live in the tracker_data volume when this runs in a container:
# a restart would then find a stale pid, `kill -0` a recycled pid, and skip starting a
# process that is not actually running. The image points this at /tmp/vnc instead.
STATE_DIR="${VNC_STATE_DIR:-$SCRIPT_DIR/data/vnc}"
LOG_DIR="$STATE_DIR/logs"
DISPLAY_NUM="${CAPTCHA_DISPLAY:-:99}"
SCREEN="${CAPTCHA_SCREEN:-1600x1000x24}"
RFB_PORT="${VNC_PORT:-5900}"
WEB_PORT="${NOVNC_PORT:-6080}"
NOVNC_WEB_DIR="${NOVNC_WEB_DIR:-/usr/share/novnc}"
NOVNC_URL="http://localhost:${WEB_PORT}/vnc.html?autoconnect=1&resize=scale"
# Loopback on the host (noVNC = full control of the display, no password); 0.0.0.0 inside
# the container, where compose publishes the port as 127.0.0.1:6080 and nothing else.
NOVNC_BIND="${NOVNC_BIND:-127.0.0.1}"
START_WM="${START_WM:-1}"

mkdir -p "$LOG_DIR"

log()  { printf '%s\n' "$*"; }
warn() { printf '[warn] %s\n' "$*" >&2; }
fail() { printf '[ERROR] %s\n' "$*" >&2; exit 1; }

pid_file() { printf '%s/%s.pid' "$STATE_DIR" "$1"; }

is_running() {
    local f="$1" p
    [ -f "$f" ] || return 1
    p="$(cat "$f" 2>/dev/null || true)"
    [ -n "$p" ] && kill -0 "$p" 2>/dev/null
}

port_listening() { ss -ltn 2>/dev/null | grep -q ":$1 "; }

x_socket() { printf '/tmp/.X11-unix/X%s' "${1#:}"; }

require_bins() {
    local missing=() bin
    for bin in "$@"; do
        command -v "$bin" >/dev/null 2>&1 || missing+=("$bin")
    done
    if [ "${#missing[@]}" -gt 0 ]; then
        fail "missing: ${missing[*]} -- install with: sudo apt update && sudo apt install -y xvfb x11vnc novnc websockify"
    fi
}

start_proc() {
    local name="$1"; shift
    local pf; pf="$(pid_file "$name")"
    if is_running "$pf"; then
        log "[skip] $name already running (pid $(cat "$pf"))"
        return 0
    fi
    nohup "$@" >"$LOG_DIR/$name.log" 2>&1 &
    echo $! >"$pf"
    log "[ ok ] $name started (pid $(cat "$pf")) -- log: $LOG_DIR/$name.log"
}

# Best effort: Chromium works without a window manager (its window is pinned to 0,0).
start_wm() {
    local pf; pf="$(pid_file mutter)"
    if is_running "$pf"; then
        log "[skip] mutter already running (pid $(cat "$pf"))"
        return 0
    fi
    start_proc mutter dbus-run-session -- mutter --display "$DISPLAY_NUM" --x11
    sleep 1
    if ! is_running "$pf"; then
        warn "mutter --x11 exited; retrying without --x11 (see $LOG_DIR/mutter.log)"
        start_proc mutter dbus-run-session -- mutter --display "$DISPLAY_NUM"
        sleep 1
    fi
    if ! is_running "$pf"; then
        warn "no window manager on $DISPLAY_NUM -- continuing without one (harmless here)"
    fi
}

do_start() {
    local use_xvfb=0
    [ "$DISPLAY_NUM" = ":99" ] && use_xvfb=1

    if [ "$use_xvfb" = "1" ]; then
        require_bins Xvfb
        local xsock; xsock="$(x_socket "$DISPLAY_NUM")"
        if [ -S "$xsock" ] && ! is_running "$(pid_file xvfb)"; then
            log "[skip] X display $DISPLAY_NUM already active (not started by this script)"
        else
            start_proc xvfb Xvfb "$DISPLAY_NUM" -screen 0 "$SCREEN" -nolisten tcp
        fi
        local _i
        for _i in $(seq 1 50); do
            [ -S "$xsock" ] && break
            sleep 0.1
        done
        [ -S "$xsock" ] || fail "Xvfb did not create $xsock"
        log "[ ok ] X display $DISPLAY_NUM ready ($SCREEN)"
        if [ "$START_WM" = "1" ]; then
            start_wm
        else
            log "[info] START_WM=0 -- no window manager (not needed: the browser window is pinned to 0,0)"
        fi
    else
        log "[info] using existing display $DISPLAY_NUM (no Xvfb/mutter started)"
        [ -S "$(x_socket "$DISPLAY_NUM")" ] || fail "display $DISPLAY_NUM has no X server socket"
    fi

    require_bins x11vnc websockify

    local flags=(-display "$DISPLAY_NUM" -localhost -nopw -forever -shared -rfbport "$RFB_PORT")
    if [ "$use_xvfb" = "0" ]; then
        flags+=(-auth guess)
    fi
    start_proc x11vnc x11vnc "${flags[@]}"

    [ -d "$NOVNC_WEB_DIR" ] || warn "$NOVNC_WEB_DIR not found -- install the 'novnc' package for the web client"
    # noVNC grants full control of the display, so the listener stays on loopback by
    # default: reach it through a port forward (VS Code Ports / ssh -L) rather than
    # exposing it on the network. The container sets NOVNC_BIND=0.0.0.0 because compose
    # publishes the port as 127.0.0.1:6080, which only reaches a non-loopback bind.
    start_proc websockify websockify --web="$NOVNC_WEB_DIR" "$NOVNC_BIND:$WEB_PORT" "127.0.0.1:$RFB_PORT"

    sleep 1
    port_listening "$RFB_PORT" || warn "nothing on 127.0.0.1:$RFB_PORT yet (see $LOG_DIR/x11vnc.log)"
    port_listening "$WEB_PORT" || warn "nothing on :$WEB_PORT yet (see $LOG_DIR/websockify.log)"

    cat <<EOF

=== CAPTCHA solve surface up ===
  noVNC (what the UI embeds) : $NOVNC_URL
  x11vnc (loopback only)     : 127.0.0.1:$RFB_PORT
  X display for the browser  : $DISPLAY_NUM

Next steps:
  backend : cd python_app && DISPLAY=$DISPLAY_NUM uv run uvicorn app:app --host 0.0.0.0 --port 8080
  terminal: cd python_app && DISPLAY=$DISPLAY_NUM uv run python worker.py --now --platform mercari --allow-captcha --headed
  UI      : enable 'CAPTCHA help', then Scan -- the live browser appears in the solve panel.

Remote access: forward port $WEB_PORT too (VS Code Ports, or
  ssh -L 8080:127.0.0.1:8080 -L 3001:127.0.0.1:3001 -L $WEB_PORT:127.0.0.1:$WEB_PORT <user>@<host>)
then set VNC_URL to the forwarded URL, e.g.
  VNC_URL='http://localhost:$WEB_PORT/vnc.html?autoconnect=1&resize=scale'

Security: x11vnc is bound to localhost with no password and grants full control of
the display -- never expose $WEB_PORT/$RFB_PORT to the network.
EOF
}

do_stop() {
    local name pf pid _i
    for name in websockify x11vnc mutter xvfb; do
        pf="$(pid_file "$name")"
        if is_running "$pf"; then
            pid="$(cat "$pf")"
            log "[stop] $name (pid $pid)"
            kill "$pid" 2>/dev/null || true
            for _i in $(seq 1 20); do
                kill -0 "$pid" 2>/dev/null || break
                sleep 0.1
            done
            if kill -0 "$pid" 2>/dev/null; then
                warn "$name ignored SIGTERM; sending SIGKILL"
                kill -9 "$pid" 2>/dev/null || true
            fi
        else
            log "[skip] $name not running"
        fi
        rm -f "$pf"
    done
    log "VNC stack stopped."
}

do_status() {
    local name pf port
    for name in xvfb mutter x11vnc websockify; do
        pf="$(pid_file "$name")"
        if is_running "$pf"; then
            log "$name: running (pid $(cat "$pf"))"
        else
            log "$name: not running"
        fi
    done
    for port in "$RFB_PORT" "$WEB_PORT"; do
        if port_listening "$port"; then
            log "port $port: listening"
        else
            log "port $port: free"
        fi
    done
    log "noVNC URL: $NOVNC_URL"
}

case "${1:-start}" in
    start)   do_start ;;
    stop)    do_stop ;;
    status)  do_status ;;
    restart) do_stop; do_start ;;
    *)       fail "unknown command '$1' -- use start|stop|status|restart" ;;
esac
