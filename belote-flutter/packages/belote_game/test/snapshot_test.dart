import 'dart:io';

import 'package:belote_game/src/audio/table_sounds.dart';
import 'package:belote_game/src/models/card_view.dart';
import 'package:belote_game/src/models/game_snapshot.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support.dart';

void main() {
  test('every snapshot the server sends decodes', () {
    final names = fixtures
        .listSync()
        .map((file) => file.uri.pathSegments.last.replaceAll('.json', ''))
        .where((name) => fixtureJson(name).containsKey('protocolVersion'))
        .toList();
    expect(names.length, greaterThanOrEqualTo(7));
    for (final name in names) {
      expect(() => fixture(name), returnsNormally, reason: name);
    }

    final bidding = fixture('01-bidding');
    expect(bidding.hand, hasLength(8));
    const plain = [90, 100, 110, 120, 130, 140, 150, 160, capot];
    expect(bidding.legalBids!.amounts(null), plain);
    expect(bidding.legalBids!.amounts('spades'), plain);
    expect(bidding.legalBids!.amounts('hearts'),
        [...plain.take(8), 170, 180, capot],
        reason: 'Alice holds the king and queen of hearts');
    final contred = fixture('02-contred');
    expect(contred.contract!.multiplier, 2);
    expect(contred.legalBids!.surcontre, isTrue);
    expect(contred.legalBids!.amounts('hearts'), isEmpty);
    final away = fixture('05-player-away');
    expect(away.players.where((player) => player.suspended), hasLength(1));
    final over = fixture('07-game-over');
    expect(over.winnerTeam, 0);
    expect(over.ownerId, over.selfPlayerId);
  });

  test('everything that can happen at the table has its sound', () {
    final files = {
      for (final file
          in Directory('assets/belote').listSync().whereType<File>())
        file.uri.pathSegments.last
    };
    expect(files, {
      for (final cue in SoundCue.values) '${cue.name}.wav',
      for (final clip in voiceClips) '$clip.wav',
    });
  });

  test('the table says what just happened, in order', () {
    GameSnapshot bids(List<Map<String, Object?>> bids, {int hand = 1}) =>
        fixture('01-bidding', (json) {
          json['bids'] = bids;
          json['handNumber'] = hand;
        });
    final start = bids([]);
    Map<String, Object?> bid(int seat, String kind,
            [int? points, String? suit]) =>
        {
          'seat': seat,
          'kind': kind,
          if (points != null) 'points': points,
          if (suit != null) 'suit': suit,
        };
    expect(spokenLines(start, bids([bid(0, 'pass')])), ['pass']);
    expect(spokenLines(start, bids([bid(0, 'bid', 110, 'hearts')])),
        ['bid_110_hearts']);
    expect(
        spokenLines(bids([bid(0, 'bid', 500, 'clubs')]),
            bids([bid(0, 'bid', 500, 'clubs'), bid(3, 'contre')])),
        ['contre']);
    expect(spokenLines(start, bids([], hand: 2)), ['pass'],
        reason: 'the fourth pass');
    expect(spokenLines(fixture('12-misdeal'), bids([], hand: 2)), isEmpty,
        reason: 'nobody passed');

    // Hearts are trumps.
    GameSnapshot trick(List<(int, String, String)> plays,
            {int belote = 0, bool finished = false}) =>
        fixture('03-trick', (json) {
          final cards = [
            for (final (seat, rank, suit) in plays)
              {
                'seat': seat,
                'card': {'rank': rank, 'suit': suit}
              }
          ];
          json['trick'] = finished ? <Object>[] : cards;
          if (finished) json['lastTrick'] = {'plays': cards, 'winner': 1};
          for (final player in (json['players']! as List).cast<Map>()) {
            player['belote'] = player['name'] == 'Bob' ? belote : 0;
          }
        });
    const led = (0, 'A', 'spades');
    expect(spokenLines(trick([]), trick([led])), isEmpty);
    expect(
        spokenLines(trick([led]), trick([led, (1, '7', 'hearts')])), ['cut']);
    expect(
        spokenLines(trick([led]), trick([led, (1, 'K', 'hearts')], belote: 1)),
        ['cut', 'belote']);
    expect(spokenLines(trick([led]), trick([led, (1, '7', 'clubs')])), isEmpty);
    expect(
        spokenLines(trick([(0, 'A', 'hearts')]),
            trick([(0, 'A', 'hearts'), (1, '7', 'hearts')])),
        isEmpty,
        reason: 'trumps were led');
    const before = [led, (1, '7', 'hearts'), (2, '8', 'spades')];
    expect(spokenLines(trick(before), trick([...before, (3, '9', 'spades')])),
        isEmpty,
        reason: 'said once');
    expect(
        spokenLines(trick(before),
            trick([...before, (3, '9', 'hearts')], finished: true)),
        ['cut'],
        reason: 'the card that ends the trick counts too');
  });

  test('malformed snapshots are refused', () {
    for (final change in <void Function(Map<String, Object?>)>[
      (json) => json['protocolVersion'] = 2,
      (json) => json['phase'] = 'DANCING',
      (json) => (json['players']! as List).removeLast(),
      (json) => json['scores'] = [1],
      (json) => ((json['self']! as Map)['hand'] as List)[0] = {
            'rank': '2',
            'suit': 'hearts'
          },
    ]) {
      expect(() => fixture('01-bidding', change), throwsFormatException);
    }
  });

  test('each suit is held from strongest to weakest, trumps on the left', () {
    final hand = [
      for (final (rank, suit) in [
        ('7', 'hearts'),
        ('J', 'hearts'),
        ('A', 'spades'),
        ('10', 'spades'),
        ('K', 'spades'),
        ('9', 'hearts'),
        ('A', 'hearts'),
      ])
        CardView(rank: rank, suit: suit)
    ];
    String show(String? trump) => sortedHand(hand, trump)
        .map((card) => '${card.rank}${card.suit[0]}')
        .join(' ');
    expect(show(null), 'As 10s Ks Ah Jh 9h 7h');
    expect(show('hearts'), 'Jh 9h Ah 7h As 10s Ks');
  });

  test('suits alternate between black and red, whatever the trumps', () {
    const red = {'hearts', 'diamonds'};
    for (var mask = 1; mask < 16; mask++) {
      final suits = [
        for (final (index, suit) in suitOrder.indexed)
          if (mask & (1 << index) != 0) suit
      ];
      for (final trump in [null, ...suitOrder]) {
        final shown = sortedHand([
          for (final rank in ['7', 'K'])
            for (final suit in suits) card(rank, suit)
        ], trump)
            .map((card) => card.suit)
            .toList();
        final order = [
          for (final (index, suit) in shown.indexed)
            if (index == 0 || shown[index - 1] != suit) suit
        ];
        expect(order, hasLength(suits.length), reason: 'suits stay together');
        final clashes = [
          for (var index = 1; index < order.length; index++)
            if (red.contains(order[index]) == red.contains(order[index - 1]))
              index
        ].length;
        final reds = suits.where(red.contains).length;
        // Only two suits of the same color can't be told apart this way.
        expect(clashes, suits.length == 2 && reds != 1 ? 1 : 0,
            reason: '$order with $trump');
      }
    }
  });
}
