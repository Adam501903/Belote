import 'dart:async';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';

import '../models/card_view.dart';
import '../models/game_snapshot.dart';

enum SoundCue { deal, draw, bid }

/// What is said at the table between two snapshots, in order. Each is a clip in `assets/belote/`.
List<String> spokenLines(GameSnapshot before, GameSnapshot next) {
  if (next.handNumber != before.handNumber) {
    // The fourth pass deals the cards again at once.
    return [if (before.phase == 'BIDDING' && before.misdeal == null) 'pass'];
  }
  return [
    for (final bid in next.bids.skip(before.bids.length))
      bid.kind == 'bid' ? 'bid_${bid.points}_${bid.suit}' : bid.kind,
    if (_cuts(before, next)) 'cut',
    for (final (seat, player) in next.players.indexed)
      if (player.belote > before.players[seat].belote)
        player.belote == 2 ? 'rebelote' : 'belote',
  ];
}

/// Every clip [spokenLines] can ask for.
final List<String> voiceClips = [
  for (final points in [for (var p = 90; p <= 180; p += 10) p, capot])
    for (final suit in suitOrder) 'bid_${points}_$suit',
  'pass',
  'contre',
  'surcontre',
  'cut',
  'belote',
  'rebelote',
];

/// Whether a trump was just played on another suit.
bool _cuts(GameSnapshot before, GameSnapshot next) {
  final trump = next.contract?.suit;
  // The cards of a claim are not played one by one.
  if (trump == null || next.claim != null) return false;
  final plays = next.trick.isEmpty
      ? next.lastTrick?.plays ?? const <PlayView>[]
      : next.trick;
  if (plays.isEmpty || plays.first.card.suit == trump) return false;
  final known = {
    for (final play in [...before.trick, ...?before.lastTrick?.plays]) play.card
  };
  return plays
      .any((play) => play.card.suit == trump && !known.contains(play.card));
}

/// Plays the table's sounds. Audio is decoration: a blocked or missing player never affects the game.
class TableSounds {
  final Map<SoundCue, AudioPlayer> _effects = {};

  /// Made when something is first said, so a muted table needs no audio at all.
  AudioPlayer? _voice;
  final List<String> _lines = [];
  bool _speaking = false;
  bool _disposed = false;

  static final _files =
      AudioCache(prefix: 'packages/belote_game/assets/belote/');

  void play(SoundCue cue) => unawaited(
      _start(_effects[cue] ??= AudioPlayer()..audioCache = _files, cue.name));

  /// Says [lines] after whatever is being said, so that voices never talk over each other.
  void say(List<String> lines, {Duration after = Duration.zero}) {
    _lines.addAll(lines);
    // Someone coming back to the tab should not hear everything they missed.
    if (_lines.length > 4) _lines.removeRange(0, _lines.length - 4);
    if (!_speaking && _lines.isNotEmpty) unawaited(_speak(after));
  }

  /// Muted: nothing more is said.
  void hush() {
    _lines.clear();
    unawaited(_voice?.stop().catchError((Object _) {}));
  }

  Future<void> _speak(Duration after) async {
    _speaking = true;
    final voice = _voice ??= AudioPlayer()..audioCache = _files;
    await Future<void>.delayed(after);
    while (_lines.isNotEmpty && !_disposed) {
      // Leaving the table closes the stream before a clip ends, which is no error.
      final finished =
          voice.onPlayerComplete.first.then((_) {}, onError: (Object _) {});
      if (await _start(voice, _lines.removeAt(0))) {
        // Longer than any clip, in case the end is never reported.
        await finished.timeout(const Duration(milliseconds: 2500),
            onTimeout: () {});
      }
    }
    _speaking = false;
  }

  Future<bool> _start(AudioPlayer player, String clip) async {
    try {
      await player.stop();
      await player.play(AssetSource('$clip.wav'));
      return true;
    } catch (error) {
      debugPrint('Belote sound $clip failed: $error');
      return false;
    }
  }

  void dispose() {
    _disposed = true;
    _lines.clear();
    for (final player in [
      ..._effects.values,
      if (_voice case final voice?) voice
    ]) {
      unawaited(player.dispose().catchError((Object _) {}));
    }
    _effects.clear();
  }
}
