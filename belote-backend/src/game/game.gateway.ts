import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { BadRequestException, HttpException, HttpStatus, Logger, UnauthorizedException } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { getCorsOrigins } from '../config/cors';
import { RateLimiter } from '../common/rate-limiter';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BidDto, PlayCardDto, toBid } from './game.dto';
import { GameService, LeftPlayer } from './game.service';

interface ClientSocket extends Socket {
  data: { playerId?: string; joinedGameId?: string };
}

/** Every rejected request is acknowledged with this, so clients never wait on a reply that will not come. */
interface FailureAck {
  success: false;
  code: string;
  message: string;
  actionId?: string;
}

const ERROR_CODES: Record<number, string> = {
  400: 'INVALID_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
  503: 'UNAVAILABLE',
};

// Commands are a few hundred bytes; refuse anything far larger before it is parsed.
const MAX_SOCKET_PAYLOAD_BYTES = 16 * 1024;

@WebSocketGateway({ cors: { origin: getCorsOrigins() }, maxHttpBufferSize: MAX_SOCKET_PAYLOAD_BYTES })
export class GameGateway implements OnGatewayInit, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(GameGateway.name);
  /** `gameId:playerId` of players whose last socket for that game disconnected without leaving. */
  private readonly offline = new Set<string>();
  // Per socket. Joins are limited separately from moves (guide §6); real play stays far below both.
  private readonly joinLimiter = new RateLimiter(10, 60_000);
  private readonly commandLimiter = new RateLimiter(40, 10_000);

  constructor(private readonly auth: AuthService, private readonly games: GameService) {}

  afterInit(server: Server): void {
    server.use((client, next) => {
      const token = client.handshake.auth?.token;
      if (typeof token !== 'string') {
        next(new Error('Unauthorized'));
        return;
      }
      void this.auth.verifyToken(token).then(
        (playerId) => {
          client.data.playerId = playerId;
          next();
        },
        () => next(new Error('Unauthorized')),
      );
    });
    this.games.onGameChanged((gameId, left) => this.broadcast(gameId, left));
  }

  handleDisconnect(client: ClientSocket): void {
    this.joinLimiter.forget(client.id);
    this.commandLimiter.forget(client.id);
    const { playerId, joinedGameId: gameId } = client.data;
    if (!playerId || !gameId) return;
    // Another tab of the same player still at the table keeps them online.
    if (this.roomSockets(gameId).some((socket) => socket.data.playerId === playerId)) return;
    this.offline.add(`${gameId}:${playerId}`);
    this.server.to(this.room(gameId)).emit('player-disconnected', { playerId });
  }

  @SubscribeMessage('join-game')
  joinGame(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    try {
      this.limit(this.joinLimiter, client);
      const join = this.validateJoin(body);
      const playerId = client.data.playerId;
      if (!playerId || join.playerId !== playerId) {
        throw new UnauthorizedException('Socket identity mismatch');
      }
      const snapshot = this.games.stateForPlayer(join.gameId, playerId);
      if (client.data.joinedGameId && client.data.joinedGameId !== join.gameId) void client.leave(this.room(client.data.joinedGameId));
      client.data.joinedGameId = join.gameId;
      void client.join(this.room(join.gameId));
      if (this.offline.delete(`${join.gameId}:${playerId}`)) {
        this.server.to(this.room(join.gameId)).emit('player-reconnected', { playerId });
      }
      const offlinePlayerIds = snapshot.players
        .map((player) => player.id)
        .filter((id) => this.offline.has(`${join.gameId}:${id}`));
      return { ...snapshot, offlinePlayerIds };
    } catch (error) {
      return this.fail(error);
    }
  }

  @SubscribeMessage('reconnect-game')
  reconnectGame(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.joinGame(client, body);
  }

  @SubscribeMessage('leave-game')
  leaveGame(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    try {
      this.limit(this.commandLimiter, client);
      const playerId = this.requirePlayer(client);
      const gameId = this.requireGame(client);
      if (typeof body !== 'object' || body === null || Array.isArray(body) || (body as Record<string, unknown>).gameId !== gameId) {
        throw new BadRequestException('Leave request is invalid');
      }
      // The change listener tells the leaver they exited and sends the others the final snapshot.
      return this.games.leave(gameId, playerId);
    } catch (error) {
      return this.fail(error);
    }
  }

  @SubscribeMessage('rematch')
  rematch(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    try {
      this.limit(this.commandLimiter, client);
      const playerId = this.requirePlayer(client);
      const gameId = this.requireGame(client);
      if (typeof body !== 'object' || body === null || Array.isArray(body) || (body as Record<string, unknown>).gameId !== gameId) {
        throw new BadRequestException('Rematch request is invalid');
      }
      return { success: true, lobby: this.games.rematch(gameId, playerId) };
    } catch (error) {
      return this.fail(error);
    }
  }

  @SubscribeMessage('roll-dice')
  rollDice(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const command = this.validateControlCommand(body);
      return [command.actionId, this.games.submitRoll(this.requireGame(client), this.requirePlayer(client), command.actionId, command.expectedRevision)];
    });
  }

  @SubscribeMessage('place-bid')
  placeBid(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const bid = this.parse(BidDto, body, 'Bid is invalid');
      return [bid.actionId, this.games.submitBid(this.requireGame(client), this.requirePlayer(client), toBid(bid), bid.actionId, bid.expectedRevision)];
    });
  }

  @SubscribeMessage('play-card')
  playCard(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const play = this.parse(PlayCardDto, body, 'Card is invalid');
      const card = { suit: play.suit, rank: play.rank };
      return [play.actionId, this.games.submitCard(this.requireGame(client), this.requirePlayer(client), card, play.actionId, play.expectedRevision)];
    });
  }

  @SubscribeMessage('claim-rest')
  claimRest(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const command = this.validateControlCommand(body);
      return [command.actionId, this.games.submitClaim(this.requireGame(client), this.requirePlayer(client), command.actionId, command.expectedRevision)];
    });
  }

  @SubscribeMessage('continue-game')
  continueGame(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const command = this.validateControlCommand(body);
      return [command.actionId, this.games.continueGame(this.requireGame(client), this.requirePlayer(client), command.actionId, command.expectedRevision)];
    });
  }

  @SubscribeMessage('resume-game')
  resumeGame(@ConnectedSocket() client: ClientSocket, @MessageBody() body: unknown) {
    return this.command(client, body, () => {
      const command = this.validateControlCommand(body);
      return [command.actionId, this.games.resume(this.requireGame(client), this.requirePlayer(client), command.actionId, command.expectedRevision)];
    });
  }

  /** Runs a game command. Snapshots are pushed by the change listener; this only acknowledges or reports the error. */
  private command(client: ClientSocket, body: unknown, run: () => [string, number]) {
    try {
      this.limit(this.commandLimiter, client);
      const [actionId, revision] = run();
      client.emit('action-accepted', { actionId, revision });
      return { success: true, actionId, revision };
    } catch (error) {
      const rawActionId = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).actionId : undefined;
      const failure = this.fail(error, typeof rawActionId === 'string' ? rawActionId : undefined);
      client.emit('move-error', { code: failure.code, message: failure.message, actionId: failure.actionId });
      return failure;
    }
  }

  /** Pushes each player their own snapshot; the sockets of a player who left are told and removed from the table first. */
  private broadcast(gameId: string, left: LeftPlayer[]): void {
    for (const socket of this.roomSockets(gameId)) {
      const playerId = socket.data.playerId;
      const exit = left.find((entry) => entry.playerId === playerId);
      if (exit) {
        void socket.leave(this.room(gameId));
        socket.data.joinedGameId = undefined;
        socket.emit('player-exited', { playerId, reason: exit.reason });
        continue;
      }
      if (!playerId) continue;
      try {
        const snapshot = this.games.stateForPlayer(gameId, playerId);
        socket.emit('game-state-sync', snapshot);
        if (snapshot.phase === 'GAME_OVER') socket.emit('game-ended', snapshot);
      } catch (error) {
        socket.emit('error', this.fail(error));
      }
    }
    for (const { playerId } of left) this.offline.delete(`${gameId}:${playerId}`);
  }

  private limit(limiter: RateLimiter, client: ClientSocket): void {
    if (!limiter.allow(client.id)) throw new HttpException('Too many requests; slow down', HttpStatus.TOO_MANY_REQUESTS);
  }

  private room(gameId: string): string {
    return `game:${gameId}`;
  }

  private roomSockets(gameId: string): ClientSocket[] {
    const ids = this.server.sockets.adapter.rooms.get(this.room(gameId)) ?? new Set<string>();
    return [...ids]
      .map((id) => this.server.sockets.sockets.get(id))
      .filter((socket): socket is ClientSocket => socket !== undefined);
  }

  /** Maps an error to a safe, stable acknowledgement. Unexpected errors are logged and never echoed. */
  private fail(error: unknown, actionId?: string): FailureAck {
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const code = error.message === 'Stale game revision' ? 'STALE_REVISION' : ERROR_CODES[status] ?? 'ERROR';
      return { success: false, code, message: error.message, ...(actionId ? { actionId } : {}) };
    }
    this.logger.error(error instanceof Error ? error.stack ?? error.message : String(error));
    return { success: false, code: 'INTERNAL', message: 'Unexpected server error', ...(actionId ? { actionId } : {}) };
  }

  private requirePlayer(client: ClientSocket): string {
    if (!client.data.playerId) throw new UnauthorizedException('Socket is not authenticated');
    return client.data.playerId;
  }

  private requireGame(client: ClientSocket): string {
    if (!client.data.joinedGameId) throw new UnauthorizedException('Join a game first');
    return client.data.joinedGameId;
  }

  /** The same DTOs and checks as the HTTP routes. */
  private parse<T extends object>(type: new () => T, body: unknown, message: string): T {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new BadRequestException(message);
    const parsed = plainToInstance(type, body);
    if (validateSync(parsed, { whitelist: true, forbidNonWhitelisted: true }).length > 0) throw new BadRequestException(message);
    return parsed;
  }

  private validateControlCommand(body: unknown): { actionId: string; expectedRevision: number } {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new BadRequestException('Command must be an object');
    }
    const command = body as Record<string, unknown>;
    if (
      typeof command.actionId !== 'string' ||
      command.actionId.length < 8 ||
      command.actionId.length > 80 ||
      !/^[A-Za-z0-9_-]+$/.test(command.actionId) ||
      !Number.isSafeInteger(command.expectedRevision) ||
      Number(command.expectedRevision) < 0
    ) {
      throw new BadRequestException('Command envelope is invalid');
    }
    return {
      actionId: command.actionId,
      expectedRevision: Number(command.expectedRevision),
    };
  }

  private validateJoin(body: unknown): { gameId: string; playerId: string } {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new BadRequestException('Join request must be an object');
    }
    const join = body as Record<string, unknown>;
    if (
      typeof join.gameId !== 'string' ||
      join.gameId.length < 1 ||
      join.gameId.length > 80 ||
      typeof join.playerId !== 'string' ||
      join.playerId.length < 1 ||
      join.playerId.length > 128
    ) {
      throw new BadRequestException('Join request is invalid');
    }
    return { gameId: join.gameId, playerId: join.playerId };
  }
}
