# Verify a GoTurtle webhook with Python 3.8+ (standard library only).
import hashlib
import hmac
import time


def verify_goturtle_signature(raw_body: bytes, header: str, secret: str, tolerance_seconds: int = 300) -> bool:
    """True when the request really comes from GoTurtle. raw_body must be the exact bytes you received."""
    # Header: "t=1730000000,v1=5f2b…"
    parts = dict(pair.strip().split("=", 1) for pair in (header or "").split(",") if "=" in pair)
    try:
        timestamp = int(parts.get("t", "0"))
    except ValueError:
        return False
    signature = parts.get("v1", "")
    if not timestamp or not signature:
        return False
    if abs(time.time() - timestamp) > tolerance_seconds:
        return False  # too old: possible replay
    expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


# Flask: use the raw body, because the signature covers the exact bytes.
#
# @app.post("/webhooks/goturtle")
# def goturtle_webhook():
#     ok = verify_goturtle_signature(request.get_data(), request.headers.get("X-GoTurtle-Signature", ""), os.environ["GOTURTLE_WEBHOOK_SECRET"])
#     if not ok:
#         return "", 401
#     event = request.get_json()  # {"id": …, "event": …, "createdAt": …, "data": {…}}
#     # event["id"] stays the same when GoTurtle retries: skip it if you already handled it.
#     return "", 200  # answer within 10 seconds, do slow work afterwards
