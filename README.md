# ZEPHYR.VIP

Strona streamera: miesięczny leaderboard, giveaway'e z logowaniem przez Kick, blokada "jedna wygrana na miesiąc" i losowania provably fair.

## Struktura

- `server.js`: serwer HTTP, API, SQLite, OAuth Kick, szablony stron.
- `views/`: podstrony (`home`, `leaderboard`, `giveaways`, `partners`, `winners`, `fair-play`, `faq`, `verify`, `terms`, `privacy`, `admin`). Wspólny układ jest w `views/partials/` (`head`, `header`, `footer`, `elig`) i wstawiany przez `<!--#include nazwa-->`. Nazwa marki to `{{BRAND}}`.
- `public/`: `styles.css` (motyw strony), `admin.css` (panel), `app.js`, `verify.js`, `admin.js`, ikony (`icons.svg`), grafiki (`img/`), fonty (`fonts/`, Inter i Space Grotesk na licencji OFL).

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

## Wdrożenie w Coolify

1. **Projekt → New Resource → Public/Private Repository** (dla prywatnego repo dodaj GitHub App albo Deploy Key), wybierz `Kirens92/zephyr-vip`, gałąź `main`.
2. **Build Pack: Dockerfile**. **Ports Exposes: `3000`**.
3. **Domains:** wpisz `https://twoja-domena.vip` (Coolify wystawi certyfikat Let's Encrypt).
4. **Environment Variables** (Runtime):
   `NODE_ENV=production`, `BASE_URL=https://twoja-domena.vip`, `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, `ADMIN_TOKEN` (np. `openssl rand -hex 32`), opcjonalnie `BRAND_NAME`, `KICK_CHANNEL`, `SITE_TIMEZONE`.
5. **Persistent Storage:** dodaj Volume Mount z docelową ścieżką `/app/data` (baza SQLite i wgrane logo). Bez tego dane znikną przy każdym deployu.
6. **Deploy.** Po starcie wejdź na `/admin` i zaloguj się tokenem.
7. W panelu Kick (dev.kick.com) ustaw Redirect URI: `https://twoja-domena.vip/auth/kick/callback`.

Aplikacja ma działać jako **jedna replika** (SQLite, limity żądań w pamięci).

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
