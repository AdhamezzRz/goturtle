<?php
/**
 * Everything the merchant sees in wp-admin.
 *
 * @package GoTurtle_For_WooCommerce
 */

defined( 'ABSPATH' ) || exit;

/**
 * Settings page, order screen box, order list column, bulk actions, notices.
 */
class GoTurtle_WC_Admin {

	const PAGE = 'goturtle-wc';

	/**
	 * Hook suffix of the settings page.
	 *
	 * @var string
	 */
	private static $page_hook = '';

	/**
	 * Registers hooks.
	 */
	public static function init() {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ), 60 );
		add_action( 'admin_init', array( __CLASS__, 'register_settings' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'assets' ) );
		add_action( 'admin_notices', array( __CLASS__, 'notices' ) );
		add_filter( 'plugin_action_links_' . plugin_basename( GOTURTLE_WC_FILE ), array( __CLASS__, 'plugin_links' ) );

		add_action( 'update_option_' . GoTurtle_WC_Settings::OPTION, array( __CLASS__, 'on_settings_saved' ), 10, 2 );
		add_action( 'add_option_' . GoTurtle_WC_Settings::OPTION, array( __CLASS__, 'on_settings_added' ), 10, 2 );
		add_action( 'wp_ajax_goturtle_wc_test', array( __CLASS__, 'ajax_test' ) );
		add_action( 'admin_post_goturtle_wc_order', array( __CLASS__, 'handle_order_action' ) );

		add_action( 'add_meta_boxes', array( __CLASS__, 'meta_box' ) );
		add_filter( 'woocommerce_order_actions', array( __CLASS__, 'order_actions' ), 10, 2 );
		add_action( 'woocommerce_order_action_goturtle_send', array( __CLASS__, 'order_action_send' ) );

		// Orders list: classic (posts) screen and the High-Performance Order Storage screen.
		foreach ( array( 'edit-shop_order', 'woocommerce_page_wc-orders' ) as $screen ) {
			add_filter( 'bulk_actions-' . $screen, array( __CLASS__, 'bulk_actions' ) );
			add_filter( 'handle_bulk_actions-' . $screen, array( __CLASS__, 'handle_bulk' ), 10, 3 );
		}
		add_filter( 'manage_edit-shop_order_columns', array( __CLASS__, 'columns' ), 20 );
		add_filter( 'manage_woocommerce_page_wc-orders_columns', array( __CLASS__, 'columns' ), 20 );
		add_action( 'manage_shop_order_posts_custom_column', array( __CLASS__, 'column' ), 10, 2 );
		add_action( 'manage_woocommerce_page_wc-orders_custom_column', array( __CLASS__, 'column' ), 10, 2 );
	}

	// ---------------------------------------------------------------------
	// Settings page
	// ---------------------------------------------------------------------

	/**
	 * Adds WooCommerce → GoTurtle.
	 */
	public static function menu() {
		self::$page_hook = (string) add_submenu_page(
			'woocommerce',
			__( 'GoTurtle delivery', 'goturtle-for-woocommerce' ),
			__( 'GoTurtle', 'goturtle-for-woocommerce' ),
			'manage_woocommerce',
			self::PAGE,
			array( __CLASS__, 'render_page' )
		);
	}

	/**
	 * Registers the option with its sanitizer.
	 */
	public static function register_settings() {
		register_setting(
			'goturtle_wc',
			GoTurtle_WC_Settings::OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => array( 'GoTurtle_WC_Settings', 'sanitize' ),
				'show_in_rest'      => false,
			)
		);
	}

	/**
	 * Adds a Settings link on the Plugins screen.
	 *
	 * @param array $links Links.
	 * @return array
	 */
	public static function plugin_links( $links ) {
		array_unshift( $links, '<a href="' . esc_url( self::page_url() ) . '">' . esc_html__( 'Settings', 'goturtle-for-woocommerce' ) . '</a>' );
		return $links;
	}

	/**
	 * URL of the settings page.
	 *
	 * @return string
	 */
	public static function page_url() {
		return admin_url( 'admin.php?page=' . self::PAGE );
	}

	/**
	 * Loads the stylesheet and script on our screens only.
	 *
	 * @param string $hook Current admin page.
	 */
	public static function assets( $hook ) {
		$screen    = get_current_screen();
		$screen_id = $screen ? $screen->id : '';
		$ours      = $hook === self::$page_hook || in_array( $screen_id, array( 'shop_order', 'edit-shop_order', 'woocommerce_page_wc-orders' ), true );
		if ( ! $ours ) {
			return;
		}
		wp_enqueue_style( 'goturtle-wc-admin', GOTURTLE_WC_URL . 'assets/admin.css', array(), GOTURTLE_WC_VERSION );
		wp_enqueue_script( 'goturtle-wc-admin', GOTURTLE_WC_URL . 'assets/admin.js', array(), GOTURTLE_WC_VERSION, true );
		wp_localize_script(
			'goturtle-wc-admin',
			'goturtleWc',
			array(
				'ajaxUrl' => admin_url( 'admin-ajax.php' ),
				'nonce'   => wp_create_nonce( 'goturtle_wc_test' ),
				'i18n'    => array(
					'testing' => __( 'Checking…', 'goturtle-for-woocommerce' ),
					'failed'  => __( 'The check could not be completed. Try again.', 'goturtle-for-woocommerce' ),
				),
			)
		);
	}

	/**
	 * Connects (or disconnects) the store after the settings changed.
	 *
	 * @param mixed $previous Previous value.
	 * @param mixed $value    New value.
	 */
	public static function on_settings_saved( $previous, $value ) {
		$old     = is_array( $previous ) ? $previous : array();
		$old_key = isset( $old['api_key'] ) ? (string) $old['api_key'] : '';
		$new_key = is_array( $value ) && isset( $value['api_key'] ) ? (string) $value['api_key'] : '';

		if ( '' === $new_key ) {
			if ( '' !== $old_key ) {
				// Tell GoTurtle to stop sending updates to this store, using the key that was just removed.
				GoTurtle_WC_API::disconnect(
					array(
						'api_base' => isset( $old['api_base'] ) ? (string) $old['api_base'] : GoTurtle_WC_Settings::api_base(),
						'api_key'  => $old_key,
					)
				);
			}
			delete_option( GoTurtle_WC_Settings::SECRET_OPTION );
			delete_option( GoTurtle_WC_Settings::CONNECTION_OPTION );
			return;
		}
		GoTurtle_WC_Orders::connect();
		GoTurtle_WC_Orders::ensure_schedule();
	}

	/**
	 * First save of the settings.
	 *
	 * @param string $option Option name.
	 * @param mixed  $value  Value.
	 */
	public static function on_settings_added( $option, $value ) {
		unset( $option );
		self::on_settings_saved( array(), $value );
	}

	/**
	 * "Test connection" button: checks the address and key typed in the form.
	 */
	public static function ajax_test() {
		check_ajax_referer( 'goturtle_wc_test', 'nonce' );
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			wp_send_json_error( array( 'message' => __( 'You are not allowed to do this.', 'goturtle-for-woocommerce' ) ), 403 );
		}
		$typed_base = isset( $_POST['api_base'] ) ? esc_url_raw( trim( wp_unslash( $_POST['api_base'] ) ), array( 'http', 'https' ) ) : ''; // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized
		$typed_base = preg_replace( '#/api(/v\d+)?/?$#', '', untrailingslashit( (string) $typed_base ) );
		$typed_key  = isset( $_POST['api_key'] ) ? sanitize_text_field( wp_unslash( $_POST['api_key'] ) ) : '';

		$base = '' !== $typed_base ? $typed_base : GoTurtle_WC_Settings::api_base();
		$key  = '' !== $typed_key ? $typed_key : (string) GoTurtle_WC_Settings::get( 'api_key' );
		if ( '' === $key ) {
			wp_send_json_error( array( 'message' => __( 'Paste your GoTurtle API key first.', 'goturtle-for-woocommerce' ) ) );
		}

		$saved = GoTurtle_WC_Settings::api_base() === $base && (string) GoTurtle_WC_Settings::get( 'api_key' ) === $key;
		if ( $saved ) {
			$response = GoTurtle_WC_Orders::connect();
		} else {
			$response = GoTurtle_WC_API::connect(
				array(
					'api_base' => $base,
					'api_key'  => $key,
				)
			);
		}
		if ( ! $response['ok'] ) {
			wp_send_json_error( array( 'message' => GoTurtle_WC_Orders::friendly_error( $response ) ) );
		}

		$data    = $response['data'];
		$lines   = array();
		$lines[] = sprintf(
			/* translators: %s: brand name in GoTurtle. */
			__( 'Connected to GoTurtle as "%s".', 'goturtle-for-woocommerce' ),
			isset( $data['brand']['name'] ) ? $data['brand']['name'] : '?'
		);
		$warning = false;
		if ( ! empty( $data['key']['missingScopes'] ) ) {
			$warning = true;
			$lines[] = sprintf(
				/* translators: %s: comma separated permission names. */
				__( 'This key is missing permissions: %s. Create a key with all three in the GoTurtle Brand portal.', 'goturtle-for-woocommerce' ),
				implode( ', ', array_map( 'sanitize_text_field', (array) $data['key']['missingScopes'] ) )
			);
		}
		if ( ! empty( $data['webhook']['isActive'] ) ) {
			$lines[] = __( 'Status updates: GoTurtle will notify this store automatically.', 'goturtle-for-woocommerce' );
		} else {
			$warning = true;
			$lines[] = sprintf(
				/* translators: %s: reason. */
				__( 'Status updates could not be switched on (%s). The store will still check GoTurtle every hour.', 'goturtle-for-woocommerce' ),
				isset( $data['webhookError']['message'] ) ? sanitize_text_field( $data['webhookError']['message'] ) : __( 'unknown reason', 'goturtle-for-woocommerce' )
			);
		}
		if ( ! empty( $data['warnings'] ) ) {
			foreach ( (array) $data['warnings'] as $item ) {
				if ( ! empty( $item['message'] ) ) {
					$warning = true;
					$lines[] = sanitize_text_field( $item['message'] );
				}
			}
		}
		if ( ! $saved ) {
			$lines[] = __( 'Press "Save changes" to keep these settings.', 'goturtle-for-woocommerce' );
		}
		wp_send_json_success(
			array(
				'lines'   => $lines,
				'warning' => $warning,
			)
		);
	}

	/**
	 * Renders the settings page.
	 */
	public static function render_page() {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			return;
		}
		$settings   = GoTurtle_WC_Settings::all();
		$connection = GoTurtle_WC_Settings::connection();
		$option     = GoTurtle_WC_Settings::OPTION;
		$statuses   = wc_get_order_statuses();
		$gateways   = WC()->payment_gateways() ? WC()->payment_gateways()->payment_gateways() : array();
		$has_key    = '' !== (string) $settings['api_key'];
		$last_hook  = (int) get_option( 'goturtle_wc_last_webhook', 0 );
		?>
		<div class="wrap goturtle-wc">
			<h1><?php esc_html_e( 'GoTurtle delivery', 'goturtle-for-woocommerce' ); ?></h1>
			<?php settings_errors( $option ); ?>

			<div class="goturtle-wc-status <?php echo esc_attr( ! $has_key ? 'is-idle' : ( ! empty( $connection['ok'] ) ? 'is-ok' : 'is-error' ) ); ?>">
				<?php if ( ! $has_key ) : ?>
					<strong><?php esc_html_e( 'Not connected yet', 'goturtle-for-woocommerce' ); ?></strong>
					<p><?php esc_html_e( 'Create an API key in the GoTurtle Brand portal (Integrations → WordPress), paste it below and save.', 'goturtle-for-woocommerce' ); ?></p>
				<?php elseif ( ! empty( $connection['ok'] ) ) : ?>
					<strong>
						<?php
						/* translators: %s: brand name in GoTurtle. */
						echo esc_html( sprintf( __( 'Connected to GoTurtle as "%s"', 'goturtle-for-woocommerce' ), $connection['brand'] ) );
						?>
					</strong>
					<ul>
						<li>
							<?php
							if ( ! empty( $connection['webhook'] ) ) {
								esc_html_e( 'Status updates arrive automatically.', 'goturtle-for-woocommerce' );
								if ( $last_hook ) {
									echo ' ';
									/* translators: %s: human time difference, e.g. "5 mins". */
									echo esc_html( sprintf( __( 'Last update received %s ago.', 'goturtle-for-woocommerce' ), human_time_diff( $last_hook ) ) );
								}
							} else {
								/* translators: %s: reason. */
								echo esc_html( sprintf( __( 'Automatic status updates are off (%s). The store checks GoTurtle every hour instead.', 'goturtle-for-woocommerce' ), $connection['webhook_error'] ? $connection['webhook_error'] : __( 'unknown reason', 'goturtle-for-woocommerce' ) ) );
							}
							?>
						</li>
						<?php if ( ! empty( $connection['missing_scopes'] ) ) : ?>
							<li class="goturtle-wc-warn">
								<?php
								/* translators: %s: comma separated permission names. */
								echo esc_html( sprintf( __( 'The API key is missing permissions: %s.', 'goturtle-for-woocommerce' ), implode( ', ', (array) $connection['missing_scopes'] ) ) );
								?>
							</li>
						<?php endif; ?>
						<?php foreach ( (array) ( isset( $connection['warnings'] ) ? $connection['warnings'] : array() ) as $warning ) : ?>
							<li class="goturtle-wc-warn"><?php echo esc_html( $warning ); ?></li>
						<?php endforeach; ?>
					</ul>
				<?php else : ?>
					<strong><?php esc_html_e( 'GoTurtle could not be reached with these settings', 'goturtle-for-woocommerce' ); ?></strong>
					<p><?php echo esc_html( isset( $connection['error'] ) ? $connection['error'] : '' ); ?></p>
				<?php endif; ?>
			</div>

			<form method="post" action="options.php" id="goturtle-wc-form">
				<?php settings_fields( 'goturtle_wc' ); ?>

				<h2><?php esc_html_e( 'Connection', 'goturtle-for-woocommerce' ); ?></h2>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><label for="goturtle-api-base"><?php esc_html_e( 'GoTurtle address', 'goturtle-for-woocommerce' ); ?></label></th>
						<td>
							<input type="url" class="regular-text code" dir="ltr" id="goturtle-api-base" name="<?php echo esc_attr( $option ); ?>[api_base]" value="<?php echo esc_attr( $settings['api_base'] ); ?>" required />
							<p class="description"><?php esc_html_e( 'The address you open the GoTurtle portal on. Change it only if GoTurtle asked you to.', 'goturtle-for-woocommerce' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="goturtle-api-key"><?php esc_html_e( 'API key', 'goturtle-for-woocommerce' ); ?></label></th>
						<td>
							<input type="password" class="regular-text code" dir="ltr" id="goturtle-api-key" name="<?php echo esc_attr( $option ); ?>[api_key]" value="" autocomplete="off" spellcheck="false" placeholder="<?php echo esc_attr( $has_key ? __( 'Saved — leave empty to keep it', 'goturtle-for-woocommerce' ) : 'gt_live_…' ); ?>" />
							<button type="button" class="button" id="goturtle-wc-test"><?php esc_html_e( 'Test connection', 'goturtle-for-woocommerce' ); ?></button>
							<p class="description"><?php esc_html_e( 'A secret key with the permissions orders.create, orders.read and orders.cancel. It is stored on this site and never shown again.', 'goturtle-for-woocommerce' ); ?></p>
							<div id="goturtle-wc-test-result" class="goturtle-wc-test-result" role="status" aria-live="polite"></div>
							<?php if ( $has_key ) : ?>
								<p><label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[forget_api_key]" value="1" /> <?php esc_html_e( 'Disconnect this store (remove the saved key)', 'goturtle-for-woocommerce' ); ?></label></p>
							<?php endif; ?>
						</td>
					</tr>
					<tr>
						<th scope="row"><?php esc_html_e( 'Status updates address', 'goturtle-for-woocommerce' ); ?></th>
						<td>
							<code dir="ltr"><?php echo esc_html( GoTurtle_WC_Settings::webhook_url() ); ?></code>
							<p class="description"><?php esc_html_e( 'Registered in GoTurtle for you when the store connects. It must be reachable from the internet.', 'goturtle-for-woocommerce' ); ?></p>
						</td>
					</tr>
				</table>

				<h2><?php esc_html_e( 'Sending orders', 'goturtle-for-woocommerce' ); ?></h2>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><?php esc_html_e( 'Send automatically', 'goturtle-for-woocommerce' ); ?></th>
						<td>
							<fieldset>
								<legend class="screen-reader-text"><?php esc_html_e( 'Send automatically', 'goturtle-for-woocommerce' ); ?></legend>
								<label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[auto_send]" value="1" <?php checked( 'yes', $settings['auto_send'] ); ?> /> <?php esc_html_e( 'Create the GoTurtle shipment when an order reaches one of these statuses:', 'goturtle-for-woocommerce' ); ?></label>
								<div class="goturtle-wc-checks">
									<?php foreach ( $statuses as $slug => $label ) : ?>
										<?php $short = 0 === strpos( $slug, 'wc-' ) ? substr( $slug, 3 ) : $slug; ?>
										<?php
										if ( in_array( $short, array( 'cancelled', 'refunded', 'failed', 'checkout-draft' ), true ) ) {
											continue;
										}
										?>
										<label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[auto_send_statuses][]" value="<?php echo esc_attr( $short ); ?>" <?php checked( in_array( $short, (array) $settings['auto_send_statuses'], true ) ); ?> /> <?php echo esc_html( $label ); ?></label>
									<?php endforeach; ?>
								</div>
								<p class="description"><?php esc_html_e( 'With this off, use "Send to GoTurtle" on an order or in the bulk actions of the orders list.', 'goturtle-for-woocommerce' ); ?></p>
							</fieldset>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="goturtle-service-level"><?php esc_html_e( 'Delivery service', 'goturtle-for-woocommerce' ); ?></label></th>
						<td>
							<select id="goturtle-service-level" name="<?php echo esc_attr( $option ); ?>[service_level]">
								<?php foreach ( GoTurtle_WC_Settings::service_levels() as $value => $label ) : ?>
									<option value="<?php echo esc_attr( $value ); ?>" <?php selected( $value, $settings['service_level'] ); ?>><?php echo esc_html( $label ); ?></option>
								<?php endforeach; ?>
							</select>
						</td>
					</tr>
					<tr>
						<th scope="row"><?php esc_html_e( 'Cash on delivery', 'goturtle-for-woocommerce' ); ?></th>
						<td>
							<fieldset>
								<legend class="screen-reader-text"><?php esc_html_e( 'Cash on delivery', 'goturtle-for-woocommerce' ); ?></legend>
								<p><?php esc_html_e( 'The courier collects the order total for orders paid with:', 'goturtle-for-woocommerce' ); ?></p>
								<div class="goturtle-wc-checks">
									<?php foreach ( $gateways as $gateway ) : ?>
										<label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[cod_methods][]" value="<?php echo esc_attr( $gateway->id ); ?>" <?php checked( in_array( $gateway->id, (array) $settings['cod_methods'], true ) ); ?> /> <?php echo esc_html( wp_strip_all_tags( $gateway->get_method_title() ? $gateway->get_method_title() : $gateway->id ) ); ?><?php echo 'yes' !== $gateway->enabled ? ' <span class="description">' . esc_html__( '(disabled)', 'goturtle-for-woocommerce' ) . '</span>' : ''; ?></label>
									<?php endforeach; ?>
								</div>
								<p class="description"><?php esc_html_e( 'Orders paid any other way are sent as already paid: the courier collects nothing.', 'goturtle-for-woocommerce' ); ?></p>
							</fieldset>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="goturtle-default-weight"><?php esc_html_e( 'Weight when products have none', 'goturtle-for-woocommerce' ); ?></label></th>
						<td>
							<input type="number" class="small-text" id="goturtle-default-weight" name="<?php echo esc_attr( $option ); ?>[default_weight]" value="<?php echo esc_attr( (string) $settings['default_weight'] ); ?>" min="1" max="100000" step="1" />
							<?php esc_html_e( 'grams', 'goturtle-for-woocommerce' ); ?>
						</td>
					</tr>
					<tr>
						<th scope="row"><?php esc_html_e( 'Cancelled orders', 'goturtle-for-woocommerce' ); ?></th>
						<td><label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[cancel_with_order]" value="1" <?php checked( 'yes', $settings['cancel_with_order'] ); ?> /> <?php esc_html_e( 'Cancel the GoTurtle shipment when the order is cancelled here (possible until the courier picks it up)', 'goturtle-for-woocommerce' ); ?></label></td>
					</tr>
				</table>

				<h2><?php esc_html_e( 'Order status', 'goturtle-for-woocommerce' ); ?></h2>
				<p><?php esc_html_e( 'Every delivery update is written to the order notes. Choose which updates should also change the order status.', 'goturtle-for-woocommerce' ); ?></p>
				<table class="form-table" role="presentation">
					<?php foreach ( GoTurtle_WC_Settings::mappable_statuses() as $status ) : ?>
						<tr>
							<th scope="row"><label for="goturtle-map-<?php echo esc_attr( strtolower( $status ) ); ?>"><?php echo esc_html( GoTurtle_WC_Settings::status_label( $status ) ); ?></label></th>
							<td>
								<select id="goturtle-map-<?php echo esc_attr( strtolower( $status ) ); ?>" name="<?php echo esc_attr( $option ); ?>[status_map][<?php echo esc_attr( $status ); ?>]">
									<option value=""><?php esc_html_e( '— Keep the order status —', 'goturtle-for-woocommerce' ); ?></option>
									<?php foreach ( $statuses as $slug => $label ) : ?>
										<?php $short = 0 === strpos( $slug, 'wc-' ) ? substr( $slug, 3 ) : $slug; ?>
										<option value="<?php echo esc_attr( $short ); ?>" <?php selected( $short, isset( $settings['status_map'][ $status ] ) ? $settings['status_map'][ $status ] : '' ); ?>><?php echo esc_html( $label ); ?></option>
									<?php endforeach; ?>
								</select>
							</td>
						</tr>
					<?php endforeach; ?>
				</table>

				<h2><?php esc_html_e( 'Customers', 'goturtle-for-woocommerce' ); ?></h2>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><?php esc_html_e( 'Tracking', 'goturtle-for-woocommerce' ); ?></th>
						<td><label><input type="checkbox" name="<?php echo esc_attr( $option ); ?>[customer_tracking]" value="1" <?php checked( 'yes', $settings['customer_tracking'] ); ?> /> <?php esc_html_e( 'Show the tracking number and a live tracking link in order emails and in My Account', 'goturtle-for-woocommerce' ); ?></label></td>
					</tr>
					<tr>
						<th scope="row"><?php esc_html_e( 'Delivery fee at checkout', 'goturtle-for-woocommerce' ); ?></th>
						<td>
							<p><?php esc_html_e( 'To charge the live GoTurtle fee, add the "GoTurtle delivery" method to a shipping zone.', 'goturtle-for-woocommerce' ); ?> <a href="<?php echo esc_url( admin_url( 'admin.php?page=wc-settings&tab=shipping' ) ); ?>"><?php esc_html_e( 'Open shipping zones', 'goturtle-for-woocommerce' ); ?></a></p>
						</td>
					</tr>
				</table>

				<?php submit_button(); ?>
			</form>
		</div>
		<?php
	}

	// ---------------------------------------------------------------------
	// Notices
	// ---------------------------------------------------------------------

	/**
	 * Stores a one-time notice for the current user.
	 *
	 * @param string $type    success|error|warning|info.
	 * @param string $message Text.
	 * @param string $url     Optional link.
	 * @param string $link    Optional link label.
	 */
	private static function flash( $type, $message, $url = '', $link = '' ) {
		set_transient(
			'goturtle_wc_notice_' . get_current_user_id(),
			array(
				'type'    => $type,
				'message' => $message,
				'url'     => $url,
				'link'    => $link,
			),
			5 * MINUTE_IN_SECONDS
		);
	}

	/**
	 * Prints admin notices.
	 */
	public static function notices() {
		if ( ! current_user_can( 'edit_shop_orders' ) ) {
			return;
		}
		$key   = 'goturtle_wc_notice_' . get_current_user_id();
		$flash = get_transient( $key );
		if ( is_array( $flash ) && ! empty( $flash['message'] ) ) {
			delete_transient( $key );
			$type = in_array( $flash['type'], array( 'success', 'error', 'warning', 'info' ), true ) ? $flash['type'] : 'info';
			echo '<div class="notice notice-' . esc_attr( $type ) . ' is-dismissible"><p>' . esc_html( $flash['message'] );
			if ( ! empty( $flash['url'] ) ) {
				echo ' <a class="button button-small" target="_blank" rel="noopener" href="' . esc_url( $flash['url'] ) . '">' . esc_html( $flash['link'] ) . '</a>';
			}
			echo '</p></div>';
		}

		$screen = get_current_screen();
		$ours   = $screen && ( $screen->id === self::$page_hook || 'plugins' === $screen->id );
		if ( ! $ours || ! current_user_can( 'manage_woocommerce' ) ) {
			return;
		}
		if ( ! GoTurtle_WC_Settings::is_configured() && 'plugins' === $screen->id ) {
			echo '<div class="notice notice-info"><p>' . esc_html__( 'GoTurtle for WooCommerce is almost ready: add your API key to start sending orders.', 'goturtle-for-woocommerce' ) . ' <a href="' . esc_url( self::page_url() ) . '">' . esc_html__( 'Open settings', 'goturtle-for-woocommerce' ) . '</a></p></div>';
		}
		$connection = GoTurtle_WC_Settings::connection();
		if ( ! empty( $connection['latest_version'] ) && version_compare( $connection['latest_version'], GOTURTLE_WC_VERSION, '>' ) ) {
			echo '<div class="notice notice-warning"><p>';
			/* translators: 1: new version, 2: installed version. */
			echo esc_html( sprintf( __( 'GoTurtle for WooCommerce %1$s is available (you have %2$s). Download it, then upload it in Plugins → Add New → Upload Plugin and choose "Replace current".', 'goturtle-for-woocommerce' ), $connection['latest_version'], GOTURTLE_WC_VERSION ) );
			if ( ! empty( $connection['download_url'] ) ) {
				echo ' <a class="button button-small" href="' . esc_url( $connection['download_url'] ) . '">' . esc_html__( 'Download', 'goturtle-for-woocommerce' ) . '</a>';
			}
			echo '</p></div>';
		}
	}

	// ---------------------------------------------------------------------
	// Order screen
	// ---------------------------------------------------------------------

	/**
	 * Registers the GoTurtle box on the order screen (both storage modes).
	 */
	public static function meta_box() {
		$screens = array( 'shop_order' );
		if ( function_exists( 'wc_get_page_screen_id' ) ) {
			$screens[] = wc_get_page_screen_id( 'shop-order' );
		}
		foreach ( array_unique( $screens ) as $screen ) {
			add_meta_box( 'goturtle-wc-shipment', __( 'GoTurtle delivery', 'goturtle-for-woocommerce' ), array( __CLASS__, 'render_meta_box' ), $screen, 'side', 'high' );
		}
	}

	/**
	 * Link that runs an action on one order.
	 *
	 * @param int    $order_id Order id.
	 * @param string $what     send|refresh|cancel|label.
	 * @return string
	 */
	private static function action_url( $order_id, $what ) {
		return wp_nonce_url(
			add_query_arg(
				array(
					'action'   => 'goturtle_wc_order',
					'do'       => $what,
					'order_id' => (int) $order_id,
				),
				admin_url( 'admin-post.php' )
			),
			'goturtle_wc_order_' . (int) $order_id
		);
	}

	/**
	 * Renders the box.
	 *
	 * @param WP_Post|WC_Order $post_or_order Post or order, depending on the storage mode.
	 */
	public static function render_meta_box( $post_or_order ) {
		$order = $post_or_order instanceof WC_Order ? $post_or_order : wc_get_order( $post_or_order->ID );
		if ( ! $order ) {
			return;
		}
		$id       = $order->get_id();
		$tracking = (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING );
		$status   = (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS );
		$error    = (string) $order->get_meta( GoTurtle_WC_Orders::META_ERROR );
		$retry    = (int) $order->get_meta( GoTurtle_WC_Orders::META_NEXT_RETRY );
		$sent     = '' !== (string) $order->get_meta( GoTurtle_WC_Orders::META_ORDER_ID );

		if ( ! GoTurtle_WC_Settings::is_configured() ) {
			echo '<p>' . esc_html__( 'Add your GoTurtle API key to start shipping.', 'goturtle-for-woocommerce' ) . ' <a href="' . esc_url( self::page_url() ) . '">' . esc_html__( 'Open settings', 'goturtle-for-woocommerce' ) . '</a></p>';
			return;
		}

		if ( $sent ) {
			$status_at = strtotime( (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS_AT ) );
			echo '<p class="goturtle-wc-tracking"><span class="goturtle-wc-label">' . esc_html__( 'Tracking number', 'goturtle-for-woocommerce' ) . '</span><strong dir="ltr">' . esc_html( $tracking ) . '</strong></p>';
			echo '<p><span class="goturtle-wc-label">' . esc_html__( 'Status', 'goturtle-for-woocommerce' ) . '</span><span class="goturtle-wc-badge goturtle-wc-badge--' . esc_attr( strtolower( $status ) ) . '">' . esc_html( GoTurtle_WC_Settings::status_label( $status ) ) . '</span>';
			if ( $status_at ) {
				/* translators: %s: human time difference, e.g. "5 mins". */
				echo ' <span class="description">' . esc_html( sprintf( __( '%s ago', 'goturtle-for-woocommerce' ), human_time_diff( $status_at ) ) ) . '</span>';
			}
			echo '</p>';
			echo '<p class="goturtle-wc-actions">';
			echo '<a class="button" target="_blank" rel="noopener" href="' . esc_url( GoTurtle_WC_Settings::tracking_url( $tracking ) ) . '">' . esc_html__( 'Track', 'goturtle-for-woocommerce' ) . '</a> ';
			if ( 'CANCELLED' !== $status ) {
				echo '<a class="button" target="_blank" rel="noopener" href="' . esc_url( self::action_url( $id, 'label' ) ) . '">' . esc_html__( 'Print label', 'goturtle-for-woocommerce' ) . '</a> ';
			}
			echo '<a class="button" href="' . esc_url( self::action_url( $id, 'refresh' ) ) . '">' . esc_html__( 'Refresh status', 'goturtle-for-woocommerce' ) . '</a>';
			echo '</p>';
			if ( in_array( $status, GoTurtle_WC_Settings::cancellable_statuses(), true ) ) {
				echo '<p><a class="goturtle-wc-danger" data-goturtle-confirm="' . esc_attr__( 'Cancel this shipment in GoTurtle?', 'goturtle-for-woocommerce' ) . '" href="' . esc_url( self::action_url( $id, 'cancel' ) ) . '">' . esc_html__( 'Cancel shipment', 'goturtle-for-woocommerce' ) . '</a></p>';
			}
			if ( 'CANCELLED' === $status ) {
				echo '<p><a class="button button-primary" href="' . esc_url( self::action_url( $id, 'send' ) ) . '">' . esc_html__( 'Send again as a new shipment', 'goturtle-for-woocommerce' ) . '</a></p>';
			}
			return;
		}

		if ( '' !== $error ) {
			echo '<div class="goturtle-wc-error" role="alert"><strong>' . esc_html__( 'Not sent to GoTurtle', 'goturtle-for-woocommerce' ) . '</strong><br />' . esc_html( $error ) . '</div>';
			if ( $retry > time() ) {
				/* translators: %s: human time difference, e.g. "5 mins". */
				echo '<p class="description">' . esc_html( sprintf( __( 'Trying again automatically in %s.', 'goturtle-for-woocommerce' ), human_time_diff( time(), $retry ) ) ) . '</p>';
			}
		} else {
			echo '<p>' . esc_html__( 'This order has not been sent to GoTurtle yet.', 'goturtle-for-woocommerce' ) . '</p>';
		}
		echo '<p><a class="button button-primary" href="' . esc_url( self::action_url( $id, 'send' ) ) . '">' . esc_html__( 'Send to GoTurtle', 'goturtle-for-woocommerce' ) . '</a></p>';
	}

	/**
	 * Handles the buttons of the order box.
	 */
	public static function handle_order_action() {
		$order_id = isset( $_GET['order_id'] ) ? absint( $_GET['order_id'] ) : 0;
		check_admin_referer( 'goturtle_wc_order_' . $order_id );
		if ( ! current_user_can( 'edit_shop_orders' ) ) {
			wp_die( esc_html__( 'You are not allowed to do this.', 'goturtle-for-woocommerce' ), 403 );
		}
		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			wp_die( esc_html__( 'Order not found.', 'goturtle-for-woocommerce' ), 404 );
		}
		$what = isset( $_GET['do'] ) ? sanitize_key( $_GET['do'] ) : '';
		$back = $order->get_edit_order_url();

		switch ( $what ) {
			case 'send':
				GoTurtle_WC_Orders::prepare_resend( $order );
				$result = GoTurtle_WC_Orders::send( wc_get_order( $order_id ) );
				if ( true === $result ) {
					self::flash( 'success', __( 'The order was sent to GoTurtle.', 'goturtle-for-woocommerce' ) );
				} elseif ( 'retry' === $result->get_error_code() ) {
					GoTurtle_WC_Orders::enqueue_send( $order_id );
					/* translators: %s: error message. */
					self::flash( 'warning', sprintf( __( 'GoTurtle did not answer (%s). The order will be retried automatically.', 'goturtle-for-woocommerce' ), $result->get_error_message() ) );
				} else {
					self::flash( 'error', $result->get_error_message() );
				}
				break;

			case 'refresh':
				$result = GoTurtle_WC_Orders::refresh( $order );
				if ( is_wp_error( $result ) ) {
					self::flash( 'error', $result->get_error_message() );
				} else {
					self::flash( 'success', __( 'The shipment status is up to date.', 'goturtle-for-woocommerce' ) );
				}
				break;

			case 'cancel':
				$result = GoTurtle_WC_Orders::cancel( $order, __( 'Cancelled from WooCommerce', 'goturtle-for-woocommerce' ) );
				if ( is_wp_error( $result ) ) {
					self::flash( 'error', $result->get_error_message() );
				} else {
					self::flash( 'success', __( 'The shipment was cancelled in GoTurtle.', 'goturtle-for-woocommerce' ) );
				}
				break;

			case 'label':
				$response = GoTurtle_WC_API::labels_link( array( (string) $order->get_meta( GoTurtle_WC_Orders::META_ORDER_ID ) ) );
				$url      = $response['ok'] && ! empty( $response['data']['url'] ) ? self::trusted_label_url( $response['data']['url'] ) : '';
				if ( '' !== $url ) {
					// The label page lives on the GoTurtle address saved in the settings (checked in trusted_label_url()).
					wp_redirect( $url ); // phpcs:ignore WordPress.Security.SafeRedirect.wp_redirect_wp_redirect
					exit;
				}
				wp_die( esc_html( $response['ok'] ? __( 'GoTurtle returned an unexpected label address.', 'goturtle-for-woocommerce' ) : GoTurtle_WC_Orders::friendly_error( $response ) ), 502 );
		}

		wp_safe_redirect( $back ? $back : admin_url( 'edit.php?post_type=shop_order' ) );
		exit;
	}

	/**
	 * Accepts a label link only when it points at the configured GoTurtle address.
	 *
	 * @param string $url URL returned by the API.
	 * @return string The URL, or '' when it is not trusted.
	 */
	private static function trusted_label_url( $url ) {
		$url      = esc_url_raw( $url, array( 'http', 'https' ) );
		$expected = wp_parse_url( GoTurtle_WC_Settings::api_base() );
		$actual   = wp_parse_url( $url );
		if ( empty( $expected['host'] ) || empty( $actual['host'] ) || strtolower( $expected['host'] ) !== strtolower( $actual['host'] ) ) {
			return '';
		}
		$expected_port = isset( $expected['port'] ) ? (int) $expected['port'] : 0;
		$actual_port   = isset( $actual['port'] ) ? (int) $actual['port'] : 0;
		return $expected_port === $actual_port ? $url : '';
	}

	/**
	 * Adds "Send to GoTurtle" to the order actions dropdown.
	 *
	 * @param array         $actions Actions.
	 * @param WC_Order|null $order   Order.
	 * @return array
	 */
	public static function order_actions( $actions, $order = null ) {
		if ( GoTurtle_WC_Settings::is_configured() && $order instanceof WC_Order && ! GoTurtle_WC_Orders::has_shipment( $order ) ) {
			$actions['goturtle_send'] = __( 'Send to GoTurtle', 'goturtle-for-woocommerce' );
		}
		return $actions;
	}

	/**
	 * Runs the dropdown action.
	 *
	 * @param WC_Order $order Order.
	 */
	public static function order_action_send( $order ) {
		GoTurtle_WC_Orders::prepare_resend( $order );
		$result = GoTurtle_WC_Orders::send( $order );
		if ( is_wp_error( $result ) && 'retry' === $result->get_error_code() ) {
			GoTurtle_WC_Orders::enqueue_send( $order->get_id() );
		}
	}

	// ---------------------------------------------------------------------
	// Orders list
	// ---------------------------------------------------------------------

	/**
	 * Adds the bulk actions.
	 *
	 * @param array $actions Bulk actions.
	 * @return array
	 */
	public static function bulk_actions( $actions ) {
		if ( GoTurtle_WC_Settings::is_configured() ) {
			$actions['goturtle_send']   = __( 'Send to GoTurtle', 'goturtle-for-woocommerce' );
			$actions['goturtle_labels'] = __( 'Print GoTurtle labels', 'goturtle-for-woocommerce' );
		}
		return $actions;
	}

	/**
	 * Runs a bulk action. WordPress has already verified the list-table nonce.
	 *
	 * @param string $redirect Redirect URL.
	 * @param string $action   Action name.
	 * @param array  $ids      Order ids.
	 * @return string
	 */
	public static function handle_bulk( $redirect, $action, $ids ) {
		if ( ! in_array( $action, array( 'goturtle_send', 'goturtle_labels' ), true ) || ! current_user_can( 'edit_shop_orders' ) ) {
			return $redirect;
		}
		$ids = array_filter( array_map( 'absint', (array) $ids ) );

		if ( 'goturtle_send' === $action ) {
			$queued  = 0;
			$skipped = 0;
			foreach ( $ids as $order_id ) {
				$order = wc_get_order( $order_id );
				if ( ! $order || GoTurtle_WC_Orders::has_shipment( $order ) ) {
					++$skipped;
					continue;
				}
				GoTurtle_WC_Orders::prepare_resend( $order );
				GoTurtle_WC_Orders::enqueue_send( $order_id );
				++$queued;
			}
			$message = sprintf(
				/* translators: %d: number of orders. */
				_n( '%d order is being sent to GoTurtle.', '%d orders are being sent to GoTurtle.', $queued, 'goturtle-for-woocommerce' ),
				$queued
			);
			if ( $skipped ) {
				$message .= ' ' . sprintf(
					/* translators: %d: number of orders. */
					_n( '%d was skipped because it already has a shipment.', '%d were skipped because they already have a shipment.', $skipped, 'goturtle-for-woocommerce' ),
					$skipped
				);
			}
			self::flash( $queued ? 'success' : 'info', $message );
			return $redirect;
		}

		$shipments = array();
		foreach ( $ids as $order_id ) {
			$order = wc_get_order( $order_id );
			if ( $order && GoTurtle_WC_Orders::has_shipment( $order ) ) {
				$shipments[] = (string) $order->get_meta( GoTurtle_WC_Orders::META_ORDER_ID );
			}
		}
		if ( ! $shipments ) {
			self::flash( 'info', __( 'None of the selected orders has a GoTurtle shipment yet.', 'goturtle-for-woocommerce' ) );
			return $redirect;
		}
		$more      = count( $shipments ) > 50;
		$shipments = array_slice( $shipments, 0, 50 );
		$response  = GoTurtle_WC_API::labels_link( $shipments );
		$url       = $response['ok'] && ! empty( $response['data']['url'] ) ? self::trusted_label_url( $response['data']['url'] ) : '';
		if ( '' === $url ) {
			self::flash( 'error', $response['ok'] ? __( 'GoTurtle returned an unexpected label address.', 'goturtle-for-woocommerce' ) : GoTurtle_WC_Orders::friendly_error( $response ) );
			return $redirect;
		}
		$count   = isset( $response['data']['count'] ) ? (int) $response['data']['count'] : count( $shipments );
		$message = sprintf(
			/* translators: %d: number of labels. */
			_n( '%d label is ready.', '%d labels are ready.', $count, 'goturtle-for-woocommerce' ),
			$count
		);
		if ( $more ) {
			$message .= ' ' . __( 'Only the first 50 orders were included; print the rest in a second batch.', 'goturtle-for-woocommerce' );
		}
		self::flash( 'success', $message, $url, __( 'Open labels to print', 'goturtle-for-woocommerce' ) );
		return $redirect;
	}

	/**
	 * Adds the GoTurtle column after the order status.
	 *
	 * @param array $columns Columns.
	 * @return array
	 */
	public static function columns( $columns ) {
		$out = array();
		foreach ( $columns as $key => $label ) {
			$out[ $key ] = $label;
			if ( 'order_status' === $key ) {
				$out['goturtle'] = __( 'GoTurtle', 'goturtle-for-woocommerce' );
			}
		}
		if ( ! isset( $out['goturtle'] ) ) {
			$out['goturtle'] = __( 'GoTurtle', 'goturtle-for-woocommerce' );
		}
		return $out;
	}

	/**
	 * Renders the GoTurtle column.
	 *
	 * @param string       $column      Column id.
	 * @param int|WC_Order $id_or_order Post id (classic) or order (HPOS).
	 */
	public static function column( $column, $id_or_order ) {
		if ( 'goturtle' !== $column ) {
			return;
		}
		$order = $id_or_order instanceof WC_Order ? $id_or_order : wc_get_order( $id_or_order );
		if ( ! $order ) {
			return;
		}
		$tracking = (string) $order->get_meta( GoTurtle_WC_Orders::META_TRACKING );
		if ( '' !== $tracking ) {
			$status = (string) $order->get_meta( GoTurtle_WC_Orders::META_STATUS );
			echo '<a dir="ltr" target="_blank" rel="noopener" href="' . esc_url( GoTurtle_WC_Settings::tracking_url( $tracking ) ) . '">' . esc_html( $tracking ) . '</a><br /><span class="goturtle-wc-badge goturtle-wc-badge--' . esc_attr( strtolower( $status ) ) . '">' . esc_html( GoTurtle_WC_Settings::status_label( $status ) ) . '</span>';
			return;
		}
		$error = (string) $order->get_meta( GoTurtle_WC_Orders::META_ERROR );
		if ( '' !== $error ) {
			echo '<span class="goturtle-wc-badge goturtle-wc-badge--error" title="' . esc_attr( $error ) . '">' . esc_html__( 'Not sent', 'goturtle-for-woocommerce' ) . '</span>';
			return;
		}
		echo '<span aria-hidden="true">—</span>';
	}
}
