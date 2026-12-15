// First-touch attribution and on-site behavior events.
// Loaded on every page from the base layout. See OPERATIONS.md.
// If gtag is missing or blocked, storage and form fields still work and events are skipped.
(function () {
  var GA_ID = (document.currentScript && document.currentScript.getAttribute('data-ga')) || 'G-JCE28PJHNE';
  var FIRST_KEY = 'hc_first_touch';
  var LAST_KEY = 'hc_last_touch';
  var LEAD_FLAG = 'hc_form_submit';
  var PARTNER_FLAG = 'hc_partner_submit';
  var COOKIE_AGE = 34560000; // 400 days, the longest a browser will keep it

  function track(name, params) {
    try {
      if (typeof gtag !== 'function') return;
      gtag('event', name, params || {});
    } catch (e) { /* gtag blocked or stub threw */ }
  }

  function clean(value, max) {
    if (value == null) return '';
    return String(value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max || 150);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    } catch (e) {
      return '';
    }
  }

  function readCookie(name) {
    var parts = document.cookie ? document.cookie.split('; ') : [];
    for (var i = 0; i < parts.length; i++) {
      var idx = parts[i].indexOf('=');
      if (idx > -1 && parts[i].slice(0, idx) === name) {
        try { return decodeURIComponent(parts[i].slice(idx + 1)); } catch (e) { return ''; }
      }
    }
    return '';
  }

  function writeCookie(name, value) {
    var secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = name + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=' + COOKIE_AGE + '; SameSite=Lax' + secure;
  }

  function readStore(key) {
    try {
      var stored = localStorage.getItem(key);
      if (stored) return JSON.parse(stored);
    } catch (e) { /* private mode or blocked */ }
    var fromCookie = readCookie(key);
    if (!fromCookie) return null;
    try { return JSON.parse(fromCookie); } catch (e) { return null; }
  }

  function writeStore(key, obj) {
    var json = JSON.stringify(obj);
    try {
      localStorage.setItem(key, json);
      return;
    } catch (e) { /* fall through to the cookie */ }
    try { writeCookie(key, json); } catch (err) { /* storage unavailable */ }
  }

  // No UTM: a search referrer is organic, a social referrer is social,
  // any other outside site is referral, and no outside referrer is direct.
  function searchEngine(host) {
    if (/(^|\.)google\./.test(host)) return 'google';
    if (/(^|\.)bing\./.test(host)) return 'bing';
    if (/(^|\.)yahoo\./.test(host)) return 'yahoo';
    if (/(^|\.)duckduckgo\./.test(host)) return 'duckduckgo';
    if (/(^|\.)ecosia\./.test(host)) return 'ecosia';
    if (/(^|\.)baidu\./.test(host)) return 'baidu';
    if (/(^|\.)yandex\./.test(host)) return 'yandex';
    return '';
  }

  function socialNetwork(host) {
    if (/(^|\.)facebook\./.test(host)) return 'facebook';
    if (/(^|\.)instagram\./.test(host)) return 'instagram';
    if (host === 't.co' || host === 'x.com' || /(^|\.)twitter\./.test(host)) return 'x';
    if (host === 'lnkd.in' || /(^|\.)linkedin\./.test(host)) return 'linkedin';
    if (/(^|\.)pinterest\./.test(host)) return 'pinterest';
    if (host === 'youtu.be' || /(^|\.)youtube\./.test(host)) return 'youtube';
    if (/(^|\.)tiktok\./.test(host)) return 'tiktok';
    if (/(^|\.)nextdoor\./.test(host)) return 'nextdoor';
    return '';
  }

  function classify() {
    var params = new URLSearchParams(location.search);
    var utm = {
      source: clean(params.get('utm_source')),
      medium: clean(params.get('utm_medium')),
      campaign: clean(params.get('utm_campaign')),
      term: clean(params.get('utm_term')),
      content: clean(params.get('utm_content')),
      gclid: clean(params.get('gclid'))
    };
    var referrer = clean(document.referrer, 500);
    var tagged = utm.source || utm.medium || utm.campaign || utm.term || utm.content || utm.gclid;
    if (tagged) {
      var source = utm.source;
      var medium = utm.medium;
      if (!source && utm.gclid) source = 'google';
      if (!medium && utm.gclid) medium = 'cpc';
      return {
        fresh: true,
        source: source || '(not set)',
        medium: medium || '(not set)',
        campaign: utm.campaign,
        term: utm.term,
        content: utm.content,
        gclid: utm.gclid,
        referrer: referrer
      };
    }
    var refHost = hostOf(referrer);
    var here = hostOf(location.href);
    if (refHost && refHost !== here) {
      var engine = searchEngine(refHost);
      if (engine) return { fresh: true, source: engine, medium: 'organic', campaign: '', term: '', content: '', gclid: '', referrer: referrer };
      var social = socialNetwork(refHost);
      if (social) return { fresh: true, source: social, medium: 'social', campaign: '', term: '', content: '', gclid: '', referrer: referrer };
      return { fresh: true, source: refHost, medium: 'referral', campaign: '', term: '', content: '', gclid: '', referrer: referrer };
    }
    return { fresh: false, source: '(direct)', medium: '(none)', campaign: '', term: '', content: '', gclid: '', referrer: referrer };
  }

  function captureTouch() {
    var touch = classify();
    var first = readStore(FIRST_KEY);
    if (!first) {
      first = {
        source: touch.source,
        medium: touch.medium,
        campaign: touch.campaign,
        term: touch.term,
        content: touch.content,
        gclid: touch.gclid,
        landing_page: location.pathname || '/',
        referrer: touch.referrer,
        ts: new Date().toISOString()
      };
      writeStore(FIRST_KEY, first);
    }
    var last = readStore(LAST_KEY);
    // A later page on our own site is not a new touch. A direct return visit
    // also leaves the previous last touch in place. The first visit, and any
    // landing with a campaign tag or an outside referrer, updates it.
    if (!last || touch.fresh) {
      writeStore(LAST_KEY, {
        source: touch.source,
        medium: touch.medium,
        gclid: touch.gclid || (last && last.gclid) || ''
      });
    }
  }

  function clientIdFromCookie() {
    var raw = readCookie('_ga');
    if (!raw) return '';
    var parts = raw.split('.');
    if (parts.length < 4) return '';
    return parts.slice(-2).join('.');
  }

  function eachForm(fn) {
    var forms = document.querySelectorAll('form[data-netlify]');
    for (var i = 0; i < forms.length; i++) fn(forms[i]);
  }

  function setField(form, name, value) {
    var input = form.elements[name];
    if (input && typeof input.value === 'string') input.value = value || '';
  }

  function fillForm(form) {
    var first = readStore(FIRST_KEY) || {};
    var last = readStore(LAST_KEY) || {};
    setField(form, 'first_source', first.source);
    setField(form, 'first_medium', first.medium);
    setField(form, 'first_campaign', first.campaign);
    setField(form, 'first_term', first.term);
    setField(form, 'gclid', last.gclid || first.gclid || '');
    setField(form, 'landing_page', first.landing_page);
    setField(form, 'referrer', first.referrer);
    setField(form, 'last_source', last.source || first.source);
    setField(form, 'last_medium', last.medium || first.medium);
    var cid = clientIdFromCookie();
    if (cid) setField(form, 'ga_client_id', cid);
  }

  function requestClientId() {
    if (clientIdFromCookie()) return;
    if (typeof gtag !== 'function') return;
    try {
      gtag('get', GA_ID, 'client_id', function (id) {
        if (!id) return;
        eachForm(function (form) { setField(form, 'ga_client_id', id); });
      });
    } catch (e) { /* get is a no-op until gtag.js loads */ }
  }

  function formAction(form) {
    return (form.getAttribute('action') || '').split('?')[0].split('#')[0];
  }

  function postsToSuccess(form) {
    return /\/success\/?$/.test(formAction(form));
  }

  // Trade, supplier, and job notes. Never a customer lead.
  function postsToPartnerThanks(form) {
    return /\/work-with-us\/thanks\/?$/.test(formAction(form));
  }

  function onSubmit(e) {
    var form = e.target;
    if (!form || !form.getAttribute || form.getAttribute('data-netlify') == null) return;
    try { fillForm(form); } catch (err) { /* still let the form post */ }
    var trap = form.elements.website;
    if (trap && String(trap.value || '').trim()) return;
    var payload = {
      form_name: form.getAttribute('name') || '',
      form_location: location.pathname || '/'
    };
    if (postsToSuccess(form)) {
      try {
        sessionStorage.setItem(LEAD_FLAG, JSON.stringify(payload));
      } catch (err) { /* sessionStorage blocked: /success/ will not count this view */ }
      return;
    }
    if (postsToPartnerThanks(form)) {
      try {
        sessionStorage.setItem(PARTNER_FLAG, JSON.stringify({
          form_type: payload.form_name,
          form_location: payload.form_location
        }));
      } catch (err) { /* thanks page will not count this view */ }
    }
  }

  function onFocus(e) {
    var target = e.target;
    if (!target || !target.closest || target.name === 'website') return;
    var form = target.closest('form');
    if (!form || form.getAttribute('data-netlify') == null) return;
    if (form.getAttribute('data-form-started')) return;
    form.setAttribute('data-form-started', '1');
    track('form_start', {
      form_name: form.getAttribute('name') || '',
      page_path: location.pathname || '/'
    });
  }

  // Locations set in markup (data-cta-location): service_card, form, thank_you.
  // The rest come from where the link sits.
  function ctaLocation(link) {
    var set = link.getAttribute('data-cta-location');
    if (set) return set;
    if (link.closest('.sticky-cta-bar')) return 'sticky_bottom_bar';
    if (link.closest('.hero-actions')) return 'hero';
    if (link.closest('.navbar') && /^tel:/i.test(link.getAttribute('href') || '')) return 'header';
    if (link.closest('footer')) {
      var href = link.getAttribute('href') || '';
      if (/^tel:/i.test(href) || /^mailto:/i.test(href) || /#contact(?:$|[?#])/.test(href) || href.endsWith('#contact')) return 'footer';
    }
    if (link.closest('#recent-project')) return 'spotlight';
    if (link.closest('.band-dark') && link.classList.contains('btn')) return 'closing';
    return '';
  }

  function ctaType(link) {
    var set = link.getAttribute('data-cta-type');
    if (set) return set;
    var href = (link.getAttribute('href') || '').trim().toLowerCase();
    if (href.indexOf('tel:') === 0) return 'call';
    if (href.indexOf('mailto:') === 0) return 'email';
    if (href === '#contact' || /#contact$/.test(href)) return 'quote_form';
    return 'link';
  }

  function onClick(e) {
    var link = e.target && e.target.closest && e.target.closest('a[href]');
    if (link) {
      var locationName = ctaLocation(link);
      if (locationName) {
        track('cta_click', {
          cta_location: locationName,
          cta_type: ctaType(link),
          transport_type: 'beacon'
        });
      }
    }
    var frame = e.target && e.target.closest && e.target.closest(
      '.bento-item, .gallery-tile, .service-gallery-item, .before-after-item, .feature-photo, .plan-photo, .project-photo'
    );
    if (!frame || frame.getAttribute('data-photo-seen')) return;
    var img = (e.target.closest && e.target.closest('img')) || frame.querySelector('img');
    if (!img) return;
    frame.setAttribute('data-photo-seen', '1');
    var alt = clean(img.getAttribute('alt'), 150);
    var file = (img.getAttribute('src') || '').split('/').pop().split('?')[0];
    track('photo_view', {
      image_name: alt || file,
      page_path: location.pathname || '/',
      transport_type: 'beacon'
    });
  }

  function watchScroll() {
    var marks = [25, 50, 75, 90];
    var seen = {};
    var left = marks.length;
    function depth() {
      var el = document.scrollingElement || document.documentElement;
      var max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      var pct = ((el.scrollTop || window.pageYOffset || 0) / max) * 100;
      for (var i = 0; i < marks.length; i++) {
        if (seen[marks[i]] || pct < marks[i]) continue;
        seen[marks[i]] = true;
        left -= 1;
        track('scroll_depth', { percent_scrolled: marks[i] });
      }
      if (left <= 0) window.removeEventListener('scroll', depth);
    }
    window.addEventListener('scroll', depth, { passive: true });
    depth();
  }

  try { captureTouch(); } catch (e) { /* attribution must not break the page */ }
  try {
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('click', onClick);
    eachForm(fillForm);
    requestClientId();
  } catch (e) { /* listeners are optional */ }
  try { watchScroll(); } catch (e) { /* scroll tracking is optional */ }
})();
