/**
 * Checks a player's claim to take every remaining trick, by searching every legal way the hand could go with the cards
 * everyone really holds.
 *
 * The claimer plays as well as possible and the opponents do all they can to take a trick. The partner stays out of it:
 * they take a trick from the claimer only if the rules leave them no other card, and then play on as well as possible.
 */
import { Card, cardsInOrder, Play, playable, power, Seat, Suit, SUITS, teamOf, winning } from './belote';

export interface ClaimedTrick {
  readonly plays: readonly Play[];
  readonly winner: Seat;
}

export interface ClaimCheck {
  readonly good: boolean;
  /** If it fails: how the opponents beat it, up to and including the trick they take. */
  readonly counter: readonly ClaimedTrick[];
}

export function checkClaim(hands: readonly (readonly Card[])[], claimer: Seat, trump: Suit): ClaimCheck {
  const order = new Map<string, number>();
  for (const suit of [...SUITS.filter((each) => each !== trump), trump]) for (const card of cardsInOrder(suit, trump)) order.set(card.suit + card.rank, order.size);
  const id = (card: Card) => order.get(card.suit + card.rank)!;
  const known = new Map<string, boolean>();

  const keyOf = (all: readonly (readonly Card[])[], leader: Seat) =>
    `${leader}${all.map((hand) => hand.reduce((mask, card) => mask + 2 ** id(card), 0)).join()}`;

  /** Of cards with nothing left in play between them, only one needs trying. */
  const distinct = (cards: readonly Card[], all: readonly (readonly Card[])[], trick: readonly Play[]): Card[] => {
    const others = new Set([...all.flat(), ...trick.map((play) => play.card)].map(id));
    for (const card of cards) others.delete(id(card));
    // Strongest first, trumps before the rest.
    const sorted = [...cards].sort((a, b) => id(b) - id(a));
    return sorted.filter((card, index) => {
      const above = sorted[index - 1];
      if (!above || above.suit !== card.suit) return true;
      for (let between = id(card) + 1; between < id(above); between += 1) if (others.has(between)) return true;
      return false;
    });
  };

  const options = (all: readonly (readonly Card[])[], trick: readonly Play[], seat: Seat): Card[] => {
    const cards = distinct(playable(all[seat], trick, seat, trump), all, trick);
    if (trick.length === 0 || teamOf(seat) !== teamOf(claimer) || seat === claimer || trick[0].seat !== claimer) return cards;
    const led = trick[0].card.suit;
    const best = power(winning(trick, trump).card, led, trump);
    const staysOut = cards.filter((card) => power(card, led, trump) < best);
    return staysOut.length > 0 ? staysOut : cards;
  };

  /** The plain case: nobody can beat any of the claimer's cards, so the order doesn't matter either. */
  const unbeatable = (all: readonly (readonly Card[])[]): boolean => {
    const others = all.flatMap((hand, seat) => (seat === claimer ? [] : hand));
    const trumpsOut = others.some((card) => card.suit === trump);
    return all[claimer].every((card) =>
      (card.suit === trump || !trumpsOut) && !others.some((other) => other.suit === card.suit && id(other) > id(card)));
  };

  /** Whether the claimer's side takes everything from here. */
  const holds = (all: readonly (readonly Card[])[], trick: readonly Play[], seat: Seat): boolean => {
    if (trick.length === 4) {
      const winner = winning(trick, trump).seat;
      return teamOf(winner) === teamOf(claimer) && holds(all, [], winner);
    }
    if (trick.length > 0) return decisive(all, trick, seat).holds;
    if (all[claimer].length === 0 || (seat === claimer && unbeatable(all))) return true;
    const key = keyOf(all, seat);
    let answer = known.get(key);
    if (answer === undefined) {
      answer = decisive(all, trick, seat).holds;
      known.set(key, answer);
    }
    return answer;
  };

  /** The card that settles it: one that keeps the claim alive for the claimer's side, one that breaks it for the others. */
  const decisive = (all: readonly (readonly Card[])[], trick: readonly Play[], seat: Seat): { holds: boolean; card: Card } => {
    const ours = teamOf(seat) === teamOf(claimer);
    const cards = options(all, trick, seat);
    for (const card of cards) {
      const left = all.map((hand, index) => (index === seat ? hand.filter((held) => held !== card) : hand));
      if (holds(left, [...trick, { seat, card }], ((seat + 1) % 4) as Seat) === ours) return { holds: ours, card };
    }
    // Nothing helps: the claimer's side tries its strongest card, the others throw their weakest.
    return { holds: !ours, card: ours ? cards[0] : cards[cards.length - 1] };
  };

  if (holds(hands, [], claimer)) return { good: true, counter: [] };

  const counter: ClaimedTrick[] = [];
  let all = hands;
  let leader = claimer;
  for (;;) {
    const plays: Play[] = [];
    for (let step = 0; step < 4; step += 1) {
      const seat = ((leader + step) % 4) as Seat;
      const { card } = decisive(all, plays, seat);
      plays.push({ seat, card });
      all = all.map((hand, index) => (index === seat ? hand.filter((held) => held !== card) : hand));
    }
    leader = winning(plays, trump).seat;
    counter.push({ plays, winner: leader });
    if (teamOf(leader) !== teamOf(claimer)) return { good: false, counter };
  }
}
