# GoTurtle API with Python 3.8+ (pip install requests).
import os

import requests

API = os.environ.get("GOTURTLE_API_URL", "https://YOUR-GOTURTLE/api/v1")
KEY = os.environ["GOTURTLE_API_KEY"]  # your secret key: gt_live_…
reference = os.environ.get("ORDER_REFERENCE", "1042")  # your own order number


class GoTurtleError(Exception):
    def __init__(self, status, body):
        super().__init__(body.get("message", "GoTurtle error"))
        self.status, self.code, self.details = status, body.get("code"), body.get("details")


def goturtle(method, path, body=None, headers=None):
    res = requests.request(
        method,
        API + path,
        json=body,
        headers={"X-Api-Key": KEY, **(headers or {})},
        timeout=20,
    )
    data = res.json()
    # Errors always look like { statusCode, code, message, details? }.
    if not res.ok:
        raise GoTurtleError(res.status_code, data)
    return data


# [create]
# One request creates the shipment: the zone and the fees are worked out from the address.
# Send the same Idempotency-Key again after a timeout and you get the first shipment back, never a second one.
order = goturtle(
    "POST",
    "/orders",
    {
        "brandReference": reference,
        "recipient": {"name": "Mohamed Hassan", "phone": "01012345678"},
        "address": {"line": "12 Makram Ebeid St, Nasr City", "building": "12", "floor": "3", "apartment": "7"},
        "package": {"description": "2 t-shirts", "itemsCount": 2, "weightGrams": 800},
        "paymentMethod": "COD",
        "codAmountCents": 45000,  # 450 EGP, always in piasters
        "serviceLevel": "STANDARD",
    },
    {"Idempotency-Key": f"order-{reference}"},
)
print("Tracking number:", order["trackingNumber"])

# [label]
# A link to the printable 4x6 label. It opens in any browser for 15 minutes and carries no API key.
label = goturtle("POST", f"/orders/{order['id']}/label-link")
print("Print:", label["url"])

# [status]
# Read the current status at any time. Webhooks push the same changes to you as they happen.
current = goturtle("GET", f"/orders/{order['id']}")
print("Status:", current["status"], "updated", current["updatedAt"])

# [cancel]
# Possible until the courier picks the parcel up (CREATED, PICKUP_ASSIGNED or ON_HOLD).
try:
    cancelled = goturtle("POST", f"/orders/{order['id']}/cancel", {"reason": "Customer changed their mind"})
    print("Now:", cancelled["status"])
except GoTurtleError as error:
    if error.code == "NOT_CANCELLABLE":
        print("Already with the courier — ask GoTurtle support for a return.")
    else:
        raise
