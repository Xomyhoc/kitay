/* Читательская часть: лайтбокс, вкладки и карта.
   Портировано из исходного index.html. Отличие одно: галереи приходят готовым
   HTML с сервера, поэтому группы для перелистывания собираются из DOM
   (data-атрибуты фигур), а не из зашитого в код объекта GALLERIES. */
(function () {
  'use strict';

  /* ---------- сборка групп лайтбокса ---------- */
  var LB_GROUPS = [];
  document.querySelectorAll('.gallery').forEach(function (gallery) {
    var groupId = LB_GROUPS.length;
    var items = [];
    gallery.querySelectorAll('figure.ph').forEach(function (fig, idx) {
      items.push({
        src: fig.dataset.src,
        cap: fig.dataset.caption || '',
        kind: fig.dataset.kind,
        video: fig.dataset.video === '1',
        zh: fig.dataset.zh || '照',
      });
      fig.dataset.group = String(groupId);
      fig.dataset.idx = String(idx);
      fig.addEventListener('click', function () {
        if (fig.classList.contains('empty')) return; // пустой слот не открываем
        openLightbox(groupId, idx);
      });
    });
    LB_GROUPS.push(items);
  });

  // если файл не отдался — вместо битой картинки стильная заглушка с глифом
  document.querySelectorAll('figure.ph').forEach(function (fig) {
    var node = fig.querySelector('img, video');
    if (!node) return;
    node.addEventListener('error', function () {
      if (fig.classList.contains('empty')) return;
      fig.classList.add('empty');
      var media = fig.querySelector('.media');
      node.remove();
      var badge = media.querySelector('.badge');
      if (badge) badge.remove();
      var fill = document.createElement('div');
      fill.className = 'fill';
      var zh = document.createElement('span');
      zh.className = 'zh';
      zh.textContent = fig.dataset.zh || '照';
      fill.appendChild(zh);
      media.insertBefore(fill, media.firstChild);
    });
  });

  /* ---------- лайтбокс ---------- */
  var lbGroup = 0;
  var lbIdx = 0;
  var lb = document.getElementById('lb');
  var lbStage = document.getElementById('lb-stage');
  var lbCount = document.getElementById('lb-count');

  function openLightbox(group, idx) {
    lbGroup = group;
    lbIdx = idx;
    // разгружаем ВСЕ превью-видео на странице, чтобы декодер занимался только плеером
    document.querySelectorAll('video.preview-vid').forEach(function (v) {
      if (!v.dataset.src) v.dataset.src = v.getAttribute('src');
      v.removeAttribute('src');
      v.load();
    });
    renderLightbox();
    lb.classList.add('open');
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    lb.classList.remove('open');
    var pv = lbStage.querySelector('video');
    if (pv) {
      pv.pause();
      pv.removeAttribute('src');
      pv.load();
    }
    lbStage.innerHTML = '';
    document.body.style.overflow = '';
    // возвращаем превью-кадры карточек
    document.querySelectorAll('video.preview-vid').forEach(function (v) {
      if (v.dataset.src && !v.getAttribute('src')) {
        v.setAttribute('src', v.dataset.src);
        v.load();
      }
    });
  }

  function stepLightbox(d) {
    var items = LB_GROUPS[lbGroup];
    lbIdx = (lbIdx + d + items.length) % items.length;
    renderLightbox();
  }

  function renderLightbox() {
    var items = LB_GROUPS[lbGroup];
    var it = items[lbIdx];
    var prev = lbStage.querySelector('video');
    if (prev) {
      prev.pause();
      prev.removeAttribute('src');
      prev.load();
    }
    lbStage.innerHTML = '';
    lbStage.classList.toggle('is-video', !!it.video);

    var node;
    if (it.video) {
      node = document.createElement('video');
      node.src = it.src;
      node.controls = true;
      node.playsInline = true;
      node.preload = 'auto';
      node.setAttribute('controlsList', 'nodownload noremoteplayback');
      node.disablePictureInPicture = true;
      node.oncontextmenu = function () { return false; };
      // запускаем только когда набралось достаточно данных — иначе рывки в начале
      node.addEventListener('canplay', function () { node.play().catch(function () {}); }, { once: true });
      node.addEventListener('error', function () { node.replaceWith(missingNote()); });
    } else {
      node = document.createElement('img');
      node.src = it.src;
      node.alt = it.cap;
      node.draggable = false;
      node.oncontextmenu = function () { return false; };
      node.addEventListener('error', function () { node.replaceWith(missingNote()); });
    }
    lbStage.appendChild(node);

    if (!it.video) {
      // прозрачная плёнка поверх фото; у видео её нет, иначе не работают контролы
      var shield = document.createElement('div');
      shield.className = 'lb-shield';
      shield.oncontextmenu = function () { return false; };
      lbStage.appendChild(shield);
    }

    var cap = document.createElement('div');
    cap.className = 'lb-cap' + (it.kind === 'official' ? ' ref-cap' : '');
    cap.textContent = it.cap;
    lbStage.appendChild(cap);

    lbCount.textContent = lbIdx + 1 + ' / ' + items.length;
    var one = items.length < 2;
    document.getElementById('lb-prev').style.display = one ? 'none' : '';
    document.getElementById('lb-next').style.display = one ? 'none' : '';
  }

  function missingNote() {
    var d = document.createElement('div');
    d.className = 'lb-missing';
    d.textContent = lb.dataset.missingText || 'Файл недоступен';
    return d;
  }

  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-prev').addEventListener('click', function () { stepLightbox(-1); });
  document.getElementById('lb-next').addEventListener('click', function () { stepLightbox(1); });
  lb.addEventListener('click', function (e) { if (e.target === lb) closeLightbox(); });
  document.addEventListener('keydown', function (e) {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') stepLightbox(-1);
    else if (e.key === 'ArrowRight') stepLightbox(1);
  });

  /* ---------- вкладки ---------- */
  var mapReady = false;
  var MAP;

  function openTab(id) {
    if (!document.getElementById(id)) id = 'home';
    document.querySelectorAll('.tab').forEach(function (s) {
      s.classList.toggle('active', s.id === id);
    });
    document.querySelectorAll('nav .tabbtn').forEach(function (b) {
      if (!b.dataset.tab) return;
      var on = b.dataset.tab === id;
      b.classList.toggle('active', on);
      // цвет главы задаётся данными, а не жёстким CSS-правилом на каждый слаг
      b.style.background = on ? b.dataset.accent || '' : '';
    });
    history.replaceState(null, '', '#' + id);
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (id === 'home' && mapReady) setTimeout(function () { MAP.invalidateSize(); }, 60);
  }
  window.openTab = openTab;

  document.querySelectorAll('nav [data-tab]').forEach(function (b) {
    b.addEventListener('click', function () { openTab(b.dataset.tab); });
  });
  window.addEventListener('hashchange', function () {
    openTab(location.hash.slice(1) || 'home');
  });

  /* ---------- карта ---------- */
  function initMap() {
    var holder = document.getElementById('map');
    var dataEl = document.getElementById('map-data');
    if (!holder || !dataEl) return;

    var data;
    try {
      data = JSON.parse(dataEl.textContent);
    } catch (e) {
      data = null;
    }
    if (!data || typeof L === 'undefined') {
      holder.style.display = 'none';
      document.getElementById('map-fallback').style.display = 'block';
      return;
    }

    MAP = L.map('map', { scrollWheelZoom: true, attributionControl: true })
      .setView([data.center.lat, data.center.lng], data.center.zoom);
    L.tileLayer(data.tileUrl, { maxZoom: data.maxZoom, attribution: data.attribution }).addTo(MAP);

    data.segments.forEach(function (s) {
      L.polyline(s.points, { color: s.color, weight: 2, dashArray: '5 7', opacity: 0.55 }).addTo(MAP);
    });

    data.points.forEach(function (p) {
      var m = L.circleMarker([p.lat, p.lng], {
        radius: p.transit ? 5 : 8,
        color: p.color,
        weight: 2,
        fillColor: p.color,
        fillOpacity: p.planned ? 0.15 : 0.85,
        dashArray: p.transit ? '2 3' : null,
      }).addTo(MAP);

      var wrap = document.createElement('div');
      var name = document.createElement('span');
      name.className = 'pp-name';
      name.textContent = p.name + (p.planned ? ' · ' + data.plannedLabel : '');
      wrap.appendChild(name);
      if (p.note) {
        var note = document.createElement('span');
        note.className = 'pp-note';
        note.textContent = p.note;
        wrap.appendChild(note);
      }
      if (p.tripSlug) {
        var link = document.createElement('a');
        link.className = 'pp-open';
        link.textContent = data.chapterLabel + ': ' + p.tripTitle + ' →';
        link.addEventListener('click', function () { openTab(p.tripSlug); });
        wrap.appendChild(link);
      }
      m.bindPopup(wrap);
    });

    mapReady = true;
  }

  /* ---------- барьер от случайного скачивания ---------- */
  document.addEventListener('contextmenu', function (e) {
    if (e.target.closest('figure.ph') || e.target.closest('.lb-stage')) e.preventDefault();
  });
  document.addEventListener('dragstart', function (e) {
    if (e.target.tagName === 'IMG' || e.target.tagName === 'VIDEO') e.preventDefault();
  });

  initMap();
  openTab(location.hash.slice(1) || 'home');
})();
