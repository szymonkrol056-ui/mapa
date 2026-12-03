// Testy lib.js (logika strony bez interfejsu).  Uruchomienie:  node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const LIB = require("../lib.js");

const ROOT = path.join(__dirname, "..");

// ---------------------------------------------------------------- godziny
// pon 12-22, pt 18 - sob 02, nd 10-16   (dzien 0 = niedziela)
const P = [[1, 12, 0, 1, 22, 0], [5, 18, 0, 6, 2, 0], [0, 10, 0, 0, 16, 0]];
const local = (s) => new Date(s);           // czas lokalny, jak na telefonie
const hm = (iso) => { const d = new Date(iso); return [d.getDay(), d.getHours(), d.getMinutes()]; };

test("otwarte w godzinach, podaje godzine zamkniecia", () => {
  const r = LIB.openState(P, local("2026-12-07T13:00:00"));   // poniedzialek 13:00
  assert.equal(r.openNow, true);
  assert.deepEqual(hm(r.nextCloseTime), [1, 22, 0]);
});

test("zamkniete, podaje najblizsze otwarcie (kilka dni dalej)", () => {
  const r = LIB.openState(P, local("2026-12-07T23:00:00"));   // pon 23:00
  assert.equal(r.openNow, false);
  assert.deepEqual(hm(r.nextOpenTime), [5, 18, 0]);
});

test("otwarte po polnocy (piatek 18 - sobota 2)", () => {
  const r = LIB.openState(P, local("2026-12-12T01:30:00"));   // sob 1:30
  assert.equal(r.openNow, true);
  assert.deepEqual(hm(r.nextCloseTime), [6, 2, 0]);
  assert.equal(LIB.openState(P, local("2026-12-12T02:00:00")).openNow, false, "o 2:00 juz zamkniete");
});

test("przejscie przez koniec tygodnia (sobota -> niedziela)", () => {
  const r = LIB.openState([[6, 20, 0, 0, 3, 0]], local("2026-12-13T01:00:00"));  // nd 1:00
  assert.equal(r.openNow, true);
  assert.deepEqual(hm(r.nextCloseTime), [0, 3, 0]);
  const r2 = LIB.openState(P, local("2026-12-13T17:00:00"));  // nd 17 -> pon 12
  assert.deepEqual(hm(r2.nextOpenTime), [1, 12, 0]);
});

test("calodobowo i brak godzin", () => {
  assert.deepEqual(LIB.openState([[0, 0, 0]], new Date()), { openNow: true });
  assert.equal(LIB.openState([], new Date()), null);
  assert.equal(LIB.openState(undefined, new Date()), null);
});

// ---------------------------------------------------------------- laczenie ocen
const v = (rating, t, note) => ({ rating, t, note: note || "", date: "2026-12-01" });

test("laczenie: oceny z obu stron sie sumuja", () => {
  const m = LIB.mergeVisits({ visits: { a: v(5, 10) }, deleted: {} },
                            { visits: { b: v(3, 20) }, deleted: {} });
  assert.deepEqual(Object.keys(m.visits).sort(), ["a", "b"]);
});

test("laczenie: nowsza zmiana wygrywa", () => {
  const m = LIB.mergeVisits({ visits: { a: v(2, 10, "stara") }, deleted: {} },
                            { visits: { a: v(5, 30, "nowa") }, deleted: {} });
  assert.equal(m.visits.a.note, "nowa");
});

test("laczenie: usuniecie na telefonie usuwa w chmurze, ale nowsza ocena je cofa", () => {
  const m = LIB.mergeVisits({ visits: {}, deleted: { a: 50 } },
                            { visits: { a: v(4, 10) }, deleted: {} });
  assert.equal(m.visits.a, undefined);
  assert.equal(m.deleted.a, 50);
  const m2 = LIB.mergeVisits({ visits: { a: v(4, 90) }, deleted: {} },
                             { visits: {}, deleted: { a: 50 } });
  assert.equal(m2.visits.a.rating, 4);
  assert.equal(m2.deleted.a, undefined);
});

test("laczenie: stare oceny bez czasu nie gina", () => {
  const m = LIB.mergeVisits({ visits: { a: { rating: 5 } }, deleted: {} }, LIB.emptyDoc());
  assert.equal(m.visits.a.rating, 5);
  const m2 = LIB.mergeVisits(LIB.emptyDoc(), { visits: { a: { rating: 3 } } });
  assert.equal(m2.visits.a.rating, 3);
});

test("polskie znaki przez base64 (zapis w GitHubie)", () => {
  const s = JSON.stringify({ note: "Żurek i pierogi, źle że daleko 🍽️" });
  assert.equal(LIB.b64ToUtf8(LIB.utf8ToB64(s)), s);
});

// ---------------------------------------------------------------- haslo i token
test("token zaszyfrowany w Pythonie odszyfrowuje sie w przegladarce", async () => {
  const py = `
import sys, json
sys.path.insert(0, r"${path.join(ROOT, "scripts")}")
import konfiguruj as k
auth, key = k.derive("Ania", "haslo-testowe", 1000)
iv, data = k.encrypt_token(key, "github_pat_ŻÓŁW_123")
print(json.dumps({"auth": auth, "iv": iv, "data": data}))`;
  const out = JSON.parse(execFileSync("python", ["-c", py], { encoding: "utf8" }));
  const sec = await LIB.deriveSecrets("ania", "haslo-testowe", 1000);
  assert.equal(sec.auth, out.auth, "ten sam skrot hasla w Pythonie i JS");
  assert.equal(await LIB.decryptToken(sec.keyBytes, out), "github_pat_ŻÓŁW_123");
  const bad = await LIB.deriveSecrets("ania", "zle haslo", 1000);
  await assert.rejects(LIB.decryptToken(bad.keyBytes, out), "zle haslo nie odszyfruje tokenu");
});

// hasla mamy nie ma w repozytorium (jest publiczne): KR_HASLO=... node --test tests/lib.test.js
const HASLO = process.env.KR_HASLO;
test("prawdziwe haslo pasuje do config.js", { skip: !HASLO && "ustaw KR_HASLO" }, async () => {
  const cfg = fs.readFileSync(path.join(ROOT, "config.js"), "utf8");
  const sec = await LIB.deriveSecrets(" Ania ", HASLO);
  assert.ok(cfg.includes(`"ania": "${sec.auth}"`));
  const wrong = await LIB.deriveSecrets("ania", HASLO.toUpperCase());
  assert.ok(!cfg.includes(wrong.auth), "haslo rozroznia wielkosc liter");
});

// ---------------------------------------------------------------- chmura (udawany GitHub)
function fakeGitHub(opts = {}) {
  const st = { file: null, sha: 0, puts: 0, conflictsLeft: opts.conflicts || 0, status: opts.status };
  const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
  st.fetch = async (url, init = {}) => {
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/mama\/dane\/contents\/oceny\.json/);
    assert.equal(init.headers.Authorization, "Bearer TOK");
    if (st.status) return json(st.status, {});
    if (!init.method || init.method === "GET") {
      if (!st.file) return json(404, {});
      return json(200, { content: LIB.utf8ToB64(st.file), sha: "s" + st.sha });
    }
    const body = JSON.parse(init.body);
    if (st.conflictsLeft > 0) {            // ktos zapisal w miedzyczasie
      st.conflictsLeft--;
      st.file = JSON.stringify({ visits: { z: v(1, 5) }, deleted: {} });
      st.sha++;
      return json(409, {});
    }
    if (st.file && body.sha !== "s" + st.sha) return json(409, {});
    st.file = LIB.b64ToUtf8(body.content);
    st.sha++;
    st.puts++;
    return json(201, { content: { sha: "s" + st.sha } });
  };
  st.cloud = new LIB.Cloud({ repo: "mama/dane", path: "oceny.json", token: "TOK", fetch: st.fetch });
  return st;
}

test("pierwszy zapis tworzy plik w chmurze", async () => {
  const gh = fakeGitHub();
  const res = await LIB.syncOnce(gh.cloud, { visits: { a: v(5, 1, "Pyszne") }, deleted: {} });
  assert.equal(res.uploaded, true);
  assert.equal(JSON.parse(gh.file).visits.a.note, "Pyszne");
});

test("po wyczyszczeniu przegladarki oceny wracaja z chmury", async () => {
  const gh = fakeGitHub();
  await LIB.syncOnce(gh.cloud, { visits: { a: v(5, 1), b: v(4, 2) }, deleted: {} });
  const res = await LIB.syncOnce(gh.cloud, LIB.emptyDoc());   // pusty telefon
  assert.deepEqual(Object.keys(res.doc.visits).sort(), ["a", "b"]);
  assert.equal(res.uploaded, false, "nic nie trzeba wysylac");
});

test("konflikt zapisu: pobiera jeszcze raz i laczy", async () => {
  const gh = fakeGitHub({ conflicts: 1 });
  const res = await LIB.syncOnce(gh.cloud, { visits: { a: v(5, 1) }, deleted: {} });
  assert.deepEqual(Object.keys(res.doc.visits).sort(), ["a", "z"]);
  assert.deepEqual(Object.keys(JSON.parse(gh.file).visits).sort(), ["a", "z"]);
});

test("wygasly token: blad 401 dociera do strony", async () => {
  const gh = fakeGitHub({ status: 401 });
  await assert.rejects(LIB.syncOnce(gh.cloud, LIB.emptyDoc()), (e) => e.status === 401);
});
