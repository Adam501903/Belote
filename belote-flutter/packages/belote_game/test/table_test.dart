import 'package:belote_game/belote_game.dart';
import 'package:belote_game/src/widgets/bid_picker.dart';
import 'package:belote_game/src/widgets/table_motion.dart';
import 'package:flutter/gestures.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support.dart';

const _sizes = [Size(1280, 800), Size(390, 844), Size(844, 390)];

/// Where a bid is on the dial, on screen.
Offset _bid(WidgetTester tester, int points) =>
    (tester.renderObject(find.byType(ContractDial)) as RenderBox)
        .localToGlobal(ContractDial.spot(points));
Finder _hand(String card) => find.byKey(ValueKey('hand-$card'));

void main() {
  for (final size in _sizes) {
    testWidgets('every stage fits at $size', (tester) async {
      for (final name in [
        '01-bidding',
        '02-contred',
        '03-trick',
        '04-reconnect-ack',
        '05-player-away',
        '06-hand-complete',
        '07-game-over',
        '09-can-claim',
        '10-claim-failed',
        '11-contre-pause',
        '12-misdeal',
        '13-bid-lost',
      ]) {
        await pumpTable(tester, fixture(name), size: size);
        expect(tester.takeException(), isNull, reason: name);
        await tester.pumpWidget(const SizedBox());
      }
    });
  }

  testWidgets('you sit at the bottom, your partner across, play to the right',
      (tester) async {
    // Carol is looking: Dave plays after her, Alice is her partner, Bob plays before her.
    await pumpTable(tester, fixture('03-trick'));
    Offset at(String name) =>
        tester.getCenter(find.byKey(ValueKey('seat-firebase-uid-$name')));
    final middle = tester.getCenter(find.byType(Scaffold));
    expect(at('carol').dy, greaterThan(middle.dy));
    expect(at('alice').dy, lessThan(middle.dy));
    expect((at('alice').dx - middle.dx).abs(), lessThan(2));
    expect(at('dave').dx, greaterThan(middle.dx));
    expect(at('bob').dx, lessThan(middle.dx));
    // The cards lie in front of whoever played them.
    final kings =
        tester.getCenter(find.byKey(const ValueKey('trick-K of hearts')));
    final nines =
        tester.getCenter(find.byKey(const ValueKey('trick-9 of hearts')));
    expect(kings.dy, lessThan(nines.dy));
    expect(nines.dx, lessThan(kings.dx));
  });

  testWidgets('bids with the dial and a suit, passes, contres and surcontres',
      (tester) async {
    for (final size in _sizes) {
      final table = await pumpTable(tester, fixture('01-bidding'), size: size);
      Future<void> tap(Finder finder) async {
        await tester.ensureVisible(finder);
        await tester.tap(finder);
        await tester.pump();
        await run(tester, 300);
      }

      expect(find.text('PICK A SUIT'), findsOneWidget);
      await tap(find.byKey(const ValueKey('suit-spades')));
      await tester.tapAt(_bid(tester, 100));
      await run(tester, 300);
      expect(find.text('BID 100'), findsOneWidget);
      await tap(find.text('BID 100'));
      expect(table.moves, ['bid 100 spades']);
      expect(find.byType(BidPicker), findsNothing, reason: 'sent once');
      await tester.pumpWidget(const SizedBox());
    }

    final answer = await pumpTable(tester, fixture('02-contred'));
    expect(find.byType(ContractDial), findsNothing);
    await tester.tap(find.text('SURCONTRÉ').last);
    expect(answer.moves, ['surcontre']);
  });

  testWidgets('the standing bid is in the middle, pointing at the bidder',
      (tester) async {
    for (final size in _sizes) {
      for (final (viewer, arrow) in [
        ('alice', Icons.arrow_downward_rounded),
        ('dave', Icons.arrow_forward_rounded),
        ('carol', Icons.arrow_upward_rounded),
        ('bob', Icons.arrow_back_rounded),
      ]) {
        await pumpTable(
            tester,
            fixture('11-contre-pause', (json) {
              (json['self']! as Map)
                ..['playerId'] = 'firebase-uid-$viewer'
                ..remove('legalBids');
            }),
            size: size);
        await run(tester, 500);
        // Alice bid.
        final shown = find.byKey(const ValueKey('bid-arrow'));
        expect(tester.widget<Icon>(shown).icon, arrow, reason: viewer);
        final bidder = tester
            .getCenter(find.byKey(const ValueKey('seat-firebase-uid-alice')));
        final standing = tester
            .getCenter(find.byKey(const ValueKey('standing-0-100-hearts')));
        final way = tester.getCenter(shown) - standing;
        expect(
            way.dx * (bidder - standing).dx + way.dy * (bidder - standing).dy,
            greaterThan(0));
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      }

      // On your turn it stays clear of the dial.
      await pumpTable(
          tester,
          fixture('11-contre-pause', (json) {
            (json['self']! as Map)['legalBids'] = {
              'turn': true,
              'minPoints': 110,
              'beloteSuits': <Object>[],
              'contre': true,
              'surcontre': false,
            };
          }),
          size: size);
      await run(tester, 500);
      expect(
          tester
              .getRect(find.byKey(const ValueKey('standing-0-100-hearts')))
              .bottom,
          lessThanOrEqualTo(tester.getRect(find.byType(ContractDial)).top + 1));
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('an opponent can contre out of turn, from the same button',
      (tester) async {
    for (final size in _sizes) {
      // Dave is looking: Alice just bid and it is Bob who speaks next.
      final table =
          await pumpTable(tester, fixture('11-contre-pause'), size: size);
      expect(find.text('PASS'), findsNothing);
      expect(find.byType(ContractDial), findsNothing);
      final early = tester.getCenter(find.text('CONTRÉ'));
      await tester.tap(find.text('CONTRÉ'));
      await tester.pump();
      expect(table.moves, ['contre']);
      await tester.pumpWidget(const SizedBox());

      await pumpTable(
          tester,
          fixture('11-contre-pause', (json) {
            json.remove('bidPause');
            json['currentPlayerId'] = 'firebase-uid-dave';
            (json['self']! as Map)['legalBids'] = {
              'turn': true,
              'minPoints': 110,
              'beloteSuits': <Object>[],
              'contre': true,
              'surcontre': false,
            };
          }),
          size: size);
      expect((tester.getCenter(find.text('CONTRÉ')) - early).distance,
          lessThan(12),
          reason: 'the button stays put when your turn comes');
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('the dial is dragged up to capot, and by arrow keys',
      (tester) async {
    final table = await pumpTable(tester, fixture('01-bidding'));
    await tester.tap(find.byKey(const ValueKey('suit-hearts')));
    final drag = await tester.startGesture(_bid(tester, 90));
    for (final points in bidSteps.skip(1)) {
      await drag.moveTo(_bid(tester, points));
      await tester.pump();
    }
    await drag.up();
    await run(tester, 300);
    expect(find.text('BID CAPOT'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await run(tester, 300);
    await tester.tap(find.text('BID 180'));
    expect(table.moves, ['bid 180 hearts']);
  });

  testWidgets('170 and 180 open up only with the suit of your belote chosen',
      (tester) async {
    Future<FakeTable> pump({int min = 90}) => pumpTable(
        tester,
        fixture('01-bidding', (json) {
          ((json['self']! as Map)['legalBids'] as Map)
            ..['beloteSuits'] = ['hearts']
            ..['minPoints'] = min;
        }));
    Future<void> pick(String suit) async {
      await tester.tap(find.byKey(ValueKey('suit-$suit')));
      await run(tester, 300);
    }

    Future<void> dial(int points) async {
      await tester.tapAt(_bid(tester, points));
      await run(tester, 300);
    }

    List<int> open() =>
        tester.widget<ContractDial>(find.byType(ContractDial)).amounts;

    final table = await pump();
    expect(open(), isNot(contains(170)), reason: 'no suit yet');
    await pick('spades');
    await dial(170);
    expect(find.text('BID 160'), findsOneWidget);
    await pick('hearts');
    await dial(180);
    expect(find.text('BID 180'), findsOneWidget);
    await pick('spades');
    expect(find.text('BID 160'), findsOneWidget, reason: 'back down');
    await pick('hearts');
    await dial(170);
    await tester.tap(find.text('BID 170'));
    expect(table.moves, ['bid 170 hearts']);
    await tester.pumpWidget(const SizedBox());

    // Over 160, anything but that suit leaves only capot.
    await pump(min: 170);
    await pick('clubs');
    expect(find.text('BID CAPOT'), findsOneWidget);
    await pick('hearts');
    expect(open(), [170, 180, 500]);
  });

  testWidgets('bids that are too low cannot be chosen', (tester) async {
    await pumpTable(
        tester,
        fixture('01-bidding', (json) {
          ((json['self']! as Map)['legalBids'] as Map)['minPoints'] = 120;
        }));
    await tester.tap(find.byKey(const ValueKey('suit-clubs')));
    await tester.tapAt(_bid(tester, 100));
    await run(tester, 300);
    expect(find.text('BID 120'), findsOneWidget);
  });

  testWidgets('only legal cards can be played, and only once', (tester) async {
    final snapshot = fixture('03-trick');
    // Carol holds the ace and ten of trumps, and neither beats Bob's nine: both may be played, nothing else.
    expect(snapshot.legalCards,
        unorderedEquals([card('A', 'hearts'), card('10', 'hearts')]));
    final table = await pumpTable(tester, snapshot);
    await run(tester, 300);
    expect(tester.getTopLeft(_hand('A of hearts')).dy,
        lessThan(tester.getTopLeft(_hand('A of diamonds')).dy));
    final corner = tester.getTopLeft(_hand('A of diamonds'));
    await tester.tapAt(corner + const Offset(12, 40));
    expect(table.moves, isEmpty);
    final ace = tester.getTopLeft(_hand('A of hearts')) + const Offset(12, 40);
    await tester.tapAt(ace);
    await tester.pump();
    await tester.tapAt(ace);
    expect(table.moves, ['play A of hearts']);
  });

  testWidgets('bids stand beside their player, and the contract stays there',
      (tester) async {
    for (final size in _sizes) {
      await pumpTable(tester, fixture('02-contred'), size: size);
      Rect bubble(String name) =>
          tester.getRect(find.byKey(ValueKey('bubble-firebase-uid-$name')));
      final scale = tester.getSize(find.byType(Scaffold)).shortestSide / 640;
      // Carol is looking. Alice, across, bid 100; Bob, on the left, contred.
      final alice = tester.getRect(find.text('Alice'));
      expect((bubble('alice').center.dy - alice.center.dy).abs(),
          lessThan(24 * scale + 8));
      expect(bubble('alice').left - alice.right, inInclusiveRange(0, 40));
      final bob =
          tester.getRect(find.byKey(const ValueKey('seat-firebase-uid-bob')));
      expect(bubble('bob').top, greaterThanOrEqualTo(bob.top));
      expect(bubble('bob').bottom, lessThan(bob.center.dy));
      await tester.pumpWidget(const SizedBox());

      await pumpTable(tester, fixture('03-trick'), size: size);
      expect(
          find.descendant(
              of: find.byKey(const ValueKey('bubble-firebase-uid-alice')),
              matching: find.text('×2')),
          findsOneWidget);
      expect(
          find.byKey(const ValueKey('bubble-firebase-uid-bob')), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets(
      'the score of this hand is on the table, and the sheet opens in full',
      (tester) async {
    for (final size in _sizes) {
      final hand = fixtureJson('06-hand-complete')['lastHand']! as Map;
      await pumpTable(
          tester,
          fixture('03-trick', (json) {
            json['points'] = [34, 12];
            json['history'] = [
              for (var index = 0; index < 9; index++)
                {
                  ...hand,
                  'made': index.isEven,
                  'score': index.isEven ? [110, 40] : [0, 160]
                }
            ];
          }),
          size: size);
      Finder inHand(String text) => find.descendant(
          of: find.byKey(const ValueKey('hand-score')),
          matching: find.text(text));
      expect(inHand('34'), findsOneWidget);
      expect(inHand('12'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('scores')));
      await run(tester, 400);
      expect(find.byIcon(Icons.check_rounded), findsNWidgets(5));
      expect(find.byIcon(Icons.close_rounded), findsNWidgets(5),
          reason: 'four failed hands and the leave button');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a hand is dealt before the bidding opens', (tester) async {
    final over = fixture('06-hand-complete');
    final table = await pumpTable(tester, over);
    expect(find.text('+${over.lastHand!.score[0]}'), findsOneWidget);
    await tester.tap(find.text('CONTINUE'));
    expect(table.moves, ['continue']);

    table.show(fixture('01-bidding', (json) {
      json['handNumber'] = 2;
      json['revision'] = over.revision + 1;
    }));
    await tester.pump();
    expect(find.byType(CardDeck), findsOneWidget);
    expect(find.byType(BidPicker), findsNothing);
    await run(tester, 1000);
    expect(tester.widget<CardDeck>(find.byType(CardDeck)).shuffles, 1);
    await run(tester, 3500);
    expect(find.byType(CardDeck), findsNothing);
    expect(find.byType(FlightView), findsNothing);
    expect(find.byType(BidPicker), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a finished trick is shown, then collected by its winner',
      (tester) async {
    final table = await pumpTable(tester, fixture('03-trick'));
    final after = fixture('04-reconnect-ack', (json) {
      (json['self']! as Map)['playerId'] = 'firebase-uid-carol';
      (json['self']! as Map)['hand'] = <Object>[];
      (json['self']! as Map)['legalCards'] = <Object>[];
    });
    table.show(after);
    await tester.pump();
    await run(tester, 800);
    expect(find.byKey(const ValueKey('trick-7 of hearts')), findsOneWidget);
    expect(find.text('1 trick'), findsNothing);
    await run(tester, 800);
    expect(find.byKey(const ValueKey('trick-7 of hearts')), findsNothing);
    expect(find.byType(FlightView), findsNWidgets(4));
    await run(tester, 600);
    expect(find.text('1 trick'), findsOneWidget);
    // Won by Bob, so it lies on his side and not by his partner Dave, across.
    final pile =
        tester.getRect(find.byKey(const ValueKey('pile-firebase-uid-bob')));
    final bob =
        tester.getRect(find.byKey(const ValueKey('seat-firebase-uid-bob')));
    expect((pile.center.dx - bob.center.dx).abs(), lessThan(30));
    expect(tester.takeException(), isNull);
  });

  testWidgets('the game score stands still until a hand is over',
      (tester) async {
    // A second hand: the first gave 100 to one team and 60 to the other.
    void second(Map<String, Object?> json) {
      final hand = fixtureJson('06-hand-complete')['lastHand']! as Map;
      json['scores'] = [100, 60];
      json['lastHand'] = {
        ...hand,
        'score': [100, 60]
      };
    }

    final board = find.byKey(const ValueKey('scores'));
    void expectScores() {
      for (final score in ['100', '60']) {
        expect(find.descendant(of: board, matching: find.text(score)),
            findsOneWidget);
      }
    }

    final table = await pumpTable(tester, fixture('03-trick', second));
    expectScores();
    table.show(fixture('04-reconnect-ack', (json) {
      second(json);
      (json['self']! as Map)['playerId'] = 'firebase-uid-carol';
      (json['self']! as Map)['hand'] = <Object>[];
      (json['self']! as Map)['legalCards'] = <Object>[];
    }));
    for (var step = 0; step < 12; step++) {
      await run(tester, 200);
      expectScores();
    }
  });

  testWidgets('cards that are shown do not cover the side players',
      (tester) async {
    for (final size in _sizes) {
      await pumpTable(tester, fixture('12-misdeal'), size: size);
      await run(tester, 400);
      final shown = tester.getRect(find.byKey(const ValueKey('misdeal')));
      for (final name in ['bob', 'dave']) {
        expect(
            shown.overlaps(tester
                .getRect(find.byKey(ValueKey('seat-firebase-uid-$name')))),
            isFalse,
            reason: '$name at $size');
      }
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a cancelled deal is shown, then dealt again', (tester) async {
    final table = await pumpTable(tester, fixture('12-misdeal'));
    await run(tester, 400);
    expect(find.byKey(const ValueKey('misdeal')), findsOneWidget);
    expect(find.text('7 ×'), findsOneWidget);
    expect(find.text('New deal'), findsOneWidget);
    expect(find.byType(BidPicker), findsNothing);
    table.show(fixture('01-bidding', (json) => json['handNumber'] = 2));
    await tester.pump();
    expect(find.byKey(const ValueKey('misdeal')), findsNothing);
    await run(tester, 5000);
    expect(find.byType(BidPicker), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the last trick can be seen again until the next one begins',
      (tester) async {
    for (final size in _sizes) {
      final table =
          await pumpTable(tester, fixture('04-reconnect-ack'), size: size);
      await run(tester, 300);
      Finder played(String card) => find.byKey(ValueKey('trick-$card'));
      expect(played('K of hearts'), findsNothing);
      await tester.tap(find.byKey(const ValueKey('peek')));
      await tester.pump();
      for (final card in ['K', '9', 'A', '7']) {
        expect(played('$card of hearts'), findsOneWidget);
      }
      await tester.tap(find.byKey(const ValueKey('peek')));
      await tester.pump();
      expect(played('K of hearts'), findsNothing);

      await tester.tap(find.byKey(const ValueKey('peek')));
      await tester.pump();
      table.show(fixture('05-player-away'));
      await run(tester, 700);
      expect(played('K of hearts'), findsNothing);
      expect(find.byKey(const ValueKey('peek')), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('belote and rebelote are called out for a moment',
      (tester) async {
    Map<String, Object?> says(Map<String, Object?> json, int count) => json
      ..['players'] = [
        for (final player in (json['players']! as List).cast<Map>())
          {
            ...player,
            if (player['name'] == 'Alice') 'belote': count,
          }
      ];
    final table =
        await pumpTable(tester, fixture('03-trick', (json) => says(json, 0)));
    expect(find.text('BELOTE!'), findsNothing);
    table.show(fixture('03-trick', (json) => says(json, 1)));
    await run(tester, 400);
    expect(find.text('BELOTE!'), findsOneWidget);
    await run(tester, 2400);
    expect(find.text('BELOTE!'), findsNothing);
    table.show(fixture('03-trick', (json) => says(json, 2)));
    await run(tester, 400);
    expect(find.text('REBELOTE!'), findsOneWidget);
    await run(tester, 2400);
  });

  testWidgets(
      'a result is the defenders\' count, rounded, and what each team scores',
      (tester) async {
    for (final size in _sizes) {
      for (final (viewer, us, them) in [
        ('alice', ['+120', '100 + 20 belote'], ['+60']),
        ('bob', ['+60'], ['+120', '100 + 20 belote']),
      ]) {
        await pumpTable(
            tester,
            fixture('06-hand-complete', (json) {
              (json['self']! as Map)['playerId'] = 'firebase-uid-$viewer';
              (json['lastHand']! as Map)
                // 66 counts as 60, so the others have 100.
                ..['cards'] = [96, 66]
                ..['points'] = [120, 60]
                ..['score'] = [120, 60];
            }),
            size: size);
        // Alice's team bid.
        final bidder = viewer == 'alice' ? 'US' : 'THEM';
        for (final (label, texts) in [
          ('bid', [bidder, '100', '×2', 'CONTRÉ FAILED']),
          ('tally', [viewer == 'alice' ? 'THEM' : 'US', '66', '60']),
          ('US', ['US', ...us]),
          ('THEM', ['THEM', ...them]),
        ]) {
          expect(
              tester
                  .widgetList<Text>(find.descendant(
                      of: find.byKey(ValueKey('result-$label')),
                      matching: find.byType(Text)))
                  .map((text) => text.data),
              texts);
        }
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      }
    }
  });

  testWidgets('a legal card is played by dropping it in the middle',
      (tester) async {
    for (final size in _sizes) {
      final table = await pumpTable(tester, fixture('03-trick'), size: size);
      await run(tester, 300);
      Offset grab(String card) =>
          tester.getTopLeft(_hand(card)) + const Offset(9, 24);

      // Not a legal card.
      final wrong = await tester.startGesture(grab('A of diamonds'));
      await wrong.moveBy(const Offset(0, -60));
      await tester.pump();
      expect(find.byKey(const ValueKey('drop-zone')), findsNothing);
      await wrong.up();
      // On a low screen that scrolled the table.
      await tester.pumpAndSettle();

      // Let go outside the middle: back in the hand.
      final home = tester.getTopLeft(_hand('A of hearts'));
      var drag = await tester.startGesture(grab('A of hearts'));
      await drag.moveBy(const Offset(0, -30));
      await tester.pump();
      final zone = tester.getRect(find.byKey(const ValueKey('drop-zone')));
      expect(tester.getTopLeft(_hand('A of hearts')).dy, lessThan(home.dy));
      for (final name in ['bob', 'dave']) {
        expect(
            zone.overlaps(tester
                .getRect(find.byKey(ValueKey('seat-firebase-uid-$name')))),
            isFalse);
      }
      await drag.up();
      await run(tester, 400);
      expect(table.moves, isEmpty);
      expect(tester.getTopLeft(_hand('A of hearts')), home);

      drag = await tester.startGesture(grab('A of hearts'));
      await drag.moveBy(const Offset(0, -30));
      await tester.pump();
      await drag.moveTo(zone.center);
      await tester.pump();
      await drag.up();
      await run(tester, 400);
      expect(table.moves, ['play A of hearts']);
      expect(zone.overlaps(tester.getRect(_hand('A of hearts'))), isTrue,
          reason: 'it waits there for the server');

      // Refused: it comes back and can be tried again.
      table.errorMessage = 'No';
      table.show(table.snapshot!);
      await run(tester, 400);
      expect(tester.getTopLeft(_hand('A of hearts')), home);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a mouse that slips during a click still plays the card',
      (tester) async {
    final table = await pumpTable(tester, fixture('03-trick'));
    await run(tester, 300);
    final click = await tester.startGesture(
        tester.getTopLeft(_hand('A of hearts')) + const Offset(12, 40),
        kind: PointerDeviceKind.mouse);
    await click.moveBy(const Offset(4, 2));
    await click.up();
    await tester.pump();
    expect(table.moves, ['play A of hearts']);
  });

  testWidgets('a turn that ends during a drag puts the card back',
      (tester) async {
    final table = await pumpTable(tester, fixture('03-trick'));
    await run(tester, 300);
    final drag = await tester.startGesture(
        tester.getTopLeft(_hand('A of hearts')) + const Offset(12, 40));
    await drag.moveBy(const Offset(0, -30));
    await tester.pump();
    await drag
        .moveTo(tester.getCenter(find.byKey(const ValueKey('drop-zone'))));
    await tester.pump();
    table.show(fixture('03-trick', (json) {
      json['revision'] = table.snapshot!.revision + 1;
      (json['self']! as Map)['legalCards'] = <Object>[];
    }));
    await tester.pump();
    await drag.up();
    await run(tester, 400);
    expect(table.moves, isEmpty);
    expect(find.byKey(const ValueKey('drop-zone')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('dropping the whole hand in the middle claims the rest',
      (tester) async {
    final grip = find.byKey(const ValueKey('grip'));
    await pumpTable(tester, fixture('03-trick'));
    expect(grip, findsNothing);
    await tester.pumpWidget(const SizedBox());

    for (final size in _sizes) {
      final table =
          await pumpTable(tester, fixture('09-can-claim'), size: size);
      await run(tester, 300);
      expect(find.text('Efrech'), findsOneWidget);
      final home = tester.getTopLeft(_hand('A of clubs'));
      double label() => tester
          .widget<AnimatedOpacity>(
              find.descendant(of: grip, matching: find.byType(AnimatedOpacity)))
          .opacity;
      Future<void> dropAll() async {
        expect(label(), 1);
        final drag = await tester.startGesture(tester.getCenter(grip));
        await drag.moveBy(const Offset(0, -20));
        await tester.pump();
        expect(label(), allOf(greaterThan(0), lessThan(1)));
        await drag
            .moveTo(tester.getCenter(find.byKey(const ValueKey('drop-zone'))));
        await tester.pump();
        expect(label(), 0, reason: 'gone in the middle');
        await drag.up();
        await run(tester, 400);
        final question =
            tester.getRect(find.byKey(const ValueKey('claim-question')));
        for (final card in ['A of spades', '10 of spades', 'A of clubs']) {
          expect(tester.getRect(_hand(card)).bottom,
              lessThanOrEqualTo(question.top));
        }
      }

      await dropAll();
      expect(find.textContaining('they score 160', findRichText: true),
          findsOneWidget);
      await tester.tap(find.text('KEEP PLAYING'));
      await run(tester, 600);
      expect(table.moves, isEmpty);
      expect(tester.getTopLeft(_hand('A of clubs')), home);
      await dropAll();
      await tester.tap(find.text('EFRECH'));
      await run(tester, 400);
      expect(table.moves, ['claim']);
      expect(grip, findsNothing, reason: 'sent once');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a wrong claim is shown, beaten, and then scored',
      (tester) async {
    final table = await pumpTable(tester, fixture('09-can-claim'));
    final failed = fixture('10-claim-failed');
    table.show(failed);
    await run(tester, 600);
    expect(find.byKey(const ValueKey('claimed-cards')), findsOneWidget);
    expect(find.text('ALL MINE!'), findsOneWidget);
    expect(find.text('CONTINUE'), findsNothing);
    expect(find.text('160'), findsNothing, reason: 'nothing is given away');
    final tricks = failed.claim!.counter;
    await run(tester, 1700 + (tricks.length - 1) * 1300);
    final winner =
        tricks.last.plays.firstWhere((play) => play.seat == tricks.last.winner);
    expect(find.byKey(ValueKey('trick-${winner.card}')), findsOneWidget);
    expect(find.text('CONTINUE'), findsNothing);
    await run(tester, 3000);
    expect(find.text('CONTINUE'), findsOneWidget);
    expect(find.text('+160'), findsOneWidget);
    expect(find.byKey(const ValueKey('losing-trick')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the result says who won the bid, capot, contré or surcontré',
      (tester) async {
    for (final (points, multiplier, made, outcome) in [
      (100, 1, true, 'BID SUCCESSFUL'),
      (100, 1, false, 'BID FAILED'),
      (100, 2, true, 'CONTRÉ FAILED'),
      (100, 2, false, 'CONTRÉ SUCCESSFUL'),
      (100, 4, true, 'SURCONTRÉ SUCCESSFUL'),
      (100, 4, false, 'SURCONTRÉ FAILED'),
      (500, 1, true, 'CAPOT SUCCESSFUL'),
      (500, 1, false, 'CAPOT FAILED'),
      (500, 2, false, 'CONTRÉ SUCCESSFUL'),
    ]) {
      await pumpTable(
          tester,
          fixture('06-hand-complete', (json) {
            final hand = json['lastHand']! as Map;
            hand['made'] = made;
            (hand['contract']! as Map)
              ..['points'] = points
              ..['multiplier'] = multiplier;
          }),
          size: _sizes.first);
      Finder inBid(String text) => find.descendant(
          of: find.byKey(const ValueKey('result-bid')),
          matching: find.text(text));
      expect(tester.getRect(inBid(points == 500 ? 'CAPOT' : '100')).right,
          lessThan(tester.getRect(inBid(outcome)).left));
      // The defenders' count decides everything but a capot.
      expect(find.byKey(const ValueKey('result-tally')),
          points == 500 ? findsNothing : findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a good claim takes the cards to the claimer', (tester) async {
    final table = await pumpTable(tester, fixture('09-can-claim'));
    table.show(fixture('10-claim-failed', (json) {
      (json['claim']! as Map)
        ..['good'] = true
        ..['counter'] = <Object>[];
      json['tricksBySeat'] = [6, 1, 1, 0];
    }));
    await run(tester, 1900);
    expect(find.byType(FlightView), findsNWidgets(3));
    expect(find.text('CONTINUE'), findsNothing);
    await run(tester, 800);
    expect(find.text('6 tricks'), findsOneWidget);
    expect(find.text('CONTINUE'), findsOneWidget);
    expect(find.byKey(const ValueKey('losing-trick')), findsNothing);
  });

  testWidgets('a player who was away can resume', (tester) async {
    final table = await pumpTable(
        tester,
        fixture('05-player-away', (json) {
          for (final player in (json['players']! as List).cast<Map>()) {
            if (player['name'] == 'Bob') player['suspended'] = true;
          }
        }));
    await tester.tap(find.text('RESUME PLAYING'));
    expect(table.moves, ['resume']);
  });

  testWidgets('every face of the deck has its artwork', (tester) async {
    await tester.pumpWidget(Builder(builder: (context) {
      preloadCards(context);
      return const SizedBox();
    }));
    await tester
        .runAsync(() => Future<void>.delayed(const Duration(seconds: 2)));
    // 32 faces, the back and the four suit symbols.
    expect(imageCache.currentSize, 37);
    expect(imageCache.pendingImageCount, 0);
  });

  testWidgets(
      'the host draws the opening roll and the frame, then the cards are dealt',
      (tester) async {
    final table = FakeTable(fixture('14-rolling'));
    addTearDown(table.dispose);
    await tester.pumpWidget(MaterialApp(
      home: BeloteScreen(
        launch: table.launch,
        host: table.host,
        controller: table,
        look: TableLook(
          openingRoll: (context, snapshot, onRoll) => TextButton(
              onPressed: onRoll,
              child: Text('ROUND ${snapshot.openingRoll!.round}')),
          frame: (context, frame, table) => Column(children: [
            TextButton(onPressed: frame.onLeave, child: const Text('EXIT')),
            Expanded(child: table(showScore: false)),
          ]),
        ),
      ),
    ));
    await tester.tap(find.text('ROUND 2'));
    expect(table.moves, ['roll']);
    table.show(fixture('01-bidding'));
    await run(tester, 4500);
    expect(find.text('ROUND 2'), findsNothing);
    expect(find.byType(BidPicker), findsOneWidget);
    expect(find.byTooltip('Leave table'), findsNothing);
    expect(find.byKey(const ValueKey('scores')), findsNothing);
    await tester.tap(find.text('EXIT'));
    await run(tester, 400);
    expect(find.text('Leave the table?'), findsOneWidget);
  });

  testWidgets('leaving an unfinished game asks first', (tester) async {
    await pumpTable(tester, fixture('03-trick'));
    await tester.tap(find.byTooltip('Leave table'));
    await run(tester, 400);
    expect(find.text('Leave the table?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await run(tester, 400);
    expect(find.text('Leave the table?'), findsNothing);
  });

  testWidgets('with reduced motion everything is simply there', (tester) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final table = await pumpTable(tester, fixture('06-hand-complete'));
    table.show(fixture('01-bidding', (json) => json['handNumber'] = 2));
    await tester.pump();
    expect(find.byType(BidPicker), findsOneWidget);
    expect(find.byType(FlightView), findsNothing);
  });
}
