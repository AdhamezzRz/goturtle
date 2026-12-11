<?php
/**
 * Sends WooCommerce orders to GoTurtle and keeps their shipment status in sync.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * Order synchronisation.
 *
 * Sending happens in the background (Action Scheduler, bundled with
 * WooCommerce) so checkout never waits for GoTurtle. Every attempt uses the
 * same Idempotency-Key, so a retry after a timeout returns the first shipment
 * instead of creating a second one. Temporary failures are retried with a
 * growing delay; permanent ones (bad phone, unknown area …) are shown on the
 * order for the merchant to fix.
 */
class GoTurtle_WC_Orders {

	const GROUP = 'goturtle-wc';

	const HOOK_SEND   = 'goturtle_wc_send_order';
	const HOOK_CANCEL = 'goturtle_wc_cancel_shipment';
	const HOOK_SYNC   = 'goturtle_wc_sync';

	const META_ORDER_ID   = '_goturtle_order_id';
	const META_TRACKING   = '_goturtle_tracking_number';
	const META_STATUS     = '_goturtle_status';
	const META_STATUS_AT  = '_goturtle_status_at';
	const META_ERROR      = '_goturtle_last_error';
	const META_ATTEMPTS   = '_goturtle_send_attempts';
	const META_NEXT_RETRY = '_goturtle_next_retry';
	const META_SENT_AT    = '_goturtle_sent_at';
	const META_GENERATION = '_goturtle_generation';
	const META_EVENTS     = '_goturtle_event_ids';
	const META_FEES       = '_goturtle_fees_cents';

	/**
	 * Seconds to wait before retry number N (after the N-th failed attempt).
	 *
	 * @return int[]
	 */
	public static function retry_delays() {
		return array( 60, 300, 900, 3600, 10800, 21600, 43200, 86400 );
	}

	/**
	 * Registers hooks.
	 */
	public static function init() {
		add_action( 'woocommerce_order_status_changed', array( __CLASS__, 'on_status_changed' ), 20, 4 );
		add_action( self::HOOK_SEND, array( __CLASS__, 'run_send' ), 10, 2 );
		add_action( self::HOOK_CANCEL, array( __CLASS__, 'run_cancel' ), 10, 1 );
		add_action( self::HOOK_SYNC, array( __CLASS__, 'run_sync' ) );
		add_action( 'action_scheduler_init', array( __CLASS__, 'ensure_schedule' ) );
	}

	/**
	 * Keeps the hourly status sync scheduled while the plugin is configured.
	 * The sync is the safety net for webhooks that could not be delivered.
	 */
	public static function ensure_schedule() {
		if ( ! function_exists( 'as_has_scheduled_action' ) ) {
			return;
		}
		$scheduled = as_has_scheduled_action( self::HOOK_SYNC, array(), self::GROUP );
		if ( GoTurtle_WC_Settings::is_configured() && ! $scheduled ) {
			as_schedule_recurring_action( time() + HOUR_IN_SECONDS, HOUR_IN_SECONDS, self::HOOK_SYNC, array(), self::GROUP );
		} elseif ( ! GoTurtle_WC_Settings::is_configured() && $scheduled ) {
			as_unschedule_all_actions( self::HOOK_SYNC, array(), self::GROUP );
		}
	}

	// ---------------------------------------------------------------------
	// Triggers
	// ---------------------------------------------------------------------

	/**
	 * Queues the shipment when an order reaches one of the chosen statuses,
	 * and cancels it in GoTurtle when the order is cancelled.
	 *
	 * @param int      $order_id Order id.
	 * @param string   $from     Old status.
	 * @param string   $to       New status.
	 * @param WC_Order $order    Order.
	 */
	public static function on_status_changed( $order_id, $from, $to, $order ) {
		unset( $from );
		if ( ! $order instanceof WC_Order || ! GoTurtle_WC_Settings::is_configured() ) {
			return;
		}

		if ( 'cancelled' === $to && 'yes' === GoTurtle_WC_Settings::get( 'cancel_with_order' ) && self::has_shipment( $order ) ) {
			if ( in_array( (string) $order->get_meta( self::META_STATUS ), GoTurtle_WC_Settings::cancellable_statuses(), true ) ) {
				as_enqueue_async_action( self::HOOK_CANCEL, array( (int) $order_id ), self::GROUP );
			} elseif ( ! in_array( (string) $order->get_meta( self::META_STATUS ), GoTurtle_WC_Settings::final_statuses(), true ) ) {
				$order->add_order_note( __( 'GoTurtle: the shipment is already with the courier and cannot be cancelled from here. Contact GoTurtle support to return it.', 'goturtle-for-woocommerce' ) );
			}
			return;
		}

		if ( 'yes' !== GoTurtle_WC_Settings::get( 'auto_send' ) || ! in_array( $to, (array) GoTurtle_WC_Settings::get( 'auto_send_statuses' ), true ) ) {
			return;
		}
		if ( self::has_shipment( $order ) || ! self::is_shippable( $order ) ) {
			return;
		}
		self::enqueue_send( (int) $order_id );
	}

	/**
	 * Queues a background send (once).
	 *
	 * @param int $order_id Order id.
	 */
	public static function enqueue_send( $order_id ) {
		$args = array( (int) $order_id, 1 );
		if ( function_exists( 'as_has_scheduled_action' ) && as_has_scheduled_action( self::HOOK_SEND, $args, self::GROUP ) ) {
			return;
		}
		as_enqueue_async_action( self::HOOK_SEND, $args, self::GROUP );
	}

	/**
	 * Whether the order has physical items going to Egypt.
	 *
	 * @param WC_Order $order Order.
	 * @return bool
	 */
	public static function is_shippable( $order ) {
		$country = $order->get_shipping_country() ? $order->get_shipping_country() : $order->get_billing_country();
		if ( $country && 'EG' !== $country ) {
			return false;
		}
		foreach ( $order->get_items() as $item ) {
			$product = $item instanceof WC_Order_Item_Product ? $item->get_product() : null;
			if ( ! $product || $product->needs_shipping() ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Whether a live (not cancelled) GoTurtle shipment exists for the order.
	 *
	 * @param WC_Order $order Order.
	 * @return bool
	 */
	public static function has_shipment( $order ) {
		return '' !== (string) $order->get_meta( self::META_ORDER_ID ) && 'CANCELLED' !== (string) $order->get_meta( self::META_STATUS );
	}

	// ---------------------------------------------------------------------
	// Sending
	// ---------------------------------------------------------------------

	/**
	 * Background handler: send, and schedule a retry when the failure is temporary.
	 *
	 * @param int $order_id Order id.
	 * @param int $attempt  Attempt number, starting at 1.
	 */
	public static function run_send( $order_id, $attempt = 1 ) {
		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			return;
		}
		$result = self::send( $order );
		if ( is_wp_error( $result ) && 'retry' === $result->get_error_code() ) {
			$delays = self::retry_delays();
			$order  = wc_get_order( $order_id );
			if ( $attempt <= count( $delays ) ) {
				$when = time() + $delays[ $attempt - 1 ];
				as_schedule_single_action( $when, self::HOOK_SEND, array( (int) $order_id, $attempt + 1 ), self::GROUP );
				$order->update_meta_data( self::META_NEXT_RETRY, $when );
				$order->save();
				if ( 1 === (int) $attempt ) {
					/* translators: %s: error message. */
					$order->add_order_note( sprintf( __( 'GoTurtle: the order could not be sent yet (%s). It will be retried automatically.', 'goturtle-for-woocommerce' ), $result->get_error_message() ) );
				}
			} else {
				$order->delete_meta_data( self::META_NEXT_RETRY );
				$order->save();
				/* translators: %s: error message. */
				$order->add_order_note( sprintf( __( 'GoTurtle: gave up sending this order after several attempts (%s). Use "Send to GoTurtle" to try again.', 'goturtle-for-woocommerce' ), $result->get_error_message() ) );
			}
		}
	}

	/**
	 * Sends one order now.
	 *
	 * @param WC_Order $order Order.
	 * @return true|WP_Error True when a shipment exists afterwards. Error code "retry" means a temporary failure.
	 */
	public static function send( $order ) {
		if ( self::has_shipment( $order ) ) {
			return true;
		}
		$payload = self::build_payload( $order );
		if ( is_wp_error( $payload ) ) {
			self::record_failure( $order, $payload->get_error_message(), true );
			return $payload;
		}

		$order->update_meta_data( self::META_ATTEMPTS, (int) $order->get_meta( self::META_ATTEMPTS ) + 1 );
		$order->save();

		$response = GoTurtle_WC_API::create_order( $payload, self::idempotency_key( $order ) );

		if ( ! $response['ok'] && 'DUPLICATE_REFERENCE' === $response['code'] && ! empty( $response['data']['details']['orderId'] ) ) {
			// The same order number already exists in GoTurtle (created by hand or by an earlier attempt): link it instead of shipping twice.
			$existing = GoTurtle_WC_API::get_order( $response['data']['details']['orderId'] );
			if ( $existing['ok'] ) {
				self::store_shipment( $order, $existing['data'], true );
				return true;
			}
			$response = $existing;
		}

		if ( $response['ok'] ) {
			self::store_shipment( $order, $response['data'], false );
			return true;
		}

		if ( $response['retryable'] ) {
			self::record_failure( $order, $response['message'], false );
			return new WP_Error( 'retry', $response['message'] );
		}
		self::record_failure( $order, self::friendly_error( $response ), true );
		return new WP_Error( 'rejected', self::friendly_error( $response ) );
	}

	/**
	 * Saves the shipment on the order.
	 *
	 * @param WC_Order $order   Order.
	 * @param array    $data    GoTurtle order.
	 * @param bool     $adopted Whether an existing shipment was linked.
	 */
	private static function store_shipment( $order, $data, $adopted ) {
		$order->update_meta_data( self::META_ORDER_ID, sanitize_text_field( $data['id'] ) );
		$order->update_meta_data( self::META_TRACKING, sanitize_text_field( $data['trackingNumber'] ) );
		$order->update_meta_data( self::META_STATUS, sanitize_text_field( $data['status'] ) );
		$order->update_meta_data( self::META_STATUS_AT, isset( $data['updatedAt'] ) ? sanitize_text_field( $data['updatedAt'] ) : gmdate( 'c' ) );
		$order->update_meta_data( self::META_SENT_AT, time() );
		if ( isset( $data['totalFeesCents'] ) ) {
			$order->update_meta_data( self::META_FEES, (int) $data['totalFeesCents'] );
		}
		$order->delete_meta_data( self::META_ERROR );
		$order->delete_meta_data( self::META_NEXT_RETRY );
		$order->save();

		if ( $adopted ) {
			/* translators: %s: tracking number. */
			$note = __( 'GoTurtle: linked to the existing shipment %s (same order number).', 'goturtle-for-woocommerce' );
		} else {
			/* translators: %s: tracking number. */
			$note = __( 'GoTurtle: shipment created, tracking number %s.', 'goturtle-for-woocommerce' );
		}
		$order->add_order_note( sprintf( $note, sanitize_text_field( $data['trackingNumber'] ) ) );

		/**
		 * Fires after a GoTurtle shipment was created or linked for an order.
		 *
		 * @param WC_Order $order Order.
		 * @param array    $data  GoTurtle order as returned by the API.
		 */
		do_action( 'goturtle_wc_shipment_created', $order, $data );
	}

	/**
	 * Remembers why the order was not sent.
	 *
	 * @param WC_Order $order     Order.
	 * @param string   $message   Error.
	 * @param bool     $with_note Whether to add an order note.
	 */
	private static function record_failure( $order, $message, $with_note ) {
		$previous = (string) $order->get_meta( self::META_ERROR );
		$order->update_meta_data( self::META_ERROR, wp_strip_all_tags( $message ) );
		$order->save();
		if ( $with_note && $previous !== $message ) {
			/* translators: %s: error message. */
			$order->add_order_note( sprintf( __( 'GoTurtle: the order was not sent — %s', 'goturtle-for-woocommerce' ), $message ) );
		}
	}

	/**
	 * Turns an API error into advice the merchant can act on.
	 *
	 * @param array $response API result.
	 * @return string
	 */
	public static function friendly_error( $response ) {
		switch ( $response['code'] ) {
			case 'ZONE_NOT_DETECTED':
				return __( 'GoTurtle could not recognise the delivery area. Add the district name (for example "Nasr City" or "مدينة نصر") to the shipping address and send again.', 'goturtle-for-woocommerce' );
			case 'ZONE_INACTIVE':
				return __( 'GoTurtle does not deliver to this area at the moment.', 'goturtle-for-woocommerce' );
			case 'INVALID_PHONE':
				return __( 'The customer phone is not a valid Egyptian mobile number (01XXXXXXXXX). Correct it on the order and send again.', 'goturtle-for-woocommerce' );
			case 'NO_PICKUP_LOCATION':
				return __( 'Your GoTurtle account has no pickup location yet. Add one in the GoTurtle Brand portal.', 'goturtle-for-woocommerce' );
			case 'BRAND_INACTIVE':
				return __( 'Your GoTurtle account is not active yet. Contact GoTurtle to activate it.', 'goturtle-for-woocommerce' );
		}
		if ( 401 === $response['status'] ) {
			return __( 'GoTurtle rejected the API key. Check it in WooCommerce → GoTurtle.', 'goturtle-for-woocommerce' );
		}
		if ( 403 === $response['status'] ) {
			return __( 'The API key is not allowed to do this. Create a key with the orders.create, orders.read and orders.cancel permissions.', 'goturtle-for-woocommerce' );
		}
		return $response['message'];
	}

	/**
	 * The Idempotency-Key of an order: stable across retries, different after
	 * a cancelled shipment is deliberately sent again.
	 *
	 * @param WC_Order $order Order.
	 * @return string
	 */
	public static function idempotency_key( $order ) {
		$generation = max( 1, (int) $order->get_meta( self::META_GENERATION ) );
		return 'woo-' . substr( md5( home_url() ), 0, 12 ) . '-' . $order->get_id() . '-' . $generation;
	}

	/**
	 * Maps a WooCommerce order to the GoTurtle create-order body.
	 *
	 * @param WC_Order $order Order.
	 * @return array|WP_Error
	 */
	public static function build_payload( $order ) {
		$settings = GoTurtle_WC_Settings::all();
		$shipping = $order->has_shipping_address();

		$name = trim( $shipping ? $order->get_formatted_shipping_full_name() : $order->get_formatted_billing_full_name() );
		if ( '' === $name ) {
			$name = trim( $order->get_formatted_billing_full_name() );
		}
		$phone = $shipping && $order->get_shipping_phone() ? $order->get_shipping_phone() : $order->get_billing_phone();
		if ( '' === trim( (string) $phone ) ) {
			return new WP_Error( 'invalid', __( 'The order has no customer phone number. GoTurtle needs an Egyptian mobile number to deliver.', 'goturtle-for-woocommerce' ) );
		}

		$get   = static function ( $field ) use ( $order, $shipping ) {
			$method = ( $shipping ? 'get_shipping_' : 'get_billing_' ) . $field;
			return trim( (string) $order->$method() );
		};
		$state = $get( 'state' );
		$names = WC()->countries->get_states( 'EG' );
		if ( $state && is_array( $names ) && isset( $names[ $state ] ) ) {
			$state = $names[ $state ];
		}
		$line = implode( ', ', array_filter( array( $get( 'address_1' ), $get( 'address_2' ), $get( 'city' ), $state ) ) );
		if ( function_exists( 'mb_strlen' ) ? mb_strlen( $line ) < 5 : strlen( $line ) < 5 ) {
			return new WP_Error( 'invalid', __( 'The order has no delivery address.', 'goturtle-for-woocommerce' ) );
		}

		$is_cod = in_array( $order->get_payment_method(), (array) $settings['cod_methods'], true );
		if ( $is_cod && 'EGP' !== $order->get_currency() ) {
			/* translators: %s: currency code. */
			return new WP_Error( 'invalid', sprintf( __( 'Cash on delivery is collected in Egyptian pounds, but this order is in %s.', 'goturtle-for-woocommerce' ), $order->get_currency() ) );
		}

		$items       = 0;
		$weight      = 0.0;
		$description = array();
		foreach ( $order->get_items() as $item ) {
			if ( ! $item instanceof WC_Order_Item_Product ) {
				continue;
			}
			$product = $item->get_product();
			if ( $product && ! $product->needs_shipping() ) {
				continue;
			}
			$qty           = max( 1, (int) $item->get_quantity() );
			$items        += $qty;
			$description[] = $qty . ' × ' . $item->get_name();
			if ( $product && '' !== (string) $product->get_weight() ) {
				$weight += (float) wc_get_weight( (float) $product->get_weight(), 'g' ) * $qty;
			}
		}
		$grams = $weight > 0 ? (int) round( $weight ) : (int) $settings['default_weight'];

		$generation = max( 1, (int) $order->get_meta( self::META_GENERATION ) );
		$reference  = (string) $order->get_order_number();
		if ( $generation > 1 ) {
			$reference .= '-R' . $generation;
		}

		$payload = array(
			'brandReference' => self::clip( $reference, 100 ),
			'externalId'     => self::clip( 'woo:' . wp_parse_url( home_url(), PHP_URL_HOST ) . ':' . $order->get_id(), 100 ),
			'serviceLevel'   => $settings['service_level'],
			'recipient'      => array(
				'name'  => self::clip( $name, 150 ),
				'phone' => self::clip( $phone, 25 ),
			),
			'address'        => array(
				'line' => self::clip( $line, 500 ),
			),
			'package'        => array(
				'description' => self::clip( implode( ', ', $description ), 500 ),
				'itemsCount'  => min( 999, max( 1, $items ) ),
				'weightGrams' => min( 100000, max( 1, $grams ) ),
			),
			'paymentMethod'  => $is_cod ? 'COD' : 'PREPAID',
			'codAmountCents' => $is_cod ? (int) round( (float) $order->get_total() * 100 ) : 0,
			'tags'           => array( 'woocommerce' ),
		);
		$note    = trim( (string) $order->get_customer_note() );
		if ( '' !== $note ) {
			$payload['notes'] = self::clip( $note, 1000 );
		}
		$zone_id = (string) $order->get_meta( '_goturtle_zone_id' );
		if ( '' !== $zone_id ) {
			$payload['address']['zoneId'] = $zone_id;
		}

		/**
		 * Filters the body sent to GoTurtle for an order.
		 *
		 * @param array    $payload Create-order body (see the GoTurtle API reference).
		 * @param WC_Order $order   Order.
		 */
		return apply_filters( 'goturtle_wc_order_payload', $payload, $order );
	}

	/**
	 * Cuts a string to a maximum number of characters.
	 *
	 * @param string $value Text.
	 * @param int    $max   Maximum length.
	 * @return string
	 */
	private static function clip( $value, $max ) {
		$value = wp_strip_all_tags( (string) $value );
		return function_exists( 'mb_substr' ) ? mb_substr( $value, 0, $max ) : substr( $value, 0, $max );
	}

	/**
	 * Lets a cancelled shipment be sent again under a new reference.
	 *
	 * @param WC_Order $order Order.
	 */
	public static function prepare_resend( $order ) {
		if ( 'CANCELLED' !== (string) $order->get_meta( self::META_STATUS ) ) {
			return;
		}
		$order->update_meta_data( self::META_GENERATION, max( 1, (int) $order->get_meta( self::META_GENERATION ) ) + 1 );
		foreach ( array( self::META_ORDER_ID, self::META_TRACKING, self::META_STATUS, self::META_STATUS_AT, self::META_ERROR, self::META_NEXT_RETRY ) as $key ) {
			$order->delete_meta_data( $key );
		}
		$order->save();
	}

	// ---------------------------------------------------------------------
	// Cancelling
	// ---------------------------------------------------------------------

	/**
	 * Background handler for a cancelled WooCommerce order.
	 *
	 * @param int $order_id Order id.
	 */
	public static function run_cancel( $order_id ) {
		$order = wc_get_order( $order_id );
		if ( $order ) {
			self::cancel( $order, __( 'Order cancelled in WooCommerce', 'goturtle-for-woocommerce' ) );
		}
	}

	/**
	 * Cancels the shipment in GoTurtle.
	 *
	 * @param WC_Order $order  Order.
	 * @param string   $reason Reason.
	 * @return true|WP_Error
	 */
	public static function cancel( $order, $reason ) {
		$id = (string) $order->get_meta( self::META_ORDER_ID );
		if ( '' === $id ) {
			return new WP_Error( 'missing', __( 'This order has no GoTurtle shipment.', 'goturtle-for-woocommerce' ) );
		}
		$response = GoTurtle_WC_API::cancel_order( $id, $reason );
		if ( ! $response['ok'] ) {
			$message = 'NOT_CANCELLABLE' === $response['code']
				? __( 'The shipment was already picked up and cannot be cancelled any more.', 'goturtle-for-woocommerce' )
				: self::friendly_error( $response );
			/* translators: %s: error message. */
			$order->add_order_note( sprintf( __( 'GoTurtle: the shipment could not be cancelled — %s', 'goturtle-for-woocommerce' ), $message ) );
			return new WP_Error( 'rejected', $message );
		}
		self::apply_status( $order, 'CANCELLED', isset( $response['data']['updatedAt'] ) ? $response['data']['updatedAt'] : gmdate( 'c' ), '', false );
		return true;
	}

	// ---------------------------------------------------------------------
	// Status updates
	// ---------------------------------------------------------------------

	/**
	 * Finds the WooCommerce order of a GoTurtle shipment.
	 *
	 * @param string $goturtle_id GoTurtle order id.
	 * @return WC_Order|null
	 */
	public static function find_by_shipment( $goturtle_id ) {
		if ( '' === (string) $goturtle_id ) {
			return null;
		}
		$orders = wc_get_orders(
			array(
				'limit'      => 1,
				'type'       => 'shop_order',
				'status'     => 'any',
				'meta_key'   => self::META_ORDER_ID, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
				'meta_value' => $goturtle_id, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value
			)
		);
		return $orders ? $orders[0] : null;
	}

	/**
	 * Records a shipment status on the order and, when the merchant mapped it,
	 * moves the WooCommerce order status.
	 *
	 * @param WC_Order $order      Order.
	 * @param string   $status     GoTurtle status.
	 * @param string   $at         ISO-8601 time of the change.
	 * @param string   $reason     Machine reason code (failed attempts) or ''.
	 * @param bool     $map_status Whether to apply the WooCommerce status mapping.
	 * @return bool Whether anything changed.
	 */
	public static function apply_status( $order, $status, $at, $reason = '', $map_status = true ) {
		$status   = strtoupper( sanitize_key( $status ) );
		$previous = (string) $order->get_meta( self::META_STATUS );
		$known_at = strtotime( (string) $order->get_meta( self::META_STATUS_AT ) );
		$new_at   = strtotime( (string) $at );

		// Updates can arrive late or twice (webhook retries, the hourly sync): never go back in time.
		if ( $known_at && $new_at && $new_at < $known_at ) {
			return false;
		}
		if ( $previous === $status ) {
			return false;
		}
		if ( in_array( $previous, GoTurtle_WC_Settings::final_statuses(), true ) ) {
			return false;
		}

		$order->update_meta_data( self::META_STATUS, $status );
		$order->update_meta_data( self::META_STATUS_AT, $new_at ? gmdate( 'c', $new_at ) : gmdate( 'c' ) );
		$order->save();

		$label = GoTurtle_WC_Settings::status_label( $status );
		if ( $reason ) {
			/* translators: 1: shipment status, 2: reason, e.g. "customer did not answer". */
			$note = sprintf( __( 'GoTurtle: %1$s (%2$s).', 'goturtle-for-woocommerce' ), $label, self::reason_label( $reason ) );
		} else {
			/* translators: %s: shipment status. */
			$note = sprintf( __( 'GoTurtle: %s.', 'goturtle-for-woocommerce' ), $label );
		}

		$map    = (array) GoTurtle_WC_Settings::get( 'status_map' );
		$target = $map_status && ! empty( $map[ $status ] ) ? $map[ $status ] : '';
		// Never reopen an order the merchant already closed by hand.
		if ( $target && $order->get_status() !== $target && ! in_array( $order->get_status(), array( 'refunded', 'cancelled', 'trash' ), true ) ) {
			$order->update_status( $target, $note );
		} else {
			$order->add_order_note( $note );
		}

		/**
		 * Fires when the GoTurtle status of an order changed.
		 *
		 * @param WC_Order $order    Order.
		 * @param string   $status   New GoTurtle status.
		 * @param string   $previous Previous GoTurtle status.
		 */
		do_action( 'goturtle_wc_status_changed', $order, $status, $previous );
		return true;
	}

	/**
	 * Human label for a failed-attempt reason code.
	 *
	 * @param string $reason Reason code.
	 * @return string
	 */
	public static function reason_label( $reason ) {
		$labels = array(
			'CUSTOMER_UNREACHABLE' => __( 'customer did not answer', 'goturtle-for-woocommerce' ),
			'CUSTOMER_REFUSED'     => __( 'customer refused the parcel', 'goturtle-for-woocommerce' ),
			'CUSTOMER_RESCHEDULED' => __( 'customer asked for another day', 'goturtle-for-woocommerce' ),
			'CUSTOMER_NOT_PRESENT' => __( 'customer was not at the address', 'goturtle-for-woocommerce' ),
			'WRONG_ADDRESS'        => __( 'wrong address', 'goturtle-for-woocommerce' ),
			'INCOMPLETE_ADDRESS'   => __( 'incomplete address', 'goturtle-for-woocommerce' ),
			'NO_CASH'              => __( 'customer did not have the cash', 'goturtle-for-woocommerce' ),
			'OUT_OF_ZONE'          => __( 'address outside the delivery area', 'goturtle-for-woocommerce' ),
			'PACKAGE_DAMAGED'      => __( 'parcel damaged', 'goturtle-for-woocommerce' ),
			'SECURITY_ACCESS'      => __( 'courier could not enter the building or compound', 'goturtle-for-woocommerce' ),
			'OTHER'                => __( 'other reason', 'goturtle-for-woocommerce' ),
		);
		return isset( $labels[ $reason ] ) ? $labels[ $reason ] : strtolower( str_replace( '_', ' ', $reason ) );
	}

	/**
	 * Reads the live status of one shipment from GoTurtle.
	 *
	 * @param WC_Order $order Order.
	 * @return true|WP_Error
	 */
	public static function refresh( $order ) {
		$id = (string) $order->get_meta( self::META_ORDER_ID );
		if ( '' === $id ) {
			return new WP_Error( 'missing', __( 'This order has no GoTurtle shipment.', 'goturtle-for-woocommerce' ) );
		}
		$response = GoTurtle_WC_API::get_order( $id );
		if ( ! $response['ok'] ) {
			return new WP_Error( 'failed', self::friendly_error( $response ) );
		}
		self::apply_status( $order, $response['data']['status'], isset( $response['data']['updatedAt'] ) ? $response['data']['updatedAt'] : gmdate( 'c' ) );
		return true;
	}

	/**
	 * Hourly safety net: applies every shipment change since the last run, so
	 * the store catches up even if a webhook never arrived. Also refreshes the
	 * connection once a day (plugin version check, webhook registration).
	 */
	public static function run_sync() {
		if ( ! GoTurtle_WC_Settings::is_configured() ) {
			return;
		}
		$since  = (string) get_option( GoTurtle_WC_Settings::SYNC_OPTION, '' );
		$since  = $since ? $since : gmdate( 'c', time() - DAY_IN_SECONDS );
		$latest = $since;

		for ( $page = 1; $page <= 10; $page++ ) {
			$response = GoTurtle_WC_API::orders_updated_since( $since, $page );
			if ( ! $response['ok'] || empty( $response['data']['data'] ) ) {
				break;
			}
			foreach ( $response['data']['data'] as $row ) {
				if ( isset( $row['updatedAt'] ) && strtotime( $row['updatedAt'] ) > strtotime( $latest ) ) {
					$latest = $row['updatedAt'];
				}
				$order = self::find_by_shipment( $row['id'] );
				if ( $order ) {
					self::apply_status( $order, $row['status'], isset( $row['updatedAt'] ) ? $row['updatedAt'] : gmdate( 'c' ) );
				}
			}
			if ( $page >= (int) $response['data']['meta']['totalPages'] ) {
				break;
			}
		}
		// Step back a minute so a change committed during the run is not skipped next time.
		update_option( GoTurtle_WC_Settings::SYNC_OPTION, gmdate( 'c', strtotime( $latest ) - MINUTE_IN_SECONDS ), false );

		$connection = GoTurtle_WC_Settings::connection();
		if ( empty( $connection['checked_at'] ) || time() - (int) $connection['checked_at'] > DAY_IN_SECONDS ) {
			self::connect();
		}
	}

	/**
	 * Connects the store to GoTurtle and stores what came back (brand, scopes,
	 * webhook secret, latest plugin version).
	 *
	 * @param array|null $creds Optional unsaved credentials to test.
	 * @return array API result.
	 */
	public static function connect( $creds = null ) {
		$response = GoTurtle_WC_API::connect( $creds );
		if ( ! $response['ok'] ) {
			update_option(
				GoTurtle_WC_Settings::CONNECTION_OPTION,
				array(
					'ok'         => false,
					'error'      => self::friendly_error( $response ),
					'checked_at' => time(),
				),
				false
			);
			return $response;
		}
		$data = $response['data'];
		if ( ! empty( $data['webhook']['secret'] ) ) {
			update_option( GoTurtle_WC_Settings::SECRET_OPTION, sanitize_text_field( $data['webhook']['secret'] ), false );
		}
		update_option(
			GoTurtle_WC_Settings::CONNECTION_OPTION,
			array(
				'ok'                    => true,
				'brand'                 => isset( $data['brand']['name'] ) ? sanitize_text_field( $data['brand']['name'] ) : '',
				'missing_scopes'        => isset( $data['key']['missingScopes'] ) ? array_map( 'sanitize_text_field', (array) $data['key']['missingScopes'] ) : array(),
				'webhook'               => ! empty( $data['webhook']['isActive'] ),
				'webhook_error'         => isset( $data['webhookError']['message'] ) ? sanitize_text_field( $data['webhookError']['message'] ) : '',
				'latest_version'        => isset( $data['plugin']['latestVersion'] ) ? sanitize_text_field( (string) $data['plugin']['latestVersion'] ) : '',
				'download_url'          => isset( $data['plugin']['downloadUrl'] ) ? esc_url_raw( $data['plugin']['downloadUrl'] ) : '',
				'tracking_url_template' => isset( $data['trackingUrlTemplate'] ) ? sanitize_text_field( $data['trackingUrlTemplate'] ) : '',
				'warnings'              => isset( $data['warnings'] ) ? array_map( 'sanitize_text_field', wp_list_pluck( (array) $data['warnings'], 'message' ) ) : array(),
				'checked_at'            => time(),
			),
			false
		);
		return $response;
	}
}
