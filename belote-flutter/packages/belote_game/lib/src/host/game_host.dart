import 'package:flutter/widgets.dart';

import '../models/game_launch_config.dart';

abstract interface class GameHost {
  Future<String?> getIdToken({bool forceRefresh = false});

  Widget buildAvatar(BuildContext context, String userId, String? avatarKey);

  Future<void> onGameFinished(String gameId);

  Future<void> onLeaveRequested(String gameId, GameViewerRole role);

  void onReturnToLobby();
}

class StandaloneGameHost implements GameHost {
  const StandaloneGameHost({required this.playerId, this.onReturn});

  final String playerId;
  final VoidCallback? onReturn;

  @override
  Future<String?> getIdToken({bool forceRefresh = false}) async =>
      'dev:$playerId';

  @override
  Widget buildAvatar(BuildContext context, String userId, String? avatarKey) {
    return Container(
      width: 40,
      height: 40,
      decoration:
          const BoxDecoration(color: Color(0xFFB91C2B), shape: BoxShape.circle),
      alignment: Alignment.center,
      child: Text(userId.isEmpty ? '?' : userId.substring(0, 1).toUpperCase()),
    );
  }

  @override
  Future<void> onGameFinished(String gameId) async {}

  @override
  Future<void> onLeaveRequested(String gameId, GameViewerRole role) async {}

  @override
  void onReturnToLobby() => onReturn?.call();
}
