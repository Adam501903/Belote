import { skipRoll } from './seed';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
// Compiled by `npm test` into dist-test/ (Nest DI needs tsc's decorator metadata), never into dist/, which a
// running `npm run start:dev` serves from.
import { AppModule } from '../dist-test/app.module';
import { GameService } from '../dist-test/game/game.service';
import { GameState, GameView } from '../src/domain/belote';
import { signInternalRequest } from '../src/platform/platform.client';

const SECRET = 'gateway-test-secret';
type Ack = { success?: boolean; code?: string; message?: string; actionId?: string; revision?: number };

describe('HTTP and Socket.IO integration', () => {
  let app: INestApplication;
  let origin = '';
  const sockets: Socket[] = [];

  before(async () => {
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    process.env.INTERNAL_API_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  after(async () => {
    sockets.forEach((socket) => socket.close());
    await app.close();
  });

  const signed = (path: string, body: object) => {
    const { payload, headers } = signInternalRequest(body, SECRET);
    return fetch(`${origin}/api/games${path}`, { method: 'POST', headers, body: payload });
  };
  let matchId = 5000;
  const initialize = async (prefix: string, gameConfig = {}, rolled = true) => {
    const ids = [1, 2, 3, 4].map((seat) => `${prefix}-${seat}`);
    const response = await signed('/initialize', { matchId: ++matchId, players: ids.map((id) => ({ id, name: id })), gameConfig });
    assert.equal(response.status, 201);
    const { data } = await response.json() as { data: { gameId: string } };
    if (rolled) skipRoll(app.get(GameService), data.gameId);
    return { ids, gameId: data.gameId };
  };
  const connect = async (id: string) => {
    const socket = io(origin, { transports: ['websocket'], auth: { token: `dev:${id}` }, forceNew: true });
    sockets.push(socket);
    await once(socket, 'connect');
    return socket;
  };
  const ack = (socket: Socket, event: string, body: unknown) => socket.timeout(2000).emitWithAck(event, body) as Promise<Ack>;

  it('protects initialization, player state and the development lobby', async () => {
    const body = { matchId: 1, players: [] };
    assert.equal((await fetch(`${origin}/api/games/initialize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).status, 401);
    assert.equal((await signed('/initialize', { matchId: 1, players: [1, 2, 3].map((id) => ({ id: `${id}`, name: `${id}` })) })).status, 400);

    const { ids, gameId } = await initialize('http', { targetScore: 2000 });
    const state = (id: string) => fetch(`${origin}/api/games/${gameId}/state`, { headers: { Authorization: `Bearer dev:${id}` } });
    assert.equal((await state('stranger')).status, 403);
    const view = await (await state(ids[1])).json() as GameView;
    assert.equal(view.self.playerId, ids[1]);
    assert.equal(view.self.hand.length, 8);
    assert.equal(view.targetScore, 2000);

    const post = (path: string, json: object, id = ids[0]) => fetch(`${origin}/api/games/${gameId}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer dev:${id}` },
      body: JSON.stringify(json),
    });
    assert.equal((await post('/bid', { kind: 'bid', points: 90, actionId: 'http_bid_1', expectedRevision: 0 })).status, 400, 'a bid needs a suit');
    assert.equal((await post('/bid', { kind: 'bid', points: 90, suit: 'hearts', actionId: 'http_bid_1', expectedRevision: 0 })).status, 201);
    assert.equal((await post('/card', { rank: 'Z', suit: 'hearts', actionId: 'http_card1', expectedRevision: 0 })).status, 400);

    process.env.NODE_ENV = 'production';
    const refused = await fetch(`${origin}/api/dev/lobbies`);
    process.env.NODE_ENV = 'development';
    assert.equal(refused.status, 403);
  });

  it('acknowledges every rejected request with a safe error code', async () => {
    const { ids, gameId } = await initialize('err');
    const owner = await connect(ids[0]);
    const stranger = await connect('err-stranger');
    assert.equal((await ack(stranger, 'join-game', { gameId, playerId: 'err-stranger' })).code, 'FORBIDDEN');
    assert.equal((await ack(stranger, 'join-game', { gameId: 'missing', playerId: 'err-stranger' })).code, 'NOT_FOUND');
    assert.equal((await ack(stranger, 'join-game', { gameId, playerId: ids[0] })).code, 'UNAUTHORIZED');
    assert.equal((await ack(stranger, 'place-bid', { kind: 'pass', actionId: 'nojoin_001', expectedRevision: 0 })).code, 'UNAUTHORIZED');

    await ack(owner, 'join-game', { gameId, playerId: ids[0] });
    for (const body of [{ kind: 'lots' }, null, [], 'x', { kind: 'bid', points: '80', suit: 'hearts', actionId: 'shape_0001', expectedRevision: 0 },
      { kind: 'pass', actionId: 'shape_0002', expectedRevision: 0, extra: 1 }]) {
      assert.equal((await ack(owner, 'place-bid', body)).code, 'INVALID_REQUEST', JSON.stringify(body));
    }
    const stale = await ack(owner, 'place-bid', { kind: 'pass', actionId: 'stale_0001', expectedRevision: 99 });
    assert.deepEqual([stale.code, stale.actionId], ['STALE_REVISION', 'stale_0001']);
    assert.equal((await ack(owner, 'play-card', { suit: 'hearts', rank: '7', actionId: 'early_0001', expectedRevision: 0 })).code, 'CONFLICT');
    assert.equal((await ack(owner, 'place-bid', { kind: 'bid', points: 85, suit: 'hearts', actionId: 'odd_bid_01', expectedRevision: 0 })).code, 'CONFLICT');
    assert.equal((await ack(owner, 'place-bid', { kind: 'pass', actionId: 'ok_pass_01', expectedRevision: 0 })).success, true);
  });

  it('takes a roll of the opening dice', async () => {
    const { ids, gameId } = await initialize('dice', {}, false);
    const socket = await connect(ids[2]);
    const joined = await socket.emitWithAck('join-game', { gameId, playerId: ids[2] }) as GameView;
    assert.deepEqual([joined.phase, joined.openingRoll!.seats], ['ROLLING', [0, 1, 2, 3]]);
    const told = once(socket, 'game-state-sync') as Promise<[GameView]>;
    assert.equal((await ack(socket, 'roll-dice', { actionId: 'dice_roll_1', expectedRevision: 0 })).success, true);
    assert.equal((await told)[0].openingRoll!.rolls[0].seat, 2);
    assert.equal((await ack(socket, 'roll-dice', { actionId: 'dice_roll_2', expectedRevision: 0 })).code, 'CONFLICT');
  });

  it('rate-limits a socket that floods commands', async () => {
    const { ids, gameId } = await initialize('flood');
    const socket = await connect(ids[0]);
    await ack(socket, 'join-game', { gameId, playerId: ids[0] });
    const replies = await Promise.all(Array.from({ length: 45 }, (_, index) =>
      ack(socket, 'play-card', { suit: 'hearts', rank: '7', actionId: `flood_${index}_x`, expectedRevision: 0 })));
    assert.equal(replies.filter((reply) => reply.code === 'RATE_LIMITED').length, 5);
  });

  it('lets a suspended player back in, and plays on with a bot when one leaves', async () => {
    const games = app.get(GameService);
    const { ids, gameId } = await initialize('away');
    (games as unknown as { games: Map<string, GameState> }).games.get(gameId)!.players[1].suspendedAt = Date.now();
    const [a, b] = await Promise.all([connect(ids[0]), connect(ids[1])]);
    await ack(a, 'join-game', { gameId, playerId: ids[0] });
    const joined = await b.emitWithAck('join-game', { gameId, playerId: ids[1] }) as GameView;
    assert.equal(joined.players[1].suspended, true, 'a suspended player can still connect');
    const told = once(a, 'game-state-sync') as Promise<[GameView]>;
    assert.equal((await ack(b, 'resume-game', { actionId: 'away_resume_1', expectedRevision: 0 })).success, true);
    assert.equal((await told)[0].players[1].suspended, undefined);

    const after = once(a, 'game-state-sync') as Promise<[GameView]>;
    const exited = once(b, 'player-exited');
    assert.equal((await ack(b, 'leave-game', { gameId })).success, true);
    assert.deepEqual((await exited)[0], { playerId: ids[1], reason: 'ABANDON' });
    const [{ phase, players }] = await after;
    assert.deepEqual([phase, players[1].left, players[1].bot], ['BIDDING', true, true]);
    assert.equal((await ack(b, 'join-game', { gameId, playerId: ids[1] })).code, 'FORBIDDEN');
  });

  it('plays a full four-client match over sockets, with one player reconnecting midgame', async () => {
    const { ids, gameId } = await initialize('e2e');
    const latest = new Map<string, GameView>();
    const ended = new Set<string>();
    const join = async (id: string, event: 'join-game' | 'reconnect-game') => {
      const socket = await connect(id);
      socket.on('game-state-sync', (view: GameView) => {
        for (const card of view.self.hand) assert.ok(card.rank);
        latest.set(id, view);
      });
      socket.on('game-ended', () => ended.add(id));
      latest.set(id, await socket.emitWithAck(event, { gameId, playerId: id }) as GameView);
      return socket;
    };
    const clients = new Map<string, Socket>();
    for (const id of ids) clients.set(id, await join(id, 'join-game'));
    const until = async (check: () => boolean, what: string) => {
      for (let waited = 0; !check(); waited += 5) {
        if (waited > 4000) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const moved = async (id: string, event: string, body: object) => {
      const reply = await ack(clients.get(id)!, event, { ...body, expectedRevision: latest.get(id)!.revision });
      assert.equal(reply.success, true, reply.message);
      await until(() => [...latest.values()].every((view) => view.revision >= reply.revision!), 'the move to reach everyone');
    };

    const dropped = once(clients.get(ids[0])!, 'player-disconnected');
    clients.get(ids[3])!.close();
    assert.deepEqual((await dropped)[0], { playerId: ids[3] });
    const back = once(clients.get(ids[0])!, 'player-reconnected');
    clients.set(ids[3], await join(ids[3], 'reconnect-game'));
    await back;

    // 40 commands per 10 s per socket is far above real play; two hands stay below it.
    const view = () => latest.get(ids[0])!;
    for (let step = 0; view().phase !== 'HAND_COMPLETE'; step += 1) {
      const id = view().currentPlayerId!;
      // A bid is followed by a pause in which it can be contred.
      await until(() => !latest.get(id)!.bidPause, 'the pause after a bid');
      const { self } = latest.get(id)!;
      if (view().phase === 'BIDDING') {
        await moved(id, 'place-bid', view().contract ? { kind: 'pass', actionId: `e2e_bid_${step}` }
          : { kind: 'bid', points: 90, suit: 'spades', actionId: `e2e_bid_${step}` });
      } else {
        await moved(id, 'play-card', { ...self.legalCards[0], actionId: `e2e_card_${step}` });
      }
    }
    // A lost bid ends the hand early.
    if (view().lastHand!.made) assert.equal(view().lastHand!.tricks[0] + view().lastHand!.tricks[1], 8);
    for (const [index, id] of ids.entries()) await moved(id, 'continue-game', { actionId: `e2e_ready_${index}` });
    assert.equal(view().handNumber, 2);
    // A nearly won game ends within this hand, and everyone is told.
    const state = (app.get(GameService) as unknown as { games: Map<string, GameState> }).games.get(gameId)!;
    state.scores = [990, 990];
    for (let step = 0; view().phase !== 'GAME_OVER'; step += 1) {
      const id = view().currentPlayerId!;
      // A bid is followed by a pause in which it can be contred.
      await until(() => !latest.get(id)!.bidPause, 'the pause after a bid');
      const { self } = latest.get(id)!;
      if (view().phase === 'BIDDING') {
        await moved(id, 'place-bid', view().contract ? { kind: 'pass', actionId: `e2e_bid2_${step}` }
          : { kind: 'bid', points: 90, suit: 'spades', actionId: `e2e_bid2_${step}` });
      } else {
        await moved(id, 'play-card', { ...self.legalCards[0], actionId: `e2e_card2_${step}` });
      }
    }
    await until(() => ended.size === 4, 'everyone to see the end');
    assert.equal(view().scores[view().winnerTeam!], Math.max(...view().scores));
  });
});
