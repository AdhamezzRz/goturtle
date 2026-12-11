<?php
/**
 * Plugin settings and shared helpers.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * Reads and writes the plugin options. Everything lives in three options:
 *
 * - goturtle_wc_settings        what the merchant chose on the settings page
 * - goturtle_wc_webhook_secret  the signing secret GoTurtle issued for this store
 * - goturtle_wc_connection      the last answer of the connection check (brand, scopes, versions)
 */
class GoTurtle_WC_Settings {

	const OPTION            = 'goturtle_wc_settings';
	const SECRET_OPTION     = 'goturtle_wc_webhook_secret';
	const CONNECTION_OPTION = 'goturtle_wc_connection';
	const SYNC_OPTION       = 'goturtle_wc_last_sync';

	/**
	 * GoTurtle statuses the merchant can map to a WooCommerce status.
	 *
	 * @return string[]
	 */
	public static function mappable_statuses() {
		return array( 'PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_ATTEMPT', 'RETURNED', 'CANCELLED' );
	}

	/**
	 * Default settings.
	 *
	 * @return array
	 */
	public static function defaults() {
		return array(
			'api_base'            => GOTURTLE_WC_DEFAULT_API_BASE,
			'api_key'             => '',
			'auto_send'           => 'yes',
			'auto_send_statuses'  => array( 'processing' ),
			'service_level'       => 'STANDARD',
			'cod_methods'         => array( 'cod' ),
			'default_weight'      => 1000,
			'cancel_with_order'   => 'yes',
			'customer_tracking'   => 'yes',
			'status_map'          => array(
				'PICKED_UP'        => '',
				'OUT_FOR_DELIVERY' => '',
				'DELIVERED'        => 'completed',
				'FAILED_ATTEMPT'   => '',
				'RETURNED'         => '',
				'CANCELLED'        => '',
			),
		);
	}

	/**
	 * All settings merged over the defaults.
	 *
	 * @return array
	 */
	public static function all() {
		$saved = get_option( self::OPTION, array() );
		if ( ! is_array( $saved ) ) {
			$saved = array();
		}
		$settings               = array_merge( self::defaults(), $saved );
		$settings['status_map'] = array_merge( self::defaults()['status_map'], is_array( $settings['status_map'] ) ? $settings['status_map'] : array() );
		return $settings;
	}

	/**
	 * One setting.
	 *
	 * @param string $key Setting name.
	 * @return mixed
	 */
	public static function get( $key ) {
		$all = self::all();
		return isset( $all[ $key ] ) ? $all[ $key ] : null;
	}

	/**
	 * The API address without a trailing slash, e.g. https://app.goturtle.example.
	 *
	 * @return string
	 */
	public static function api_base() {
		return untrailingslashit( (string) self::get( 'api_base' ) );
	}

	/**
	 * Whether an API key was saved.
	 *
	 * @return bool
	 */
	public static function is_configured() {
		return '' !== (string) self::get( 'api_key' ) && '' !== self::api_base();
	}

	/**
	 * Cleans the settings form before it is stored.
	 *
	 * @param mixed $input Raw form values.
	 * @return array
	 */
	public static function sanitize( $input ) {
		$current = self::all();
		$input   = is_array( $input ) ? $input : array();
		$out     = $current;

		if ( isset( $input['api_base'] ) ) {
			$base = esc_url_raw( trim( (string) $input['api_base'] ), array( 'http', 'https' ) );
			// People paste the address with /api/v1 or a trailing slash: keep the site address only.
			$base = preg_replace( '#/api(/v\d+)?/?$#', '', untrailingslashit( $base ) );
			if ( '' === $base ) {
				add_settings_error( self::OPTION, 'goturtle_api_base', __( 'The GoTurtle address is not a valid URL.', 'goturtle-for-woocommerce' ) );
			} else {
				$out['api_base'] = $base;
			}
		}

		// An empty key field means "keep the saved key" (the key is never printed back into the form).
		if ( isset( $input['api_key'] ) && '' !== trim( (string) $input['api_key'] ) ) {
			$key = sanitize_text_field( trim( (string) $input['api_key'] ) );
			if ( 0 === strpos( $key, 'gt_pk_' ) ) {
				add_settings_error( self::OPTION, 'goturtle_api_key', __( 'That is a publishable key for website widgets. The plugin needs a secret API key (it starts with gt_live_).', 'goturtle-for-woocommerce' ) );
			} else {
				$out['api_key'] = $key;
			}
		}
		if ( ! empty( $input['forget_api_key'] ) ) {
			$out['api_key'] = '';
		}

		$out['auto_send']         = empty( $input['auto_send'] ) ? 'no' : 'yes';
		$out['cancel_with_order'] = empty( $input['cancel_with_order'] ) ? 'no' : 'yes';
		$out['customer_tracking'] = empty( $input['customer_tracking'] ) ? 'no' : 'yes';

		$statuses                  = array_keys( wc_get_order_statuses() );
		$picked                    = isset( $input['auto_send_statuses'] ) && is_array( $input['auto_send_statuses'] ) ? array_map( 'sanitize_key', $input['auto_send_statuses'] ) : array();
		$out['auto_send_statuses'] = array_values(
			array_filter(
				$picked,
				static function ( $status ) use ( $statuses ) {
					return in_array( 'wc-' . $status, $statuses, true );
				}
			)
		);

		$level                = isset( $input['service_level'] ) ? strtoupper( sanitize_key( $input['service_level'] ) ) : $current['service_level'];
		$out['service_level'] = array_key_exists( $level, self::service_levels() ) ? $level : 'STANDARD';

		$gateways           = isset( $input['cod_methods'] ) && is_array( $input['cod_methods'] ) ? array_map( 'sanitize_key', $input['cod_methods'] ) : array();
		$out['cod_methods'] = array_values( array_unique( $gateways ) );

		$weight                = isset( $input['default_weight'] ) ? absint( $input['default_weight'] ) : $current['default_weight'];
		$out['default_weight'] = min( 100000, max( 1, $weight ) );

		$map = array();
		foreach ( self::mappable_statuses() as $status ) {
			$target         = isset( $input['status_map'][ $status ] ) ? sanitize_key( $input['status_map'][ $status ] ) : '';
			$map[ $status ] = in_array( 'wc-' . $target, $statuses, true ) ? $target : '';
		}
		$out['status_map'] = $map;

		return $out;
	}

	/**
	 * Service levels GoTurtle offers.
	 *
	 * @return array<string,string>
	 */
	public static function service_levels() {
		return array(
			'STANDARD' => __( 'Standard (24–48 hours)', 'goturtle-for-woocommerce' ),
			'SAME_DAY' => __( 'Same day', 'goturtle-for-woocommerce' ),
			'EXPRESS'  => __( 'Express', 'goturtle-for-woocommerce' ),
		);
	}

	/**
	 * Human label of a GoTurtle shipment status.
	 *
	 * @param string $status Status code, e.g. OUT_FOR_DELIVERY.
	 * @return string
	 */
	public static function status_label( $status ) {
		$labels = array(
			'CREATED'          => __( 'Created', 'goturtle-for-woocommerce' ),
			'PICKUP_ASSIGNED'  => __( 'Pickup assigned', 'goturtle-for-woocommerce' ),
			'PICKED_UP'        => __( 'Picked up', 'goturtle-for-woocommerce' ),
			'RECEIVED_AT_HUB'  => __( 'At the hub', 'goturtle-for-woocommerce' ),
			'ASSIGNED'         => __( 'Assigned to a courier', 'goturtle-for-woocommerce' ),
			'OUT_FOR_DELIVERY' => __( 'Out for delivery', 'goturtle-for-woocommerce' ),
			'DELIVERED'        => __( 'Delivered', 'goturtle-for-woocommerce' ),
			'FAILED_ATTEMPT'   => __( 'Delivery attempt failed', 'goturtle-for-woocommerce' ),
			'RESCHEDULED'      => __( 'Rescheduled', 'goturtle-for-woocommerce' ),
			'ON_HOLD'          => __( 'On hold', 'goturtle-for-woocommerce' ),
			'RETURN_PENDING'   => __( 'Return pending', 'goturtle-for-woocommerce' ),
			'RETURN_OUT'       => __( 'Returning to the store', 'goturtle-for-woocommerce' ),
			'RETURNED'         => __( 'Returned', 'goturtle-for-woocommerce' ),
			'CANCELLED'        => __( 'Cancelled', 'goturtle-for-woocommerce' ),
			'LOST'             => __( 'Lost', 'goturtle-for-woocommerce' ),
			'DAMAGED'          => __( 'Damaged', 'goturtle-for-woocommerce' ),
		);
		return isset( $labels[ $status ] ) ? $labels[ $status ] : $status;
	}

	/**
	 * Statuses after which a shipment does not change any more.
	 *
	 * @return string[]
	 */
	public static function final_statuses() {
		return array( 'DELIVERED', 'RETURNED', 'CANCELLED', 'LOST' );
	}

	/**
	 * Statuses in which GoTurtle still lets the store cancel a shipment.
	 *
	 * @return string[]
	 */
	public static function cancellable_statuses() {
		return array( 'CREATED', 'PICKUP_ASSIGNED', 'ON_HOLD' );
	}

	/**
	 * The last connection check, or an empty array.
	 *
	 * @return array
	 */
	public static function connection() {
		$connection = get_option( self::CONNECTION_OPTION, array() );
		return is_array( $connection ) ? $connection : array();
	}

	/**
	 * Public tracking page of a shipment.
	 *
	 * @param string $tracking_number Tracking number.
	 * @return string
	 */
	public static function tracking_url( $tracking_number ) {
		$connection = self::connection();
		$template   = ! empty( $connection['tracking_url_template'] ) ? $connection['tracking_url_template'] : self::api_base() . '/t/{trackingNumber}';
		return str_replace( '{trackingNumber}', rawurlencode( $tracking_number ), $template );
	}

	/**
	 * Where GoTurtle delivers status updates on this store.
	 *
	 * @return string
	 */
	public static function webhook_url() {
		return rest_url( 'goturtle/v1/webhook' );
	}
}
