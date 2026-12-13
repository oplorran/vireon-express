/* ═══ Vireon · Checkout loading modal ═══
 *
 * Cobre o vão entre o clique no botão de compra e a página de pagamento
 * abrir. Sem isso o visitante fica olhando uma tela parada enquanto o
 * gateway (CenterPag / Paggins) carrega.
 *
 * Discreto de propósito: um cartão pequeno no centro, com o fundo apenas
 * levemente escurecido, para não tirar o visitante da página.
 *
 * Funciona sozinho: qualquer clique em link para o checkout mostra o
 * cartão. Não chama preventDefault, então a navegação normal (inclusive a
 * que as próprias páginas disparam no handler delas) continua valendo.
 */
(function(){
  'use strict';
  if (window.vireonLoading) return;

  /* Hosts que contam como página de pagamento. */
  var HOSTS = ['centerpag.com', 'paggins.com'];

  /* Rede de segurança: se a navegação falhar (offline, gateway fora), o
   * cartão não pode ficar preso na tela para sempre. */
  var SAFETY_MS = 20000;

  var el = null;
  var safetyTimer = null;

  var CSS =
    '.vireon-loading{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;' +
    'justify-content:center;padding:24px;background:rgba(15,23,42,.28);' +
    '-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    '-webkit-text-size-adjust:100%}' +
    '.vireon-loading.on{display:flex}' +
    '.vireon-loading-card{position:relative;overflow:hidden;display:flex;align-items:center;gap:12px;' +
    'width:auto;max-width:min(88vw,300px);padding:14px 40px 15px 16px;border-radius:14px;' +
    'background:#fff;border:1px solid #e5e7eb;box-shadow:0 10px 30px rgba(15,23,42,.18)}' +
    '.vireon-loading-spinner{flex:0 0 20px;width:20px;height:20px;border-radius:50%;' +
    'border:2.5px solid #dcfce7;border-top-color:#16a34a;animation:vireonSpin .7s linear infinite}' +
    '@keyframes vireonSpin{to{transform:rotate(360deg)}}' +
    '.vireon-loading-text{display:flex;flex-direction:column;gap:1px;min-width:0}' +
    '.vireon-loading-title{font-size:13px;font-weight:800;line-height:1.25;color:#0c1512}' +
    '.vireon-loading-sub{font-size:11px;font-weight:500;line-height:1.3;color:#6b7280}' +
    '.vireon-loading-lock{position:absolute;top:12px;right:14px;color:#16a34a}' +
    '.vireon-loading-lock svg{width:13px;height:13px;display:block}' +
    '.vireon-loading-bar{position:absolute;left:0;right:0;bottom:0;height:2px;background:#dcfce7;' +
    'overflow:hidden}' +
    '.vireon-loading-bar::after{content:"";position:absolute;top:0;left:-40%;width:40%;height:100%;' +
    'border-radius:999px;background:#16a34a;animation:vireonSlide 1.1s ease-in-out infinite}' +
    '@keyframes vireonSlide{0%{left:-40%}100%{left:100%}}' +
    '@media(prefers-reduced-motion:reduce){.vireon-loading-spinner{animation-duration:2.4s}' +
    '.vireon-loading-bar::after{animation:none;left:0;width:100%}}';

  var LOCK_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" ' +
    'aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/>' +
    '<path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';

  function build(){
    if (el || !document.body) return;
    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    var box = document.createElement('div');
    box.className = 'vireon-loading';
    box.setAttribute('aria-hidden', 'true');
    box.innerHTML =
      '<div class="vireon-loading-card" role="status" aria-live="polite">' +
        '<div class="vireon-loading-spinner" aria-hidden="true"></div>' +
        '<div class="vireon-loading-text">' +
          '<p class="vireon-loading-title">Taking you to checkout\u2026</p>' +
          '<p class="vireon-loading-sub">Opening the secure payment page.</p>' +
        '</div>' +
        '<span class="vireon-loading-lock" aria-hidden="true">' + LOCK_SVG + '</span>' +
        '<div class="vireon-loading-bar" aria-hidden="true"></div>' +
      '</div>';
    document.body.appendChild(box);
    el = box;
  }

  /** O destino é uma página de pagamento? */
  function isCheckout(href){
    if (!href) return false;
    try {
      var u = new URL(href, window.location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      var h = u.hostname.toLowerCase();
      return HOSTS.some(function(d){ return h === d || h.endsWith('.' + d); });
    } catch (e) { return false; }
  }

  function show(){
    build();
    if (!el) return;
    el.classList.add('on');
    el.setAttribute('aria-hidden', 'false');
    clearTimeout(safetyTimer);
    safetyTimer = setTimeout(hide, SAFETY_MS);
  }

  function hide(){
    clearTimeout(safetyTimer);
    if (!el) return;
    el.classList.remove('on');
    el.setAttribute('aria-hidden', 'true');
  }

  /** Navega para uma URL, mostrando o cartão se o destino for checkout.
   *  Para os botões que trocam de página por JS (o href do <a> fica vazio
   *  ou é montado em tempo de clique). */
  function go(url){
    if (isCheckout(url)) show();
    window.location.href = url;
  }

  /* Clique em link de checkout (fase de captura, então roda antes dos
   * handlers da própria página). Botões que navegam por JS podem chamar
   * vireonLoading.show() direto. */
  document.addEventListener('click', function(e){
    var t = e.target;
    if (!t || !t.closest) return;
    var link = t.closest('a[href]');
    if (link && isCheckout(link.getAttribute('href'))){ show(); return; }
    if (t.closest('[data-checkout-loading]')) show();
  }, true);

  /* Voltar pelo histórico não pode trazer o cartão ligado. */
  window.addEventListener('pageshow', function(e){ if (e.persisted) hide(); });

  window.vireonLoading = { show: show, hide: hide, go: go, isCheckout: isCheckout };
})();
