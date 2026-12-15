import 'package:belote_game/belote_game.dart';
import 'package:material_ui/material_ui.dart';

/// A second, deliberately different host for the game package: its own theme, navigation and GameHost adapter,
/// and nothing from the standalone app. ElBat7a's integration needs the same three things.
///
/// ```sh
/// flutter run -d web-server --web-port 8090 \
///   --dart-define=BACKEND=http://localhost:3022 --dart-define=GAME_ID=<id> --dart-define=PLAYER_ID=alice
/// ```
void main() {
  const backend = String.fromEnvironment(
    'BACKEND',
    defaultValue: 'http://localhost:3020',
  );
  const gameId = String.fromEnvironment('GAME_ID');
  const playerId = String.fromEnvironment('PLAYER_ID', defaultValue: 'alice');
  runApp(
    ExampleHostApp(
      launch: GameLaunchConfig(
        gameId: gameId,
        backendOrigin: Uri.parse(backend),
        viewerId: playerId,
        viewerName: playerId,
        role: GameViewerRole.player,
      ),
      host: ExampleHost(token: 'dev:$playerId'),
    ),
  );
}

/// The adapter a host implements. ElBat7a's version returns a Firebase ID token and its own avatar widget.
class ExampleHost implements GameHost {
  ExampleHost({required this.token});

  final String? token;
  final List<String> events = [];
  VoidCallback? returnToLobby;

  @override
  Future<String?> getIdToken({bool forceRefresh = false}) async => token;

  @override
  Widget buildAvatar(BuildContext context, String userId, String? avatarKey) =>
      CircleAvatar(child: Text(userId.isEmpty ? '?' : userId[0].toUpperCase()));

  @override
  Future<void> onGameFinished(String gameId) async =>
      events.add('finished:$gameId');

  @override
  Future<void> onLeaveRequested(String gameId, GameViewerRole role) async =>
      events.add('leave:$gameId');

  @override
  void onReturnToLobby() {
    events.add('returned');
    returnToLobby?.call();
  }
}

class ExampleHostApp extends StatelessWidget {
  const ExampleHostApp({super.key, required this.launch, required this.host});

  final GameLaunchConfig launch;
  final ExampleHost host;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Example host',
      theme: ThemeData(colorSchemeSeed: Colors.indigo),
      home: Builder(
        builder: (context) => Scaffold(
          appBar: AppBar(title: const Text('Example host lobby')),
          body: Center(
            child: FilledButton(
              onPressed: () {
                final navigator = Navigator.of(context);
                host.returnToLobby = navigator.pop;
                navigator.push(
                  MaterialPageRoute<void>(
                    builder: (_) => BeloteScreen(launch: launch, host: host),
                  ),
                );
              },
              child: const Text('Open Belote'),
            ),
          ),
        ),
      ),
    );
  }
}
