<?php
/**
 * Receives signed status webhooks from GoTurtle.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * REST endpoint: POST /wp-json/goturtle/v1/webhook
 *
 * GoTurtle signs every delivery:
 *   X-GoTurtle-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256( secret, "<t>.<raw body>" )>
 * The request is only trusted when that signature matches the secret this
 * store received when it connected, and the timestamp is recent.
 */
class GoTurtle_WC_Webhook {

	const TOLERANCE = 300;

	/**
	 * Registers hooks.
	 */
	public static function init() {
		add_action( 'rest_api_init', array( __CLASS__, 'register_route' ) );
	}

	/**
	 * Registers the REST route.
	 */
	public static function register_route() {
		register_rest_route(
			'goturtle/v1',
			'/webhook',
			array(
				'methods'             => 'POST',
				'callback'            => array( __CLASS__, 'handle' ),
				// Authentication is the HMAC signature checked in handle(): GoTurtle is not a WordPress user.
				'permission_callback' => '__return_true',
			)
		);
	}

	/**
	 * Verifies a signature header against a raw body.
	 *
	 * @param string $header Signature header value.
	 * @param string $body   Raw request body.
	 * @param string $secret Signing secret.
	 * @param int    $now    Current unix time.
	 * @return bool
	 */
	public static function verify( $header, $body, $secret, $now ) {
		if ( '' === (string) $secret || '' === (string) $header ) {
			return false;
		}
		$timestamp  = 0;
		$signatures = array();
		foreach ( explode( ',', $header ) as $part ) {
			$pair = explode( '=', trim( $part ), 2 );
			if ( 2 !== count( $pair ) ) {
				continue;
			}
			if ( 't' === $pair[0] ) {
				$timestamp = (int) $pair[1];
			} elseif ( 'v1' === $pair[0] ) {
				$signatures[] = $pair[1];
			}
		}
		if ( ! $timestamp || ! $signatures || abs( $now - $timestamp ) > self::TOLERANCE ) {
			return false;
		}
		$expected = hash_hmac( 'sha256', $timestamp . '.' . $body, $secret );
		foreach ( $signatures as $signature ) {
			if ( hash_equals( $expected, $signature ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Handles one delivery.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return WP_REST_Response
	 */
	public static function handle( $request ) {
		$secret = (string) get_option( GoTurtle_WC_Settings::SECRET_OPTION, '' );
		$body   = (string) $request->get_body();

		if ( ! self::verify( (string) $request->get_header( 'x_goturtle_signature' ), $body, $secret, time() ) ) {
			return new WP_REST_Response(
				array(
					'ok'    => false,
					'error' => 'INVALID_SIGNATURE',
				),
				401
			);
		}

		$event = json_decode( $body, true );
		if ( ! is_array( $event ) || empty( $event['event'] ) ) {
			return new WP_REST_Response(
				array(
					'ok'    => false,
					'error' => 'INVALID_BODY',
				),
				400
			);
		}

		update_option( 'goturtle_wc_last_webhook', time(), false );

		$data = isset( $event['data'] ) && is_array( $event['data'] ) ? $event['data'] : array();
		if ( 0 !== strpos( (string) $event['event'], 'order.' ) || empty( $data['orderId'] ) || empty( $data['status'] ) ) {
			// ping and any event this version does not use: acknowledge so GoTurtle does not retry.
			return new WP_REST_Response(
				array(
					'ok'      => true,
					'handled' => false,
				),
				200
			);
		}

		$order = GoTurtle_WC_Orders::find_by_shipment( sanitize_text_field( $data['orderId'] ) );
		if ( ! $order ) {
			// A shipment this store did not create (made by hand in the portal, or by another store on the same account).
			return new WP_REST_Response(
				array(
					'ok'      => true,
					'handled' => false,
				),
				200
			);
		}

		// The same delivery can arrive more than once (retries): remember the last few event ids.
		$event_id = isset( $event['id'] ) ? sanitize_text_field( $event['id'] ) : '';
		$seen     = array_filter( explode( ',', (string) $order->get_meta( GoTurtle_WC_Orders::META_EVENTS ) ) );
		if ( $event_id && in_array( $event_id, $seen, true ) ) {
			return new WP_REST_Response(
				array(
					'ok'        => true,
					'duplicate' => true,
				),
				200
			);
		}
		if ( $event_id ) {
			$seen[] = $event_id;
			$order->update_meta_data( GoTurtle_WC_Orders::META_EVENTS, implode( ',', array_slice( $seen, -20 ) ) );
			$order->save();
		}

		$at      = isset( $data['updatedAt'] ) ? $data['updatedAt'] : ( isset( $event['createdAt'] ) ? $event['createdAt'] : gmdate( 'c' ) );
		$reason  = 'FAILED_ATTEMPT' === $data['status'] && ! empty( $data['reason'] ) ? sanitize_text_field( $data['reason'] ) : '';
		$changed = GoTurtle_WC_Orders::apply_status( $order, sanitize_text_field( $data['status'] ), sanitize_text_field( $at ), $reason );

		return new WP_REST_Response(
			array(
				'ok'      => true,
				'handled' => true,
				'changed' => $changed,
			),
			200
		);
	}
}
