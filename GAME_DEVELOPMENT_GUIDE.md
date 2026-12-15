# ElBat7a game development and integration guide

Build a complete multiplayer board game as **an independent backend server and an independent Flutter frontend**. The frontend must run on its own for development and also expose a reusable game module that we can embed in ElBat7a. Integration should require configuration, registration, and a small platform adapter rather than rewriting your rules or screens.

This guide is based on the game and platform source in this workspace, reviewed on 13 December 2026. It is both a contributor specification and a handover template. Replace `<game_slug>`, `<GameName>`, and `<GAME_TYPE_ID>` with your game's values. The ElBat7a maintainer assigns the numeric game type ID and deployment URLs.

**Contract labels:** **Current** means behavior present in the inspected implementation. **Required for new games** means a delivery requirement established by this guide. **Proposed** means a recommended interface that is not a shared SDK or platform feature today. Do not assume existing games implement every recommendation here.

## 1. What you must deliver

Deliver these components in separate repositories, or clearly separated projects with independent builds:

1. `<game_slug>-backend`: an authoritative multiplayer game server, runnable without the ElBat7a frontend.
2. `<game_slug>-flutter`: a Flutter application containing a reusable game package and a standalone development shell.
3. Versioned API and Socket.IO documentation, JSON examples, automated tests, and an integration manifest.
4. Local setup instructions, safe `.env.example` files, deployment instructions, and an asset/license inventory.

The game must be playable end to end by multiple independent clients. A local-only board, a frontend simulation, or screens that require importing the entire ElBat7a application do not satisfy this delivery.

The standalone shell can provide a basic developer match launcher, account selection, and mock platform services. Production lobby creation, account management, ranking, currency, chat, and navigation belong to ElBat7a.

## 2. Architecture and ownership

```mermaid
flowchart LR
  H[ElBat7a Flutter host] --> P[Platform backend]
  P -->|signed initialize / status / abandon| G[Independent game backend]
  H --> M[Embedded Flutter game module]
  D[Standalone development shell] --> M
  M -->|Firebase authenticated HTTP and Socket.IO| G
  G --> E[Rules engine and game store]
  G -->|signed results / heartbeat / exit| P
```

| Component | Owns |
| --- | --- |
| ElBat7a platform backend | Accounts, game catalog, lobbies, match records, active session reservations, ratings, rewards, tournament orchestration, spectator discovery |
| Game backend | Rules, dealing/randomness, turn and phase transitions, legality, game clocks, reconnect policy, bots, private views, outcome calculation |
| Flutter game module | Board rendering, input, animations, sound, display of authoritative state, reconnect UI |
| Flutter host adapter | Token access, backend URL, platform chat/avatar/theme services, session hooks, navigation |
| Standalone shell | Development login, launching test matches, implementing the same host adapter locally |

**Required for new games:** the game backend must not write directly into the platform database. The Flutter module must not own platform login, global navigation, or a second implementation of platform lobbies.

### Current launch flow

1. The platform locks the lobby and captures its player roster.
2. It creates a numeric `matchId`, enrolls human participants, and reserves active sessions.
3. It sends a signed request to the game's `POST /api/games/initialize` endpoint.
4. The game server returns its own string `gameId`.
5. The platform registers active sessions and spectator discovery when enabled, then returns launch information to clients.
6. Flutter opens the corresponding game screen and connects directly to the game backend.
7. The game server sends authoritative player-specific state and reports lifecycle events back to the platform.

Initialization failures trigger platform cleanup, including deletion of a game that was created before a later launch step failed. Your deletion endpoint must support that compensation.

### Keep these identifiers distinct

| Identifier | Type | Meaning |
| --- | --- | --- |
| `gameTypeId` / catalog `gameId` | integer | Which game, assigned by the platform |
| `matchId` | integer | One platform match record |
| backend `gameId` / `gameBackendId` / `gameInstanceId` | string | One instance running on your server |
| player `id` / `playerId` / `userUid` | string | Firebase UID for a human; a platform-issued identity for a bot |
| `lobbyId` | string | Platform lobby; not your backend game ID |

The name `gameId` is overloaded in existing APIs. Use explicit names inside your implementation and preserve the required wire names at adapter boundaries. Never invent a numeric catalog ID or reuse another game's ID. Existing platform mappings include Makina 1, Chkobba 2, Chess 3, El-Douar 4, Rami 5, Dominoes 6, Zarbeya 7, and Pablo 8; this is context, not an allocation mechanism.

## 3. Complete the game brief first

Commit `docs/GAME_RULES.md` using this outline before building screens:

```markdown
# <GameName> rules
- Game slug and proposed display name:
- Rulebook source and chosen local/regional variant:
- Allowed player counts and team/seat assignment:
- Board/deck/piece inventory:
- Initial setup and who starts:
- Phases, legal actions, and transition conditions:
- Public information, private information, and temporary reveals:
- Turn order, simultaneous actions, interrupts, and action priority:
- Turn deadlines, disconnect grace, and AFK consequences:
- Round completion versus whole-match completion:
- Scoring direction, ties, draws, and winner placement:
- Abandonment, cancellation, and insufficient-player behavior:
- Configurable rules, defaults, allowed values, and limits:
- Spectator visibility policy:
- Bot support and information available to bots:
- At least three worked game sequences and edge cases:
```

Every ambiguous rule needs a written decision and a matching rules test. Define invariants such as piece conservation, no duplicate cards, legal seat counts, monotonic revisions, and terminal games accepting no further moves.

## 4. Backend template

### Stack and layout

**Current:** inspected game servers use TypeScript/NestJS with HTTP and Socket.IO. Dominoes separates its rules engine, DTOs, security helpers, and platform synchronization; Chkobba and Rami also have focused rules and bot modules. Pablo additionally uses Prisma-backed state. Storage is not uniform across games.

**Required for new games:** use TypeScript/NestJS and Socket.IO unless a different stack is agreed with the maintainer. Pin and record a compatible runtime/toolchain and commit the lockfile. Match the chosen reference project's supported dependency versions; this guide does not prescribe the latest release.

```text
<game_slug>-backend/
  src/
    main.ts
    app.module.ts
    config/                     # typed configuration and startup checks
    auth/                       # Firebase and internal request guards
    health/
    game/
      game.module.ts
      game.controller.ts        # HTTP transport only
      game.gateway.ts           # Socket.IO transport only
      game.service.ts           # orchestration and serialized commands
      dto/                      # runtime validation for both transports
      domain/
        game.types.ts
        rules.ts                # pure legal-action and transition functions
        scoring.ts
        projections.ts          # player and spectator views
      storage/                  # game store and recovery implementation
      bots/                     # strategies and turn orchestration
    platform/
      platform.client.ts        # signatures, timeouts, error parsing
      platform-sync.service.ts  # lifecycle/result mapping and retries
  test/
  docs/
    GAME_RULES.md
    PROTOCOL.md
    INTEGRATION.md
  .env.example
  package.json
  <package-manager-lockfile>
```

Controllers and gateways authenticate and validate, then call the same application service. They must not contain separate rules implementations. The rules engine must not depend on sockets, HTTP, Firebase, Flutter, wall-clock timers, or platform APIs.

Inject a clock and seeded random source for tests. Production randomness comes from the server; clients never select a shuffle seed or authoritative die result. Keep private seeds out of public views.

### Game state and command processing

Use a typed state machine. Adapt phases to the game; distinguish `ROUND_ENDED` from `GAME_ENDED` if the game spans rounds. Store at least instance ID, match ID, roster, rules/configuration, current phase, authoritative board/private state, deadlines, revision, and finalization status.

Process every command in this order:

1. Authenticate identity and validate payload shape and size.
2. Verify game membership, role, active seat, phase, turn, and legality.
3. Serialize the command with other moves, bot decisions, timeouts, and abandonment for that instance.
4. Apply exactly one valid transition and increment the revision.
5. Persist the committed transition and any required outgoing lifecycle work.
6. Send each recipient their permitted projection.

Do not hold a game lock while waiting on slow platform HTTP requests. Use an outbox or an equivalent persisted delivery queue for those effects. All externally callable paths must enter the same serialization boundary; JavaScript being single-threaded does not prevent races across `await` calls.

**Proposed command envelope for new games:**

```ts
type Command<T> = {
  gameId: string;
  playerId: string;       // checked against authenticated UID
  actionId: string;       // client-created unique ID for retry deduplication
  expectedRevision: number;
  payload: T;
};

type CommandReply =
  | { success: true; actionId: string; revision: number }
  | { success: false; actionId: string; code: string; message: string };
```

Scope deduplication to game and authenticated actor; reuse of an action ID with a different payload is an error. Return the recorded acknowledgement for duplicate delivery. Define how concurrent commands are resolved for games with simultaneous actions; do not reject an otherwise valid simultaneous action merely because another independent action advanced a global revision. Document that concurrency policy in `PROTOCOL.md`.

### Private state is a backend responsibility

Implement explicit `projectForPlayer(state, uid)` and `projectForSpectator(state)` functions. Construct allowlisted output objects. Never serialize internal state and ask Flutter to hide opponents' cards.

Apply projections consistently to HTTP reads, initialization responses, socket sync, move events, reconnect, game logs, replay data, errors, and end screens. Initialization data can be forwarded to the whole lobby, so return only a public bootstrap snapshot there, or omit `gameState` and let each player fetch their private view after authentication.

Spectators must follow the game's documented visibility policy. A spectator cannot choose a player's UID to gain that player's hand. Temporary reveals expire on the server. Bots receive an observation consistent with the agreed information rules rather than unrestricted internal state.

## 5. Platform-to-game HTTP contract

**Current:** game services expose `/api/games/...`; the platform appends `/api/games/initialize` to a backend origin. Use an origin such as `http://localhost:3010`, without an extra `/api`, for the registered game backend URL.

### Initialize

`POST /api/games/initialize` — internal HMAC authentication, not a player token.

```json
{
  "matchId": 123,
  "players": [
    {"id": "firebase-uid-a", "name": "Player A", "avatar": "avatar-key"},
    {"id": "firebase-uid-b", "name": "Player B", "avatar": "avatar-key"}
  ],
  "allowSpectating": false,
  "gameConfig": {}
}
```

Return HTTP 200 with:

```json
{
  "success": true,
  "data": {
    "gameId": "opaque-backend-instance-id",
    "matchId": 123
  }
}
```

`data.gameState` may contain a safe public bootstrap snapshot. The platform also accepts some legacy top-level responses, but new games must use the nested shape above.

Validate positive integer `matchId`, distinct nonempty player IDs, supported player counts, bounded names/avatars, teams, and every configuration value. Apply defaults on the server. Reject unsupported configuration; do not silently turn a requested variant into another game.

**Required for new games:** repeated initialization for the same `matchId` and equivalent normalized roster/config returns the same instance; a conflicting request is rejected. Reserve the idempotency key atomically so simultaneous initialization requests cannot create duplicate games.

**Current compatibility detail:** the regular lobby supplies `botDifficulty: "normal" | "hard"` for bots and may omit `isBot`. Do not require `isBot: true` to recognize platform bots. Never let a player-facing endpoint turn arbitrary UIDs into bots. Some game DTOs also accept `idempotencyKey` and `tournamentContext`; these are optional extensions, not fields guaranteed on every lobby launch.

### Lifecycle and state routes

Implement these routes and document exact response DTOs:

| Route | Authentication | Behavior |
| --- | --- | --- |
| `POST /api/games/initialize` | Internal HMAC | Create or retrieve the instance for a platform match |
| `POST /api/games/:gameId/internal-status` | Internal HMAC | Return `success`, `rejoinable`, and `gameEnded` |
| `POST /api/games/:gameId/internal-abandon` | Internal HMAC | Body `{playerId, reason}`; apply authoritative exit |
| `DELETE /api/games/:gameId` | Internal HMAC | Idempotent launch rollback/cleanup; stop timers and remove state |
| `GET /api/games/:gameId/state` | Firebase bearer | Return requesting player's projection after membership checks |
| `GET /api/games/:gameId/spectator-state` | Firebase bearer | Only when spectator access is authorized; return spectator projection |

The first four follow the current platform integration pattern. State route names vary among existing games; the last two are the new-game baseline and must match your Flutter adapter.

For a missing instance, `internal-status` should return `{ "success": true, "rejoinable": false, "gameEnded": true }`. For an active instance, return `rejoinable: true, gameEnded: false`; terminal instances return the opposite. The body on status requests is an explicitly signed JSON object, normally `{}`.

The abandonment response should include `success`, `ended`, `gameEnded`, and `redirectToLobby`, with `winnerId` and safe `data` when applicable. Declare exactly what each flag means for games that continue after one player exits. A duplicate abandon must not award results again. Transport disconnect and deliberate abandonment must remain separate operations.

Additional move, draw, pass, ready, and next-round routes are game-specific. Authenticate them and use the same command processor as Socket.IO. Do not add public game initialization for the standalone shell; its launcher runs on the trusted development side.

## 6. Authentication and validation

### Human clients

**Current:** HTTP uses `Authorization: Bearer <Firebase ID token>`. Socket.IO uses `auth: { token: <Firebase ID token> }`; the inspected Dominoes gateway also accepts a bearer header.

Verify tokens with Firebase Admin against the agreed Firebase project. Derive human identity from the verified token. Any supplied `playerId`, path ID, query ID, or spectator ID must match that identity as appropriate. Authentication alone does not prove game membership or permission to read a view.

The platform launch response currently contains an `authToken` field. **Do not treat this as a Firebase ID token** or use it as a substitute for verified identity. The Flutter adapter obtains a real Firebase ID token from the host.

### Internal requests

**Current HMAC format:**

```ts
import { createHmac } from 'node:crypto';

function internalHeaders(body: unknown, secret: string) {
  const timestamp = Date.now().toString(); // Unix milliseconds
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${JSON.stringify(body)}`)
    .digest('hex');
  return {
    'Content-Type': 'application/json',
    'x-internal-timestamp': timestamp,
    'x-internal-signature': signature,
  };
}
```

Sign the same object representation that the receiver sees as `request.body`, preserving JSON property order. The current verifier allows timestamps within five minutes of server time and compares signatures using a timing-safe comparison. Synchronize server clocks.

**Bodyless request trap:** `${JSON.stringify(undefined)}` becomes the string `undefined`; it does not become `{}`. For a bodyless GET, match the receiving guard's parsed body. For POST/DELETE requests that sign `{}`, send `{}` too, or deliberately coordinate the sender and receiver representation. Add interoperability fixtures for both cases.

This legacy signature covers timestamp and body, not method/path, and allows repeated requests within the time window. Use TLS, trusted service networking, authorization, and operation idempotency. Do not silently change the signing algorithm on one side.

**Required for new games:** refuse production startup if `INTERNAL_API_SECRET` or Firebase credentials are missing. Some current guards permit unsigned requests when no secret is configured; this fallback is not the new-game production policy. Keep all internal secrets and signing code on trusted servers, never inside Flutter or browser bundles.

### Runtime input checks

Use Nest `ValidationPipe` with `whitelist`, `forbidNonWhitelisted`, and `transform`; validate Socket.IO DTOs explicitly as well. TypeScript interfaces alone provide no runtime validation. Bound arrays, strings, nesting, board coordinates, numeric values, payload bytes, and request rates. Rate-limit joins separately from moves. Return safe stable errors without stack traces or private state.

## 7. Socket.IO protocol

**Current reference:** Dominoes uses `join-game`, `reconnect-game`, `join-as-spectator`, `leave-game`, `leave-spectator`, and `game-state-sync`. Other games have their own action names. There is no universal game protocol package yet.

**Required for new games:** publish a versioned event table in `docs/PROTOCOL.md`. Specify namespace, Socket.IO path, auth payload, request/response JSON, acknowledgement behavior, error codes, ordering, and whether every event contains a full view or a delta. Socket.IO is not a raw WebSocket protocol.

Use these names as the baseline unless a documented adapter maps them:

| Direction | Event | Purpose |
| --- | --- | --- |
| Client → server | `join-game` | `{gameId, playerId}`; verified participant joins and receives own snapshot |
| Client → server | `reconnect-game` | Reattach during the permitted grace period and fetch a fresh view |
| Client → server | `join-as-spectator` | `{gameId, spectatorId}`; verify spectator permissions |
| Client → server | Game-specific action | Typed command, validated by the server |
| Client → server | `leave-game` / `leave-spectator` | Explicit role-specific leave; document whether it abandons |
| Server → client | `game-state-sync` | Authoritative recipient-specific snapshot |
| Server → client | `game-ended` | Safe final outcome; no duplicate settlement |
| Server → client | `player-disconnected` / `player-reconnected` | Presence and reconnect UI |
| Server → client | `player-exited` / `redirect-to-lobby` | Authoritative permanent exit/navigation signal |
| Server → client | `move-error` / `error` | Safe failure; proposed new payload `{code, message, actionId?}` |

**Proposed snapshot shape:**

```json
{
  "protocolVersion": 1,
  "gameId": "opaque-backend-instance-id",
  "matchId": 123,
  "revision": 18,
  "phase": "PLAYING",
  "serverTimeMs": 1797120000000,
  "turnDeadlineMs": 1797120040000,
  "currentPlayerId": "firebase-uid-a",
  "players": [],
  "board": {},
  "self": {},
  "legalActions": []
}
```

`self` contains only the recipient's private data and is absent for spectators. Define the actual nested schemas; `{}` above is a placeholder. Include complete fixtures for an initial turn, midgame, round end, match end, spectator, and reconnect.

Full snapshots are the simplest baseline for board games. If using deltas, include sequence/base revisions and implement snapshot recovery after gaps. Cosmetic events must not become the only record of a move. A disconnected client must recover without replaying animations or resubmitting already accepted moves.

## 8. Clocks, disconnects, and recovery

The backend owns deadlines and timeout actions. Send absolute UTC epoch milliseconds plus server time; Flutter derives the displayed countdown. Client clock changes, app backgrounding, or stopped animations must not alter the actual deadline.

Document turn length, reconnect grace, first-connect grace for players who never arrive, AFK strikes, strike reset policy, timeout fallback, and when a player is permanently removed. Any delayed callback must verify game phase, actor, and a turn/generation token before acting. Clear timers at terminal state, deletion, and shutdown.

Handle these explicitly: two sockets for one UID, rapid refresh, old socket disconnecting after replacement, duplicate joins, a move racing timeout, abandon racing final move, and reconnect after grace expires. One tab closing must not mark a still-connected second tab permanently absent. Restoring a socket must not restore a forfeited seat.

Choose and document one storage/restart policy:

- **Recoverable:** persist state, revisions, deadlines, deduplication/finalization records, and pending platform work. On restart, restore valid games, reconcile expired deadlines once, and resume heartbeats.
- **Nonrecoverable:** a restart cancels lost games and reconciles platform sessions/matches using an agreed cancellation policy. Never record a random winner because the process restarted.

Some existing games use local snapshots and boot-time `purge-by-backend`. Do not copy those together without defining reconciliation: purging platform sessions for games you have just restored breaks rejoin. Backend-wide purge is unsafe when several replicas share a URL. Single-process memory or local files also require an explicit single-instance deployment restriction; sticky sockets alone do not coordinate game state across replicas.

## 9. Game-to-platform lifecycle contract

**Current:** the inspected platform has no global `/api` prefix. `PLATFORM_URL` is its base URL, commonly `http://localhost:3000` locally. This differs from game URLs, which expose `/api/games`. Confirm deployment proxy prefixes in configuration rather than adding `/api` by habit.

All callbacks below use internal HMAC authentication. These routes and payloads are based on Dominoes' platform sync implementation and the platform controllers:

| Method and platform path | Body / purpose |
| --- | --- |
| `POST /game-sessions/game-heartbeat/bulk` | `{gameBackendIds: ["instance-id"]}`; keep active games registered |
| `POST /stats/internal/games/<GAME_TYPE_ID>/results` | Stats payload below |
| `POST /matches/:matchId/finish` | `{results: [...], statsAlreadyProcessed: true}` after successful separate stats processing |
| `POST /game-sessions/end` | `{gameBackendId: "instance-id"}`; release completed sessions |
| `POST /game-sessions/player-exit` | `{userId, reason}`; `ABANDON`, `AFK_KICK`, or `DISCONNECT` |
| `POST /matches/player-exit` | `{userUid, exitReason, matchId}`; record match participant exit |
| `POST /spectating/games/:gameId/status` | Finished status, with winner metadata where applicable |
| `POST /spectating/games/:gameId/spectators/:spectatorId/release` | `{}`; release a spectator |
| `POST /game-sessions/purge-by-backend` | `{backendUrl}`; only for an agreed nonrecoverable startup reconciliation |

Dominoes sends heartbeats every 30 seconds. Include all states that the platform should still consider active, including round transitions when appropriate. Coordinate any different interval with platform session expiry. Do not use client heartbeats as proof that the game server still has a valid instance.

### Result payloads

Stats submission example; replace the placeholder ID before sending:

```json
{
  "gameId": "<GAME_TYPE_ID: replace with integer>",
  "gameInstanceId": "opaque-backend-instance-id",
  "matchId": 123,
  "players": [
    {"userUid": "firebase-uid-a", "placement": 1, "isWinner": true, "isDraw": false},
    {"userUid": "firebase-uid-b", "placement": 2, "isWinner": false, "isDraw": false}
  ],
  "kFactor": 20,
  "validated": true,
  "timestamp": "2026-12-13T12:00:00.000Z",
  "initiator": "<game_slug>-game-server"
}
```

The actual `gameId` must be a JSON number and match the route's game type ID. Each stats entry requires `userUid`, positive `placement`, and `isWinner`; `isDraw` and `teamId` are optional. The platform DTO also supports optional `coins` and `computedDelta`, and an optional top-level `useComputedDeltas`. Do not compute rating/currency changes independently without an agreed policy. The platform response uses `results` for per-player updates; map it explicitly instead of assuming it has the same shape as your request's `players`.

Match finish uses a different player result shape:

```json
{
  "results": [
    {"userUid": "firebase-uid-a", "result": "win", "score": 42, "placement": 1},
    {"userUid": "firebase-uid-b", "result": "lose", "score": 17, "placement": 2}
  ],
  "statsAlreadyProcessed": true
}
```

Valid match `result` values are `win`, `lose`, and `draw`; optional fields include `teamId` and `exitReason`. Define whether a higher or lower game score is better and how team results and tied placements are represented. Whole-match scoring is separate from individual round scoring.

### Finalization must survive failures

**Required for new games:** freeze the outcome once and persist a settlement record keyed by game instance/match. Track stats submission, match completion, session release, and spectator completion independently. Retry failed steps with bounded request timeouts, exponential backoff and jitter; expose exhausted work for reconciliation. Reuse the same outcome and identifiers across retries.

If submitting stats separately, set `statsAlreadyProcessed: true` only after confirmed success. A network timeout can mean the platform accepted a request but the response was lost: confirm and test receiver-side deduplication rather than assuming retries cannot double-count. Coordinate missing platform idempotency with the maintainer before enabling ranked play. Validate each endpoint's response schema as well as its HTTP status; for example, match finish returns `message` and `match`, rather than a universal `success` field.

Do not block a finished board indefinitely because the platform is unavailable, and do not silently discard pending settlement. Platform failure must not allow more moves after the outcome is final.

**Practice/bots:** current lobbies mark bot matches as practice, and Dominoes skips ranked result submission for practice. New games must define practice handling with the maintainer, exclude synthetic bot UIDs from human stats/rewards, and still complete the match/session lifecycle. Tournament support remains disabled until separately tested and certified.

## 10. Flutter template: independent now, embeddable later

### Package boundary

Recommended delivery layout:

```text
<game_slug>-flutter/
  packages/<game_slug>_game/
    pubspec.yaml
    lib/
      <game_slug>_game.dart       # intentionally small public export surface
      src/
        integration/            # launch config and host interfaces
        models/                 # immutable typed protocol models
        data/                   # repository and transport adapter
        state/                  # provider/controller and reducers
        screens/
        widgets/
        theme/
        audio/
    assets/<game_slug>/
    test/
  app/
    pubspec.yaml                # path dependency on reusable package
    lib/main.dart               # Firebase setup and development launcher
    integration_test/
  docs/INTEGRATION.md
```

The standalone app may have `main()`, Firebase initialization, and `MaterialApp`; the reusable package must not require any of them. It must render beneath ElBat7a's existing app, navigator, providers, theme, and localization.

**Current:** Dominoes, Chess, and other games live under `Bat7a/lib/<game>/`; Dominoes uses `integration_seams.dart` for auth/network/audio/lifecycle hooks, and its screen accepts `gameId`, `playerId`, `playerName`, `initialGameData`, and `isSpectator`. These modules still import host-specific services. Use their behavior as a reference while replacing those direct dependencies with injected interfaces in new standalone work.

### Proposed public Dart interface

This is a design template to implement in your package, **not an existing ElBat7a SDK**:

```dart
import 'package:flutter/widgets.dart';

enum GameViewerRole { player, spectator }

class GameLaunchConfig {
  const GameLaunchConfig({
    required this.gameTypeId,
    required this.matchId,
    required this.gameId,
    required this.backendOrigin,
    required this.viewerId,
    required this.viewerName,
    required this.role,
    this.initialPublicState,
  });

  final int gameTypeId;
  final int matchId;
  final String gameId;
  final Uri backendOrigin;
  final String viewerId;
  final String viewerName;
  final GameViewerRole role;
  final Map<String, Object?>? initialPublicState;
}

abstract interface class GameHost {
  Future<String?> getIdToken({bool forceRefresh = false});
  Widget buildAvatar(BuildContext context, String userId, String? avatarKey);
  Future<void> onGameFinished(String gameId);
  Future<void> onLeaveRequested(String gameId, GameViewerRole role);
  void onReturnToLobby();
}

// Export your concrete widget with this constructor boundary:
// GameScreen({required GameLaunchConfig launch, required GameHost host});
```

Provide a real `StandaloneGameHost` and document the small `ElBat7aGameHost` adapter required at integration. Add optional chat, sound preferences, theme, telemetry, or localization hooks only as the game needs them. Do not pass `BuildContext` into transport or domain code.

Use the launch URL supplied by the host; a compile-time URL is only a standalone fallback. Support a fresh launch, rejoin with no cached state, and spectator launch. Treat bootstrap data as untrusted/incomplete until the authenticated snapshot arrives. A package integration should need a path dependency, asset registration where necessary, a screen route, and a host adapter.

### State and UI practices

- Use immutable, typed snapshot and action models; decode dynamic JSON at the transport boundary. Reject malformed or incompatible protocol data with a recoverable screen.
- Keep widgets focused on rendering and user intent. A provider/controller owns connection state, pending actions, authoritative snapshots, and error handling. `ChangeNotifier`/Provider matches existing examples; keep the chosen approach local to the package.
- Show connecting, synchronizing, playing, reconnecting, round result, final result, forbidden, and instance-expired states explicitly. Disable actions until membership and snapshot sync succeed.
- The server decides legality and outcomes. Client-side hints may improve interaction but cannot commit scores, move opponents, extend turns, or award currency.
- Display pending actions and reconcile with accepted snapshots. Never resend an uncertain move with a new action ID after reconnect.
- Apply snapshots in revision order. Reject data belonging to another game and ignore delayed callbacks after disposal or a newer launch.
- Separate board geometry/layout from game rules. Support small touch screens and desktop/web, text scaling, safe areas, keyboard/focus where relevant, and readable hit targets.
- Localize user-facing strings; allow Arabic/RTL and English without embedding text in board art. Identify any orientation restriction and test it.
- Respect host mute/reduced-motion preferences. Do not let animation completion or sound playback control gameplay or clocks.
- Scope listeners to the game instance. Dispose timers, subscriptions, providers, audio, and controllers according to ownership. Remove only listeners owned by your module.

### Socket lifecycle lessons from current games

Dominoes explicitly removes old listeners when moving between lobby and game and uses `forceNew` when creating a replacement connection to avoid reusing a disposed cached Socket.IO manager. These are real integration concerns.

Create/connect once per owned session, refresh the token on authentication failure, reconnect with the current identity, and request a new snapshot. Do not register duplicate handlers on every widget rebuild or reconnect. A shared socket can be reused only under a clear ownership model; disposing a shared platform socket must not break lobby/chat services.

The current Flutter app declares `socket_io_client: ^2.0.3+1`, while Dominoes' Node server declares Socket.IO 4.x. Treat those as inspected versions, not proof that arbitrary upgrades are compatible. Verify the selected client/server pair against the actual host, including Flutter web, transport fallback, reconnect, and expired tokens. Coordinate upgrades rather than forcing changes across the whole app.

### Assets and dependencies

Namespace files and sound keys by game. For a reusable package, load package assets using the package name (`package:` for Flutter assets and the appropriate package asset key for audio). Prove asset loading both in the standalone shell and a second host app. List asset directories and fonts in the correct `pubspec.yaml`.

Record licenses and attribution for art, fonts, music, and rulebook excerpts. Avoid global font/theme overrides, hardcoded production hosts, `package:bat7a/...` imports inside the reusable package, and `dart:io` in code required on web. Keep native/plugin dependencies minimal and document platform setup. Firebase options and privileged credentials must never be bundled together.

## 11. Local development and configuration

Commit examples containing placeholders only:

```dotenv
# Backend example; selected unused port, not an allocated production address
PORT=3010
CURRENT_ENV=dev
NODE_ENV=development
PLATFORM_URL_DEV=http://localhost:3000
PLATFORM_URL_PROD=https://<platform-host>
GAME_BACKEND_URL_DEV=http://localhost:3010
GAME_BACKEND_URL_PROD=https://<game-host>
INTERNAL_API_SECRET=<local-development-secret>
FIREBASE_PROJECT_ID=<agreed-firebase-project>
GOOGLE_APPLICATION_CREDENTIALS=<local-path-to-service-account-json>
```

`GAME_BACKEND_URL_*` above is a proposed generic key for your project; existing integrations use game-specific keys such as `DOMINO_BACKEND_URL_*`. Map your keys explicitly in `INTEGRATION.md`. The platform needs its own game-specific URL resolver. `CURRENT_ENV=prod` and `NODE_ENV=production` serve different purposes in current code; set both correctly in production.

Your README must provide exact commands from a clean checkout:

1. Install the documented Node/package-manager and Flutter/Dart toolchains; install locked dependencies.
2. Copy example environment files and configure a test Firebase project or documented emulator setup.
3. Start a local platform stub or the platform backend, then your game backend.
4. Use a trusted Node development launcher to sign initialization and create a match fixture. Keep its secret server-side.
5. Start two Flutter clients with different valid identities and join the returned backend game ID.
6. Play a complete game, refresh/reconnect, and inspect lifecycle requests received by the stub.

Include a stub that verifies signatures and records callbacks, supports a deliberate failure/timeout mode, and serves realistic result responses. Distinguish stub-only endpoints from actual platform endpoints. A fake Firebase identity mode must be explicitly development-only and impossible to enable in production; prefer the Firebase emulator when practical.

Document emulator/device networking: `localhost` on a physical phone is that phone, so use a reachable development host address. Record your Flutter launch defines, Socket.IO origin/path, browser CORS configuration, and any HTTPS requirements. Do not put `INTERNAL_API_SECRET` in Dart defines or Flutter `.env` assets.

## 12. Code quality, tests, and CI

### Practices

Use strict TypeScript, descriptive domain names, small transport handlers, explicit return types at public boundaries, and typed errors. Avoid `any` in domain/protocol code. Keep configuration validation centralized; distinguish invalid input, forbidden actions, unavailable instances, and dependency failures. Never catch an exception only to hide settlement failure.

Format/lint both projects. Keep generated files reproducible, commit required generated outputs or document generation commands, and avoid unrelated refactors. Add comments explaining rule decisions, privacy constraints, and race handling rather than narrating obvious code.

### Required verification

| Layer | Minimum meaningful coverage |
| --- | --- |
| Rules | Setup, all action types, illegal moves, every phase transition, round/match scoring, draws, ties, invariants |
| Visibility | Own hand visible; opponents' secrets absent; spectator policy; temporary reveal expiry; no leaks in events/errors |
| Identity | Missing/expired token, UID spoofing, nonmember reads, spectator actions, forged bot identity, invalid internal signature |
| Lifecycle | Duplicate initialization, conflicting initialization, rollback delete, duplicate abandon, heartbeat, finalization |
| Concurrency | Move versus timeout, simultaneous commands where supported, duplicate action, final move versus exit, stale bot task |
| Recovery | Refresh, reconnect grace, first-connect failure, duplicate tabs, restart policy, stale timers |
| Platform | Exact callback schemas/HMAC, failed results request, response lost after acceptance, retries without duplicate rewards |
| Flutter | Model fixtures, connection states, move intent, stale state handling, disposal, player and spectator screens |
| End to end | At least two authenticated clients complete a game against the real game backend; reconnect one midgame |

Use deterministic seeds and fake clocks for rules/timer tests. Add randomized legal-play simulations where they meaningfully expose conservation or deadlock bugs. Bots, if delivered, must finish supported game variants without privileged information or invalid moves.

CI must run the project's real install, lint/type checks, backend tests/build, Flutter analysis/tests, and Flutter web build. Supply the exact commands and passing output in the handover; do not document scripts that do not exist. A second minimal Flutter host must import the game package and render the screen without the standalone app's globals.

## 13. Deployment and operations

Expose a lightweight liveness endpoint and readiness reflecting whether initialization can be accepted. Bind the configured port on `0.0.0.0`, support process termination and graceful shutdown, and document storage volumes/migrations if needed. Use TLS and a reverse proxy that supports Socket.IO upgrades and the configured polling transport.

Validate allowed browser origins for HTTP and Socket.IO separately. Record maximum payload size, active-game capacity, timeout values, retention/cleanup, and the scaling model. Keep slow bot search off the request path or bound its execution time.

Log structured instance/match/action identifiers and safe error codes. Track active games, join/auth failures, reconnects, timeouts, action latency, heartbeat failures, pending settlements, and settlement age. Never log tokens, signatures, secrets, complete private hands, or service-account JSON. State snapshots need access controls and a retention policy.

Document deployment, rollback, restart recovery, and how an operator retries/reconciles failed settlement. Do not claim multi-replica support until cross-instance ownership, atomic transitions, timers, and callback delivery are tested.

## 14. Integration work inside ElBat7a

The contributor supplies an isolated game and a precise handover; the maintainer performs or reviews platform registration. **Current:** integration is distributed across explicit maps, routes, and release flags. A standalone package is not automatically discovered just because its backend implements initialization.

| Area | What integration must do | Current reference |
| --- | --- | --- |
| Catalog | Allocate game type ID; add catalog/seed data and game metadata | `bat7a-backend/src/games/` and existing seed/migration tooling |
| Backend routing | Add URL helpers, game name/URL mappings, supported player counts and config validation | `bat7a-backend/src/config/env.helper.ts`, `src/lobbies/lobbies.service.ts` |
| Lobby behavior | Register allowed configuration, seat/team rules, bot policy, supported capabilities | Platform lobby service/models and Flutter lobby provider |
| Sessions | Verify rejoin/status/abandon/rollback work with the new backend | `bat7a-backend/src/game-sessions/` |
| Results | Verify outcome mapping, practice exclusions, idempotency, stats/rewards policy | `bat7a-backend/src/stats/`, `src/matches/` |
| Spectating | Register discovery and authorized joins/leaves only if supported | `bat7a-backend/src/spectating/` |
| Flutter networking | Configure game backend URL and implement host adapter | `Bat7a/lib/config/environment.dart`, existing integration seams |
| Flutter routing | Add normal launch, rejoin, and spectator routes, including deferred loading where used | `Bat7a/lib/screens/home_screen.dart` |
| Flutter catalog/release | Add title/art/rules/lobby options and release visibility | `Bat7a/lib/config/release_features.dart`, `lib/lobbies/`, existing game catalog UI |
| Shared presentation | Connect avatars, chat, themes, sounds, game backgrounds and optional pets | `Bat7a/lib/games/shared/` and host feature services |
| Tournaments | Add capabilities and launch/result mapping only after certification | `bat7a-backend/src/tournaments/game-capability.registry.ts`, `tournament-launch.service.ts` |
| Deployment | Add service configuration, proxy/CORS, health checks, secrets and monitoring | Existing deployment setup for the selected reference game |

Search for the selected reference game's ID and slug across the host before calling integration complete; mappings also appear in analytics, game selection, validation, and spectator presentation. Add focused tests for the newly registered branches. Do not copy a game's numeric ID, backend port, scoring assumptions, or allowed player counts blindly.

## 15. Handover manifest template

Include this filled out in `docs/INTEGRATION.md`:

```yaml
game:
  slug: <game_slug>
  display_name: <GameName>
  platform_game_type_id: <assigned-by-maintainer>
  rulebook: docs/GAME_RULES.md
  player_counts: []
  teams: false
  score_direction: <higher-or-lower>
  rounds_per_match: <policy>
  config_schema: <file>
  config_defaults: {}
capabilities:
  spectators: false
  bots: []
  practice: false
  tournaments: false
backend:
  repository: <url-or-path>
  revision: <commit>
  runtime: <exact-toolchain>
  install_command: <command>
  start_command: <command>
  test_command: <command>
  backend_origin_env: <key>
  platform_base_url_env: <key>
  initialize_path: /api/games/initialize
  health_paths: []
  socket_path: /socket.io
  socket_namespace: /
  protocol_version: 1
  protocol_document: docs/PROTOCOL.md
  persistence: <implementation>
  restart_policy: <recover-or-cancel>
  scaling_model: <single-instance-or-tested-alternative>
  settlement_reconciliation: <instructions>
flutter:
  repository: <url-or-path>
  revision: <commit>
  flutter_version: <exact-version>
  dart_version: <exact-version>
  package_name: <game_slug>_game
  exported_entrypoint: lib/<game_slug>_game.dart
  screen_constructor: <signature>
  standalone_command: <command>
  test_command: <command>
  supported_platforms: []
  orientation: <policy>
  locales: []
  host_adapter: <file-and-required-hooks>
  asset_manifest: <file>
  dependency_setup: <file>
verification:
  test_report: <file>
  two_client_demo: <recording-or-instructions>
  embedded_host_demo: <path-and-command>
  known_limitations: []
```

Include safe sample environment files, complete protocol fixtures, supported configuration examples, asset licenses, a short gameplay recording, and a list of exact platform edits still needed. State unsupported capabilities plainly rather than exposing buttons that fail at runtime.

## 16. Acceptance checklist

- [ ] Independent backend and independent Flutter app build from clean checkouts.
- [ ] A reusable Flutter package works inside a second host app through injected services.
- [ ] Rules and variants are written down and covered by meaningful tests.
- [ ] Signed initialization works with the current platform payload and is idempotent.
- [ ] All human identity comes from verified Firebase tokens; membership is enforced.
- [ ] No private information leaks through any read, event, log, reconnect, or bootstrap path.
- [ ] Moves, deadlines, bots, exits, and settlement are authoritative and race-safe.
- [ ] Refresh/rejoin, first-connect timeout, duplicate tabs, and restart behavior are demonstrated.
- [ ] Platform results, match completion, heartbeat, exits, and session release are verified.
- [ ] Platform failures leave recoverable pending work and do not duplicate rankings/rewards.
- [ ] Bot/practice, spectator, and tournament capabilities match the manifest.
- [ ] Flutter assets, responsiveness, localization, audio preferences, and disposal are verified.
- [ ] Tests, analysis, production builds, and the two-client end-to-end scenario pass.
- [ ] Deployment, rollback, monitoring, licenses, and integration instructions are delivered.

## 17. Source references for contributors with workspace access

These files ground the current contracts above; they are references rather than a requirement to copy entire implementations:

- [Platform launch orchestration](bat7a-backend/src/lobbies/lobbies.service.ts)
- [Platform session reconciliation](bat7a-backend/src/game-sessions/game-sessions.service.ts)
- [Platform result DTOs](bat7a-backend/src/stats/dto/game-results.dto.ts)
- [Platform HMAC guard and signing helper](bat7a-backend/src/stats/guards/internal-auth.guard.ts)
- [Tournament capabilities](bat7a-backend/src/tournaments/game-capability.registry.ts)
- [Dominoes HTTP routes](dominoes-backend/src/game/game.controller.ts) and [initialization DTOs](dominoes-backend/src/game/dto/initialize-body.dto.ts)
- [Dominoes Socket.IO gateway](dominoes-backend/src/game/game.gateway.ts)
- [Dominoes platform callbacks](dominoes-backend/src/game/platform-sync.service.ts) and [signed HTTP client](dominoes-backend/src/game/platform-sync.client.ts)
- [Dominoes rules](dominoes-backend/src/game/engine/domino-rules.ts)
- [Chkobba rules](chkobba-backend/src/game/game.rules.ts) and [bot observation boundary](chkobba-backend/src/game/bots/chkobba-bot-observation.ts)
- [Rami domain modules](rummy-backend/src/game/domain/game-rules.ts) and [visibility tests](rummy-backend/src/game/tests/view-masking.spec.ts)
- [Pablo initialization and viewer projection](pablo-backend/src/game/game.controller.ts)
- [Flutter Dominoes host seams](Bat7a/lib/domino/integration_seams.dart), [provider](Bat7a/lib/domino/providers/domino_provider.dart), and [screen](Bat7a/lib/domino/pages/domino_game_page.dart)
- [Flutter routing/rejoin/spectator entry points](Bat7a/lib/screens/home_screen.dart), [environment](Bat7a/lib/config/environment.dart), and [release flags](Bat7a/lib/config/release_features.dart)
