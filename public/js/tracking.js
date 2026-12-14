/* ═══ Vireon · Meta Pixel + CAPI Dedup ═══ */
(function(){
  'use strict';

  var PIXEL_ID = '1409241008943823';
  var CANONICAL = 'vireonmax.com';
  var API_BASE = (location.hostname === CANONICAL || location.hostname === 'www.' + CANONICAL)
    ? '' : 'https://' + CANONICAL;

  /* ── Meta Pixel init ── */
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){
    n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};
    if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];
    t=b.createElement(e);t.async=!0;t.src=v;
    s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)
  }(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');

  fbq('init', PIXEL_ID);
  fbq('track', 'PageView');

  /* ── Capture fbclid → _fbc ── */
  try {
    var sp = new URLSearchParams(location.search);
    var fc = sp.get('fbclid');
    if (fc) {
      var fbc = 'fb.1.' + Date.now() + '.' + fc;
      try { localStorage.setItem('_fbc', fbc); } catch(e){}
      try { document.cookie = '_fbc=' + fbc + ';max-age=7776000;path=/;SameSite=Lax'; } catch(e){}
    }
    [200, 600, 1500, 3000].forEach(function(ms){
      setTimeout(function(){
        var m = document.cookie.match(/(?:^|; )_fbp=([^;]*)/);
        if (m) try { localStorage.setItem('_fbp', m[1]); } catch(e){}
      }, ms);
    });
  } catch(e){}

  function genEventId() {
    return Date.now() + '_' + Math.random().toString(36).slice(2, 11);
  }

  function readFbcFbp() {
    var get = function(name) {
      var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : undefined;
    };
    return {
      fbc: get('_fbc') || (function(){ try{return localStorage.getItem('_fbc')||undefined}catch(e){return undefined} })(),
      fbp: get('_fbp') || (function(){ try{return localStorage.getItem('_fbp')||undefined}catch(e){return undefined} })()
    };
  }

  function visitorId() {
    try {
      var v = localStorage.getItem('vireon_vid');
      if (!v) { v = 'v_' + Math.random().toString(36).slice(2, 11) + Date.now(); localStorage.setItem('vireon_vid', v); }
      return v;
    } catch(e) { return null; }
  }

  window.vireonVisitorId = visitorId;
  window.vireonCookies = readFbcFbp;
  window.vireonEventId = genEventId;
  window.vireonApiBase = API_BASE;

  /* ── sck = visitor_id: links the PerfectPay sale back to the lead ── */
  window.withSck = function(url) {
    var vid = visitorId();
    if (!vid) return url;
    try {
      var d = new URL(url);
      if (!d.searchParams.has('sck')) d.searchParams.set('sck', vid);
      return d.toString();
    } catch(e) { return url; }
  };

  window.fireEvent = function(eventName, data) {
    data = data || {};
    var eventId = genEventId();
    var cookies = readFbcFbp();

    try {
      if (typeof fbq === 'function') {
        var fbData = {};
        if (data.value != null) fbData.value = data.value;
        if (data.currency) fbData.currency = data.currency;
        if (data.content_name) fbData.content_name = data.content_name;
        fbq('track', eventName, fbData, { eventID: eventId });
      }
    } catch(e){}

    try {
      var body = {
        event_name: eventName,
        event_id: eventId,
        event_source_url: location.href,
        fbc: cookies.fbc,
        fbp: cookies.fbp
      };
      if (data.value != null) body.value = data.value;
      if (data.currency) body.currency = data.currency || 'USD';
      if (data.content_name) body.content_name = data.content_name;
      if (data.email) body.email = data.email;

      fetch(API_BASE + '/api/capi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true
      }).catch(function(){});
    } catch(e){}
  };

  /* ── Funnel step counter (aggregated server-side, one hit per step per page load) ── */
  var hitSent = {};
  var hitCtx = {
    mirror: location.hostname !== CANONICAL && location.hostname !== 'www.' + CANONICAL,
    inapp: /Instagram|FBAN|FBAV|FB_IAB/i.test(navigator.userAgent || '')
  };
  window.vireonHit = function(step) {
    if (!step || hitSent[step]) return;
    hitSent[step] = true;
    try {
      var body = JSON.stringify({ step: step, mirror: hitCtx.mirror, inapp: hitCtx.inapp });
      var url = API_BASE + '/api/hit';
      if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }))) return;
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: body, keepalive: true, mode: 'no-cors' }).catch(function(){});
    } catch(e){}
  };
  /* Pages that render before this script loads queue their steps in window.__vhq */
  (window.__vhq || []).forEach(window.vireonHit);
  window.__vhq = [];

  window.trackingParams = function() {
    var p = {};
    try {
      var s = new URLSearchParams(location.search);
      ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','fbclid'].forEach(function(k){
        var v = s.get(k); if (v) p[k] = v;
      });
    } catch(e){}
    return p;
  };
})();
