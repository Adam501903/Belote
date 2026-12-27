import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../host/table_look.dart';
import '../models/card_view.dart';
import '../models/game_snapshot.dart';
import 'suit_icon.dart';

const _red = Color(0xFFD52B3E);
const _gold = Color(0xFFE5BD76);

String bidLabel(int points) => points == capot ? 'CAPOT' : '$points';

/// Every bid there is, lowest first.
const bidSteps = [90, 100, 110, 120, 130, 140, 150, 160, 170, 180, capot];

/// Set the contract dial to an amount, choose the trump suit, and bid; or pass, contre or surcontre.
class BidPicker extends StatefulWidget {
  const BidPicker({super.key, required this.legal, required this.onBid});

  final LegalBidsView legal;
  final void Function(String kind, {int? points, String? suit}) onBid;

  @override
  State<BidPicker> createState() => _BidPickerState();
}

class _BidPickerState extends State<BidPicker> {
  int? _points;
  String? _suit;

  @override
  Widget build(BuildContext context) {
    if (!widget.legal.turn) {
      // Where the button is on your own turn, so it does not jump when that comes.
      return Padding(
        padding: EdgeInsets.only(top: ContractDial.size.height + 12),
        child: SizedBox(
          width: ContractDial.size.width,
          child: Row(
            spacing: 8,
            children: [
              const Spacer(),
              _button('CONTRÉ', const Color(0xFF8A5A12),
                  () => widget.onBid('contre')),
              const Spacer(flex: 2),
            ],
          ),
        ),
      );
    }
    final amounts = widget.legal.amounts(_suit);
    // Changing to a suit without the belote brings 170 or 180 back to the most it allows.
    final points = amounts.contains(_points)
        ? _points
        : amounts.where((each) => each < (_points ?? 0)).lastOrNull ??
            amounts.firstOrNull;
    return SizedBox(
      width: ContractDial.size.width,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: 12,
        children: [
          if (points != null)
            ContractDial(
              amounts: amounts,
              value: points,
              suit: _suit,
              onChanged: (value) => setState(() => _points = value),
              onSuit: (suit) => setState(() => _suit = suit),
            ),
          Row(
            spacing: 8,
            children: [
              _button(
                  'PASS', const Color(0xFF273139), () => widget.onBid('pass')),
              if (widget.legal.contre)
                _button('CONTRÉ', const Color(0xFF8A5A12),
                    () => widget.onBid('contre')),
              if (widget.legal.surcontre)
                _button('SURCONTRÉ', const Color(0xFF8A5A12),
                    () => widget.onBid('surcontre')),
              if (points != null)
                _button(
                    _suit == null ? 'PICK A SUIT' : 'BID ${bidLabel(points)}',
                    TableLookScope.of(context).action ?? _red,
                    _suit == null
                        ? null
                        : () =>
                            widget.onBid('bid', points: points, suit: _suit),
                    flex: 2),
            ],
          ),
        ],
      ),
    );
  }

  Widget _button(String label, Color color, VoidCallback? onPressed,
          {int flex = 1}) =>
      Expanded(
        flex: flex,
        child: FilledButton(
          onPressed: onPressed,
          style: FilledButton.styleFrom(
            backgroundColor: color,
            foregroundColor: Colors.white,
            disabledBackgroundColor: Colors.black45,
            disabledForegroundColor: Colors.white60,
            shape: TableLookScope.of(context).buttonShape,
            padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 6),
          ),
          child: FittedBox(
            child: Text(label,
                maxLines: 1,
                style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.5)),
          ),
        ),
      );
}

/// A half-circle gauge of all the bids, heating up from 90 to capot, with the contract being built inside it. Tap a bid,
/// drag along the arc, or use the arrow keys.
class ContractDial extends StatelessWidget {
  const ContractDial({
    super.key,
    required this.amounts,
    required this.value,
    required this.suit,
    required this.onChanged,
    required this.onSuit,
  });

  /// The bids allowed now, lowest first; the others stay dark.
  final List<int> amounts;
  final int value;

  final String? suit;
  final ValueChanged<int> onChanged;
  final ValueChanged<String> onSuit;

  static const size = Size(360, 178);
  static const _center = Offset(180, 172);
  static const _outer = 160.0;
  static const _inner = 112.0;
  static const _sweep = math.pi / 11;

  /// The middle of a bid's segment.
  static Offset spot(int points) {
    final angle = math.pi + (bidSteps.indexOf(points) + 0.5) * _sweep;
    return _center + Offset.fromDirection(angle, (_outer + _inner) / 2);
  }

  void _pick(Offset at) {
    final from = at - _center;
    // The suits lie inside the arc.
    if (from.distance < _inner - 14) return;
    final angle =
        from.dy >= 0 ? (from.dx < 0 ? 0.0 : math.pi) : from.direction + math.pi;
    final index = (angle / _sweep).floor().clamp(0, bidSteps.length - 1);
    _set(index);
  }

  /// The nearest bid allowed.
  void _set(int index) {
    final next = amounts.reduce((best, each) =>
        (bidSteps.indexOf(each) - index).abs() <
                (bidSteps.indexOf(best) - index).abs()
            ? each
            : best);
    if (next != value) onChanged(next);
  }

  int _near(int by) => amounts[
      (amounts.indexOf(value) + by).clamp(0, amounts.length - 1).toInt()];

  void _step(int by) {
    if (_near(by) != value) onChanged(_near(by));
  }

  @override
  Widget build(BuildContext context) {
    final index = bidSteps.indexOf(value);
    final color = _DialPainter.heat(index);
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.arrowRight): () => _step(1),
        const SingleActivator(LogicalKeyboardKey.arrowUp): () => _step(1),
        const SingleActivator(LogicalKeyboardKey.arrowLeft): () => _step(-1),
        const SingleActivator(LogicalKeyboardKey.arrowDown): () => _step(-1),
      },
      child: Focus(
        autofocus: true,
        child: SizedBox.fromSize(
          size: size,
          child: Stack(
            children: [
              Positioned.fill(
                child: Semantics(
                  slider: true,
                  label: 'Bid',
                  value: bidLabel(value),
                  increasedValue: bidLabel(_near(1)),
                  decreasedValue: bidLabel(_near(-1)),
                  onIncrease: () => _step(1),
                  onDecrease: () => _step(-1),
                  child: MouseRegion(
                    cursor: SystemMouseCursors.click,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTapDown: (details) => _pick(details.localPosition),
                      onPanUpdate: (details) => _pick(details.localPosition),
                      child: TweenAnimationBuilder<double>(
                        tween: Tween(end: index.toDouble()),
                        duration: MediaQuery.disableAnimationsOf(context)
                            ? Duration.zero
                            : const Duration(milliseconds: 260),
                        curve: Curves.easeOutCubic,
                        builder: (_, level, __) => CustomPaint(
                          painter: _DialPainter(
                              font:
                                  DefaultTextStyle.of(context).style.fontFamily,
                              level: level,
                              legal: amounts),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              Positioned(
                left: 90,
                right: 90,
                top: 72,
                height: 54,
                child: IgnorePointer(
                  child: ExcludeSemantics(
                    child: Center(
                      child: SizedBox(
                        height: 46,
                        width: 112,
                        child: FittedBox(
                          child: Text(bidLabel(value),
                              style: TextStyle(
                                  color: color,
                                  height: 1,
                                  fontSize: 46,
                                  fontWeight: FontWeight.w900)),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              Positioned(
                left: 80,
                right: 80,
                top: 130,
                height: 44,
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  spacing: 2,
                  children: [for (final each in suitOrder) _suitButton(each)],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _suitButton(String each) {
    final selected = each == suit;
    return Semantics(
      button: true,
      selected: selected,
      label: each,
      excludeSemantics: true,
      onTap: () => onSuit(each),
      child: InkResponse(
        key: ValueKey('suit-$each'),
        onTap: () => onSuit(each),
        radius: 24,
        child: AnimatedScale(
          scale: selected ? 1 : 0.84,
          duration: const Duration(milliseconds: 160),
          child: AnimatedOpacity(
            opacity: selected || suit == null ? 1 : 0.55,
            duration: const Duration(milliseconds: 160),
            child: Container(
              padding: const EdgeInsets.all(3),
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                border: Border.all(
                    color: selected ? _gold : Colors.transparent, width: 3),
              ),
              child: SuitIcon(each, size: 32),
            ),
          ),
        ),
      ),
    );
  }
}

class _DialPainter extends CustomPainter {
  const _DialPainter({required this.level, required this.legal, this.font});

  /// The chosen step; between two while moving.
  final double level;
  final List<int> legal;
  final String? font;

  static Color heat(int index) {
    const stops = [
      Color(0xFF6FD3F2),
      Color(0xFFF0C674),
      Color(0xFFF2894B),
      Color(0xFFF2545B),
    ];
    if (index == bidSteps.length - 1) return const Color(0xFFFFD76A);
    final at = index / (bidSteps.length - 2) * (stops.length - 1);
    final low = at.floor().clamp(0, stops.length - 2);
    return Color.lerp(stops[low], stops[low + 1], at - low)!;
  }

  @override
  void paint(Canvas canvas, Size size) {
    const gap = 0.022;
    for (var index = 0; index < bidSteps.length; index++) {
      final start = math.pi + index * ContractDial._sweep + gap;
      const sweep = ContractDial._sweep - 2 * gap;
      // The chosen segment stands out from the arc.
      final chosen = (1 - (level - index).abs()).clamp(0.0, 1.0);
      final outer = ContractDial._outer + 9 * chosen;
      final inner = ContractDial._inner - 3 * chosen;
      final ring = Path()
        ..arcTo(Rect.fromCircle(center: ContractDial._center, radius: outer),
            start, sweep, true)
        ..arcTo(Rect.fromCircle(center: ContractDial._center, radius: inner),
            start + sweep, -sweep, false)
        ..close();
      final legal = this.legal.contains(bidSteps[index]);
      final lit = legal ? (level - index + 1).clamp(0.0, 1.0) : 0.0;
      final color = heat(index);
      final fill =
          Color.lerp(Color(legal ? 0xFF16345F : 0xFF0C1B33), color, lit)!;
      if (chosen > 0 && legal) {
        canvas.drawPath(
            ring,
            Paint()
              ..color = color.withValues(alpha: 0.7 * chosen)
              ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 9));
      }
      canvas.drawPath(ring, Paint()..color = fill);
      if (legal) {
        canvas.drawPath(
            ring,
            Paint()
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.2
              ..color = color.withValues(alpha: 0.65));
      }

      final middle = ContractDial._center +
          Offset.fromDirection(start + sweep / 2, (outer + inner) / 2);
      final ink = !legal
          ? Colors.white24
          : lit > 0.5
              ? const Color(0xFF0B1B36)
              : Colors.white;
      if (bidSteps[index] == capot) {
        _coat(canvas, middle, 13, legal && lit <= 0.5 ? color : ink, fill);
        continue;
      }
      final label = TextPainter(
        text: TextSpan(
            text: '${bidSteps[index]}',
            style: TextStyle(
                color: ink,
                fontFamily: font,
                fontSize: 14,
                fontWeight: FontWeight.w900)),
        textDirection: TextDirection.ltr,
      )..layout();
      label.paint(canvas, middle - label.size.center(Offset.zero));
      label.dispose();
    }
  }

  /// A coat, which is what "capot" sounds like: [cloth], with its seams in the color of the [ground] behind it.
  static void _coat(
      Canvas canvas, Offset center, double radius, Color cloth, Color ground) {
    // The left half from the neck down, mirrored for the right one.
    const half = [
      Offset(-0.3, -0.95),
      Offset(-0.66, -0.74),
      Offset(-1, 0.38),
      Offset(-0.68, 0.5),
      Offset(-0.5, -0.05),
      Offset(-0.6, 0.98),
    ];
    canvas.save();
    canvas.translate(center.dx, center.dy);
    canvas.scale(radius);
    canvas.drawPath(
        Path()
          ..addPolygon([
            const Offset(0, -0.7),
            ...half,
            for (final point in half.reversed) Offset(-point.dx, point.dy),
          ], true),
        Paint()..color = cloth);
    final seam = Paint()
      ..color = ground
      ..style = PaintingStyle.stroke
      ..strokeWidth = 0.13;
    // Lapels meeting at the front, which closes with two buttons.
    canvas.drawPath(
        Path()
          ..moveTo(-0.36, -0.95)
          ..lineTo(0, -0.1)
          ..lineTo(0.36, -0.95)
          ..moveTo(0, -0.1)
          ..lineTo(0, 1),
        seam);
    for (final y in const [0.2, 0.55]) {
      canvas.drawCircle(Offset(0.22, y), 0.09, Paint()..color = ground);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_DialPainter old) =>
      old.level != level ||
      old.legal.join() != legal.join() ||
      old.font != font;
}
