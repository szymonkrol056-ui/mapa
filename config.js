// Ustawienia strony. Edytujesz tylko ten plik.
window.KR_CONFIG = {
  // Konta: login -> skrot PBKDF2 hasla. Ustawia je:  python scripts/konfiguruj.py
  users: {
    "ania": "bd16c52a415b7b16e9d8700d35968eff62a4bf533830d5c955d5853120ed1a16"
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
    iv: "TqYsDDVkYyonh2M9",
    data: "ji5JHGVKcwdE5DCr/4H8lh2XWE+V+dm+Jrwl4v8c3FaqCmtkIqkR3gJMs1Cfwfrqf6It26KWOA0+l8I0NQKqZZmvJh+PT+yZvNESNoJ2u77pcsMmh4HJ6+VzrfFqQtUQP4bYQ15KMXV/YeRBIQ=="
  },

  // Swiateczne dodatki (snieg na logowaniu, zyczenia). "auto" = od 1 grudnia do 6 stycznia,
  // true = zawsze, false = nigdy.
  holiday: "auto",
  holidayWish: "Wesołych Świąt!"
};
