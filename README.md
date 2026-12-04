# ZEPHYR.VIP

Strona streamera: miesięczny leaderboard, giveaway'e z logowaniem przez Kick, blokada "jedna wygrana na miesiąc" i losowania provably fair.

## Uruchomienie (lokalnie)

```bash
node --no-warnings server.js     # wymaga Node >= 22.5, brak zależności npm
```

- Strona: http://localhost:3000
- Panel admina: http://localhost:3000/admin (dev token: `admin`)
- Bez kluczy Kick działa logowanie testowe (tylko poza `NODE_ENV=production`) i dane demo.

## Produkcja

1. Skopiuj `.env.example` do `.env` i uzupełnij.
2. Utwórz aplikację na https://dev.kick.com, ustaw Redirect URI na `BASE_URL/auth/kick/callback`, zakres `user:read`.
3. Wpisz `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, silny `ADMIN_TOKEN`, `BASE_URL` (https) i `NODE_ENV=production`.
4. Uruchom za reverse proxy z HTTPS (Caddy/Nginx). Baza SQLite leży w `data/` (rób backupy).

## Zasady

- Zapis: tylko zalogowany użytkownik Kick, jeden raz na giveaway.
- Limit: kto wygrał w danym miesiącu (Europe/Warsaw), nie może się zapisać ani wygrać ponownie. Sprawdzane przy zapisie i jeszcze raz przy losowaniu.
- Losowanie (automatyczne po `ends_at` lub ręcznie z panelu):
  1. Przy tworzeniu publikowany jest `SHA256(seed)`.
  2. Uprawnieni uczestnicy są sortowani po ID Kick, `entries_hash = SHA256(id1,id2,...)`.
  3. `HMAC_SHA256(seed, "<id giveawayu>:<entries_hash>")`, indeks = wartość mod N.
  4. Po losowaniu seed jest jawny. Strona `/verify/<id>` przelicza wszystko w przeglądarce.

## Leaderboard

Kick nie dostarcza danych o obrotach z kasyna. Dane wpisujesz w panelu admina (lub podłączasz API partnera kasyna w `PUT /api/admin/leaderboard`).
