/**
 * Import first: replaces the server's randomness with the same sequence on every run. Otherwise a test would fail now
 * and then because its random deal happens to be cancelled, or to be worth a bid.
 */
import crypto from 'node:crypto';
import { mock } from 'node:test';
import { dealFirstHand, FIRST_CONNECT_GRACE_MS, GameState, refreshDeadline } from '../src/domain/belote';

let seed = 20261215;
const next = (max: number): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor((seed / 2147483648) * max);
};

mock.method(crypto, 'randomInt', (first: number, second?: number) =>
  (second === undefined ? next(first) : first + next(second - first)));

/** Straight to the first hand of a platform match: the last player deals and the first speaks, as in a development game. */
export function skipRoll(service: object, gameId: string): void {
  const game = (service as { games: Map<string, GameState> }).games.get(gameId)!;
  do dealFirstHand(game, 3); while (game.misdeal);
  game.turnSince = game.revision;
  refreshDeadline(game, Date.now(), FIRST_CONNECT_GRACE_MS);
}
