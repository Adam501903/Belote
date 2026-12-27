# Protocol v1

Socket.IO 4 on the default path and namespace, `auth: { token }`. HTTP uses `Authorization: Bearer <token>`. Tokens are Firebase ID tokens; `dev:<player-id>` works only with `DEV_AUTH_ENABLED=true` outside production. Every message carries a full snapshot for its recipient, never a delta.

## HTTP

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/games/initialize` | HMAC | `{matchId, players[4]{id,name,isBot?,botDifficulty?: normal\|hard}, allowSpectating?: false, gameConfig?: {targetScore?: 1000\|2000, turnTimeoutSeconds?: 10–300}}`. Defaults 1000 and 30. Either bot field makes a bot, and both levels play the same. `gameConfig.afkPreset` and `voteKickEnabled` are accepted and ignored. Idempotent per match; a different roster, order or config is 409. Returns `{success, data: {gameId, matchId}}` |
| `POST /api/games/:gameId/internal-status` | HMAC | `{}` → `{success, rejoinable, gameEnded}` |
| `POST /api/games/:gameId/internal-abandon` | HMAC | `{playerId, reason?}`: a bot takes that player's seat for good. Repeating it changes nothing |
| `DELETE /api/games/:gameId` | HMAC | `{}`. Idempotent rollback |
| `POST /api/games/internal/settlements`, `…/settlements/retry` | HMAC | Pending and exhausted platform reports; requeue the exhausted ones |
| `GET /api/games/:gameId/state` | Player | Own snapshot |
| `GET /api/games/:gameId/spectator-state` | Player | Always 403: spectating is not supported |
| `POST /api/games/:gameId/bid`, `/card`, `/claim` | Player | Same bodies as `place-bid`, `play-card` and `claim-rest` |
| `GET /health/live`, `/health/ready` | None | Probes; ready turns 503 during shutdown |

Internal HMAC headers: `x-internal-timestamp` (Unix ms) and `x-internal-signature`, the hex HMAC-SHA256 of `${timestamp}.${JSON.stringify(body)}`.

## Socket events

| Direction | Event | Payload |
|---|---|---|
| → | `join-game`, `reconnect-game` | `{gameId, playerId}`. Ack: the snapshot plus `offlinePlayerIds` |
| → | `roll-dice` | `{actionId, expectedRevision}`: rolls for the first deal, once per round, for the seats in `openingRoll.seats` |
| → | `place-bid` | `{kind: "pass"\|"bid"\|"contre"\|"surcontre", points?, suit?, actionId, expectedRevision}`. `points` and `suit` only for a bid; capot is 500 |
| → | `play-card` | `{suit, rank, actionId, expectedRevision}` |
| → | `claim-rest` | `{actionId, expectedRevision}`: put all cards down for every remaining trick. Only when `self.canClaim` |
| → | `continue-game` | `{actionId, expectedRevision}` after a hand. The next one is dealt once everyone present is ready |
| → | `resume-game` | `{actionId, expectedRevision}`: an away player takes over again |
| → | `leave-game` | `{gameId}`: leaves for good; a bot takes the seat and the game goes on |
| → | `rematch` | `{gameId}` after a lobby game. Owner = reopen the lobby, others = ready |
| ← | `game-state-sync` | Snapshot |
| ← | `game-ended` | Final snapshot |
| ← | `player-exited` | `{playerId, reason: "ABANDON"}`, only to the player who left |
| ← | `player-disconnected`, `player-reconnected` | `{playerId}` |
| ← | `action-accepted` | `{actionId, revision}` |
| ← | `move-error`, `error` | `{code, message, actionId?}` |

Commands are acknowledged with `{success: true, actionId, revision}` or `{success: false, code, message, actionId?}`. Codes: `INVALID_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `STALE_REVISION`, `RATE_LIMITED`, `UNAVAILABLE`, `INTERNAL`.

**Retries:** resending the same `actionId` returns the recorded answer; reusing it with other content is 409. **Concurrency:** a roll, bid or card must carry a revision from its own turn, so a move sent before the turn changed is `STALE_REVISION`, as is a contre sent before the bid it would hit, while others going away or resuming does not invalidate it. Continue and resume ignore the revision.

**Limits:** 16 KB per message, 10 joins per minute and 40 commands per 10 s per socket.

## Snapshot

`protocolVersion`, `gameId`, `matchId`, `practiceMode`, `targetScore`, `revision`, `phase`, `serverTimeMs`, `turnDeadlineMs?` (absent while a bot is to move, and when one person plays with bots in a development game), `handNumber`, `dealerId`, `currentPlayerId?`, and:

- `players[4]` in seat order: `{id, name, team: 0|1, cardCount, belote: 0|1|2, ready, bot?, suspended?, left?}`. `belote` is 1 after "belote" and 2 after "rebelote".
- `openingRoll?`: during `ROLLING`, `{round, seats, rolls: [{seat, value, round}], endsAtMs}`. The server rolls for bots, and at `endsAtMs` for everyone who has not. Seats tied for the highest roll again in the next round; otherwise the highest deals the first hand. No cards are dealt yet, `handNumber` is 0 and `dealerId` means nothing.
- `bids[]`: this hand's `{seat, kind, points?, suit?}`. `contract?`: `{seat, points, suit, multiplier: 1|2|4}`.
- `bidPause?`: a bid was just made and can be contred; the next player's turn has not begun. `legalBids.turn` is false for players who may only contre.
- `misdeal?`: `{seat, suit, cards}` while a cancelled deal is shown. Nobody can act, and the next hand follows by itself.
- `trick[]`: `{seat, card: {suit, rank}}`. `lastTrick?`: `{plays, winner}` with the winner's seat, until the next trick begins. `tricks`, `points` (card points so far this hand) and `scores`: `[team 0, team 1]`. `tricksBySeat`: the tricks each player won.
- `lastHand?`: `{contract, made, cards, points, tricks, beloteTeam?, score}` (`cards` as collected, `points` as counted for the score), kept until the next hand ends. A lost bid ends the hand at once, so `tricks` may add up to less than 8, and the players still hold cards. `history[]` has all of them, oldest first.
- `claim?`: `{seat, good, cards, counter}` once a claim ended the hand, until the next deal. `counter` is empty for a good claim; otherwise it is how the opponents beat it, as `{plays, winner}` tricks ending with the one they take.
- `winnerTeam?`, and `ownerId?` for lobby games.
- `self` (`beloteSuits` are the suits in which 170 and 180 may be bid): `{playerId, hand, legalCards, canClaim, legalBids?: {turn, minPoints?, beloteSuits?, contre, surcontre}}`.

Phases: `ROLLING` (platform matches only, before the first hand), `BIDDING`, `PLAYING`, `HAND_COMPLETE`, `GAME_OVER`. Other players' hands, the deck and who holds the belote are never sent. Real examples are in `docs/fixtures/`; regenerate them with `UPDATE_FIXTURES=1 npm test`. The Flutter tests decode every one.

## Development lobby

`/api/dev/lobbies` exists only when `DEV_AUTH_ENABLED=true` and not in production. It is in memory and not a platform feature.

| Route | Body |
|---|---|
| `GET /` , `GET /:id` | Waiting lobbies; one lobby |
| `POST /` | `{playerId, name, targetScore?: 1000\|2000, isPrivate?}`. Only this response has a private lobby's 4-digit `passcode` |
| `POST /:id/join` | `{playerId, name, passcode?}`. Five wrong codes lock it for a minute |
| `POST /:id/bots` | `{playerId}`: the owner fills the empty seats with bots (`isBot: true` in `players`). Joining a lobby full of bots takes a bot's seat |
| `POST /:id/seat` | `{playerId, seat: 0–3}`. A free or bot's seat is taken at once; a person's seat adds a request to the lobby's `swaps: [{from, to}]`. Your own seat takes the request back |
| `POST /:id/remove-bot` | `{playerId, seat}`: the owner empties a bot's seat |
| `POST /:id/swap` | `{playerId, from, accept}`: the player asked answers |
| `POST /:id/start` | `{playerId}`: the owner, with exactly 4 players |
| `POST /:id/leave` | `{playerId}`. A bot takes the seat. The earliest joiner inherits ownership, and the lobby closes with its last person |

## Reports to the platform

Only for matches made through `initialize`: a heartbeat every 30 s, `player-exit` for a player leaving, then `/matches/:id/finish` and `/game-sessions/end`. Partners share `result`, `score`, `placement` (1 or 2) and `teamId`. `statsAlreadyProcessed` is `false`: the platform rates the match itself from the teams and placements (`score` is only the match score), once per match, and not at all when it started with bots. Bots are left out. A player who left gets `lose` and `exitReason: "ABANDON"` whoever wins, and always loses rating. Failed reports are retried with the identical body; the queue is in memory and lost on restart.
