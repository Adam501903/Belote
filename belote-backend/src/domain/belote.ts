import { randomInt } from 'node:crypto';
import { chooseBid, chooseCard } from './bot';
import { checkClaim, ClaimedTrick } from './claim';

export type Suit = 'clubs' | 'diamonds' | 'hearts' | 'spades';
export type Rank = '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';
export type Phase = 'ROLLING' | 'BIDDING' | 'PLAYING' | 'HAND_COMPLETE' | 'GAME_OVER';
export type Seat = 0 | 1 | 2 | 3;
/** Seats 0 and 2 against seats 1 and 3. */
export type Team = 0 | 1;

export interface Card {
  readonly suit: Suit;
  readonly rank: Rank;
}

export type BidInput =
  | { kind: 'pass' | 'contre' | 'surcontre' }
  | { kind: 'bid'; points: number; suit: Suit };

export type Bid = BidInput & { readonly seat: Seat };

export interface Contract {
  readonly seat: Seat;
  readonly points: number;
  readonly suit: Suit;
  /** 2 once contred, 4 once surcontred. */
  multiplier: 1 | 2 | 4;
}

export interface Play {
  readonly seat: Seat;
  readonly card: Card;
}

export interface HandResult {
  readonly contract: Contract;
  readonly made: boolean;
  /** Card points per team as collected, with the last trick's 10 and before any rounding. */
  readonly cards: readonly [number, number];
  /** Card points per team as counted for the score: 160 together, or 180 with the belote. */
  readonly points: readonly [number, number];
  readonly tricks: readonly [number, number];
  /** The team that held king and queen of trumps, if one player had both. */
  readonly beloteTeam?: Team;
  /** What each team adds to its score. */
  readonly score: readonly [number, number];
}

export interface Misdeal {
  readonly seat: Seat;
  readonly suit: Suit;
  readonly cards: readonly Card[];
}

/** A player who put all their cards down at once, saying every remaining trick was theirs. */
export interface Claim {
  readonly seat: Seat;
  readonly good: boolean;
  readonly cards: readonly Card[];
  /** If it failed, how the opponents beat it: the tricks up to the one they take. */
  readonly counter: readonly ClaimedTrick[];
}

/** Before the first deal everyone rolls a die. The highest deals; those tied for it roll again. */
export interface OpeningRoll {
  readonly round: number;
  /** Who rolls in this round. */
  readonly seats: readonly Seat[];
  /** Every roll so far, of all rounds. */
  readonly rolls: readonly { readonly seat: Seat; readonly value: number; readonly round: number }[];
  /** When the dice are rolled for whoever has not. */
  readonly endsAtMs: number;
}

export interface Player {
  readonly id: string;
  readonly name: string;
  readonly bot: boolean;
  hand: Card[];
  /** Trump king and queen played so far by a player who was dealt both: 1 = "belote", 2 = "rebelote". */
  belote: 0 | 1 | 2;
  ready: boolean;
  /** Epoch ms when they went idle. A bot plays for them until they resume. */
  suspendedAt?: number;
  /** Gone for good; a bot has the seat. */
  left?: boolean;
}

export interface GameState {
  readonly gameId: string;
  readonly matchId: number;
  readonly practiceMode: boolean;
  readonly targetScore: TargetScore;
  readonly turnTimeoutMs: number;
  readonly players: readonly [Player, Player, Player, Player];
  readonly createdAt: number;
  phase: Phase;
  openingRoll?: OpeningRoll;
  revision: number;
  /** Revision at which the current turn began. Only that player can act, so anything they saw since is current. */
  turnSince: number;
  handNumber: number;
  dealer: Seat;
  turn: Seat;
  bids: Bid[];
  /** Someone was dealt seven or more cards of one suit: the hand is shown, cancelled and dealt again. */
  misdeal?: Misdeal;
  contract?: Contract;
  /** Revision of the standing bid, so a contre cannot land on a later one. */
  contractSince?: number;
  /** A bid was just made: for a moment the opponents may contre it, and the next player waits. */
  bidPause?: boolean;
  beloteSeat?: Seat;
  trick: Play[];
  /** All cards played this hand, which everyone has seen. */
  played: Card[];
  lastTrick?: { readonly plays: readonly Play[]; readonly winner: Seat };
  tricks: [number, number];
  /** Who won them, by seat. */
  tricksBySeat: [number, number, number, number];
  points: [number, number];
  scores: [number, number];
  /** Set once a claim ended the hand, until the next deal. */
  claim?: Claim;
  lastHand?: HandResult;
  /** Every finished hand, for the score sheet. */
  history: HandResult[];
  winnerTeam?: Team;
  endedAt?: number;
  deadlineMs?: number;
  deadlineKey?: string;
  /** Since when the table waits for a solo player, who has no deadline. */
  openEndedSince?: number;
}

export interface LegalBids {
  /** It is this player's turn to bid or pass. Without it they may only contre. */
  readonly turn: boolean;
  readonly minPoints?: number;
  /** Suits in which this player holds king and queen, and so may bid 170 and 180. */
  readonly beloteSuits?: readonly Suit[];
  readonly contre: boolean;
  readonly surcontre: boolean;
}

export interface GameView {
  readonly protocolVersion: 1;
  readonly gameId: string;
  readonly matchId: number;
  readonly practiceMode: boolean;
  readonly targetScore: TargetScore;
  readonly revision: number;
  readonly phase: Phase;
  readonly openingRoll?: OpeningRoll;
  readonly serverTimeMs: number;
  readonly turnDeadlineMs?: number;
  readonly handNumber: number;
  readonly dealerId: string;
  readonly currentPlayerId?: string;
  /** In seat order, which is also play order. */
  readonly players: readonly {
    readonly id: string;
    readonly name: string;
    readonly team: Team;
    readonly cardCount: number;
    readonly belote: 0 | 1 | 2;
    readonly ready: boolean;
    readonly bot?: true;
    readonly suspended?: true;
    readonly left?: true;
  }[];
  readonly bids: readonly Bid[];
  readonly contract?: Contract;
  readonly bidPause?: true;
  readonly misdeal?: Misdeal;
  readonly trick: readonly Play[];
  readonly lastTrick?: { readonly plays: readonly Play[]; readonly winner: Seat };
  readonly tricks: readonly [number, number];
  readonly tricksBySeat: readonly [number, number, number, number];
  /** Card points collected so far this hand. */
  readonly points: readonly [number, number];
  readonly scores: readonly [number, number];
  readonly claim?: Claim;
  readonly lastHand?: HandResult;
  readonly history: readonly HandResult[];
  readonly winnerTeam?: Team;
  readonly self: {
    readonly playerId: string;
    readonly hand: readonly Card[];
    readonly legalCards: readonly Card[];
    readonly legalBids?: LegalBids;
    readonly canClaim: boolean;
  };
}

export type RandomInt = (maxExclusive: number) => number;

export const TARGET_SCORES = [1000, 2000] as const;
export type TargetScore = (typeof TARGET_SCORES)[number];
export const MIN_BID = 90;
/** The most that can be bid without the belote, as a hand holds 162 card points. */
export const MAX_PLAIN_BID = 160;
/** Above that, the bidder must hold king and queen of the suit. */
export const MAX_BID = 180;
/** Bidding all eight tricks. Sent and scored as 500 points. */
export const CAPOT = 500;
/** All eight tricks without having bid them. */
const SURPRISE_CAPOT = 250;
/** What the cards of a hand add up to on the score sheet. */
const HAND_TOTAL = 160;
const FAILED = 160;
const BELOTE = 20;
const LAST_TRICK = 10;

export const DEFAULT_TURN_TIMEOUT_MS = 30_000;
/** Extra time on a new game's first deadline, so players can load the table before they can be timed out. */
export const FIRST_CONNECT_GRACE_MS = 30_000;
/** The pace of bots, which also play for anyone away. Clients need longer to show a trick, a deal or a result. */
export const BOT_MOVE_MS = 1_000;
export const BOT_AFTER_TRICK_MS = 3_200;
export const BOT_AFTER_DEAL_MS = 4_500;
export const BOT_NEXT_HAND_MS = 6_000;
/** How long each round of the opening roll waits for its players. */
export const ROLL_MS = 15_000;
/** Time to see a tie, and then who deals. */
export const ROLL_TIE_MS = 2_500;
export const ROLL_RESULT_MS = 5_000;
/** This many cards of one suit in a hand cancel the deal. */
const MISDEAL_CARDS = 7;
/** Time to deal, and then to see why the hand is cancelled. */
export const MISDEAL_MS = BOT_AFTER_DEAL_MS + 4_000;
/** How long the next player waits after a bid, so that anyone can contre it. */
export const CONTRE_PAUSE_MS = 2_500;
/** A last card plays itself, as there is nothing to choose. */
export const LAST_CARD_MS = 600;

export const SUITS: readonly Suit[] = ['spades', 'hearts', 'clubs', 'diamonds'];
/** Weakest to strongest. */
const PLAIN: readonly Rank[] = ['7', '8', '9', 'J', 'Q', 'K', '10', 'A'];
const TRUMP: readonly Rank[] = ['7', '8', 'Q', 'K', '10', 'A', '9', 'J'];
const PLAIN_POINTS: Record<Rank, number> = { 7: 0, 8: 0, 9: 0, J: 2, Q: 3, K: 4, 10: 10, A: 11 };
const TRUMP_POINTS: Record<Rank, number> = { ...PLAIN_POINTS, 9: 14, J: 20 };

export const teamOf = (seat: Seat): Team => (seat % 2) as Team;
const other = (team: Team): Team => (1 - team) as Team;
const after = (seat: Seat, steps = 1): Seat => ((seat + steps) % 4) as Seat;
const same = (a: Card, b: Card): boolean => a.suit === b.suit && a.rank === b.rank;

export function cardPoints(card: Card, trump: Suit): number {
  return (card.suit === trump ? TRUMP_POINTS : PLAIN_POINTS)[card.rank];
}

/** A suit's cards from weakest to strongest. */
export const cardsInOrder = (suit: Suit, trump: Suit): Card[] =>
  (suit === trump ? TRUMP : PLAIN).map((rank) => ({ suit, rank }));

/** Strength within a trick: any trump beats the led suit, and a card of another suit never wins. */
export function power(card: Card, led: Suit, trump: Suit): number {
  if (card.suit === trump) return 100 + TRUMP.indexOf(card.rank);
  return card.suit === led ? PLAIN.indexOf(card.rank) : -1;
}

export function winning(trick: readonly Play[], trump: Suit): Play {
  const led = trick[0].card.suit;
  return trick.reduce((best, play) => (power(play.card, led, trump) > power(best.card, led, trump) ? play : best));
}

export function createShuffledDeck(random: RandomInt = (max) => randomInt(max)): Card[] {
  const cards = SUITS.flatMap((suit) => PLAIN.map((rank) => ({ suit, rank })));
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swap = random(index + 1);
    [cards[index], cards[swap]] = [cards[swap], cards[index]];
  }
  return cards;
}

export function createGame(input: {
  gameId: string;
  matchId: number;
  players: readonly { id: string; name: string; isBot?: boolean }[];
  targetScore?: TargetScore;
  practiceMode?: boolean;
  turnTimeoutMs?: number;
  /** Without it the last player deals first. */
  rollForDealer?: boolean;
  now?: number;
  random?: RandomInt;
}): GameState {
  if (!Number.isInteger(input.matchId) || input.matchId < 1) throw new Error('INVALID_MATCH_ID');
  if (input.players.length !== 4) throw new Error('INVALID_PLAYER_COUNT');
  if (new Set(input.players.map((player) => player.id)).size !== 4) throw new Error('INVALID_ROSTER');
  const players = input.players.map(({ id, name, isBot }): Player => ({ id, name, bot: isBot ?? false, hand: [], belote: 0, ready: false }));
  const state: GameState = {
    gameId: input.gameId,
    matchId: input.matchId,
    practiceMode: input.practiceMode ?? false,
    targetScore: input.targetScore ?? 1000,
    turnTimeoutMs: input.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
    players: players as [Player, Player, Player, Player],
    createdAt: input.now ?? Date.now(),
    phase: 'BIDDING',
    revision: 0,
    turnSince: 0,
    handNumber: 0,
    // dealHand moves the deal on by one, so the last player deals first and the first player speaks first.
    dealer: 2,
    turn: 0,
    bids: [],
    trick: [],
    played: [],
    tricks: [0, 0],
    tricksBySeat: [0, 0, 0, 0],
    points: [0, 0],
    scores: [0, 0],
    history: [],
  };
  if (input.rollForDealer) startRoll(state, 1, [0, 1, 2, 3], [], state.createdAt);
  else dealHand(state, input.random);
  state.turnSince = state.revision;
  return state;
}

function startRoll(state: GameState, round: number, seats: readonly Seat[], rolls: OpeningRoll['rolls'], now: number): void {
  state.phase = 'ROLLING';
  state.openingRoll = { round, seats, rolls, endsAtMs: now + ROLL_MS };
  state.turnSince = state.revision + 1;
}

const yetToRoll = ({ seats, rolls, round }: OpeningRoll): Seat[] =>
  seats.filter((seat) => !rolls.some((roll) => roll.seat === seat && roll.round === round));

/** Whoever rolled highest in this round: more than one is a tie. */
function highestRollers({ rolls, round }: OpeningRoll): Seat[] {
  const latest = rolls.filter((roll) => roll.round === round);
  const best = Math.max(...latest.map((roll) => roll.value));
  return latest.filter((roll) => roll.value === best).map((roll) => roll.seat);
}

export function rollDice(state: GameState, playerId: string, random?: RandomInt): void {
  const seat = actingSeat(state, playerId, 'ROLLING', false);
  if (!yetToRoll(state.openingRoll!).includes(seat)) throw new Error('CANNOT_ROLL');
  rollFrom(state, seat, random);
  state.revision += 1;
}

function rollFrom(state: GameState, seat: Seat, random: RandomInt = (max) => randomInt(max)): void {
  const roll = state.openingRoll!;
  state.openingRoll = { ...roll, rolls: [...roll.rolls, { seat, value: random(6) + 1, round: roll.round }] };
}

/** The wait is over: bots roll one by one, and time running out rolls for everyone else. Then a tie is rolled again, or the first hand is dealt. */
function advanceRoll(state: GameState, now: number): void {
  const roll = state.openingRoll!;
  const waiting = yetToRoll(roll);
  if (waiting.length > 0) {
    const bot = waiting.find((seat) => isAutomatic(state.players[seat]));
    for (const seat of now >= roll.endsAtMs || bot === undefined ? waiting : [bot]) rollFrom(state, seat);
  } else {
    const highest = highestRollers(roll);
    if (highest.length > 1) startRoll(state, roll.round + 1, highest, roll.rolls, now);
    else dealFirstHand(state, highest[0]);
  }
  state.revision += 1;
}

export function dealFirstHand(state: GameState, dealer: Seat): void {
  delete state.openingRoll;
  // dealHand moves the deal on by one.
  state.dealer = after(dealer, 3);
  dealHand(state);
}

function setTurn(state: GameState, seat: Seat): void {
  state.turn = seat;
  // The caller bumps the revision once its whole transition is done.
  state.turnSince = state.revision + 1;
}

function dealHand(state: GameState, random?: RandomInt): void {
  const deck = createShuffledDeck(random);
  state.handNumber += 1;
  state.dealer = after(state.dealer);
  state.phase = 'BIDDING';
  state.bids = [];
  state.trick = [];
  state.played = [];
  state.tricks = [0, 0];
  state.tricksBySeat = [0, 0, 0, 0];
  state.points = [0, 0];
  delete state.misdeal;
  delete state.contract;
  delete state.contractSince;
  delete state.bidPause;
  delete state.beloteSeat;
  delete state.lastTrick;
  delete state.claim;
  for (const player of state.players) {
    player.hand = [];
    player.belote = 0;
    player.ready = false;
  }
  for (const packet of [3, 2, 3]) {
    for (let step = 1; step <= 4; step += 1) state.players[after(state.dealer, step)].hand.push(...deck.splice(0, packet));
  }
  setTurn(state, after(state.dealer));
  state.misdeal = findMisdeal(state);
}

function findMisdeal(state: GameState): Misdeal | undefined {
  for (const [seat, { hand }] of state.players.entries()) {
    for (const suit of SUITS) {
      if (hand.filter((card) => card.suit === suit).length >= MISDEAL_CARDS) return { seat: seat as Seat, suit, cards: hand };
    }
  }
  return undefined;
}

function seatOf(state: GameState, playerId: string): Seat {
  const seat = state.players.findIndex((player) => player.id === playerId);
  if (seat < 0) throw new Error('NOT_A_PLAYER');
  return seat as Seat;
}

/** The seat of a player about to make their own move. */
function actingSeat(state: GameState, playerId: string, phase: Phase, onTurn = phase !== 'HAND_COMPLETE'): Seat {
  const seat = seatOf(state, playerId);
  if (state.phase === 'GAME_OVER') throw new Error('GAME_OVER');
  if (state.phase !== phase || state.misdeal) throw new Error('WRONG_PHASE');
  if (state.players[seat].left) throw new Error('NOT_A_PLAYER');
  if (state.players[seat].suspendedAt !== undefined) throw new Error('SUSPENDED');
  if (onTurn && state.turn !== seat) throw new Error('NOT_YOUR_TURN');
  return seat;
}

/** Whether a hand has king and queen of a suit. */
export const holdsBelote = (hand: readonly Card[], suit: Suit): boolean =>
  (['K', 'Q'] as const).every((rank) => hand.some((card) => same(card, { suit, rank })));

export function legalBids(state: GameState, seat: Seat): LegalBids | undefined {
  if (state.phase !== 'BIDDING' || state.misdeal) return undefined;
  const contract = state.contract;
  if (state.turn !== seat || state.bidPause) return canContre(state, seat) ? { turn: false, contre: true, surcontre: false } : undefined;
  const beloteSuits = SUITS.filter((suit) => holdsBelote(state.players[seat].hand, suit));
  if (!contract) return { turn: true, minPoints: MIN_BID, beloteSuits, contre: false, surcontre: false };
  const ours = teamOf(contract.seat) === teamOf(seat);
  if (contract.multiplier > 1) return { turn: true, contre: false, surcontre: ours && contract.multiplier === 2 };
  const minPoints = contract.points >= CAPOT ? undefined : contract.points >= MAX_BID ? CAPOT : contract.points + 10;
  return { turn: true, ...(minPoints ? { minPoints, beloteSuits } : {}), contre: !ours, surcontre: false };
}

/** Any opponent may contre the standing bid, whoever's turn it is, until they pass on it. */
const canContre = (state: GameState, seat: Seat): boolean =>
  state.phase === 'BIDDING' && state.contract?.multiplier === 1 && teamOf(state.contract.seat) !== teamOf(seat)
  && !state.bids.slice(state.bids.findLastIndex((made) => made.kind === 'bid')).some((made) => made.seat === seat);

export function placeBid(state: GameState, playerId: string, bid: BidInput): void {
  if (bid.kind === 'contre') {
    const seat = actingSeat(state, playerId, 'BIDDING', false);
    if (!canContre(state, seat)) throw new Error('ILLEGAL_BID');
    bidFrom(state, seat, bid);
    return;
  }
  const seat = actingSeat(state, playerId, 'BIDDING');
  if (state.bidPause) throw new Error('BID_PAUSE');
  bidFrom(state, seat, bid);
}

function bidFrom(state: GameState, seat: Seat, bid: BidInput): void {
  const legal = legalBids(state, seat)!;
  if (bid.kind === 'bid') {
    const known = bid.points === CAPOT || (Number.isInteger(bid.points) && bid.points % 10 === 0 && bid.points <= MAX_BID);
    if (!known || !SUITS.includes(bid.suit) || legal.minPoints === undefined || bid.points < legal.minPoints) {
      throw new Error('ILLEGAL_BID');
    }
    if (bid.points > MAX_PLAIN_BID && bid.points <= MAX_BID && !legal.beloteSuits!.includes(bid.suit)) {
      throw new Error('BID_NEEDS_BELOTE');
    }
    state.contract = { seat, points: bid.points, suit: bid.suit, multiplier: 1 };
    state.contractSince = state.revision + 1;
  } else if (bid.kind !== 'pass' && !legal[bid.kind]) {
    throw new Error('ILLEGAL_BID');
  }
  state.bids.push(bid.kind === 'bid' ? { seat, kind: 'bid', points: bid.points, suit: bid.suit } : { seat, kind: bid.kind });

  state.bidPause = bid.kind === 'bid';
  const contract = state.contract;
  const passes = state.bids.length - 1 - state.bids.findLastIndex((made) => made.kind !== 'pass');
  if (!contract) {
    // Everyone passed: the next dealer deals again.
    if (passes === 4) dealHand(state);
    else setTurn(state, after(seat));
  } else if (bid.kind === 'surcontre') {
    contract.multiplier = 4;
    startPlay(state);
  } else if (bid.kind === 'contre') {
    contract.multiplier = 2;
    setTurn(state, after(seat));
  } else if (contract.multiplier === 2) {
    // Only the two partners who took may answer a contre.
    if (passes === 2) startPlay(state);
    else setTurn(state, after(seat, 2));
  } else if (passes === 3) {
    startPlay(state);
  } else {
    setTurn(state, after(seat));
  }
  state.revision += 1;
}

function startPlay(state: GameState): void {
  const trump = state.contract!.suit;
  state.phase = 'PLAYING';
  const holder = state.players.findIndex((player) => holdsBelote(player.hand, trump));
  if (holder >= 0) state.beloteSeat = holder as Seat;
  setTurn(state, after(state.dealer));
}

/**
 * Follow suit; on trumps, play higher if you can. Unable to follow, you must trump unless your partner is winning:
 * over a trump already played if you can, and under it if you can't (the imposed undercut).
 */
export function legalCards(state: GameState, seat: Seat): Card[] {
  if (state.phase !== 'PLAYING' || state.turn !== seat) return [];
  return playable(state.players[seat].hand, state.trick, seat, state.contract!.suit);
}

export function playable(hand: readonly Card[], trick: readonly Play[], seat: Seat, trump: Suit): Card[] {
  if (trick.length === 0) return [...hand];
  const led = trick[0].card.suit;
  const best = winning(trick, trump);
  const trumps = hand.filter((card) => card.suit === trump);
  const higher = trumps.filter((card) => power(card, led, trump) > power(best.card, led, trump));
  const mustTrump = higher.length > 0 ? higher : trumps;
  const following = hand.filter((card) => card.suit === led);
  if (following.length > 0) return led === trump ? mustTrump : following;
  if (trumps.length === 0 || teamOf(best.seat) === teamOf(seat)) return [...hand];
  return mustTrump;
}

export function playCard(state: GameState, playerId: string, card: Card, now = Date.now()): void {
  playFrom(state, actingSeat(state, playerId, 'PLAYING'), card, now);
}

function playFrom(state: GameState, seat: Seat, card: Card, now: number): void {
  if (!legalCards(state, seat).some((legal) => same(legal, card))) throw new Error('ILLEGAL_CARD');
  const trump = state.contract!.suit;
  const player = state.players[seat];
  player.hand = player.hand.filter((held) => !same(held, card));
  if (seat === state.beloteSeat && card.suit === trump && (card.rank === 'K' || card.rank === 'Q')) {
    player.belote = player.belote === 0 ? 1 : 2;
  }
  const down: Card = { suit: card.suit, rank: card.rank };
  state.trick.push({ seat, card: down });
  state.played.push(down);
  if (state.trick.length < 4) {
    setTurn(state, after(seat));
  } else {
    const winner = winning(state.trick, trump).seat;
    state.points[teamOf(winner)] += state.trick.reduce((sum, play) => sum + cardPoints(play.card, trump), 0);
    state.tricks[teamOf(winner)] += 1;
    state.tricksBySeat[winner] += 1;
    state.lastTrick = { plays: state.trick, winner };
    state.trick = [];
    if (state.players.every((each) => each.hand.length === 0)) finishHand(state, winner, now);
    else if (bidLost(state)) settle(state, scoreSoFar(state), now);
    else setTurn(state, winner);
  }
  state.revision += 1;
}

/** Card points as written on the score sheet: 90 to 97 count as 90, 98 and 99 as 100. */
export const rounded = (points: number): number => Math.floor((points + 2) / 10) * 10;

/**
 * Only the defenders' cards are counted: their points are rounded and the takers have the rest of 160, so a hand always
 * adds up to 160, or 180 with the belote. When the takers reach their bid that count is the score (250 for takers who
 * surprise with all eight tricks); otherwise only the defenders score: they get 160, 250 if they took all eight tricks,
 * or 500 for a failed capot. The belote's 20 goes to the team that holds it when the contract is made, and to the
 * defenders when it is not.
 *
 * Once contred, the hand is all or nothing: whoever wins it gets 160 (500 for a capot that was bid), doubled or
 * quadrupled, and the belote's 20 on top; the others get nothing.
 */
export function scoreHand(
  contract: Contract,
  points: readonly [number, number],
  tricks: readonly [number, number],
  beloteTeam?: Team,
): HandResult {
  const takers = teamOf(contract.seat);
  const defenders = other(takers);
  const cards: [number, number] = [0, 0];
  cards[defenders] = rounded(points[defenders]);
  cards[takers] = HAND_TOTAL - cards[defenders];
  const total: [number, number] = [cards[0], cards[1]];
  if (beloteTeam !== undefined) total[beloteTeam] += BELOTE;
  const announced = contract.points === CAPOT;
  const made = announced ? tricks[takers] === 8 : total[takers] >= contract.points;
  const scorers = made ? takers : defenders;
  const contred = contract.multiplier > 1;
  const score: [number, number] = [0, 0];
  if (announced) score[scorers] = CAPOT * contract.multiplier;
  else if (contred) score[scorers] = HAND_TOTAL * contract.multiplier;
  else score[scorers] = tricks[scorers] === 8 ? SURPRISE_CAPOT : made ? cards[takers] : FAILED;
  if (made && !contred) score[defenders] = cards[defenders];
  if (beloteTeam !== undefined) score[made && !contred ? beloteTeam : scorers] += BELOTE;
  return {
    contract: { ...contract },
    made,
    cards: [points[0], points[1]],
    points: total,
    tricks: [tricks[0], tricks[1]],
    ...(beloteTeam === undefined ? {} : { beloteTeam }),
    score,
  };
}

export const canClaim = (state: GameState, seat: Seat): boolean =>
  state.phase === 'PLAYING' && state.turn === seat && state.trick.length === 0 && state.players[seat].hand.length >= 2;

/**
 * Puts all the player's cards down for every remaining trick, when it is their lead. If the opponents have no way to take
 * one, the rest of the hand is theirs and it is scored as usual. If they do, the opponents score as if they had won
 * everything: 160, or 500 for a capot, times the contre, and the belote.
 */
export function claimRest(state: GameState, playerId: string, now = Date.now()): void {
  const seat = actingSeat(state, playerId, 'PLAYING');
  if (!canClaim(state, seat)) throw new Error('CANNOT_CLAIM');
  const contract = state.contract!;
  const hands = state.players.map((player) => player.hand);
  const { good, counter } = checkClaim(hands, seat, contract.suit);
  state.claim = { seat, good, cards: hands[seat], counter };
  for (const player of state.players) player.hand = [];
  if (good) {
    const rest = hands.flat();
    state.points[teamOf(seat)] += rest.reduce((sum, card) => sum + cardPoints(card, contract.suit), 0);
    state.tricks[teamOf(seat)] += hands[seat].length;
    state.tricksBySeat[seat] += hands[seat].length;
    state.played.push(...rest);
    finishHand(state, seat, now);
  } else {
    settle(state, failedClaim(state, other(teamOf(seat))), now);
  }
  state.revision += 1;
}

function failedClaim(state: GameState, winners: Team): HandResult {
  const contract = state.contract!;
  const beloteTeam = state.beloteSeat === undefined ? undefined : teamOf(state.beloteSeat);
  const belote = beloteTeam === undefined ? 0 : BELOTE;
  const points: [number, number] = [0, 0];
  const score: [number, number] = [0, 0];
  points[winners] = HAND_TOTAL + belote;
  score[winners] = (contract.points === CAPOT ? CAPOT : HAND_TOTAL) * contract.multiplier + belote;
  return {
    contract: { ...contract },
    made: winners === teamOf(contract.seat),
    cards: [state.points[0], state.points[1]],
    points,
    tricks: [state.tricks[0], state.tricks[1]],
    ...(beloteTeam === undefined ? {} : { beloteTeam }),
    score,
  };
}

function finishHand(state: GameState, lastWinner: Seat, now: number): void {
  state.points[teamOf(lastWinner)] += LAST_TRICK;
  settle(state, scoreSoFar(state), now);
}

const scoreSoFar = (state: GameState): HandResult => scoreHand(
  state.contract!,
  state.points,
  state.tricks,
  state.beloteSeat === undefined ? undefined : teamOf(state.beloteSeat),
);

/** Whether the takers can no longer reach their bid. The defenders' points only go up, so a bid lost now stays lost. */
function bidLost(state: GameState): boolean {
  const { points, seat } = state.contract!;
  return points === CAPOT ? state.tricks[other(teamOf(seat))] > 0 : !scoreSoFar(state).made;
}

function settle(state: GameState, result: HandResult, now: number): void {
  state.lastHand = result;
  state.history.push(result);
  state.phase = 'HAND_COMPLETE';
  for (const team of [0, 1] as const) state.scores[team] += result.score[team];
  // Both can get there at once, as the belote may score for the other team: the higher score wins, then the takers.
  if (Math.max(...state.scores) < state.targetScore) return;
  const [first, second] = state.scores;
  endGame(state, first === second ? teamOf(state.contract!.seat) : first > second ? 0 : 1, now);
}

function endGame(state: GameState, winner: Team, now: number): void {
  state.phase = 'GAME_OVER';
  state.winnerTeam = winner;
  state.endedAt = now;
}

export function continueGame(state: GameState, playerId: string): void {
  const seat = actingSeat(state, playerId, 'HAND_COMPLETE');
  state.players[seat].ready = true;
  dealIfAllReady(state);
  state.revision += 1;
}

/** Played by a bot, now or always. */
const isAutomatic = (player: Player): boolean =>
  player.bot || player.left === true || player.suspendedAt !== undefined;
const present = (state: GameState): Player[] => state.players.filter((player) => !isAutomatic(player));

/** Bots and players who are away never hold up the next hand. */
function dealIfAllReady(state: GameState): void {
  if (present(state).every((player) => player.ready)) dealHand(state);
}

/** A player leaves for good. A bot takes the seat and the game goes on. */
export function leaveGame(state: GameState, playerId: string): void {
  const player = state.players[seatOf(state, playerId)];
  if (player.left) return;
  player.left = true;
  delete player.suspendedAt;
  // They may have been the only one the next hand was waiting for.
  if (state.phase === 'HAND_COMPLETE' && present(state).length > 0) dealIfAllReady(state);
  state.revision += 1;
}

export function resumeGame(state: GameState, playerId: string): void {
  const player = state.players[seatOf(state, playerId)];
  if (player.suspendedAt === undefined) return;
  delete player.suspendedAt;
  // Between hands the table now waits for them too, so they get a full deadline.
  if (state.phase === 'HAND_COMPLETE') delete state.deadlineKey;
  state.revision += 1;
}

/** Restarts the deadline when the wait changes. Bots, and players who are away, move at a fixed pace. */
export function refreshDeadline(state: GameState, now: number, extraMs = 0): void {
  if (state.phase === 'GAME_OVER') {
    delete state.deadlineMs;
    delete state.deadlineKey;
    return;
  }
  if (state.openingRoll) {
    refreshRollDeadline(state, state.openingRoll, now);
    return;
  }
  const between = state.phase === 'HAND_COMPLETE';
  const automatic = isWaitAutomatic(state);
  const openEnded = !automatic && isSolo(state);
  const key = `${between ? `READY:${state.handNumber}` : `TURN:${state.turnSince}`}:${automatic}:${openEnded}`;
  if (key === state.deadlineKey) return;
  state.deadlineKey = key;
  delete state.openEndedSince;
  if (openEnded) {
    delete state.deadlineMs;
    state.openEndedSince = now;
    return;
  }
  state.deadlineMs = now + (automatic ? botDelay(state) : state.turnTimeoutMs + extraMs);
}

function refreshRollDeadline(state: GameState, roll: OpeningRoll, now: number): void {
  const waiting = yetToRoll(roll);
  const automatic = waiting.some((seat) => isAutomatic(state.players[seat]));
  const key = `ROLL:${roll.round}:${roll.rolls.length}:${automatic}`;
  if (key === state.deadlineKey) return;
  state.deadlineKey = key;
  if (waiting.length === 0) state.deadlineMs = now + (highestRollers(roll).length > 1 ? ROLL_TIE_MS : ROLL_RESULT_MS);
  else state.deadlineMs = automatic ? now + BOT_MOVE_MS : roll.endsAtMs;
}

const isLastCard = (state: GameState): boolean =>
  state.phase === 'PLAYING' && state.players[state.turn].hand.length === 1;

/** One person among bots: nobody else is waiting, so there is no limit. Platform matches keep it, or an abandoned one would never end. */
const isSolo = (state: GameState): boolean =>
  state.practiceMode && state.players.filter((player) => !player.bot && !player.left).length === 1;

const isWaitAutomatic = (state: GameState): boolean =>
  state.phase === 'HAND_COMPLETE' ? present(state).length === 0 : state.misdeal !== undefined || state.bidPause || isLastCard(state) || isAutomatic(state.players[state.turn]);

function botDelay(state: GameState): number {
  if (state.phase === 'HAND_COMPLETE') return BOT_NEXT_HAND_MS;
  if (state.misdeal) return MISDEAL_MS;
  if (state.bidPause) return CONTRE_PAUSE_MS;
  if (state.phase === 'BIDDING') return state.bids.length === 0 ? BOT_AFTER_DEAL_MS : BOT_MOVE_MS;
  if (state.trick.length === 0 && state.lastTrick) return BOT_AFTER_TRICK_MS;
  return isLastCard(state) ? LAST_CARD_MS : BOT_MOVE_MS;
}

/** Once the deadline has passed, a last card is played; otherwise whoever the table waits for is marked away and a bot moves. */
export function expireTurn(state: GameState, now: number): void {
  if (state.deadlineMs === undefined || now < state.deadlineMs) return;
  if (state.phase === 'ROLLING') {
    advanceRoll(state, now);
    return;
  }
  if (state.phase === 'HAND_COMPLETE') {
    for (const player of present(state)) if (!player.ready) player.suspendedAt = now;
    dealIfAllReady(state);
    state.revision += 1;
    return;
  }
  if (state.misdeal) {
    dealHand(state);
    state.revision += 1;
    return;
  }
  if (state.bidPause) {
    // Nobody contred: the next player's turn begins.
    state.bidPause = false;
    setTurn(state, state.turn);
    state.revision += 1;
    return;
  }
  const player = state.players[state.turn];
  if (!isAutomatic(player) && !isLastCard(state)) player.suspendedAt = now;
  const observation = { view: projectForPlayer(state, player.id, now), played: state.played };
  if (state.phase === 'BIDDING') bidFrom(state, state.turn, chooseBid(observation));
  else playFrom(state, state.turn, chooseCard(observation), now);
}

/** Everything this player may see: their own cards, and only the number of the others'. */
export function projectForPlayer(state: GameState, playerId: string, now = Date.now()): GameView {
  const seat = seatOf(state, playerId);
  const turnBased = (state.phase === 'BIDDING' && !state.misdeal) || state.phase === 'PLAYING';
  const bids = legalBids(state, seat);
  const waiting = state.phase !== 'GAME_OVER' && state.phase !== 'ROLLING' && !isWaitAutomatic(state);
  return {
    protocolVersion: 1,
    gameId: state.gameId,
    matchId: state.matchId,
    practiceMode: state.practiceMode,
    targetScore: state.targetScore,
    revision: state.revision,
    phase: state.phase,
    ...(state.openingRoll ? { openingRoll: state.openingRoll } : {}),
    serverTimeMs: now,
    ...(state.deadlineMs !== undefined && waiting ? { turnDeadlineMs: state.deadlineMs } : {}),
    handNumber: state.handNumber,
    dealerId: state.players[state.dealer].id,
    ...(turnBased ? { currentPlayerId: state.players[state.turn].id } : {}),
    players: state.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      team: teamOf(index as Seat),
      cardCount: player.hand.length,
      belote: player.belote,
      ready: player.ready,
      ...(player.bot || player.left ? { bot: true as const } : {}),
      ...(player.suspendedAt !== undefined ? { suspended: true as const } : {}),
      ...(player.left ? { left: true as const } : {}),
    })),
    bids: state.bids,
    ...(state.contract ? { contract: state.contract } : {}),
    ...(state.bidPause ? { bidPause: true as const } : {}),
    ...(state.misdeal ? { misdeal: state.misdeal } : {}),
    trick: state.trick,
    // It may be looked at again until the next trick begins.
    ...(state.lastTrick && state.trick.length === 0 ? { lastTrick: state.lastTrick } : {}),
    tricks: state.tricks,
    tricksBySeat: state.tricksBySeat,
    points: state.points,
    scores: state.scores,
    ...(state.claim ? { claim: state.claim } : {}),
    ...(state.lastHand ? { lastHand: state.lastHand } : {}),
    history: state.history,
    ...(state.winnerTeam !== undefined ? { winnerTeam: state.winnerTeam } : {}),
    self: {
      playerId,
      hand: state.players[seat].hand,
      legalCards: legalCards(state, seat),
      ...(bids ? { legalBids: bids } : {}),
      canClaim: canClaim(state, seat),
    },
  };
}
