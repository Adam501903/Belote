# Integration handover

The Flutter side is in [`belote-flutter/docs/INTEGRATION.md`](../../belote-flutter/docs/INTEGRATION.md). Placeholders are deliberate: the ElBat7a maintainer assigns them.

```yaml
game:
  slug: belote
  display_name: Belote
  platform_game_type_id: 9
  rulebook: docs/GAME_RULES.md
  player_counts: [4]
  teams: true   # roster order: players 1 and 3 against players 2 and 4
  score_direction: higher
  rounds_per_match: hands until a team reaches targetScore
  config_schema: "gameConfig: { targetScore?: 1000 | 2000, turnTimeoutSeconds?: integer 10-300 }; afkPreset and voteKickEnabled are ignored; other keys are rejected"
  config_defaults: { targetScore: 1000, turnTimeoutSeconds: 30 }
capabilities: { spectators: false, bots: [one level], practice: true, tournaments: false }
backend:
  repository: ./belote-backend
  runtime: Node.js >=22 (tested with 26.15.0)
  install_command: npm ci
  start_command: npm run build && npm run start
  test_command: npm test
  backend_origin_env: GAME_BACKEND_URL_DEV / GAME_BACKEND_URL_PROD
  platform_base_url_env: PLATFORM_URL_DEV / PLATFORM_URL_PROD (chosen by CURRENT_ENV; required in production)
  initialize_path: /api/games/initialize
  health_paths: [/health/live, /health/ready]
  socket_path: /socket.io
  socket_namespace: /
  protocol_version: 1
  protocol_document: docs/PROTOCOL.md
  persistence: process memory
  restart_policy: a restart loses games in play; they are never given a winner
  scaling_model: single process only
  settlement_reconciliation: POST /api/games/internal/settlements and /settlements/retry
flutter:
  repository: ./belote-flutter
  flutter_version: 3.50.3
  package_name: belote_game
  exported_entrypoint: lib/belote_game.dart
  screen_constructor: BeloteScreen({required launch, required host, look})  # look: the host's own table, seats, music button and sounds
  standalone_command: cd app && flutter run -d web-server --web-port 8090
  test_command: flutter test (package, app and example_host)
  supported_platforms: [web]
  orientation: portrait and landscape
  locales: [en]
  asset_manifest: THIRD_PARTY_NOTICES.md
verification:
  test_report: .github/workflows/ci.yml runs lint, builds and all tests
  two_client_demo: test/gateway.spec.ts plays a hand with four socket clients, one reconnecting
  embedded_host_demo: belote-flutter/example_host
known_limitations:
  - one bot level; botDifficulty normal and hard play the same
  - the lobby's AFK tolerance is ignored; the turn limit and stand-in bot apply instead
  - no spectators, tournaments, ranked stats or durable recovery
  - a player who leaves is replaced by a bot and cannot return to that match
  - English text only
  - reports are tested against the local stub, not the real platform
  - web only; native builds are untested
```
