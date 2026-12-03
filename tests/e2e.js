// Test calej strony w prawdziwej przegladarce (Edge), komputer i telefon.
// Pliki strony podaje Playwright prosto z dysku (bez serwera), GitHub jest udawany.
// Wymaga: npm i playwright-core   Uruchomienie:  node tests/e2e.js
"use strict";
const { chromium } = require("playwright-core");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const BASE = "http://localhost:8799/";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
let fails = 0;
const ok = (c, msg) => { console.log((c ? "OK   " : "FAIL ") + msg); if (!c) fails++; };

// config.js z wlaczona chmura i testowym haslem (prawdziwego nie trzymamy w repozytorium,
// mozna je podac: KR_HASLO=... node tests/e2e.js)
const HASLO = process.env.KR_HASLO || "haslo-testowe";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kr-e2e-"));
const cfgPath = path.join(tmp, "config.js");
fs.copyFileSync(path.join(ROOT, "config.js"), cfgPath);
execFileSync("python", [path.join(ROOT, "scripts", "konfiguruj.py"), "--config", cfgPath, "--login", "ania",
  "--haslo", HASLO, "--repo", "mama/dane", "--token", "TOKEN-TESTOWY"], { stdio: "ignore" });

// dwie dzialajace restauracje z godzinami, do klikania
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "restaurants.json"), "utf8"));
const withHours = data.restaurants.filter(r => r.status === "OPEN" && r.periods && r.periods.length && r.rating);
const A = withHours[0], B = withHours[1];

function fakeGitHub() {
  const gh = { file: null, sha: 0, puts: 0, badToken: 0 };
  gh.handle = async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET, PUT, OPTIONS" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.headers()["authorization"] !== "Bearer TOKEN-TESTOWY") { gh.badToken++; return route.fulfill({ status: 401, headers: cors, body: "{}" }); }
    if (req.method() === "GET") {
      if (!gh.file) return route.fulfill({ status: 404, headers: cors, body: "{}" });
      return route.fulfill({ status: 200, headers: cors, contentType: "application/json",
        body: JSON.stringify({ sha: "s" + gh.sha, content: Buffer.from(gh.file, "utf8").toString("base64") }) });
    }
    const body = JSON.parse(req.postData());
    if (gh.file && body.sha !== "s" + gh.sha) return route.fulfill({ status: 409, headers: cors, body: "{}" });
    gh.file = Buffer.from(body.content, "base64").toString("utf8");
    gh.sha++; gh.puts++;
    return route.fulfill({ status: 201, headers: cors, contentType: "application/json",
      body: JSON.stringify({ content: { sha: "s" + gh.sha } }) });
  };
  gh.doc = () => gh.file ? JSON.parse(gh.file) : { visits: {}, deleted: {} };
  return gh;
}

async function login(page, user, pass) {
  await page.fill("#loginUser", user);
  await page.fill("#loginPass", pass);
  await page.click("#loginForm button[type=submit]");
}

async function openBySearch(page, r, mobile) {
  if (mobile) {
    const open = await page.evaluate(() => document.body.classList.contains("side-open"));
    if (!open) await page.click("#sideHandle");
  }
  await page.fill("#search", r.name);
  await page.click(`#searchResults li[data-id="${r.id}"]`);
  await page.waitForSelector("#card:not(.hidden) #visitForm");
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 100)); }
  return false;
}

async function run(label, ctxOpts, mobile) {
  console.log("\n=== " + label + " ===");
  const browser = await chromium.launch({ channel: "msedge" });
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && !/tile|fonts|favicon|status of 404/i.test(m.text())) errors.push(m.text()); });
  page.on("dialog", d => d.accept());
  // 404 z GitHuba jest normalne, dopoki w chmurze nie ma jeszcze pliku z ocenami
  const notFound = [];
  page.on("response", r => { if (r.status() === 404) notFound.push(r.url()); });
  const gh = fakeGitHub();
  await page.route("https://api.github.com/**", gh.handle);
  await page.route(BASE + "**", route => {
    let p = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\//, "") || "index.html";
    const file = p === "config.js" ? cfgPath : path.join(ROOT, p);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || "application/octet-stream",
      body: fs.readFileSync(file) });
  });

  // ---- logowanie
  await page.goto(BASE);
  ok(await page.isVisible("#login"), "ekran logowania");
  ok(await page.locator(".login-sub").count() === 0, "brak napisu 'Restauracje po Kuchennych Rewolucjach...'");
  ok((await page.textContent("#dedication")) === "Wszystkiego najlepszego i wszystkiego smacznego", "nowa dedykacja");
  await login(page, "ania", "zle");
  ok(await waitFor(() => page.isVisible("#loginError")), "zle haslo odrzucone");
  await login(page, "mama", "rewolucja");
  ok(await waitFor(() => page.isVisible("#loginError")) && !(await page.isVisible("#app")), "stare konto mama/rewolucja nie dziala");
  await login(page, "Ania", HASLO);
  ok(await waitFor(() => page.isVisible("#app")), "logowanie Ania (wielka litera w loginie tez dziala)");
  await page.waitForSelector(".dot");
  ok(await page.locator(".dot.open").count() > 100, "kropki na mapie: " + await page.locator(".dot.open").count());

  // ---- panel
  ok(await page.locator("#sideGreeting").count() === 0, "brak powitania pod 'Mapa Rewolucji'");
  ok((await page.textContent(".side-head")).trim() === "Mapa Rewolucji", "naglowek panelu to tylko 'Mapa Rewolucji'");
  ok((await page.textContent("#side h2")) === "Odwiedzone", "naglowek listy 'Odwiedzone'");
  ok((await page.textContent("#sideHandleText")) === "Odwiedzone (0)", "uchwyt panelu 'Odwiedzone (0)'");
  ok(!(await page.content()).includes("odwiedziny"), "nigdzie slowa 'odwiedziny'");

  // ---- wizytowka i ocena
  await openBySearch(page, A, mobile);
  const card = await page.textContent("#card");
  ok(card.includes("Oceń restaurację"), "naglowek 'Oceń restaurację'");
  ok(await page.locator("#visitForm label", { hasText: /^Notatka$/ }).count() === 1, "etykieta 'Notatka'");
  ok(/Otwarte teraz|Zamknięte teraz/.test(card), "czy otwarte teraz (z godzin w pliku)");
  ok(card.includes("godziny z Google, sprawdzone"), "data sprawdzenia godzin");
  ok(card.includes(String(A.rating).replace(".", ",")), "ocena z Google " + A.rating);
  ok(await page.locator("#card .photos").count() === 0, "brak zdjec (strona bez klucza Google)");
  await page.click('#starInput button[data-v="4"]');
  await page.fill("#visitNote", "Pyszny żurek");
  await page.fill("#visitDate", "2026-11-20");
  await page.click("#visitForm button[type=submit]");
  ok(await waitFor(() => page.isHidden("#card")), "po zapisie wizytowka sie zamyka");
  ok(await page.locator(".dot.visited").count() === 1, "kropka zmienila kolor");
  ok((await page.textContent("#sideHandleText")) === "Odwiedzone (1)", "licznik 'Odwiedzone (1)'");
  ok(await waitFor(() => gh.doc().visits[A.id]), "ocena wyslana do chmury");
  const saved = gh.doc().visits[A.id] || {};
  ok(saved.rating === 4 && saved.note === "Pyszny żurek" && saved.date === "2026-11-20", "w chmurze: 4 gwiazdki, notatka, data");

  // ---- nastepna restauracja: czysty formularz
  await openBySearch(page, B, mobile);
  ok((await page.getAttribute("#starInput", "data-value")) === "0", "nastepna: gwiazdki wyczyszczone");
  ok((await page.inputValue("#visitNote")) === "", "nastepna: notatka pusta");
  const today = await page.evaluate(() => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); });
  ok((await page.inputValue("#visitDate")) === today, "nastepna: data dzisiejsza, nie poprzednia");
  await page.click("#starInput button[data-v=\"2\"]");
  await page.fill("#visitNote", "nie zapisuj");
  await page.click(".card-close");
  await openBySearch(page, B, mobile);
  ok((await page.inputValue("#visitNote")) === "" && (await page.getAttribute("#starInput", "data-value")) === "0",
    "zamkniecie bez zapisu tez czysci formularz");
  await page.click(".card-close");

  // ---- wyczyszczenie przegladarki: oceny wracaja z chmury
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload();
  ok(await page.isVisible("#login"), "po wyczyszczeniu: trzeba sie zalogowac");
  await login(page, "ania", HASLO);
  ok(await waitFor(() => page.locator(".dot.visited").count().then(n => n === 1), 8000), "po wyczyszczeniu: kropka odwiedzona wrocila");
  ok((await page.textContent("#visitedList")).includes("Pyszny żurek"), "po wyczyszczeniu: notatka wrocila");

  // ---- usuniecie dociera do chmury
  await openBySearch(page, A, mobile);
  ok((await page.inputValue("#visitNote")) === "Pyszny żurek", "odwiedzona pokazuje swoja ocene");
  await page.click("#btnUnvisit");
  ok(await waitFor(() => !gh.doc().visits[A.id] && gh.doc().deleted[A.id]), "usuniecie zapisane w chmurze");

  // ---- menu: status kopii
  if (mobile && await page.evaluate(() => document.body.classList.contains("side-open"))) await page.click("#sideHandle");
  await page.click("#btnMenu");
  ok(/Kopia w chmurze: zapisana/.test(await page.textContent("#syncInfo")), "w menu: 'Kopia w chmurze: zapisana'");
  ok(gh.badToken === 0, "zawsze wlasciwy token");

  ok(notFound.every(u => u.startsWith("https://api.github.com/repos/mama/dane/contents/oceny.json")),
    "jedyne 404 to brak pliku w chmurze przed pierwsza ocena" + (notFound.length ? " (" + notFound.length + "x)" : ""));
  ok(errors.length === 0, "brak bledow w konsoli" + (errors.length ? ": " + errors.join(" | ") : ""));
  await page.screenshot({ path: path.join(tmp, label + ".png") });
  await browser.close();
}

(async () => {
  console.log("Restauracje testowe:", A.name, "/", B.name);
  await run("komputer", { viewport: { width: 1366, height: 800 } }, false);
  await run("telefon", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, true);
  console.log("\nZrzuty ekranu:", tmp);
  console.log(fails ? `\n${fails} TESTOW NIE PRZESZLO` : "\nWSZYSTKO OK");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
