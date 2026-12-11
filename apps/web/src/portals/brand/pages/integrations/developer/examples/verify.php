<?php
// Verify a GoTurtle webhook with PHP 7.4+.

/** True when the request really comes from GoTurtle. $rawBody must be the exact bytes you received. */
function verify_goturtle_signature(string $rawBody, string $header, string $secret, int $toleranceSeconds = 300): bool
{
    // Header: "t=1730000000,v1=5f2b…"
    $parts = [];
    foreach (explode(',', $header) as $pair) {
        $kv = explode('=', trim($pair), 2);
        if (count($kv) === 2) {
            $parts[$kv[0]] = $kv[1];
        }
    }
    $timestamp = (int) ($parts['t'] ?? 0);
    if (!$timestamp || empty($parts['v1'])) {
        return false;
    }
    if (abs(time() - $timestamp) > $toleranceSeconds) {
        return false; // too old: possible replay
    }
    $expected = hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret);
    return hash_equals($expected, $parts['v1']);
}

// In your endpoint:
//
// $raw = file_get_contents('php://input');
// if (!verify_goturtle_signature($raw, $_SERVER['HTTP_X_GOTURTLE_SIGNATURE'] ?? '', getenv('GOTURTLE_WEBHOOK_SECRET'))) {
//     http_response_code(401);
//     exit;
// }
// $event = json_decode($raw, true); // ['id' => …, 'event' => …, 'createdAt' => …, 'data' => […]]
// // $event['id'] stays the same when GoTurtle retries: skip it if you already handled it.
// http_response_code(200); // answer within 10 seconds, do slow work afterwards
