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

  /** Шрифти дизайнів (OFL) — з нашого сайту; сімейства з префіксом, щоб не зачепити сайт партнера. */
  function loadFonts(origin) {
    if (document.getElementById('nri-widget-fonts')) return;
    var base = origin + '/widget-fonts/';
    var face = function (family, file, weight, range) {
      return (
        "@font-face{font-family:'" +
        family +
        "';font-style:normal;font-weight:" +
        weight +
        ";font-display:swap;src:url('" +
        base +
        file +
        "') format('woff2')" +
        (range ? ';unicode-range:' + range : '') +
        '}'
      );
    };
    var CYR = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116';
    var s = document.createElement('style');
    s.id = 'nri-widget-fonts';
    s.textContent =
      face('NRI Widget Vollkorn', 'vollkorn-cyrillic-400-normal.woff2', 400, CYR) +
      face('NRI Widget Vollkorn', 'vollkorn-latin-400-normal.woff2', 400) +
      face('NRI Widget Vollkorn', 'vollkorn-cyrillic-600-normal.woff2', 600, CYR) +
      face('NRI Widget Vollkorn', 'vollkorn-latin-600-normal.woff2', 600) +
      face('NRI Widget Fixel', 'FixelText-Regular.woff2', 400) +
      face('NRI Widget Fixel', 'FixelText-SemiBold.woff2', 600);
    document.head.appendChild(s);
  }

  /** Дизайни сайту: «Дошка оголошень» (дерево й пергамент) і «Нічне місто» (неон). */
  var THEMES = {
    'quest-board': {
      font: "'NRI Widget Vollkorn',Georgia,'Times New Roman',serif",
      frame:
        'background:linear-gradient(160deg,#3a2616,#2a1b10 55%,#1e130b);padding:10px;border-radius:14px;box-shadow:0 6px 18px rgba(0,0,0,.35)',
      card: 'background:#eadfc4;color:#2b1e14;border:1px solid rgba(74,55,37,.35);border-radius:8px;box-shadow:inset 0 0 40px rgba(120,84,40,.18)',
      title: 'color:#2b1e14;border-bottom:2px solid #c9a227;padding-bottom:6px',
      line: 'rgba(74,55,37,.28)',
      lineStyle: 'dashed',
      muted: '#654f36',
      link: '#5a3a22',
      brand: '#8a6a1f',
    },
    'night-city': {
      font: "'NRI Widget Fixel','Segoe UI',system-ui,sans-serif",
      frame:
        'background:#15171d;padding:10px;border-radius:14px;box-shadow:0 0 0 1px rgba(63,227,255,.25),0 0 24px rgba(63,227,255,.12)',
      card: 'background:#161821;color:#eef0f6;border:1px solid rgba(255,255,255,.1);border-radius:10px',
      title: 'color:#eef0f6;border-left:4px solid #ff3d8b;padding-left:10px',
      line: 'rgba(255,255,255,.1)',
      lineStyle: 'solid',
      muted: '#a3a9ba',
      link: '#3fe3ff',
      brand: '#ff3d8b',
    },
  };

  function css(theme) {
    // Старі віджети («light»/«dark») — у найближчому дизайні.
    var k = theme === 'dark' ? 'night-city' : theme === 'light' ? 'quest-board' : theme;
    var th = THEMES[k] || THEMES['quest-board'];
    return (
      ':host{all:initial;display:block}' +
      '.f{box-sizing:border-box;max-width:560px;font:16px/1.45 ' +
      th.font +
      ';' +
      th.frame +
      '}' +
      '.w{padding:16px 18px;' +
      th.card +
      '}' +
      'h2{margin:0 0 10px;font-size:20px;font-weight:600;line-height:1.3;' +
      th.title +
      '}' +
      'ul{list-style:none;margin:0;padding:0}' +
      'li{padding:10px 0;border-top:1px ' +
      th.lineStyle +
      ' ' +
      th.line +
      '}' +
      'li:first-child{border-top:0}' +
      '.when{font-size:14px;color:' +
      th.muted +
      '}' +
      'a{color:' +
      th.link +
      ';font-weight:600;text-decoration:none}' +
      'a:hover,a:focus-visible{text-decoration:underline}' +
      '.meta{font-size:14px;color:' +
      th.muted +
      '}' +
      '.empty{margin:0;color:' +
      th.muted +
      '}' +
      '.foot{margin:12px 0 0;font-size:12px;color:' +
      th.muted +
      '}' +
      '.foot a{font-weight:400;color:' +
      th.brand +
      '}'
    );
  }

  function render(host, data) {
    // Без Shadow DOM стилі віджета зачепили б сторінку партнера — тоді не малюємо нічого.
    if (!host.attachShadow) return;
    var root = host.attachShadow({ mode: 'open' });
    var style = el('style', null, css(data.theme));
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
    var frame = el('div', 'f');
    frame.appendChild(box);
    root.appendChild(style);
    root.appendChild(frame);
  }

  function start(script) {
    if (script.getAttribute('data-nri-done')) return;
    script.setAttribute('data-nri-done', '1');
    var key = script.getAttribute('data-nri-widget') || '';
    if (!/^[0-9a-f]{32}$/.test(key) || !window.fetch) return;
    var origin = new URL(script.src, location.href).origin;
    loadFonts(origin);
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
