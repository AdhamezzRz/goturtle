#!/usr/bin/env bash
# Check a GoTurtle webhook signature by hand with openssl — handy while debugging.
# Usage: verify.sh <file with the raw body> "<X-GoTurtle-Signature header>" <signing secret>
set -euo pipefail
BODY_FILE="$1"; HEADER="$2"; SECRET="$3"

TIMESTAMP=$(echo "$HEADER" | tr ',' '\n' | sed -n 's/^ *t=//p')
SIGNATURE=$(echo "$HEADER" | tr ',' '\n' | sed -n 's/^ *v1=//p')

# The signed text is "<timestamp>.<raw body>", byte for byte.
EXPECTED=$( { printf '%s.' "$TIMESTAMP"; cat "$BODY_FILE"; } | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= //')

AGE=$(( $(date +%s) - TIMESTAMP ))
if [ "$EXPECTED" = "$SIGNATURE" ] && [ "${AGE#-}" -le "${TOLERANCE_SECONDS:-300}" ]; then
  echo "valid"
else
  echo "invalid"; exit 1
fi
