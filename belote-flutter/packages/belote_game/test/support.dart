import 'dart:convert';
import 'dart:io';

import 'package:belote_game/belote_game.dart';
import 'package:belote_game/src/models/card_view.dart';
import 'package:belote_game/src/models/game_snapshot.dart';
import 'package:belote_game/src/state/game_controller.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Written by the backend from real game states (belote-backend/test/fixtures.spec.ts).
final fixtures = Directory('../../../belote-backend/docs/fixtures');

Map<String, Object?> fixtureJson(String name) =>
    jsonDecode(File('${fixtures.path}/$name.json').readAsStringSync())
        as Map<String, Object?>;

GameSnapshot fixture(String name,
    [void Function(Map<String, Object?> json)? change]) {
  final json = fixtureJson(name);
  change?.call(json);
  return GameSnapshot.fromJson(json);
}

CardView card(String rank, String suit) => CardView(rank: rank, suit: suit);

/// A table without a server: shows whatever snapshot it is given and records the moves made.
class FakeTable extends GameController {
  FakeTable(GameSnapshot first)
      : super(
          launch: GameLaunchConfig(
            gameId: first.gameId,
            backendOrigin: Uri.parse('http://localhost'),
            viewerId: first.selfPlayerId,
            viewerName: first.self.name,
            role: GameViewerRole.player,
            soundEnabled: false,
          ),
          host: StandaloneGameHost(playerId: first.selfPlayerId),
        ) {
    snapshot = first;
    connectionPhase = ConnectionPhase.connected;
  }

  final moves = <String>[];

  void show(GameSnapshot next) {
    snapshot = next;
    notifyListeners();
  }

  @override
  void bid(String kind, {int? points, String? suit}) =>
      moves.add([kind, points, suit].nonNulls.join(' '));

  @override
  void play(CardView card) => moves.add('play $card');

  @override
  void claim() => moves.add('claim');

  @override
  void continueGame() => moves.add('continue');

  @override
  void resume() => moves.add('resume');
}

Future<FakeTable> pumpTable(WidgetTester tester, GameSnapshot first,
    {Size size = const Size(1280, 800)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final table = FakeTable(first);
  addTearDown(table.dispose);
  await tester.pumpWidget(MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(fontFamily: 'Roboto'),
      home: BeloteScreen(
          launch: table.launch, host: table.host, controller: table)));
  await tester.pump();
  return table;
}

/// Pumps frame by frame, so timers and animations interleave as they do on screen.
Future<void> run(WidgetTester tester, int milliseconds) async {
  for (var ms = 0; ms < milliseconds; ms += 20) {
    await tester.pump(const Duration(milliseconds: 20));
  }
}
