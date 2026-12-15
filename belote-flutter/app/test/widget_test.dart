import 'package:belote_standalone/lobby_flow.dart';
import 'package:belote_standalone/main.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  for (final size in const [Size(1280, 800), Size(390, 844)]) {
    testWidgets('opens a table or joins one at $size', (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(const BeloteStandaloneApp());
      await tester.pump();

      expect(find.text('New table'), findsOneWidget);
      expect(find.text('Open tables'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('target-2000')));
      await tester.tap(find.text('Private table'));
      await tester.pump();
      expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
          isTrue);
      expect(
          tester
              .getSemantics(find.byKey(const ValueKey('target-2000')))
              .flagsCollection
              .isSelected
              .toString(),
          contains('isTrue'));
      expect(tester.takeException(), isNull);
    });

    testWidgets('the waiting room shows who sits where at $size',
        (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
          home: LobbyWaitingPage(
        backend: Uri.parse('http://localhost:1'),
        playerId: 'b',
        playerName: 'Bea',
        lobby: const {
          'id': 'x',
          'ownerId': 'a',
          'status': 'WAITING',
          'targetScore': 2000,
          'passcode': '4821',
          'players': [
            {'id': 'a', 'name': 'Adam', 'seat': 0},
            {'id': 'b', 'name': 'Bea', 'seat': 1},
            {'id': 'bot-1', 'name': 'Bot Lina', 'seat': 3, 'isBot': true},
          ],
          'swaps': [
            {'from': 'a', 'to': 'b'}
          ],
        },
      )));
      await tester.pump();
      Offset at(String name) => tester.getCenter(find.text(name));
      expect(at('Bea').dx, greaterThan(at('Adam').dx));
      expect(at('Bot Lina').dx, lessThan(at('Adam').dx));
      expect(at('Empty').dy, lessThan(at('Adam').dy), reason: 'across');
      expect(find.text('YOU'), findsOneWidget);
      expect(find.byTooltip('Sit here'), findsNWidgets(2),
          reason: 'empty and bot');
      expect(find.byTooltip('Ask to swap seats'), findsOneWidget);
      expect(find.text('Adam wants to swap seats with you'), findsOneWidget);
      expect(find.byTooltip('Remove Bot Lina'), findsNothing,
          reason: 'only the host can');
      expect(find.text('Code 4821'), findsOneWidget);
      expect(find.text('Waiting for the host'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('the host can remove bots at $size', (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
          home: LobbyWaitingPage(
        backend: Uri.parse('http://localhost:1'),
        playerId: 'a',
        playerName: 'Adam',
        lobby: const {
          'id': 'x',
          'ownerId': 'a',
          'status': 'WAITING',
          'targetScore': 1000,
          'players': [
            {'id': 'a', 'name': 'Adam', 'seat': 0},
            {'id': 'bot-1', 'name': 'Bot Lina', 'seat': 1, 'isBot': true},
            {'id': 'b', 'name': 'Bea', 'seat': 2},
            {'id': 'bot-2', 'name': 'Bot Sami', 'seat': 3, 'isBot': true},
          ],
        },
      )));
      await tester.pump();
      expect(find.byTooltip('Remove Bot Lina').hitTestable(), findsOneWidget);
      expect(find.byTooltip('Remove Bot Sami').hitTestable(), findsOneWidget);
      expect(find.byTooltip('Remove Bea'), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    });
  }
}
