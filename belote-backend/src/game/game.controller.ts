import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { PlayerAuthGuard } from '../auth/player-auth.guard';
import {
  AbandonDto,
  AnswerSwapDto,
  BidDto,
  ChooseSeatDto,
  CommandDto,
  CreateLobbyDto,
  InitializeGameDto,
  JoinLobbyDto,
  LobbyPlayerDto,
  PlayCardDto,
  toBid,
} from './game.dto';
import { GameService } from './game.service';
import { PlatformSyncService } from '../platform/platform-sync.service';

interface AuthenticatedRequest extends Request {
  user: { uid: string };
}

@Controller('api/games')
export class GameController {
  constructor(private readonly games: GameService, private readonly platform: PlatformSyncService) {}

  /** Operators: platform reports still pending, those that gave up (need reconciliation), and delivered count. */
  @Post('internal/settlements')
  @UseGuards(InternalAuthGuard)
  settlements(@Body() _body: Record<string, never>) {
    return this.platform.report();
  }

  /** Operators: requeue reports that gave up, after fixing the cause. Each resends its original body. */
  @Post('internal/settlements/retry')
  @UseGuards(InternalAuthGuard)
  retrySettlements(@Body() _body: Record<string, never>) {
    return this.platform.retryExhausted();
  }

  @Post('initialize')
  @UseGuards(InternalAuthGuard)
  initialize(@Body() body: InitializeGameDto) {
    return this.games.initialize(body);
  }

  @Post(':gameId/internal-status')
  @UseGuards(InternalAuthGuard)
  internalStatus(@Param('gameId') gameId: string, @Body() _body: Record<string, never>) {
    return this.games.status(gameId);
  }

  @Post(':gameId/internal-abandon')
  @UseGuards(InternalAuthGuard)
  internalAbandon(@Param('gameId') gameId: string, @Body() body: AbandonDto) {
    return this.games.leave(gameId, body.playerId, body.reason, false);
  }

  @Delete(':gameId')
  @UseGuards(InternalAuthGuard)
  delete(@Param('gameId') gameId: string, @Body() _body: Record<string, never>) {
    this.games.delete(gameId);
    return { success: true };
  }

  @Get(':gameId/state')
  @UseGuards(PlayerAuthGuard)
  state(@Param('gameId') gameId: string, @Req() request: AuthenticatedRequest) {
    return this.games.stateForPlayer(gameId, request.user.uid);
  }

  @Get(':gameId/spectator-state')
  @UseGuards(PlayerAuthGuard)
  spectatorState(@Param('gameId') gameId: string) {
    return this.games.stateForSpectator(gameId);
  }

  @Post(':gameId/bid')
  @UseGuards(PlayerAuthGuard)
  bid(@Param('gameId') gameId: string, @Req() request: AuthenticatedRequest, @Body() body: BidDto) {
    const revision = this.games.submitBid(gameId, request.user.uid, toBid(body), body.actionId, body.expectedRevision);
    return { success: true, actionId: body.actionId, revision };
  }

  @Post(':gameId/claim')
  @UseGuards(PlayerAuthGuard)
  claim(@Param('gameId') gameId: string, @Req() request: AuthenticatedRequest, @Body() body: CommandDto) {
    const revision = this.games.submitClaim(gameId, request.user.uid, body.actionId, body.expectedRevision);
    return { success: true, actionId: body.actionId, revision };
  }

  @Post(':gameId/card')
  @UseGuards(PlayerAuthGuard)
  card(@Param('gameId') gameId: string, @Req() request: AuthenticatedRequest, @Body() body: PlayCardDto) {
    const card = { suit: body.suit, rank: body.rank };
    const revision = this.games.submitCard(gameId, request.user.uid, card, body.actionId, body.expectedRevision);
    return { success: true, actionId: body.actionId, revision };
  }
}

@Controller('api/dev')
export class DevGameController {
  constructor(private readonly games: GameService) {}

  @Get('lobbies')
  listDevelopmentLobbies() {
    this.ensureDevelopmentEnabled();
    return this.games.listLobbies();
  }

  @Post('lobbies')
  createDevelopmentLobby(@Body() body: CreateLobbyDto) {
    this.ensureDevelopmentEnabled();
    return this.games.createLobby(body.playerId, body.name, body.targetScore, body.isPrivate);
  }

  @Get('lobbies/:lobbyId')
  getDevelopmentLobby(@Param('lobbyId') lobbyId: string) {
    this.ensureDevelopmentEnabled();
    return this.games.getLobby(lobbyId);
  }

  @Post('lobbies/:lobbyId/join')
  joinDevelopmentLobby(@Param('lobbyId') lobbyId: string, @Body() body: JoinLobbyDto) {
    this.ensureDevelopmentEnabled();
    return this.games.joinLobby(lobbyId, body.playerId, body.name, body.passcode);
  }

  @Post('lobbies/:lobbyId/bots')
  addBotsToDevelopmentLobby(@Param('lobbyId') lobbyId: string, @Body() body: LobbyPlayerDto) {
    this.ensureDevelopmentEnabled();
    return this.games.addBots(lobbyId, body.playerId);
  }

  @Post('lobbies/:lobbyId/seat')
  chooseDevelopmentLobbySeat(@Param('lobbyId') lobbyId: string, @Body() body: ChooseSeatDto) {
    this.ensureDevelopmentEnabled();
    return this.games.chooseSeat(lobbyId, body.playerId, body.seat);
  }

  @Post('lobbies/:lobbyId/remove-bot')
  removeBotFromDevelopmentLobby(@Param('lobbyId') lobbyId: string, @Body() body: ChooseSeatDto) {
    this.ensureDevelopmentEnabled();
    return this.games.removeBot(lobbyId, body.playerId, body.seat);
  }

  @Post('lobbies/:lobbyId/swap')
  answerDevelopmentLobbySwap(@Param('lobbyId') lobbyId: string, @Body() body: AnswerSwapDto) {
    this.ensureDevelopmentEnabled();
    return this.games.answerSwap(lobbyId, body.playerId, body.from, body.accept);
  }

  @Post('lobbies/:lobbyId/start')
  startDevelopmentLobby(@Param('lobbyId') lobbyId: string, @Body() body: LobbyPlayerDto) {
    this.ensureDevelopmentEnabled();
    return this.games.startLobby(lobbyId, body.playerId);
  }

  @Post('lobbies/:lobbyId/leave')
  leaveDevelopmentLobby(@Param('lobbyId') lobbyId: string, @Body() body: LobbyPlayerDto) {
    this.ensureDevelopmentEnabled();
    return this.games.leaveLobby(lobbyId, body.playerId);
  }

  private ensureDevelopmentEnabled() {
    if (process.env.NODE_ENV === 'production' || process.env.DEV_AUTH_ENABLED !== 'true') {
      throw new ForbiddenException('Development lobbies are disabled');
    }
  }
}
