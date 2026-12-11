=== GoTurtle for WooCommerce ===
Contributors: goturtle
Tags: shipping, delivery, woocommerce, egypt, cash on delivery
Requires at least: 6.2
Tested up to: 7.2
Requires PHP: 7.4
WC requires at least: 8.2
WC tested up to: 11.3
Stable tag: 1.0.0
License: GPL-2.0-or-later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Ship WooCommerce orders with GoTurtle: automatic shipments, live status in wp-admin, printable labels and customer tracking.

== Description ==

GoTurtle for WooCommerce connects your store to your GoTurtle delivery account.

* **Orders are sent for you.** When an order reaches the status you choose (Processing by default) a GoTurtle shipment is created in the background. Checkout never waits for GoTurtle.
* **No double shipments.** Every order is sent with an idempotency key, so a retry after a timeout returns the first shipment instead of creating a second one.
* **Failures are visible.** If GoTurtle cannot accept an order (for example the phone number is not an Egyptian mobile) the reason is shown on the order. Temporary problems are retried automatically.
* **Live status in wp-admin.** The tracking number and delivery status are shown on the order and in the orders list. GoTurtle notifies the store the moment a status changes (signed webhook), with an hourly check as a safety net.
* **Your status rules.** Choose which delivery updates change the WooCommerce order status (for example Delivered → Completed).
* **Labels.** Print one label from the order, or many from the orders list.
* **Cash on delivery.** Choose which payment methods are collected by the courier.
* **Customer tracking.** Tracking number and live tracking link in order emails and in My Account.
* **Live delivery fee (optional).** Add the "GoTurtle delivery" shipping method to a shipping zone to charge the live fee for the customer's area, with a fallback price.
* **Arabic included.** The plugin ships with an Arabic translation and works in right-to-left admin.

The plugin talks only to the GoTurtle address you configure. It loads no remote code.

== Installation ==

1. In the GoTurtle Brand portal open **Integrations → WordPress**, download the plugin zip and create an API key.
2. In WordPress open **Plugins → Add New → Upload Plugin**, choose the zip, install and activate.
3. Open **WooCommerce → GoTurtle**, paste the API key and press **Save changes**.
4. Press **Test connection**. You should see your brand name.

Your site must be reachable from the internet for instant status updates. Without that the plugin still works: it checks GoTurtle every hour.

== Frequently Asked Questions ==

= Which permissions does the API key need? =

orders.create, orders.read and orders.cancel.

= An order was not sent. What now? =

Open the order: the GoTurtle box shows the reason. Fix it (usually the phone number or the district in the address) and press **Send to GoTurtle**.

= Can I use it together with the WooCommerce connection in the GoTurtle portal? =

Use one of them, not both, otherwise each order would be imported twice. The settings page warns you when both are active.

= What is removed when I delete the plugin? =

Settings, the API key, scheduled jobs and cached quotes. Tracking numbers saved on orders are kept.

== External services ==

This plugin connects to your GoTurtle account at the address shown on its settings page (set when you download the plugin). It sends:

* order details needed for delivery (recipient name, phone, address, items description, weight, order total for cash on delivery) when an order is sent to GoTurtle;
* the delivery address and cart weight when the optional live-fee shipping method calculates a rate;
* your site address, plugin, WordPress, WooCommerce and PHP versions when the store connects, so GoTurtle can register status updates and show you update notices.

GoTurtle sends shipment status updates back to your site. Service terms and privacy policy are available from your GoTurtle account.

== Changelog ==

= 1.0.0 =
* First release.
