import { skipRoll } from './seed';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { RateLimiter } from '../src/common/rate-limiter';
import { CONTRE_PAUSE_MS, GameState, ROLL_MS, ROLL_RESULT_MS, Seat } from '../src/domain/belote';
import { ABANDONED_SOLO_MS, FINISHED_GAME_RETENTION_MS, GameService, LeftPlayer } from '../src/game/game.service';

const players = ['n', 'e', 's', 'w'].map((id) => ({ id, name: id }));
const stateOf = (service: GameService, gameId: string) => (service as unknown as { games: Map<string, GameState> }).games.get(gameId)!;

function fullLobby(service: GameService, targetScore: 1000 | 2000 = 1000) {
  const lobby = service.createLobby('host', 'Host', targetScore);
  for (const id of ['second', 'third', 'fourth']) service.joinLobby(lobby.id, id, id);
  return lobby.id;
}

describe('GameService', () => {
  it('initializes idempotently with exactly four players and only known settings', () => {
    const service = new GameService();
    const first = service.initialize({ matchId: 1, players });
    assert.equal(service.initialize({ matchId: 1, players }).data.gameId, first.data.gameId);
    assert.equal(stateOf(service, first.data.gameId).targetScore, 1000);
    const custom = service.initialize({ matchId: 2, players, gameConfig: { targetScore: 2000, turnTimeoutSeconds: 45 } });
    assert.equal(stateOf(service, custom.data.gameId).targetScore, 2000);
    assert.equal(stateOf(service, custom.data.gameId).turnTimeoutMs, 45_000);

    assert.throws(() => service.initialize({ matchId: 1, players: [...players].reverse() }), ConflictException, 'seats are part of the match');
    assert.throws(() => service.initialize({ matchId: 1, players, gameConfig: { targetScore: 2000 } }), ConflictException);
    assert.throws(() => service.initialize({ matchId: 3, players: players.slice(0, 3) }), BadRequestException);
    assert.throws(() => service.initialize({ matchId: 3, players, gameConfig: { targetScore: 1500 } }), BadRequestException);
    assert.throws(() => service.initialize({ matchId: 3, players, gameConfig: { turnTimeoutSeconds: 5 } }), BadRequestException);
    assert.throws(() => service.initialize({ matchId: 3, players, gameConfig: { mode: 'x' } }), ConflictException);
    assert.throws(() => service.initialize({ matchId: 3, players, allowSpectating: true }), ConflictException);
  });

  it('takes the roster and settings as the ElBat7a lobby sends them', () => {
    const service = new GameService();
    const [host, ...others] = players;
    const { gameId } = service.initialize({
      matchId: 1,
      players: [host, ...others.map(({ id }, index) => ({ id, name: `Slim(${index ? 'Hard' : 'Normal'})`, botDifficulty: index ? 'hard' as const : 'normal' as const }))],
      allowSpectating: false,
      gameConfig: { afkPreset: 'normal', voteKickEnabled: false },
    }).data;
    assert.deepEqual(stateOf(service, gameId).players.map(({ name, bot }) => [name, bot]), [['n', false], ['Slim', true], ['Slim', true], ['Slim', true]]);
    assert.deepEqual(service.platformSummary(gameId)!.players.map(({ id }) => id), ['n'], 'bots get no result');
  });

  it('opens a platform match with a roll of the dice, which the highest wins', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const service = new GameService();
      const { gameId } = service.initialize({ matchId: 1, players: players.map((player, seat) => ({ ...player, isBot: seat > 1 })) }).data;
      const view = () => service.stateForPlayer(gameId, 'n');
      assert.deepEqual([view().phase, view().self.hand.length, view().currentPlayerId, view().turnDeadlineMs], ['ROLLING', 0, undefined, undefined]);
      assert.throws(() => service.submitBid(gameId, 'n', { kind: 'pass' }, 'bid_n_0001', 0), ConflictException);
      service.submitRoll(gameId, 'n', 'roll_n_001', 0);
      service.submitRoll(gameId, 'n', 'roll_n_001', 0);
      assert.throws(() => service.submitRoll(gameId, 'n', 'roll_n_002', 0), ConflictException, 'once per round');
      mock.timers.tick(1_100);
      mock.timers.tick(1_100);
      assert.deepEqual(view().openingRoll!.rolls.map((roll) => roll.seat), [0, 2, 3], 'the bots rolled one by one');
      mock.timers.tick(ROLL_MS);
      const { rolls } = view().openingRoll!;
      assert.equal(rolls.length, 4, 'time ran out for the last player');
      assert.equal(view().players[1].suspended, undefined, 'who is not away for it');
      assert.ok(rolls.every(({ value }) => value >= 1 && value <= 6));

      // Two tie, so only they roll again.
      const roll = (values: number[]) => values.map((value, seat) => ({ seat: seat as Seat, value, round: 1 }));
      const game = stateOf(service, gameId);
      game.openingRoll = { ...game.openingRoll!, round: 1, seats: [0, 1, 2, 3], rolls: roll([6, 6, 1, 2]) };
      mock.timers.tick(ROLL_RESULT_MS + 100);
      assert.deepEqual([view().phase, view().openingRoll!.round, view().openingRoll!.seats], ['ROLLING', 2, [0, 1]]);
      assert.throws(() => service.submitRoll(gameId, 'e', 'roll_e_001', 0), /Stale/, 'meant for the first round');
      game.openingRoll = { ...game.openingRoll!, rolls: [...roll([6, 6, 1, 2]), { seat: 0, value: 2, round: 2 }] };
      service.submitRoll(gameId, 'e', 'roll_e_002', game.revision);
      game.openingRoll = { ...game.openingRoll!, rolls: [...game.openingRoll!.rolls.slice(0, -1), { seat: 1, value: 3, round: 2 }] };
      mock.timers.tick(ROLL_RESULT_MS + 100);
      const dealt = view();
      assert.deepEqual([dealt.phase, dealt.openingRoll, dealt.handNumber, dealt.dealerId, dealt.self.hand.length], ['BIDDING', undefined, 1, 'e', 8]);
      service.beforeApplicationShutdown();
    } finally {
      mock.timers.reset();
    }
  });

  it('deduplicates moves, rejects stale ones, and ignores others coming back', () => {
    const service = new GameService();
    const { gameId } = service.initialize({ matchId: 1, players }).data;
    skipRoll(service, gameId);
    const pass = { kind: 'pass' } as const;
    const revision = service.submitBid(gameId, 'n', pass, 'bid_n_0001', 0);
    assert.equal(service.submitBid(gameId, 'n', pass, 'bid_n_0001', 0), revision, 'a retry gets the same answer');
    assert.throws(() => service.submitBid(gameId, 'n', { kind: 'bid', points: 90, suit: 'hearts' }, 'bid_n_0001', 0), ConflictException);
    assert.throws(() => service.submitBid(gameId, 'e', pass, 'bid_e_0001', 0), /Stale/, 'sent before their turn began');
    assert.throws(() => service.submitBid(gameId, 'e', pass, 'bid_e_0001', 99), /Stale/);
    stateOf(service, gameId).players[3].suspendedAt = 1;
    service.resume(gameId, 'w', 'resume_w_01', 0);
    service.submitBid(gameId, 'e', pass, 'bid_e_0002', revision);
    assert.throws(() => service.submitBid(gameId, 'stranger', pass, 'bid_x_0001', 0), ForbiddenException);
    assert.throws(() => service.submitCard(gameId, 's', { suit: 'hearts', rank: '7' }, 'card_s_001', 3), ConflictException);
  });

  it('never lets a contre land on a later bid than the one it was meant for', () => {
    const service = new GameService();
    const { gameId } = service.initialize({ matchId: 1, players }).data;
    skipRoll(service, gameId);
    const revision = service.submitBid(gameId, 'n', { kind: 'bid', points: 90, suit: 'hearts' }, 'bid_n_0001', 0);
    stateOf(service, gameId).bidPause = false;
    service.submitBid(gameId, 'e', { kind: 'pass' }, 'bid_e_0001', revision);
    const raised = service.submitBid(gameId, 's', { kind: 'bid', points: 110, suit: 'hearts' }, 'bid_s_0001', revision + 1);
    assert.throws(() => service.submitBid(gameId, 'e', { kind: 'contre' }, 'contre_e_01', revision), /Stale/);
    service.submitBid(gameId, 'e', { kind: 'contre' }, 'contre_e_02', raised);
    assert.equal(service.stateForPlayer(gameId, 'n').contract!.multiplier, 2);
  });

  it('lets only the owner take a bot away', () => {
    const service = new GameService();
    const { id } = service.createLobby('host', 'Host');
    service.joinLobby(id, 'guest', 'Guest');
    service.addBots(id, 'host');
    assert.throws(() => service.removeBot(id, 'guest', 2), ForbiddenException);
    assert.throws(() => service.removeBot(id, 'host', 1), ConflictException, 'not a person');
    assert.deepEqual(service.removeBot(id, 'host', 2).players.map((player) => player.seat), [0, 1, 3]);
    assert.throws(() => service.removeBot(id, 'host', 2), ConflictException);
    assert.throws(() => service.startLobby(id, 'host'), ConflictException);
    assert.equal(service.addBots(id, 'host').players.length, 4);
  });

  it('starts a lobby only with four players, at the chosen score', () => {
    const service = new GameService();
    const lobby = service.createLobby('host', 'Host', 2000, true);
    assert.equal(lobby.targetScore, 2000);
    assert.equal(lobby.maxPlayers, 4);
    assert.throws(() => service.joinLobby(lobby.id, 'second', 'Second', 'nope'), ForbiddenException);
    for (const id of ['second', 'third']) service.joinLobby(lobby.id, id, id, lobby.passcode);
    assert.throws(() => service.startLobby(lobby.id, 'host'), ConflictException);
    service.joinLobby(lobby.id, 'fourth', 'fourth', lobby.passcode);
    assert.throws(() => service.joinLobby(lobby.id, 'fifth', 'fifth', lobby.passcode), ConflictException);
    assert.throws(() => service.startLobby(lobby.id, 'second'), ForbiddenException);
    const { gameId } = service.startLobby(lobby.id, 'host');
    const view = service.stateForPlayer(gameId!, 'third');
    assert.equal(view.targetScore, 2000);
    assert.deepEqual(view.players.map((player) => player.team), [0, 1, 0, 1], 'partners face each other');
    assert.equal('passcode' in service.getLobby(lobby.id), false);
  });

  it('replaces a leaver with a bot, at the table and in the lobby, and keeps the rematch going', () => {
    const service = new GameService();
    const changes: LeftPlayer[][] = [];
    service.onGameChanged((_gameId, left) => changes.push(left));
    const lobbyId = fullLobby(service);
    const gameId = service.startLobby(lobbyId, 'host').gameId!;
    assert.equal(service.leave(gameId, 'host').gameEnded, false);
    assert.deepEqual(changes.at(-1), [{ playerId: 'host', reason: 'ABANDON' }]);
    const view = service.stateForPlayer(gameId, 'second');
    assert.deepEqual([view.phase, view.players[0].bot, view.ownerId], ['BIDDING', true, 'second']);
    assert.deepEqual(service.getLobby(lobbyId).players.map((player) => player.isBot === true), [true, false, false, false]);
    assert.throws(() => service.stateForPlayer(gameId, 'host'), ForbiddenException);

    const game = stateOf(service, gameId);
    Object.assign(game, { phase: 'GAME_OVER', winnerTeam: 1, endedAt: Date.now() });
    (service as unknown as { endLobbyIfOver(game: GameState): void }).endLobbyIfOver(game);
    assert.throws(() => service.rematch(gameId, 'host'), ForbiddenException);
    assert.equal(service.rematch(gameId, 'third').status, 'ENDED');
    assert.equal(service.rematch(gameId, 'second').players.length, 3, 'the owner, the bot and whoever was ready');
    service.rematch(gameId, 'fourth');
    assert.ok(service.startLobby(lobbyId, 'second').gameId);
    service.beforeApplicationShutdown();
  });

  it('keeps playing for someone who is away, on the clock, until they resume', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const service = new GameService();
      const gameId = service.startLobby(fullLobby(service), 'host').gameId!;
      // Nothing a bot would bid on.
      stateOf(service, gameId).players[0].hand = (['spades', 'hearts', 'clubs', 'diamonds'] as const)
        .flatMap((suit) => [{ suit, rank: '7' as const }, { suit, rank: '8' as const }]);
      mock.timers.tick(59_000);
      assert.equal(service.stateForPlayer(gameId, 'second').currentPlayerId, 'host', 'the first turn includes the 30 s connect grace');
      mock.timers.tick(1_100);
      const away = service.stateForPlayer(gameId, 'host');
      assert.equal(away.players[0].suspended, true);
      assert.equal(away.currentPlayerId, 'second');
      for (const [id, bid] of [['second', { kind: 'bid', points: 90, suit: 'hearts' }], ['third', { kind: 'pass' }], ['fourth', { kind: 'pass' }]] as const) {
        service.submitBid(gameId, id, bid, `bid_${id}_01`, service.stateForPlayer(gameId, id).revision);
        if (bid.kind === 'bid') mock.timers.tick(CONTRE_PAUSE_MS + 100);
      }
      mock.timers.tick(1_100);
      const { phase, contract } = service.stateForPlayer(gameId, 'host');
      assert.ok(phase === 'PLAYING' || contract!.seat === 0, 'a bot answered for them');
      service.resume(gameId, 'host', 'resume_host', 0);
      assert.equal(service.stateForPlayer(gameId, 'host').players[0].suspended, undefined);
    } finally {
      mock.timers.reset();
    }
  });

  it('uses the turn limit the platform asks for', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const service = new GameService();
      const { gameId } = service.initialize({ matchId: 1, players, gameConfig: { turnTimeoutSeconds: 90 } }).data;
      skipRoll(service, gameId);
      service.submitBid(gameId, 'n', { kind: 'pass' }, 'bid_n_0001', 0);
      const view = () => service.stateForPlayer(gameId, 'e');
      assert.equal(view().turnDeadlineMs! - Date.now(), 90_000);
      mock.timers.tick(89_000);
      assert.equal(view().players[1].suspended, undefined);
      mock.timers.tick(1_100);
      assert.equal(view().players[1].suspended, true);
      service.beforeApplicationShutdown();
    } finally {
      mock.timers.reset();
    }
  });

  it('drops a solo game left behind after a day', () => {
    const service = new GameService();
    const lobby = service.createLobby('host', 'Host');
    service.addBots(lobby.id, 'host');
    const gameId = service.startLobby(lobby.id, 'host').gameId!;
    assert.equal(service.stateForPlayer(gameId, 'host').turnDeadlineMs, undefined);
    service.dropFinishedGames(Date.now() + ABANDONED_SOLO_MS - 60_000);
    assert.ok(stateOf(service, gameId));
    service.dropFinishedGames(Date.now() + ABANDONED_SOLO_MS + 60_000);
    assert.equal(stateOf(service, gameId), undefined);
    assert.throws(() => service.getLobby(lobby.id), NotFoundException);
  });

  it('drops finished games after an hour', () => {
    const service = new GameService();
    const finished = service.initialize({ matchId: 1, players }).data.gameId;
    const active = service.initialize({ matchId: 2, players }).data.gameId;
    Object.assign(stateOf(service, finished), { phase: 'GAME_OVER', endedAt: Date.now(), deadlineMs: undefined });
    service.dropFinishedGames(Date.now() + FINISHED_GAME_RETENTION_MS - 1_000);
    assert.equal(service.status(finished).gameEnded, true);
    assert.ok(stateOf(service, finished));
    service.dropFinishedGames(Date.now() + FINISHED_GAME_RETENTION_MS + 1_000);
    assert.equal(stateOf(service, finished), undefined);
    assert.ok(stateOf(service, active));
    assert.deepEqual(service.status(finished), { success: true, rejoinable: false, gameEnded: true });
    service.beforeApplicationShutdown();
  });

  it('fills a lobby with bots that play, make room for people, and stay for the rematch', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const service = new GameService();
      const lobby = service.createLobby('host', 'Host');
      service.joinLobby(lobby.id, 'guest', 'Guest');
      assert.throws(() => service.addBots(lobby.id, 'guest'), ForbiddenException);
      const filled = service.addBots(lobby.id, 'host').players;
      assert.deepEqual(filled.map((player) => player.isBot === true), [false, false, true, true]);
      assert.equal(new Set(filled.map((player) => player.name)).size, 4);
      const joined = service.joinLobby(lobby.id, 'late', 'Late').players;
      assert.deepEqual(joined.map((player) => player.isBot === true), [false, false, false, true], 'takes a bot\'s seat');

      const without = service.leaveLobby(lobby.id, 'late') as { players: { isBot?: boolean }[] };
      assert.deepEqual(without.players.map((player) => player.isBot === true), [false, false, true, true], 'and gives it back');
      const gameId = service.startLobby(lobby.id, 'host').gameId!;
      const view = () => service.stateForPlayer(gameId, 'host');
      assert.equal(view().players.filter((player) => player.bot).length, 2);
      for (const id of ['host', 'guest']) service.submitBid(gameId, id, { kind: 'pass' }, `bid_${id}_01`, view().revision);
      mock.timers.tick(1_100);
      assert.equal(view().bids.length, 3, 'a bot bid after a second');

      service.leave(gameId, 'guest');
      assert.equal(view().players.filter((player) => player.bot).length, 3);
      assert.deepEqual(service.leaveLobby(lobby.id, 'host'), { success: true, deleted: true }, 'bots do not keep a lobby open');
      service.beforeApplicationShutdown();
    } finally {
      mock.timers.reset();
    }
  });

  it('moves players to free and bot seats at once, and swaps with people only if they agree', () => {
    const service = new GameService();
    const { id } = service.createLobby('host', 'Host');
    service.joinLobby(id, 'second', 'Second');
    const seats = () => Object.fromEntries(service.getLobby(id).players.filter((player) => !player.isBot).map((player) => [player.id, player.seat]));
    const swaps = () => service.getLobby(id).swaps;

    service.chooseSeat(id, 'second', 2);
    assert.deepEqual(seats(), { host: 0, second: 2 }, 'a free seat');
    service.joinLobby(id, 'third', 'Third');
    assert.deepEqual(seats(), { host: 0, third: 1, second: 2 }, 'newcomers take the first free seat');
    service.addBots(id, 'host');
    service.chooseSeat(id, 'host', 3);
    assert.deepEqual(seats(), { third: 1, second: 2, host: 3 }, 'a bot moves over');
    assert.equal(service.getLobby(id).players[0].isBot, true);

    service.chooseSeat(id, 'host', 1);
    assert.deepEqual(swaps(), [{ from: 'host', to: 'third' }]);
    assert.equal(seats().host, 3, 'nothing moves before the answer');
    service.chooseSeat(id, 'host', 2);
    assert.deepEqual(swaps(), [{ from: 'host', to: 'second' }], 'one request at a time');
    service.chooseSeat(id, 'host', 3);
    assert.deepEqual(swaps(), [], 'taken back');

    service.chooseSeat(id, 'host', 1);
    assert.throws(() => service.answerSwap(id, 'second', 'host', true), ConflictException, 'only the one asked may answer');
    service.answerSwap(id, 'third', 'host', false);
    assert.deepEqual([seats().host, swaps()], [3, []]);
    service.chooseSeat(id, 'host', 1);
    service.answerSwap(id, 'third', 'host', true);
    assert.deepEqual([seats().host, seats().third, swaps()], [1, 3, []]);
    service.chooseSeat(id, 'host', 2);
    service.chooseSeat(id, 'second', 1);
    assert.deepEqual([seats().host, seats().second], [2, 1], 'asking each other is agreeing');

    service.chooseSeat(id, 'third', 2);
    service.leaveLobby(id, 'third');
    assert.deepEqual(swaps(), [], 'requests leave with the player');
    assert.throws(() => service.chooseSeat(id, 'third', 0), ForbiddenException);
    const gameId = service.startLobby(id, 'host').gameId!;
    const { players: table } = service.stateForPlayer(gameId, 'host');
    assert.deepEqual([table[1].id, table[2].id], ['second', 'host'], 'the game uses the chosen seats');
    assert.throws(() => service.chooseSeat(id, 'host', 0), ConflictException);
    service.leaveLobby(id, 'host');
    assert.equal(service.getLobby(id).ownerId, 'second');
    service.beforeApplicationShutdown();
  });

  it('locks a private lobby against passcode guessing, and limits rates per key', () => {
    const service = new GameService();
    const lobby = service.createLobby('host', 'Host', 1000, true);
    const wrong = lobby.passcode === '0000' ? '0001' : '0000';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.throws(() => service.joinLobby(lobby.id, `guesser${attempt}`, 'G', wrong), ForbiddenException);
    }
    assert.throws(() => service.joinLobby(lobby.id, 'friend', 'Friend', lobby.passcode), (error: unknown) =>
      error instanceof HttpException && error.getStatus() === 429);
    const limiter = new RateLimiter(2, 1_000);
    assert.deepEqual([0, 10, 20, 1_001].map((at) => limiter.allow('a', at)), [true, true, false, true]);
  });
});
