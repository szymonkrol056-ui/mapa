/* Mapa Rewolucji - logika strony.
   Dane restauracji: data/restaurants.json (odswiezane automatycznie).
   Oceny mamy: localStorage na jej telefonie (kr_visits, kr_deleted) i kopia w prywatnym
   repozytorium GitHuba (CFG.sync), zeby nic nie zginelo po wyczyszczeniu przegladarki.
   Logika bez interfejsu jest w lib.js (KR_LIB). */
(function () {
  "use strict";

  var CFG = window.KR_CONFIG || { users: {}, googleKey: "", photos: 3 };
  var LS_AUTH = "kr_auth";
  var LS_VISITS = "kr_visits";
  var LS_CLOSED = "kr_show_closed";
  var LS_DELETED = "kr_deleted";
  var LS_TOKEN = "kr_sync_token";
  var LIB = window.KR_LIB;
  var SS_DETAILS = "kr_details_";

  var state = {
    data: null,          // {generated, restaurants: [...]}
    byId: {},            // id -> restauracja
    markers: {},         // id -> L.marker
    visits: {},          // id -> {rating, note, date, snap, t}
    deleted: {},         // id -> czas usuniecia (zeby usuniecie dotarlo tez do chmury)
    showClosed: false,
    map: null,
    layer: null,
    openId: null
  };

  // ------------------------------------------------------------ narzedzia
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function norm(s) {
    return String(s || "").toLowerCase().replace(/ł/g, "l")
      .normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.add("hidden"); }, 2600);
  }
  function lsGet(k, def) {
    try { var v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); }
    catch (e) { return def; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { toast("Nie udało się zapisać na telefonie"); return false; }
  }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function fmtDate(iso) {
    if (!iso) return "";
    var p = iso.slice(0, 10).split("-");
    return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : iso;
  }
  function stars(n) {
    var s = "";
    for (var i = 1; i <= 5; i++) s += i <= n ? "★" : "☆";
    return s;
  }
  function plural(n, one, few, many) {
    if (n === 1) return one;
    var d = n % 10, h = n % 100;
    return (d >= 2 && d <= 4 && (h < 12 || h > 14)) ? few : many;
  }
  function googleLink(r) {
    if (r.googleUrl) return r.googleUrl;
    var q = encodeURIComponent((r.name || "") + " " + (r.town || ""));
    return "https://www.google.com/maps/search/?api=1&query=" + q;
  }
  function routeLink(r) {
    var u = "https://www.google.com/maps/dir/?api=1&destination=" + r.lat + "," + r.lng;
    if (r.placeId) u += "&destination_place_id=" + encodeURIComponent(r.placeId);
    return u;
  }

  // ------------------------------------------------------------ oprawa
  function isHoliday() {
    if (CFG.holiday === true || CFG.holiday === false) return CFG.holiday;
    var d = new Date(), m = d.getMonth(), day = d.getDate();
    return (m === 11) || (m === 0 && day <= 6);   // 1 grudnia - 6 stycznia
  }

  function letItSnow() {
    var box = $("snow");
    if (!box || box.childElementCount) return;
    if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (var i = 0; i < 46; i++) {
      var f = document.createElement("i");
      var size = 2 + Math.random() * 5;
      f.style.cssText = "left:" + (Math.random() * 100) + "%;width:" + size + "px;height:" + size + "px;" +
        "opacity:" + (0.35 + Math.random() * 0.55).toFixed(2) + ";" +
        "animation-duration:" + (7 + Math.random() * 9).toFixed(1) + "s;" +
        "animation-delay:-" + (Math.random() * 16).toFixed(1) + "s;" +
        "--drift:" + Math.round(Math.random() * 80 - 40) + "px";
      box.appendChild(f);
    }
  }

  // wybuch gwiazdek (i choinek w swieta) po zapisaniu oceny
  function celebrate(n) {
    var box = $("burst");
    if (!box) return;
    var set = isHoliday() ? ["⭐", "✨", "❤️", "🎄", "⭐"] : ["⭐", "✨", "❤️", "⭐"];
    box.innerHTML = "";
    var count = 8 + n * 3;
    for (var i = 0; i < count; i++) {
      var s = document.createElement("span");
      var ang = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      var dist = 90 + Math.random() * 130;
      s.textContent = set[i % set.length];
      s.style.setProperty("--x", Math.round(Math.cos(ang) * dist) + "px");
      s.style.setProperty("--y", Math.round(Math.sin(ang) * dist) + "px");
      s.style.setProperty("--r", Math.round(Math.random() * 120 - 60) + "deg");
      s.style.animationDelay = (Math.random() * 0.12).toFixed(2) + "s";
      box.appendChild(s);
    }
    clearTimeout(celebrate._t);
    celebrate._t = setTimeout(function () { box.innerHTML = ""; }, 1500);
  }

  // ------------------------------------------------------------ logowanie
  function isAuthed() {
    var h = lsGet(LS_AUTH, null);
    if (!h) return false;
    return Object.keys(CFG.users).some(function (u) { return CFG.users[u] === h; });
  }

  function showLogin() {
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    if (CFG.dedication) {
      $("dedication").textContent = CFG.dedication;
      $("dedication").classList.remove("hidden");
    }
    if (isHoliday()) {
      $("holidayWish").textContent = CFG.holidayWish || "Wesołych Świąt!";
      $("holidayWish").classList.remove("hidden");
      letItSnow();
    }
    $("loginForm").onsubmit = function (e) {
      e.preventDefault();
      var user = $("loginUser").value.trim().toLowerCase();
      var pass = $("loginPass").value;
      var btn = $("loginForm").querySelector("button[type=submit]");
      btn.disabled = true;
      btn.textContent = "Sprawdzam...";
      $("loginError").classList.add("hidden");
      LIB.deriveSecrets(user, pass).then(function (sec) {
        if (!(CFG.users[user] && CFG.users[user] === sec.auth)) throw new Error("zle haslo");
        lsSet(LS_AUTH, sec.auth);
        var sync = CFG.sync || {};
        if (!sync.repo || !sync.data) return;
        // klucz do chmury jest w config.js zaszyfrowany haslem, odszyfrowujemy go tylko tu
        return LIB.decryptToken(sec.keyBytes, sync).then(function (token) {
          lsSet(LS_TOKEN, token);
        }, function () { console.warn("Nie udalo sie odszyfrowac klucza do chmury"); });
      }).then(function () {
        $("login").classList.add("hidden");
        $("snow").innerHTML = "";
        startApp(true);
      }, function () {
        $("loginError").classList.remove("hidden");
      }).then(function () {
        btn.disabled = false;
        btn.textContent = "Wejdź";
      });
    };
  }

  // ------------------------------------------------------------ dane
  function loadData() {
    // zawsze najswiezsza lista, bez cache przegladarki
    return fetch("data/restaurants.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
  }

  function indexData() {
    state.byId = {};
    (state.data.restaurants || []).forEach(function (r) {
      if (typeof r.lat === "number" && typeof r.lng === "number" && (r.lat || r.lng)) {
        state.byId[r.id] = r;
      }
    });
    // odwiedzone, ktorych nie ma w danych: wlasne (dodane plusem) albo juz zniknely z listy
    Object.keys(state.visits).forEach(function (id) {
      if (!state.byId[id]) {
        var s = state.visits[id].snap;
        if (s && s.custom && typeof s.lat === "number") {
          state.byId[id] = {
            id: id, name: s.name, town: s.town || "", lat: s.lat, lng: s.lng,
            address: s.address || "", status: "OPEN", custom: true
          };
        } else if (s && typeof s.lat === "number") {
          state.byId[id] = {
            id: id, name: s.name, oldName: s.oldName, town: s.town,
            lat: s.lat, lng: s.lng, address: s.address || "",
            googleUrl: s.googleUrl || "", placeId: s.placeId || "",
            status: "CLOSED", gone: true
          };
        }
      }
    });
  }

  function isClosed(r) { return r.status === "CLOSED" || r.status === "UNKNOWN"; }

  // ------------------------------------------------------------ mapa
  function initMap() {
    state.map = L.map("map", { zoomControl: false, preferCanvas: false, zoomSnap: 0.25 })
      .fitBounds([[49.0, 14.1], [54.85, 24.15]]);
    L.control.zoom({ position: "bottomleft" }).addTo(state.map);
    // CARTO od 2026 wymaga klucza (kafelki ze znakiem "API KEY REQUIRED"),
    // standardowe kafelki OSM sa darmowe przy malym ruchu i poprawnej atrybucji.
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(state.map);
    state.layer = L.layerGroup().addTo(state.map);
    state.map.on("click", function (e) {
      if (state.picking) { placeDraft(e.latlng); return; }
      closeCard(); closeMenu();
    });
  }

  function markerKind(r) {
    var visited = !!state.visits[r.id];
    if (visited) return isClosed(r) ? "visited x" : (r.custom ? "visited own" : "visited");
    if (isClosed(r)) return state.showClosed ? "closed" : null;
    return "open";
  }

  function makeIcon(kind, star) {
    return L.divIcon({
      className: "",
      html: '<span class="dot ' + kind + '"></span>' + (star ? '<span class="dot-star" aria-hidden="true">★</span>' : ""),
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    });
  }

  function renderMarkers() {
    state.layer.clearLayers();
    state.markers = {};
    Object.keys(state.byId).forEach(function (id) {
      var r = state.byId[id];
      var kind = markerKind(r);
      if (!kind) return;
      var m = L.marker([r.lat, r.lng], {
        icon: makeIcon(kind, r.renamed && !isClosed(r)),
        title: r.name + " (" + r.town + ")",
        zIndexOffset: kind.indexOf("visited") === 0 ? 500 : 0,
        keyboard: true
      });
      m.on("click", function (e) {
        L.DomEvent.stopPropagation(e);
        openCard(id);
      });
      m.addTo(state.layer);
      state.markers[id] = m;
    });
  }

  function refreshMarker(id) {
    var r = state.byId[id];
    var kind = markerKind(r);
    var m = state.markers[id];
    if (m && kind) { m.setIcon(makeIcon(kind)); return; }
    renderMarkers();
  }

  // ------------------------------------------------------------ panel boczny
  function renderSide() {
    // postep liczymy tylko dla restauracji z programu, wlasne pokazujemy osobno
    var all = Object.keys(state.byId).map(function (k) { return state.byId[k]; });
    var openCount = all.filter(function (r) { return !isClosed(r) && !r.custom; }).length;
    var visitedIds = Object.keys(state.visits).filter(function (id) { return state.byId[id]; });
    var visitedOpen = visitedIds.filter(function (id) {
      var r = state.byId[id];
      return !isClosed(r) && !r.custom;
    }).length;
    var ownCount = visitedIds.filter(function (id) { return state.byId[id].custom; }).length;

    var pct = openCount ? Math.round(100 * visitedOpen / openCount) : 0;
    var closedVisited = visitedIds.length - visitedOpen - ownCount;
    var towns = {};
    visitedIds.forEach(function (id) { towns[state.byId[id].town] = 1; });
    var nTowns = Object.keys(towns).length;
    $("stats").innerHTML =
      '<div class="progress">' +
      '<div class="progress-top"><div class="progress-num">' + visitedOpen + ' <small>z ' + openCount + '</small></div>' +
      '<span class="progress-pct">' + pct + '%</span></div>' +
      '<div class="progress-label">działających restauracji już odwiedzonych</div>' +
      '<div class="progress-bar"><i style="width:' + pct + '%"></i></div>' +
      (visitedIds.length ? '<div class="progress-extra">' +
        nTowns + " " + plural(nTowns, "miejscowość", "miejscowości", "miejscowości") +
        (closedVisited ? " · " + closedVisited + " " + plural(closedVisited, "już zamknięta", "już zamknięte", "już zamkniętych") : "") +
        (ownCount ? " · " + ownCount + " " + plural(ownCount, "własna", "własne", "własnych") : "") +
        '</div>' : "") +
      '</div>';

    $("sideHandleText").textContent = "Odwiedzone (" + visitedIds.length + ")";

    visitedIds.sort(function (a, b) {
      return (state.visits[b].date || "").localeCompare(state.visits[a].date || "");
    });

    var ul = $("visitedList");
    if (!visitedIds.length) {
      ul.innerHTML = '<li class="empty"><b>🍽️</b>Jeszcze pusto. Kliknij kropkę na mapie i oceń restaurację, w której byłaś.</li>';
      return;
    }
    ul.innerHTML = visitedIds.map(function (id) {
      var r = state.byId[id], v = state.visits[id];
      return '<li data-id="' + esc(id) + '" class="' + (isClosed(r) ? "is-closed" : "") + '">' +
        '<div class="vl-top"><span class="vl-name">' + esc(r.name) + '</span>' +
        '<span class="vl-stars">' + stars(v.rating) + '</span></div>' +
        '<div class="vl-sub">' + esc(r.town) + (v.date ? " · " + fmtDate(v.date) : "") +
        (isClosed(r) ? ' · <span class="tag-closed">zamknięta</span>' : "") + '</div>' +
        (v.note ? '<div class="vl-note">' + esc(v.note) + '</div>' : "") +
        '</li>';
    }).join("");
  }

  function focusOn(id) {
    var r = state.byId[id];
    if (!r) return;
    if (!state.markers[id] && isClosed(r)) {
      // zamknieta i ukryta: pokaz mimo wszystko
      state.showClosed = true;
      $("chkClosed").checked = true;
      renderMarkers();
    }
    state.map.flyTo([r.lat, r.lng], Math.max(state.map.getZoom(), 14), { duration: 0.8 });
    document.body.classList.remove("side-open");
    openCard(id);
  }

  // ------------------------------------------------------------ wyszukiwarka
  function initSearch() {
    var input = $("search"), list = $("searchResults");
    input.addEventListener("input", function () {
      var q = norm(input.value.trim());
      if (q.length < 2) { list.classList.add("hidden"); return; }
      var hits = Object.keys(state.byId).map(function (k) { return state.byId[k]; })
        .filter(function (r) {
          if (isClosed(r) && !state.visits[r.id] && !state.showClosed) return false;
          return norm(r.name + " " + (r.oldName || "") + " " + r.town).indexOf(q) !== -1;
        })
        .slice(0, 30);
      list.innerHTML = hits.length ? hits.map(function (r) {
        return '<li data-id="' + esc(r.id) + '"><b>' + esc(r.name) + '</b><span>' + esc(r.town) + '</span></li>';
      }).join("") : '<li class="empty">Nic nie znaleziono</li>';
      list.classList.remove("hidden");
    });
    list.addEventListener("click", function (e) {
      var li = e.target.closest("li[data-id]");
      if (!li) return;
      list.classList.add("hidden");
      input.value = "";
      input.blur();
      focusOn(li.getAttribute("data-id"));
    });
  }

  // ------------------------------------------------------------ wizytowka
  function closeCard() {
    state.openId = null;
    if (state.draft) {  // niezapisana wlasna restauracja: usun pinezke
      state.map.removeLayer(state.draft.pin);
      state.draft = null;
    }
    $("card").innerHTML = "";  // zeby gwiazdki i notatka nie przeszly do nastepnej restauracji
    $("card").classList.add("hidden");
    document.body.classList.remove("card-open");
  }

  function openCard(id) {
    var r = state.byId[id];
    if (!r) return;
    state.openId = id;
    closeMenu();
    renderCard(r, CFG.googleKey ? null : fileDetails(r), !!CFG.googleKey);
    $("card").classList.remove("hidden");
    document.body.classList.add("card-open");
    loadDetails(r).then(function (d) {
      if (state.openId !== id) return;
      if (d && d.businessStatus === "CLOSED_PERMANENTLY" && r.status !== "CLOSED") {
        r.status = "CLOSED";
        refreshMarker(id);
        renderSide();
      }
      renderCard(r, d, false);
    });
  }

  // Dzienny bezpiecznik zapytan do Google z tej przegladarki. Prawdziwy limit (na klucz)
  // ustawia sie w Google Cloud, ten tylko pilnuje, zeby strona sama nie nabila rachunku.
  // 30 wizytowek i 30 zdjec dziennie miesci sie w darmowym limicie (1000 / miesiac).
  var LS_QUOTA = "kr_quota";
  function quota() {
    var today = new Date().toISOString().slice(0, 10);
    var q = null;
    try { q = JSON.parse(localStorage.getItem(LS_QUOTA)); } catch (e) { /* zle dane */ }
    if (!q || q.day !== today) q = { day: today, cards: 0, photos: [] };
    return q;
  }
  function saveQuota(q) {
    try { localStorage.setItem(LS_QUOTA, JSON.stringify(q)); } catch (e) { /* pelny */ }
  }

  // Godziny z pliku (skrypt pobiera je z Google co 2 tygodnie), liczenie w lib.js.
  function fileDetails(r) {
    if (!r.hours && !r.rating && !r.phone) return null;
    var oh = LIB.openState(r.periods, new Date()) || {};
    oh.weekdayDescriptions = r.hours || [];
    return {
      fromFile: true,
      businessStatus: r.status === "TEMP_CLOSED" ? "CLOSED_TEMPORARILY" : "OPERATIONAL",
      regularOpeningHours: (r.hours && r.hours.length) ? oh : null,
      rating: r.rating, userRatingCount: r.ratings,
      nationalPhoneNumber: r.phone, websiteUri: r.web,
      googleMapsUri: r.googleUrl, formattedAddress: r.address, infoDate: r.infoDate
    };
  }

  function loadDetails(r) {
    if (!CFG.googleKey || !r.placeId) return Promise.resolve(fileDetails(r));
    var key = SS_DETAILS + r.placeId;
    try {
      var cached = sessionStorage.getItem(key);
      if (cached) return Promise.resolve(JSON.parse(cached));
    } catch (e) { /* brak sessionStorage */ }
    var q = quota();
    if (q.cards >= (CFG.dailyCards || 30)) return Promise.resolve(null);
    q.cards += 1;
    saveQuota(q);
    var fields = [
      "displayName", "formattedAddress", "businessStatus", "currentOpeningHours",
      "regularOpeningHours", "rating", "userRatingCount", "photos", "googleMapsUri",
      "websiteUri", "nationalPhoneNumber", "priceLevel"
    ].join(",");
    return fetch("https://places.googleapis.com/v1/places/" + encodeURIComponent(r.placeId) + "?languageCode=pl", {
      headers: { "X-Goog-Api-Key": CFG.googleKey, "X-Goog-FieldMask": fields }
    }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (d) {
      try { sessionStorage.setItem(key, JSON.stringify(d)); } catch (e) { /* pelny */ }
      return d;
    }).catch(function () { return null; });
  }

  function hhmm(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    var now = new Date();
    var t = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    if (d.toDateString() === now.toDateString()) return t;
    var days = ["w niedzielę", "w poniedziałek", "we wtorek", "w środę", "w czwartek", "w piątek", "w sobotę"];
    var tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return "jutro o " + t;
    return days[d.getDay()] + " o " + t;
  }

  function hoursBlock(d) {
    if (!d) return "";
    if (d.businessStatus === "CLOSED_PERMANENTLY") {
      return '<div class="open-state closed">Zamknięta na stałe</div>';
    }
    if (d.businessStatus === "CLOSED_TEMPORARILY") {
      return '<div class="open-state closed">Chwilowo zamknięta</div>';
    }
    var oh = d.currentOpeningHours || d.regularOpeningHours;
    if (!oh) return '<div class="open-state unknown">Brak godzin otwarcia w Google</div>';
    var html = "";
    if (typeof oh.openNow === "boolean") {
      if (oh.openNow) {
        html += '<div class="open-state open">Otwarte teraz' +
          (oh.nextCloseTime ? ' · zamyka ' + (hhmm(oh.nextCloseTime).indexOf(":") === 2 ? "o " : "") + hhmm(oh.nextCloseTime) : "") + '</div>';
      } else {
        html += '<div class="open-state closed">Zamknięte teraz' +
          (oh.nextOpenTime ? ' · otwiera ' + (hhmm(oh.nextOpenTime).indexOf(":") === 2 ? "o " : "") + hhmm(oh.nextOpenTime) : "") + '</div>';
      }
    }
    var wd = oh.weekdayDescriptions || [];
    if (wd.length === 7) {
      var idx = (new Date().getDay() + 6) % 7; // Google: od poniedzialku
      html += '<details class="hours"><summary>Dziś: ' + esc(wd[idx].replace(/^[^:]+:\s*/, "")) + '</summary><ul>' +
        wd.map(function (line, i) {
          return '<li' + (i === idx ? ' class="today"' : "") + '>' + esc(line) + '</li>';
        }).join("") + '</ul></details>';
    }
    if (d.fromFile && d.infoDate) {
      html += '<div class="muted small">godziny z Google, sprawdzone ' + esc(fmtDate(d.infoDate)) + '</div>';
    }
    return html;
  }

  function photosBlock(d) {
    if (!d || !d.photos || !d.photos.length || !CFG.googleKey) return "";
    var n = Math.max(1, Math.min(CFG.photos || 1, d.photos.length));
    var q = quota(), limit = CFG.dailyPhotos || 30, changed = false;
    var shown = d.photos.slice(0, n).filter(function (p) {
      if (q.photos.indexOf(p.name) >= 0) return true;  // juz pobrane dzis, przegladarka ma je w cache
      if (q.photos.length >= limit) return false;
      q.photos.push(p.name);
      changed = true;
      return true;
    });
    if (changed) saveQuota(q);
    if (!shown.length) return "";
    return '<div class="photos">' + shown.map(function (p) {
      var src = "https://places.googleapis.com/v1/" + p.name + "/media?maxWidthPx=800&key=" + encodeURIComponent(CFG.googleKey);
      var author = (p.authorAttributions && p.authorAttributions[0]) || null;
      return '<figure><img loading="lazy" src="' + esc(src) + '" alt="">' +
        (author ? '<figcaption>fot. ' + esc(author.displayName) + '</figcaption>' : "") + '</figure>';
    }).join("") + '</div>';
  }

  function renderCard(r, d, loading) {
    var v = state.visits[r.id];
    var gUrl = (d && d.googleMapsUri) || googleLink(r);
    var statusLine;
    if (r.custom) statusLine = '<span class="pill ok">Dodana przez Ciebie</span>';
    else if (r.gone) statusLine = '<span class="pill closed">Nie ma jej już na liście</span>';
    else if (r.status === "CLOSED") statusLine = '<span class="pill closed">Zamknięta na stałe</span>';
    else if (r.status === "UNKNOWN") statusLine = '<span class="pill closed">Brak w Google, pewnie zamknięta</span>';
    else if (r.status === "TEMP_CLOSED") statusLine = '<span class="pill warn">Chwilowo zamknięta</span>';
    else statusLine = '<span class="pill ok">Działa</span>';

    var rating = "";
    if (d && d.rating) {
      rating = '<a class="g-rating" href="' + esc(gUrl) + '" target="_blank" rel="noopener">' +
        '<b>' + String(d.rating).replace(".", ",") + '</b> <span class="g-stars">' + stars(Math.round(d.rating)) + '</span> ' +
        '<span class="muted">(' + (d.userRatingCount || 0) + ' opinii w Google)</span></a>';
    }

    var ep = [];
    if (r.season) ep.push("sezon " + r.season);
    if (r.episode) ep.push("odcinek " + r.episode);
    if (r.airdate) ep.push(/^\d{4}-\d{2}-\d{2}/.test(r.airdate) ? fmtDate(r.airdate) : r.airdate);

    var html = r.draft ? (
      '<div class="card-close-wrap"><button class="card-close" aria-label="Zamknij">×</button></div>' +
      '<div class="card-body">' +
      '<h3>Nowa restauracja</h3>' +
      '<div class="muted small">Pinezkę na mapie możesz przesunąć palcem, jeśli trzeba.</div>' +
      visitBlock(r, null) +
      '</div>'
    ) :
      '<div class="card-close-wrap"><button class="card-close" aria-label="Zamknij">×</button></div>' +
      photosBlock(d) +
      '<div class="card-body">' +
      '<h3>' + esc(r.name) + '</h3>' +
      (r.oldName && r.oldName !== r.name ? '<div class="muted card-sub">przed rewolucją: ' + esc(r.oldName) + '</div>' : "") +
      '<div class="card-status">' + statusLine + (loading && CFG.googleKey && r.placeId ? ' <span class="muted small">sprawdzam w Google...</span>' : "") + '</div>' +
      (r.renamed && !isClosed(r) ? '<div class="renamed-note"><b>★ Prawdopodobnie porzucona rewolucja</b>' +
        'Lokal działa dziś pod inną nazwą' + (r.googleName ? ': „' + esc(r.googleName) + '”' : "") +
        '. Może wrócili do starego szyldu albo zmienił się właściciel. Wymaga sprawdzenia.</div>' : "") +
      hoursBlock(d) +
      rating +
      '<div class="info-rows">' +
      '<div>📍 ' + esc((d && d.formattedAddress) || r.address || r.town) + '</div>' +
      (d && d.nationalPhoneNumber ? '<div>📞 <a href="tel:' + esc(d.nationalPhoneNumber.replace(/\s/g, "")) + '">' + esc(d.nationalPhoneNumber) + '</a></div>' : "") +
      (d && d.websiteUri ? '<div>🌐 <a href="' + esc(d.websiteUri) + '" target="_blank" rel="noopener">strona restauracji</a></div>' : "") +
            '</div>' +
      (ep.length ? '<div class="tv">📺 Kuchenne Rewolucje: ' + esc(ep.join(", ")) + '</div>' : "") +
      '<div class="card-actions">' +
      '<a class="btn primary" href="' + esc(gUrl) + '" target="_blank" rel="noopener">⭐ Opinie w Google</a>' +
      '<a class="btn" href="' + esc(routeLink(r)) + '" target="_blank" rel="noopener">Prowadź</a>' +
      '</div>' +
      visitBlock(r, v) +
      '</div>';

    var card = $("card");
    // zachowaj to, co mama juz zaczela wpisywac (wizytowka odswieza sie po danych z Google)
    var keep = null;
    if (!loading && $("visitForm") && card.getAttribute("data-id") === r.id) {
      keep = {
        stars: $("starInput").getAttribute("data-value"),
        date: $("visitDate").value,
        note: $("visitNote").value,
        scroll: card.scrollTop
      };
    }
    card.innerHTML = html;
    card.setAttribute("data-id", r.id);
    card.scrollTop = 0;
    card.querySelector(".card-close").onclick = closeCard;
    bindVisitForm(r);
    if (keep) {
      var box = $("starInput"), sv = +keep.stars;
      box.setAttribute("data-value", sv);
      Array.prototype.forEach.call(box.children, function (c, i) { c.classList.toggle("on", i < sv); });
      $("visitDate").value = keep.date;
      $("visitNote").value = keep.note;
      card.scrollTop = keep.scroll;
    }
  }

  // ------------------------------------------------------------ ocena
  function visitBlock(r, v) {
    var rating = v ? v.rating : 0;
    var own = r.custom ?
      '<label class="small">Nazwa restauracji<input id="visitName" maxlength="80" value="' + esc(r.name || "") + '"></label>' +
      '<label class="small">Miejscowość<input id="visitTown" maxlength="60" value="' + esc(r.town || "") + '"></label>' : "";
    return '<form class="visit" id="visitForm">' +
      own +
      '<h4>' + (v ? "Twoja ocena" : "Oceń restaurację") + '</h4>' +
      '<div class="star-input" id="starInput" data-value="' + rating + '">' +
      [1, 2, 3, 4, 5].map(function (i) {
        return '<button type="button" data-v="' + i + '" class="' + (i <= rating ? "on" : "") + '" aria-label="' + i + ' gwiazdek">★</button>';
      }).join("") +
      '</div>' +
      '<label class="small">Kiedy<input type="date" id="visitDate" value="' + esc((v && v.date) || todayStr()) + '"></label>' +
      '<label class="small">Notatka<textarea id="visitNote" rows="2" maxlength="500">' + esc((v && v.note) || "") + '</textarea></label>' +
      '<div class="visit-actions">' +
      '<button type="submit" class="btn primary">' + (v ? "Zapisz zmiany" : "Zapisz jako odwiedzoną") + '</button>' +
      (v ? '<button type="button" class="btn danger" id="btnUnvisit">Usuń z odwiedzonych</button>' : "") +
      '</div></form>';
  }

  function bindVisitForm(r) {
    var box = $("starInput");
    box.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-v]");
      if (!b) return;
      var val = +b.getAttribute("data-v");
      box.setAttribute("data-value", val);
      Array.prototype.forEach.call(box.children, function (c, i) { c.classList.toggle("on", i < val); });
    });
    $("visitForm").onsubmit = function (e) {
      e.preventDefault();
      var val = +box.getAttribute("data-value");
      if (r.custom) {
        var nm = $("visitName").value.trim();
        if (!nm) { toast("Wpisz nazwę restauracji"); $("visitName").focus(); return; }
        r.name = nm;
        r.town = $("visitTown").value.trim();
      }
      if (!val) { toast("Wybierz liczbę gwiazdek"); return; }
      if (r.draft) {  // nowa wlasna restauracja staje sie zwykla kropka na mapie
        delete r.draft;
        state.byId[r.id] = r;
      }
      var wasVisited = !!state.visits[r.id];
      state.visits[r.id] = {
        rating: val,
        date: $("visitDate").value || todayStr(),
        note: $("visitNote").value.trim(),
        snap: {
          name: r.name, oldName: r.oldName, town: r.town, lat: r.lat, lng: r.lng,
          address: r.address, googleUrl: r.googleUrl, placeId: r.placeId,
          custom: r.custom || undefined
        },
        t: Date.now()
      };
      delete state.deleted[r.id];
      var first = !wasVisited;
      if (saveLocal()) {
        toast(first ? "Dodane do odwiedzonych! " + stars(val) : "Zapisane! " + stars(val));
        if (first) celebrate(val);
      }
      refreshMarker(r.id);
      var mk = state.markers[r.id];
      var el = mk && mk.getElement && mk.getElement();
      if (el && el.firstChild) el.firstChild.classList.add("pop");
      renderSide();
      closeCard();
      scheduleSync();
    };
    var un = $("btnUnvisit");
    if (un) un.onclick = function () {
      if (!confirm("Usunąć ocenę tej restauracji?")) return;
      delete state.visits[r.id];
      state.deleted[r.id] = Date.now();
      saveLocal();
      scheduleSync();
      if (r.gone || r.custom) { delete state.byId[r.id]; renderMarkers(); }
      else refreshMarker(r.id);
      renderSide();
      closeCard();
    };
  }

  // ------------------------------------------------------------ wlasna restauracja (przycisk +)
  // Zapisuje sie jak zwykla ocena (id "w-...", snap.custom = true), wiec trafia do chmury
  // i do kopii zapasowej bez zadnych zmian w formacie danych.
  function startPicking() {
    closeCard(); closeMenu();
    document.body.classList.remove("side-open");
    state.picking = true;
    document.body.classList.add("picking");
    $("pickBar").classList.remove("hidden");
  }

  function stopPicking() {
    state.picking = false;
    document.body.classList.remove("picking");
    $("pickBar").classList.add("hidden");
  }

  function placeDraft(latlng) {
    stopPicking();
    closeCard();
    var r = {
      id: "w-" + Date.now().toString(36), name: "", town: "", address: "",
      lat: +latlng.lat.toFixed(6), lng: +latlng.lng.toFixed(6),
      status: "OPEN", custom: true, draft: true
    };
    var pin = L.marker(latlng, {
      draggable: true, zIndexOffset: 1000,
      icon: L.divIcon({ className: "", html: '<span class="draft-pin">📌</span>', iconSize: [34, 34], iconAnchor: [9, 32] })
    }).addTo(state.map);
    pin.on("dragend", function () {
      var p = pin.getLatLng();
      r.lat = +p.lat.toFixed(6); r.lng = +p.lng.toFixed(6);
    });
    state.draft = { r: r, pin: pin };
    if (state.map.getZoom() < 13) state.map.setView(latlng, 15);
    renderCard(r, null, false);
    $("card").classList.remove("hidden");
    document.body.classList.add("card-open");
    var nameInput = $("visitName");
    if (nameInput) nameInput.focus();
  }

  // ------------------------------------------------------------ menu
  function closeMenu() { $("menu").classList.add("hidden"); }

  function initMenu() {
    $("btnMenu").onclick = function (e) {
      e.stopPropagation();
      $("menu").classList.toggle("hidden");
    };
    $("chkClosed").checked = state.showClosed;
    $("chkClosed").onchange = function () {
      state.showClosed = this.checked;
      lsSet(LS_CLOSED, state.showClosed);
      renderMarkers();
    };
    $("btnLogout").onclick = function () {
      localStorage.removeItem(LS_AUTH);
      localStorage.removeItem(LS_TOKEN);
      location.reload();
    };
    $("btnExport").onclick = function () {
      var blob = new Blob([JSON.stringify({ app: "mapa-rewolucji", saved: new Date().toISOString(), visits: state.visits }, null, 1)], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "rewolucje-kopia-" + todayStr() + ".json";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      closeMenu();
    };
    $("btnImport").onclick = function () { $("fileImport").click(); };
    $("fileImport").onchange = function () {
      var f = this.files[0];
      if (!f) return;
      f.text().then(function (txt) {
        var obj = JSON.parse(txt);
        var v = obj.visits || obj;
        var n = 0;
        Object.keys(v).forEach(function (id) {
          if (v[id] && v[id].rating) {
            state.visits[id] = Object.assign({}, v[id], { t: Date.now() });
            delete state.deleted[id];
            n++;
          }
        });
        saveLocal();
        scheduleSync();
        indexData();
        renderMarkers();
        renderSide();
        toast("Wczytano " + n + " ocen");
      }).catch(function () { toast("To nie jest plik kopii"); });
      this.value = "";
      closeMenu();
    };
    $("btnAdd").onclick = function (e) {
      e.stopPropagation();
      if (state.picking) stopPicking(); else startPicking();
    };
    $("btnPickCancel").onclick = stopPicking;
    $("btnPickHere").onclick = function () {
      if (!navigator.geolocation) { toast("Ten telefon nie podaje lokalizacji"); return; }
      toast("Szukam, gdzie jesteś...");
      navigator.geolocation.getCurrentPosition(function (pos) {
        if (!state.picking) return;
        placeDraft(L.latLng(pos.coords.latitude, pos.coords.longitude));
      }, function () {
        toast("Nie mogę ustalić lokalizacji. Dotknij mapy w miejscu restauracji.");
      }, { enableHighAccuracy: true, timeout: 15000 });
    };
    $("btnLocate").onclick = function () {
      state.map.locate({ setView: true, maxZoom: 11 });
    };
    state.map.on("locationfound", function (e) {
      if (state._me) state.map.removeLayer(state._me);
      state._me = L.circleMarker(e.latlng, { radius: 8, color: "#fff", weight: 3, fillColor: "#3b82f6", fillOpacity: 1 }).addTo(state.map);
    });
    state.map.on("locationerror", function () { toast("Nie mogę ustalić lokalizacji"); });

    $("sideHandle").onclick = function () { document.body.classList.toggle("side-open"); };
    $("visitedList").addEventListener("click", function (e) {
      var li = e.target.closest("li[data-id]");
      if (li) focusOn(li.getAttribute("data-id"));
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeCard(); closeMenu(); stopPicking(); }
    });
  }

  function renderDataInfo() {
    var d = state.data;
    var txt = "Lista restauracji z dnia: " + (d.generated ? fmtDate(d.generated) : "?");
    if (d.demo) txt += " (DANE PRZYKŁADOWE)";
    $("dataInfo").textContent = txt;
  }

  // ------------------------------------------------------------ kopia w chmurze
  function saveLocal() {
    return lsSet(LS_VISITS, state.visits) && lsSet(LS_DELETED, state.deleted);
  }

  function cloud() {
    var sync = CFG.sync || {}, token = lsGet(LS_TOKEN, null);
    if (!sync.repo || !token) return null;
    return new LIB.Cloud({ repo: sync.repo, path: sync.path, token: token });
  }

  function setSyncInfo(txt) {
    var el = $("syncInfo");
    if (el) el.textContent = txt;
  }

  var syncTimer = null, syncing = false, syncAgain = false;
  function scheduleSync(delay) {
    if (!cloud()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(runSync, delay == null ? 800 : delay);
  }

  function runSync() {
    var c = cloud();
    if (!c) { setSyncInfo("Oceny zapisane tylko na tym urządzeniu"); return Promise.resolve(); }
    if (syncing) { syncAgain = true; return Promise.resolve(); }
    syncing = true;
    setSyncInfo("Kopia w chmurze: zapisuję...");
    return LIB.syncOnce(c, { visits: state.visits, deleted: state.deleted }).then(function (res) {
      // w trakcie mogla dojsc nowa ocena: laczymy jeszcze raz z tym, co jest teraz na telefonie
      var now = LIB.mergeVisits({ visits: state.visits, deleted: state.deleted }, res.doc);
      var changed = !LIB.sameDoc(now, { visits: state.visits, deleted: state.deleted });
      state.visits = now.visits;
      state.deleted = now.deleted;
      if (changed) {
        saveLocal();
        if (state.data) { indexData(); renderMarkers(); renderSide(); }
      }
      if (!LIB.sameDoc(now, res.doc)) syncAgain = true;
      var d = new Date();
      setSyncInfo("Kopia w chmurze: zapisana " + String(d.getHours()).padStart(2, "0") + ":" +
        String(d.getMinutes()).padStart(2, "0"));
    }, function (err) {
      console.warn("Synchronizacja:", err);
      if (err && (err.status === 401 || err.status === 403 || err.status === 404)) {
        setSyncInfo("Kopia w chmurze nie działa (klucz wygasł?). Oceny są bezpieczne na telefonie.");
        if (!runSync._warned) { runSync._warned = true; toast("Kopia w chmurze chwilowo nie działa, oceny są bezpieczne na telefonie"); }
      } else {
        setSyncInfo("Brak internetu, kopia w chmurze zapisze się później");
      }
    }).then(function () {
      syncing = false;
      if (syncAgain) { syncAgain = false; scheduleSync(300); }
    });
  }

  // ------------------------------------------------------------ start
  function startApp(justLoggedIn) {
    $("app").classList.remove("hidden");
    state.visits = lsGet(LS_VISITS, {}) || {};
    state.deleted = lsGet(LS_DELETED, {}) || {};
    state.showClosed = !!lsGet(LS_CLOSED, false);
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () {});
    }
    if (!state.map) {
      initMap(); initMenu(); initSearch();
      window.addEventListener("online", function () { scheduleSync(0); });
    }

    loadData().then(function (data) {
      state.data = data;
      indexData();
      renderMarkers();
      renderSide();
      renderDataInfo();
      runSync();
      if (data.demo && !justLoggedIn) toast("Dane przykładowe: uruchom skrypt, żeby wczytać prawdziwą listę");
    }).catch(function (err) {
      toast("Nie udało się wczytać listy restauracji");
      console.error(err);
      runSync();
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    if (isAuthed()) startApp(); else showLogin();
  });
})();
