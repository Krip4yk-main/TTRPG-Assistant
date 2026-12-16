/*
 * Віджет розкладу НРІ Асистента для сайтів партнерів (План 89).
 * Вставка: <script async src="https://<сайт>/widget.js" data-nri-widget="<ключ>"></script>
 * Показує найближчі ігротеки й події партнера з посиланнями на сайт. Без cookie й залежностей;
 * розмітка — у Shadow DOM (стилі сайту партнера не ламають віджет і навпаки), текст — лише
 * через textContent.
 */
(function () {
  'use strict';
  var MONTHS = [
    'січня',
    'лютого',
    'березня',
    'квітня',
    'травня',
    'червня',
    'липня',
    'серпня',
    'вересня',
    'жовтня',
    'листопада',
    'грудня',
  ];
  var DAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

  function dateLabel(iso) {
    var p = iso.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return DAYS[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
  }

  function timeLabel(start, minutes) {
    if (!start) return 'конвент';
    if (minutes == null) return start;
    var hm = start.split(':');
    var end = (+hm[0] * 60 + +hm[1] + minutes) % 1440;
    var pad = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    return start + '–' + pad(Math.floor(end / 60)) + ':' + pad(end % 60);
  }

  function safeUrl(u) {
    return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null;
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function css(theme, accent) {
    var dark = theme === 'dark';
    return (
      ':host{all:initial;display:block}' +
      '.w{box-sizing:border-box;max-width:560px;padding:16px;border-radius:12px;' +
      'font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;' +
      'background:' +
      (dark ? '#1d1b22' : '#ffffff') +
      ';color:' +
      (dark ? '#f1eef6' : '#1f1d24') +
      ';' +
      'border:1px solid ' +
      (dark ? '#3a3542' : '#e3dfe8') +
      '}' +
      'h2{margin:0 0 12px;font-size:18px;line-height:1.3}' +
      'ul{list-style:none;margin:0;padding:0}' +
      'li{padding:10px 0;border-top:1px solid ' +
      (dark ? '#3a3542' : '#eeeaf2') +
      '}' +
      'li:first-child{border-top:0}' +
      '.when{font-size:13px;opacity:.8}' +
      'a{color:' +
      accent +
      ';font-weight:600;text-decoration:none}' +
      'a:hover,a:focus-visible{text-decoration:underline}' +
      '.meta{font-size:13px;opacity:.8}' +
      '.empty{margin:0;opacity:.8}' +
      '.foot{margin:12px 0 0;font-size:12px;opacity:.75}' +
      '.foot a{font-weight:400}'
    );
  }

  function render(host, data) {
    // Без Shadow DOM стилі віджета зачепили б сторінку партнера — тоді не малюємо нічого.
    if (!host.attachShadow) return;
    var root = host.attachShadow({ mode: 'open' });
    var style = el('style', null, css(data.theme, data.accent));
    var box = el('section', 'w');
    box.setAttribute('aria-label', 'Розклад: ' + data.partner.name);
    box.appendChild(el('h2', null, 'Розклад: ' + data.partner.name));
    var site = data.siteUrl;
    if (!data.items.length) {
      box.appendChild(el('p', 'empty', 'Найближчих подій поки немає.'));
    } else {
      var list = el('ul');
      data.items.forEach(function (it) {
        var li = el('li');
        li.appendChild(
          el(
            'div',
            'when',
            dateLabel(it.date) + ', ' + timeLabel(it.startTime, it.durationMinutes),
          ),
        );
        var href =
          it.kind === 'open_event'
            ? site + '/events/' + it.id + '/' + it.date + '?utm_source=widget'
            : it.kind === 'convention'
              ? site + '/conventions/' + it.id + '?utm_source=widget'
              : safeUrl(it.url) || site + '/poster?utm_source=widget';
        var a = el('a', null, it.title);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener';
        var title = el('div');
        title.appendChild(a);
        li.appendChild(title);
        if (it.place) li.appendChild(el('div', 'meta', it.place));
        list.appendChild(li);
      });
      box.appendChild(list);
    }
    var foot = el('p', 'foot', 'Розклад — ');
    var brand = el('a', null, 'НРІ Асистент');
    brand.href = site + '/?utm_source=widget';
    brand.target = '_blank';
    brand.rel = 'noopener';
    foot.appendChild(brand);
    box.appendChild(foot);
    root.appendChild(style);
    root.appendChild(box);
  }

  function start(script) {
    if (script.getAttribute('data-nri-done')) return;
    script.setAttribute('data-nri-done', '1');
    var key = script.getAttribute('data-nri-widget') || '';
    if (!/^[0-9a-f]{32}$/.test(key) || !window.fetch) return;
    var origin = new URL(script.src, location.href).origin;
    var host = document.createElement('div');
    host.className = 'nri-widget';
    script.parentNode.insertBefore(host, script.nextSibling);
    // Прев'ю на сторінці власника — не показ.
    // Значення — мітка часу: прев'ю не бере з кешу браузера старий вигляд.
    var preview = script.hasAttribute('data-nri-preview')
      ? '?preview=' + encodeURIComponent(script.getAttribute('data-nri-preview') || '1')
      : '';
    fetch(origin + '/api/widget/' + key + preview, { credentials: 'omit' })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        if (data) render(host, data);
      })
      .catch(function () {
        /* збій — віджета просто немає */
      });
  }

  var scripts = document.querySelectorAll('script[data-nri-widget]');
  for (var i = 0; i < scripts.length; i++) start(scripts[i]);
})();
