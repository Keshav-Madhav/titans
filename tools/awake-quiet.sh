# Wait until the Mac is fully awake and the load is under 50 for 2 minutes (before any browser test).
# Fully awake: Graphics among the system's capabilities (not DarkWake or sleep). (Not `pmset -g log`: it
# dumps the whole power log, a full CPU core for 10+ s a call after weeks of uptime.)
# STRICT=1: first wait for the 5-minute load to stay under 30 for 5 minutes (bursty machine).
awake() { pmset -g systemstate | grep -q "Capabilities are:.*Graphics"; }
if [ -n "$STRICT" ]; then
  q=0; while [ $q -lt 15 ]; do l=$(sysctl -n vm.loadavg | awk '{print int($3)}'); [ "$l" -lt 30 ] && q=$((q+1)) || q=0; sleep 20; done
fi
ok=0
for i in $(seq 1 2880); do
  l=$(sysctl -n vm.loadavg | awk '{print $2}')
  if awake && awk "BEGIN{exit !($l < 50)}"; then ok=$((ok+1)); else ok=0; fi
  [ $ok -ge 8 ] && exit 0
  sleep 15
done
exit 1
