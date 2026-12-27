import 'dart:async';
import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../audio/table_sounds.dart';
import '../host/game_host.dart';
import '../host/table_look.dart';
import '../models/card_view.dart';
import '../models/game_launch_config.dart';
import '../models/game_snapshot.dart';
import '../state/game_controller.dart';
import '../widgets/bid_picker.dart';
import '../widgets/suit_icon.dart';
import '../widgets/table_felt.dart';
import '../widgets/table_motion.dart';

typedef _Origin = ({Offset center, double height, bool faceUp});

class BeloteScreen extends StatefulWidget {
  const BeloteScreen({
    super.key,
    required this.launch,
    required this.host,
    this.look = const TableLook(),
    @visibleForTesting this.controller,
  });

  final GameLaunchConfig launch;
  final GameHost host;
  final TableLook look;

  /// Tests inject a pre-filled controller so the table can be rendered without a server.
  final GameController? controller;

  @override
  State<BeloteScreen> createState() => _BeloteScreenState();
}

class _BeloteScreenState extends State<BeloteScreen> {
  late final GameController _controller;
  final _sounds = TableSounds();
  late bool _soundOn = widget.launch.soundEnabled;
  late final Timer _countdown;

  /// The last snapshot that was followed.
  GameSnapshot? _seen;

  /// How long the current wait was when it was first seen, for the timer's bar.
  ({int deadlineMs, int totalMs})? _wait;

  /// The revision this player last moved at, so a double tap does not send two moves.
  int? _movedAt;

  /// The cards being dragged, one or the whole hand, and how far. Dropped in the middle, they wait there for the server.
  ({List<CardView> cards, Offset by})? _held;

  /// The whole hand lies in the middle and this player is asked whether they are sure.
  bool _claiming = false;

  // Motion. The server sends whole tables, so what moved is worked out from one snapshot to the next.
  final _canvasKey = GlobalKey();
  final Map<CardView, GlobalKey> _handKeys = {};
  final List<TableFlight> _flights = [];
  final List<Timer> _motionTimers = [];

  /// When each of this player's cards leaves the deck, while a hand is being dealt.
  final Map<CardView, int> _handDelays = {};

  /// Cards the others have received so far, by player ID, while a hand is being dealt.
  final Map<String, int> _dealt = {};

  /// Where each card on the table came from.
  final Map<CardView, _Origin> _origins = {};

  /// A finished trick stays on the table for a moment before its winner collects it.
  TrickView? _finishedTrick;

  /// Looking at the last trick again.
  bool _peeking = false;

  /// The cards of a claim, while they lie on the table.
  ClaimView? _claimShown;

  /// Tricks collected so far by each player, in seat order, as shown.
  List<int> _piles = const [0, 0, 0, 0];
  bool _dealing = false;
  int _shuffles = 0;

  /// Who just said "belote", "rebelote", or claimed the rest.
  ({String playerId, String word})? _call;
  Timer? _callTimer;

  /// Places on the canvas, refreshed by each layout. Seats count from this player, in play order.
  List<Offset> _seatSpots = List.filled(4, Offset.zero);
  List<Offset> _pileSpots = List.filled(4, Offset.zero);
  Offset _trickSpot = Offset.zero;

  /// Where a whole hand is laid down.
  Offset _claimSpot = Offset.zero;

  static const _background = Color(0xFF090B0E);
  static const _red = Color(0xFFD52B3E);
  static const _gold = Color(0xFFE5BD76);
  static const _green = Color(0xFF5BD68A);
  static const _pink = Color(0xFFFF8790);

  static const _handCard = 122.0;
  static const _trickCard = 100.0;
  static const _backCard = 52.0;

  /// Room above the hand for the grip that drags all of it.
  static const _gripSpace = 46.0;

  @override
  void initState() {
    super.initState();
    final injected = widget.controller;
    _controller = (injected ??
        GameController(launch: widget.launch, host: widget.host))
      ..addListener(_onTableChanged);
    if (_controller.snapshot case final snapshot?) {
      _piles = snapshot.tricksBySeat;
      _seen = snapshot;
      _timeWait(snapshot);
    }
    if (injected == null) _controller.connect();
    // Repaint the countdown each second while the table is waiting on someone.
    _countdown = Timer.periodic(const Duration(seconds: 1), (_) {
      if (_controller.snapshot?.turnDeadlineMs != null) _refresh();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    preloadCards(context);
  }

  @override
  void dispose() {
    _countdown.cancel();
    _callTimer?.cancel();
    for (final timer in _motionTimers) {
      timer.cancel();
    }
    _controller.removeListener(_onTableChanged);
    _sounds.dispose();
    if (widget.controller == null) _controller.dispose();
    super.dispose();
  }

  void _refresh() {
    if (mounted) setState(() {});
  }

  void _onTableChanged() {
    final snapshot = _controller.snapshot;
    if (snapshot != null && !identical(snapshot, _seen)) {
      final before = _seen;
      _seen = snapshot;
      _timeWait(snapshot);
      if (snapshot.trick.isNotEmpty || snapshot.phase != 'PLAYING') {
        _peeking = false;
      }
      _follow(snapshot, before);
      if (snapshot.revision != before?.revision) _putBack();
    }
    if (_controller.errorMessage != null && _movedAt != null) {
      _movedAt = null;
      _putBack();
    }
    _refresh();
  }

  void _timeWait(GameSnapshot snapshot) {
    final deadline = snapshot.turnDeadlineMs;
    if (deadline == null) {
      _wait = null;
    } else if (deadline != _wait?.deadlineMs) {
      _wait = (deadlineMs: deadline, totalMs: deadline - snapshot.serverTimeMs);
    }
  }

  void _play(SoundCue cue) {
    if (widget.look.onSound case final play?) {
      play(cue);
    } else if (_soundOn) {
      _sounds.play(cue);
    }
  }

  // ---------------------------------------------------------------- motion

  bool get _still => WidgetsBinding
      .instance.platformDispatcher.accessibilityFeatures.disableAnimations;

  void _after(int milliseconds, VoidCallback then) {
    _motionTimers.add(Timer(Duration(milliseconds: milliseconds), () {
      if (mounted) setState(then);
    }));
  }

  /// Puts everything still on its way where it was going.
  void _finishMotion(GameSnapshot current) {
    for (final timer in _motionTimers) {
      timer.cancel();
    }
    _motionTimers.clear();
    _flights.clear();
    _dealt.clear();
    _finishedTrick = null;
    _claimShown = null;
    _collecting = false;
    _piles = current.tricksBySeat;
    _dealing = false;
  }

  /// Takes in [next], moving cards from where they were in [before]. On joining, only a hand nobody has played yet is
  /// dealt; anything else is simply there.
  void _follow(GameSnapshot next, GameSnapshot? before) {
    if (before != null) _announce(next, before);
    final fresh = next.phase == 'BIDDING' && next.bids.isEmpty;
    if (_still || (before == null && !fresh)) {
      _finishMotion(next);
      return;
    }
    if (before == null || next.handNumber != before.handNumber) {
      final piles = _piles;
      if (before != null) _finishMotion(next);
      _handKeys.clear();
      _origins.clear();
      fresh ? _dealHand(next, before, piles) : _finishMotion(next);
      return;
    }

    if (next.claim != null) {
      if (before.claim == null) {
        _finishMotion(before);
        _showClaim(next, next.claim!);
      }
      return;
    }

    int taken(GameSnapshot table) =>
        table.tricksBySeat.reduce((sum, tricks) => sum + tricks);
    final finished = taken(next) > taken(before);
    final plays = finished ? next.lastTrick!.plays : next.trick;
    final known = before.trick.map((play) => play.card).toSet();
    final played = plays.where((play) => !known.contains(play.card)).toList();
    if (played.isEmpty) return;
    // Someone already leads to the next trick: the last one is collected now.
    if (_finishedTrick != null || _dealing) _finishMotion(before);
    for (final play in played) {
      _origins[play.card] = _originOf(play, before);
    }
    _play(SoundCue.draw);
    if (finished) _collectTrick(next);
  }

  /// The claimer's cards go down together. A good claim takes them all; a wrong one is beaten trick by trick.
  void _showClaim(GameSnapshot next, ClaimView claim) {
    const lookMs = 1700, flyMs = 500, trickMs = 1300, lastMs = 2600;
    _claimShown = claim;
    _collecting = true;
    _say(next.players[claim.seat].id, 'ALL MINE!');
    _play(SoundCue.deal);
    if (claim.good) {
      _after(lookMs, () {
        _claimShown = null;
        for (final card in claim.cards) {
          _flights.add(TableFlight(
            from: _trickSpot,
            to: _pileSpots[_fromSelf(next, claim.seat)],
            flyMs: flyMs,
            toScale: _backCard / _trickCard,
            build: (t) =>
                TableCard(card: t < 0.5 ? card : null, height: _trickCard),
          ));
        }
        _after(flyMs, () => _finishMotion(next));
      });
      return;
    }
    var at = lookMs;
    for (final (index, trick) in claim.counter.indexed) {
      _after(at, () {
        _claimShown = null;
        for (final play in trick.plays) {
          _origins[play.card] = (
            center: _seatSpots[_fromSelf(next, play.seat)],
            height: _backCard,
            faceUp: false,
          );
        }
        _finishedTrick = trick;
        _play(SoundCue.draw);
      });
      at += index == claim.counter.length - 1 ? lastMs : trickMs;
    }
    _after(at, () => _finishMotion(next));
  }

  void _announce(GameSnapshot next, GameSnapshot before) {
    // The chime comes with the arrow.
    if (next.handNumber == before.handNumber &&
        next.bids.length > before.bids.length &&
        next.bids.last.kind == 'bid') {
      _play(SoundCue.bid);
    }
    for (final (seat, player) in next.players.indexed) {
      if (player.belote <= before.players[seat].belote) continue;
      final again = player.belote == 2;
      _say(player.id, again ? 'REBELOTE!' : 'BELOTE!');
    }
  }

  void _say(String playerId, String word) {
    _call = (playerId: playerId, word: word);
    _callTimer?.cancel();
    _callTimer = Timer(const Duration(milliseconds: 2400), () {
      _call = null;
      _refresh();
    });
  }

  /// Your own card leaves your hand face up; the others' come from their seats and turn over.
  _Origin _originOf(PlayView play, GameSnapshot snapshot) {
    final canvas = _canvasKey.currentContext?.findRenderObject() as RenderBox?;
    final box =
        _handKeys[play.card]?.currentContext?.findRenderObject() as RenderBox?;
    if (canvas != null && box != null) {
      return (
        center: canvas
            .globalToLocal(box.localToGlobal(box.size.center(Offset.zero))),
        height: _handCard,
        faceUp: true,
      );
    }
    return (
      center: _seatSpots[_fromSelf(snapshot, play.seat)],
      height: _backCard,
      faceUp: false,
    );
  }

  void _collectTrick(GameSnapshot next) {
    const lookMs = 1000, flyMs = 450;
    final trick = next.lastTrick!;
    _finishedTrick = trick;
    _after(cardFlightMs + lookMs, () {
      _finishedTrick = null;
      for (final play in trick.plays) {
        _flights.add(TableFlight(
          from: _trickSpot + _trickOffset(_fromSelf(next, play.seat)),
          to: _pileSpots[_fromSelf(next, trick.winner)],
          flyMs: flyMs,
          toScale: _backCard / _trickCard,
          build: (t) =>
              TableCard(card: t < 0.5 ? play.card : null, height: _trickCard),
        ));
      }
      _collecting = true;
      _after(flyMs, () {
        _piles = next.tricksBySeat;
        _collecting = false;
      });
    });
  }

  /// The last trick is on its way to its winner.
  bool _collecting = false;

  /// Last hand's cards go back to the middle, are shuffled, and are dealt three, two and three at a time.
  void _dealHand(GameSnapshot next, GameSnapshot? before, List<int> piles) {
    const gatherMs = 500, shuffleMs = 1150, packetMs = 120;
    _dealing = true;
    _piles = const [0, 0, 0, 0];
    var start = 0;
    if (before != null) {
      start = gatherMs;
      void gather(Offset from, int cards) {
        for (var index = 0; index < math.min(cards, 5); index++) {
          _flights.add(TableFlight(
            from: from,
            to: _trickSpot,
            delayMs: index * 30,
            flyMs: 350,
            build: (_) => const TableCard(card: null, height: _backCard),
          ));
        }
      }

      for (final (seat, tricks) in piles.indexed) {
        gather(_pileSpots[_fromSelf(next, seat)], tricks * 4);
      }
      // Everyone passed: the cards are still in the players' hands.
      for (final (seat, player) in before.players.indexed) {
        gather(_seatSpots[_fromSelf(next, seat)], player.cardCount);
      }
    }
    _after(start, () => _shuffles++);
    start += shuffleMs;

    final dealer =
        next.players.indexWhere((player) => player.id == next.dealerId);
    final hand = _sorted(next);
    _handDelays.clear();
    var packet = 0;
    var given = 0;
    for (final size in const [3, 2, 3]) {
      for (var step = 1; step <= 4; step++) {
        final seat = (dealer + step) % 4;
        final at = start + packet++ * packetMs;
        final playerId = next.players[seat].id;
        if (playerId == next.selfPlayerId) {
          for (final card in hand.skip(given).take(size)) {
            _handDelays[card] = at;
          }
          given += size;
          continue;
        }
        _dealt[playerId] = 0;
        _flights.add(TableFlight(
          from: _trickSpot,
          to: _seatSpots[_fromSelf(next, seat)],
          delayMs: at,
          flyMs: cardFlightMs,
          build: (t) => t == 0
              ? const SizedBox.shrink()
              : const TableCard(card: null, height: _backCard),
          onArrived: () => _dealt[playerId] = (_dealt[playerId] ?? 0) + size,
        ));
      }
    }
    _after(start, () => _play(SoundCue.deal));
    _after(start + packet * packetMs + cardFlightMs, () {
      _dealing = false;
      _dealt.clear();
      _handDelays.clear();
    });
  }

  // ---------------------------------------------------------------- table

  /// 0 is this player, then 1 to 3 in play order.
  int _fromSelf(GameSnapshot snapshot, int seat) =>
      (seat - snapshot.selfSeat) % 4;

  List<CardView> _sorted(GameSnapshot snapshot) =>
      sortedHand(snapshot.hand, snapshot.contract?.suit);

  @override
  Widget build(BuildContext context) {
    final snapshot = _controller.snapshot;
    final kicked = _controller.kickedReason != null;
    final over = snapshot != null &&
            snapshot.phase == 'GAME_OVER' &&
            !_settling &&
            !kicked
        ? snapshot
        : null;
    final frame = kicked || snapshot == null ? null : widget.look.frame;
    Widget content({bool showScore = true}) => Column(
          children: [
            _header(kicked ? null : snapshot, canLeave: frame == null),
            Expanded(
              child: kicked
                  ? _message('You left the table.')
                  : snapshot == null
                      ? _connectionState()
                      : _table(snapshot, showScore: showScore),
            ),
          ],
        );
    // The host's results have no way to start a rematch.
    final results = over?.ownerId == null ? widget.look.results : null;
    return Directionality(
      textDirection: TextDirection.ltr,
      child: TableLookScope(
        look: widget.look,
        child: Scaffold(
          backgroundColor: _background,
          body: Stack(
            children: [
              Positioned.fill(
                child: widget.look.background?.call(context) ??
                    const DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: RadialGradient(
                          center: Alignment(0.82, -0.85),
                          radius: 1.3,
                          colors: [
                            Color(0xFF16294A),
                            Color(0xFF0F1A30),
                            Color(0xFF090F1C)
                          ],
                          stops: [0, 0.44, 1],
                        ),
                      ),
                    ),
              ),
              SafeArea(
                child: Stack(
                  children: [
                    frame == null
                        ? content()
                        : frame(
                            context,
                            (
                              snapshot: snapshot!,
                              scores: _scores(snapshot),
                              offlinePlayerIds: _controller.offlinePlayerIds,
                              onLeave: () => _confirmLeave(snapshot),
                            ),
                            content,
                          ),
                    if (over != null && results == null)
                      Positioned.fill(child: _gameOverPopup(over)),
                  ],
                ),
              ),
              if (snapshot?.openingRoll != null && !kicked)
                if (widget.look.openingRoll case final openingRoll?)
                  Positioned.fill(
                    child: openingRoll(context, snapshot!, _controller.roll),
                  ),
              if (over != null && results != null)
                Positioned.fill(
                  child: results(
                    context,
                    (
                      players: [
                        for (final player in over.players)
                          (
                            playerId: player.id,
                            name: player.name,
                            bot: player.bot,
                            team: player.team,
                          )
                      ],
                      scores: over.scores,
                      winnerTeam: over.winnerTeam!,
                    ),
                    _controller.leave,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// The last trick is still being shown or collected, so the result waits.
  bool get _settling => _finishedTrick != null || _collecting;

  /// What is happening, whose clock is running, and the table's two buttons.
  Widget _header(GameSnapshot? snapshot, {required bool canLeave}) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 6, 10, 2),
      child: Row(
        children: [
          Expanded(
            child: Text(
              snapshot == null ? '' : _status(snapshot),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                  color: Colors.white,
                  fontSize: 14,
                  fontWeight: FontWeight.w700),
            ),
          ),
          if (snapshot != null) _timer(snapshot),
          Expanded(
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                widget.look.controls?.call(context) ??
                    _iconButton(
                        _soundOn ? 'Mute sounds' : 'Turn sounds on',
                        _soundOn
                            ? Icons.volume_up_rounded
                            : Icons.volume_off_rounded,
                        _gold,
                        () => setState(() => _soundOn = !_soundOn)),
                if (canLeave)
                  _iconButton('Leave table', Icons.close_rounded,
                      const Color(0xFFADB4BA), () => _confirmLeave(snapshot)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _iconButton(
          String tooltip, IconData icon, Color color, VoidCallback onPressed) =>
      IconButton(
        tooltip: tooltip,
        padding: EdgeInsets.zero,
        constraints: const BoxConstraints.tightFor(width: 40, height: 40),
        style: IconButton.styleFrom(
            tapTargetSize: MaterialTapTargetSize.shrinkWrap),
        onPressed: onPressed,
        icon: Icon(icon, color: color),
      );

  /// There is no way back into an unfinished game, so leaving takes a second tap.
  Future<void> _confirmLeave(GameSnapshot? snapshot) async {
    if (snapshot != null &&
        snapshot.phase != 'GAME_OVER' &&
        _controller.kickedReason == null &&
        _controller.connectionPhase == ConnectionPhase.connected) {
      final leave = await (widget.look.confirmLeave ?? _askLeave)(context);
      if (!leave || !mounted) return;
    }
    await _controller.leave();
  }

  static Future<bool> _askLeave(BuildContext context) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Leave the table?'),
          content: const Text(
              'A bot takes your seat and plays on with your partner. You cannot come back to this game.'),
          actions: [
            TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('Stay')),
            FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('Leave')),
          ],
        ),
      ) ??
      false;

  PlayerView? _current(GameSnapshot snapshot) => snapshot.players
      .where((player) => player.id == snapshot.currentPlayerId)
      .firstOrNull;

  String _status(GameSnapshot snapshot) {
    final current = _current(snapshot);
    return switch (snapshot.phase) {
      'GAME_OVER' => 'Game over',
      _ when snapshot.self.suspended => 'Away',
      _ when _dealing => 'Dealing',
      'ROLLING' => 'Rolling for the deal',
      'HAND_COMPLETE' => 'Hand complete',
      'BIDDING' when snapshot.misdeal != null => 'New deal',
      'BIDDING' when snapshot.bidPause => 'Any contré?',
      _ when current?.id == snapshot.selfPlayerId =>
        snapshot.phase == 'BIDDING' ? 'Your bid' : 'Your move',
      'BIDDING' => '${current?.name} is bidding',
      _ => '${current?.name} is playing',
    };
  }

  Widget _timer(GameSnapshot snapshot) {
    final seconds = _controller.secondsToDeadline;
    final total = _wait?.totalMs;
    if (snapshot.phase == 'GAME_OVER' ||
        seconds == null ||
        total == null ||
        total <= 0) {
      return const SizedBox.shrink();
    }
    final progress = (seconds * 1000 / total).clamp(0.0, 1.0);
    if (widget.look.clock case final clock?) {
      return KeyedSubtree(
          key: const ValueKey('timer'), child: clock(seconds, progress));
    }
    final color = seconds <= 10 ? const Color(0xFFFF6B76) : _green;
    return Container(
      key: const ValueKey('timer'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(30),
        border: Border.all(color: color.withValues(alpha: 0.6)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 7,
        children: [
          Icon(Icons.timer_outlined, color: color, size: 16),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 72),
            // Continuing is timed for everyone at once, so only a turn has a name.
            child: Text(_current(snapshot)?.name ?? 'Players',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                    color: Colors.white70,
                    fontSize: 11,
                    fontWeight: FontWeight.w700)),
          ),
          SizedBox(
            width: 34,
            child: LinearProgressIndicator(
              value: progress,
              color: color,
              backgroundColor: Colors.white12,
              borderRadius: BorderRadius.circular(4),
            ),
          ),
          Text('${seconds}s',
              style: TextStyle(
                  color: color, fontSize: 14, fontWeight: FontWeight.w800)),
        ],
      ),
    );
  }

  Widget _connectionState() {
    final failed = _controller.connectionPhase == ConnectionPhase.failed;
    final text = _controller.errorMessage ??
        (_controller.connectionPhase == ConnectionPhase.reconnecting
            ? 'Reconnecting… your hand is safe.'
            : failed
                ? 'Table connection'
                : 'Connecting to the table…');
    if (failed) {
      return _message(text, retry: _controller.canRetry);
    }
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: 18,
        children: [
          const CircularProgressIndicator(color: _red),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 28),
            child: Text(text,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white70)),
          ),
        ],
      ),
    );
  }

  Widget _message(String text, {bool retry = false}) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            spacing: 12,
            children: [
              Text(text,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70)),
              if (retry) _wideButton('TRY AGAIN', _controller.connect),
              _wideButton('BACK', _controller.leave,
                  color: const Color(0xFF273139)),
            ],
          ),
        ),
      );

  /// The table fills the space it gets. It is laid out on a canvas of that shape but never smaller than the seats
  /// need, then scaled to fit. This player is at the bottom with their partner across, and play goes anticlockwise.
  Widget _table(GameSnapshot snapshot, {required bool showScore}) {
    return LayoutBuilder(builder: (context, constraints) {
      // On a very low screen the table scrolls instead of shrinking until it can't be read.
      final space =
          Size(constraints.maxWidth, math.max(constraints.maxHeight, 400));
      final tall = space.width < space.height;
      final scale = tall
          ? math.min(space.width / 460, space.height / 900)
          : math.min(space.width / 1000, space.height / 640);
      final canvas = space / scale;
      return SingleChildScrollView(
        child: SizedBox.fromSize(
          size: space,
          child: FittedBox(
            fit: BoxFit.fill,
            child: SizedBox.fromSize(
                size: canvas,
                child: _layOut(snapshot, canvas, tall, showScore)),
          ),
        ),
      );
    });
  }

  static Offset _trickOffset(int fromSelf) => const [
        Offset(0, 46),
        Offset(62, 0),
        Offset(0, -46),
        Offset(-62, 0),
      ][fromSelf];

  Widget _layOut(
      GameSnapshot snapshot, Size canvas, bool tall, bool showScore) {
    final table = Rect.fromLTRB(24, TableFelt.endBay + 12, canvas.width - 24,
        canvas.height - TableFelt.endBay - 12);
    final center = canvas.width / 2;
    final sideY = canvas.height * (tall ? 0.39 : 0.45);
    final handBottom = canvas.height - 54;
    final handTop = handBottom - _handCard;
    final handWidth = math.min(canvas.width - 40, 560.0);

    // Counted from this player, and play goes to the right.
    final seats = [
      for (var step = 0; step < 4; step++)
        snapshot.players[(snapshot.selfSeat + step) % 4]
    ];
    _trickSpot = Offset(center, canvas.height * (tall ? 0.4 : 0.42));
    _seatSpots = [
      Offset(center, handTop + _handCard / 2),
      Offset(canvas.width - 72, sideY + 42),
      Offset(center, 106),
      Offset(72, sideY + 42),
    ];
    // Beside whoever won them.
    _pileSpots = [
      tall
          ? Offset(canvas.width - 62, handTop - 68)
          : Offset(center + handWidth / 2 + 46, handTop + 48),
      Offset(canvas.width - 72, sideY + 124),
      Offset(center + 122, 106),
      Offset(72, sideY + 124),
    ];
    final mine = snapshot.selfSeat % 2;
    final canPeek = _canPeek(snapshot);
    // A whole hand is wider than the space between the side seats on a tall table, so it goes below them.
    final cardsDownTop = tall ? sideY + 96 : _trickSpot.dy - _trickCard / 2;
    _claimSpot = Offset(center, cardsDownTop + _trickCard / 2);
    final shownTrick =
        _finishedTrick ?? (_peeking && canPeek ? snapshot.lastTrick : null);
    final plays = shownTrick?.plays ?? snapshot.trick;
    final dialUp = !tall &&
        snapshot.legalBids?.minPoints != null &&
        _movedAt != snapshot.revision;

    return Stack(
      key: _canvasKey,
      clipBehavior: Clip.none,
      children: [
        Positioned.fill(
          child: widget.look.table?.call(
                context,
                (
                  body: table,
                  seats: [
                    for (final (index, seat) in seats.indexed)
                      (
                        playerId: seat.id,
                        bounds: TableFelt.bay(table, sideY, index)
                      ),
                  ],
                  activePlayerId: _dealing ? null : snapshot.currentPlayerId,
                  viewerTurn: !_dealing &&
                      snapshot.currentPlayerId == snapshot.selfPlayerId,
                ),
              ) ??
              CustomPaint(
                  painter:
                      TableFelt(table: table, left: [sideY], right: [sideY])),
        ),
        if (showScore)
          Positioned(
            left: tall ? 36 : 56,
            top: tall ? 168 : 66,
            child: _scoreBoard(snapshot, mine),
          ),
        Positioned(
          right: tall ? 36 : 56,
          top: tall ? 168 : 66,
          child: _handScore(snapshot, mine),
        ),
        for (final (seat, count) in _piles.indexed)
          if (count > 0)
            Positioned(
              key: ValueKey('pile-${snapshot.players[seat].id}'),
              left: _pileSpots[_fromSelf(snapshot, seat)].dx - 34,
              top: _pileSpots[_fromSelf(snapshot, seat)].dy - _backCard / 2,
              width: 68,
              child: canPeek && snapshot.lastTrick!.winner == seat
                  ? _peekable(_pile(count))
                  : _pile(count),
            ),
        Positioned(
          key: ValueKey('seat-${seats[2].id}'),
          left: center - 120,
          top: 18,
          width: 240,
          height: 128,
          child: _topSeat(snapshot, seats[2]),
        ),
        for (final (seat, onLeft) in [(1, false), (3, true)])
          Positioned(
            key: ValueKey('seat-${seats[seat].id}'),
            left: onLeft ? 16 : null,
            right: onLeft ? null : 16,
            top: sideY - 78,
            width: 112,
            height: 160,
            child: _sideSeat(snapshot, seats[seat]),
          ),
        if (_dealing)
          Positioned(
            left: _trickSpot.dx - _backCard * cardAspect * 0.8,
            top: _trickSpot.dy - _backCard * 0.8,
            child: CardDeck(height: _backCard * 1.6, shuffles: _shuffles),
          ),
        if (_held != null && !_claiming && _movedAt != snapshot.revision)
          Positioned.fromRect(
            // Between the side players.
            rect: Rect.fromCenter(
                center: _trickSpot,
                width: tall ? 200 : 340,
                height: tall ? 300 : 236),
            child: _dropZone(snapshot),
          ),
        for (final play in plays)
          _tableCard(snapshot, play, wins: shownTrick?.winner == play.seat),
        if (snapshot.phase == 'BIDDING' && !_dealing)
          if (snapshot.contract case final contract?)
            AnimatedPositioned(
              duration: Duration(milliseconds: _still ? 0 : 260),
              curve: Curves.easeInOutCubic,
              // Between the side players' cards.
              left: center - (tall ? 95 : 130),
              // On a wide table the dial needs the middle on your turn, so the bid moves up out of its way.
              top: dialUp ? 146 : _trickSpot.dy - 70,
              width: tall ? 190 : 260,
              height: dialUp ? 58 : 140,
              child: FittedBox(child: _standingBid(snapshot, contract)),
            ),
        if (_claimShown case final claim?)
          Positioned(
            left: center - 150,
            top: cardsDownTop,
            width: 300,
            height: _trickCard,
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: _cardsDown(claim.cards, snapshot.contract?.suit),
            ),
          ),
        if (snapshot.misdeal case final misdeal? when !_dealing)
          Positioned(
            key: const ValueKey('misdeal'),
            left: center - 150,
            top: cardsDownTop,
            width: 300,
            child: Column(
              spacing: 10,
              children: [
                SizedBox(
                  height: _trickCard,
                  child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: _cardsDown(misdeal.cards, misdeal.suit)),
                ),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  spacing: 6,
                  children: [
                    Flexible(child: _name(snapshot.players[misdeal.seat])),
                    Text(
                        '${misdeal.cards.where((card) => card.suit == misdeal.suit).length} ×',
                        style: _amount),
                    SuitIcon(misdeal.suit, size: 22),
                  ],
                ),
              ],
            ),
          ),
        // The middle of the felt, above your hand: bidding, or the choices of the moment.
        Positioned(
          left: tall ? 34 : center - 230,
          right: tall ? 34 : center - 230,
          top: tall ? canvas.height * 0.4 + 108 : 156,
          bottom: canvas.height -
              handTop +
              (_canClaim(snapshot) ? _gripSpace + 16 : 20),
          child: Align(
            alignment: tall ? Alignment.center : Alignment.bottomCenter,
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 400),
                  child: _controls(snapshot, mine)),
            ),
          ),
        ),
        Positioned(
          key: ValueKey('seat-${seats[0].id}'),
          left: center - handWidth / 2,
          top: handTop - 16 - _gripSpace,
          width: handWidth,
          height: _handCard + 16 + _gripSpace,
          child: _hand(snapshot, handWidth),
        ),
        if (_claiming && _canClaim(snapshot))
          Positioned(
            left: center - 180,
            top: _claimSpot.dy + _handCard / 2 + 14,
            width: 360,
            child: _claimQuestion(snapshot),
          ),
        Positioned(
          left: center - 130,
          top: handBottom + 2,
          width: 260,
          height: 32,
          child: _selfName(snapshot, seats[0]),
        ),
        // Right beside the player's picture. The top and bottom seats have theirs in the row with the name.
        for (final seat in [1, 3])
          if (_bubble(snapshot, seats[seat]) case final bubble?)
            Positioned(
              left: seat == 3 ? 100 : null,
              right: seat == 1 ? 100 : null,
              top: sideY - 78 + 23 - 16,
              height: 32,
              child: Center(child: bubble),
            ),
        for (final flight in _flights)
          FlightView(
            key: ObjectKey(flight),
            flight: flight,
            onEnd: () {
              if (!_flights.remove(flight)) return;
              flight.onArrived?.call();
              _refresh();
            },
          ),
      ],
    );
  }

  static final _small = TextStyle(
      color: Colors.white,
      fontSize: 12,
      fontWeight: FontWeight.w800,
      shadows: _outline);

  /// A dark edge around the letters, readable on any table without a box behind them.
  static final _outline = [
    for (var i = 0; i < 8; i++)
      Shadow(offset: Offset.fromDirection(i * math.pi / 4, 1.6)),
    const Shadow(blurRadius: 6),
  ];

  /// The game's score by team.
  List<int> _scores(GameSnapshot snapshot) {
    // The result is not given away while the last cards are still on the table. Until a hand is over, lastHand is the
    // one before it, which already counts.
    final early = _settling && snapshot.phase != 'PLAYING';
    return [
      for (final (team, score) in snapshot.scores.indexed)
        score - (early ? snapshot.lastHand?.score[team] ?? 0 : 0),
    ];
  }

  /// The game's score. Opens the sheet with every hand.
  Widget _scoreBoard(GameSnapshot snapshot, int mine) {
    final scores = _scores(snapshot);
    return Tooltip(
      message: snapshot.history.isEmpty ? '' : 'Show every hand',
      child: InkWell(
        key: const ValueKey('scores'),
        borderRadius: BorderRadius.circular(8),
        onTap: snapshot.history.isEmpty
            ? null
            : () => _openScoreSheet(snapshot, mine),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _scoreLine('US', scores[mine], _gold),
            _scoreLine('THEM', scores[1 - mine], Colors.white),
            Text('First to ${snapshot.targetScore}',
                style: _small.copyWith(fontSize: 11)),
          ],
        ),
      ),
    );
  }

  static const _cell = TextStyle(
      color: Colors.white70,
      fontSize: 12,
      height: 1.35,
      fontWeight: FontWeight.w700);

  /// Card points collected so far in the hand being played.
  Widget _handScore(GameSnapshot snapshot, int mine) {
    if (snapshot.phase != 'PLAYING') return const SizedBox.shrink();
    return Column(
      key: const ValueKey('hand-score'),
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        _scoreLine('US', snapshot.points[mine], _gold),
        _scoreLine('THEM', snapshot.points[1 - mine], Colors.white),
        Text('This hand', style: _small.copyWith(fontSize: 11)),
      ],
    );
  }

  Widget _scoreLine(String label, int score, Color color) => Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.baseline,
        textBaseline: TextBaseline.alphabetic,
        children: [
          SizedBox(width: 44, child: Text(label, style: _small)),
          Text('$score', style: _small.copyWith(color: color, fontSize: 20)),
        ],
      );

  List<List<int>> _runningTotals(GameSnapshot snapshot) {
    var total = const [0, 0];
    return [
      for (final hand in snapshot.history)
        total = [total[0] + hand.score[0], total[1] + hand.score[1]]
    ];
  }

  void _openScoreSheet(GameSnapshot snapshot, int mine) {
    final totals = _runningTotals(snapshot);
    Widget head(String text) => Padding(
          padding: const EdgeInsets.only(bottom: 8, left: 10),
          child: Text(text,
              textAlign: TextAlign.right,
              style: _cell.copyWith(color: Colors.white54)),
        );
    Widget score(HandResultView hand, List<int> total, int team, Color color) =>
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 5),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text('${total[team]}',
                  style: TextStyle(
                      color: color, fontSize: 16, fontWeight: FontWeight.w800)),
              Text('+${hand.score[team]}',
                  style: _cell.copyWith(fontSize: 11, color: Colors.white54)),
            ],
          ),
        );
    showDialog<void>(
      context: context,
      builder: (context) => Dialog(
        backgroundColor: const Color(0xFF10203C),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380, maxHeight: 520),
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Table(
              defaultVerticalAlignment: TableCellVerticalAlignment.middle,
              columnWidths: const {
                0: FixedColumnWidth(26),
                1: FlexColumnWidth(),
                2: FixedColumnWidth(58),
                3: FixedColumnWidth(58),
              },
              children: [
                TableRow(children: [
                  const SizedBox.shrink(),
                  const SizedBox.shrink(),
                  head('US'),
                  head('THEM')
                ]),
                for (final (index, hand) in snapshot.history.indexed)
                  TableRow(
                    decoration: const BoxDecoration(
                        border: Border(top: BorderSide(color: Colors.white12))),
                    children: [
                      Text('${index + 1}',
                          style: _cell.copyWith(color: Colors.white38)),
                      FittedBox(
                          fit: BoxFit.scaleDown,
                          alignment: Alignment.centerLeft,
                          child: Row(
                            spacing: 6,
                            children: [
                              Text(
                                  hand.contract.seat % 2 == mine
                                      ? 'Us'
                                      : 'Them',
                                  style: _cell),
                              Text(bidLabel(hand.contract.points),
                                  style: _cell),
                              SuitIcon(hand.contract.suit, size: 16),
                              if (hand.contract.multiplier > 1)
                                Text('×${hand.contract.multiplier}',
                                    style: _cell.copyWith(color: _pink)),
                              Icon(
                                  hand.made
                                      ? Icons.check_rounded
                                      : Icons.close_rounded,
                                  semanticLabel: hand.made ? 'made' : 'failed',
                                  size: 16,
                                  color: hand.made ? _green : _pink),
                            ],
                          )),
                      score(hand, totals[index], mine, _gold),
                      score(hand, totals[index], 1 - mine, Colors.white),
                    ],
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  static const _amount =
      TextStyle(color: _gold, fontSize: 18, fontWeight: FontWeight.w800);

  /// Cards put down together, spreading out.
  Widget _cardsDown(List<CardView> cards, String? trump) =>
      TweenAnimationBuilder<double>(
        tween: Tween(begin: 0.3, end: 1),
        duration: const Duration(milliseconds: 320),
        curve: Curves.easeOutBack,
        builder: (_, spread, __) => Row(
          key: const ValueKey('claimed-cards'),
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final (index, card) in sortedHand(cards, trump).indexed)
              Align(
                alignment: Alignment.centerRight,
                widthFactor: index == 0 ? 1 : 0.62 * spread,
                child: TableCard(card: card, height: _trickCard),
              ),
          ],
        ),
      );

  /// Until someone leads to the next trick, the last one can be looked at again.
  bool _canPeek(GameSnapshot snapshot) =>
      snapshot.phase == 'PLAYING' &&
      snapshot.trick.isEmpty &&
      snapshot.lastTrick != null &&
      !_settling;

  Widget _peekable(Widget pile) => Tooltip(
        message: _peeking ? 'Put it back' : 'See the last trick',
        child: InkWell(
          key: const ValueKey('peek'),
          borderRadius: BorderRadius.circular(10),
          onTap: () => setState(() => _peeking = !_peeking),
          child: DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: _gold, width: 2),
              color: _peeking ? const Color(0x40E5BD76) : null,
            ),
            child: pile,
          ),
        ),
      );

  /// The tricks a player won.
  Widget _pile(int tricks) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(
            height: _backCard,
            child: Stack(
              alignment: Alignment.center,
              children: [
                for (var index = 0; index < math.min(tricks, 4); index++)
                  Transform.rotate(
                    angle: (index - 1) * 0.22,
                    child: const TableCard(card: null, height: _backCard - 6),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 3),
          Text(tricks == 1 ? '1 trick' : '$tricks tricks',
              style: _small.copyWith(fontSize: 11)),
        ],
      );

  Widget _avatar(GameSnapshot snapshot, PlayerView player, double size) {
    final isCurrent = player.id == snapshot.currentPlayerId && !_dealing;
    return Opacity(
      opacity: player.suspended ? 0.45 : 1,
      child: Container(
        width: size,
        height: size,
        padding: const EdgeInsets.all(2),
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          border: Border.all(
              color: isCurrent ? _gold : Colors.white38,
              width: isCurrent ? 2.5 : 1),
          boxShadow: isCurrent
              ? [BoxShadow(color: _gold.withValues(alpha: 0.6), blurRadius: 12)]
              : null,
        ),
        child:
            ClipOval(child: widget.host.buildAvatar(context, player.id, null)),
      ),
    );
  }

  Widget _name(PlayerView player, {String suffix = ''}) => Text(
        '${player.name}$suffix',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(
            color: Colors.white, fontSize: 13, fontWeight: FontWeight.w700),
      );

  /// Who deals, and anything unusual about a player.
  String _note(GameSnapshot snapshot, PlayerView player) => player.left
      ? 'LEFT · BOT'
      : player.suspended
          ? 'AWAY'
          : _controller.offlinePlayerIds.contains(player.id)
              ? 'OFFLINE'
              : player.id == snapshot.dealerId
                  ? 'DEALER'
                  : '';

  Widget _noteText(GameSnapshot snapshot, PlayerView player) =>
      Text(_note(snapshot, player),
          style: const TextStyle(
              color: _gold, fontSize: 10, fontWeight: FontWeight.w800));

  /// Another player's cards, face down.
  Widget _backs(PlayerView player) {
    final count = _dealt[player.id] ?? player.cardCount;
    return SizedBox(
      height: _backCard,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (var index = 0; index < count; index++)
              Align(
                alignment: Alignment.centerRight,
                widthFactor: index == 0 ? 1 : 0.3,
                child: const TableCard(card: null, height: _backCard),
              ),
          ],
        ),
      ),
    );
  }

  Widget? _hostSeat(GameSnapshot snapshot, PlayerView player,
          {required bool stacked}) =>
      widget.look.seat?.call(context, (
        playerId: player.id,
        name: player.name,
        cardCount: _dealt[player.id] ?? player.cardCount,
        active: player.id == snapshot.currentPlayerId && !_dealing,
        connected: !player.suspended &&
            !_controller.offlinePlayerIds.contains(player.id),
        stacked: stacked,
      ));

  Widget _topSeat(GameSnapshot snapshot, PlayerView player) => Column(
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            spacing: 8,
            children: [
              if (_hostSeat(snapshot, player, stacked: false)
                  case final seat?) ...[
                Flexible(child: seat),
                _noteText(snapshot, player),
              ] else ...[
                _avatar(snapshot, player, 42),
                Flexible(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [_name(player), _noteText(snapshot, player)],
                  ),
                ),
              ],
              if (_bubble(snapshot, player) case final bubble?) bubble,
            ],
          ),
          const SizedBox(height: 8),
          _backs(player),
        ],
      );

  Widget _sideSeat(GameSnapshot snapshot, PlayerView player) => Column(
        children: [
          if (_hostSeat(snapshot, player, stacked: true) case final seat?)
            seat
          else ...[
            _avatar(snapshot, player, 46),
            const SizedBox(height: 3),
            _name(player),
          ],
          _noteText(snapshot, player),
          const SizedBox(height: 5),
          _backs(player),
        ],
      );

  Widget _selfName(GameSnapshot snapshot, PlayerView player) {
    final note = _note(snapshot, player);
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      spacing: 6,
      children: [
        _avatar(snapshot, player, 24),
        Flexible(child: _name(player, suffix: ' · YOU')),
        if (note.isNotEmpty) _noteText(snapshot, player),
        if (_bubble(snapshot, player) case final bubble?) bubble,
      ],
    );
  }

  /// What a player last said: belote, or their bid. Whoever took keeps the contract beside them for the whole hand.
  Widget? _bubble(GameSnapshot snapshot, PlayerView player) {
    Widget bubble(List<Widget> children,
            {Color color = const Color(0xE60B0F12)}) =>
        Container(
          key: ValueKey('bubble-${player.id}'),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
          decoration: BoxDecoration(
            color: color,
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: _gold.withValues(alpha: 0.7)),
          ),
          child: Row(
              mainAxisSize: MainAxisSize.min, spacing: 6, children: children),
        );
    Widget text(String value, [Color color = Colors.white]) => Text(value,
        style:
            TextStyle(color: color, fontSize: 14, fontWeight: FontWeight.w800));

    if (_call case final call? when call.playerId == player.id) {
      return TweenAnimationBuilder<double>(
        key: ValueKey(call.word),
        tween: Tween(begin: _still ? 1 : 0.4, end: 1),
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOutBack,
        builder: (_, scale, child) =>
            Transform.scale(scale: scale, child: child),
        child: bubble([text(call.word, Colors.black)], color: _gold),
      );
    }
    if (_dealing) return null;
    if (snapshot.phase != 'BIDDING') {
      final contract = snapshot.contract;
      if (contract == null || snapshot.players[contract.seat].id != player.id) {
        return null;
      }
      return bubble([
        text(bidLabel(contract.points), _gold),
        SuitIcon(contract.suit, size: 20),
        if (contract.multiplier > 1) text('×${contract.multiplier}', _pink),
      ]);
    }
    final bid = snapshot.bids
        .where((bid) => snapshot.players[bid.seat].id == player.id)
        .lastOrNull;
    return switch (bid?.kind) {
      null => null,
      'pass' => bubble([text('PASS', Colors.white60)]),
      'bid' => bubble(
          [text(bidLabel(bid!.points!), _gold), SuitIcon(bid.suit!, size: 20)]),
      final kind =>
        bubble([text(kind == 'contre' ? 'CONTRÉ' : 'SURCONTRÉ', _pink)]),
    };
  }

  /// The bid to beat, in the middle of the table, with an arrow to whoever made it.
  Widget _standingBid(GameSnapshot snapshot, ContractView contract) {
    final from = _fromSelf(snapshot, contract.seat);
    final bid = Container(
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 9),
      decoration: BoxDecoration(
        color: const Color(0xE60B0F12),
        borderRadius: BorderRadius.circular(34),
        border: Border.all(color: _gold, width: 2),
        boxShadow: [
          BoxShadow(color: _gold.withValues(alpha: 0.45), blurRadius: 18)
        ],
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 9,
        children: [
          Text(bidLabel(contract.points),
              style: const TextStyle(
                  color: _gold,
                  fontSize: 34,
                  height: 1.1,
                  fontWeight: FontWeight.w900)),
          SuitIcon(contract.suit, size: 34),
          if (contract.multiplier > 1)
            Text('×${contract.multiplier}',
                style: const TextStyle(
                    color: _pink, fontSize: 26, fontWeight: FontWeight.w900)),
        ],
      ),
    );
    final arrow = Icon(
      key: const ValueKey('bid-arrow'),
      const [
        Icons.arrow_downward_rounded,
        Icons.arrow_forward_rounded,
        Icons.arrow_upward_rounded,
        Icons.arrow_back_rounded,
      ][from],
      color: _gold,
      size: 40,
    );
    final first = from == 2 || from == 3;
    return Semantics(
      label:
          '${snapshot.players[contract.seat].name} bid ${bidLabel(contract.points)} ${contract.suit}',
      excludeSemantics: true,
      // Each new bid pops in.
      child: TweenAnimationBuilder<double>(
        key: ValueKey(
            'standing-${contract.seat}-${contract.points}-${contract.suit}'),
        tween: Tween(begin: _still ? 1 : 0.5, end: 1),
        duration: const Duration(milliseconds: 420),
        curve: Curves.easeOutBack,
        builder: (_, scale, child) =>
            Transform.scale(scale: scale, child: child),
        child: Flex(
          direction: from.isEven ? Axis.vertical : Axis.horizontal,
          mainAxisSize: MainAxisSize.min,
          spacing: 4,
          children: first ? [arrow, bid] : [bid, arrow],
        ),
      ),
    );
  }

  Widget _tableCard(GameSnapshot snapshot, PlayView play,
      {required bool wins}) {
    final at = _trickSpot + _trickOffset(_fromSelf(snapshot, play.seat));
    // A trick that is looked at again is simply there.
    final origin = _peeking ? null : _origins[play.card];
    return Positioned(
      key: ValueKey('trick-${play.card}'),
      left: at.dx - _trickCard * cardAspect / 2,
      top: at.dy - _trickCard / 2,
      // Another card can be dropped on it.
      child: IgnorePointer(
          child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(10),
          boxShadow:
              wins ? const [BoxShadow(color: _gold, blurRadius: 16)] : null,
        ),
        child: Semantics(
          label: '${snapshot.players[play.seat].name} played ${play.card}',
          child: DealtCard(
            card: play.card,
            height: _trickCard,
            canvas: _canvasKey,
            origin: (
              center: origin?.center ?? Offset.zero,
              height: origin?.height ?? _trickCard
            ),
            delayMs: origin == null ? null : 0,
            faceUp: origin?.faceUp ?? false,
          ),
        ),
      )),
    );
  }

  /// Your cards. On your turn the ones you may play stand up, and the others are dimmed.
  Widget _hand(GameSnapshot snapshot, double width) {
    final hand = _sorted(snapshot);
    const cardWidth = _handCard * cardAspect;
    final step = hand.length < 2
        ? 0.0
        : math.min(cardWidth * 0.74, (width - cardWidth) / (hand.length - 1));
    final left = (width - cardWidth - step * (hand.length - 1)) / 2;
    // The last card plays itself.
    final choosing = hand.length > 1 &&
        snapshot.legalCards.isNotEmpty &&
        !_settling &&
        _movedAt != snapshot.revision;
    final held = _held?.cards ?? const <CardView>[];
    return Stack(
      clipBehavior: Clip.none,
      children: [
        // What is dragged goes over the rest.
        for (final lifted in [false, true])
          for (final (index, card) in hand.indexed)
            if (held.contains(card) == lifted)
              _handCardAt(card, left + step * index,
                  playable: choosing && snapshot.legalCards.contains(card),
                  dimmed: choosing && !snapshot.legalCards.contains(card)),
        if (_canClaim(snapshot)) _grip(snapshot, width),
      ],
    );
  }

  void _putBack() {
    _held = null;
    _claiming = false;
  }

  void _playCard(CardView card) {
    setState(() => _movedAt = _controller.snapshot!.revision);
    _controller.play(card);
  }

  /// How far the held cards are from their place in the hand.
  Offset get _lift => _claiming
      ? _claimSpot - (_seatSpots[0] - const Offset(0, 16))
      : _held!.by;

  /// Lets [child] drag [cards]. The cards themselves follow the pointer, so there is no separate picture of them.
  Widget _draggable(List<CardView> cards,
          {required bool enabled, required Widget child}) =>
      Draggable<List<CardView>>(
        data: cards,
        feedback: const SizedBox.shrink(),
        maxSimultaneousDrags:
            enabled && (_held == null || _held!.cards == cards) ? 1 : 0,
        onDragStarted: () =>
            setState(() => _held = (cards: cards, by: Offset.zero)),
        onDragUpdate: (details) {
          final held = _held;
          final canvas =
              _canvasKey.currentContext?.findRenderObject() as RenderBox?;
          if (held == null || canvas == null) return;
          final at = details.globalPosition;
          setState(() => _held = (
                cards: held.cards,
                by: held.by +
                    canvas.globalToLocal(at) -
                    canvas.globalToLocal(at - details.delta),
              ));
        },
        onDragEnd: (details) {
          final held = _held;
          if (details.wasAccepted || held == null) return;
          setState(() => _held = null);
          // A mouse that slipped a little during a click.
          if (cards.length == 1 && held.by.distance < 12) {
            _playCard(cards.single);
          }
        },
        child: child,
      );

  /// The middle of the table, while cards are dragged: one is played, the whole hand claims the rest.
  Widget _dropZone(GameSnapshot snapshot) => DragTarget<List<CardView>>(
        key: const ValueKey('drop-zone'),
        hitTestBehavior: HitTestBehavior.opaque,
        onAcceptWithDetails: (details) => details.data.length == 1
            ? _playCard(details.data.single)
            : _askClaim(snapshot),
        builder: (_, __, ___) => const SizedBox.expand(),
      );

  Widget _handCardAt(CardView card, double left,
      {required bool playable, required bool dimmed}) {
    final lifted = _held?.cards.contains(card) ?? false;
    final by = lifted ? _lift : Offset.zero;
    return AnimatedPositioned(
      key: ValueKey('hand-$card'),
      duration:
          Duration(milliseconds: _still || (lifted && !_claiming) ? 0 : 250),
      curve: Curves.easeOut,
      left: left + by.dx,
      top: _gripSpace + (playable || lifted ? 0 : 16) + by.dy,
      // The drop zone is found under the card.
      child: IgnorePointer(
        ignoring: lifted,
        child: Semantics(
          button: playable,
          label: playable ? 'Play $card' : '$card',
          excludeSemantics: true,
          onTap: playable ? () => _playCard(card) : null,
          child: MouseRegion(
            cursor: playable ? SystemMouseCursors.click : MouseCursor.defer,
            child: _draggable(
              [card],
              enabled: playable,
              child: GestureDetector(
                onTap: playable ? () => _playCard(card) : null,
                child: ColorFiltered(
                  colorFilter: ColorFilter.mode(
                      dimmed ? const Color(0x8C000000) : Colors.transparent,
                      BlendMode.srcATop),
                  child: DealtCard(
                    key: _handKeys.putIfAbsent(card, GlobalKey.new),
                    card: card,
                    height: _handCard,
                    canvas: _canvasKey,
                    origin: (center: _trickSpot, height: _backCard),
                    delayMs: _handDelays[card],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  bool _canClaim(GameSnapshot snapshot) =>
      snapshot.canClaim &&
      !snapshot.self.suspended &&
      !_settling &&
      _movedAt != snapshot.revision;

  /// Drags the whole hand to the middle, to claim every trick that is left.
  Widget _grip(GameSnapshot snapshot, double width) {
    final lifted = (_held?.cards.length ?? 0) > 1;
    // Fades on the way to the middle, and is gone just before it.
    const goneAt = 60.0;
    final way = _seatSpots[0] -
        const Offset(0, _handCard / 2 + _gripSpace - 4) -
        _trickSpot;
    final opacity = _claiming
        ? 0.0
        : lifted
            ? (((way + _held!.by).distance - goneAt) / (way.distance - goneAt))
                .clamp(0.0, 1.0)
            : 1.0;
    final by = lifted ? _lift : Offset.zero;
    return AnimatedPositioned(
      key: const ValueKey('grip'),
      duration:
          Duration(milliseconds: _still || (lifted && !_claiming) ? 0 : 250),
      curve: Curves.easeOut,
      left: by.dx,
      top: by.dy,
      width: width,
      height: 40,
      child: IgnorePointer(
        ignoring: lifted,
        child: Center(
          child: AnimatedOpacity(
            opacity: opacity,
            duration: Duration(
                milliseconds: _still || (lifted && !_claiming) ? 0 : 250),
            child: Semantics(
              button: true,
              label: 'Efrech, the rest is mine',
              excludeSemantics: true,
              onTap: () => _askClaim(snapshot),
              child: MouseRegion(
                cursor: SystemMouseCursors.grab,
                child: _draggable(
                  snapshot.hand,
                  enabled: true,
                  child: Container(
                    height: 40,
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                    decoration: BoxDecoration(
                      color: const Color(0xCC0B0F12),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(color: _gold),
                    ),
                    child: const Row(
                      mainAxisSize: MainAxisSize.min,
                      spacing: 6,
                      children: [
                        Icon(Icons.arrow_upward_rounded,
                            color: _gold, size: 20),
                        Text('Efrech',
                            style: TextStyle(
                                color: _gold,
                                fontSize: 16,
                                fontWeight: FontWeight.w800)),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  // ---------------------------------------------------------------- choices

  Widget _controls(GameSnapshot snapshot, int mine) {
    // The game-over popup covers the table and holds all the choices.
    if (snapshot.phase == 'GAME_OVER' || _settling || _dealing) {
      return const SizedBox.shrink();
    }
    final legalBids = snapshot.legalBids;
    final child = snapshot.self.suspended
        ? Column(
            spacing: 10,
            children: [
              const Text(
                'You were away, so a bot is playing for you.',
                textAlign: TextAlign.center,
                style: TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.w700,
                    shadows: [Shadow(blurRadius: 6)]),
              ),
              _wideButton('RESUME PLAYING', _controller.resume),
            ],
          )
        : snapshot.phase == 'HAND_COMPLETE'
            ? _handResult(snapshot, mine)
            : legalBids != null && _movedAt != snapshot.revision
                ? BidPicker(
                    legal: legalBids,
                    onBid: (kind, {points, suit}) {
                      setState(() => _movedAt = snapshot.revision);
                      _controller.bid(kind, points: points, suit: suit);
                    },
                  )
                : null;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (_controller.errorMessage != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(_controller.errorMessage!,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Color(0xFFFF9A9F), fontSize: 12)),
          ),
        if (child != null) child,
      ],
    );
  }

  /// A wrong claim costs the whole hand, so it is asked again, with the cards in the middle.
  void _askClaim(GameSnapshot snapshot) => setState(() {
        _held = (cards: snapshot.hand, by: Offset.zero);
        _claiming = true;
      });

  Widget _claimQuestion(GameSnapshot snapshot) {
    final contract = snapshot.contract!;
    final penalty =
        (contract.points == capot ? 500 : 160) * contract.multiplier;
    const text = TextStyle(
        color: Colors.white, fontSize: 15, fontWeight: FontWeight.w700);
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: _still ? 1 : 0.6, end: 1),
      duration: const Duration(milliseconds: 320),
      curve: Curves.easeOutBack,
      builder: (_, scale, child) => Transform.scale(scale: scale, child: child),
      child: Container(
        key: const ValueKey('claim-question'),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: const Color(0xF20B0F12),
          borderRadius: BorderRadius.circular(22),
          border: Border.all(color: _gold, width: 2),
          boxShadow: [
            BoxShadow(color: _gold.withValues(alpha: 0.35), blurRadius: 18)
          ],
        ),
        child: Column(
          spacing: 8,
          children: [
            Text('Take all ${snapshot.hand.length} tricks?',
                style: const TextStyle(
                    color: _gold, fontSize: 22, fontWeight: FontWeight.w900)),
            Text.rich(
              TextSpan(
                text: 'If they win even one, they score ',
                children: [
                  TextSpan(
                      text: '$penalty', style: const TextStyle(color: _pink)),
                  const TextSpan(text: ' and you get nothing.'),
                ],
              ),
              textAlign: TextAlign.center,
              style: text,
            ),
            const SizedBox(height: 2),
            Row(
              spacing: 10,
              children: [
                Expanded(
                    child: _wideButton('KEEP PLAYING', () => setState(_putBack),
                        color: const Color(0xFF273139))),
                Expanded(
                  child: _wideButton('EFRECH', () {
                    setState(() => _movedAt = snapshot.revision);
                    _controller.claim();
                  }),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _handResult(GameSnapshot snapshot, int mine) {
    final here =
        snapshot.players.where((player) => !player.suspended && !player.bot);
    final ready = here.where((player) => player.ready).length;
    return Column(
      children: [
        _resultText(snapshot, snapshot.lastHand!, mine),
        const SizedBox(height: 12),
        _wideButton(
            snapshot.self.ready
                ? 'READY · WAITING FOR PLAYERS $ready/${here.length}'
                : 'CONTINUE',
            snapshot.self.ready ? null : _controller.continueGame),
      ],
    );
  }

  /// The trick that broke a claim, with who played what.
  Widget _losingTrick(GameSnapshot snapshot, TrickView trick) => Padding(
        key: const ValueKey('losing-trick'),
        padding: const EdgeInsets.only(top: 8),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 10,
          children: [
            for (final play in trick.plays)
              Column(
                mainAxisSize: MainAxisSize.min,
                spacing: 4,
                children: [
                  DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(6),
                      boxShadow: play.seat == trick.winner
                          ? const [
                              BoxShadow(
                                  color: _pink, blurRadius: 12, spreadRadius: 2)
                            ]
                          : null,
                    ),
                    child: TableCard(card: play.card, height: 68),
                  ),
                  SizedBox(
                    width: 64,
                    child: Text(snapshot.players[play.seat].name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                        style: _small.copyWith(
                            fontSize: 11,
                            color: play.seat == trick.winner ? _pink : null)),
                  ),
                ],
              ),
          ],
        ),
      );

  /// Who bid what, the defenders' count, which alone decides the hand, and what each team scores.
  Widget _resultText(GameSnapshot snapshot, HandResultView hand, int mine) {
    final contract = hand.contract;
    final weBid = contract.seat % 2 == mine;
    const bidStyle = TextStyle(
        color: Colors.white, fontSize: 18, fontWeight: FontWeight.w900);
    // The defenders contre, the bidders surcontre: the last to double is the one who won or lost.
    final (call, won) = switch (contract.multiplier) {
      4 => ('SURCONTRÉ', hand.made),
      2 => ('CONTRÉ', !hand.made),
      _ => (contract.points == capot ? 'CAPOT' : 'BID', hand.made),
    };
    final defenders = 1 - contract.seat % 2;
    final belote = hand.beloteTeam;
    // Whoever holds it, its 20 goes to the other team if the holders score nothing.
    final beloteTo =
        belote == null || hand.score[belote] > 0 ? belote : 1 - belote;
    Widget row(String label, int team, Color color) => Row(
          key: ValueKey('result-$label'),
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
                width: 56,
                child: Text(label, style: _small.copyWith(fontSize: 14))),
            SizedBox(
              width: 78,
              child: Text('+${hand.score[team]}',
                  style: TextStyle(
                      color: color, fontSize: 26, fontWeight: FontWeight.w900)),
            ),
            // Kept free in the other row, so the columns line up.
            if (belote != null)
              SizedBox(
                width: 130,
                child: team != beloteTo
                    ? null
                    : Text('${hand.score[team] - 20} + 20 belote',
                        style: _small.copyWith(
                            color: _gold,
                            fontSize: 13,
                            fontWeight: FontWeight.w900)),
              ),
          ],
        );
    final tally = Row(
      key: const ValueKey('result-tally'),
      mainAxisSize: MainAxisSize.min,
      spacing: 8,
      children: [
        Text(weBid ? 'THEM' : 'US',
            style:
                bidStyle.copyWith(fontSize: 15, color: weBid ? _pink : _green)),
        Text('${hand.cards[defenders]}', style: bidStyle),
        Icon(Icons.arrow_forward_rounded,
            color: Colors.white, size: 18, shadows: _outline),
        Text('${hand.points[defenders] - (belote == defenders ? 20 : 0)}',
            style: bidStyle),
      ],
    );
    return DefaultTextStyle.merge(
        style: TextStyle(shadows: _outline),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // Clear of the tricks beside it on a phone.
            ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 240),
                child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Row(
                      key: const ValueKey('result-bid'),
                      mainAxisSize: MainAxisSize.min,
                      spacing: 6,
                      children: [
                        Text(weBid ? 'US' : 'THEM',
                            style: bidStyle.copyWith(
                                color: weBid ? _green : _pink)),
                        Text(bidLabel(contract.points), style: bidStyle),
                        SuitIcon(contract.suit, size: 20),
                        if (contract.multiplier > 1)
                          Text('×${contract.multiplier}', style: bidStyle),
                        const SizedBox(width: 4),
                        Text('$call ${won ? 'SUCCESSFUL' : 'FAILED'}',
                            style:
                                bidStyle.copyWith(color: won ? _green : _pink)),
                      ],
                    ))),
            const SizedBox(height: 6),
            // A failed claim gives everything away and a capot is about tricks, whatever the cards.
            if (snapshot.claim?.good != false && contract.points != capot) ...[
              tally,
              const SizedBox(height: 6),
            ],
            row('US', mine, _green),
            row('THEM', 1 - mine, _pink),
            if (snapshot.claim case final claim? when !claim.good)
              _losingTrick(snapshot, claim.counter.last),
          ],
        ));
  }

  Widget _wideButton(String label, VoidCallback? onPressed, {Color? color}) =>
      SizedBox(
        width: 300,
        child: FilledButton(
          onPressed: onPressed,
          style: FilledButton.styleFrom(
            backgroundColor: color ?? widget.look.action ?? _red,
            foregroundColor: Colors.white,
            disabledBackgroundColor: Colors.black45,
            disabledForegroundColor: Colors.white60,
            shape: widget.look.buttonShape,
            padding: const EdgeInsets.symmetric(vertical: 14),
          ),
          child: Text(label,
              style: const TextStyle(
                  fontWeight: FontWeight.w800, letterSpacing: 1)),
        ),
      );

  Widget _gameOverPopup(GameSnapshot snapshot) {
    final mine = snapshot.selfSeat % 2;
    final won = snapshot.winnerTeam == mine;
    final winners = [
      for (final player in snapshot.players)
        if (player.team == snapshot.winnerTeam) player.name
    ].join(' & ');
    final ownerId = snapshot.ownerId;
    return ColoredBox(
      color: Colors.black.withValues(alpha: 0.6),
      child: Center(
        child: SingleChildScrollView(
          child: Container(
            constraints: const BoxConstraints(maxWidth: 360),
            margin: const EdgeInsets.all(24),
            padding: const EdgeInsets.all(22),
            decoration: BoxDecoration(
              color: const Color(0xFF141A1F),
              borderRadius: BorderRadius.circular(22),
              border: Border.all(color: _gold.withValues(alpha: 0.35)),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              spacing: 10,
              children: [
                Icon(won ? Icons.emoji_events_rounded : Icons.flag_rounded,
                    color: _gold, size: 44),
                Text(won ? 'YOUR TEAM WINS' : 'YOUR TEAM LOSES',
                    style: const TextStyle(
                        color: _gold,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 1.5)),
                Text(winners,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 20,
                        fontWeight: FontWeight.w800)),
                Text(
                    'Us ${snapshot.scores[mine]} – ${snapshot.scores[1 - mine]} Them',
                    style: const TextStyle(color: Colors.white70)),
                if (snapshot.lastHand case final hand?)
                  FittedBox(child: _resultText(snapshot, hand, mine)),
                if (_controller.errorMessage != null)
                  Text(_controller.errorMessage!,
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: _pink, fontSize: 12)),
                // Only lobby games can be replayed; the owner reopens the lobby, others ready up for it.
                if (ownerId != null)
                  _wideButton(
                      ownerId == widget.launch.viewerId ? 'RESTART' : 'READY',
                      _controller.rematch),
                _wideButton('LEAVE TABLE', _controller.leave,
                    color: const Color(0xFF273139)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
