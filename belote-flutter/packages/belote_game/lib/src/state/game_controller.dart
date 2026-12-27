import 'dart:async';

import 'package:flutter/foundation.dart';

import '../data/game_socket_client.dart';
import '../host/game_host.dart';
import '../models/card_view.dart';
import '../models/game_launch_config.dart';
import '../models/game_snapshot.dart';

enum ConnectionPhase { connecting, connected, reconnecting, failed }

class GameController extends ChangeNotifier {
  GameController({required this.launch, required this.host});

  final GameLaunchConfig launch;
  final GameHost host;
  GameSocketClient? _client;
  GameSnapshot? snapshot;
  ConnectionPhase connectionPhase = ConnectionPhase.connecting;
  String? errorMessage;

  /// Set when the server removed this player: they left, perhaps from another tab.
  String? kickedReason;

  /// False when the server refused the seat for good (not a member, game gone), so retrying cannot help.
  bool canRetry = true;
  final Set<String> offlinePlayerIds = {};
  int _snapshotReceivedAtMs = 0;
  bool _disposed = false;

  /// Seconds left before the AFK timeout, using the server clock so a wrong device clock doesn't matter.
  int? get secondsToDeadline {
    final current = snapshot;
    final deadline = current?.turnDeadlineMs;
    if (current == null || deadline == null) return null;
    final serverNow = current.serverTimeMs +
        (DateTime.now().millisecondsSinceEpoch - _snapshotReceivedAtMs);
    final remaining = ((deadline - serverNow) / 1000).ceil();
    return remaining < 0 ? 0 : remaining;
  }

  Future<void> connect() async {
    if (launch.role != GameViewerRole.player) {
      _setFailure('Spectator access is not enabled for this game.');
      return;
    }
    try {
      final token = await host.getIdToken();
      if (_disposed) return;
      if (token == null || token.isEmpty) {
        _setFailure(
            'Your sign-in session has expired. Return to the host and sign in again.');
        return;
      }
      _client?.dispose();
      _client = GameSocketClient(
        launch: launch,
        getToken: host.getIdToken,
        onSnapshot: _acceptSnapshot,
        onStatus: (connected) {
          connectionPhase = connected
              ? ConnectionPhase.connected
              : ConnectionPhase.reconnecting;
          _notify();
        },
        onError: (message) {
          errorMessage = message;
          _notify();
        },
        onJoinRejected: (code, message) {
          canRetry = code != 'FORBIDDEN' && code != 'NOT_FOUND';
          _setFailure(message);
        },
        onKicked: (reason) {
          kickedReason = reason;
          _notify();
        },
        onPresence: (playerId, online) {
          online
              ? offlinePlayerIds.remove(playerId)
              : offlinePlayerIds.add(playerId);
          _notify();
        },
      )..connect();
    } catch (error) {
      _setFailure('Unable to connect to the table: $error');
    }
  }

  /// Rolls the die for the first deal.
  void roll() {
    final current = snapshot;
    if (current == null || !current.canRoll) return;
    errorMessage = null;
    _client?.roll(current.revision);
    _notify();
  }

  void bid(String kind, {int? points, String? suit}) {
    final current = snapshot;
    if (current?.legalBids == null) return;
    errorMessage = null;
    _client?.bid(kind, current!.revision, points: points, suit: suit);
    _notify();
  }

  void play(CardView card) {
    final current = snapshot;
    if (current == null || !current.legalCards.contains(card)) return;
    errorMessage = null;
    _client?.play(card, current.revision);
    _notify();
  }

  /// Puts all this player's cards down for every remaining trick.
  void claim() {
    final current = snapshot;
    if (current == null || !current.canClaim) return;
    errorMessage = null;
    _client?.claim(current.revision);
    _notify();
  }

  void continueGame() {
    final current = snapshot;
    if (current?.phase != 'HAND_COMPLETE' || current!.self.ready) return;
    errorMessage = null;
    _client?.continueGame(current.revision);
    _notify();
  }

  /// Back from being suspended for inactivity.
  void resume() {
    final current = snapshot;
    if (current == null || !current.self.suspended) return;
    errorMessage = null;
    _client?.resume(current.revision);
    _notify();
  }

  /// Restart (owner) or Ready (others), then back to the lobby's waiting room for the rematch.
  Future<void> rematch() async {
    errorMessage = null;
    _notify();
    try {
      await _client?.rematch();
    } catch (error) {
      errorMessage = error is StateError ? error.message : '$error';
      _notify();
      return;
    }
    host.onReturnToLobby();
  }

  Future<void> leave() async {
    if (kickedReason != null || connectionPhase == ConnectionPhase.failed) {
      // Already off the table (or never seated): just go back.
      host.onReturnToLobby();
      return;
    }
    try {
      await _client?.leaveGame();
    } catch (error) {
      errorMessage = 'The table could not confirm your exit: $error';
      _notify();
    }
    await host.onLeaveRequested(launch.gameId, launch.role);
    host.onReturnToLobby();
  }

  void _acceptSnapshot(GameSnapshot next) {
    if (_disposed || next.revision <= (snapshot?.revision ?? -1)) return;
    if (next.selfPlayerId != launch.viewerId ||
        (launch.matchId != null && next.matchId != launch.matchId)) {
      _setFailure(
          'The game server returned a snapshot for a different player.');
      return;
    }
    if (snapshot == null) offlinePlayerIds.addAll(next.offlinePlayerIds);
    final justEnded =
        next.phase == 'GAME_OVER' && snapshot?.phase != 'GAME_OVER';
    snapshot = next;
    _snapshotReceivedAtMs = DateTime.now().millisecondsSinceEpoch;
    errorMessage = null;
    if (justEnded) {
      unawaited(host.onGameFinished(launch.gameId).then<void>(
        (_) {},
        onError: (Object error) {
          errorMessage = 'Host session release failed: $error';
          _notify();
        },
      ));
    }
    _notify();
  }

  void _setFailure(String message) {
    connectionPhase = ConnectionPhase.failed;
    errorMessage = message;
    _notify();
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _client?.dispose();
    super.dispose();
  }
}
