/**
 * Plays for a bot's seat, or for a player who is away. It is given only what that player could know: their own view of
 * the table and the cards everyone has seen played this hand.
 */
import { BidInput, Card, cardPoints, cardsInOrder, GameView, holdsBelote, MAX_BID, MAX_PLAIN_BID, power, Seat, Suit, SUITS, teamOf, winning } from './belote';

export interface Observation {
  readonly view: GameView;
  /** Every card played earlier this hand, oldest first, with the current trick. */
  readonly played: readonly Card[];
}

const same = (a: Card, b: Card): boolean => a.suit === b.suit && a.rank === b.rank;
const has = (cards: readonly Card[], rank: Card['rank'], suit: Suit): boolean => cards.some((card) => same(card, { rank, suit }));

/** Roughly the points this hand and an average partner take with `trump`; 0 when the trumps are too weak to lead. */
export function estimate(hand: readonly Card[], trump: Suit): number {
  const trumps = hand.filter((card) => card.suit === trump);
  const jack = has(hand, 'J', trump);
  const nine = has(hand, '9', trump);
  if (trumps.length < 3 || !(jack || (nine && trumps.length >= 4))) return 0;
  let points = 25 + trumps.reduce((sum, card) => sum + cardPoints(card, trump), 0) + (trumps.length - 3) * 14;
  if (jack && nine) points += 10;
  if (holdsBelote(hand, trump)) points += 20;
  for (const suit of SUITS.filter((each) => each !== trump)) {
    const length = hand.filter((card) => card.suit === suit).length;
    if (has(hand, 'A', suit)) points += has(hand, '10', suit) ? 27 : 16;
    // A short suit is soon trumped.
    if (length === 0) points += 10;
    else if (length === 1 && !has(hand, 'A', suit)) points += 4;
  }
  return points;
}

export function chooseBid({ view }: Observation): BidInput {
  const legal = view.self.legalBids!;
  const { hand, playerId } = view.self;
  const seat = view.players.findIndex((player) => player.id === playerId) as Seat;
  const { contract } = view;
  const pass: BidInput = { kind: 'pass' };
  /** Rounded down to a bid this hand may make. */
  const bidFor = (points: number, suit: Suit) =>
    Math.min(holdsBelote(hand, suit) ? MAX_BID : MAX_PLAIN_BID, Math.floor(points / 10) * 10);

  if (contract && teamOf(contract.seat) !== teamOf(seat) && legal.contre) {
    // Sure tricks against them: their best trumps in our hand, and outside aces.
    const trumps = hand.filter((card) => card.suit === contract.suit);
    const jack = has(trumps, 'J', contract.suit);
    const stoppers = (jack ? 2 : 0) + (has(trumps, '9', contract.suit) && trumps.length >= 2 ? 1 : 0) + (trumps.length >= 4 ? 1 : 0);
    const aces = hand.filter((card) => card.rank === 'A' && card.suit !== contract.suit).length;
    if (stoppers >= 2 && stoppers + aces + (contract.points - 90) / 30 >= 5) return { kind: 'contre' };
  }
  if (legal.minPoints === undefined || legal.minPoints > MAX_BID) return pass;

  if (contract && teamOf(contract.seat) === teamOf(seat)) {
    // The partner already counted on average help; raise once for more than that.
    if (view.bids.some((bid) => bid.seat === seat && bid.kind === 'bid')) return pass;
    const help = (has(hand, 'J', contract.suit) ? 20 : 0) + (has(hand, '9', contract.suit) ? 14 : 0)
      + 12 * hand.filter((card) => card.rank === 'A' && card.suit !== contract.suit).length - 18;
    const raised = bidFor(contract.points + help, contract.suit);
    return raised >= legal.minPoints ? { kind: 'bid', points: raised, suit: contract.suit } : pass;
  }

  const best = SUITS.map((suit) => ({ suit, points: estimate(hand, suit) })).reduce((a, b) => (b.points > a.points ? b : a));
  const points = bidFor(best.points, best.suit);
  return points >= legal.minPoints ? { kind: 'bid', points, suit: best.suit } : pass;
}

export function chooseCard({ view, played }: Observation): Card {
  const { hand, legalCards, playerId } = view.self;
  if (legalCards.length === 1) return legalCards[0];
  const seat = view.players.findIndex((player) => player.id === playerId) as Seat;
  const { trick } = view;
  const trump = view.contract!.suit;
  const takers = teamOf(view.contract!.seat) === teamOf(seat);
  const points = (card: Card) => cardPoints(card, trump);
  const unseen = SUITS.flatMap((suit) => cardsInOrder(suit, trump))
    .filter((card) => !played.some((each) => same(each, card)) && !hand.some((each) => same(each, card)));
  const trumpsOut = unseen.filter((card) => card.suit === trump).length;
  /** No card still to come can beat it, short of a trump on a plain card. */
  const isMaster = (card: Card) =>
    !unseen.some((other) => other.suit === card.suit && power(other, card.suit, trump) > power(card, card.suit, trump));
  const isSafe = (card: Card) => isMaster(card) && (card.suit === trump || trumpsOut === 0);
  const pick = (cards: readonly Card[], cost: (card: Card) => number) =>
    cards.reduce((least, card) => (cost(card) < cost(least) ? card : least));
  /** What it costs to part with a card: its points, and keeping trumps and winners for later. */
  const worth = (card: Card) =>
    points(card) * 2 + (card.suit === trump ? 25 : 0) + (isMaster(card) ? 8 : 0) + power(card, card.suit, trump) / 100;

  if (trick.length === 0) {
    const masters = legalCards.filter(isMaster);
    const masterTrump = masters.find((card) => card.suit === trump);
    // The takers draw trumps first, so that their winners are safe.
    if (takers && masterTrump && trumpsOut > 0) return masterTrump;
    const winners = masters.filter((card) => card.suit !== trump);
    if (winners.length > 0) return pick(winners, (card) => -points(card));
    if (takers && trumpsOut === 0 && masterTrump) return masterTrump;
    return pick(legalCards, worth);
  }

  const led = trick[0].card.suit;
  const best = winning(trick, trump);
  const beats = (card: Card) => power(card, led, trump) > power(best.card, led, trump);
  const last = trick.length === 3;
  if (teamOf(best.seat) === teamOf(seat)) {
    // Feed the partner's trick if nobody can take it away, but not with trumps or a sure winner.
    if (last || isSafe(best.card)) {
      const gifts = legalCards.filter((card) => card.suit !== trump && !(isMaster(card) && points(card) === 11));
      if (gifts.length > 0) return pick(gifts, (card) => -points(card));
    }
    return pick(legalCards, worth);
  }
  const winners = legalCards.filter(beats);
  if (winners.length === 0) return pick(legalCards, worth);
  const plain = winners.filter((card) => card.suit !== trump);
  if (last) return plain.length > 0 ? pick(plain, (card) => -points(card)) : pick(winners, worth);
  const sure = winners.filter(isMaster);
  if (led !== trump && plain.length === 0) return pick(winners, worth);
  return sure.length > 0 ? pick(sure, worth) : pick(legalCards, worth);
}

