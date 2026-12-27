/**
 * Protocol fixtures (guide §7): real snapshots built by the rules engine with a fixed shuffle and clock, stored in
 * docs/fixtures/. The Flutter package decodes every one of them in its tests, so the client cannot drift from the
 * server. Regenerate after a protocol change with: UPDATE_FIXTURES=1 npm test
 */
import './seed';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  Card,
  claimRest,
  createGame,
  expireTurn,
  FIRST_CONNECT_GRACE_MS,
  GameState,
  legalCards,
  placeBid,
  playCard,
  projectForPlayer as project,
  refreshDeadline,
  rollDice,
} from '../src/domain/belote';

const DIR = join(__dirname, '..', 'docs', 'fixtures');
const T = 1_797_120_000_000;
const NAMES = ['Alice', 'Bob', 'Carol', 'Dave'];
const IDS = NAMES.map((name) => `firebase-uid-${name.toLowerCase()}`);
const [ALICE, BOB, CAROL, DAVE] = IDS;
const parse = (text: string): Card[] => text.split(' ').map((code) => ({
  rank: code.slice(0, -1) as Card['rank'],
  suit: ({ S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' } as const)[code.slice(-1)]!,
}));

/** As sent: a copy, so later moves don't change it. */
const projectForPlayer = (...args: Parameters<typeof project>) => structuredClone(project(...args));

/** Alice and Carol against Bob and Dave. Alice holds the jack, king and queen of hearts. */
function build(): Record<string, unknown> {
  const fixtures: Record<string, unknown> = {};
  const game: GameState = createGame({
    gameId: 'opaque-backend-instance-id', matchId: 123, now: T, practiceMode: true, players: IDS.map((id, seat) => ({ id, name: NAMES[seat] })),
  });
  ['JH KH QH AS 10S 7C 8D 9D', '9H 8H KS QS AC 10C 7D JD', 'AH 10H JS 9S KC QC AD 10D', '7H 8S 7S JC 9C 8C KD QD']
    .forEach((hand, seat) => { game.players[seat].hand = parse(hand); });
  refreshDeadline(game, T, FIRST_CONNECT_GRACE_MS);
  fixtures['01-bidding'] = projectForPlayer(game, ALICE, T);

  placeBid(game, ALICE, { kind: 'bid', points: 100, suit: 'hearts' });
  refreshDeadline(game, T + 1_000);
  fixtures['11-contre-pause'] = projectForPlayer(game, DAVE, T + 1_000);
  placeBid(game, BOB, { kind: 'contre' });
  refreshDeadline(game, T + 2_000);
  fixtures['02-contred'] = projectForPlayer(game, CAROL, T + 2_000);
  placeBid(game, CAROL, { kind: 'pass' });
  placeBid(game, ALICE, { kind: 'pass' });

  const play = (code: string) => playCard(game, IDS[game.turn], parse(code)[0], T + 9_000);
  ['KH', '9H'].forEach(play);
  refreshDeadline(game, T + 5_000);
  fixtures['03-trick'] = projectForPlayer(game, CAROL, T + 5_000);
  ['AH', '7H'].forEach(play);
  refreshDeadline(game, T + 6_000);
  // join-game / reconnect-game ack: the snapshot plus who is currently offline. Lobby games also carry the owner.
  fixtures['04-reconnect-ack'] = { ...projectForPlayer(game, BOB, T + 6_000), ownerId: ALICE, offlinePlayerIds: [DAVE] };
  refreshDeadline(game, T + 6_000);
  expireTurn(game, T + 36_000);
  fixtures['05-player-away'] = projectForPlayer(game, BOB, T + 36_000);
  delete game.players[1].suspendedAt;
  while (game.phase === 'PLAYING') playCard(game, IDS[game.turn], legalCards(game, game.turn)[0], T + 60_000);
  refreshDeadline(game, T + 60_000);
  fixtures['06-hand-complete'] = { ...projectForPlayer(game, ALICE, T + 60_000), ownerId: ALICE };

  game.scores = [1060, 480];
  game.players.forEach((player) => { player.ready = true; });
  game.phase = 'GAME_OVER';
  game.winnerTeam = 0;
  refreshDeadline(game, T + 61_000);
  fixtures['07-game-over'] = { ...projectForPlayer(game, ALICE, T + 61_000), ownerId: ALICE };
  const claimed: GameState = createGame({
    gameId: 'opaque-backend-instance-id', matchId: 124, now: T, practiceMode: true, players: IDS.map((id, seat) => ({ id, name: NAMES[seat] })),
  });
  placeBid(claimed, ALICE, { kind: 'bid', points: 90, suit: 'hearts' });
  claimed.bidPause = false;
  for (const id of [BOB, CAROL, DAVE]) placeBid(claimed, id, { kind: 'pass' });
  ['AS 10S AC', '7S 7C 8D', '8S 8C 9D', '9S 7H 10D'].forEach((hand, seat) => { claimed.players[seat].hand = parse(hand); });
  Object.assign(claimed, { points: [80, 22], tricks: [4, 1], tricksBySeat: [3, 1, 1, 0], beloteSeat: undefined });
  refreshDeadline(claimed, T);
  fixtures['09-can-claim'] = projectForPlayer(claimed, ALICE, T);
  claimRest(claimed, ALICE, T + 1_000);
  refreshDeadline(claimed, T + 1_000);
  fixtures['10-claim-failed'] = projectForPlayer(claimed, ALICE, T + 1_000);
  const cancelled: GameState = createGame({
    gameId: 'opaque-backend-instance-id', matchId: 125, now: T, practiceMode: true, players: IDS.map((id, seat) => ({ id, name: NAMES[seat] })),
  });
  cancelled.players[1].hand = parse('JS 9S AS 10S KS QS 8S 7H');
  cancelled.misdeal = { seat: 1, suit: 'spades', cards: cancelled.players[1].hand };
  refreshDeadline(cancelled, T);
  fixtures['12-misdeal'] = projectForPlayer(cancelled, ALICE, T);
  const lost: GameState = createGame({
    gameId: 'opaque-backend-instance-id', matchId: 126, now: T, practiceMode: true, players: IDS.map((id, seat) => ({ id, name: NAMES[seat] })),
  });
  ['JH KH QH AS 10S 7C 8D 9D', '9H 8H KS QS AC 10C 7D JD', 'AH 10H JS 9S KC QC AD 10D', '7H 8S 7S JC 9C 8C KD QD']
    .forEach((hand, seat) => { lost.players[seat].hand = parse(hand); });
  placeBid(lost, ALICE, { kind: 'bid', points: 500, suit: 'hearts' });
  lost.bidPause = false;
  for (const id of [BOB, CAROL, DAVE]) placeBid(lost, id, { kind: 'pass' });
  for (const code of ['7C', 'AC', 'QC', '8C']) playCard(lost, IDS[lost.turn], parse(code)[0], T + 9_000);
  refreshDeadline(lost, T + 9_000);
  fixtures['13-bid-lost'] = projectForPlayer(lost, ALICE, T + 9_000);
  const rolling: GameState = createGame({
    gameId: 'opaque-backend-instance-id', matchId: 127, now: T, rollForDealer: true, players: IDS.map((id, seat) => ({ id, name: NAMES[seat] })),
  });
  for (const [seat, die] of [[1, 5], [2, 2], [3, 5], [0, 1]]) rollDice(rolling, IDS[seat], () => die - 1);
  refreshDeadline(rolling, T + 4_000);
  expireTurn(rolling, T + 8_000);
  rollDice(rolling, DAVE, () => 3);
  fixtures['14-rolling'] = projectForPlayer(rolling, BOB, T + 9_000);
  fixtures['08-error-ack'] = { success: false, code: 'CONFLICT', message: 'You cannot play that card', actionId: 'client-action-0001' };
  return fixtures;
}

describe('Protocol fixtures', () => {
  it('match what the server sends', () => {
    const fixtures = JSON.parse(JSON.stringify(build())) as Record<string, unknown>;
    if (process.env.UPDATE_FIXTURES === '1') {
      mkdirSync(DIR, { recursive: true });
      for (const [name, value] of Object.entries(fixtures)) writeFileSync(join(DIR, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
    }
    for (const [name, value] of Object.entries(fixtures)) {
      const stored: unknown = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'));
      assert.deepEqual(stored, value, `${name}.json is out of date; run UPDATE_FIXTURES=1 npm test`);
    }
  });
});
