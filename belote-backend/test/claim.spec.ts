import './seed';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Card, claimRest, createGame, createShuffledDeck, expireTurn, GameState, placeBid, Play, playable, playCard, projectForPlayer, Rank, refreshDeadline, Seat, Suit, teamOf, winning } from '../src/domain/belote';
import { checkClaim } from '../src/domain/claim';

const SUIT: Record<string, Suit> = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
const cards = (text: string): Card[] =>
  text.split(' ').filter(Boolean).map((code) => ({ rank: code.slice(0, -1) as Rank, suit: SUIT[code.slice(-1)] }));
const IDS = ['n', 'e', 's', 'w'];
const check = (...hands: [string, string, string, string]) => checkClaim(hands.map(cards), 0, 'hearts');

/** Every single way the hand can go, without any shortcuts: the same question answered the slow way. */
function slowly(hands: Card[][], claimer: Seat, trump: Suit, trick: Play[], seat: Seat): boolean {
  if (trick.length === 4) {
    const winner = winning(trick, trump).seat;
    if (teamOf(winner) !== teamOf(claimer)) return false;
    return hands[0].length === 0 || slowly(hands, claimer, trump, [], winner);
  }
  let options = playable(hands[seat], trick, seat, trump);
  if (seat === (claimer + 2) % 4 && trick.length > 0 && trick[0].seat === claimer) {
    const staysOut = options.filter((card) => winning([...trick, { seat, card }], trump).card !== card);
    if (staysOut.length > 0) options = staysOut;
  }
  const outcomes = (card: Card) =>
    slowly(hands.map((hand, index) => (index === seat ? hand.filter((held) => held !== card) : hand)), claimer, trump, [...trick, { seat, card }], ((seat + 1) % 4) as Seat);
  return teamOf(seat) === teamOf(claimer) ? options.some(outcomes) : options.every(outcomes);
}

describe('Claiming the rest', () => {
  it('accepts cards nobody can beat, and only those', () => {
    assert.equal(check('JH 9H', 'AH 10H', '7S 8S', '7C 8C').good, true);
    assert.equal(check('AS 10S', '7S 8S', '9S JS', 'KS QS').good, true);
    assert.equal(check('AS 10S', '7S 8S', '9S JS', 'QS 7H').good, false, 'the second spade is cut');
    assert.equal(check('AS KS', '7S 8S', '9S JS', 'QS 10S').good, false, 'the ten comes back');
    assert.equal(check('JH AS', '7S 8S', 'KH QH', '9H 8C').good, true, 'the jack draws the last trump first');
    assert.equal(check('AH AS', '7S 8S', 'KH QH', '9H 8C').good, false, 'the nine beats the ace of trumps');
  });

  it('shows how it is beaten', () => {
    const { good, counter } = check('AS 10S AC', '7S 7C 8D', '8S 8C 9D', '9S 7H 10D');
    assert.equal(good, false);
    const last = counter.at(-1)!;
    assert.equal(last.winner, 3);
    assert.deepEqual(last.plays.find((play) => play.seat === 3)!.card, cards('7H')[0], 'cut with the last trump');
    for (const trick of counter.slice(0, -1)) assert.equal(teamOf(trick.winner), 0, 'every trick before it was won');
  });

  it('does not punish a partner who is forced to take a trick', () => {
    // Hearts are led and the partner must go higher, but then leads an ace that also wins.
    assert.equal(check('8H 7H', '7S 8S', '9H AS', '7C 8C').good, true);
  });

  it('agrees with trying every possible play, and its counter-examples are real', () => {
    let seed = 5;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const seen = { good: 0, bad: 0 };
    for (let round = 0; round < 1200; round += 1) {
      const size = 2 + (round % 3);
      const deck = createShuffledDeck(random);
      // Strong cards for the claimer, or almost every claim would fail.
      deck.sort((a, b) => Number(/[A9J]/.test(b.rank)) - Number(/[A9J]/.test(a.rank)) || 0);
      const own = deck.splice(random(6), size);
      const hands = [own, deck.splice(0, size), deck.splice(0, size), deck.splice(0, size)];
      const claimer = random(4) as Seat;
      const seated = hands.map((_, seat) => hands[(seat - claimer + 4) % 4]);
      const { good, counter } = checkClaim(seated, claimer, 'hearts');
      assert.equal(good, slowly(seated, claimer, 'hearts', [], claimer));
      seen[good ? 'good' : 'bad'] += 1;
      if (good) continue;
      let left = seated;
      let leader = claimer;
      for (const { plays, winner } of counter) {
        plays.forEach((play, step) => {
          assert.equal(play.seat, (leader + step) % 4);
          assert.ok(playable(left[play.seat], plays.slice(0, step), play.seat, 'hearts').includes(play.card), 'a legal card');
          left = left.map((hand, seat) => (seat === play.seat ? hand.filter((card) => card !== play.card) : hand));
        });
        assert.equal(winning(plays, 'hearts').seat, winner);
        leader = winner;
      }
      assert.notEqual(teamOf(leader), teamOf(claimer), 'it ends with a trick for the opponents');
    }
    assert.ok(seen.good > 100 && seen.bad > 100, JSON.stringify(seen));
  });

  /** `n` bid and leads, with three cards left; each side has some points already. */
  const table = (hands: [string, string, string, string], points = 90, multiplier: 1 | 2 | 4 = 1): GameState => {
    const game = createGame({ gameId: 'g', matchId: 1, players: IDS.map((id) => ({ id, name: id })) });
    placeBid(game, 'n', { kind: 'bid', points, suit: 'hearts' });
    game.bidPause = false;
    for (const id of ['e', 's', 'w']) placeBid(game, id, { kind: 'pass' });
    refreshDeadline(game, 0);
    expireTurn(game, game.deadlineMs!);
    hands.forEach((hand, seat) => { game.players[seat].hand = cards(hand); });
    Object.assign(game, { points: [80, 22], tricks: [4, 1], tricksBySeat: [3, 1, 1, 0], beloteSeat: undefined });
    game.contract!.multiplier = multiplier;
    return game;
  };
  const GOOD: [string, string, string, string] = ['AS 10S AC', '7S 8S 7C', '9S JS 8C', 'KS QS 9C'];
  const BAD: [string, string, string, string] = ['AS 10S AC', '7S 7C 8D', '8S 8C 9D', '9S 7H 10D'];

  it('gives a good claim the rest, and scores the hand as usual', () => {
    const game = table(GOOD);
    assert.equal(projectForPlayer(game, 'n').self.canClaim, true);
    assert.equal(projectForPlayer(game, 'e').self.canClaim, false);
    claimRest(game, 'n');
    // 80 + 11 + 10 + 11 + 2 + 4 + 3 and the last trick's 10: 131 against 22.
    assert.deepEqual([game.phase, game.lastHand!.cards, game.lastHand!.score], ['HAND_COMPLETE', [131, 22], [140, 20]]);
    assert.deepEqual([game.tricks, game.tricksBySeat], [[7, 1], [6, 1, 1, 0]]);
    const { claim } = projectForPlayer(game, 'e');
    assert.deepEqual([claim!.seat, claim!.good, claim!.cards.length], [0, true, 3]);
  });

  it('gives the opponents everything for a wrong claim', () => {
    for (const [points, multiplier, plain] of [[90, 1, 160], [90, 2, 320], [90, 4, 640], [500, 1, 500], [500, 2, 1000]] as const) {
      for (const [beloteSeat, belote] of [[undefined, 0], [0, 20], [1, 20]] as const) {
        const game = table(BAD, points, multiplier);
        game.beloteSeat = beloteSeat;
        claimRest(game, 'n');
        assert.deepEqual(game.lastHand!.score, [0, plain + belote], `${points} x${multiplier}`);
        assert.equal(game.lastHand!.made, false);
        assert.ok(projectForPlayer(game, 'w').claim!.counter.length > 0);
      }
    }
    // A defender can claim wrongly too.
    const game = table(['7S 7C 8D', 'AS 10S AC', '9S 7H 10D', '8S 8C 9D']);
    game.turn = 1;
    claimRest(game, 'e');
    assert.deepEqual([game.lastHand!.score, game.lastHand!.made], [[160, 0], true]);
  });

  it('is only possible on your own lead with at least two cards', () => {
    const game = table(GOOD);
    assert.throws(() => claimRest(game, 'e'), /NOT_YOUR_TURN/);
    playCard(game, 'n', cards('AS')[0]);
    assert.throws(() => claimRest(game, 'e'), /CANNOT_CLAIM/);
    const single = table(['AS', '7S', '8S', '9S']);
    assert.throws(() => claimRest(single, 'n'), /CANNOT_CLAIM/);
  });

  it('answers fast enough even with eight cards', () => {
    const own = cards('JH 9H AH 10H KH QH 8H 7H');
    const rest = createShuffledDeck().filter((card) => card.suit !== 'hearts');
    const start = performance.now();
    assert.equal(checkClaim([own, rest.slice(0, 8), rest.slice(8, 16), rest.slice(16)], 0, 'hearts').good, true);
    assert.ok(performance.now() - start < 500);
  });
});
