import 'dart:async';
import 'dart:convert';

import 'package:belote_game/belote_game.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

class LobbyBrowserPage extends StatefulWidget {
  const LobbyBrowserPage({super.key});

  @override
  State<LobbyBrowserPage> createState() => _LobbyBrowserPageState();
}

class _LobbyBrowserPageState extends State<LobbyBrowserPage> {
  final _backend = TextEditingController(
      text: const String.fromEnvironment('BACKEND',
          defaultValue: 'http://localhost:3020'));
  final _playerId = TextEditingController(text: 'player-1');
  final _playerName = TextEditingController(text: 'Player 1');
  int _targetScore = 1000;
  bool _isPrivate = false;
  List<Map<String, dynamic>> _lobbies = [];
  String? _error;
  bool _busy = false;
  bool _loadingLobbies = false;
  late final Timer _lobbyPoller;

  @override
  void initState() {
    super.initState();
    _refreshLobbies();
    _lobbyPoller =
        Timer.periodic(const Duration(seconds: 5), (_) => _refreshLobbies());
  }

  @override
  void dispose() {
    _lobbyPoller.cancel();
    _backend.dispose();
    _playerId.dispose();
    _playerName.dispose();
    super.dispose();
  }

  Uri? _backendUri() {
    final uri = Uri.tryParse(_backend.text.trim());
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      setState(() => _error = 'Enter a valid backend URL.');
      return null;
    }
    return uri;
  }

  Uri _lobbiesUri(Uri backend, [String? lobbyId, String? action]) =>
      backend.replace(
        path:
            '/api/dev/lobbies${lobbyId == null ? '' : '/$lobbyId'}${action == null ? '' : '/$action'}',
        query: null,
      );

  Future<Map<String, dynamic>> _send(
    Uri uri, {
    Map<String, Object?>? body,
  }) async {
    final response = body == null
        ? await http.get(uri).timeout(const Duration(seconds: 8))
        : await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(body),
            )
            .timeout(const Duration(seconds: 8));
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('The backend returned an invalid response.');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final message = decoded['message'];
      throw StateError(message is String ? message : 'Lobby request failed.');
    }
    return decoded;
  }

  Future<void> _refreshLobbies() async {
    if (_loadingLobbies) return;
    final backend = _backendUri();
    if (backend == null) return;
    setState(() {
      _loadingLobbies = true;
      _error = null;
    });
    try {
      final response = await _send(_lobbiesUri(backend));
      final lobbies = response['lobbies'];
      if (lobbies is! List) {
        throw const FormatException('The backend did not return a lobby list.');
      }
      if (mounted) {
        setState(() {
          _lobbies = lobbies
              .whereType<Map>()
              .map((lobby) => Map<String, dynamic>.from(lobby))
              .toList();
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = 'Could not load lobbies: $error');
    } finally {
      if (mounted) setState(() => _loadingLobbies = false);
    }
  }

  Future<void> _createLobby() async {
    final backend = _backendUri();
    if (backend == null) return;
    final playerId = _playerId.text.trim();
    final name = _playerName.text.trim();
    if (playerId.isEmpty || name.isEmpty) {
      setState(() => _error = 'Enter your player ID and display name.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final lobby = await _send(
        _lobbiesUri(backend),
        body: {
          'playerId': playerId,
          'name': name,
          'targetScore': _targetScore,
          'isPrivate': _isPrivate,
        },
      );
      if (mounted) _openLobby(backend, lobby);
    } catch (error) {
      if (mounted) setState(() => _error = 'Could not open the table: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _joinLobby(Map<String, dynamic> lobby) async {
    final backend = _backendUri();
    if (backend == null) return;
    final playerId = _playerId.text.trim();
    final name = _playerName.text.trim();
    if (playerId.isEmpty || name.isEmpty) {
      setState(() => _error = 'Enter your player ID and display name.');
      return;
    }
    String? passcode;
    if (lobby['isPrivate'] == true) {
      passcode = await _askPasscode();
      if (passcode == null) return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final joined = await _send(
        _lobbiesUri(backend, lobby['id'] as String, 'join'),
        body: {
          'playerId': playerId,
          'name': name,
          if (passcode != null) 'passcode': passcode,
        },
      );
      // They typed it to get in, so keep it: they may need to invite others if they become the host.
      if (mounted) {
        _openLobby(
            backend, {...joined, if (passcode != null) 'passcode': passcode});
      }
    } catch (error) {
      await _refreshLobbies();
      if (mounted) setState(() => _error = 'Could not join the table: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _askPasscode() async {
    final controller = TextEditingController();
    final code = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Private lobby'),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.number,
          maxLength: 4,
          decoration: const InputDecoration(labelText: '4-digit passcode'),
          onSubmitted: (value) => Navigator.of(context).pop(value.trim()),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: const Text('Join'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (code == null) return null;
    if (!RegExp(r'^\d{4}$').hasMatch(code)) {
      setState(() => _error = 'The passcode must be 4 digits.');
      return null;
    }
    return code;
  }

  void _openLobby(Uri backend, Map<String, dynamic> lobby) {
    Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => LobbyWaitingPage(
        backend: backend,
        lobby: lobby,
        playerId: _playerId.text.trim(),
        playerName: _playerName.text.trim(),
      ),
    ));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: _Backdrop(
        child: LayoutBuilder(builder: (context, constraints) {
          final wide = constraints.maxWidth >= 860;
          final create = _newTable();
          final tables = _openTables();
          return SingleChildScrollView(
            padding: EdgeInsets.symmetric(
                horizontal: wide ? 48 : 18, vertical: wide ? 36 : 18),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 1080),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _Banner(wide: wide),
                    SizedBox(height: wide ? 36 : 22),
                    _player(wide),
                    const SizedBox(height: 18),
                    if (_error != null) ...[
                      Text(_error!, style: const TextStyle(color: _pink)),
                      const SizedBox(height: 14),
                    ],
                    wide
                        ? Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(flex: 5, child: create),
                              const SizedBox(width: 40),
                              Expanded(flex: 6, child: tables),
                            ],
                          )
                        : Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              create,
                              const SizedBox(height: 30),
                              tables
                            ],
                          ),
                  ],
                ),
              ),
            ),
          );
        }),
      ),
    );
  }

  Widget _player(bool wide) {
    final fields = [
      _field(_playerName, 'Your name', Icons.person_outline_rounded),
      _field(_playerId, 'Player ID', Icons.badge_outlined),
      _field(_backend, 'Server', Icons.dns_outlined,
          keyboard: TextInputType.url),
    ];
    return wide
        ? Row(
            spacing: 14,
            children: [for (final field in fields) Expanded(child: field)])
        : Column(spacing: 10, children: fields);
  }

  Widget _newTable() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const _Title('New table'),
        const SizedBox(height: 14),
        Row(
          spacing: 14,
          children: [
            Expanded(child: _targetTile(1000, 'Quick game', 'spades')),
            Expanded(child: _targetTile(2000, 'Long game', 'hearts')),
          ],
        ),
        const SizedBox(height: 8),
        SwitchListTile(
          value: _isPrivate,
          onChanged:
              _busy ? null : (value) => setState(() => _isPrivate = value),
          contentPadding: const EdgeInsets.symmetric(horizontal: 4),
          activeThumbColor: _gold,
          title: const Text('Private table',
              style: TextStyle(fontWeight: FontWeight.w700)),
          subtitle: const Text('Friends join with a 4-digit code',
              style: TextStyle(color: _muted, fontSize: 12)),
        ),
        const SizedBox(height: 8),
        _mainButton(_busy ? 'Please wait…' : 'Open the table',
            _busy ? null : _createLobby),
      ],
    );
  }

  Widget _targetTile(int target, String label, String suit) {
    final selected = _targetScore == target;
    return Semantics(
      button: true,
      selected: selected,
      label: '$target points, $label',
      excludeSemantics: true,
      child: InkWell(
        key: ValueKey('target-$target'),
        borderRadius: BorderRadius.circular(10),
        onTap: _busy ? null : () => setState(() => _targetScore = target),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          height: 92,
          padding: const EdgeInsets.all(10),
          // Like a playing card: the suit in two corners, the number in the middle.
          decoration: BoxDecoration(
            color: selected ? Colors.white : const Color(0x14FFFFFF),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
                color: selected ? _gold : Colors.white24,
                width: selected ? 3 : 1),
          ),
          child: Stack(
            children: [
              _suit(suit),
              Align(
                alignment: Alignment.bottomRight,
                child: RotatedBox(quarterTurns: 2, child: _suit(suit)),
              ),
              Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    FittedBox(
                      child: Text('$target',
                          style: TextStyle(
                              color: selected ? _navy : Colors.white,
                              fontSize: 26,
                              height: 1.1,
                              fontWeight: FontWeight.w900)),
                    ),
                    Text(label,
                        style: TextStyle(
                            color: selected ? _navy : _muted,
                            fontSize: 12,
                            fontWeight: FontWeight.w600)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _openTables() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            const Expanded(child: _Title('Open tables')),
            IconButton(
              tooltip: 'Refresh tables',
              onPressed: _loadingLobbies ? null : _refreshLobbies,
              icon: const Icon(Icons.refresh_rounded, color: _gold),
            ),
          ],
        ),
        if (_lobbies.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 26),
            child: Text(
                'Nobody is waiting right now. Open a table: you can play with friends, with bots, or both.',
                style: TextStyle(color: _muted, height: 1.5)),
          )
        else
          for (final lobby in _lobbies) _tableRow(lobby),
      ],
    );
  }

  Widget _tableRow(Map<String, dynamic> lobby) {
    final players = _playersOf(lobby);
    // Bots give up their seat to people.
    final people = players.where((player) => player['isBot'] != true).length;
    final host = players
        .where((player) => player['id'] == lobby['ownerId'])
        .map((player) => player['name'])
        .firstOrNull;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 14),
      decoration: const BoxDecoration(
          border: Border(bottom: BorderSide(color: Colors.white12))),
      child: Row(
        children: [
          SizedBox(
            width: 64,
            child: Text('${lobby['targetScore']}',
                style: const TextStyle(
                    color: _gold, fontSize: 22, fontWeight: FontWeight.w900)),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 6,
              children: [
                Row(
                  spacing: 6,
                  children: [
                    Flexible(
                      child: Text("$host's table",
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w700)),
                    ),
                    if (lobby['isPrivate'] == true)
                      const Icon(Icons.lock_rounded, color: _muted, size: 15),
                  ],
                ),
                Semantics(
                  label: '$people of $_seats seats taken',
                  child: Row(
                    spacing: 5,
                    children: [
                      for (var seat = 0; seat < _seats; seat++)
                        Icon(
                            seat < people
                                ? Icons.circle
                                : Icons.circle_outlined,
                            size: 11,
                            color: seat < people ? _sky : Colors.white30),
                    ],
                  ),
                ),
              ],
            ),
          ),
          FilledButton(
            onPressed:
                _busy || people >= _seats ? null : () => _joinLobby(lobby),
            style: FilledButton.styleFrom(
                backgroundColor: _blue, foregroundColor: Colors.white),
            child: Text(people >= _seats ? 'Full' : 'Join'),
          ),
        ],
      ),
    );
  }
}

class LobbyWaitingPage extends StatefulWidget {
  const LobbyWaitingPage({
    super.key,
    required this.backend,
    required this.lobby,
    required this.playerId,
    required this.playerName,
  });

  final Uri backend;
  final Map<String, dynamic> lobby;
  final String playerId;
  final String playerName;

  @override
  State<LobbyWaitingPage> createState() => _LobbyWaitingPageState();
}

class _LobbyWaitingPageState extends State<LobbyWaitingPage> {
  late Map<String, dynamic> _lobby = widget.lobby;
  late final Timer _poller;
  String? _error;
  bool _busy = false;
  bool _openingGame = false;
  String? _openedGameId;

  @override
  void initState() {
    super.initState();
    _openIfStarted();
    _poller =
        Timer.periodic(const Duration(seconds: 2), (_) => _refreshLobby());
  }

  @override
  void dispose() {
    _poller.cancel();
    // Leaving the waiting room frees the seat and hands ownership to the next player.
    unawaited(http
        .post(
          _lobbyUri('leave'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({'playerId': widget.playerId}),
        )
        .then<void>((_) {}, onError: (_) {}));
    super.dispose();
  }

  Uri _lobbyUri([String? action]) => widget.backend.replace(
        path:
            '/api/dev/lobbies/${widget.lobby['id']}${action == null ? '' : '/$action'}',
        query: null,
      );

  Future<Map<String, dynamic>> _send(
    Uri uri, {
    Map<String, Object?>? body,
  }) async {
    final response = body == null
        ? await http.get(uri).timeout(const Duration(seconds: 8))
        : await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(body),
            )
            .timeout(const Duration(seconds: 8));
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('The backend returned an invalid response.');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final message = decoded['message'];
      throw StateError(message is String ? message : 'Lobby request failed.');
    }
    return decoded;
  }

  Future<void> _refreshLobby() async {
    if (_busy || _openingGame) return;
    try {
      final lobby = await _send(_lobbyUri());
      if (!mounted) return;
      setState(() {
        _lobby = lobby;
        _error = null;
      });
      _openIfStarted();
    } catch (error) {
      if (mounted) setState(() => _error = 'Could not refresh lobby: $error');
    }
  }

  Future<void> _addBots() => _change('bots', {}, 'Could not add bots');

  /// A free or bot's seat is taken at once; a person is asked to swap. Your own seat takes the request back.
  Future<void> _chooseSeat(int seat) =>
      _change('seat', {'seat': seat}, 'Could not change seats');

  Future<void> _removeBot(int seat) =>
      _change('remove-bot', {'seat': seat}, 'Could not remove the bot');

  Future<void> _answerSwap(String from, bool accept) => _change(
      'swap', {'from': from, 'accept': accept}, 'Could not answer the request');

  Future<void> _change(
      String action, Map<String, Object> body, String failure) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final lobby = await _send(_lobbyUri(action),
          body: {'playerId': widget.playerId, ...body});
      if (mounted) setState(() => _lobby = lobby);
    } catch (error) {
      if (mounted) setState(() => _error = '$failure: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _startGame() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final lobby = await _send(
        _lobbyUri('start'),
        body: {'playerId': widget.playerId},
      );
      if (!mounted) return;
      setState(() => _lobby = lobby);
      _openIfStarted();
    } catch (error) {
      if (mounted) setState(() => _error = 'Could not start game: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _openIfStarted() {
    final gameId = _lobby['gameId'];
    if (_openingGame ||
        gameId is! String ||
        gameId == _openedGameId ||
        !mounted) {
      return;
    }
    _openingGame = true;
    _openedGameId = gameId;
    Navigator.of(context)
        .push(MaterialPageRoute<void>(
          builder: (_) => BeloteScreen(
            launch: GameLaunchConfig(
              gameId: gameId,
              backendOrigin: widget.backend,
              viewerId: widget.playerId,
              viewerName: widget.playerName,
              role: GameViewerRole.player,
            ),
            host: StandaloneGameHost(
              playerId: widget.playerId,
              onReturn: () => Navigator.of(context).pop(),
            ),
          ),
        ))
        .then((_) => _returnedFromGame());
  }

  /// Players who chose Play again stay for the rematch; players who left the game leave this room too.
  Future<void> _returnedFromGame() async {
    _openingGame = false;
    await _refreshLobby();
    if (!mounted) return;
    final players = _lobby['players'] as List? ?? const [];
    final stillIn = players
        .whereType<Map>()
        .any((player) => player['id'] == widget.playerId);
    if (_error != null || !stillIn) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final players = _playersOf(_lobby);
    final isOwner = _lobby['ownerId'] == widget.playerId;
    final started = _lobby['status'] == 'STARTED';
    // ENDED: the last game is over and the host hasn't pressed Restart yet.
    final awaitingRestart = _lobby['status'] == 'ENDED';
    final missing = _seats - players.length;
    final swaps = (_lobby['swaps'] as List? ?? const []).whereType<Map>();
    // Kept from creating or joining; polls never carry it, so everyone in the party sees it but outsiders don't.
    final code = widget.lobby['passcode'];
    return Scaffold(
      body: _Backdrop(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(18),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: Column(
                children: [
                  Row(
                    children: [
                      IconButton(
                        tooltip: 'Leave the table',
                        onPressed: () => Navigator.of(context).maybePop(),
                        icon: const Icon(Icons.arrow_back_rounded),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: _Title(started
                            ? 'Dealing…'
                            : awaitingRestart
                                ? 'Waiting for the host to restart'
                                : missing > 0
                                    ? 'Waiting for $missing more'
                                    : 'The table is full'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 18),
                  _SeatMap(
                    players: players,
                    ownerId: _lobby['ownerId'] as String?,
                    selfId: widget.playerId,
                    target: _lobby['targetScore'] as int? ?? 1000,
                    code: code is String ? code : null,
                    askedId: swaps
                        .where((swap) => swap['from'] == widget.playerId)
                        .map((swap) => swap['to'] as String)
                        .firstOrNull,
                    onSeat: started || awaitingRestart || _busy
                        ? null
                        : _chooseSeat,
                    onRemoveBot: !isOwner || started || awaitingRestart || _busy
                        ? null
                        : _removeBot,
                  ),
                  for (final swap in swaps)
                    if (swap['to'] == widget.playerId)
                      _swapRequest(
                          swap['from'] as String,
                          players.firstWhere((player) =>
                              player['id'] == swap['from'])['name'] as String),
                  const SizedBox(height: 18),
                  const Text(
                      'Partners sit across from each other. Tap an empty or bot seat to move there, or a player to ask for a swap.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: _muted, height: 1.4)),
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    Text(_error!, style: const TextStyle(color: _pink)),
                  ],
                  const SizedBox(height: 18),
                  if (started)
                    const CircularProgressIndicator(color: _gold)
                  else if (isOwner && !awaitingRestart && missing > 0)
                    _mainButton(
                        'Fill empty seats with bots', _busy ? null : _addBots)
                  else
                    _mainButton(
                        isOwner ? 'Start game' : 'Waiting for the host',
                        _busy || !isOwner || awaitingRestart
                            ? null
                            : _startGame),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _swapRequest(String from, String name) => Container(
        key: ValueKey('swap-$from'),
        margin: const EdgeInsets.only(top: 16),
        padding: const EdgeInsets.fromLTRB(16, 10, 10, 10),
        decoration: BoxDecoration(
          color: const Color(0x22F0C674),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: _gold),
        ),
        child: Row(
          spacing: 8,
          children: [
            const Icon(Icons.swap_horiz_rounded, color: _gold),
            Expanded(
              child: Text('$name wants to swap seats with you',
                  style: const TextStyle(fontWeight: FontWeight.w700)),
            ),
            TextButton(
              onPressed: _busy ? null : () => _answerSwap(from, false),
              child: const Text('Decline', style: TextStyle(color: _muted)),
            ),
            FilledButton(
              onPressed: _busy ? null : () => _answerSwap(from, true),
              style: FilledButton.styleFrom(
                  backgroundColor: _gold, foregroundColor: _navy),
              child: const Text('Swap'),
            ),
          ],
        ),
      );
}

const _seats = 4;
const _navy = Color(0xFF0B1B36);
const _blue = Color(0xFF2A6FC0);
const _sky = Color(0xFF7CC0FF);
const _gold = Color(0xFFF0C674);
const _pink = Color(0xFFFF9A9F);
const _muted = Color(0xFFA9BAD4);

List<Map<String, dynamic>> _playersOf(Map<String, dynamic> lobby) =>
    (lobby['players'] as List? ?? const [])
        .whereType<Map>()
        .map((player) => Map<String, dynamic>.from(player))
        .toList();

/// The table seen from above. Seats stay where they are when people move, so it is the same for everyone.
class _SeatMap extends StatelessWidget {
  const _SeatMap({
    required this.players,
    required this.ownerId,
    required this.selfId,
    required this.target,
    required this.code,
    required this.askedId,
    required this.onSeat,
    required this.onRemoveBot,
  });

  final List<Map<String, dynamic>> players;
  final String? ownerId;
  final String selfId;
  final int target;
  final String? code;

  /// The player you asked to swap with, until they answer.
  final String? askedId;
  final ValueChanged<int>? onSeat;

  /// Only for the host.
  final ValueChanged<int>? onRemoveBot;

  @override
  Widget build(BuildContext context) {
    return AspectRatio(
      // Nearly square on a phone, so the top and bottom names stay clear of the middle.
      aspectRatio: MediaQuery.sizeOf(context).width < 500 ? 0.95 : 1.25,
      child: Stack(
        children: [
          Positioned.fill(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 46, vertical: 42),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(40),
                  border: Border.all(color: _sky, width: 2),
                  gradient: const RadialGradient(
                      radius: 0.9,
                      colors: [Color(0xFF1F5FA8), Color(0xFF0F2F5C)]),
                ),
              ),
            ),
          ),
          Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text('$target',
                    style: const TextStyle(
                        color: _gold,
                        fontSize: 34,
                        height: 1.1,
                        fontWeight: FontWeight.w900)),
                const Text('points to win', style: TextStyle(color: _muted)),
                if (code != null) ...[
                  const SizedBox(height: 10),
                  SelectableText('Code $code',
                      style: const TextStyle(
                          fontSize: 20,
                          letterSpacing: 2,
                          fontWeight: FontWeight.w800)),
                ],
              ],
            ),
          ),
          // Play goes to the right, as in the game.
          for (final (seat, at) in const [
            Alignment.bottomCenter,
            Alignment.centerRight,
            Alignment.topCenter,
            Alignment.centerLeft,
          ].indexed)
            Align(alignment: at, child: _seat(seat)),
        ],
      ),
    );
  }

  Widget _seat(int index) {
    final player =
        players.where((player) => player['seat'] == index).firstOrNull;
    final bot = player?['isBot'] == true;
    final name = player?['name'] as String? ?? 'Empty';
    // The two teams, in the same colors whoever is looking.
    final color = index.isEven ? _gold : _sky;
    final isSelf = player?['id'] == selfId;
    final asked = player != null && player['id'] == askedId;
    // Tapping someone you already asked takes it back, which is the same as choosing your own seat.
    final ownSeat = players
        .where((player) => player['id'] == selfId)
        .map((player) => player['seat'] as int)
        .firstOrNull;
    final action = isSelf || ownSeat == null
        ? null
        : asked
            ? 'Take back the request'
            : player == null || bot
                ? 'Sit here'
                : 'Ask to swap seats';
    final tap = action == null || onSeat == null
        ? null
        : () => onSeat!(asked ? ownSeat! : index);
    final mark = isSelf
        ? 'YOU'
        : asked
            ? 'ASKED'
            : null;
    final seat = SizedBox(
      width: 112,
      child: Tooltip(
          message: action ?? '',
          child: InkWell(
            key: ValueKey('seat-$index'),
            borderRadius: BorderRadius.circular(12),
            onTap: tap,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 54,
                  height: 54,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: player == null ? _navy : color,
                    border: Border.all(
                        color: player == null ? Colors.white30 : _navy,
                        width: 3),
                  ),
                  child: player == null
                      ? const Icon(Icons.add_rounded, color: Colors.white30)
                      : bot
                          ? const Icon(Icons.smart_toy_rounded, color: _navy)
                          : Text(name.characters.first.toUpperCase(),
                              style: const TextStyle(
                                  color: _navy,
                                  fontSize: 22,
                                  fontWeight: FontWeight.w900)),
                ),
                const SizedBox(height: 3),
                DecoratedBox(
                  // Readable where a name crosses the table's edge.
                  decoration: BoxDecoration(
                      color: _navy.withValues(alpha: 0.85),
                      borderRadius: BorderRadius.circular(8)),
                  child: Padding(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    child: Column(
                      children: [
                        Text(name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: player == null
                                    ? Colors.white54
                                    : Colors.white,
                                fontWeight: FontWeight.w700)),
                        Text(
                            'Team ${index % 2 + 1}${player != null && player['id'] == ownerId ? ' · host' : ''}',
                            style: TextStyle(color: color, fontSize: 11)),
                        if (mark != null)
                          Text(mark,
                              style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 9,
                                  letterSpacing: 0.4,
                                  fontWeight: FontWeight.w800)),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          )),
    );
    if (!bot) return seat;
    // A sibling of the seat, so that tapping it does not also take the seat.
    return Stack(
      clipBehavior: Clip.none,
      children: [
        seat,
        if (onRemoveBot case final remove?)
          Positioned(
            left: 60,
            top: -8,
            child: IconButton(
              key: ValueKey('remove-bot-$index'),
              tooltip: 'Remove $name',
              onPressed: () => remove(index),
              constraints: const BoxConstraints.tightFor(width: 36, height: 36),
              padding: EdgeInsets.zero,
              icon: const DecoratedBox(
                decoration:
                    BoxDecoration(shape: BoxShape.circle, color: Colors.white),
                child: Icon(Icons.remove_circle_rounded,
                    color: Color(0xFFD52B3E), size: 24),
              ),
            ),
          ),
      ],
    );
  }
}

/// The title next to a hand of court cards.
class _Banner extends StatelessWidget {
  const _Banner({required this.wide});

  final bool wide;

  @override
  Widget build(BuildContext context) {
    final height = wide ? 150.0 : 96.0;
    return Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              FittedBox(
                child: Text('Belote contrée',
                    style: TextStyle(
                        fontSize: wide ? 54 : 34,
                        height: 1.05,
                        fontWeight: FontWeight.w900)),
              ),
              const SizedBox(height: 8),
              const Text('Four players, two teams, one contract.',
                  style: TextStyle(color: _muted, fontSize: 15)),
            ],
          ),
        ),
        const SizedBox(width: 12),
        ExcludeSemantics(
          child: SizedBox(
            width: height * 1.25,
            height: height * 1.12,
            child: Stack(
              alignment: Alignment.bottomCenter,
              children: [
                for (final (index, card)
                    in const ['J_clubs', 'Q_hearts', 'K_spades'].indexed)
                  Transform.rotate(
                    angle: (index - 1) * 0.26,
                    alignment: const Alignment(0, 1.6),
                    child: Image.asset('assets/belote/cards/$card.png',
                        package: 'belote_game',
                        height: height,
                        filterQuality: FilterQuality.medium),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _Title extends StatelessWidget {
  const _Title(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Text(text,
      style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800));
}

class _Backdrop extends StatelessWidget {
  const _Backdrop({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF17407A), Color(0xFF0D2347), _navy],
            stops: [0, 0.45, 1],
          ),
        ),
        child: SizedBox.expand(child: SafeArea(child: child)),
      );
}

Widget _suit(String suit) => Image.asset(
      'assets/card_imagery/${suit.substring(0, suit.length - 1)}.png',
      package: 'playing_cards',
      width: 14,
      height: 14,
    );

Widget _mainButton(String label, VoidCallback? onPressed) => FilledButton(
      onPressed: onPressed,
      style: FilledButton.styleFrom(
        backgroundColor: _gold,
        foregroundColor: _navy,
        disabledBackgroundColor: Colors.white12,
        disabledForegroundColor: Colors.white54,
        padding: const EdgeInsets.symmetric(vertical: 18, horizontal: 34),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
      child: Text(label,
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
    );

Widget _field(TextEditingController controller, String label, IconData icon,
        {TextInputType? keyboard}) =>
    TextField(
      controller: controller,
      keyboardType: keyboard,
      decoration: InputDecoration(
        labelText: label,
        labelStyle: const TextStyle(color: _muted),
        prefixIcon: Icon(icon, color: _muted, size: 20),
        enabledBorder: const UnderlineInputBorder(
            borderSide: BorderSide(color: Colors.white24)),
        focusedBorder: const UnderlineInputBorder(
            borderSide: BorderSide(color: _gold, width: 2)),
      ),
    );
