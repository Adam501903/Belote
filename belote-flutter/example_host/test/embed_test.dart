import 'package:belote_example_host/main.dart';
import 'package:belote_game/belote_game.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    'the package screen opens inside a different host and hands navigation back to it',
    (tester) async {
      // No token: the screen must show its own error state instead of needing the standalone app's dev login.
      final host = ExampleHost(token: null);
      await tester.pumpWidget(
        ExampleHostApp(
          launch: GameLaunchConfig(
            gameId: 'g-1',
            backendOrigin: Uri.parse('http://localhost:1'),
            viewerId: 'alice',
            viewerName: 'Alice',
            role: GameViewerRole.player,
          ),
          host: host,
        ),
      );

      await tester.tap(find.text('Open Belote'));
      await tester.pumpAndSettle();
      expect(find.byType(BeloteScreen), findsOneWidget);
      expect(
        find.textContaining('sign-in session has expired'),
        findsOneWidget,
      );

      await tester.tap(find.text('BACK'));
      await tester.pumpAndSettle();
      expect(host.events, ['returned']);
      expect(find.byType(BeloteScreen), findsNothing);
      expect(find.text('Open Belote'), findsOneWidget);
    },
  );
}
