// ignore: deprecated_member_use
import 'package:flutter/material.dart';

/// A suit's symbol from the card artwork, on a white disc so black and red both read on the felt.
class SuitIcon extends StatelessWidget {
  const SuitIcon(this.suit, {super.key, this.size = 22});

  final String suit;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        padding: EdgeInsets.all(size * 0.2),
        decoration:
            const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
        child: Image.asset(
          // Suits are plural on the wire; the artwork is named in the singular.
          'assets/card_imagery/${suit.substring(0, suit.length - 1)}.png',
          package: 'playing_cards',
          semanticLabel: suit,
        ),
      );
}
