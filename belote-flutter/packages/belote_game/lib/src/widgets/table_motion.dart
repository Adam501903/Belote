import 'dart:async';
import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:playing_cards/playing_cards.dart' as playing_cards;

import '../models/card_view.dart';

/// How long one card takes from the deck to its place.
const cardFlightMs = 450;

enum CardDesign { french, classic }

/// The deck on the table. `classic` is the English-style deck of the `playing_cards` package.
const cardDesign = CardDesign.french;

/// A card's width for its height.
const cardAspect = cardDesign == CardDesign.french ? 500 / 727 : 64 / 89;

AssetImage _frenchFace(CardView card) =>
    AssetImage('assets/belote/cards/${card.rank}_${card.suit}.png',
        package: 'belote_game');

const _back =
    AssetImage('assets/card_imagery/back_001.png', package: 'playing_cards');

/// Loads all the card artwork up front, so no card is blank on its first way across the table.
void preloadCards(BuildContext context) {
  final images = [
    _back,
    if (cardDesign == CardDesign.french) ...[
      for (final suit in suitOrder)
        for (final rank in cardRanks)
          _frenchFace(CardView(rank: rank, suit: suit)),
    ] else
      for (final name in [
        for (final rank in ['j', 'q', 'k'])
          for (final suit in ['c', 'd', 'h', 's']) '$rank$suit',
      ])
        AssetImage('assets/card_imagery/$name.png', package: 'playing_cards'),
    for (final suit in ['club', 'diamond', 'heart', 'spade'])
      AssetImage('assets/card_imagery/$suit.png', package: 'playing_cards'),
  ];
  for (final image in images) {
    // Only a head start: a card still loads its own artwork.
    unawaited(precacheImage(image, context, onError: (_, __) {}));
  }
}

/// A card face, or the back when [card] is null.
class TableCard extends StatelessWidget {
  const TableCard({super.key, required this.card, required this.height});

  final CardView? card;
  final double height;

  @override
  Widget build(BuildContext context) =>
      cardDesign == CardDesign.french ? _french() : _classic();

  Widget _french() => SizedBox(
        width: height * cardAspect,
        height: height,
        child: Material(
          color: Colors.white,
          elevation: 3,
          borderRadius: BorderRadius.circular(height * 0.032),
          clipBehavior: Clip.antiAlias,
          child: Padding(
            // The back has no margin of its own.
            padding: EdgeInsets.all(card == null ? height * 0.025 : 0),
            child: Image(
              image: card == null ? _back : _frenchFace(card!),
              fit: BoxFit.fill,
              filterQuality: FilterQuality.medium,
              excludeFromSemantics: true,
            ),
          ),
        ),
      );

  Widget _classic() => SizedBox(
        height: height,
        child: playing_cards.PlayingCardView(
          card: card?.toPlayingCard() ??
              playing_cards.PlayingCard(
                  playing_cards.Suit.spades, playing_cards.CardValue.ace),
          showBack: card == null,
          elevation: 3,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: const BorderSide(color: Color(0xFFD8D1C2), width: 0.5),
          ),
        ),
      );
}

/// [card] turning over: its back at 0, its face at 1.
Widget _turning(CardView? card, double height, double t) {
  final showFace = t >= 0.5;
  return Transform(
    alignment: Alignment.center,
    transform: Matrix4.identity()
      ..setEntry(3, 2, 0.001)
      ..rotateY(math.pi * (showFace ? t - 1 : t)),
    child: TableCard(card: showFace ? card : null, height: height),
  );
}

/// A card in its place on the table. With [delayMs] it first waits, then comes from [origin] and turns over on the way,
/// unless it was already [faceUp]. Only the values it is first built with count.
class DealtCard extends StatefulWidget {
  const DealtCard({
    super.key,
    required this.card,
    required this.height,
    required this.canvas,
    required this.origin,
    this.delayMs,
    this.faceUp = false,
  });

  final CardView? card;
  final double height;

  /// The table's canvas, and the center and card height on it where this card comes from.
  final GlobalKey canvas;
  final ({Offset center, double height}) origin;
  final int? delayMs;
  final bool faceUp;

  @override
  State<DealtCard> createState() => _DealtCardState();
}

class _DealtCardState extends State<DealtCard>
    with SingleTickerProviderStateMixin {
  late final _motion = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: cardFlightMs),
      value: widget.delayMs == null ? 1 : 0);
  late final bool _faceUp = widget.faceUp;
  Timer? _wait;
  Offset _from = Offset.zero;
  double _fromScale = 1;

  @override
  void initState() {
    super.initState();
    if (widget.delayMs case final delay?) {
      // The way from its origin is only known once this card has been laid out.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _wait = Timer(Duration(milliseconds: delay), _start);
      });
    }
  }

  void _start() {
    final box = context.findRenderObject() as RenderBox?;
    final canvas =
        widget.canvas.currentContext?.findRenderObject() as RenderBox?;
    if (box != null && canvas != null && box.hasSize) {
      final deck =
          box.globalToLocal(canvas.localToGlobal(widget.origin.center));
      final deckTop = box.globalToLocal(canvas.localToGlobal(
          widget.origin.center - Offset(0, widget.origin.height / 2)));
      setState(() {
        _from = deck - box.size.center(Offset.zero);
        _fromScale = 2 * (deck.dy - deckTop.dy) / box.size.height;
      });
    }
    _motion.forward();
  }

  @override
  void dispose() {
    _wait?.cancel();
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _motion,
      builder: (context, _) {
        if (_motion.isCompleted) {
          return TableCard(card: widget.card, height: widget.height);
        }
        final turning = _faceUp
            ? TableCard(card: widget.card, height: widget.height)
            : _turning(widget.card, widget.height, _motion.value);
        final t = Curves.easeOutCubic.transform(_motion.value);
        return Opacity(
          opacity: _motion.isDismissed ? 0 : 1,
          child: Transform.translate(
            offset: _from * (1 - t),
            child: Transform.rotate(
              angle: _faceUp ? 0 : (1 - t) * 0.9,
              child: Transform.scale(
                  scale: _fromScale + (1 - _fromScale) * t, child: turning),
            ),
          ),
        );
      },
    );
  }
}

/// Something crossing the table, removed when it arrives.
class TableFlight {
  TableFlight({
    required this.from,
    required this.to,
    required this.build,
    this.delayMs = 0,
    this.flyMs = 450,
    this.holdMs = 0,
    this.toScale = 1,
    this.onArrived,
  });

  final Offset from;
  final Offset to;
  final Widget Function(double t) build;
  final int delayMs;
  final int flyMs;

  /// How long it stays in view after arriving.
  final int holdMs;
  final double toScale;
  final VoidCallback? onArrived;
}

class FlightView extends StatelessWidget {
  const FlightView({super.key, required this.flight, required this.onEnd});

  final TableFlight flight;
  final VoidCallback onEnd;

  @override
  Widget build(BuildContext context) {
    final total = flight.delayMs + flight.flyMs + flight.holdMs;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: Duration(milliseconds: total),
      onEnd: onEnd,
      builder: (context, time, _) {
        final t = Curves.easeInOutCubic.transform(
            ((time * total - flight.delayMs) / flight.flyMs).clamp(0.0, 1.0));
        final at = Offset.lerp(flight.from, flight.to, t)!;
        return Positioned(
          left: at.dx,
          top: at.dy,
          child: FractionalTranslation(
            translation: const Offset(-0.5, -0.5),
            child: IgnorePointer(
              child: ExcludeSemantics(
                child: Transform.scale(
                    scale: 1 + (flight.toScale - 1) * t,
                    child: flight.build(t)),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// The deck. Each time [shuffles] goes up, its halves are pulled apart and riffled together.
class CardDeck extends StatefulWidget {
  const CardDeck({super.key, required this.height, required this.shuffles});

  final double height;
  final int shuffles;

  @override
  State<CardDeck> createState() => _CardDeckState();
}

class _CardDeckState extends State<CardDeck>
    with SingleTickerProviderStateMixin {
  static const _cards = 8;
  static const _riffles = 3;

  late final _motion = AnimationController(
      vsync: this, duration: const Duration(milliseconds: 1100));

  @override
  void didUpdateWidget(CardDeck old) {
    super.didUpdateWidget(old);
    if (widget.shuffles > old.shuffles) _motion.forward(from: 0);
  }

  @override
  void dispose() {
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Deck',
      child: AnimatedBuilder(
        animation: _motion,
        builder: (context, _) => Stack(
          clipBehavior: Clip.none,
          children: [
            for (var index = 0; index < _cards; index++) _card(index),
          ],
        ),
      ),
    );
  }

  Widget _card(int index) {
    final side = index.isEven ? -1 : 1;
    // Cards fall one after the other, so each lags a little behind the one below it.
    final time = _motion.isAnimating
        ? (_motion.value * (_riffles + 0.3) - index * 0.04)
            .clamp(0.0, _riffles.toDouble())
        : 0.0;
    final apart = math.sin((time % 1) * math.pi);
    return Transform.translate(
      offset: Offset(side * apart * widget.height * 0.42,
          -index * 0.9 - apart * index * 1.5),
      child: Transform.rotate(
        angle: side * apart * 0.22,
        child: TableCard(card: null, height: widget.height),
      ),
    );
  }
}
