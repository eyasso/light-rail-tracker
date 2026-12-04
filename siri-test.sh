#!/usr/bin/env bash
# Checks access to the Ministry of Transport SIRI-SM server.
# Run on the server whose IP was registered with the ministry:
#   SIRI_KEY=your-user-code ./siri-test.sh
#
# Stop codes (from the official GTFS):
#   36307 = Kiryat Arye (Red Line)
#   20451 = Bloomfield Stadium (Red Line)

set -u
URL="${SIRI_URL:-http://moran.mot.gov.il:110/Channels/HTTPChannel/SmQuery/2.8/json}"
KEY="${SIRI_KEY:-}"

echo "This server's external IP (the one that must be registered with the ministry):"
curl -s -m 10 https://api.ipify.org; echo; echo

if [ -z "$KEY" ]; then
  echo "SIRI_KEY is missing. Run: SIRI_KEY=your-user-code ./siri-test.sh"
  exit 1
fi

for STOP in 36307 20451; do
  echo "=== Stop $STOP ==="
  OUT=$(mktemp)
  CODE=$(curl -sS -m 20 -o "$OUT" -w "%{http_code}" \
    "$URL?Key=$KEY&MonitoringRef=$STOP&PreviewInterval=PT90M&StopVisitDetailLevel=normal")
  RC=$?
  if [ $RC -ne 0 ]; then
    echo "No connection (curl exit $RC). Usually means the IP is not yet approved or the port is blocked."
  else
    echo "HTTP $CODE"
    head -c 1500 "$OUT"; echo
    echo "Arrivals in the response: $(grep -o '"MonitoredVehicleJourney"' "$OUT" | wc -l | tr -d ' ')"
    echo "Lines found (LineRef): $(grep -o '"LineRef":"[^"]*"' "$OUT" | sort -u | tr '\n' ' ')"
  fi
  rm -f "$OUT"
  echo
done
echo "Light-rail LineRef values to look for in the GTFS: R1 northbound = 34448, R3 from Kiryat Arye = 34449"
