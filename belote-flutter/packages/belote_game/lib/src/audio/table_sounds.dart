import 'dart:async';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';

/// Each is a clip in `assets/belote/`.
enum SoundCue { deal, draw, bid }

/// Plays the table's sounds. Audio is decoration: a blocked or missing player never affects the game.
class TableSounds {
  final Map<SoundCue, AudioPlayer> _effects = {};

  static final _files =
      AudioCache(prefix: 'packages/belote_game/assets/belote/');

  void play(SoundCue cue) => unawaited(
      _start(_effects[cue] ??= AudioPlayer()..audioCache = _files, cue.name));

  Future<void> _start(AudioPlayer player, String clip) async {
    try {
      await player.stop();
      await player.play(AssetSource('$clip.wav'));
    } catch (error) {
      debugPrint('Belote sound $clip failed: $error');
    }
  }

  void dispose() {
    for (final player in _effects.values) {
      unawaited(player.dispose().catchError((Object _) {}));
    }
    _effects.clear();
  }
}
