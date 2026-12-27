// ignore: deprecated_member_use
import 'package:flutter/material.dart';

/// The table: a rectangle with cut corners, and a bay pushed out at every player.
class TableFelt extends CustomPainter {
  const TableFelt(
      {required this.table, required this.left, required this.right});

  /// The rectangle without its bays.
  final Rect table;

  /// Vertical centers of the side seats' bays, top to bottom.
  final List<double> left;
  final List<double> right;

  /// How far the top and bottom bays stick out, and the side ones.
  static const endBay = 34.0;
  static const sideBay = 14.0;

  /// The space of a player's bay, counted from the bottom in play order.
  static Rect bay(Rect table, double sideY, int fromSelf) => switch (fromSelf) {
        0 => Rect.fromLTRB(table.center.dx - _endHalf, table.bottom,
            table.center.dx + _endHalf, table.bottom + endBay),
        1 => Rect.fromLTRB(table.right, sideY - _sideHalf,
            table.right + sideBay, sideY + _sideHalf),
        2 => Rect.fromLTRB(table.center.dx - _endHalf, table.top - endBay,
            table.center.dx + _endHalf, table.top),
        _ => Rect.fromLTRB(table.left - sideBay, sideY - _sideHalf, table.left,
            sideY + _sideHalf),
      };

  static const _corner = 46.0;
  static const _endHalf = 125.0;
  static const _sideHalf = 60.0;

  Path _outline(double inset) {
    final r = table.deflate(inset);
    final x = r.center.dx;
    const slope = 22.0;
    final end = _endHalf - inset / 2;
    final side = _sideHalf - inset / 2;
    final points = [
      Offset(r.left + _corner, r.top),
      Offset(x - end - slope, r.top),
      Offset(x - end, r.top - endBay),
      Offset(x + end, r.top - endBay),
      Offset(x + end + slope, r.top),
      Offset(r.right - _corner, r.top),
      Offset(r.right, r.top + _corner),
      for (final y in right) ...[
        Offset(r.right, y - side - sideBay),
        Offset(r.right + sideBay, y - side),
        Offset(r.right + sideBay, y + side),
        Offset(r.right, y + side + sideBay),
      ],
      Offset(r.right, r.bottom - _corner),
      Offset(r.right - _corner, r.bottom),
      Offset(x + end + slope, r.bottom),
      Offset(x + end, r.bottom + endBay),
      Offset(x - end, r.bottom + endBay),
      Offset(x - end - slope, r.bottom),
      Offset(r.left + _corner, r.bottom),
      Offset(r.left, r.bottom - _corner),
      for (final y in left.reversed) ...[
        Offset(r.left, y + side + sideBay),
        Offset(r.left - sideBay, y + side),
        Offset(r.left - sideBay, y - side),
        Offset(r.left, y - side - sideBay),
      ],
      Offset(r.left, r.top + _corner),
    ];
    // Round every corner a little.
    final path = Path();
    for (var i = 0; i < points.length; i++) {
      final at = points[i];
      Offset toward(Offset other) {
        final step = other - at;
        final length = step.distance;
        return at + step * ((length / 2).clamp(0, 12) / length);
      }

      final from = toward(points[(i - 1) % points.length]);
      final to = toward(points[(i + 1) % points.length]);
      i == 0 ? path.moveTo(from.dx, from.dy) : path.lineTo(from.dx, from.dy);
      path.quadraticBezierTo(at.dx, at.dy, to.dx, to.dy);
    }
    return path..close();
  }

  @override
  void paint(Canvas canvas, Size size) {
    final outline = _outline(0);
    Paint line(Color color, double width) => Paint()
      ..style = PaintingStyle.stroke
      ..color = color
      ..strokeWidth = width;
    canvas.drawPath(
        outline,
        line(const Color(0xCCE5A94A), 9)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 7));
    canvas.drawPath(
        outline,
        Paint()
          ..shader = const RadialGradient(
            radius: 0.8,
            colors: [Color(0xFF1F5FA8), Color(0xFF153F78), Color(0xFF0B2347)],
            stops: [0, 0.6, 1],
          ).createShader(table));
    canvas.drawPath(outline, line(const Color(0xFF5AA9F0), 2.5));
    canvas.drawPath(_outline(9), line(const Color(0x66E5BD76), 1));
  }

  @override
  bool shouldRepaint(TableFelt old) =>
      old.table != table ||
      old.left.join() != left.join() ||
      old.right.join() != right.join();
}
