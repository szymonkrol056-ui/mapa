# Mapa Rewolucji

Strona z mapą restauracji po Kuchennych Rewolucjach, które nadal działają.
Kliknięcie kropki otwiera wizytówkę (czy otwarte teraz, godziny, zdjęcia, ocena z Google,
telefon, link do opinii i nawigacji). Restaurację można ocenić gwiazdkami, wtedy trafia
na listę "Odwiedzone", a kropka zmienia kolor. Jeśli odwiedzona restauracja się zamknie,
kropka zostaje zielona, ale dostaje X.

Przycisk **+** (zielony, pod menu) dodaje własną restaurację, której nie ma na mapie: dotyk mapy
albo "Tu, gdzie jestem", nazwa, miejscowość i od razu ocena. Własne mają złotą obwódkę, nie liczą się
do postępu "X z Y" i zapisują się razem z ocenami (telefon, chmura, kopia zapasowa).

Oceny zapisują się na telefonie mamy (localStorage) i w prywatnej kopii w chmurze (krok 3).

## Jak to działa

```
Wikipedia (lista odcinków)  ──┐
extra_episodes.csv (nowe)   ──┼─> scripts/build_data.py ─> data/restaurants.json ─> strona
Google Places (status, GPS) ──┘        (co tydzień sam, przez GitHub Actions)

klik w kropkę ─> strona pyta Google na żywo ─> wizytówka (godziny, zdjęcia, oceny)
```

- Lista restauracji odświeża się automatycznie w każdy poniedziałek. Skrypt sprawdza
  status każdego lokalu w Google (`businessStatus`: działa / zamknięta na stałe).
- Strona przy każdym wejściu pobiera najświeższy plik z listą (bez cache).
- Wizytówka jest pobierana na żywo przy kliknięciu, więc godziny i status są aktualne.
  Jak Google powie, że lokal się zamknął, kropka zmienia się od razu.

## Krok 1. Klucze Google (ok. 15 min, raz)

1. Wejdź na https://console.cloud.google.com, utwórz projekt, np. `mapa-rewolucji`.
2. Podepnij konto rozliczeniowe (Google wymaga karty, ale przy tym ruchu wszystko mieści
   się w darmowych limitach: 5000 zapytań miesięcznie na każdy rodzaj zapytania).
3. Włącz **Places API (New)** (APIs & Services > Library).
4. Zrób **jeden klucz** (APIs & Services > Credentials > Create credentials > API key):
   ograniczenie API (pole "Wybierz ograniczenia interfejsu API"): tylko Places API (New),
   ograniczenia aplikacji: Brak. Ten klucz idzie tylko do sekretów GitHuba, nigdy do kodu.

Strona celowo nie ma żadnego klucza Google (`googleKey: ""` w `config.js`), więc nie ma czego
wykraść. Godziny, ocenę, telefon i stronę www pobiera skrypt (co drugi tydzień) i zapisuje
w `data/restaurants.json`. Strona sama liczy z godzin, czy lokal jest teraz otwarty.
Zdjęcia i opinie: przycisk "Opinie w Google" w wizytówce.

## Krok 2. Pierwsze zebranie danych (u siebie)

```bash
cd scripts
pip install requests beautifulsoup4
python build_data.py --dry-run          # podgląd samej listy z Wikipedii
export GOOGLE_MAPS_API_KEY=klucz-skrypt # Windows: set GOOGLE_MAPS_API_KEY=...
python build_data.py --limit 10         # test na 10 restauracjach
python build_data.py                    # cała lista, kilka minut
```

Na końcu skrypt wypisze ile restauracji działa, ile zamkniętych, a w `scripts/raport.txt`
będą te, których Google nie znalazł. Przejrzyj je. Jeśli jakaś na pewno działa, dopisz ją
do `scripts/overrides.csv` z własnym zapytaniem (najlepiej z adresem) i odpal skrypt ponownie.

Lista odcinków pochodzi z polskiej Wikipedii (razem z nowymi nazwami po rewolucji).
Gdyby jakiegoś odcinka tam brakowało, dopisz go do `scripts/extra_episodes.csv`.
Lokale zamknięte na stałe nie są co tydzień sprawdzane w Google (oszczędność).
Pełne sprawdzenie, także zamkniętych: `python build_data.py --closed`.

## Krok 3. Hasło i kopia ocen w chmurze

Oceny mamy zapisują się na telefonie i dodatkowo w **prywatnym** repozytorium na GitHubie.
Dzięki temu po wyczyszczeniu przeglądarki albo na nowym telefonie wystarczy się zalogować
i wszystko wraca.

1. Na GitHubie: **New repository**, nazwa `mapa-dane`, zaznacz **Private**, Create.
2. Token: zdjęcie profilowe > **Settings** > **Developer settings** > **Personal access tokens**
   > **Fine-grained tokens** > **Generate new token**:
   - Token name: `mapa-oceny`, Expiration: najdłuższa możliwa,
   - Repository access: **Only select repositories** > `mapa-dane`,
   - Permissions > Repository permissions > **Contents: Read and write**,
   - **Generate token** i skopiuj go (pokazuje się tylko raz).
3. W folderze projektu:
   ```bash
   pip install cryptography
   python scripts/konfiguruj.py --login ania --repo TWOJLOGIN/mapa-dane
   ```
   Poda hasło i token (nie widać ich przy wpisywaniu). Wynik ląduje w `config.js`:
   skrót hasła i token **zaszyfrowany hasłem**. Bez hasła tokenu nie da się odczytać.

Token ma dostęp tylko do `mapa-dane`, nie do strony ani innych repozytoriów. Gdy wygaśnie,
strona pokaże "Kopia w chmurze nie działa", oceny zostają na telefonie. Wtedy zrób nowy
token i uruchom `konfiguruj.py` jeszcze raz.

Uczciwie o haśle: strona jest publiczna, więc skrót hasła i zaszyfrowany token też.
Hasło zgadnięte przez kogoś obcego daje dostęp do ocen mamy (podgląd i zmiana), ale nie
do karty ani strony. Im mniej oczywiste hasło, tym lepiej.

## Krok 4. Hosting na GitHub Pages (darmowy)

1. Nowe repozytorium na GitHubie, wrzuć cały folder.
2. Settings > Pages > Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Settings > Secrets and variables > Actions > New repository secret:
   nazwa `GOOGLE_MAPS_API_KEY`, wartość `klucz-skrypt`.
4. Zakładka Actions > "Odswiez liste restauracji" > Run workflow, żeby sprawdzić, że działa.
5. Strona będzie pod `https://TWOJLOGIN.github.io/NAZWA-REPO/`.

GitHub wyłącza zaplanowane akcje po 60 dniach bez aktywności w repo. Automat sam robi commit,
gdy coś się zmieni (prawie co tydzień), ale jak kiedyś dostaniesz maila o wyłączeniu,
wystarczy kliknąć "Enable workflow".

## Krok 5. Na telefonie mamy

1. Otwórz link, zaloguj się.
2. **Ważne:** dodaj stronę do ekranu głównego (Safari: Udostępnij > Do ekranu początkowego,
   Chrome: menu > Dodaj do ekranu głównego). Na iPhonie Safari potrafi skasować dane strony,
   jeśli nie była otwierana przez 7 dni, a ikona na ekranie głównym tego nie robi.
3. Raz na jakiś czas: menu (☰) > "Zapisz kopię zapasową". Plik z ocenami można potem
   wczytać na nowym telefonie.

## Bezpieczeństwo karty

- Na stronie nie ma klucza, więc nikt nie może go wyciągnąć z kodu strony.
- Klucz skryptu jest tylko w sekretach GitHuba (niewidoczny, także w logach).
- Skrypt przerywa się po 1000 zapytaniach w jednym przebiegu (w automacie: 600) i wtedy
  nic nie zapisuje. Normalnie zużywa ok. 200 tygodniowo. Automat ma limit czasu 30 minut.
- Wszystko mieści się w darmowych pulach Google (tabela niżej), więc rachunek wynosi 0 zł.

## Koszty (orientacyjnie)

| Co | Ile miesięcznie | Darmowy limit |
|---|---|---|
| Status lokali (Place Details Pro, tygodnie nieparzyste) | ok. 400 | 5000 |
| Godziny i oceny (Place Details Enterprise, tygodnie parzyste) | ok. 400 | 1000 |
| Szukanie nowych i nieznalezionych (Text Search Pro) | ok. 100 | 5000 |

## Pliki

- `index.html`, `app.js`, `style.css` - strona
- `config.js` - hasło, zaszyfrowany klucz do chmury i ustawienia strony
- `lib.js` - logika bez interfejsu (godziny, łączenie ocen, chmura)
- `scripts/konfiguruj.py` - ustawia login, hasło i kopię w chmurze
- `tests/` - testy (opis niżej)
- `data/restaurants.json` - lista restauracji (na start przykładowa, nadpisze ją skrypt)
- `scripts/build_data.py` - zbieranie danych
- `scripts/extra_episodes.csv` - odcinki spoza Wikipedii
- `scripts/overrides.csv` - ręczne poprawki
- `.github/workflows/odswiez-liste.yml` - cotygodniowy automat

## Testy

```bash
python -m unittest discover -s tests -v   # skrypt: zamknięcia, nowe odcinki, limity, hasło
node --test tests/lib.test.js             # strona: godziny, łączenie ocen, szyfrowanie, chmura
npm i playwright-core && node tests/e2e.js  # cała strona w Edge (komputer i telefon)
```

Testy skryptu uruchamiają się też w cotygodniowym automacie przed odświeżeniem listy.
