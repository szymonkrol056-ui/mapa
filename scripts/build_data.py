#!/usr/bin/env python3
"""
Zbiera liste restauracji z Kuchennych Rewolucji i sprawdza, ktore nadal dzialaja.

Kroki:
 1. Pobiera tabele odcinkow z angielskiej Wikipedii (tam jest pelna lista,
    razem z nowymi nazwami nadanymi w trakcie rewolucji, w przypisach).
 2. Dokleja odcinki dopisane recznie w extra_episodes.csv (nowsze sezony).
 3. Dla kazdej restauracji pyta Google Places API (Text Search), dostaje:
    wspolrzedne, adres, link do wizytowki i businessStatus (dziala / zamknieta).
 4. Zapisuje ../data/restaurants.json, ktory czyta strona.

Przy kolejnych uruchomieniach restauracje, ktore juz maja place_id, sa sprawdzane
tanio i na swiezo przez Place Details (aktualny status), a Text Search idzie tylko
dla nowych odcinkow. Dzieki temu cotygodniowe odswiezanie miesci sie w darmowym limicie.

Uzycie:
    pip install requests beautifulsoup4
    export GOOGLE_MAPS_API_KEY=...        (Windows: set GOOGLE_MAPS_API_KEY=...)
    python build_data.py                  # pelny przebieg
    python build_data.py --dry-run        # tylko Wikipedia, bez Google, do podgladu
    python build_data.py --limit 10       # tylko 10 pierwszych, do testu klucza
    python build_data.py --research       # szukaj od nowa nawet tych, co maja place_id
"""

import argparse
import csv
import difflib
import json
import os
import re
import sys
import time
import unicodedata
import zlib
from datetime import date
from datetime import datetime, timezone
from pathlib import Path

try:
    import requests
    from bs4 import BeautifulSoup
except ImportError:
    sys.exit("Brakuje bibliotek. Zainstaluj: pip install requests beautifulsoup4")

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DATA_OUT = ROOT / "data" / "restaurants.json"
REPORT_OUT = HERE / "raport.txt"
CACHE_FILE = HERE / "cache" / "places_cache.json"
EXTRA_CSV = HERE / "extra_episodes.csv"
OVERRIDES_CSV = HERE / "overrides.csv"
RENAMES_CSV = HERE / "renames.csv"

WIKI_API = "https://pl.wikipedia.org/w/api.php"
WIKI_PAGE = "Lista_odcinków_programu_Kuchenne_rewolucje"
PLACES_URL = "https://places.googleapis.com/v1/places:searchText"
PLACES_DETAILS_URL = "https://places.googleapis.com/v1/places"
RICH_MASK = "regularOpeningHours,rating,userRatingCount,nationalPhoneNumber,websiteUri"
FIELD_MASK = ",".join([
    "places.id",
    "places.displayName",
    "places.formattedAddress",
    "places.location",
    "places.businessStatus",
    "places.googleMapsUri",
    "places.types",
])

# typy miejsc Google, ktore uznajemy za gastronomie
# (samo "food" za szerokie: lapie warzywniaki i sklepy ze slodyczami)
FOOD_TYPES = {
    "restaurant", "bar", "cafe", "cafeteria", "coffee_shop", "pub", "wine_bar",
    "bar_and_grill", "bakery", "diner", "deli", "meal_takeaway", "meal_delivery",
    "food_court", "sandwich_shop", "steak_house", "pizza_restaurant", "brewery",
    "tea_house", "night_club", "catering_service",
}
# hotel, sala, agroturystyka: czesto restauracja jest w hotelu, ale wymaga sprawdzenia
VENUE_TYPES = {
    "lodging", "hotel", "motel", "inn", "guest_house", "bed_and_breakfast", "resort_hotel",
    "farmstay", "hostel", "event_venue", "banquet_hall", "wedding_venue", "cottage",
}


def place_kind(place):
    types = set(place.get("types") or [])
    if types & FOOD_TYPES or any(t.endswith("_restaurant") for t in types):
        return "food"
    if types & VENUE_TYPES:
        return "venue"
    return None
UA = "KuchenneMapa/1.0 (prezent dla mamy; skrypt hobbystyczny)"

# Wikipedia EN uzywa czasem angielskich nazw miast
TOWN_FIX = {
    "warsaw": "Warszawa",
    "cracow": "Kraków",
    "krakow": "Kraków",
    "lodz": "Łódź",
    "breslau": "Wrocław",
    "wroclaw": "Wrocław",
    "danzig": "Gdańsk",
    "posen": "Poznań",
}

# slowa, ktore nic nie mowia przy porownywaniu nazw
GENERIC = {
    "restauracja", "restaurant", "bistro", "bar", "pizzeria", "karczma", "zajazd",
    "gospoda", "kawiarnia", "cafe", "pub", "dom", "przyjec", "hotel", "u", "pod",
    "na", "w", "i", "the", "z", "oberza", "jadlodajnia", "smazalnia", "trattoria",
}


# ---------------------------------------------------------------- pomocnicze

def strip_accents(s: str) -> str:
    s = s.replace("ł", "l").replace("Ł", "L")
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))


def norm(s: str) -> str:
    s = strip_accents(s or "").lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def core_name(s: str) -> str:
    words = [w for w in norm(s).split() if w not in GENERIC]
    return " ".join(words) or norm(s)


def clean_name(s: str) -> str:
    s = re.sub(r"\[.*?\]", "", s)                      # [1], [a]
    s = re.sub(r"\(\s*(?:eng?|english)\.?[^)]*\)", "", s, flags=re.I)  # (eng. ...), (en. ...)
    s = re.sub(r"\s+CLOSED\b.*$", "", s)               # dopiski typu "CLOSED WITH Hospital"
    s = s.replace(",,", '"').replace("’", "'")         # ,,Nazwa (udawany dolny cudzyslow)
    s = s.replace("„", '"').replace("”", '"').replace("“", '"')
    s = s.replace("«", '"').replace("»", '"')
    s = re.sub(r"\s+", " ", s).strip(" \"'.,;")
    # usun cudzyslowy wokol nazwy wlasnej: Bistro "Mateczka" -> Bistro Mateczka
    s = s.replace('"', "")
    return re.sub(r"\s+", " ", s).strip()


def fix_town(t: str) -> str:
    t = re.sub(r"\(.*?\)", "", t)
    t = clean_name(t).split(",")[0].strip()  # "Janki, Pruszków County" -> "Janki"
    return TOWN_FIX.get(norm(t), t)


PL_MONTHS = {m: i for i, m in enumerate(
    ["styc", "lute", "marc", "kwie", "maja", "czer", "lipc", "sier", "wrze", "pazd", "list", "grud"], 1)}


def iso_date(s: str) -> str:
    """'March 6, 2010' / '24 April 2025' -> '2010-03-06'. Nieznany format zostaje bez zmian."""
    s = re.sub(r"\(.*?\)", "", s or "").strip()
    m = re.match(r"^(\d{1,2})\s+(\w+)\s+(\d{4})$", s)
    if m and norm(m.group(2))[:4] in PL_MONTHS:  # "17 marca 2022"
        return f"{m.group(3)}-{PL_MONTHS[norm(m.group(2))[:4]]:02d}-{int(m.group(1)):02d}"
    for fmt in ("%B %d, %Y", "%d %B %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return s


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", norm(s)).strip("-")[:60]


RENAME_PATTERNS = [
    re.compile(r"[Rr]enamed\s+(?:to\s+|as\s+)?(.+?)\s*(?:\(eng|\(English|during|after|$)", re.S),
    re.compile(r"[Nn]ew name[:\s]+(.+?)\s*(?:\(eng|$)", re.S),
    re.compile(r"[Zz]mieniono nazw[eę] na\s+(.+?)\s*(?:\(|$)", re.S),
]


def extract_rename(note_text: str):
    t = " ".join(note_text.split())
    t = re.sub(r"^\^\s*", "", t)
    for pat in RENAME_PATTERNS:
        m = pat.search(t)
        if m:
            name = clean_name(m.group(1))
            if 1 < len(name) < 80:
                return name
    return None


# ---------------------------------------------------------------- Wikipedia

def fetch_wiki_html() -> str:
    r = requests.get(
        WIKI_API,
        params={"action": "parse", "page": WIKI_PAGE, "prop": "text",
                "format": "json", "formatversion": 2, "redirects": 1},
        headers={"User-Agent": UA}, timeout=60,
    )
    r.raise_for_status()
    return r.json()["parse"]["text"]


def cell_text(cell) -> str:
    c = BeautifulSoup(str(cell), "html.parser")
    for sup in c.find_all("sup"):
        sup.decompose()
    return c.get_text(" ", strip=True)


def table_grid(table):
    """Tabela HTML -> lista wierszy z rozwinietymi colspan/rowspan (lista komorek bs4)."""
    grid, pending = [], {}  # pending: kolumna -> [komorka, ile wierszy jeszcze]
    for tr in table.find_all("tr"):
        row, col = [], 0
        cells = tr.find_all(["th", "td"], recursive=False)
        it = iter(cells)
        while True:
            if col in pending:
                cell, left = pending[col]
                row.append(cell)
                if left <= 1:
                    del pending[col]
                else:
                    pending[col] = [cell, left - 1]
                col += 1
                continue
            cell = next(it, None)
            if cell is None:
                if any(c >= col for c in pending):
                    col += 1   # dziura przed komorka z rowspan na koncu wiersza
                    continue
                break
            span = int(cell.get("colspan", 1) or 1)
            rs = int(cell.get("rowspan", 1) or 1)
            for _ in range(span):
                row.append(cell)
                if rs > 1:
                    pending[col] = [cell, rs - 1]
                col += 1
        grid.append(row)
    return grid


def parse_wiki(html: str):
    """Czyta tabele odcinkow z polskiej (albo angielskiej) Wikipedii."""
    soup = BeautifulSoup(html, "html.parser")

    # przypisy: id -> tekst (angielska Wikipedia trzymala tam czasem nowe nazwy)
    notes = {}
    for li in soup.select("li[id^=cite_note]"):
        notes[li["id"]] = li.get_text(" ", strip=True)

    def find(headers, *keys):
        for k in keys:
            for i, h in enumerate(headers):
                if k in h:
                    return i
        return None

    episodes = []
    for table in soup.select("table.wikitable"):
        grid = table_grid(table)
        if not grid:
            continue
        headers = [norm(cell_text(h)) for h in grid[0]]
        i_rest = find(headers, "restauracja", "restaurant")
        i_loc = find(headers, "miasto", "miejscowosc", "location")
        if i_rest is None or i_loc is None:
            continue
        # data emisji w TVN, a jak jej nie ma, to pierwsza emisja / udostepnienie w Playerze
        i_date = find(headers, "emisji telewizyjnej", "pierwszej emisji", "airdate", "air date", "udostepnienia")
        i_res = find(headers, "wynik")

        # numer sezonu z najblizszego naglowka nad tabela ("Seria 12 (jesien 2015)")
        season = None
        prev = table.find_previous(["h2", "h3", "h4"])
        if prev:
            m = re.search(r"(\d+)", prev.get_text())
            if m:
                season = int(m.group(1))

        for cells in grid[1:]:
            if len(cells) <= max(i_rest, i_loc):
                continue
            first = cell_text(cells[0])
            if not re.match(r"^\d+$", first):
                continue
            rest_cell = cells[i_rest]
            raw_name = cell_text(rest_cell)
            town = fix_town(cell_text(cells[i_loc]))
            # zmiana nazwy w komorce jako "Stara / Nowa" (czasem kilka zmian: bierzemy ostatnia)
            new_name = None
            parts = [clean_name(p) for p in raw_name.split(" / ")]
            parts = [p for p in parts if p]
            old_name = parts[0] if parts else ""
            if len(parts) > 1:
                new_name = parts[-1]
            if not old_name or not town:
                continue

            for a in rest_cell.select("sup a[href^='#cite_note']"):
                nid = a["href"][1:]
                if nid in notes:
                    new_name = extract_rename(notes[nid]) or new_name

            airdate = iso_date(cell_text(cells[i_date])) if i_date is not None and i_date < len(cells) else ""
            result = cell_text(cells[i_res]) if i_res is not None and i_res < len(cells) else ""
            episodes.append({
                "id": f"ep-{int(first)}",
                "episode": int(first),
                "season": season,
                "oldName": old_name,
                "name": new_name or old_name,
                "town": town,
                "airdate": airdate,
                "result": result if not re.search(r"\d", result) else "",
            })

    # na wszelki wypadek usun duplikaty numerow
    seen, uniq = set(), []
    for e in episodes:
        if e["id"] not in seen:
            seen.add(e["id"])
            uniq.append(e)
    return uniq


def load_extra():
    out = []
    if not EXTRA_CSV.exists():
        return out
    with open(EXTRA_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(r for r in f if not r.lstrip().startswith("#")):
            old = clean_name(row.get("stara_nazwa", ""))
            new = clean_name(row.get("nowa_nazwa", "")) or old
            town = fix_town(row.get("miejscowosc", ""))
            if not (old or new) or not town:
                continue
            out.append({
                "id": "x-" + slug(f"{old or new}-{town}"),
                "episode": None,
                "season": int(row["sezon"]) if (row.get("sezon") or "").strip().isdigit() else None,
                "oldName": old or new,
                "name": new,
                "town": town,
                "airdate": (row.get("data_emisji") or "").strip(),
            })
    return out


def apply_renames(episodes):
    """renames.csv: nazwy po rewolucji spoza Wikipedii (id,nowa_nazwa,zrodlo)."""
    if not RENAMES_CSV.exists():
        return 0
    by_id = {e["id"]: e for e in episodes}
    n = 0
    with open(RENAMES_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(r for r in f if not r.lstrip().startswith("#")):
            e = by_id.get((row.get("id") or "").strip())
            new = clean_name(row.get("nowa_nazwa") or "")
            if e and new:
                e["name"] = new
                n += 1
    return n


def load_overrides():
    """overrides.csv: id,zapytanie,status,pomin,place_id
    zapytanie - wlasny tekst do wyszukania w Google (np. z adresem)
    status    - OPEN / CLOSED wymusza status, UNKNOWN odrzuca dopasowanie (zly lokal)
    place_id  - konkretne miejsce w Google, bez wyszukiwania
    pomin     - 1 = nie pokazuj w ogole
    """
    ov = {}
    if OVERRIDES_CSV.exists():
        with open(OVERRIDES_CSV, encoding="utf-8") as f:
            for row in csv.DictReader(r for r in f if not r.lstrip().startswith("#")):
                if row.get("id"):
                    ov[row["id"].strip()] = {k: (v or "").strip() for k, v in row.items()}
    return ov


# ---------------------------------------------------------------- Google

MAX_REQUESTS = int(os.environ.get("KR_MAX_REQUESTS", "1000"))


class Places:
    def __init__(self, key):
        self.key = key
        self.calls = 0
        self.detail_calls = 0
        self.requests = 0
        self.cache = {}
        if CACHE_FILE.exists():
            self.cache = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
        # stary format (sama lista): liczymy waznosc od dzis
        for q, v in list(self.cache.items()):
            if isinstance(v, list):
                self.cache[q] = {"t": date.today().isoformat(), "p": v}

    def save(self):
        CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        CACHE_FILE.write_text(json.dumps(self.cache, ensure_ascii=False, indent=1), encoding="utf-8")

    def _request(self, method, url, mask, body=None):
        for attempt in range(3):
            # Bezpiecznik: przebieg od zera to ok. 700 zapytan, tygodniowy ok. 250.
            # Wiecej oznacza blad (petla, zle dane), wiec przerywamy, zanim cokolwiek kosztuje.
            self.requests += 1
            if self.requests > MAX_REQUESTS:
                sys.exit(f"Przerwano: przekroczony limit {MAX_REQUESTS} zapytan do Google w jednym "
                         "przebiegu (zmienna KR_MAX_REQUESTS). Nic nie zapisano do restaurants.json.")
            r = requests.request(method, url, json=body, timeout=30, headers={
                "X-Goog-Api-Key": self.key,
                "X-Goog-FieldMask": mask,
                "Content-Type": "application/json",
            })
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 * (attempt + 1))
                continue
            return r
        return r

    def search(self, query, fresh=False):
        """Text Search, z cache (wynik wyszukiwania nazwy rzadko sie zmienia).
        Wpis jest wazny 60-89 dni (rozrzucone, zeby nie wygasaly naraz), potem szukamy znowu:
        restauracja, ktorej Google nie znal, mogla sie w miedzyczasie pojawic."""
        hit = self.cache.get(query)
        if hit is not None and not fresh and not cache_expired(query, hit.get("t", ""), date.today()):
            return hit["p"]
        body = {"textQuery": query, "languageCode": "pl", "regionCode": "PL", "pageSize": 5}
        r = self._request("POST", PLACES_URL, FIELD_MASK, body)
        self.calls += 1
        if r.status_code != 200:
            sys.exit(f"Blad Google Places ({r.status_code}): {r.text[:500]}")
        places = r.json().get("places", [])
        if places:  # pustych nie zapamietujemy, zeby co tydzien sprobowac znowu
            self.cache[query] = {"t": date.today().isoformat(), "p": places}
        else:
            self.cache.pop(query, None)
        time.sleep(1.05)  # ponizej 60/min, zgodnie z limitem z README
        return places

    def details(self, place_id, rich=False):
        """Place Details po id, zawsze na swiezo (tu chodzi o aktualny status).
        rich=True dokłada godziny, ocene, telefon i strone (SKU Enterprise, 1000 darmowych / mies.)."""
        mask = ",".join(f.replace("places.", "") for f in FIELD_MASK.split(","))
        if rich:
            mask += "," + RICH_MASK
        r = self._request("GET", f"{PLACES_DETAILS_URL}/{place_id}?languageCode=pl", mask)
        self.detail_calls += 1
        time.sleep(1.05)
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            sys.exit(f"Blad Google Place Details ({r.status_code}): {r.text[:500]}")
        d = r.json()
        d["_rich"] = rich
        return d


def cache_expired(query: str, saved: str, today: date) -> bool:
    try:
        age = (today - date.fromisoformat(saved)).days
    except ValueError:
        return True
    return age >= 60 + zlib.crc32(query.encode("utf-8")) % 30


def is_rich_week(today: date) -> bool:
    """Godziny i oceny (Enterprise) co drugi tydzien: ok. 2 x 190 / mies., darmowe 1000."""
    return today.isocalendar()[1] % 2 == 0


def is_closed_week(today: date) -> bool:
    """Zamkniete na stale sprawdzamy co 8 tygodni (rzadko wracaja, a to oszczedza zapytania)."""
    return today.isocalendar()[1] % 8 == 0


def rich_fields(p):
    """Godziny, ocena, telefon, strona: zapisywane do restaurants.json, bo strona nie ma klucza."""
    oh = p.get("regularOpeningHours") or {}
    periods = []
    for per in oh.get("periods", []):
        o, c = per.get("open") or {}, per.get("close")
        row = [o.get("day", 0), o.get("hour", 0), o.get("minute", 0)]
        if c:
            row += [c.get("day", 0), c.get("hour", 0), c.get("minute", 0)]
        periods.append(row)
    return {
        "hours": oh.get("weekdayDescriptions", []),
        "periods": periods,
        "rating": p.get("rating"),
        "ratings": p.get("userRatingCount"),
        "phone": p.get("nationalPhoneNumber", ""),
        "web": p.get("websiteUri", ""),
        "infoDate": datetime.now(timezone.utc).date().isoformat(),
    }


RICH_KEYS = ("hours", "periods", "rating", "ratings", "phone", "web", "infoDate")


def word_eq(a, b):
    """Te same slowa z tolerancja na odmiane/literowke (Zosi ~ Zosia, Mlyn != Mleczny)."""
    if a == b:
        return True
    if len(a) < 4 or len(b) < 4:
        return False
    return difflib.SequenceMatcher(None, a, b).ratio() >= 0.8


def score(place, names, town, strict_names=()):
    """Zwraca (jakosc 0..1.1, powod_odrzucenia). Jakosc 0 = odrzucone.

    Porownujemy slowa charakterystyczne (bez 'restauracja', 'bar' itd.):
    - wszystkie slowa z nazwy z programu musza byc w nazwie z Google
      ("Jesz Burger" ~ "Jesz Burger & Pizza" tak, "Grande Azzurro" ~ "Grande" nie,
      "Dziki Mlyn" ~ "Dziki Bar Mleczny" nie),
    - miasto musi byc w adresie (sasiednie wsie poprawia sie w overrides.csv),
    - miejsce musi byc gastronomia (typ z Google); hotel/sala dostaje ocene < 1 (do sprawdzenia).
    """
    disp = (place.get("displayName") or {}).get("text", "")
    addr = place.get("formattedAddress", "")
    # cale slowa: "Wroclaw" nie moze pasowac do "Bielany Wroclawskie"
    town_ok = re.search(r"(^|\s)" + re.escape(norm(town)) + r"($|\s)", norm(addr)) is not None
    kind = place_kind(place)
    gw = core_name(disp).split()
    best, why = 0.0, None
    for n in names:
        ew = core_name(n).split()
        if not ew or not gw:
            continue
        strict = n in strict_names
        eq = (lambda a, b: a == b) if strict else word_eq
        cov = sum(any(eq(e, g) for g in gw) for e in ew) / len(ew)
        prec = sum(any(eq(g, e) for e in ew) for g in gw) / len(gw)
        if cov < 1:
            continue
        if strict and (kind != "food" or prec < 0.5):
            # stara nazwa po rebrandingu: tylko gdy lokal wrocil do niej (dokladnie, restauracja)
            why = why or "stara nazwa, niepewne"
            continue
        if not town_ok:
            why = why or "inne miasto"
            continue
        if kind is None:
            why = why or "nie gastronomia"
            continue
        q = 1.0 + 0.1 * prec            # im mniej dodatkowych slow w Google, tym lepiej
        if kind == "venue" or prec < 0.5:
            q = 0.9                     # hotel/sala albo duzo obcych slow: do sprawdzenia
        best = max(best, q)
    return best, (None if best else why)


def name_changed(place, ep):
    """Lokal dziala pod inna nazwa niz ta z rewolucji (np. wrocil do starej): pewnie porzucil rewolucje."""
    return bool(ep.get("name")) and not names_cover(place, [ep["name"]])


def names_cover(place, names):
    """Czy wszystkie slowa charakterystyczne ktorejs nazwy sa w nazwie z Google."""
    gw = core_name((place.get("displayName") or {}).get("text", "")).split()
    for n in names:
        ew = core_name(n).split()
        if ew and gw and all(any(word_eq(e, g) for g in gw) for e in ew):
            return True
    return False


def match(places_api, ep, override, fresh=False):
    names = [n for n in dict.fromkeys([ep["name"], ep["oldName"]]) if n]
    strict = {ep["oldName"]} if ep["name"] != ep["oldName"] else set()
    queries = []
    if override.get("zapytanie"):
        queries.append(override["zapytanie"])
    queries += [f"{n} {ep['town']}" for n in names]

    best, best_s = None, 0.0
    misses = []
    for q in queries:
        for i, p in enumerate(places_api.search(q, fresh=fresh)):
            s, why = score(p, names, ep["town"], strict)
            if why:
                misses.append(f"{why}: {(p.get('displayName') or {}).get('text', '')}, "
                              f"{p.get('formattedAddress', '')} [{p.get('id', '')}]")
            if (override.get("zapytanie") and q == override["zapytanie"] and i == 0
                    and place_kind(p) == "food" and names_cover(p, names + [q.split(",")[0]])):
                # reczne zapytanie (np. z adresem): pierwszy wynik jest pewny, o ile to lokal
                # gastronomiczny o pasujacej nazwie (a nie np. sklep, ktory zajal ten adres)
                s = max(s, 1.05)
            if s and p.get("businessStatus") == "OPERATIONAL":
                s += 0.01  # przy remisie wolimy dzialajacy lokal (nowa nazwa)
            if s > best_s:
                best, best_s = p, s
        if best and best_s >= 1.0:
            break  # pewne trafienie, oszczedzamy zapytania
    match.misses = list(dict.fromkeys(misses))
    return best, best_s


STATUS = {
    "OPERATIONAL": "OPEN",
    "CLOSED_TEMPORARILY": "TEMP_CLOSED",
    "CLOSED_PERMANENTLY": "CLOSED",
}


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--research", action="store_true", help="szukaj od nowa takze tych z place_id")
    ap.add_argument("--closed", action="store_true",
                    help="sprawdz tez zamkniete na stale (domyslnie co 8 tygodni)")
    ap.add_argument("--rich", action="store_true",
                    help="pobierz godziny/oceny teraz (domyslnie co drugi tydzien, w parzyste tygodnie)")
    ap.add_argument("--dry-run", action="store_true", help="tylko Wikipedia, bez Google")
    ap.add_argument("--limit", type=int, default=0, help="przetworz tylko N restauracji")
    ap.add_argument("--wiki-html", help="plik HTML zamiast pobierania (testy)")
    args = ap.parse_args()

    html = Path(args.wiki_html).read_text(encoding="utf-8") if args.wiki_html else fetch_wiki_html()
    episodes = parse_wiki(html)
    print(f"Wikipedia: {len(episodes)} odcinkow")
    print(f"Nowe nazwy z renames.csv: {apply_renames(episodes)}")
    extra = load_extra()
    print(f"Dopisane recznie: {len(extra)}")
    episodes += extra
    if args.limit:
        episodes = episodes[: args.limit]

    if args.dry_run:
        out = HERE / "episodes_preview.json"
        out.write_text(json.dumps(episodes, ensure_ascii=False, indent=1), encoding="utf-8")
        renamed = sum(1 for e in episodes if e["name"] != e["oldName"])
        print(f"Z nowa nazwa po rewolucji: {renamed}")
        print(f"Podglad zapisany w {out}")
        return

    key = os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key:
        sys.exit("Ustaw zmienna GOOGLE_MAPS_API_KEY (instrukcja w README.md)")

    overrides = load_overrides()
    previous = {}
    prev_total = 0
    if DATA_OUT.exists():
        try:
            old = json.loads(DATA_OUT.read_text(encoding="utf-8"))
            if not old.get("demo"):
                previous = {r["id"]: r for r in old.get("restaurants", []) if r.get("placeId")}
                prev_total = len(old.get("restaurants", []))
        except (ValueError, KeyError):
            pass

    today = datetime.now(timezone.utc).date()
    rich_week = args.rich or is_rich_week(today)
    closed_week = args.closed or is_closed_week(today)
    print("Godziny i oceny: " + ("pobieram" if rich_week else "z poprzedniego przebiegu"))
    if not args.limit and len(episodes) < 0.9 * prev_total:
        sys.exit(f"Przerwano: z Wikipedii przyszlo {len(episodes)} odcinkow, a poprzednio bylo "
                 f"{prev_total} restauracji. Strona Wikipedii mogla sie zmienic albo "
                 "byc chwilowo zepsuta. Nic nie zapisano.")
    api = Places(key)
    results, report, unsure = [], [], []
    try:
        for i, ep in enumerate(episodes, 1):
            ov = overrides.get(ep["id"], {})
            if ov.get("pomin") == "1":
                continue
            p = None
            prev = previous.get(ep["id"])
            if (prev and prev.get("status") == "CLOSED" and not args.research and not closed_week
                    and not ov.get("status") and not ov.get("zapytanie")
                    and ov.get("place_id", prev["placeId"]) == prev["placeId"]):
                # zamkniety na stale: sprawdzamy tylko co 8 tygodni albo z --closed
                rec = dict(ep)
                rec.update({k: prev.get(k, "") for k in
                            ("placeId", "lat", "lng", "address", "googleName", "googleUrl")})
                rec["status"] = "CLOSED"
                results.append(rec)
                continue
            if ov.get("status") == "UNKNOWN":
                pass  # recznie odrzucone: w Google jest tylko inny lokal
            elif ov.get("place_id"):
                p = api.details(ov["place_id"], rich=rich_week)
            elif prev and not args.research and not ov.get("zapytanie"):
                p = api.details(prev["placeId"], rich=rich_week)  # swiezy status po id
            if (p is not None and p.get("businessStatus") == "CLOSED_PERMANENTLY"
                    and not ov.get("place_id")):
                # Google zamyka czasem stara wizytowke, a lokal dziala pod nowa (przeprowadzka,
                # nowy wlasciciel profilu). Szukamy dzialajacego lokalu o tej samej nazwie.
                alt, _sim = match(api, ep, ov, fresh=True)
                if alt and alt.get("businessStatus") == "OPERATIONAL" and alt.get("id") != p.get("id"):
                    p = alt
            if p is None and ov.get("status") != "UNKNOWN":
                p, sim = match(api, ep, ov)
                if p and sim < 1.0:
                    gname = (p.get("displayName") or {}).get("text", "")
                    unsure.append(f"NIEPEWNE {sim:.2f}  {ep['id']:<10} {ep['name']}, {ep['town']}  ->  "
                                  f"{gname}, {p.get('formattedAddress', '')}")
                if not p and match.misses:
                    report.append(f"  odrzucone kandydatury dla {ep['id']}:\n    " + "\n    ".join(match.misses))
            rec = dict(ep)
            if p:
                loc = p.get("location", {})
                rec.update({
                    "placeId": p.get("id", ""),
                    "lat": round(loc.get("latitude", 0), 6),
                    "lng": round(loc.get("longitude", 0), 6),
                    "address": p.get("formattedAddress", ""),
                    "googleName": (p.get("displayName") or {}).get("text", ""),
                    "googleUrl": p.get("googleMapsUri", ""),
                    "status": STATUS.get(p.get("businessStatus"), "OPEN"),
                })
                if rec["status"] in ("OPEN", "TEMP_CLOSED") and name_changed(p, ep):
                    rec["renamed"] = True
                if rec["status"] in ("OPEN", "TEMP_CLOSED"):
                    same = prev and prev.get("placeId") == rec["placeId"] and prev.get("infoDate")
                    if p.get("_rich"):
                        src = p
                    elif rich_week or not same:  # nowy lokal albo znaleziony wyszukiwaniem
                        src = api.details(rec["placeId"], rich=True)
                    else:
                        src = None
                    if src:
                        rec.update(rich_fields(src))
                    elif same:
                        rec.update({k: prev.get(k) for k in RICH_KEYS})
            else:
                rec["status"] = "UNKNOWN"
                line = f"NIE ZNALEZIONO  {ep['id']:<10} {ep['name']} ({ep['oldName']}), {ep['town']}"
                if report and report[-1].startswith("  odrzucone kandydatury dla " + ep["id"] + ":"):
                    report.insert(len(report) - 1, line)
                else:
                    report.append(line)
            if ov.get("status") in ("OPEN", "CLOSED"):
                rec["status"] = ov["status"]
            results.append(rec)
            if i % 25 == 0:
                print(f"  {i}/{len(episodes)}  (wyszukiwan: {api.calls}, odswiezen: {api.detail_calls})")
                api.save()
    finally:
        api.save()

    counts = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1

    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    DATA_OUT.write_text(json.dumps({
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "demo": False,
        "counts": counts,
        "restaurants": results,
    }, ensure_ascii=False, indent=1), encoding="utf-8")

    REPORT_OUT.write_text(
        "Restauracje, ktorych Google nie znalazl (zwykle zamkniete albo dziwna nazwa).\n"
        "Jesli jakas na pewno dziala, dopisz ja do overrides.csv z wlasnym zapytaniem.\n\n"
        + "\n".join(report) + "\n\n"
        "Dopasowania z niska zgodnoscia nazw (moze to byc inny lokal w tym samym miescie).\n"
        "Zle trafienie popraw w overrides.csv (zapytanie z adresem albo status CLOSED).\n"
        "Sprawdzane tylko przy wyszukiwaniu, po zapisaniu placeId juz sie tu nie pojawia.\n\n"
        + "\n".join(unsure) + "\n", encoding="utf-8")

    print(f"\nGotowe: {DATA_OUT}")
    print("Statusy:", ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    print(f"Text Search: {api.calls}, Place Details: {api.detail_calls} "
          f"(kazde ma 5000 darmowych / miesiac)")
    print(f"Nieznalezione wypisane w {REPORT_OUT}")


if __name__ == "__main__":
    main()
