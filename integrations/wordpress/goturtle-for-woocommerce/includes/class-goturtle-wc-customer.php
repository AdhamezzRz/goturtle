<?php
/**
 * Shows shipment tracking to the customer.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * Tracking in order emails, on the order page and in My Account.
 */
class GoTurtle_WC_Customer {

	/**
	 * Registers hooks.
	 */
	public static function init() {
		add_action( 'woocommerce_email_order_meta', array( __CLASS__, 'email_block' ), 20, 3 );
		add_action( 'woocommerce_order_details_after_order_table', array( __CLASS__, 'order_page_block' ) );
		add_filter( 'woocommerce_my_account_my_orders_actions', array( __CLASS__, 'my_orders_action' ), 10, 2 );
	}

	/**
	 * Whether tracking should be shown for an order.
	 *
	 * @param mixed $order Order.
	 * @return bool
	 */
	private static function visible( $order ) {
		return $order instanceof WC_Order
			&& 'yes' === GoTurtle_WC_Settings::get( 'customer_tracking' )
			&& '' !== (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING )
			&& 'CANCELLED' !== (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS );
	}

	/**
	 * Adds tracking to customer emails.
	 *
	 * @param WC_Order $order         Order.
	 * @param bool     $sent_to_admin Whether this is the admin copy.
	 * @param bool     $plain_text    Whether the email is plain text.
	 */
	public static function email_block( $order, $sent_to_admin = false, $plain_text = false ) {
		if ( ! self::visible( $order ) ) {
			return;
		}
		$number = (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING );
		$url    = GoTurtle_WC_Settings::tracking_url( $number );
		$status = GoTurtle_WC_Settings::status_label( (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS ) );

		if ( $plain_text ) {
			echo "\n" . esc_html__( 'Track your order', 'goturtle-for-woocommerce' ) . "\n";
			/* translators: %s: tracking number. */
			echo esc_html( sprintf( __( 'Tracking number: %s', 'goturtle-for-woocommerce' ), $number ) ) . "\n";
			/* translators: %s: shipment status. */
			echo esc_html( sprintf( __( 'Status: %s', 'goturtle-for-woocommerce' ), $status ) ) . "\n";
			echo esc_url_raw( $url ) . "\n\n";
			return;
		}
		?>
		<div style="margin: 0 0 24px; padding: 16px; border: 1px solid #e5e5e5; border-radius: 6px;">
			<h2 style="margin: 0 0 8px;"><?php esc_html_e( 'Track your order', 'goturtle-for-woocommerce' ); ?></h2>
			<p style="margin: 0 0 4px;">
				<?php
				/* translators: %s: tracking number. */
				echo esc_html( sprintf( __( 'Tracking number: %s', 'goturtle-for-woocommerce' ), $number ) );
				?>
			</p>
			<p style="margin: 0 0 12px;">
				<?php
				/* translators: %s: shipment status. */
				echo esc_html( sprintf( __( 'Status: %s', 'goturtle-for-woocommerce' ), $status ) );
				?>
			</p>
			<p style="margin: 0;"><a href="<?php echo esc_url( $url ); ?>"><?php esc_html_e( 'Follow the delivery live', 'goturtle-for-woocommerce' ); ?></a></p>
		</div>
		<?php
	}

	/**
	 * Adds tracking to the order page (My Account → order, and the thank-you page).
	 *
	 * @param WC_Order $order Order.
	 */
	public static function order_page_block( $order ) {
		if ( ! self::visible( $order ) ) {
			return;
		}
		$number = (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING );
		?>
		<section class="woocommerce-goturtle-tracking">
			<h2><?php esc_html_e( 'Track your order', 'goturtle-for-woocommerce' ); ?></h2>
			<p>
				<?php
				/* translators: %s: tracking number. */
				echo esc_html( sprintf( __( 'Tracking number: %s', 'goturtle-for-woocommerce' ), $number ) );
				?>
				<br />
				<?php
				/* translators: %s: shipment status. */
				echo esc_html( sprintf( __( 'Status: %s', 'goturtle-for-woocommerce' ), GoTurtle_WC_Settings::status_label( (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS ) ) ) );
				?>
			</p>
			<p><a class="button" href="<?php echo esc_url( GoTurtle_WC_Settings::tracking_url( $number ) ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'Follow the delivery live', 'goturtle-for-woocommerce' ); ?></a></p>
		</section>
		<?php
	}

	/**
	 * Adds a "Track" button to the My Account orders list.
	 *
	 * @param array    $actions Row actions.
	 * @param WC_Order $order   Order.
	 * @return array
	 */
	public static function my_orders_action( $actions, $order ) {
		if ( self::visible( $order ) ) {
			$actions['goturtle-track'] = array(
				'url'  => GoTurtle_WC_Settings::tracking_url( (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING ) ),
				'name' => __( 'Track', 'goturtle-for-woocommerce' ),
			);
		}
		return $actions;
	}
}
