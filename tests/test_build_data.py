"""Testy skryptu scripts/build_data.py (bez internetu: Google i Wikipedia sa udawane).

Uruchomienie z glownego folderu:  python -m unittest discover -s tests -v
"""
import copy
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import build_data as bd  # noqa: E402


# ---------------------------------------------------------------- udawany Google

def place(pid, name, addr, status="OPERATIONAL", types=("restaurant", "food"), lat=52.0, lng=17.0):
    return {
        "id": pid, "displayName": {"text": name}, "formattedAddress": addr,
        "location": {"latitude": lat, "longitude": lng}, "businessStatus": status,
        "googleMapsUri": f"https://maps.google.com/?cid={pid}", "types": list(types),
    }


RICH = {
    "regularOpeningHours": {
        "weekdayDescriptions": ["poniedziałek: 12:00–21:00"] * 7,
        "periods": [{"open": {"day": d, "hour": 12, "minute": 0},
                     "close": {"day": d, "hour": 21, "minute": 0}} for d in range(7)],
    },
    "rating": 4.5, "userRatingCount": 120,
    "nationalPhoneNumber": "61 123 45 67", "websiteUri": "https://example.com",
}


class FakePlaces:
    """Zachowuje sie jak bd.Places: search(query, fresh), details(id, rich), save()."""
    world = {}      # id -> miejsce
    index = {}      # zapytanie -> [id, ...]
    log = []        # (rodzaj, argument, rich)

    def __init__(self, key):
        self.calls = 0
        self.detail_calls = 0

    def save(self):
        pass

    def search(self, query, fresh=False):
        self.calls += 1
        FakePlaces.log.append(("search", query, fresh))
        return [copy.deepcopy(self.world[i]) for i in self.index.get(query, []) if i in self.world]

    def details(self, place_id, rich=False):
        self.detail_calls += 1
        FakePlaces.log.append(("details", place_id, rich))
        p = self.world.get(place_id)
        if p is None:
            return None
        p = copy.deepcopy(p)
        if rich:
            p.update(copy.deepcopy(RICH))
        p["_rich"] = rich
        return p


def wiki_html(rows):
    """rows: [(nr, 'Stara / Nowa', miasto, data, wynik)] -> HTML jak polska Wikipedia."""
    trs = "".join(
        f"<tr><td>{nr}</td><td>{name}</td><td>{town}</td><td>{d}</td><td>{res}</td></tr>"
        for nr, name, town, d, res in rows)
    return ('<h2>Seria 1</h2><table class="wikitable"><tr><th>Nr</th><th>Restauracja</th>'
            '<th>Miasto</th><th>Data emisji telewizyjnej</th><th>Wynik</th></tr>' + trs + "</table>")


class BuildRunTest(unittest.TestCase):
    """Dwa przebiegi skryptu, jak dwa kolejne poniedzialki."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.out = t / "restaurants.json"
        patches = [
            mock.patch.object(bd, "DATA_OUT", self.out),
            mock.patch.object(bd, "REPORT_OUT", t / "raport.txt"),
            mock.patch.object(bd, "CACHE_FILE", t / "cache.json"),
            mock.patch.object(bd, "OVERRIDES_CSV", t / "brak.csv"),
            mock.patch.object(bd, "EXTRA_CSV", t / "brak.csv"),
            mock.patch.object(bd, "RENAMES_CSV", t / "brak.csv"),
            mock.patch.object(bd, "Places", FakePlaces),
            mock.patch.dict(os.environ, {"GOOGLE_MAPS_API_KEY": "test"}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        FakePlaces.world, FakePlaces.index, FakePlaces.log = {}, {}, []

    def tearDown(self):
        self.tmp.cleanup()

    def run_script(self, rows, rich, closed=False):
        html = Path(self.tmp.name) / "wiki.html"
        html.write_text(wiki_html(rows), encoding="utf-8")
        FakePlaces.log = []
        with mock.patch.object(bd, "is_rich_week", return_value=rich), \
                mock.patch.object(bd, "is_closed_week", return_value=closed), \
                mock.patch.object(sys, "argv", ["build_data.py", "--wiki-html", str(html)]), \
                mock.patch("builtins.print"):
            bd.main()
        data = json.loads(self.out.read_text(encoding="utf-8"))
        return {r["id"]: r for r in data["restaurants"]}

    def test_two_weekly_runs(self):
        W = FakePlaces.world
        I = FakePlaces.index
        W["P1"] = place("P1", "Smaczna Chata", "Długa 1, 60-001 Poznań")
        W["P3"] = place("P3", "Restauracja Pod Dębem", "Morska 3, 80-001 Gdańsk", "CLOSED_PERMANENTLY")
        W["P5"] = place("P5", "Złota Kaczka", "Rynek 5, 87-100 Toruń")
        W["P7"] = place("P7", "Gospoda Rybna", "Plażowa 7, 81-701 Sopot")
        W["X2"] = place("X2", "Bar Zielony", "Zielna 2, 00-001 Warszawa")          # inne miasto
        W["X4"] = place("X4", "Kebab Mistrz", "Polna 4, 90-001 Łódź", types=("car_repair",))
        I["Smaczna Chata Poznań"] = ["P1"]
        I["Bar Zielony Kraków"] = ["X2"]
        I["Pod Dębem Gdańsk"] = ["P3"]
        I["Kebab Mistrz Łódź"] = ["X4"]
        I["Złota Kaczka Toruń"] = ["P5"]
        I["Gospoda Rybna Sopot"] = ["P7"]
        rows = [
            (1, "Stara Chata / Smaczna Chata", "Poznań", "6 marca 2010", "Udana"),
            (2, "Bar Zielony", "Kraków", "13 marca 2010", "Nieudana"),
            (3, "Pod Dębem", "Gdańsk", "20 marca 2010", "Udana"),
            (4, "Kebab Mistrz", "Łódź", "27 marca 2010", "Udana"),
            (5, "Złota Kaczka", "Toruń", "3 kwietnia 2010", "Udana"),
            (7, "Gospoda Rybna", "Sopot", "10 kwietnia 2010", "Udana"),
        ]

        # ---- przebieg 1 (tydzien z godzinami)
        r = self.run_script(rows, rich=True)
        self.assertEqual(r["ep-1"]["status"], "OPEN")
        self.assertEqual(r["ep-1"]["name"], "Smaczna Chata")
        self.assertEqual(r["ep-1"]["oldName"], "Stara Chata")
        self.assertEqual(r["ep-1"]["airdate"], "2010-03-06")
        self.assertEqual(r["ep-1"]["season"], 1)
        self.assertEqual(r["ep-2"]["status"], "UNKNOWN", "lokal z innego miasta nie moze pasowac")
        self.assertEqual(r["ep-3"]["status"], "CLOSED")
        self.assertEqual(r["ep-4"]["status"], "UNKNOWN", "warsztat to nie restauracja")
        for i in ("ep-1", "ep-5", "ep-7"):
            self.assertEqual(r[i]["rating"], 4.5)
            self.assertEqual(len(r[i]["periods"]), 7)
            self.assertEqual(r[i]["periods"][0], [0, 12, 0, 0, 21, 0])
            self.assertTrue(r[i]["infoDate"])
        self.assertNotIn("rating", r["ep-3"], "zamknietym nie pobieramy godzin")

        # ---- miedzy przebiegami: P1 zamkniety, P5 przeniosl sie, nowy odcinek 8
        W["P1"]["businessStatus"] = "CLOSED_PERMANENTLY"
        W["P5"]["businessStatus"] = "CLOSED_PERMANENTLY"
        W["P5b"] = place("P5b", "Złota Kaczka", "Szeroka 9, 87-100 Toruń")
        I["Złota Kaczka Toruń"] = ["P5", "P5b"]
        W["P8"] = place("P8", "Pierogarnia Babci", "Krótka 8, 30-001 Kraków")
        I["Pierogarnia Babci Kraków"] = ["P8"]
        rows2 = rows + [(8, "Stary Bar / Pierogarnia Babci", "Kraków", "17 kwietnia 2010", "Udana")]

        # ---- przebieg 2 (tydzien bez godzin)
        r2 = self.run_script(rows2, rich=False)
        log = FakePlaces.log
        self.assertEqual(r2["ep-1"]["status"], "CLOSED", "zamkniecie musi byc wykryte")
        self.assertEqual(r2["ep-5"]["status"], "OPEN", "przeniesiony lokal ma zostac znaleziony")
        self.assertEqual(r2["ep-5"]["placeId"], "P5b")
        self.assertIn(("search", "Złota Kaczka Toruń", True), log,
                      "po zamknieciu szukamy na swiezo, nie w zapamietanych wynikach")
        self.assertEqual(r2["ep-8"]["status"], "OPEN", "nowy odcinek ma dojsc do mapy")
        self.assertEqual(r2["ep-8"]["rating"], 4.5, "nowy lokal dostaje godziny od razu")
        self.assertNotIn(("details", "P3", False), log, "zamkniete nie sa odswiezane co tydzien")
        self.assertEqual(r2["ep-3"]["status"], "CLOSED")
        self.assertIn(("details", "P7", False), log, "dzialajace sa sprawdzane co tydzien")
        self.assertEqual(r2["ep-7"]["rating"], 4.5, "godziny przechodza z poprzedniego przebiegu")
        self.assertEqual(r2["ep-7"]["infoDate"], r["ep-7"]["infoDate"])
        self.assertEqual(r2["ep-2"]["status"], "UNKNOWN")
        self.assertIn(("search", "Bar Zielony Kraków", False), log, "nieznalezione szukane dalej")

        # ---- co 8 tygodni: zamkniete tez sprawdzane
        W["P3"]["businessStatus"] = "OPERATIONAL"
        r3 = self.run_script(rows2, rich=False, closed=True)
        self.assertEqual(r3["ep-3"]["status"], "OPEN", "lokal, ktory wrocil, wraca na mape")

    def test_wikipedia_broken_keeps_old_data(self):
        FakePlaces.world["P1"] = place("P1", "Smaczna Chata", "Długa 1, 60-001 Poznań")
        FakePlaces.index["Smaczna Chata Poznań"] = ["P1"]
        rows = [(i, "Smaczna Chata", "Poznań", "", "") for i in range(1, 11)]
        self.run_script(rows, rich=False)
        before = self.out.read_text(encoding="utf-8")
        with self.assertRaises(SystemExit):
            self.run_script(rows[:3], rich=False)
        self.assertEqual(self.out.read_text(encoding="utf-8"), before)


class RequestCapTest(unittest.TestCase):
    def test_cap_stops_script(self):
        ok = mock.Mock(status_code=200)
        ok.json.return_value = {"places": []}
        with tempfile.TemporaryDirectory() as t, \
                mock.patch.object(bd, "CACHE_FILE", Path(t) / "c.json"), \
                mock.patch.object(bd, "MAX_REQUESTS", 3), \
                mock.patch.object(bd.requests, "request", return_value=ok) as req, \
                mock.patch.object(bd.time, "sleep"):
            api = bd.Places("k")
            for q in ("a", "b", "c"):
                api.search(q)
            with self.assertRaises(SystemExit):
                api.search("d")
            self.assertEqual(req.call_count, 3)

    def test_cache_used_and_expires(self):
        res = mock.Mock(status_code=200)
        res.json.return_value = {"places": [{"id": "X"}]}
        with tempfile.TemporaryDirectory() as t, \
                mock.patch.object(bd, "CACHE_FILE", Path(t) / "c.json"), \
                mock.patch.object(bd.requests, "request", return_value=res) as req, \
                mock.patch.object(bd.time, "sleep"):
            api = bd.Places("k")
            api.search("q")
            api.search("q")
            self.assertEqual(req.call_count, 1, "drugie wyszukiwanie z pamieci")
            api.search("q", fresh=True)
            self.assertEqual(req.call_count, 2, "fresh omija pamiec")
            api.cache["q"]["t"] = "2020-01-01"
            api.search("q")
            self.assertEqual(req.call_count, 3, "stary wpis szukany od nowa")

    def test_old_cache_format_converted(self):
        with tempfile.TemporaryDirectory() as t:
            f = Path(t) / "c.json"
            f.write_text(json.dumps({"q": [{"id": "X"}]}), encoding="utf-8")
            with mock.patch.object(bd, "CACHE_FILE", f):
                api = bd.Places("k")
            self.assertEqual(api.cache["q"]["p"], [{"id": "X"}])


class HelpersTest(unittest.TestCase):
    def test_iso_date(self):
        self.assertEqual(bd.iso_date("17 marca 2022"), "2022-03-17")
        self.assertEqual(bd.iso_date("3 października 2025"), "2025-10-03")
        self.assertEqual(bd.iso_date("March 6, 2010"), "2010-03-06")
        self.assertEqual(bd.iso_date("24 April 2025"), "2025-04-24")
        self.assertEqual(bd.iso_date("cos"), "cos")

    def test_clean_name_and_town(self):
        self.assertEqual(bd.clean_name(",,Pod Lipą (eng. Under the Lime) CLOSED WITH Hospital"), "Pod Lipą")
        self.assertEqual(bd.clean_name('Bistro „Mateczka”[1]'), "Bistro Mateczka")
        self.assertEqual(bd.fix_town("Janki, Pruszków County"), "Janki")
        self.assertEqual(bd.fix_town("Warsaw"), "Warszawa")
        self.assertEqual(bd.fix_town("Brenna (powiat cieszyński)"), "Brenna")

    def test_score_rules(self):
        wro = place("A", "Bistro Smakosz", "Główna 1, 55-040 Bielany Wrocławskie")
        self.assertEqual(bd.score(wro, ["Smakosz"], "Wrocław")[0], 0, "Wroclaw != Bielany Wroclawskie")
        ok = place("B", "Bistro Smakosz", "Główna 1, 50-001 Wrocław")
        self.assertGreaterEqual(bd.score(ok, ["Smakosz"], "Wrocław")[0], 1.0)
        shop = place("C", "Smakosz", "Główna 1, 50-001 Wrocław", types=("grocery_store", "food"))
        self.assertEqual(bd.score(shop, ["Smakosz"], "Wrocław")[0], 0, "sklep to nie restauracja")
        hotel = place("D", "Hotel Smakosz", "Główna 1, 50-001 Wrocław", types=("lodging",))
        self.assertEqual(bd.score(hotel, ["Smakosz"], "Wrocław")[0], 0.9, "hotel do sprawdzenia")
        partial = place("E", "Dziki Bar Mleczny", "Dzika 1, 00-001 Warszawa")
        self.assertEqual(bd.score(partial, ["Dziki Młyn"], "Warszawa")[0], 0)

    def test_renamed_flag(self):
        ep = {"name": "Bistro Gniecione", "oldName": "Pierogarnia u Marty"}
        self.assertTrue(bd.name_changed(place("a", "Pierogarnia U Marty", "Nowogard"), ep))
        self.assertFalse(bd.name_changed(place("b", "Bistro Gniecione Nowogard", "Nowogard"), ep))
        self.assertFalse(bd.name_changed(place("c", "Restauracja Gniecione", "Nowogard"), ep))

    def test_manual_query_needs_matching_name(self):
        ep = {"name": "Je je jeleń", "oldName": "Witnica", "town": "Witnica"}
        q = "Leśna Biesiada, plac Zabłockiego 5, Witnica"
        good = place("ok", "Restauracja Leśna Biesiada", "plac Zabłockiego 5, 66-460 Witnica")
        shop = place("shop", "Żabka", "plac Zabłockiego 5, 66-460 Witnica", types=("store",))
        other = place("other", "Pizzeria Roma", "plac Zabłockiego 5, 66-460 Witnica")

        class Api:
            def __init__(self, res): self.res = res
            def search(self, query, fresh=False): return self.res if query == q else []

        self.assertEqual(bd.match(Api([good]), ep, {"zapytanie": q})[0]["id"], "ok")
        self.assertIsNone(bd.match(Api([shop]), ep, {"zapytanie": q})[0])   # nie gastronomia
        self.assertIsNone(bd.match(Api([other]), ep, {"zapytanie": q})[0])  # inna nazwa
        flats = place("flats", "Leśna Biesiada Residence", "plac Zabłockiego 5, 66-460 Witnica", types=("lodging",))
        self.assertIsNone(bd.match(Api([flats]), ep, {"zapytanie": q})[0])  # apartamenty, nie restauracja

    def test_rich_fields(self):
        p = copy.deepcopy(RICH)
        p["regularOpeningHours"]["periods"] = [{"open": {"day": 0, "hour": 0, "minute": 0}}]
        f = bd.rich_fields(p)
        self.assertEqual(f["periods"], [[0, 0, 0]], "calodobowo: bez zamkniecia")
        self.assertEqual(f["phone"], "61 123 45 67")
        self.assertEqual(f["ratings"], 120)

    def test_week_schedule(self):
        weeks = [date.fromisocalendar(2027, w, 1) for w in range(1, 53)]
        self.assertEqual(sum(bd.is_rich_week(d) for d in weeks), 26, "godziny co drugi tydzien")
        self.assertEqual(sum(bd.is_closed_week(d) for d in weeks), 6, "zamkniete co 8 tygodni")

    def test_cache_expiry_spread(self):
        today = date(2027, 6, 1)
        self.assertFalse(bd.cache_expired("q", "2027-05-01", today))
        self.assertTrue(bd.cache_expired("q", "2027-01-01", today))
        self.assertTrue(bd.cache_expired("q", "zle", today))
        days = {60 + __import__("zlib").crc32(f"q{i}".encode()) % 30 for i in range(200)}
        self.assertGreater(len(days), 20, "wygasanie rozlozone w czasie")


class ConfigToolTest(unittest.TestCase):
    """scripts/konfiguruj.py: skrot hasla i zaszyfrowany token (odszyfrowanie sprawdza lib.test.js)."""

    def test_update_config(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import konfiguruj as k
        auth, key = k.derive("Ania", "haslo-testowe", 1000)
        auth2, _ = k.derive("ania ", "haslo-testowe", 1000)
        self.assertEqual(auth, auth2, "login bez wielkosci liter i spacji")
        self.assertNotEqual(auth, k.derive("ania", "inne", 1000)[0])
        iv, data = k.encrypt_token(key, "github_pat_TEST")
        cfg = 'x = {\n  users: {\n    "mama": "aa"\n  },\n  sync: {\n    repo: ""\n  }\n};'
        out = k.update_config(cfg, k.users_block("ania", auth), k.sync_block("a/b", "oceny.json", iv, data))
        self.assertIn('"ania": "' + auth + '"', out)
        self.assertIn('repo: "a/b"', out)
        self.assertNotIn("mama", out)
        self.assertNotIn("github_pat_TEST", out, "token nie moze byc jawny")

    @unittest.skipUnless(os.environ.get("KR_HASLO"), "ustaw KR_HASLO, zeby sprawdzic prawdziwe haslo")
    def test_real_config_has_ania(self):
        # hasla mamy nie ma w repozytorium (jest publiczne), podaje sie je przy uruchomieniu testu
        import konfiguruj as k
        cfg = (ROOT / "config.js").read_text(encoding="utf-8")
        auth, _ = k.derive("ania", os.environ["KR_HASLO"])
        self.assertIn(auth, cfg)

    def test_no_google_key_on_site(self):
        cfg = (ROOT / "config.js").read_text(encoding="utf-8")
        self.assertNotIn("AIza", cfg, "na stronie nie moze byc klucza Google")


if __name__ == "__main__":
    unittest.main()
