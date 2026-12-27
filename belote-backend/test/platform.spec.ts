import { skipRoll } from './seed';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { ExecutionContext } from '@nestjs/common';
import { InternalAuthGuard } from '../src/auth/internal-auth.guard';
import { GameState } from '../src/domain/belote';
import { GameService } from '../src/game/game.service';
import { signInternalRequest } from '../src/platform/platform.client';
import { PlatformSyncService } from '../src/platform/platform-sync.service';
import { PlatformConfig } from '../src/platform/platform.config';
import { PlatformStub, startPlatformStub } from '../scripts/platform-stub';

const SECRET = 'platform-test-secret';

async function waitFor(condition: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const IDS = ['a', 'b', 'c', 'd'];
const players = IDS.map((id) => ({ id, name: id.toUpperCase() }));

/** Plays a platform match to 1,000: whoever speaks first takes 90, then everyone plays their first legal card. */
function playToEnd(games: GameService, gameId: string): void {
  skipRoll(games, gameId);
  for (let step = 0; ; step += 1) {
    const state = (games as unknown as { games: Map<string, GameState> }).games.get(gameId)!;
    state.bidPause = false;
    const table = games.stateForPlayer(gameId, 'a');
    if (table.phase === 'GAME_OVER') return;
    if (table.phase === 'HAND_COMPLETE') {
      for (const id of IDS) games.continueGame(gameId, id, `ready_${id}_${step}`, table.revision);
      continue;
    }
    const id = table.currentPlayerId!;
    const { self } = games.stateForPlayer(gameId, id);
    if (table.phase === 'PLAYING') games.submitCard(gameId, id, self.legalCards[0], `card_${step}_xxx`, table.revision);
    else games.submitBid(gameId, id, table.contract ? { kind: 'pass' } : { kind: 'bid', points: 90, suit: 'hearts' }, `bid_${step}_xxx`, table.revision);
  }
}

describe('Platform reporting', () => {
  let stub: PlatformStub;
  let games: GameService;
  let sync: PlatformSyncService;
  let matchId = 9000;
  const calls = (path: string) => stub.calls.filter((call) => call.path === path);

  before(async () => {
    stub = await startPlatformStub({ secret: SECRET });
  });
  after(async () => {
    await stub.close();
  });
  beforeEach(() => {
    stub.calls.length = 0;
    stub.setMode('ok');
    games = new GameService();
    const config: PlatformConfig = {
      baseUrl: stub.url,
      secret: SECRET,
      heartbeatMs: 40,
      // Generous enough that a slow CI machine never turns a normal stub reply into a timeout and a retry.
      requestTimeoutMs: 1000,
      retryBaseMs: 10,
      retryMaxMs: 40,
      maxAttempts: 5,
    };
    sync = new PlatformSyncService(games, config);
    sync.onApplicationBootstrap();
  });
  afterEach(async () => {
    // Finish this test's deliveries so none of them reach the stub during the next test.
    await waitFor(() => sync.report().pending.length === 0, 'the queue to drain');
    sync.beforeApplicationShutdown();
  });

  it('signs requests exactly as the platform guard verifies them, including empty bodies', () => {
    process.env.INTERNAL_API_SECRET = SECRET;
    const guard = new InternalAuthGuard();
    for (const body of [{ gameBackendId: 'g-1', nested: { a: [1, 2] } }, {}]) {
      const { payload, headers } = signInternalRequest(body, SECRET);
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ headers, body: JSON.parse(payload) }) }),
      } as unknown as ExecutionContext;
      assert.equal(guard.canActivate(context), true);
    }
  });

  it('sends heartbeats for active matches, then match finish and session end once the match is over', async () => {
    const { data } = games.initialize({ matchId: ++matchId, players });
    await waitFor(() => calls('/game-sessions/game-heartbeat/bulk').length > 0, 'a heartbeat');
    assert.deepEqual(calls('/game-sessions/game-heartbeat/bulk')[0].body, { gameBackendIds: [data.gameId] });

    playToEnd(games, data.gameId);
    await waitFor(() => sync.report().pending.length === 0 && calls('/game-sessions/end').length > 0, 'settlement');
    assert.equal(calls(`/matches/${matchId}/finish`).length, 1, 'reported once');
    const finish = calls(`/matches/${matchId}/finish`)[0];
    assert.equal(finish.signatureValid, true);
    const table = games.stateForPlayer(data.gameId, 'a');
    assert.ok(table.scores[table.winnerTeam!] >= 1000);
    assert.deepEqual(finish.body, {
      results: IDS.map((id, seat) => ({
        userUid: id,
        result: seat % 2 === table.winnerTeam ? 'win' : 'lose',
        score: table.scores[seat % 2],
        placement: seat % 2 === table.winnerTeam ? 1 : 2,
        teamId: `team-${(seat % 2) + 1}`,
      })),
      statsAlreadyProcessed: false,
    });
    assert.deepEqual(calls('/game-sessions/end')[0].body, { gameBackendId: data.gameId });

    // Finished matches drop out of the heartbeat and are never settled twice.
    stub.calls.length = 0;
    games.leave(data.gameId, 'a', 'ABANDON', false);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(stub.calls.length, 0);
    assert.deepEqual(sync.report().pending, []);
  });

  it('retries failures and lost responses with the identical body until delivered', async () => {
    stub.setMode('ok', 2);
    const { data } = games.initialize({ matchId: ++matchId, players });
    playToEnd(games, data.gameId);
    await waitFor(() => calls(`/matches/${matchId}/finish`).some((call) => call.answeredWith === 200), 'match finish after retries');
    const attempts = calls(`/matches/${matchId}/finish`);
    assert.ok(attempts.length >= 2);
    assert.ok(attempts.slice(1).every((call) => call.duplicate), 'retries resend the same body');
    await waitFor(() => sync.report().pending.length === 0, 'the first match to finish reporting');

    stub.calls.length = 0;
    stub.setMode('lose-response', 1);
    const second = games.initialize({ matchId: ++matchId, players });
    playToEnd(games, second.data.gameId);
    await waitFor(() => calls(`/matches/${matchId}/finish`).some((call) => call.answeredWith === 200), 'delivery after a lost response');
    const finishes = calls(`/matches/${matchId}/finish`);
    assert.equal(finishes[0].answeredWith, 'dropped');
    assert.equal(finishes.at(-1)!.duplicate, true, 'the platform must deduplicate this retry');
  });

  it('retries timeouts, and parks rejected reports for an operator to retry', async () => {
    stub.setMode('timeout', 1);
    const { data } = games.initialize({ matchId: ++matchId, players });
    playToEnd(games, data.gameId);
    await waitFor(() => calls('/game-sessions/end').some((call) => call.answeredWith === 200)
      && calls(`/matches/${matchId}/finish`).length >= 2, 'delivery after a timeout', 6000);
    await waitFor(() => sync.report().pending.length === 0, 'the first match to finish reporting');

    stub.calls.length = 0;
    stub.setMode('reject');
    const rejected = games.initialize({ matchId: ++matchId, players });
    playToEnd(games, rejected.data.gameId);
    await waitFor(() => sync.report().exhausted.length === 2, 'both reports to give up');
    assert.equal(calls(`/matches/${matchId}/finish`).length, 1, 'a 4xx is not retried automatically');
    assert.match(sync.report().exhausted[0].lastError!, /HTTP 400/);

    stub.setMode('ok');
    assert.deepEqual(sync.retryExhausted(), { requeued: 2 });
    await waitFor(() => sync.report().exhausted.length === 0 && sync.report().pending.length === 0, 'operator retry');
  });

  it('reports a leaver as an exit at once and as a loser at the end, and leaves bots out', async () => {
    const { data } = games.initialize({ matchId: ++matchId, players: players.map((player) => ({ ...player, isBot: player.id === 'd' })) });
    games.leave(data.gameId, 'b');
    games.leave(data.gameId, 'c', 'AFK_KICK', false);
    await waitFor(() => calls('/matches/player-exit').length === 1, 'the exit');
    assert.deepEqual(calls('/game-sessions/player-exit').map((call) => call.body), [{ userId: 'b', reason: 'ABANDON' }],
      'the platform\'s own internal-abandon is not echoed back');
    assert.deepEqual(calls('/matches/player-exit')[0].body, { userUid: 'b', exitReason: 'ABANDON', matchId });
    assert.equal(calls('/game-sessions/end').length, 0, 'the match goes on');

    const game = (games as unknown as { games: Map<string, GameState> }).games.get(data.gameId)!;
    Object.assign(game, { phase: 'GAME_OVER', winnerTeam: 0 });
    games.leave(data.gameId, 'a');
    await waitFor(() => calls('/game-sessions/end').length === 1, 'session end');
    const { results } = calls(`/matches/${matchId}/finish`)[0].body as { results: { userUid: string; result: string; exitReason?: string }[] };
    assert.deepEqual(results.map((each) => each.userUid), ['a', 'b', 'c']);
    assert.equal(results[2].result, 'lose', 'walked out of the winning team');
    assert.deepEqual(results.slice(1).map((each) => each.exitReason), ['ABANDON', 'ABANDON']);
  });

  it('never reports development games', async () => {
    const lobby = games.createLobby('a', 'A');
    for (const id of IDS.slice(1)) games.joinLobby(lobby.id, id, id);
    games.leave(games.startLobby(lobby.id, 'a').gameId!, 'a');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(stub.calls.length, 0);
  });
});
