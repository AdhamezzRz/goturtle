// Verify a GoTurtle webhook with Node.js (no packages).
import crypto from 'node:crypto';

/** True when the request really comes from GoTurtle. rawBody must be the exact bytes you received. */
export function verifyGoTurtleSignature(rawBody, header, secret, toleranceSeconds = 300) {
  // Header: "t=1730000000,v1=5f2b…"
  const parts = Object.fromEntries(
    String(header ?? '')
      .split(',')
      .map((pair) => pair.trim().split('=')),
  );
  const timestamp = Number(parts.t);
  if (!timestamp || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSeconds) return false; // too old: possible replay
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return expected.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}

// Express: keep the raw body, because the signature covers the exact bytes.
//
// app.post('/webhooks/goturtle', express.raw({ type: 'application/json' }), (req, res) => {
//   const ok = verifyGoTurtleSignature(req.body, req.get('X-GoTurtle-Signature'), process.env.GOTURTLE_WEBHOOK_SECRET);
//   if (!ok) return res.sendStatus(401);
//   const event = JSON.parse(req.body); // { id, event, createdAt, data }
//   // event.id stays the same when GoTurtle retries: skip it if you already handled it.
//   res.sendStatus(200); // answer within 10 seconds, do slow work afterwards
// });
