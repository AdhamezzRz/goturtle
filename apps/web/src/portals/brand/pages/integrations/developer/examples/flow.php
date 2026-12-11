<?php
// GoTurtle API with PHP 7.4+ (cURL extension).
$api       = getenv('GOTURTLE_API_URL') ?: 'https://YOUR-GOTURTLE/api/v1';
$key       = getenv('GOTURTLE_API_KEY'); // your secret key: gt_live_…
$reference = getenv('ORDER_REFERENCE') ?: '1042'; // your own order number

function goturtle(string $method, string $path, ?array $body = null, array $headers = []): array
{
    global $api, $key;
    $ch = curl_init($api . $path);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 20,
        CURLOPT_HTTPHEADER     => array_merge(['X-Api-Key: ' . $key, 'Content-Type: application/json'], $headers),
    ]);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    }
    $raw    = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($raw === false) {
        throw new RuntimeException('GoTurtle could not be reached: ' . curl_error($ch));
    }
    $data = json_decode($raw, true);
    // Errors always look like { statusCode, code, message, details? }.
    if ($status >= 400) {
        throw new RuntimeException(($data['code'] ?? 'ERROR') . ': ' . ($data['message'] ?? $raw), $status);
    }
    return $data;
}

// [create]
// One request creates the shipment: the zone and the fees are worked out from the address.
// Send the same Idempotency-Key again after a timeout and you get the first shipment back, never a second one.
$order = goturtle('POST', '/orders', [
    'brandReference' => $reference,
    'recipient'      => ['name' => 'Mohamed Hassan', 'phone' => '01012345678'],
    'address'        => ['line' => '12 Makram Ebeid St, Nasr City', 'building' => '12', 'floor' => '3', 'apartment' => '7'],
    'package'        => ['description' => '2 t-shirts', 'itemsCount' => 2, 'weightGrams' => 800],
    'paymentMethod'  => 'COD',
    'codAmountCents' => 45000, // 450 EGP, always in piasters
    'serviceLevel'   => 'STANDARD',
], ['Idempotency-Key: order-' . $reference]);
echo 'Tracking number: ' . $order['trackingNumber'] . PHP_EOL;

// [label]
// A link to the printable 4x6 label. It opens in any browser for 15 minutes and carries no API key.
$label = goturtle('POST', '/orders/' . $order['id'] . '/label-link');
echo 'Print: ' . $label['url'] . PHP_EOL;

// [status]
// Read the current status at any time. Webhooks push the same changes to you as they happen.
$current = goturtle('GET', '/orders/' . $order['id']);
echo 'Status: ' . $current['status'] . ' updated ' . $current['updatedAt'] . PHP_EOL;

// [cancel]
// Possible until the courier picks the parcel up (CREATED, PICKUP_ASSIGNED or ON_HOLD).
try {
    $cancelled = goturtle('POST', '/orders/' . $order['id'] . '/cancel', ['reason' => 'Customer changed their mind']);
    echo 'Now: ' . $cancelled['status'] . PHP_EOL;
} catch (RuntimeException $error) {
    if (strpos($error->getMessage(), 'NOT_CANCELLABLE') === 0) {
        echo 'Already with the courier — ask GoTurtle support for a return.' . PHP_EOL;
    } else {
        throw $error;
    }
}
