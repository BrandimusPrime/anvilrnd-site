#!/usr/bin/env bash
# Anvil auto-quote: event-driven worker + Cloudflare quick tunnel, each in its own restart loop (box has no systemd/cron; tini is PID 1).
#   run.sh start | stop | status | restart
# The worker idles (no network) until anvilrnd.com POSTs <tunnel>/ping after an instant-quote upload; no periodic poll (job check only on ping and right after each registration).
# Logs: worker.log, tunnel.log (truncated on each tunnel restart so the newest trycloudflare URL is the only one).
BASE="${ANVIL_AQ_BASE:-https://anvilrnd.com}"
PORT="${ANVIL_AQ_PORT:-8787}"
D=/workspace/architect/autoquote; LOG=$D/worker.log; TLOG=$D/tunnel.log
alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }
start() {
  if alive $D/tunnel.pid; then echo "tunnel already running"; else
    nohup setsid bash -c "while true; do : > $TLOG; cloudflared tunnel --no-autoupdate --url http://127.0.0.1:$PORT >> $TLOG 2>&1; sleep 15; done" >/dev/null 2>&1 &
    echo $! > $D/tunnel.pid; echo "tunnel loop pid $(cat $D/tunnel.pid)"; fi
  if alive $D/worker.pid; then echo "worker already running"; else
    nohup setsid bash -c "while true; do ANVIL_AQ_BASE='$BASE' ANVIL_AQ_PORT='$PORT' ANVIL_AQ_TUNNEL_LOG='$TLOG' python3 -u $D/worker.py >> $LOG 2>&1; echo \"\$(date '+%F %T') worker exited \$?, restarting in 10s\" >> $LOG; sleep 10; done" >/dev/null 2>&1 &
    echo $! > $D/worker.pid; echo "worker loop pid $(cat $D/worker.pid), base $BASE"; fi
}
stop() { for f in worker tunnel; do alive $D/$f.pid && kill -- -"$(cat $D/$f.pid)" 2>/dev/null; rm -f $D/$f.pid; done; echo stopped; }
case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  restart) stop; sleep 1; start ;;
  status) for f in worker tunnel; do alive $D/$f.pid && echo "$f running (pid $(cat $D/$f.pid))" || echo "$f NOT running"; done
          rg -o 'https://[a-z0-9-]+\.trycloudflare\.com' $TLOG 2>/dev/null | tail -1; tail -3 $LOG ;;
esac
