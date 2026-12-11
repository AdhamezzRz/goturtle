<?php
/**
 * Plugin Name:       GoTurtle for WooCommerce
 * Description:       Ship WooCommerce orders with GoTurtle: orders are sent automatically, tracking and delivery status come back to the order, labels print from wp-admin and customers get a live tracking link.
 * Version:           1.0.0
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Requires Plugins:  woocommerce
 * Author:            GoTurtle
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       goturtle-for-woocommerce
 * Domain Path:       /languages
 * WC requires at least: 8.2
 * WC tested up to:   11.3
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

define( 'GOTURTLE_WC_VERSION', '1.0.0' );
define( 'GOTURTLE_WC_FILE', __FILE__ );
define( 'GOTURTLE_WC_DIR', plugin_dir_path( __FILE__ ) );
define( 'GOTURTLE_WC_URL', plugin_dir_url( __FILE__ ) );

/*
 * The GoTurtle address this copy talks to by default. When the zip is
 * downloaded from the GoTurtle Brand portal this line already carries that
 * installation's address; it can always be changed on the settings page.
 */
if ( ! defined( 'GOTURTLE_WC_DEFAULT_API_BASE' ) ) {
	define( 'GOTURTLE_WC_DEFAULT_API_BASE', 'https://goturtle.example.com' );
}

/**
 * Declares compatibility with WooCommerce features (High-Performance Order
 * Storage and the cart/checkout blocks). Order data is only ever read and
 * written through the WC_Order CRUD API.
 */
add_action(
	'before_woocommerce_init',
	static function () {
		if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', __FILE__, true );
		}
	}
);

/**
 * Loads the translations shipped with the plugin (Arabic included).
 */
add_action(
	'init',
	static function () {
		load_plugin_textdomain( 'goturtle-for-woocommerce', false, dirname( plugin_basename( __FILE__ ) ) . '/languages' );
	}
);

/**
 * Boots the plugin once WooCommerce is available.
 */
add_action(
	'plugins_loaded',
	static function () {
		if ( ! class_exists( 'WooCommerce' ) ) {
			add_action(
				'admin_notices',
				static function () {
					if ( ! current_user_can( 'activate_plugins' ) ) {
						return;
					}
					echo '<div class="notice notice-error"><p>' . esc_html__( 'GoTurtle for WooCommerce needs WooCommerce to be installed and active.', 'goturtle-for-woocommerce' ) . '</p></div>';
				}
			);
			return;
		}

		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-settings.php';
		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-api.php';
		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-orders.php';
		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-webhook.php';
		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-customer.php';
		require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-admin.php';

		GoTurtle_WC_Orders::init();
		GoTurtle_WC_Webhook::init();
		GoTurtle_WC_Customer::init();
		if ( is_admin() ) {
			GoTurtle_WC_Admin::init();
		}

		add_action(
			'woocommerce_shipping_init',
			static function () {
				require_once GOTURTLE_WC_DIR . 'includes/class-goturtle-wc-shipping-method.php';
			}
		);
		add_filter(
			'woocommerce_shipping_methods',
			static function ( $methods ) {
				$methods['goturtle'] = 'GoTurtle_WC_Shipping_Method';
				return $methods;
			}
		);
	},
	20
);

/**
 * Stops the background jobs when the plugin is switched off. Settings and the
 * tracking data on orders are kept; uninstalling removes the settings.
 */
register_deactivation_hook(
	__FILE__,
	static function () {
		if ( function_exists( 'as_unschedule_all_actions' ) ) {
			as_unschedule_all_actions( '', array(), 'goturtle-wc' );
		}
	}
);
