import './seed';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BidInput,
  BOT_AFTER_DEAL_MS,
  BOT_AFTER_TRICK_MS,
  BOT_MOVE_MS,
  BOT_NEXT_HAND_MS,
  CAPOT,
  Card,
  continueGame,
  Contract,
  CONTRE_PAUSE_MS,
  createGame,
  createShuffledDeck,
  expireTurn,
  GameState,
  LAST_CARD_MS,
  leaveGame,
  MISDEAL_MS,
  legalBids,
  legalCards,
  placeBid,
  playCard,
  projectForPlayer,
  Rank,
  refreshDeadline,
  resumeGame,
  rounded,
  scoreHand,
  Seat,
  Suit,
} from '../src/domain/belote';
import { chooseBid, chooseCard, Observation } from '../src/domain/bot';

const IDS = ['n', 'e', 's', 'w'];
const SUIT: Record<string, Suit> = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
/** "10H JS" → cards. */
const cards = (text: string): Card[] =>
  text.split(' ').filter(Boolean).map((code) => ({ rank: code.slice(0, -1) as Rank, suit: SUIT[code.slice(-1)] }));
const codes = (hand: readonly Card[]): string[] => hand.map((card) => `${card.rank}${card.suit[0].toUpperCase()}`).sort();
const pass: BidInput = { kind: 'pass' };
const bid = (points: number, suit: Suit = 'hearts'): BidInput => ({ kind: 'bid', points, suit });

const table = (targetScore: 1000 | 2000 = 1000): GameState =>
  createGame({ gameId: 'g', matchId: 1, players: IDS.map((id) => ({ id, name: id.toUpperCase() })), targetScore, practiceMode: true });
/** Each player's bid in turn, after the pause for a contre. */
const say = (game: GameState, ...bids: BidInput[]) => bids.forEach((each) => {
  game.bidPause = false;
  placeBid(game, IDS[game.turn], each);
  game.bidPause = false;
});

/** A game in which `n` took 90 hearts and leads, with these hands. */
function playing(hands: [string, string, string, string], contract = bid(90)): GameState {
  const game = table();
  hands.forEach((hand, seat) => { game.players[seat].hand = cards(hand); });
  say(game, contract, pass, pass, pass);
  assert.equal(game.phase, 'PLAYING');
  return game;
}

/** Plays every turn with a random legal bid or card; returns whose turns they were. */
function playRandomly(game: GameState, random: (max: number) => number): void {
  if (game.misdeal) {
    refreshDeadline(game, 0);
    expireTurn(game, game.deadlineMs!);
    return;
  }
  const id = IDS[game.turn];
  if (game.phase === 'PLAYING') {
    const legal = legalCards(game, game.turn);
    assert.ok(legal.length > 0, 'there is always a legal card');
    playCard(game, id, legal[random(legal.length)], 5);
    return;
  }
  game.bidPause = false;
  const legal = legalBids(game, game.turn)!;
  const roll = random(10);
  if (legal.contre && roll === 0) placeBid(game, id, { kind: 'contre' });
  else if (legal.surcontre && roll < 4) placeBid(game, id, { kind: 'surcontre' });
  else if (legal.minPoints && roll < 5) {
    const suits = legal.minPoints > 160 && legal.minPoints < CAPOT ? legal.beloteSuits! : (['spades', 'hearts', 'clubs', 'diamonds'] as const);
    placeBid(game, id, suits.length > 0 ? bid(legal.minPoints, suits[random(suits.length)]) : pass);
  }
  else placeBid(game, id, pass);
}

describe('Deal and bidding', () => {
  it('needs four different players', () => {
    const player = (id: string) => ({ id, name: id });
    for (const ids of [['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e']]) {
      assert.throws(() => createGame({ gameId: 'g', matchId: 1, players: ids.map(player) }), /INVALID_PLAYER_COUNT/);
    }
    assert.throws(() => createGame({ gameId: 'g', matchId: 1, players: ['a', 'b', 'c', 'a'].map(player) }), /INVALID_ROSTER/);
  });

  it('deals 32 different cards, 8 each, and the first player speaks first', () => {
    assert.equal(new Set(codes(createShuffledDeck())).size, 32);
    const game = table();
    assert.deepEqual(game.players.map((player) => player.hand.length), [8, 8, 8, 8]);
    assert.equal(new Set(game.players.flatMap((player) => codes(player.hand))).size, 32);
    assert.deepEqual([game.dealer, game.turn], [3, 0]);
  });

  it('only accepts higher bids in tens, then capot', () => {
    const game = table();
    for (const points of [70, 80, 95, 190, 250, 510, NaN]) assert.throws(() => say(game, bid(points)), /ILLEGAL_BID/, `${points}`);
    assert.throws(() => say(game, { kind: 'contre' }), /ILLEGAL_BID/);
    assert.throws(() => placeBid(game, 'e', bid(90)), /NOT_YOUR_TURN/);
    say(game, bid(90));
    assert.throws(() => say(game, bid(90, 'spades')), /ILLEGAL_BID/);
    say(game, bid(100, 'spades'), pass, bid(160), bid(CAPOT, 'clubs'));
    assert.deepEqual(legalBids(game, game.turn), { turn: true, contre: true, surcontre: false }, 'nothing beats capot');
    say(game, pass, pass, pass);
    assert.deepEqual(game.contract, { seat: 0, points: CAPOT, suit: 'clubs', multiplier: 1 });
    assert.equal(game.phase, 'PLAYING');
    assert.equal(game.turn, 0, 'the player after the dealer leads, whoever took');
  });

  it('waits after a bid so that either opponent can contre it, whoever\'s turn it is', () => {
    const game = table();
    refreshDeadline(game, 0);
    placeBid(game, 'n', bid(100));
    refreshDeadline(game, 1_000);
    assert.equal(game.deadlineMs, 1_000 + CONTRE_PAUSE_MS);
    for (const id of ['e', 'w']) {
      assert.deepEqual(projectForPlayer(game, id).self.legalBids, { turn: false, contre: true, surcontre: false }, id);
    }
    for (const id of ['n', 's']) assert.equal(projectForPlayer(game, id).self.legalBids, undefined, id);
    assert.throws(() => placeBid(game, 'e', bid(110)), /BID_PAUSE/);
    assert.throws(() => placeBid(game, 's', { kind: 'contre' }), /ILLEGAL_BID/, 'not your partner\'s bid');

    const later = structuredClone(game);
    placeBid(game, 'w', { kind: 'contre' });
    assert.deepEqual([game.contract!.multiplier, game.turn], [2, 0], 'the takers answer, the next one in play order first');
    say(game, pass, { kind: 'surcontre' });
    assert.deepEqual([game.phase, game.contract!.multiplier], ['PLAYING', 4]);

    expireTurn(later, later.deadlineMs!);
    assert.equal(later.players[1].suspendedAt, undefined, 'the pause is nobody\'s fault');
    refreshDeadline(later, 5_000);
    assert.equal(later.deadlineMs, 35_000, 'then the next player has a full turn');
    assert.equal(projectForPlayer(later, 'e').self.legalBids!.turn, true);
    placeBid(later, 'e', pass);
    placeBid(later, 'w', { kind: 'contre' });
    assert.equal(later.contract!.multiplier, 2, 'still possible during the next turn');
  });

  it('takes the contre away from an opponent who passes, until there is a new bid', () => {
    const game = table();
    say(game, bid(100), pass);
    assert.equal(legalBids(game, 1), undefined);
    assert.throws(() => placeBid(game, 'e', { kind: 'contre' }), /ILLEGAL_BID/);
    assert.equal(legalBids(game, 3)!.contre, true, 'their partner has not passed');
    say(game, bid(110));
    assert.equal(legalBids(game, 1)!.contre, true, 'a new bid');
    placeBid(game, 'e', { kind: 'contre' });
    assert.equal(game.contract!.multiplier, 2);
  });

  it('allows 170 and 180 only to a player holding king and queen of that suit', () => {
    const game = table();
    game.players[0].hand = cards('KH QH JH 9H AH 10H AS AC');
    game.players[1].hand = cards('KS QC 7S 8S 7C 8C 7D 8D');
    assert.deepEqual(legalBids(game, 0)!.beloteSuits, ['hearts']);
    assert.throws(() => say(game, bid(170, 'spades')), /BID_NEEDS_BELOTE/);
    say(game, bid(170));
    assert.deepEqual(legalBids(game, 1), { turn: true, minPoints: 180, beloteSuits: [], contre: true, surcontre: false });
    assert.throws(() => say(game, bid(180, 'spades')), /BID_NEEDS_BELOTE/);
    say(game, pass, pass, pass);
    assert.equal(game.contract!.points, 170);
    assert.deepEqual(scoreHand(game.contract!, [150, 12], [7, 1], 0).score, [170, 10]);
    assert.deepEqual(scoreHand({ ...game.contract!, points: 180 }, [155, 7], [7, 1], 0).score, [180, 0]);
    assert.deepEqual(scoreHand({ ...game.contract!, points: 180 }, [150, 12], [7, 1], 0).score, [0, 180]);

    const all = table();
    all.players[0].hand = cards('KH QH JH 9H AH 10H AS AC');
    say(all, bid(180));
    assert.equal(legalBids(all, 1)!.minPoints, CAPOT, 'only capot is higher');
  });

  it('deals again with the next dealer when everyone passes', () => {
    const game = table();
    say(game, pass, pass, pass, pass);
    assert.deepEqual([game.phase, game.handNumber, game.dealer, game.turn], ['BIDDING', 2, 0, 1]);
    assert.deepEqual(game.bids, []);
  });

  it('cancels a deal with seven cards of a suit in one hand, shows it, and passes the deal on', () => {
    // A café shuffle: the deck is cut into packets so that the first player gets seven or eight spades.
    const stacked = (spades: number) => {
      const deck = createShuffledDeck();
      const mine = [...deck.filter((card) => card.suit === 'spades').slice(0, spades), ...deck.filter((card) => card.suit !== 'spades').slice(0, 8 - spades)];
      const rest = deck.filter((card) => !mine.includes(card));
      const order = [...mine.slice(0, 3), ...rest.slice(0, 9), ...mine.slice(3, 5), ...rest.slice(9, 15), ...mine.slice(5), ...rest.slice(15)];
      // Undo the shuffle: each step swaps in the card that has to end up there.
      const plain = (['spades', 'hearts', 'clubs', 'diamonds'] as const)
        .flatMap((suit) => (['7', '8', '9', 'J', 'Q', 'K', '10', 'A'] as const).map((rank) => ({ suit, rank })));
      return (max: number) => {
        const index = max - 1;
        const wanted = plain.findIndex((card) => card.suit === order[index].suit && card.rank === order[index].rank);
        [plain[index], plain[wanted]] = [plain[wanted], plain[index]];
        return wanted;
      };
    };
    const deal = (spades: number) => createGame({
      gameId: 'g', matchId: 1, practiceMode: true, players: IDS.map((id) => ({ id, name: id })), random: stacked(spades),
    });
    assert.equal(deal(6).misdeal, undefined, 'six are fine');
    for (const spades of [7, 8]) {
      const game = deal(spades);
      const { misdeal, currentPlayerId, self } = projectForPlayer(game, 'w');
      assert.deepEqual([misdeal!.seat, misdeal!.suit, misdeal!.cards.length], [0, 'spades', 8], 'everyone sees why');
      assert.deepEqual([currentPlayerId, self.legalBids], [undefined, undefined]);
      assert.throws(() => placeBid(game, 'n', pass), /WRONG_PHASE/);
      refreshDeadline(game, 0);
      assert.equal(game.deadlineMs, MISDEAL_MS);
      expireTurn(game, MISDEAL_MS);
      assert.deepEqual([game.handNumber, game.dealer, game.turn, game.misdeal], [2, 0, 1, undefined]);
      assert.deepEqual([game.scores, game.history], [[0, 0], []], 'nobody scores');
      assert.ok(game.players.every((player) => player.suspendedAt === undefined));
    }
  });

  it('lets opponents contre, and only the takers answer with surcontre or pass', () => {
    const game = table();
    say(game, bid(100), pass);
    assert.equal(legalBids(game, game.turn)!.contre, false, 'not against your partner');
    say(game, pass, { kind: 'contre' });
    assert.equal(game.turn, 0);
    assert.deepEqual(legalBids(game, 0), { turn: true, contre: false, surcontre: true });
    assert.throws(() => say(game, bid(110)), /ILLEGAL_BID/);
    say(game, pass);
    assert.equal(game.turn, 2, 'then the taker\'s partner');
    say(game, pass);
    assert.equal(game.phase, 'PLAYING');
    assert.equal(game.contract!.multiplier, 2);

    const sur = table();
    say(sur, bid(100), { kind: 'contre' }, { kind: 'surcontre' });
    assert.equal(sur.phase, 'PLAYING');
    assert.equal(sur.contract!.multiplier, 4);
  });
});

describe('Legal cards', () => {
  const legalFor = (seat: Seat, hand: string, trick: string[], trump: Suit = 'hearts') => {
    const game = table();
    Object.assign(game, { phase: 'PLAYING', turn: seat, contract: { seat: 0, points: 90, suit: trump, multiplier: 1 } satisfies Contract });
    game.players[seat].hand = cards(hand);
    game.trick = trick.map((code, index) => ({ seat: ((seat - trick.length + index + 4) % 4) as Seat, card: cards(code)[0] }));
    return codes(legalCards(game, seat));
  };

  it('follows suit without having to beat a plain card', () => {
    assert.deepEqual(legalFor(1, '7S AS KH 9C', ['10S']), ['7S', 'AS']);
  });

  it('goes over on trumps when it can, and under when it cannot', () => {
    assert.deepEqual(legalFor(1, '7H JH AS', ['9H']), ['JH']);
    assert.deepEqual(legalFor(1, '7H AH AS', ['9H']), ['7H', 'AH']);
    assert.deepEqual(legalFor(2, '9H 8H AS', ['10H', 'JH']), ['8H', '9H'], 'the best trump counts, not the led one');
  });

  it('must trump an opponent\'s trick', () => {
    assert.deepEqual(legalFor(1, '7H KH AC', ['10S']), ['7H', 'KH']);
  });

  it('must overtrump when it can, and undercut when it cannot', () => {
    // Seat 2 is out of spades; seat 0 (partner) led, seat 1 (opponent) trumped with the 10.
    assert.deepEqual(legalFor(2, '9H 7H AC', ['AS', '10H']), ['9H'], 'overtrump');
    assert.deepEqual(legalFor(2, '7H 8H AC KD', ['AS', '10H']), ['7H', '8H'], 'the imposed undercut: no discarding');
    assert.deepEqual(legalFor(2, 'AC KD', ['AS', '10H']), ['AC', 'KD'], 'no trumps left: anything goes');
  });

  it('follows the rule as players say it, in every position of thousands of random tricks', () => {
    let seed = 99;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const strength = { trump: '78QK0A9J', plain: '789JQK0A' };
    const seen = { cut: 0, over: 0, under: 0, free: 0 };
    for (let deal = 0; deal < 700; deal += 1) {
      const game = createGame({ gameId: 'g', matchId: 1, players: IDS.map((id) => ({ id, name: id })), random });
      placeBid(game, 'n', bid(90));
      game.bidPause = false;
      for (const id of ['e', 's', 'w']) placeBid(game, id, pass);
      // A bid that cannot be lost, so that every hand is played to its last card.
      Object.assign(game.contract!, { points: 0 });
      while (game.phase === 'PLAYING') {
        const { hand } = game.players[game.turn];
        const legal = codes(legalCards(game, game.turn));
        if (game.trick.length > 0) {
          const led = game.trick[0].card.suit;
          const trumpsDown = game.trick.filter(({ card }) => card.suit === 'hearts');
          const rank = (card: Card) => (card.suit === 'hearts' ? strength.trump : strength.plain).indexOf(card.rank.at(-1)!);
          const inPlay = trumpsDown.length > 0 ? trumpsDown : game.trick.filter(({ card }) => card.suit === led);
          const master = [...inPlay].sort((a, b) => rank(b.card) - rank(a.card))[0];
          const trumps = hand.filter((card) => card.suit === 'hearts');
          if (led !== 'hearts' && !hand.some((card) => card.suit === led)) {
            if (trumps.length === 0 || master.seat === (game.turn + 2) % 4) {
              assert.deepEqual(legal, codes(hand), 'no trumps, or the partner is master: play anything');
              seen.free += 1;
            } else {
              const over = trumps.filter((card) => trumpsDown.length === 0 || rank(card) > rank(master.card));
              assert.deepEqual(legal, codes(over.length > 0 ? over : trumps), 'an opponent is master: cut, over if possible');
              seen[trumpsDown.length === 0 ? 'cut' : over.length > 0 ? 'over' : 'under'] += 1;
            }
          }
        }
        const choices = legalCards(game, game.turn);
        playCard(game, IDS[game.turn], choices[random(choices.length)]);
      }
    }
    assert.ok(Object.values(seen).every((count) => count > 50), JSON.stringify(seen));
  });

  it('may play anything while its partner is winning', () => {
    assert.deepEqual(legalFor(2, '7H AC', ['AS', '7S']), ['7H', 'AC']);
    assert.deepEqual(legalFor(3, '7H AC', ['AS', 'JH', '7S']), ['7H', 'AC'], 'also when the partner trumped');
    assert.deepEqual(legalFor(3, '7H AC 8S', ['AS', 'JH', '7S']), ['8S'], 'but still follows suit');
  });
});

describe('Scoring', () => {
  const contract = (points: number, multiplier: 1 | 2 | 4 = 1): Contract => ({ seat: 0, points, suit: 'hearts', multiplier });

  it('rounds card points up from 8', () => {
    assert.deepEqual([90, 97, 98, 99, 100, 107, 108, 162].map(rounded), [90, 90, 100, 100, 100, 100, 110, 160]);
  });

  it('counts the defenders\' cards, rounded, and gives the takers the rest of 160 when the bid is reached', () => {
    for (const [takers, defenders, score] of [
      [98, 64, [100, 60]], [97, 65, [100, 60]], [94, 68, [90, 70]], [117, 45, [120, 40]], [155, 7, [160, 0]],
    ] as const) {
      assert.deepEqual(scoreHand(contract(90), [takers, defenders], [5, 3]).score, score, `${takers}-${defenders}`);
      assert.deepEqual(scoreHand({ ...contract(90), seat: 1 }, [defenders, takers], [3, 5]).score, [score[1], score[0]]);
    }
    assert.equal(scoreHand(contract(100), [97, 65], [5, 3]).made, true, 'the same count decides whether the bid is reached');
    assert.equal(scoreHand(contract(100), [94, 68], [5, 3]).made, false);
    assert.deepEqual(scoreHand(contract(100), [130, 32], [6, 2], 1).score, [130, 50], 'the belote goes to whoever holds it');
    assert.deepEqual(scoreHand(contract(100), [80, 82], [4, 4], 0), {
      contract: contract(100), made: true, cards: [80, 82], points: [100, 80], tricks: [4, 4], beloteTeam: 0, score: [100, 80],
    }, 'and helps its team reach the bid');
  });

  it('gives the defenders 160, and always the belote, when they do not', () => {
    assert.deepEqual(scoreHand(contract(110), [97, 65], [5, 3]).score, [0, 160]);
    assert.deepEqual(scoreHand(contract(150), [97, 65], [5, 3], 0).score, [0, 180]);
    assert.deepEqual(scoreHand(contract(150), [97, 65], [5, 3], 1).score, [0, 180]);
  });

  it('is all or nothing once contred: 320 or 340, and 640 or 660 surcontred', () => {
    for (const [multiplier, plain, withBelote] of [[2, 320, 340], [4, 640, 660]] as const) {
      const made = contract(100, multiplier);
      assert.deepEqual(scoreHand(made, [130, 32], [6, 2]).score, [plain, 0]);
      assert.deepEqual(scoreHand(made, [50, 112], [3, 5]).score, [0, plain]);
      for (const holder of [0, 1] as const) {
        assert.deepEqual(scoreHand(made, [130, 32], [6, 2], holder).score, [withBelote, 0], 'the winner takes the belote too');
        assert.deepEqual(scoreHand(made, [40, 122], [3, 5], holder).score, [0, withBelote]);
      }
      assert.deepEqual(scoreHand(made, [162, 0], [8, 0]).score, [plain, 0], 'also with all eight tricks');
      assert.deepEqual(scoreHand(contract(CAPOT, multiplier), [162, 0], [8, 0]).score, [500 * multiplier, 0]);
    }
  });

  it('scores capot 500 when bid, won or lost, and 250 when not', () => {
    assert.deepEqual(scoreHand(contract(CAPOT), [162, 0], [8, 0]).score, [500, 0]);
    assert.deepEqual(scoreHand(contract(CAPOT), [160, 2], [7, 1]).score, [0, 500]);
    assert.deepEqual(scoreHand(contract(CAPOT), [160, 2], [7, 1], 0).score, [0, 520]);
    assert.deepEqual(scoreHand(contract(100), [162, 0], [8, 0]).score, [250, 0]);
    assert.deepEqual(scoreHand(contract(100), [0, 162], [0, 8]).score, [0, 250], 'the defenders can do it too');
  });

  it('lets the higher score win when both teams reach the target at once', () => {
    for (const [scores, winner] of [[[920, 920], 0], [[890, 980], 1], [[900, 920], 0]] as const) {
      const game = playing(['AS', '7S', '10S', '8S'], bid(90));
      Object.assign(game, { scores: [...scores], points: [79, 62], tricks: [6, 1], beloteSeat: 1 });
      for (const code of ['AS', '7S', '10S', '8S']) playCard(game, IDS[game.turn], cards(code)[0]);
      assert.equal(game.phase, 'GAME_OVER');
      assert.deepEqual(game.scores, [scores[0] + 100, scores[1] + 80]);
      assert.equal(game.winnerTeam, winner, 'on a tie, the takers');
    }
  });

  it('ends a hand as soon as the bid is lost, with the contre and the belote', () => {
    // East takes the next trick, worth 11, with two cards left in every hand.
    const trick = (contract: BidInput, defenders: number, multiplier: 1 | 2 | 4 = 1, beloteSeat?: 0 | 1) => {
      const game = playing(['7S 7C', 'AS 8C', '8S 9C', '9S 7D']);
      Object.assign(game.contract!, contract, { multiplier });
      Object.assign(game, { points: [0, defenders], tricks: [6, 0], beloteSeat });
      for (const code of ['7S', 'AS', '8S', '9S']) playCard(game, IDS[game.turn], cards(code)[0]);
      return game.phase === 'PLAYING' ? 'goes on' : game.lastHand!.score;
    };
    for (const [multiplier, plain, capot] of [[1, 160, 500], [2, 320, 1000], [4, 640, 2000]] as const) {
      assert.deepEqual(trick(bid(CAPOT), 0, multiplier), [0, capot], 'one trick is enough against capot');
      assert.deepEqual(trick(bid(CAPOT), 0, multiplier, 0), [0, capot + 20]);
      assert.deepEqual(trick(bid(100), 57, multiplier), [0, plain], '68 counts as 70: only 90 are left');
      assert.deepEqual(trick(bid(100), 77, multiplier, 0), [0, plain + 20], 'with their belote the takers can lose 20 more');
      assert.deepEqual(trick(bid(100), 57, multiplier, 1), [0, plain + 20], 'the belote of the others does not help them');
    }
    assert.equal(trick(bid(100), 56), 'goes on', '67 counts as 60: exactly 100 are left');
    assert.equal(trick(bid(100), 76, 1, 0), 'goes on', '87 counts as 80: 80 and the belote are exactly 100');
  });

  it('announces belote then rebelote only for a player holding both', () => {
    const game = playing(['KH QH AS 7S 8S 9S JS QS', 'JH 9H 7C 8C 9C JC QC KC', 'AH 10H 7D 8D 9D JD QD KD', '7H 8H AC 10C AD 10D 10S KS']);
    assert.equal(game.beloteSeat, 0);
    playCard(game, 'n', cards('QH')[0]);
    assert.equal(projectForPlayer(game, 'e').players[0].belote, 1);
    playCard(game, 'e', cards('JH')[0]);
    playCard(game, 's', cards('10H')[0]);
    playCard(game, 'w', cards('7H')[0]);
    assert.deepEqual([game.tricks, game.points, game.turn], [[0, 1], [0, 33], 1]);
    playCard(game, 'e', cards('9H')[0]);
    playCard(game, 's', cards('AH')[0]);
    playCard(game, 'w', cards('8H')[0]);
    playCard(game, 'n', cards('KH')[0]);
    assert.equal(game.players[0].belote, 2);

    const split = playing(['KH 7H AS 7S 8S 9S JS QS', 'QH 9H 7C 8C 9C JC QC KC', 'AH 10H 7D 8D 9D JD QD KD', 'JH 8H AC 10C AD 10D 10S KS']);
    playCard(split, 'n', cards('KH')[0]);
    assert.equal(split.players[0].belote, 0, 'the king alone is nothing');
  });
});

describe('Whole games', () => {
  it('plays random games to the target without ever getting stuck or losing a point', () => {
    let early = 0;
    let seed = 42;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    for (let round = 0; round < 60; round += 1) {
      const target = round % 2 === 0 ? 1000 : 2000;
      const game = table(target);
      for (let step = 0; game.phase !== 'GAME_OVER'; step += 1) {
        assert.ok(step < 20_000, 'the game ends');
        const before: [number, number] = [...game.scores];
        const { revision } = game;
        if (game.phase === 'HAND_COMPLETE') {
          IDS.forEach((id) => continueGame(game, id));
        } else {
          playRandomly(game, random);
        }
        assert.ok(game.revision > revision);
        if (game.lastHand && ['HAND_COMPLETE', 'GAME_OVER'].includes(game.phase)) {
          const { points, tricks, beloteTeam, score } = game.lastHand;
          const hand = 160 + (beloteTeam === undefined ? 0 : 20);
          assert.equal(points[0] + points[1], hand);
          const { multiplier, points: bidPoints } = game.lastHand.contract;
          if (multiplier > 1) assert.deepEqual([...score].sort((a, b) => a - b), [0, (bidPoints === CAPOT ? CAPOT : 160) * multiplier + hand - 160]);
          if (game.lastHand.made && game.lastHand.contract.multiplier === 1 && Math.max(...tricks) < 8) {
            assert.equal(score[0] + score[1], hand, 'a made contract is worth 160, or 180 with the belote');
          }
          assert.deepEqual([game.tricksBySeat[0] + game.tricksBySeat[2], game.tricksBySeat[1] + game.tricksBySeat[3]], tricks);
          const left = game.players[0].hand.length;
          assert.equal(tricks[0] + tricks[1], 8 - left);
          if (left > 0) early += 1;
          assert.equal(left > 0 && game.lastHand.made, false, 'only a lost bid ends a hand early');
          assert.equal(game.history.at(-1), game.lastHand);
          for (const team of [0, 1]) assert.equal(game.history.reduce((sum, hand) => sum + hand.score[team], 0), game.scores[team]);
          if (!game.lastHand.made) assert.equal(Math.min(...score), 0, 'a failed contract scores for one team only');
          assert.deepEqual(game.scores, [before[0] + score[0], before[1] + score[1]]);
        }
        const held = game.players.reduce((sum, player) => sum + player.hand.length, 0);
        if (game.phase === 'PLAYING') {
          assert.equal(held + game.trick.length + 4 * (game.tricks[0] + game.tricks[1]), 32);
          const { seat, points } = game.contract!;
          const defenders = 1 - (seat % 2);
          if (points === CAPOT) assert.equal(game.tricks[defenders], 0, 'a lost capot is over');
          else assert.ok(rounded(game.points[defenders]) <= (game.beloteSeat !== undefined && game.beloteSeat % 2 === seat % 2 ? 180 : 160) - points, 'a lost bid is over');
        }
      }
      assert.ok(game.scores[game.winnerTeam!] >= target);
      assert.ok(game.scores[1 - game.winnerTeam!] <= game.scores[game.winnerTeam!]);
      assert.throws(() => playCard(game, 'n', cards('7H')[0]), /GAME_OVER/);
    }
    assert.ok(early > 50, `${early} hands ended early`);
  });

  it('shows a player only their own cards', () => {
    const game = table();
    say(game, bid(90), pass, pass, pass);
    const view = projectForPlayer(game, 'n');
    const shown = JSON.stringify(view);
    for (const other of [1, 2, 3]) {
      for (const card of game.players[other].hand) assert.equal(shown.includes(JSON.stringify(card)), false);
    }
    assert.equal(view.self.hand.length, 8);
    assert.deepEqual(view.players.map((player) => player.cardCount), [8, 8, 8, 8]);
    assert.deepEqual(projectForPlayer(game, 'e').self.legalCards, [], 'nothing to play out of turn');
    assert.equal('beloteSeat' in view, false, 'who holds the belote is not given away');
  });
});

describe('Bots, away and leaving players', () => {
  /** Lets every deadline pass, and returns the time it took. */
  const runOut = (game: GameState, until: () => boolean): number => {
    let now = 0;
    for (let step = 0; !until(); step += 1) {
      assert.ok(step < 5_000, 'it gets there');
      refreshDeadline(game, now);
      now = game.deadlineMs!;
      expireTurn(game, now);
    }
    return now;
  };

  it('marks an idle player away, lets a bot play for them, and gives them a full turn when they resume', () => {
    const game = table();
    game.players[0].hand = cards('7S 8S 7H 8H 7C 8C 7D 8D');
    refreshDeadline(game, 0);
    assert.equal(game.deadlineMs, 30_000);
    expireTurn(game, 29_999);
    assert.equal(game.turn, 0);
    expireTurn(game, 30_000);
    assert.equal(game.players[0].suspendedAt, 30_000);
    assert.deepEqual(game.bids, [{ seat: 0, kind: 'pass' }], 'nothing to bid with');
    say(game, bid(90), pass, pass);
    refreshDeadline(game, 40_000);
    assert.equal(game.deadlineMs, 40_000 + BOT_MOVE_MS);
    assert.equal(projectForPlayer(game, 'e').turnDeadlineMs, undefined, 'no countdown for a bot');
    assert.throws(() => placeBid(game, 'n', pass), /SUSPENDED/);
    resumeGame(game, 'n');
    refreshDeadline(game, 40_500);
    assert.equal(game.deadlineMs, 70_500);
    placeBid(game, 'n', pass);
    assert.equal(game.phase, 'PLAYING');
  });

  it('plays everyone\'s last card by itself, without marking them away', () => {
    const game = playing(['AS 7C', '7S 8C', '8S 9C', '9S JC']);
    Object.assign(game, { tricks: [4, 2], points: [60, 50] });
    for (const code of ['AS', '7S', '8S']) playCard(game, IDS[game.turn], cards(code)[0]);
    refreshDeadline(game, 0);
    assert.equal(game.deadlineMs, 30_000, 'two cards left is still a choice');
    playCard(game, 'w', cards('9S')[0]);
    let now = 0;
    for (const wait of [BOT_AFTER_TRICK_MS, LAST_CARD_MS, LAST_CARD_MS, LAST_CARD_MS]) {
      refreshDeadline(game, now);
      assert.equal(game.deadlineMs, now + wait);
      assert.equal(projectForPlayer(game, 'n').turnDeadlineMs, undefined, 'nobody is on the clock');
      now += wait;
      expireTurn(game, now);
    }
    assert.equal(game.phase, 'HAND_COMPLETE');
    assert.ok(game.players.every((player) => player.suspendedAt === undefined));
  });

  it('has no time limit for one person among bots, unless the platform made the match', () => {
    const start = (practiceMode: boolean, people: number) => {
      const game = createGame({ gameId: 'g', matchId: 1, practiceMode, players: IDS.map((id, seat) => ({ id, name: id, isBot: seat >= people })) });
      refreshDeadline(game, 1_000);
      return game;
    };
    const solo = start(true, 1);
    assert.deepEqual([solo.deadlineMs, solo.openEndedSince], [undefined, 1_000]);
    expireTurn(solo, Number.MAX_SAFE_INTEGER);
    assert.equal(solo.players[0].suspendedAt, undefined);
    placeBid(solo, 'n', pass);
    refreshDeadline(solo, 2_000);
    assert.deepEqual([solo.deadlineMs, solo.openEndedSince], [2_000 + BOT_MOVE_MS, undefined], 'bots keep their pace');
    assert.equal(start(true, 2).deadlineMs, 31_000);
    assert.equal(start(false, 1).deadlineMs, 31_000);

    const left = start(true, 2);
    assert.equal(left.turn, 0);
    leaveGame(left, 'e');
    refreshDeadline(left, 5_000);
    assert.equal(left.deadlineMs, undefined, 'also when the only other person leaves during your turn');
  });

  it('shows the last trick again only until the next one begins', () => {
    const game = playing(['AS 10S 7C', '7S 8C 9C', '8S 9D 7D', '9S JC QC']);
    for (const code of ['AS', '7S', '8S', '9S']) playCard(game, IDS[game.turn], cards(code)[0]);
    for (const id of IDS) assert.equal(projectForPlayer(game, id).lastTrick!.plays.length, 4);
    playCard(game, 'n', cards('10S')[0]);
    for (const id of IDS) assert.equal(projectForPlayer(game, id).lastTrick, undefined);
  });

  it('never waits for away players between hands, and plays on when all four are away', () => {
    const game = table();
    game.phase = 'HAND_COMPLETE';
    refreshDeadline(game, 0);
    continueGame(game, 'n');
    continueGame(game, 'e');
    expireTurn(game, 30_000);
    assert.equal(game.phase, 'BIDDING');
    assert.deepEqual(game.players.map((player) => player.suspendedAt), [undefined, undefined, 30_000, 30_000]);

    runOut(game, () => game.phase === 'GAME_OVER');
    assert.ok(game.players.every((player) => player.suspendedAt !== undefined));
    assert.ok(Math.max(...game.scores) >= 1000);
  });

  it('paces bots so a deal, a trick and a result can be seen', () => {
    const game = createGame({ gameId: 'g', matchId: 1, players: IDS.map((id) => ({ id, name: id, isBot: true })) });
    const waits = new Map<string, number>();
    let now = 0;
    while (game.phase !== 'GAME_OVER') {
      const kind = game.phase === 'PLAYING' && game.trick.length === 0 && game.lastTrick ? 'after trick'
        : game.misdeal ? 'misdeal' : game.bidPause ? 'after bid' : game.phase === 'BIDDING' && game.bids.length === 0 ? 'after deal' : game.phase === 'HAND_COMPLETE' ? 'next hand'
          : game.phase === 'PLAYING' && game.players[game.turn].hand.length === 1 ? 'last card' : 'move';
      refreshDeadline(game, now);
      waits.set(kind, game.deadlineMs! - now);
      now = game.deadlineMs!;
      expireTurn(game, now);
    }
    assert.deepEqual(Object.fromEntries(waits), {
      'after deal': BOT_AFTER_DEAL_MS, 'after bid': CONTRE_PAUSE_MS, move: BOT_MOVE_MS, 'last card': LAST_CARD_MS, 'after trick': BOT_AFTER_TRICK_MS, 'next hand': BOT_NEXT_HAND_MS,
    });
  });

  const observe = (game: GameState): Observation => ({ view: projectForPlayer(game, IDS[game.turn]), played: game.played });

  it('bids on strong trumps, raises a partner once, and contres what cannot be made', () => {
    const game = table();
    game.players[0].hand = cards('JH 9H AH 7H AS 10S 7C 8D');
    const opening = chooseBid(observe(game));
    assert.ok(opening.kind === 'bid' && opening.suit === 'hearts' && opening.points >= 110, JSON.stringify(opening));
    game.players[0].hand = cards('7H 8H QS KS 7C 8C 7D QD');
    assert.equal(chooseBid(observe(game)).kind, 'pass');

    say(game, bid(90), pass);
    game.players[2].hand = cards('JH 8H AS AC 7C 8C 7D QD');
    const raise = chooseBid(observe(game));
    assert.ok(raise.kind === 'bid' && raise.suit === 'hearts', JSON.stringify(raise));

    const against = table();
    say(against, bid(150));
    against.players[1].hand = cards('JH 9H AH 7H AS AC 7D QD');
    assert.equal(chooseBid(observe(against)).kind, 'contre');
  });

  it('draws trumps, feeds a partner who is winning, and wins cheaply', () => {
    const game = playing(['JH 9H AS 7C 8C 7D 8D 9D', '7H 8S 9S JS QC KC JD QD', '10S 7S 8H QH 9C JC 10D AD', 'KS QS KH AH 10H 10C AC KD']);
    assert.deepEqual(codes([chooseCard(observe(game))]), ['JH']);
    playCard(game, 'n', cards('AS')[0]);
    playCard(game, 'e', cards('8S')[0]);
    assert.equal(codes([chooseCard(observe(game))])[0], '7S', 'an opponent could still trump the ace');
    playCard(game, 's', cards('7S')[0]);
    assert.equal(codes([chooseCard(observe(game))])[0], 'QS', 'the cheapest card when the trick is lost');
    playCard(game, 'w', cards('QS')[0]);
    playCard(game, 'n', cards('7C')[0]);
    playCard(game, 'e', cards('QC')[0]);
    playCard(game, 's', cards('9C')[0]);
    assert.equal(codes([chooseCard(observe(game))])[0], '10C', 'the partner is winning: it gives the ten and keeps the ace');
  });

  it('plays well enough to beat random play with the same bids', () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const totals = [0, 0];
    for (let deal = 0; deal < 400; deal += 1) {
      const game = createGame({ gameId: 'g', matchId: 1, players: IDS.map((id) => ({ id, name: id })), random });
      placeBid(game, 'n', bid(90));
      game.bidPause = false;
      for (const id of ['e', 's', 'w']) placeBid(game, id, pass);
      while (game.phase === 'PLAYING') {
        const legal = legalCards(game, game.turn);
        const choice = game.turn % 2 === deal % 2 ? chooseCard(observe(game)) : legal[random(legal.length)];
        playCard(game, IDS[game.turn], choice);
      }
      totals[0] += game.lastHand!.points[deal % 2];
      totals[1] += game.lastHand!.points[1 - (deal % 2)];
    }
    assert.ok(totals[0] > totals[1] * 1.2, `${totals}`);
  });

  it('gives a leaver\'s seat to a bot, and the game goes on', () => {
    const game = table();
    leaveGame(game, 'n');
    const view = projectForPlayer(game, 'e');
    assert.deepEqual([view.phase, view.players[0].left, view.players[0].bot], ['BIDDING', true, true]);
    assert.throws(() => placeBid(game, 'n', pass), /NOT_A_PLAYER/);
    refreshDeadline(game, 0);
    expireTurn(game, game.deadlineMs!);
    assert.equal(game.turn, 1, 'the bot bid for them');
    assert.equal(game.players[0].suspendedAt, undefined);

    game.phase = 'HAND_COMPLETE';
    continueGame(game, 'e');
    continueGame(game, 's');
    leaveGame(game, 'w');
    assert.equal(game.handNumber, 2, 'nobody is left to wait for');
    for (const id of ['e', 's']) leaveGame(game, id);
    runOut(game, () => game.phase === 'GAME_OVER');
  });
});
