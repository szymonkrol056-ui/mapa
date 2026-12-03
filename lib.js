/* Mapa Rewolucji - logika bez interfejsu (testowana w tests/lib.test.js).
   - openState: czy lokal jest teraz otwarty, z godzin zapisanych przez skrypt
   - mergeVisits: laczenie ocen z telefonu i z chmury (wygrywa nowsza zmiana)
   - deriveSecrets / decryptToken: logowanie i odszyfrowanie klucza do chmury haslem
   - Cloud / syncOnce: zapis ocen w prywatnym repozytorium GitHuba */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------- godziny
  // periods: [dzien, godz, min, dzien_zamkn, godz, min], dzien 0 = niedziela (jak w Google).
  // Okres bez zamkniecia (3 liczby) = otwarte calodobowo.
  var WEEK = 7 * 1440;

  function openState(periods, now) {
    if (!periods || !periods.length) return null;
    var t = now.getDay() * 1440 + now.getHours() * 60 + now.getMinutes();
    var at = function (min) { return new Date(now.getTime() + min * 60000).toISOString(); };
    var nextOpen = null;
    for (var i = 0; i < periods.length; i++) {
      var p = periods[i];
      if (p.length < 6) return { openNow: true };
      var o = p[0] * 1440 + p[1] * 60 + p[2];
      var c = p[3] * 1440 + p[4] * 60 + p[5];
      if (c <= o) c += WEEK;
      if (t >= o && t < c) return { openNow: true, nextCloseTime: at(c - t) };
      if (t + WEEK >= o && t + WEEK < c) return { openNow: true, nextCloseTime: at(c - t - WEEK) };
      var wait = (o - t + WEEK) % WEEK;
      if (nextOpen === null || wait < nextOpen) nextOpen = wait;
    }
    return { openNow: false, nextOpenTime: nextOpen !== null ? at(nextOpen) : null };
  }

  // ---------------------------------------------------------------- oceny
  // doc = {visits: {id: {rating, date, note, snap, t}}, deleted: {id: t}}
  // t = czas ostatniej zmiany (ms). Dla kazdej restauracji wygrywa nowsza zmiana:
  // ocena albo usuniecie. Stare oceny bez t maja t = 0.
  function emptyDoc() { return { visits: {}, deleted: {} }; }

  function mergeVisits(a, b) {
    a = a || emptyDoc();
    b = b || emptyDoc();
    var out = emptyDoc();
    var ids = {};
    [a.visits, a.deleted, b.visits, b.deleted].forEach(function (m) {
      Object.keys(m || {}).forEach(function (id) { ids[id] = 1; });
    });
    Object.keys(ids).forEach(function (id) {
      var best = null, bestT = -1, isDel = false;
      // kolejnosc: ocena z a, ocena z b, usuniecie z a, usuniecie z b; remis wygrywa pierwszy
      var cands = [
        [a.visits && a.visits[id], false], [b.visits && b.visits[id], false],
        [a.deleted && a.deleted[id], true], [b.deleted && b.deleted[id], true]
      ];
      cands.forEach(function (c) {
        if (c[0] == null) return;
        var t = c[1] ? +c[0] : +(c[0].t || 0);
        if (t > bestT) { best = c[0]; bestT = t; isDel = c[1]; }
      });
      if (isDel) out.deleted[id] = bestT;
      else out.visits[id] = best;
    });
    return out;
  }

  function canon(x) {
    if (Array.isArray(x)) return "[" + x.map(canon).join(",") + "]";
    if (x && typeof x === "object") {
      return "{" + Object.keys(x).sort().map(function (k) {
        return JSON.stringify(k) + ":" + canon(x[k]);
      }).join(",") + "}";
    }
    return JSON.stringify(x === undefined ? null : x);
  }
  function sameDoc(a, b) { return canon(a) === canon(b); }

  // ---------------------------------------------------------------- base64 (UTF-8)
  function bytesToB64(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function b64ToBytes(b64) {
    var s = atob(String(b64).replace(/\s/g, ""));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function utf8ToB64(str) { return bytesToB64(new TextEncoder().encode(str)); }
  function b64ToUtf8(b64) { return new TextDecoder().decode(b64ToBytes(b64)); }
  function hex(bytes) {
    return Array.prototype.map.call(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }

  // ---------------------------------------------------------------- haslo
  // PBKDF2-SHA256, 600 000 powtorzen, sol "kr-v2:<login>", 64 bajty:
  // pierwsze 32 = skrot do sprawdzenia hasla (jest w config.js),
  // drugie 32 = klucz AES do odszyfrowania tokenu GitHuba (nigdzie nie zapisany).
  // Ta sama procedura jest w scripts/konfiguruj.py.
  var ITER = 600000;

  function deriveSecrets(login, password, iterations) {
    var subtle = root.crypto.subtle;
    var enc = new TextEncoder();
    return subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"])
      .then(function (base) {
        return subtle.deriveBits({
          name: "PBKDF2", hash: "SHA-256",
          salt: enc.encode("kr-v2:" + String(login).trim().toLowerCase()),
          iterations: iterations || ITER
        }, base, 512);
      })
      .then(function (bits) {
        var all = new Uint8Array(bits);
        return { auth: hex(all.slice(0, 32)), keyBytes: all.slice(32, 64) };
      });
  }

  function decryptToken(keyBytes, sync) {
    var subtle = root.crypto.subtle;
    return subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"])
      .then(function (key) {
        return subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(sync.iv) }, key, b64ToBytes(sync.data));
      })
      .then(function (plain) { return new TextDecoder().decode(plain); });
  }

  // ---------------------------------------------------------------- chmura (GitHub)
  function CloudError(status, msg) {
    var e = new Error(msg || ("GitHub " + status));
    e.status = status;
    return e;
  }

  function Cloud(opts) {
    this.repo = opts.repo;
    this.path = opts.path || "oceny.json";
    this.token = opts.token;
    this.fetch = opts.fetch || root.fetch.bind(root);
    this.url = "https://api.github.com/repos/" + this.repo + "/contents/" + encodeURIComponent(this.path);
  }
  Cloud.prototype.headers = function () {
    return {
      "Authorization": "Bearer " + this.token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
  };
  // -> {doc, sha}; brak pliku = pusty dokument
  Cloud.prototype.load = function () {
    return this.fetch(this.url + "?t=" + Date.now(), { headers: this.headers(), cache: "no-store" })
      .then(function (res) {
        if (res.status === 404) return { doc: emptyDoc(), sha: null };
        if (!res.ok) throw CloudError(res.status);
        return res.json().then(function (j) {
          var doc = JSON.parse(b64ToUtf8(j.content || "") || "{}");
          return { doc: { visits: doc.visits || {}, deleted: doc.deleted || {} }, sha: j.sha };
        });
      });
  };
  Cloud.prototype.save = function (doc, sha) {
    var body = {
      message: "Oceny z telefonu " + new Date().toISOString().slice(0, 16).replace("T", " "),
      content: utf8ToB64(JSON.stringify({ app: "mapa-rewolucji", saved: new Date().toISOString(),
        visits: doc.visits, deleted: doc.deleted }, null, 1))
    };
    if (sha) body.sha = sha;
    return this.fetch(this.url, {
      method: "PUT", headers: Object.assign({ "Content-Type": "application/json" }, this.headers()),
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) throw CloudError(res.status);
      return res.json().then(function (j) { return j.content && j.content.sha; });
    });
  };

  // Pobierz z chmury, polacz z lokalnymi, zapisz w chmurze jesli trzeba.
  // Konflikt (ktos zapisal w miedzyczasie: 409/422) -> pobierz jeszcze raz, max 3 proby.
  function syncOnce(cloud, local, attempt) {
    attempt = attempt || 1;
    return cloud.load().then(function (remote) {
      var merged = mergeVisits(local, remote.doc);
      if (sameDoc(merged, remote.doc)) return { doc: merged, uploaded: false };
      return cloud.save(merged, remote.sha).then(function () {
        return { doc: merged, uploaded: true };
      }, function (err) {
        if ((err.status === 409 || err.status === 422) && attempt < 3) {
          return syncOnce(cloud, merged, attempt + 1);
        }
        throw err;
      });
    });
  }

  var LIB = {
    openState: openState, mergeVisits: mergeVisits, sameDoc: sameDoc, emptyDoc: emptyDoc,
    utf8ToB64: utf8ToB64, b64ToUtf8: b64ToUtf8,
    deriveSecrets: deriveSecrets, decryptToken: decryptToken, ITER: ITER,
    Cloud: Cloud, syncOnce: syncOnce
  };
  root.KR_LIB = LIB;
  if (typeof module !== "undefined" && module.exports) module.exports = LIB;
})(typeof window !== "undefined" ? window : globalThis);
