#!/usr/bin/env bash
# GoTurtle API with cURL. jq reads fields from the answers.
set -euo pipefail
API="${GOTURTLE_API_URL:-https://YOUR-GOTURTLE/api/v1}"
KEY="$GOTURTLE_API_KEY"                 # your secret key: gt_live_…
REFERENCE="${ORDER_REFERENCE:-1042}"    # your own order number

# [create]
# One request creates the shipment: the zone and the fees are worked out from the address.
# Send the same Idempotency-Key again after a timeout and you get the first shipment back, never a second one.
ORDER=$(curl -sS --fail-with-body -X POST "$API/orders" \
  -H "X-Api-Key: $KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-$REFERENCE" \
  -d '{
    "brandReference": "'"$REFERENCE"'",
    "recipient": { "name": "Mohamed Hassan", "phone": "01012345678" },
    "address": { "line": "12 Makram Ebeid St, Nasr City", "building": "12", "floor": "3", "apartment": "7" },
    "package": { "description": "2 t-shirts", "itemsCount": 2, "weightGrams": 800 },
    "paymentMethod": "COD",
    "codAmountCents": 45000,
    "serviceLevel": "STANDARD"
  }')
ORDER_ID=$(echo "$ORDER" | jq -r .id)
echo "Tracking number: $(echo "$ORDER" | jq -r .trackingNumber)"

# [label]
# A link to the printable 4x6 label. It opens in any browser for 15 minutes and carries no API key.
curl -sS --fail-with-body -X POST "$API/orders/$ORDER_ID/label-link" \
  -H "X-Api-Key: $KEY" | jq -r .url

# [status]
# Read the current status at any time. Webhooks push the same changes to you as they happen.
curl -sS --fail-with-body "$API/orders/$ORDER_ID" \
  -H "X-Api-Key: $KEY" | jq '{status, trackingNumber, updatedAt}'

# [cancel]
# Possible until the courier picks the parcel up (CREATED, PICKUP_ASSIGNED or ON_HOLD).
curl -sS --fail-with-body -X POST "$API/orders/$ORDER_ID/cancel" \
  -H "X-Api-Key: $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "reason": "Customer changed their mind" }' | jq -r .status
