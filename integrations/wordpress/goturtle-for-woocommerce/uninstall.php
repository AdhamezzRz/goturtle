<?php
/**
 * Runs when the plugin is deleted from the Plugins screen.
 *
 * Removes the plugin's settings, secrets, scheduled jobs and cached quotes,
 * and tells GoTurtle to stop sending updates to this store. Order data
 * (tracking numbers and statuses saved on orders) is kept on purpose: it is
 * part of the store's order history.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

$goturtle_wc_settings = get_option( 'goturtle_wc_settings', array() );

if ( is_array( $goturtle_wc_settings ) && ! empty( $goturtle_wc_settings['api_key'] ) && ! empty( $goturtle_wc_settings['api_base'] ) ) {
	// Best effort: remove this store's webhook in GoTurtle. A failure must not block the uninstall.
	wp_remote_request(
		untrailingslashit( $goturtle_wc_settings['api_base'] ) . '/api/v1/plugins/connection?' . http_build_query(
			array(
				'platform' => 'WOOCOMMERCE',
				'siteUrl'  => home_url(),
			),
			'',
			'&',
			PHP_QUERY_RFC3986
		),
		array(
			'method'      => 'DELETE',
			'timeout'     => 5,
			'redirection' => 0,
			'headers'     => array( 'X-Api-Key' => $goturtle_wc_settings['api_key'] ),
		)
	);
}

delete_option( 'goturtle_wc_settings' );
delete_option( 'goturtle_wc_webhook_secret' );
delete_option( 'goturtle_wc_connection' );
delete_option( 'goturtle_wc_last_sync' );
delete_option( 'goturtle_wc_last_webhook' );

if ( function_exists( 'as_unschedule_all_actions' ) ) {
	as_unschedule_all_actions( '', array(), 'goturtle-wc' );
}

// Cached delivery-fee quotes and one-time notices.
global $wpdb;
// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
$wpdb->query(
	$wpdb->prepare(
		"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s OR option_name LIKE %s",
		$wpdb->esc_like( '_transient_goturtle_wc_' ) . '%',
		$wpdb->esc_like( '_transient_timeout_goturtle_wc_' ) . '%'
	)
);

// Shipping method instances keep their settings in woocommerce_goturtle_<id>_settings.
// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
$wpdb->query(
	$wpdb->prepare(
		"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s",
		$wpdb->esc_like( 'woocommerce_goturtle_' ) . '%'
	)
);
