/* GoTurtle for WooCommerce — wp-admin behaviour (no dependencies). */
( function () {
	'use strict';

	var config = window.goturtleWc || {};

	// Ask before a destructive link (cancel shipment).
	document.addEventListener( 'click', function ( event ) {
		var link = event.target && event.target.closest ? event.target.closest( '[data-goturtle-confirm]' ) : null;
		if ( link && ! window.confirm( link.getAttribute( 'data-goturtle-confirm' ) ) ) {
			event.preventDefault();
		}
	} );

	var button = document.getElementById( 'goturtle-wc-test' );
	var result = document.getElementById( 'goturtle-wc-test-result' );
	if ( ! button || ! result || ! config.ajaxUrl ) {
		return;
	}

	function show( kind, lines ) {
		result.className = 'goturtle-wc-test-result is-' + kind;
		result.textContent = '';
		lines.forEach( function ( line ) {
			var p = document.createElement( 'p' );
			p.textContent = line;
			result.appendChild( p );
		} );
	}

	button.addEventListener( 'click', function () {
		var body = new URLSearchParams();
		body.append( 'action', 'goturtle_wc_test' );
		body.append( 'nonce', config.nonce );
		body.append( 'api_base', document.getElementById( 'goturtle-api-base' ).value );
		body.append( 'api_key', document.getElementById( 'goturtle-api-key' ).value );

		button.disabled = true;
		show( 'ok', [ config.i18n.testing ] );

		window
			.fetch( config.ajaxUrl, { method: 'POST', credentials: 'same-origin', body: body } )
			.then( function ( response ) {
				return response.json();
			} )
			.then( function ( json ) {
				if ( json && json.success ) {
					show( json.data.warning ? 'warning' : 'ok', json.data.lines );
				} else {
					show( 'error', [ json && json.data && json.data.message ? json.data.message : config.i18n.failed ] );
				}
			} )
			.catch( function () {
				show( 'error', [ config.i18n.failed ] );
			} )
			.then( function () {
				button.disabled = false;
			} );
	} );
} )();
