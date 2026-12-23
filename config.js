// Ustawienia strony. Edytujesz tylko ten plik.
window.KR_CONFIG = {
  // Konta: login -> skrot PBKDF2 hasla. Ustawia je:  python scripts/konfiguruj.py
  users: {
    "ania": "d882458ba863a5abb56f3e4f7ccf29e44b0f465a07dfbbca560e4001eedb51fa"
  },

  // Klucz Google do wizytowek na zywo (zdjecia, godziny na biezaco). Celowo PUSTY:
  // klucz na stronie jest widoczny dla kazdego, a bez niego nie ma czego wykrasc.
  // Godziny, ocene i telefon dostarcza skrypt w data/restaurants.json (co 2 tygodnie).
  googleKey: "",

  // Ile zdjec pokazac w wizytowce (kazde to jedno zapytanie do Google)
  photos: 3,

  // Bezpiecznik: ile wizytowek i zdjec dziennie strona moze pobrac z Google na tym urzadzeniu.
  // Po przekroczeniu wizytowka pokazuje dane z listy i link do Google (do polnocy).
  dailyCards: 30,
  dailyPhotos: 30,

  // Jak strona zwraca sie do mamy (powitanie po zalogowaniu)
  greetName: "Mamo",

  // Dedykacja na ekranie logowania. Napisz tu cos od siebie.
  dedication: "Wszystkiego najlepszego i wszystkiego smacznego",

  // Kopia ocen w prywatnym repozytorium GitHuba (zeby nic nie zginelo po wyczyszczeniu
  // przegladarki). Token jest zaszyfrowany haslem. Ustawia to:  python scripts/konfiguruj.py
  sync: {
    repo: "szymonkrol056-ui/mapa-dane",
    path: "oceny.json",
    iv: "Ogv2QLO4f37RgiFw",
    data: "fB/wxFo6MQQXmypzBiEcZj8gjm71IiIoDu+JPuxp0FQ478YDcSbd8doSKpr6285P/Nug0NtyhcSR1OA1H4b2kObJwqnzTFjAk9YgjCUhlZr4ctIoKK6kahvswIf8dRDt533ahdrQn+ftQvEFIw=="
  },

  // Swiateczne dodatki (snieg na logowaniu, zyczenia). "auto" = od 1 grudnia do 6 stycznia,
  // true = zawsze, false = nigdy.
  holiday: "auto",
  holidayWish: "Wesołych Świąt!"
};
