import 'package:playing_cards/playing_cards.dart' as playing_cards;

class CardView {
  const CardView({required this.rank, required this.suit});

  final String rank;
  final String suit;

  factory CardView.fromJson(Map<String, Object?> json) {
    final rank = json['rank'];
    final suit = json['suit'];
    if (!_values.containsKey(rank) || !_suits.containsKey(suit)) {
      throw const FormatException('Card data is malformed');
    }
    return CardView(rank: rank! as String, suit: suit! as String);
  }

  static const _suits = {
    'spades': playing_cards.Suit.spades,
    'hearts': playing_cards.Suit.hearts,
    'diamonds': playing_cards.Suit.diamonds,
    'clubs': playing_cards.Suit.clubs,
  };
  static const _values = {
    'A': playing_cards.CardValue.ace,
    '7': playing_cards.CardValue.seven,
    '8': playing_cards.CardValue.eight,
    '9': playing_cards.CardValue.nine,
    '10': playing_cards.CardValue.ten,
    'J': playing_cards.CardValue.jack,
    'Q': playing_cards.CardValue.queen,
    'K': playing_cards.CardValue.king,
  };

  playing_cards.PlayingCard toPlayingCard() =>
      playing_cards.PlayingCard(_suits[suit]!, _values[rank]!);

  @override
  bool operator ==(Object other) =>
      other is CardView && other.rank == rank && other.suit == suit;

  @override
  int get hashCode => Object.hash(rank, suit);

  @override
  String toString() => '$rank of $suit';
}

/// The order suits are offered in, black and red in turn.
const suitOrder = ['spades', 'hearts', 'clubs', 'diamonds'];

/// From strongest to weakest, outside trumps.
const cardRanks = ['A', '10', 'K', 'Q', 'J', '9', '8', '7'];
const _trumpOrder = ['J', '9', 'A', '10', 'K', 'Q', '8', '7'];

bool _isRed(String suit) => suit == 'hearts' || suit == 'diamonds';

/// The suits of a hand from left to right: black and red in turn wherever that is possible, then trumps as far left as
/// possible.
List<String> _suitsInHand(List<CardView> hand, String? trump) {
  final suits = [
    for (final suit in suitOrder)
      if (hand.any((card) => card.suit == suit)) suit
  ];
  Iterable<List<String>> orders(List<String> rest) sync* {
    if (rest.isEmpty) yield const [];
    for (final first in rest) {
      for (final others in orders([
        for (final suit in rest)
          if (suit != first) suit
      ])) {
        yield [first, ...others];
      }
    }
  }

  int cost(List<String> order) {
    var clashes = 0;
    for (var index = 1; index < order.length; index++) {
      if (_isRed(order[index]) == _isRed(order[index - 1])) clashes++;
    }
    return clashes * 10 + (order.contains(trump) ? order.indexOf(trump!) : 0);
  }

  return orders(suits)
      .reduce((best, order) => cost(order) < cost(best) ? order : best);
}

/// The hand as players hold it: suits in alternating colors, each from strongest to weakest.
List<CardView> sortedHand(List<CardView> hand, String? trump) {
  final suits = _suitsInHand(hand, trump);
  int place(CardView card) =>
      suits.indexOf(card.suit) * 10 +
      (card.suit == trump ? _trumpOrder : cardRanks).indexOf(card.rank);
  return [...hand]..sort((a, b) => place(a).compareTo(place(b)));
}
