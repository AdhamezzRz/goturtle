/*!
 * GoTurtle website widgets v1 — order tracking and delivery-fee estimator.
 *
 * One tag, no dependencies, no cookies, no storage. Each widget renders inside
 * its own shadow root, so it neither inherits nor leaks page styles.
 *
 *   <script async src="https://YOUR-GOTURTLE/widgets/v1/goturtle.js" data-widget="tracking"></script>
 *   <script async src="https://YOUR-GOTURTLE/widgets/v1/goturtle.js" data-widget="fee" data-key="gt_pk_…"></script>
 *
 * or place containers yourself (one script tag is enough for any number of them):
 *
 *   <div data-goturtle="tracking" data-lang="ar"></div>
 *   <div data-goturtle="fee" data-key="gt_pk_…"></div>
 *
 * Options (attributes on the script tag or the container):
 *   data-lang="ar|en"          default: the page language (<html lang>), Arabic when unknown
 *   data-theme="light|dark|auto"  default: light
 *   data-accent="#00804C"      your brand colour (same as setting --gt-accent)
 *   data-key="gt_pk_…"         fee widget: your publishable key
 *   data-tracking-number="…"   tracking widget: look this number up straight away
 *   data-param="tracking"      tracking widget: read the number from this URL query parameter
 *   data-service-level, data-weight-grams, data-payment-method, data-cod-amount   fee widget pricing inputs
 *
 * Theme with CSS variables on the container (or any ancestor):
 *   --gt-accent --gt-accent-text --gt-bg --gt-text --gt-muted --gt-border --gt-radius --gt-font
 * The widget uses your page's font unless --gt-font is set; nothing else is inherited from the page.
 *
 * Events on the container (bubbling): goturtle:track, goturtle:quote — detail holds the API answer.
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var doc = document;
  var current = doc.currentScript;

  if (window.GoTurtle && window.GoTurtle.version) {
    // Loaded twice (one tag per widget): the first copy does the work, this one only adds its own widget.
    if (current && current.getAttribute('data-widget')) window.GoTurtle.fromScript(current);
    return;
  }

  function originOf(script) {
    var explicit = script && script.getAttribute('data-api');
    if (explicit) return explicit.replace(/\/+$/, '');
    try {
      return new URL(script.src).origin;
    } catch (e) {
      return '';
    }
  }
  var API = originOf(current);

  // ------------------------------------------------------------------ text

  var TEXT = {
    ar: {
      trackTitle: 'تتبّع طلبك',
      trackLabel: 'رقم التتبع',
      trackPlaceholder: 'مثال: GT1234567890',
      trackButton: 'تتبّع',
      trackHint: 'هتلاقي رقم التتبع في رسالة تأكيد الطلب.',
      loading: 'لحظة واحدة…',
      from: 'من',
      to: 'إلى',
      eta: 'ميعاد التوصيل المتوقع',
      deliveredOn: 'اتسلّم يوم',
      history: 'سجل الشحنة',
      fullPage: 'افتح صفحة التتبع الكاملة',
      progress: 'مراحل الشحنة',
      stepDone: 'تمت',
      stepCurrent: 'المرحلة الحالية',
      stepNext: 'لسه',
      notFound: 'مش لاقيين شحنة بالرقم ده. راجع الرقم وجرّب تاني.',
      empty: 'اكتب رقم التتبع الأول.',
      network: 'حصلت مشكلة في الاتصال. جرّب تاني.',
      busy: 'في طلبات كتير دلوقتي. استنى شوية وجرّب تاني.',
      unavailable: 'الخدمة دي مش متاحة على الموقع ده دلوقتي.',
      feeTitle: 'احسب مصاريف التوصيل',
      feeLabel: 'منطقة التوصيل',
      feeChoose: 'اختار منطقتك',
      feePrompt: 'اختار المنطقة عشان تعرف مصاريف التوصيل.',
      fee: 'مصاريف التوصيل',
      vat: 'السعر شامل الضريبة',
      codFee: 'منها رسوم الدفع عند الاستلام',
      within24: 'التوصيل خلال 24 ساعة',
      withinDays: function (n) {
        return n === 2 ? 'التوصيل خلال يومين' : 'التوصيل خلال ' + n + ' أيام';
      },
      currency: function (v) {
        return v + ' ج.م';
      },
      areasFailed: 'مش قادرين نحمّل المناطق دلوقتي.',
      retry: 'جرّب تاني',
      powered: 'التوصيل مع GoTurtle',
    },
    en: {
      trackTitle: 'Track your order',
      trackLabel: 'Tracking number',
      trackPlaceholder: 'e.g. GT1234567890',
      trackButton: 'Track',
      trackHint: 'You will find the tracking number in your order confirmation.',
      loading: 'One moment…',
      from: 'From',
      to: 'To',
      eta: 'Expected delivery',
      deliveredOn: 'Delivered on',
      history: 'Shipment history',
      fullPage: 'Open the full tracking page',
      progress: 'Shipment progress',
      stepDone: 'done',
      stepCurrent: 'current step',
      stepNext: 'not yet',
      notFound: "We couldn't find a shipment with this number. Check it and try again.",
      empty: 'Enter the tracking number first.',
      network: 'Something went wrong with the connection. Try again.',
      busy: 'Too many requests right now. Wait a moment and try again.',
      unavailable: 'This service is not available on this website right now.',
      feeTitle: 'Delivery fee',
      feeLabel: 'Delivery area',
      feeChoose: 'Choose your area',
      feePrompt: 'Choose an area to see the delivery fee.',
      fee: 'Delivery fee',
      vat: 'Price includes VAT',
      codFee: 'Includes the cash-on-delivery fee of',
      within24: 'Delivery within 24 hours',
      withinDays: function (n) {
        return 'Delivery within ' + n + ' days';
      },
      currency: function (v) {
        return 'EGP ' + v;
      },
      areasFailed: "We couldn't load the areas right now.",
      retry: 'Try again',
      powered: 'Delivery by GoTurtle',
    },
  };

  // ------------------------------------------------------------------ styles

  var CSS = [
    ':host{display:block;max-width:100%;box-sizing:border-box;',
    '--_accent:var(--gt-accent,#00804c);--_accent-text:var(--gt-accent-text,#fff);--_bg:var(--gt-bg,#fff);--_text:var(--gt-text,#161c2d);',
    '--_muted:var(--gt-muted,#515a71);--_border:var(--gt-border,#d6dae3);--_radius:var(--gt-radius,14px);--_soft:var(--gt-soft,#f5f6f9);',
    '--_danger:#b42318;--_danger-bg:#fef3f2;--_warn:#8a4b00;--_warn-bg:#fff7e6;--_ok:#05603a;--_ok-bg:#ecfdf3;--_info:#1d4f91;--_info-bg:#eff6ff}',
    ':host([data-gt-theme="dark"]){--_accent:var(--gt-accent,#33ab71);--_accent-text:var(--gt-accent-text,#02291a);--_bg:var(--gt-bg,#161c2d);--_text:var(--gt-text,#f5f6f9);',
    '--_muted:var(--gt-muted,#b1b8c8);--_border:var(--gt-border,#40485d);--_soft:var(--gt-soft,#2a3144);',
    '--_danger:#fda29b;--_danger-bg:#3b1512;--_warn:#fcc94d;--_warn-bg:#3a2a08;--_ok:#6ce9a6;--_ok-bg:#0c2f20;--_info:#a8c7fa;--_info-bg:#14263f}',
    '*,*::before,*::after{box-sizing:border-box}',
    '.card{font-family:var(--gt-font,inherit);font-size:16px;font-weight:400;font-style:normal;line-height:1.5;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;text-shadow:none;white-space:normal;color:var(--_text);background:var(--_bg);border:1px solid var(--_border);border-radius:var(--_radius);padding:20px;text-align:start;container-type:inline-size}',
    'h2{font-size:1.125rem;line-height:1.3;margin:0 0 14px;font-weight:700;color:var(--_text)}',
    'label{display:block;font-size:.875rem;font-weight:600;margin:0 0 6px}',
    '.row{display:flex;gap:8px;flex-wrap:wrap}',
    'input,select{flex:1 1 180px;min-width:0;width:100%;height:46px;padding:0 12px;font:inherit;font-size:16px;color:var(--_text);background:var(--_bg);border:1px solid var(--_border);border-radius:calc(var(--_radius) * .6)}',
    'input::placeholder{color:var(--_muted);opacity:.85}',
    'button{flex:0 0 auto;height:46px;padding:0 20px;font:inherit;font-weight:700;color:var(--_accent-text);background:var(--_accent);border:0;border-radius:calc(var(--_radius) * .6);cursor:pointer}',
    'button[disabled]{opacity:.6;cursor:progress}',
    'input:focus-visible,select:focus-visible,button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--_accent);outline-offset:2px}',
    '.hint{font-size:.8125rem;color:var(--_muted);margin:8px 0 0}',
    '.out{margin-top:16px}.out:empty{display:none}',
    '.msg{padding:10px 12px;border-radius:calc(var(--_radius) * .6);font-size:.9375rem;background:var(--_soft);color:var(--_text)}',
    '.msg.error{background:var(--_danger-bg);color:var(--_danger)}',
    '.head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-bottom:6px}',
    '.pill{display:inline-block;padding:4px 12px;border-radius:999px;font-size:.9375rem;font-weight:700;background:var(--_info-bg);color:var(--_info)}',
    '.pill.success{background:var(--_ok-bg);color:var(--_ok)}.pill.warning{background:var(--_warn-bg);color:var(--_warn)}.pill.danger{background:var(--_danger-bg);color:var(--_danger)}.pill.neutral{background:var(--_soft);color:var(--_text)}',
    '.num{font-weight:700;direction:ltr;unicode-bidi:isolate;letter-spacing:.02em}',
    '.meta{font-size:.875rem;color:var(--_muted);margin:2px 0}',
    '.meta b{color:var(--_text);font-weight:600}',
    'ol.steps{list-style:none;margin:16px 0 4px;padding:0;display:grid;gap:0}',
    'ol.steps li{position:relative;display:flex;align-items:center;gap:10px;padding:0 0 14px;font-size:.875rem;color:var(--_muted)}',
    'ol.steps li:last-child{padding-bottom:0}',
    'ol.steps .dot{flex:0 0 auto;width:18px;height:18px;border-radius:50%;border:2px solid var(--_border);background:var(--_bg);position:relative;z-index:1}',
    'ol.steps li::before{content:"";position:absolute;inset-inline-start:8px;top:18px;bottom:0;width:2px;background:var(--_border)}',
    'ol.steps li:last-child::before{display:none}',
    'ol.steps li.done{color:var(--_text)}ol.steps li.done .dot{background:var(--_accent);border-color:var(--_accent)}ol.steps li.done::before{background:var(--_accent)}',
    'ol.steps li.now{font-weight:700;color:var(--_text)}ol.steps li.now .dot{box-shadow:0 0 0 4px color-mix(in srgb,var(--_accent) 25%,transparent)}',
    '@container (min-width:520px){ol.steps{grid-auto-flow:column;grid-auto-columns:1fr}ol.steps li{flex-direction:column;align-items:center;text-align:center;padding:0 4px;gap:6px}',
    'ol.steps li::before{top:8px;bottom:auto;inset-inline-start:50%;width:100%;height:2px}}',
    'details{margin-top:14px;border-top:1px solid var(--_border);padding-top:10px}',
    'summary{cursor:pointer;font-size:.875rem;font-weight:600;color:var(--_text)}',
    'ul.log{list-style:none;margin:8px 0 0;padding:0;font-size:.875rem}',
    'ul.log li{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed var(--_border)}ul.log li:last-child{border-bottom:0}',
    'ul.log time{color:var(--_muted);white-space:nowrap}',
    'a{color:var(--_accent);font-weight:600;text-underline-offset:3px}',
    '.more{display:inline-block;margin-top:12px;font-size:.875rem}',
    '.fee{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px}',
    '.fee .amount{font-size:1.75rem;font-weight:800;line-height:1.2;color:var(--_text)}',
    '.fee .what{font-size:.875rem;color:var(--_muted)}',
    '.foot{margin:14px 0 0;font-size:.75rem;color:var(--_muted)}',
    '.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}',
    '@media (prefers-reduced-motion:no-preference){button{transition:filter .15s}button:hover{filter:brightness(1.08)}}',
  ].join('');

  var sheet = null;
  function applyStyles(root) {
    try {
      if ('adoptedStyleSheets' in root && typeof CSSStyleSheet === 'function' && CSSStyleSheet.prototype.replaceSync) {
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(CSS);
        }
        root.adoptedStyleSheets = [sheet];
        return;
      }
    } catch (e) {
      /* fall through to a <style> element */
    }
    var style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
  }

  // ------------------------------------------------------------------ helpers

  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    var key;
    for (key in attrs || {}) {
      if (!Object.prototype.hasOwnProperty.call(attrs, key) || attrs[key] == null) continue;
      if (key === 'text') node.textContent = attrs[key];
      else if (key === 'class') node.className = attrs[key];
      else node.setAttribute(key, attrs[key]);
    }
    (children || []).forEach(function (child) {
      if (child) node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
    });
    return node;
  }

  var uid = 0;
  function nextId(prefix) {
    uid += 1;
    return 'gt-' + prefix + '-' + uid;
  }

  function locale(lang) {
    // Latin digits in both languages: phone-style numbers and prices stay easy to compare and copy.
    return lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  }

  function money(cents, lang, text) {
    var value = cents / 100;
    var formatted;
    try {
      formatted = new Intl.NumberFormat(locale(lang), { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
    } catch (e) {
      formatted = String(Math.round(value * 100) / 100);
    }
    return text.currency(formatted);
  }

  function day(iso, lang, withTime) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    var options = withTime
      ? { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' }
      : { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' };
    try {
      return new Intl.DateTimeFormat(locale(lang), options).format(date);
    } catch (e) {
      return date.toDateString();
    }
  }

  function request(path) {
    // referrerPolicy "origin": the API checks which website is asking; send the site address (never the page path),
    // even when the page itself runs with "no-referrer".
    return fetch(API + '/api/v1' + path, { method: 'GET', credentials: 'omit', mode: 'cors', referrerPolicy: 'origin', headers: { Accept: 'application/json' } }).then(
      function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (body) {
            if (response.ok) return body;
            var error = new Error((body && body.message) || 'HTTP ' + response.status);
            error.status = response.status;
            error.code = (body && (body.code || body.error)) || '';
            throw error;
          });
      },
      function () {
        var error = new Error('network');
        error.status = 0;
        error.code = 'NETWORK';
        throw error;
      },
    );
  }

  function explain(error, text) {
    if (error.status === 404) return text.notFound;
    if (error.status === 429) return text.busy;
    if (error.status === 401 || error.status === 403) {
      // A set-up problem the visitor cannot fix: keep their message short and tell the site owner in the console.
      if (window.console && console.warn) console.warn('[GoTurtle widget] ' + error.code + ': ' + error.message);
      return text.unavailable;
    }
    return text.network;
  }

  function emit(host, name, detail) {
    try {
      host.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true, detail: detail }));
    } catch (e) {
      /* very old browsers: events are optional */
    }
  }

  function option(host, name, fallback) {
    var value = host.getAttribute('data-' + name);
    return value == null || value === '' ? fallback : value;
  }

  function language(host) {
    var asked = (option(host, 'lang', '') || '').toLowerCase();
    if (asked === 'ar' || asked === 'en') return asked;
    var page = (doc.documentElement.getAttribute('lang') || '').toLowerCase();
    if (page.indexOf('en') === 0) return 'en';
    return 'ar';
  }

  function theme(host) {
    var asked = (option(host, 'theme', 'light') || '').toLowerCase();
    if (asked === 'dark') return 'dark';
    if (asked === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    return 'light';
  }

  function shell(host, lang, title) {
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    while (root.firstChild) root.removeChild(root.firstChild);
    applyStyles(root);
    host.setAttribute('data-gt-theme', theme(host));
    var accent = option(host, 'accent', '');
    if (accent && host.style) host.style.setProperty('--gt-accent', accent);
    var card = el('section', { class: 'card', dir: lang === 'ar' ? 'rtl' : 'ltr', lang: lang });
    var headingId = nextId('h');
    card.setAttribute('aria-labelledby', headingId);
    card.appendChild(el('h2', { id: headingId, text: title }));
    root.appendChild(card);
    return card;
  }

  // ------------------------------------------------------------------ tracking

  function renderTracking(host) {
    var lang = language(host);
    var text = TEXT[lang];
    var card = shell(host, lang, text.trackTitle);
    var inputId = nextId('tn');
    var hintId = nextId('hint');

    var input = el('input', {
      id: inputId,
      type: 'text',
      name: 'tracking',
      dir: 'ltr',
      inputmode: 'text',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      maxlength: '40',
      placeholder: text.trackPlaceholder,
      'aria-describedby': hintId,
    });
    var button = el('button', { type: 'submit', text: text.trackButton });
    var form = el('form', { novalidate: 'novalidate' }, [el('label', { for: inputId, text: text.trackLabel }), el('div', { class: 'row' }, [input, button])]);
    var out = el('div', { class: 'out', role: 'status', 'aria-live': 'polite' });
    card.appendChild(form);
    card.appendChild(el('p', { class: 'hint', id: hintId, text: text.trackHint }));
    card.appendChild(out);
    card.appendChild(el('p', { class: 'foot', text: text.powered }));

    function say(message, isError) {
      out.textContent = '';
      out.appendChild(el('p', { class: 'msg' + (isError ? ' error' : ''), text: message }));
    }

    function show(data) {
      out.textContent = '';
      var label = (data.statusLabel && data.statusLabel[lang]) || data.status;
      var tone = { success: 'success', warning: 'warning', danger: 'danger', neutral: 'neutral' }[data.tone] || '';
      out.appendChild(el('div', { class: 'head' }, [el('span', { class: 'pill ' + tone, text: label }), el('span', { class: 'num', text: data.trackingNumber })]));

      var place = data.destination && data.destination.zone ? data.destination.zone[lang] + (data.destination.city ? ' · ' + data.destination.city[lang] : '') : '';
      if (data.brand && data.brand.name) out.appendChild(el('p', { class: 'meta' }, [text.from + ' ', el('b', { text: data.brand.name }), place ? ' · ' + text.to + ' ' : '', place ? el('b', { text: place }) : null]));
      if (data.deliveredAt) out.appendChild(el('p', { class: 'meta' }, [text.deliveredOn + ' ', el('b', { text: day(data.deliveredAt, lang) })]));
      else if (data.eta && !data.exception) out.appendChild(el('p', { class: 'meta' }, [text.eta + ': ', el('b', { text: day(data.eta, lang) })]));

      if (data.steps && data.steps.length && !data.exception) {
        var list = el('ol', { class: 'steps', 'aria-label': text.progress });
        data.steps.forEach(function (step, index) {
          var isNow = index === data.step;
          var item = el('li', { class: (step.done ? 'done' : '') + (isNow ? ' now' : ''), 'aria-current': isNow ? 'step' : null }, [
            el('span', { class: 'dot', 'aria-hidden': 'true' }),
            el('span', { text: step.label[lang] }),
            el('span', { class: 'sr', text: ' — ' + (isNow ? text.stepCurrent : step.done ? text.stepDone : text.stepNext) }),
          ]);
          list.appendChild(item);
        });
        out.appendChild(list);
      }

      if (data.timeline && data.timeline.length) {
        var log = el('ul', { class: 'log' });
        data.timeline
          .slice()
          .reverse()
          .forEach(function (event) {
            log.appendChild(el('li', null, [el('span', { text: event.label[lang] }), el('time', { datetime: event.at, text: day(event.at, lang, true) })]));
          });
        out.appendChild(el('details', null, [el('summary', { text: text.history }), log]));
      }

      out.appendChild(
        el('a', { class: 'more', href: API + '/t/' + encodeURIComponent(data.trackingNumber), target: '_blank', rel: 'noopener', text: text.fullPage }),
      );
    }

    var running = 0;
    function lookup(raw) {
      var number = String(raw || '')
        .replace(/\s+/g, '')
        .toUpperCase();
      if (!number) {
        say(text.empty, true);
        input.focus();
        return;
      }
      var ticket = ++running;
      button.disabled = true;
      say(text.loading);
      request('/widgets/track/' + encodeURIComponent(number))
        .then(
          function (data) {
            if (ticket !== running) return;
            show(data);
            emit(host, 'goturtle:track', data);
          },
          function (error) {
            if (ticket !== running) return;
            say(explain(error, text), true);
          },
        )
        .then(function () {
          if (ticket === running) button.disabled = false;
        });
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      lookup(input.value);
    });

    var preset = option(host, 'tracking-number', '');
    var param = option(host, 'param', '');
    if (!preset && param) {
      try {
        preset = new URLSearchParams(window.location.search).get(param) || '';
      } catch (e) {
        preset = '';
      }
    }
    if (preset) {
      input.value = preset;
      lookup(preset);
    }
  }

  // ------------------------------------------------------------------ fee estimator

  var areasRequest = null;
  function loadAreas() {
    if (!areasRequest) {
      areasRequest = request('/widgets/areas').then(null, function (error) {
        areasRequest = null;
        throw error;
      });
    }
    return areasRequest;
  }

  function renderFee(host) {
    var lang = language(host);
    var text = TEXT[lang];
    var card = shell(host, lang, text.feeTitle);
    var key = option(host, 'key', '');
    var selectId = nextId('area');

    var select = el('select', { id: selectId, name: 'area', disabled: 'disabled' }, [el('option', { value: '', text: text.loading })]);
    var out = el('div', { class: 'out', role: 'status', 'aria-live': 'polite' });
    card.appendChild(el('label', { for: selectId, text: text.feeLabel }));
    card.appendChild(el('div', { class: 'row' }, [select]));
    card.appendChild(out);
    card.appendChild(el('p', { class: 'foot', text: text.powered }));

    function say(message, isError, retry) {
      out.textContent = '';
      out.appendChild(el('p', { class: 'msg' + (isError ? ' error' : ''), text: message }));
      if (retry) {
        var again = el('button', { type: 'button', text: text.retry });
        again.style.marginTop = '10px';
        again.addEventListener('click', retry);
        out.appendChild(again);
      }
    }

    function fill() {
      select.disabled = true;
      loadAreas().then(
        function (data) {
          select.textContent = '';
          select.appendChild(el('option', { value: '', text: text.feeChoose }));
          var groups = {};
          var order = [];
          (data.areas || []).forEach(function (area) {
            var city = lang === 'ar' ? area.city.nameAr : area.city.nameEn;
            if (!groups[city]) {
              groups[city] = el('optgroup', { label: city });
              order.push(city);
            }
            groups[city].appendChild(el('option', { value: area.id, text: lang === 'ar' ? area.nameAr : area.nameEn }));
          });
          order.forEach(function (city) {
            select.appendChild(groups[city]);
          });
          select.disabled = false;
          say(text.feePrompt);
        },
        function () {
          select.textContent = '';
          select.appendChild(el('option', { value: '', text: '—' }));
          say(text.areasFailed, true, fill);
        },
      );
    }

    var running = 0;
    function quote() {
      var zoneId = select.value;
      if (!zoneId) {
        say(text.feePrompt);
        return;
      }
      var query = ['pk=' + encodeURIComponent(key), 'zoneId=' + encodeURIComponent(zoneId)];
      [
        ['service-level', 'serviceLevel'],
        ['weight-grams', 'weightGrams'],
        ['payment-method', 'paymentMethod'],
        ['cod-amount', 'codAmountCents'],
      ].forEach(function (pair) {
        var value = option(host, pair[0], '');
        if (value === '') return;
        // data-cod-amount is in pounds on the page; the API takes piasters.
        if (pair[0] === 'cod-amount') value = String(Math.round(parseFloat(value) * 100) || 0);
        query.push(pair[1] + '=' + encodeURIComponent(value));
      });
      var ticket = ++running;
      say(text.loading);
      request('/widgets/quote?' + query.join('&')).then(
        function (data) {
          if (ticket !== running) return;
          out.textContent = '';
          out.appendChild(el('div', { class: 'fee' }, [el('span', { class: 'what', text: text.fee }), el('span', { class: 'amount', text: money(data.feeCents, lang, text) })]));
          var hours = Number(data.etaHours) || 0;
          if (hours > 0) out.appendChild(el('p', { class: 'meta' }, [el('b', { text: hours <= 24 ? text.within24 : text.withinDays(Math.ceil(hours / 24)) })]));
          if (data.codFeeCents > 0) out.appendChild(el('p', { class: 'meta', text: text.codFee + ' ' + money(data.codFeeCents, lang, text) }));
          if (data.vatIncluded) out.appendChild(el('p', { class: 'meta', text: text.vat }));
          emit(host, 'goturtle:quote', data);
        },
        function (error) {
          if (ticket !== running) return;
          say(explain(error, text), true, error.status === 0 || error.status >= 500 ? quote : null);
        },
      );
    }

    select.addEventListener('change', quote);

    if (!key) {
      if (window.console && console.warn) console.warn('[GoTurtle widget] The fee widget needs data-key="gt_pk_…" (create one in the GoTurtle Brand portal → Integrations → Website widgets).');
      select.textContent = '';
      select.appendChild(el('option', { value: '', text: '—' }));
      say(text.unavailable, true);
      return;
    }
    fill();
  }

  // ------------------------------------------------------------------ mounting

  var RENDERERS = { tracking: renderTracking, fee: renderFee };

  function render(host, type) {
    var kind = type || host.getAttribute('data-goturtle');
    if (!RENDERERS[kind] || !host.attachShadow) return false;
    host.setAttribute('data-goturtle', kind);
    host.setAttribute('data-goturtle-ready', '1');
    RENDERERS[kind](host);
    return true;
  }

  function fromScript(script) {
    var kind = script.getAttribute('data-widget');
    if (!RENDERERS[kind] || script.getAttribute('data-goturtle-mounted')) return;
    script.setAttribute('data-goturtle-mounted', '1');
    var host = doc.createElement('div');
    Array.prototype.forEach.call(script.attributes, function (attribute) {
      if (attribute.name.indexOf('data-') === 0 && attribute.name !== 'data-widget' && attribute.name !== 'data-api') host.setAttribute(attribute.name, attribute.value);
    });
    script.parentNode.insertBefore(host, script.nextSibling);
    render(host, kind);
  }

  function scan() {
    Array.prototype.forEach.call(doc.querySelectorAll('[data-goturtle]:not([data-goturtle-ready])'), function (host) {
      render(host);
    });
  }

  window.GoTurtle = {
    version: VERSION,
    /** Renders (or re-renders) a widget in an element: GoTurtle.render(element, 'tracking' | 'fee'). */
    render: render,
    /** Renders every [data-goturtle] container added to the page since the last call. */
    scan: scan,
    fromScript: fromScript,
  };

  if (current && current.getAttribute('data-widget')) fromScript(current);
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', scan);
  else scan();
})();
