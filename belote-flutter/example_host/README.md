# Belote example host

A second host that embeds `belote_game` with its own theme, navigation and `GameHost`.

```sh
flutter run -d web-server --web-port 8090 \
  --dart-define=BACKEND=http://localhost:3020 --dart-define=GAME_ID=<id> --dart-define=PLAYER_ID=north
```

Get a `GAME_ID` from `npm run dev:launch` in `belote-backend`.
