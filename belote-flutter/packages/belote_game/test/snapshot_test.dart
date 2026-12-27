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
    final rolling = fixture('14-rolling');
    expect(rolling.openingRoll!.waiting, [1], reason: 'Bob tied with Dave');
    expect(rolling.openingRoll!.highest, [3]);
    expect(rolling.canRoll, isTrue);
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
    });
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
