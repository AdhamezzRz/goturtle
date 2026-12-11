<?php
/**
 * GoTurtle REST API client.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * Thin wrapper around the WordPress HTTP API.
 *
 * Every call returns the same shape so callers can decide between "show the
 * error" and "try again later":
 *
 *   array(
 *     'ok'        => bool,
 *     'status'    => int,          HTTP status, 0 when the server was not reached
 *     'data'      => array|null,   decoded JSON body
 *     'code'      => string,       GoTurtle error code (e.g. ZONE_NOT_DETECTED) or ''
 *     'message'   => string,       human readable error
 *     'retryable' => bool,         true for network errors, 408/409-in-progress/429 and 5xx
 *     'replayed'  => bool,         true when an Idempotency-Key matched an earlier request
 *   )
 */
class GoTurtle_WC_API {

	/**
	 * Performs a request against /api/v1.
	 *
	 * @param string     $method  HTTP method.
	 * @param string     $path    Path below /api/v1, starting with a slash.
	 * @param array|null $body    JSON body.
	 * @param array      $headers Extra headers.
	 * @param int        $timeout Seconds.
	 * @param array|null $creds   Optional array( 'api_base' => ..., 'api_key' => ... ) to test unsaved settings.
	 * @return array
	 */
	public static function request( $method, $path, $body = null, $headers = array(), $timeout = 15, $creds = null ) {
		$base = $creds ? untrailingslashit( $creds['api_base'] ) : GoTurtle_WC_Settings::api_base();
		$key  = $creds ? $creds['api_key'] : (string) GoTurtle_WC_Settings::get( 'api_key' );

		if ( '' === $base || '' === $key ) {
			return self::failure( 0, 'NOT_CONFIGURED', __( 'Add your GoTurtle API key in WooCommerce → GoTurtle first.', 'goturtle-for-woocommerce' ), false );
		}

		$args = array(
			'method'      => $method,
			'timeout'     => $timeout,
			'redirection' => 0,
			'user-agent'  => 'GoTurtle-WooCommerce/' . GOTURTLE_WC_VERSION . '; WordPress/' . get_bloginfo( 'version' ) . '; WooCommerce/' . ( defined( 'WC_VERSION' ) ? WC_VERSION : '?' ),
			'headers'     => array_merge(
				array(
					'X-Api-Key' => $key,
					'Accept'    => 'application/json',
				),
				$headers
			),
		);
		if ( null !== $body ) {
			$args['headers']['Content-Type'] = 'application/json';
			$args['body']                    = wp_json_encode( $body );
		}

		$response = wp_remote_request( $base . '/api/v1' . $path, $args );
		if ( is_wp_error( $response ) ) {
			/* translators: %s: technical error message. */
			return self::failure( 0, 'UNREACHABLE', sprintf( __( 'GoTurtle could not be reached: %s', 'goturtle-for-woocommerce' ), $response->get_error_message() ), true );
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		$data   = json_decode( (string) wp_remote_retrieve_body( $response ), true );
		$data   = is_array( $data ) ? $data : null;

		if ( $status >= 200 && $status < 300 ) {
			return array(
				'ok'        => true,
				'status'    => $status,
				'data'      => $data,
				'code'      => '',
				'message'   => '',
				'retryable' => false,
				'replayed'  => 'true' === wp_remote_retrieve_header( $response, 'idempotent-replayed' ),
			);
		}

		$code    = isset( $data['code'] ) ? (string) $data['code'] : '';
		$message = '';
		if ( isset( $data['message'] ) ) {
			$message = is_array( $data['message'] ) ? implode( '; ', array_map( 'strval', $data['message'] ) ) : (string) $data['message'];
		}
		if ( '' === $message ) {
			/* translators: %d: HTTP status code. */
			$message = sprintf( __( 'GoTurtle answered with HTTP %d.', 'goturtle-for-woocommerce' ), $status );
		}
		$retryable = $status >= 500 || 408 === $status || 429 === $status || 'IDEMPOTENCY_IN_PROGRESS' === $code;

		$failure         = self::failure( $status, $code, $message, $retryable );
		$failure['data'] = $data;
		return $failure;
	}

	/**
	 * Builds a failure result.
	 *
	 * @param int    $status    HTTP status.
	 * @param string $code      Error code.
	 * @param string $message   Message.
	 * @param bool   $retryable Whether trying again later can help.
	 * @return array
	 */
	private static function failure( $status, $code, $message, $retryable ) {
		return array(
			'ok'        => false,
			'status'    => $status,
			'data'      => null,
			'code'      => $code,
			'message'   => $message,
			'retryable' => $retryable,
			'replayed'  => false,
		);
	}

	/**
	 * Creates a shipment. The idempotency key makes a retry return the first shipment.
	 *
	 * @param array  $payload         Order payload.
	 * @param string $idempotency_key Stable key for this WooCommerce order.
	 * @return array
	 */
	public static function create_order( $payload, $idempotency_key ) {
		return self::request( 'POST', '/orders', $payload, array( 'Idempotency-Key' => $idempotency_key ), 20 );
	}

	/**
	 * Reads one shipment.
	 *
	 * @param string $id GoTurtle order id.
	 * @return array
	 */
	public static function get_order( $id ) {
		return self::request( 'GET', '/orders/' . rawurlencode( $id ) );
	}

	/**
	 * Lists shipments changed since a moment in time (oldest first).
	 *
	 * @param string $since ISO-8601 timestamp.
	 * @param int    $page  Page number.
	 * @return array
	 */
	public static function orders_updated_since( $since, $page = 1 ) {
		$query = array(
			'dateField' => 'updatedAt',
			'from'      => $since,
			'sort'      => 'updatedAt',
			'order'     => 'asc',
			'pageSize'  => 100,
			'page'      => $page,
		);
		return self::request( 'GET', '/orders?' . http_build_query( $query, '', '&', PHP_QUERY_RFC3986 ) );
	}

	/**
	 * Cancels a shipment that was not picked up yet.
	 *
	 * @param string $id     GoTurtle order id.
	 * @param string $reason Reason shown in GoTurtle.
	 * @return array
	 */
	public static function cancel_order( $id, $reason ) {
		return self::request( 'POST', '/orders/' . rawurlencode( $id ) . '/cancel', array( 'reason' => $reason ) );
	}

	/**
	 * Asks for a short-lived link that prints the labels of one or more shipments.
	 *
	 * @param string[] $ids GoTurtle order ids (50 at most).
	 * @return array
	 */
	public static function labels_link( $ids ) {
		return self::request( 'POST', '/orders/labels/link', array( 'ids' => array_values( $ids ) ) );
	}

	/**
	 * Delivery fee for an address.
	 *
	 * @param array $args Quote arguments (address, weightGrams, paymentMethod, codAmountCents, serviceLevel).
	 * @return array
	 */
	public static function quote( $args ) {
		return self::request( 'POST', '/pricing/quote', $args, array(), 5 );
	}

	/**
	 * Connects this store: registers the webhook and reports versions.
	 *
	 * @param array|null $creds Optional unsaved credentials.
	 * @return array
	 */
	public static function connect( $creds = null ) {
		$body = array(
			'platform'        => 'WOOCOMMERCE',
			'siteUrl'         => home_url(),
			'webhookUrl'      => GoTurtle_WC_Settings::webhook_url(),
			'pluginVersion'   => GOTURTLE_WC_VERSION,
			'platformVersion' => defined( 'WC_VERSION' ) ? WC_VERSION : '0',
			'cmsVersion'      => get_bloginfo( 'version' ),
			'phpVersion'      => PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION . '.' . PHP_RELEASE_VERSION,
			'locale'          => get_locale(),
		);
		return self::request( 'PUT', '/plugins/connection', $body, array(), 20, $creds );
	}

	/**
	 * Tells GoTurtle this store was disconnected (removes the webhook).
	 *
	 * @param array|null $creds Optional credentials (used when the saved key was just removed).
	 * @return array
	 */
	public static function disconnect( $creds = null ) {
		$query = array(
			'platform' => 'WOOCOMMERCE',
			'siteUrl'  => home_url(),
		);
		return self::request( 'DELETE', '/plugins/connection?' . http_build_query( $query, '', '&', PHP_QUERY_RFC3986 ), null, array(), 10, $creds );
	}
}
