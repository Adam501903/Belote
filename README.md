# Belote contrée for ElBat7a

Four-player contrée with the imposed undercut, to 1000 or 2000 points. Built to [GAME_DEVELOPMENT_GUIDE.md](./GAME_DEVELOPMENT_GUIDE.md):

- [belote-backend/](./belote-backend/): the rules and game server (NestJS, Socket.IO).
- [belote-flutter/](./belote-flutter/): the embeddable table (`packages/belote_game`), a standalone app and a second host that proves it embeds.

The rules are in [GAME_RULES.md](./belote-backend/docs/GAME_RULES.md) and the API in [PROTOCOL.md](./belote-backend/docs/PROTOCOL.md).

## Play locally

```sh
cd belote-backend
cp .env.example .env     # then set INTERNAL_API_SECRET, and empty PLATFORM_URL_DEV to turn reporting off
npm ci && npm run build && npm start       # http://localhost:3020
```

```sh
cd belote-flutter/app
flutter run -d web-server --web-port 8090  # http://localhost:8090
```

Create a lobby, pick 1000 or 2000 points, fill the empty seats with bots, and start. To play with people, they join the lobby from other tabs or devices, each with a **different player ID**. The 1st and 3rd to join are partners.

## Checks

```sh
cd belote-backend && npm run lint && npm run build && npm test
cd belote-flutter/packages/belote_game && flutter analyze && flutter test
cd belote-flutter/app && flutter analyze && flutter test && flutter build web
cd belote-flutter/example_host && flutter analyze && flutter test && flutter build web
```
