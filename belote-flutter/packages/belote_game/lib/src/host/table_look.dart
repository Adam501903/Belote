// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../audio/table_sounds.dart';
import '../models/game_snapshot.dart';

/// Where the table is on its canvas. Seats count from the viewer, in play order: bottom, right, top, left.
typedef TableSpace = ({
  Rect body,
  List<({String playerId, Rect bounds})> seats,
  String? activePlayerId,
  bool viewerTurn,
});

typedef SeatView = ({
  String playerId,
  String name,
  int cardCount,
  bool active,
  bool connected,

  /// The picture goes above the name instead of beside it.
  bool stacked,
});

typedef ResultView = ({
  List<({String playerId, String name, bool bot, int team})> players,
  List<int> scores,
  int winnerTeam,
});

typedef TableFrame = ({
  GameSnapshot snapshot,

  /// The game's score per team. Unlike the snapshot's, it waits until the last cards have left the table.
  List<int> scores,

  /// Players whose connection dropped.
  Set<String> offlinePlayerIds,

  /// Asks before leaving the table.
  VoidCallback onLeave,
});

/// The host's own components, in place of this package's. Anything left out keeps the package's look.
class TableLook {
  const TableLook({
    this.background,
    this.frame,
    this.openingRoll,
    this.table,
    this.seat,
    this.clock,
    this.controls,
    this.confirmLeave,
    this.results,
    this.onSound,
    this.action,
    this.buttonShape,
  });

  final WidgetBuilder? background;

  /// Goes around the whole table, for the host's side panels and buttons. The table then has no leave button, and shows
  /// the game's score only if asked to.
  final Widget Function(BuildContext context, TableFrame frame,
      Widget Function({required bool showScore}) table)? frame;

  /// Covers the table while the players roll for the first deal. Without it the server rolls for this player.
  final Widget Function(
          BuildContext context, GameSnapshot snapshot, VoidCallback onRoll)?
      openingRoll;
  final Widget Function(BuildContext context, TableSpace space)? table;

  /// Another player: picture, name and card count.
  final Widget Function(BuildContext context, SeatView seat)? seat;

  /// The time left for a turn; [progress] goes from 1 to 0.
  final Widget Function(int seconds, double progress)? clock;

  /// Sits beside the leave button in place of the sound switch.
  final WidgetBuilder? controls;

  final Future<bool> Function(BuildContext context)? confirmLeave;

  /// The end of a game that cannot be replayed from the table.
  final Widget Function(BuildContext context, ResultView result,
      Future<void> Function() onLeave)? results;

  /// Plays the table's sounds. The package then opens no audio player of its own.
  final void Function(SoundCue cue)? onSound;

  /// The main buttons' color, and the shape of all of them.
  final Color? action;
  final OutlinedBorder? buttonShape;
}

/// Hands the look to the widgets of the table.
class TableLookScope extends InheritedWidget {
  const TableLookScope({super.key, required this.look, required super.child});

  final TableLook look;

  static TableLook of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<TableLookScope>()?.look ??
      const TableLook();

  @override
  bool updateShouldNotify(TableLookScope old) => old.look != look;
}
