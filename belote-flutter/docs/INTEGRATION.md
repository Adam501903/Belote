# Embedding the Belote table

Add a path dependency on `packages/belote_game` and open the screen:

```dart
BeloteScreen(
  launch: GameLaunchConfig(
    gameId: backendGameId,
    matchId: matchId,
    backendOrigin: Uri.parse(gameBackendOrigin),
    viewerId: firebaseUid,
    viewerName: displayName,
    role: GameViewerRole.player,
  ),
  host: ElBat7aBeloteHost(...),
)
```

Implement `GameHost`: `getIdToken` (called on every connect, with `forceRefresh: true` after a rejected token), `buildAvatar`, `onGameFinished`, `onLeaveRequested` and `onReturnToLobby`. `StandaloneGameHost` is for development only. `example_host/` embeds the screen with its own adapter and nothing from the standalone app; use it as the template.

The target score and turn limit are set by the platform's signed `initialize`, not here.

- **Layout:** this player at the bottom, their partner across, play to the right. The table fills the space it gets, in portrait or landscape.
- **Motion:** shuffling, dealing, playing and collecting tricks are worked out from one snapshot to the next; nothing depends on an animation finishing. With the system's reduced-motion setting everything appears at once.
- **Sound:** `launch.soundEnabled` is the starting setting, and the player can mute. Bids, "passe", "je coupe", "contré", "surcontré", "belote" and "rebelote" are spoken in French, one after the other, and a chime marks each bid.
- **Cards:** one widget, `TableCard` in `table_motion.dart`, draws every card. `cardDesign` there switches between the French belote deck (`CardDesign.french`, in `assets/belote/cards/`) and the previous English-style deck of the `playing_cards` package (`CardDesign.classic`).
