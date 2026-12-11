<?php
/**
 * Optional shipping method that charges GoTurtle's live delivery fee.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * "GoTurtle delivery" shipping method.
 *
 * Asks GoTurtle for the delivery fee of the customer's address. Answers are
 * cached, and when GoTurtle cannot answer in time (or does not recognise the
 * area yet) the fallback price is used, so checkout never breaks.
 */
class GoTurtle_WC_Shipping_Method extends WC_Shipping_Method {

	/**
	 * Constructor.
	 *
	 * @param int $instance_id Shipping zone instance id.
	 */
	public function __construct( $instance_id = 0 ) {
		parent::__construct( $instance_id );
		$this->id                 = 'goturtle';
		$this->method_title       = __( 'GoTurtle delivery', 'goturtle-for-woocommerce' );
		$this->method_description = __( 'Charges the live GoTurtle delivery fee for the customer\'s area. If GoTurtle cannot be reached the fallback price is used.', 'goturtle-for-woocommerce' );
		$this->supports           = array( 'shipping-zones', 'instance-settings', 'instance-settings-modal' );

		$this->init_form_fields();
		$this->title = $this->get_option( 'title', __( 'GoTurtle delivery', 'goturtle-for-woocommerce' ) );

		add_action( 'woocommerce_update_options_shipping_' . $this->id, array( $this, 'process_admin_options' ) );
	}

	/**
	 * Settings shown for each shipping zone the method is added to.
	 */
	public function init_form_fields() {
		$this->instance_form_fields = array(
			'title'         => array(
				'title'       => __( 'Name shown to the customer', 'goturtle-for-woocommerce' ),
				'type'        => 'text',
				'default'     => __( 'GoTurtle delivery', 'goturtle-for-woocommerce' ),
				'desc_tip'    => false,
				'description' => '',
			),
			'fallback_cost' => array(
				'title'             => __( 'Fallback price', 'goturtle-for-woocommerce' ),
				'type'              => 'price',
				'default'           => '',
				'description'       => __( 'Charged when the live fee is not available. Leave empty to hide this method in that case.', 'goturtle-for-woocommerce' ),
				'sanitize_callback' => array( $this, 'sanitize_money' ),
			),
			'adjustment'    => array(
				'title'             => __( 'Add to the live fee', 'goturtle-for-woocommerce' ),
				'type'              => 'price',
				'default'           => '0',
				'description'       => __( 'A fixed amount added to (or, when negative, taken off) the GoTurtle fee, in your store currency.', 'goturtle-for-woocommerce' ),
				'sanitize_callback' => array( $this, 'sanitize_money' ),
			),
			'include_cod'   => array(
				'title'       => __( 'Cash on delivery fee', 'goturtle-for-woocommerce' ),
				'type'        => 'checkbox',
				'label'       => __( 'Include GoTurtle\'s cash collection fee in the price', 'goturtle-for-woocommerce' ),
				'default'     => 'no',
				'description' => __( 'The payment method is not known yet when the price is shown, so with this on the collection fee is added for every customer.', 'goturtle-for-woocommerce' ),
			),
			'free_over'     => array(
				'title'             => __( 'Free delivery from', 'goturtle-for-woocommerce' ),
				'type'              => 'price',
				'default'           => '',
				'description'       => __( 'Cart total from which delivery is free. Leave empty for never.', 'goturtle-for-woocommerce' ),
				'sanitize_callback' => array( $this, 'sanitize_money' ),
			),
			'cache_minutes' => array(
				'title'             => __( 'Remember a fee for (minutes)', 'goturtle-for-woocommerce' ),
				'type'              => 'number',
				'default'           => '30',
				'custom_attributes' => array(
					'min'  => '1',
					'max'  => '1440',
					'step' => '1',
				),
			),
		);
	}

	/**
	 * Cleans a money field ('' stays empty).
	 *
	 * @param mixed $value Raw value.
	 * @return string
	 */
	public function sanitize_money( $value ) {
		$value = trim( (string) $value );
		return '' === $value ? '' : (string) wc_format_decimal( $value );
	}

	/**
	 * The method is offered for Egyptian addresses in an EGP store only: GoTurtle
	 * prices are in Egyptian pounds.
	 *
	 * @param array $package Shipping package.
	 * @return bool
	 */
	public function is_available( $package ) {
		$country   = isset( $package['destination']['country'] ) ? $package['destination']['country'] : '';
		$available = $this->is_enabled() && 'EGP' === get_woocommerce_currency() && ( '' === $country || 'EG' === $country );
		// WooCommerce's own filter for shipping-method availability (same name its base class applies), kept so store customisations still work.
		return (bool) apply_filters( 'woocommerce_shipping_' . $this->id . '_is_available', $available, $package, $this ); // phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound
	}

	/**
	 * Adds the rate for a package.
	 *
	 * @param array $package Shipping package.
	 */
	public function calculate_shipping( $package = array() ) {
		$subtotal  = isset( $package['contents_cost'] ) ? (float) $package['contents_cost'] : 0.0;
		$free_over = $this->get_option( 'free_over', '' );
		if ( '' !== $free_over && $subtotal >= (float) $free_over ) {
			$this->add_rate(
				array(
					'id'      => $this->get_rate_id(),
					'label'   => $this->title,
					'cost'    => 0,
					'package' => $package,
				)
			);
			return;
		}

		$fee      = $this->live_fee( $package );
		$fallback = $this->get_option( 'fallback_cost', '' );
		if ( null === $fee ) {
			if ( '' === $fallback ) {
				return;
			}
			$cost = (float) $fallback;
		} else {
			$cost = max( 0, $fee + (float) $this->get_option( 'adjustment', '0' ) );
		}

		$this->add_rate(
			array(
				'id'        => $this->get_rate_id(),
				'label'     => $this->title,
				'cost'      => $cost,
				'package'   => $package,
				'meta_data' => array(
					'goturtle_live' => null === $fee ? 'no' : 'yes',
				),
			)
		);
	}

	/**
	 * Live fee in pounds, or null when it is not available.
	 *
	 * @param array $package Shipping package.
	 * @return float|null
	 */
	private function live_fee( $package ) {
		if ( ! GoTurtle_WC_Settings::is_configured() ) {
			return null;
		}
		$destination = isset( $package['destination'] ) ? $package['destination'] : array();
		$state       = isset( $destination['state'] ) ? (string) $destination['state'] : '';
		$states      = WC()->countries->get_states( 'EG' );
		if ( $state && is_array( $states ) && isset( $states[ $state ] ) ) {
			$state = $states[ $state ];
		}
		$address = implode(
			', ',
			array_filter(
				array(
					isset( $destination['address_1'] ) ? trim( (string) $destination['address_1'] ) : '',
					isset( $destination['address_2'] ) ? trim( (string) $destination['address_2'] ) : '',
					isset( $destination['city'] ) ? trim( (string) $destination['city'] ) : '',
					$state,
				)
			)
		);
		if ( '' === $address ) {
			return null;
		}

		$grams = 0.0;
		if ( ! empty( $package['contents'] ) ) {
			foreach ( $package['contents'] as $line ) {
				$product = isset( $line['data'] ) ? $line['data'] : null;
				if ( $product instanceof WC_Product && $product->needs_shipping() && '' !== (string) $product->get_weight() ) {
					$grams += (float) wc_get_weight( (float) $product->get_weight(), 'g' ) * max( 1, (int) $line['quantity'] );
				}
			}
		}
		$grams = $grams > 0 ? (int) round( $grams ) : (int) GoTurtle_WC_Settings::get( 'default_weight' );
		$grams = min( 100000, max( 1, $grams ) );

		$args = array(
			'address'       => function_exists( 'mb_substr' ) ? mb_substr( $address, 0, 500 ) : substr( $address, 0, 500 ),
			'weightGrams'   => $grams,
			'serviceLevel'  => (string) GoTurtle_WC_Settings::get( 'service_level' ),
			'paymentMethod' => 'PREPAID',
		);
		if ( 'yes' === $this->get_option( 'include_cod', 'no' ) ) {
			// Price it as a cash order of the cart value, rounded to whole pounds so small cart changes reuse the cached answer.
			$args['paymentMethod']  = 'COD';
			$args['codAmountCents'] = min( 10000000, (int) round( isset( $package['contents_cost'] ) ? (float) $package['contents_cost'] : 0 ) * 100 );
		}

		$cache_key = 'goturtle_wc_q_' . md5( wp_json_encode( $args ) . '|' . GoTurtle_WC_Settings::api_base() );
		$cached    = get_transient( $cache_key );
		if ( is_array( $cached ) && array_key_exists( 'fee', $cached ) ) {
			return null === $cached['fee'] ? null : (float) $cached['fee'];
		}

		$response = GoTurtle_WC_API::quote( $args );
		$minutes  = min( 1440, max( 1, (int) $this->get_option( 'cache_minutes', 30 ) ) );
		if ( $response['ok'] && isset( $response['data']['quote']['totalFeesCents'] ) ) {
			$fee = round( (int) $response['data']['quote']['totalFeesCents'] / 100, 2 );
			set_transient( $cache_key, array( 'fee' => $fee ), $minutes * MINUTE_IN_SECONDS );
			return $fee;
		}
		// Remember a miss only briefly: the customer may still be typing the address, and an outage should recover quickly.
		set_transient( $cache_key, array( 'fee' => null ), $response['retryable'] ? MINUTE_IN_SECONDS : 5 * MINUTE_IN_SECONDS );
		return null;
	}
}
