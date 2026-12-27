import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  BeforeApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  BidInput,
  Card,
  claimRest,
  continueGame,
  createGame,
  DEFAULT_TURN_TIMEOUT_MS,
  expireTurn,
  FIRST_CONNECT_GRACE_MS,
  GameState,
  leaveGame,
  placeBid,
  playCard,
  projectForPlayer,
  refreshDeadline,
  resumeGame,
  rollDice,
  Seat,
  TARGET_SCORES,
  TargetScore,
  teamOf,
} from '../domain/belote';
import { RateLimiter } from '../common/rate-limiter';
import { InitializeGameDto } from './game.dto';

export interface LobbyPlayer {
  id: string;
  name: string;
  /** 0 to 3 in play order; 0 and 2 are partners. */
  seat: number;
  isBot?: boolean;
}

interface Lobby {
  id: string;
  ownerId: string;
  targetScore: TargetScore;
  passcode?: string;
  /** Join order; the owner is always the earliest remaining joiner. */
  players: LobbyPlayer[];
  /** ENDED: its game is over and it waits for the owner's Restart; players' Ready is queued in `ready`. */
  status: 'WAITING' | 'STARTED' | 'ENDED';
  gameId?: string;
  previousGameId?: string;
  ready: string[];
  /** Players asking another player to trade seats; at most one request each. */
  swaps: { from: string; to: string }[];
}

/** A player who left a table. */
export interface LeftPlayer {
  playerId: string;
  reason: 'ABANDON';
}

const inSeatOrder = (lobby: Lobby): LobbyPlayer[] =>
  lobby.players.map((player) => ({ ...player })).sort((a, b) => a.seat - b.seat);

export interface PlatformGameSummary {
  gameId: string;
  matchId: number;
  ended: boolean;
  players: { id: string; team: number; won: boolean; left: boolean; score: number }[];
}

export type GameChangeListener = (gameId: string, left: LeftPlayer[]) => void;

const PLAYERS = 4;
const BOT_NAMES = ['Bot Amine', 'Bot Lina', 'Bot Sami', 'Bot Nour'];
const TURN_TIMEOUT_LIMITS_SECONDS = { min: 10, max: 300 };
/** Finished games stay readable (end screen, internal-status, rematch) this long, then are dropped from memory. */
export const FINISHED_GAME_RETENTION_MS = 60 * 60 * 1000;
export const ABANDONED_SOLO_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class GameService implements BeforeApplicationShutdown {
  private readonly games = new Map<string, GameState>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly changeListeners: GameChangeListener[] = [];
  private shuttingDown = false;
  private readonly matchGames = new Map<number, { fingerprint: string; gameId: string }>();
  private readonly actions = new Map<string, { fingerprint: string; revision: number }>();
  private readonly lobbies = new Map<string, Lobby>();
  // A 4-digit passcode has 10,000 values: after 5 wrong guesses a lobby refuses passcodes for the rest of the minute.
  private readonly passcodeFailures = new RateLimiter(5, 60_000);

  initialize(
    input: InitializeGameDto,
    practiceMode = false,
  ): { success: true; data: { gameId: string; matchId: number } } {
    const ids = input.players.map((player) => player.id);
    if (new Set(ids).size !== ids.length) throw new ConflictException('Player IDs must be unique');
    if (input.allowSpectating === true) throw new ConflictException('Spectator access is not available');
    if (this.shuttingDown) throw new ServiceUnavailableException('The game server is shutting down');
    const { turnTimeoutMs, targetScore } = this.parseGameConfig(input.gameConfig ?? {});
    const normalized = {
      players: input.players.map(({ id, name, isBot, botDifficulty }) => (isBot === true || botDifficulty !== undefined
        // ElBat7a writes the level into the name, and here there is only one.
        ? { id, name: name.replace(/\s*\((Normal|Hard)\)$/, ''), isBot: true }
        : { id, name, isBot: false })),
      allowSpectating: input.allowSpectating ?? false,
      practiceMode,
      targetScore,
      turnTimeoutMs,
    };
    const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
    const existing = this.matchGames.get(input.matchId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new ConflictException('Match was initialized with a different roster');
      return { success: true, data: { gameId: existing.gameId, matchId: input.matchId } };
    }
    if (input.players.length !== PLAYERS) throw new BadRequestException('Belote needs exactly 4 players');
    this.dropFinishedGames(Date.now());
    const gameId = randomUUID();
    const game = createGame({
      gameId,
      matchId: input.matchId,
      players: normalized.players,
      practiceMode,
      targetScore,
      turnTimeoutMs,
      // The standalone app has no dice: they come from ElBat7a.
      rollForDealer: !practiceMode,
    });
    this.games.set(gameId, game);
    this.matchGames.set(input.matchId, { fingerprint, gameId });
    refreshDeadline(game, Date.now(), FIRST_CONNECT_GRACE_MS);
    this.schedule(game);
    return { success: true, data: { gameId, matchId: input.matchId } };
  }

  /**
   * Called after every change, from any source (socket, HTTP or timer). The gateway pushes snapshots from here;
   * platform sync reports lifecycle events.
   */
  onGameChanged(listener: GameChangeListener): void {
    this.changeListeners.push(listener);
  }

  /** Lifecycle facts for a match ElBat7a created through `initialize`; undefined for dev tables and unknown IDs. */
  platformSummary(gameId: string): PlatformGameSummary | undefined {
    const game = this.games.get(gameId);
    if (!game || game.practiceMode) return undefined;
    return {
      gameId,
      matchId: game.matchId,
      ended: game.phase === 'GAME_OVER',
      // Bots are not platform accounts and get no result.
      players: game.players.flatMap((player, seat) => {
        const team = teamOf(seat as Seat);
        // Whoever walked out loses, even if the bot in their seat won.
        const won = game.winnerTeam === team && !player.left;
        return player.bot ? [] : [{ id: player.id, team, won, left: !!player.left, score: game.scores[team] }];
      }),
    };
  }

  /** Platform matches still in play, for the session heartbeat. */
  activePlatformGameIds(): string[] {
    return [...this.games.values()]
      .filter((game) => !game.practiceMode && game.phase !== 'GAME_OVER')
      .map((game) => game.gameId);
  }

  isReady(): boolean {
    return !this.shuttingDown;
  }

  beforeApplicationShutdown(): void {
    this.shuttingDown = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  listLobbies() {
    return {
      lobbies: [...this.lobbies.values()]
        .filter((lobby) => lobby.status === 'WAITING')
        .map((lobby) => this.lobbyView(lobby)),
    };
  }

  createLobby(playerId: string, name: string, targetScore: TargetScore = 1000, isPrivate = false) {
    const lobby: Lobby = {
      id: randomUUID(),
      ownerId: playerId,
      targetScore,
      passcode: isPrivate ? randomInt(10000).toString().padStart(4, '0') : undefined,
      players: [{ id: playerId, name, seat: 0 }],
      status: 'WAITING',
      ready: [],
      swaps: [],
    };
    this.lobbies.set(lobby.id, lobby);
    // Only the creator ever receives the passcode, so they can share it.
    return { ...this.lobbyView(lobby), ...(lobby.passcode ? { passcode: lobby.passcode } : {}) };
  }

  getLobby(lobbyId: string) {
    return this.lobbyView(this.getLobbyRecord(lobbyId));
  }

  joinLobby(lobbyId: string, playerId: string, name: string, passcode?: string) {
    const lobby = this.getLobbyRecord(lobbyId);
    if (lobby.passcode) {
      if (this.passcodeFailures.blocked(lobbyId)) {
        throw new HttpException('Too many wrong passcodes; try again in a minute', HttpStatus.TOO_MANY_REQUESTS);
      }
      if (passcode !== lobby.passcode) {
        this.passcodeFailures.hit(lobbyId);
        throw new ForbiddenException('Incorrect lobby passcode');
      }
    }
    if (lobby.status !== 'WAITING') throw new ConflictException('This lobby has already started');
    const existing = lobby.players.find((player) => player.id === playerId);
    if (existing) return this.lobbyView(lobby);
    this.seat(lobby, { id: playerId, name });
    return this.lobbyView(lobby);
  }

  /** The owner fills every empty seat with a bot. Players who join later take a bot's place. */
  addBots(lobbyId: string, playerId: string) {
    const lobby = this.getLobbyRecord(lobbyId);
    if (lobby.ownerId !== playerId) throw new ForbiddenException('Only the lobby creator can add bots');
    if (lobby.status !== 'WAITING') throw new ConflictException('This lobby has already started');
    for (let seat = 0; seat < PLAYERS; seat += 1) {
      if (!lobby.players.some((player) => player.seat === seat)) lobby.players.push(this.newBot(lobby, seat));
    }
    return this.lobbyView(lobby);
  }

  /** Moves to a free seat or a bot's at once; for a person's seat, asks them to swap. Choosing your own seat takes a request back. */
  chooseSeat(lobbyId: string, playerId: string, seat: number) {
    const { lobby, player } = this.waitingPlayer(lobbyId, playerId);
    const other = lobby.players.find((each) => each.seat === seat);
    if (!other) {
      player.seat = seat;
      this.forgetSwaps(lobby, playerId);
    } else if (other.isBot || lobby.swaps.some(({ from, to }) => from === other.id && to === playerId)) {
      // Asking someone who already asked you is a yes.
      this.trade(lobby, player, other);
    } else {
      lobby.swaps = lobby.swaps.filter(({ from }) => from !== playerId);
      if (other !== player) lobby.swaps.push({ from: playerId, to: other.id });
    }
    return this.lobbyView(lobby);
  }

  removeBot(lobbyId: string, playerId: string, seat: number) {
    const { lobby } = this.waitingPlayer(lobbyId, playerId);
    if (lobby.ownerId !== playerId) throw new ForbiddenException('Only the lobby creator can remove bots');
    if (!lobby.players.some((player) => player.seat === seat && player.isBot)) throw new ConflictException('There is no bot in that seat');
    lobby.players = lobby.players.filter((player) => player.seat !== seat);
    return this.lobbyView(lobby);
  }

  answerSwap(lobbyId: string, playerId: string, from: string, accept: boolean) {
    const { lobby, player } = this.waitingPlayer(lobbyId, playerId);
    const asking = lobby.players.find((each) => each.id === from);
    if (!asking || !lobby.swaps.some((swap) => swap.from === from && swap.to === playerId)) {
      throw new ConflictException('That swap request is no longer open');
    }
    if (accept) this.trade(lobby, player, asking);
    else lobby.swaps = lobby.swaps.filter((swap) => swap.from !== from);
    return this.lobbyView(lobby);
  }

  private waitingPlayer(lobbyId: string, playerId: string) {
    const lobby = this.getLobbyRecord(lobbyId);
    const player = lobby.players.find((each) => each.id === playerId && !each.isBot);
    if (!player) throw new ForbiddenException('Player is not part of this lobby');
    if (lobby.status !== 'WAITING') throw new ConflictException('Seats cannot change now');
    return { lobby, player };
  }

  startLobby(lobbyId: string, playerId: string) {
    const lobby = this.getLobbyRecord(lobbyId);
    if (lobby.ownerId !== playerId) throw new ForbiddenException('Only the lobby creator can start this game');
    if (lobby.status !== 'WAITING') return this.lobbyView(lobby);
    if (lobby.players.length !== PLAYERS) throw new ConflictException('Belote needs exactly 4 players');
    lobby.swaps = [];
    const matchId = Date.now() * 1000 + randomInt(1000);
    const game = this.initialize({
      matchId,
      players: inSeatOrder(lobby),
      allowSpectating: false,
      gameConfig: { targetScore: lobby.targetScore },
    }, true);
    lobby.status = 'STARTED';
    lobby.gameId = game.data.gameId;
    return this.lobbyView(lobby);
  }

  /** A bot takes the leaver's seat, until someone joins. The lobby closes with its last person. */
  leaveLobby(lobbyId: string, playerId: string) {
    const lobby = this.getLobbyRecord(lobbyId);
    const index = lobby.players.findIndex((player) => player.id === playerId);
    if (index >= 0) {
      const [{ seat }] = lobby.players.splice(index, 1);
      lobby.players.push(this.newBot(lobby, seat));
      this.forgetSwaps(lobby, playerId);
    }
    lobby.ready = lobby.ready.filter((id) => id !== playerId);
    const people = lobby.players.filter((player) => !player.isBot);
    if (people.length === 0) {
      this.lobbies.delete(lobbyId);
      return { success: true, deleted: true };
    }
    // Players stay in join order, so the earliest remaining joiner inherits ownership.
    if (lobby.ownerId === playerId) {
      lobby.ownerId = people[0].id;
      // A new owner who already pressed Ready is waiting in the lobby, where there is no Restart button: restart for them.
      if (lobby.status === 'ENDED' && lobby.ready.includes(lobby.ownerId)) this.restartLobby(lobby);
    }
    return this.lobbyView(lobby);
  }

  /** A player leaves for good: a bot takes their seat, at the table and in the lobby. */
  leave(gameId: string, playerId: string, reason = 'ABANDON', playerInitiated = true) {
    const game = this.getGame(gameId);
    const alreadyLeft = game.players.some((player) => player.id === playerId && player.left);
    try {
      leaveGame(game, playerId);
    } catch (error) {
      this.throwRuleError(error);
    }
    this.removeFromLobby(gameId, playerId);
    // The platform's own internal-abandon is not echoed back to it as a player exit.
    if (!alreadyLeft) this.changed(game, playerInitiated ? [{ playerId, reason: 'ABANDON' }] : []);
    const gameEnded = game.phase === 'GAME_OVER';
    return {
      success: true,
      ended: gameEnded,
      gameEnded,
      redirectToLobby: true,
      data: { gameId, reason, outcome: gameEnded ? 'already-complete' : 'replaced-by-bot' },
    };
  }

  /**
   * Game over: the owner's Restart reopens the lobby with themselves plus everyone who already pressed Ready;
   * anyone else's Ready queues them, or joins them directly once the lobby is open again.
   */
  rematch(gameId: string, playerId: string) {
    const game = this.getGame(gameId);
    if (game.phase !== 'GAME_OVER') throw new ConflictException('The game is not over');
    if (!game.players.some((player) => player.id === playerId && !player.left)) {
      throw new ForbiddenException('Player is not part of this match');
    }
    const lobby = this.lobbyForGame(gameId);
    if (!lobby) throw new NotFoundException('Lobby not found');
    if (lobby.status === 'STARTED') throw new ConflictException('The rematch has already started');
    const inRoster = lobby.players.some((player) => player.id === playerId);
    if (lobby.status === 'ENDED') {
      if (!inRoster) throw new ForbiddenException('Player is not part of this lobby');
      if (lobby.ownerId === playerId) {
        this.restartLobby(lobby);
      } else if (!lobby.ready.includes(playerId)) {
        lobby.ready.push(playerId);
      }
    } else if (!inRoster) {
      this.seat(lobby, { id: playerId, name: game.players.find((player) => player.id === playerId)!.name });
    }
    return this.lobbyView(lobby);
  }

  stateForPlayer(gameId: string, playerId: string) {
    const game = this.getGame(gameId);
    const player = game.players.find((seat) => seat.id === playerId);
    if (!player) throw new ForbiddenException('Player is not part of this match');
    if (player.left) throw new ForbiddenException('You left this table');
    const lobby = this.lobbyForGame(gameId);
    return { ...projectForPlayer(game, playerId), ...(lobby ? { ownerId: lobby.ownerId } : {}) };
  }

  stateForSpectator(gameId: string): never {
    this.getGame(gameId);
    throw new ForbiddenException('Spectating is not enabled');
  }

  submitRoll(gameId: string, playerId: string, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'roll' }, (game) => {
      rollDice(game, playerId);
    });
  }

  submitBid(gameId: string, playerId: string, bid: BidInput, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'bid', bid }, (game) => {
      placeBid(game, playerId, bid);
    }, bid.kind === 'contre' ? (game) => game.contractSince ?? 0 : undefined);
  }

  submitCard(gameId: string, playerId: string, card: Card, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'card', card }, (game) => {
      playCard(game, playerId, card);
    });
  }

  submitClaim(gameId: string, playerId: string, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'claim' }, (game) => {
      claimRest(game, playerId);
    });
  }

  continueGame(gameId: string, playerId: string, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'continue' }, (game) => {
      continueGame(game, playerId);
    }, false);
  }

  /** A suspended (AFK) player takes their seat back. */
  resume(gameId: string, playerId: string, actionId: string, expectedRevision: number): number {
    return this.applyAction(gameId, playerId, actionId, expectedRevision, { type: 'resume' }, (game) => {
      resumeGame(game, playerId);
    }, false);
  }

  status(gameId: string): { success: true; rejoinable: boolean; gameEnded: boolean } {
    const game = this.games.get(gameId);
    if (!game) return { success: true, rejoinable: false, gameEnded: true };
    const gameEnded = game.phase === 'GAME_OVER';
    return { success: true, rejoinable: !gameEnded, gameEnded };
  }

  delete(gameId: string): void {
    const game = this.games.get(gameId);
    if (!game) return;
    this.games.delete(gameId);
    this.matchGames.delete(game.matchId);
    clearTimeout(this.timers.get(gameId));
    this.timers.delete(gameId);
    for (const key of this.actions.keys()) {
      if (key.startsWith(`${gameId}:`)) this.actions.delete(key);
    }
  }

  /**
   * Runs on each new game, so memory stays bounded by recent traffic. Bots finish any game its players walked away
   * from, so every other game ends and is dropped in time; a dropped game then reads as ended (internal-status) or not found (players), as after a restart.
   */
  dropFinishedGames(now: number): void {
    for (const game of [...this.games.values()]) {
      const idle = game.phase === 'GAME_OVER' && game.deadlineMs === undefined && game.endedAt !== undefined;
      if (idle && now - game.endedAt! > FINISHED_GAME_RETENTION_MS) this.delete(game.gameId);
      // A solo game has no limit to end it, so one left behind is dropped after a day.
      if (game.openEndedSince !== undefined && now - game.openEndedSince > ABANDONED_SOLO_MS) {
        const lobby = this.lobbyForGame(game.gameId);
        if (lobby) this.lobbies.delete(lobby.id);
        this.delete(game.gameId);
      }
    }
  }

  private applyAction(
    gameId: string,
    playerId: string,
    actionId: string,
    expectedRevision: number,
    payload: object,
    transition: (game: GameState) => void,
    // A move must have been made after its turn began. Others resuming in the meantime doesn't make it stale.
    // Continue and resume are per player, so players sending them at the same time must not reject each other.
    since: false | ((game: GameState) => number) = (game) => game.turnSince,
  ): number {
    const game = this.getGame(gameId);
    if (!game.players.some((player) => player.id === playerId)) throw new ForbiddenException('Player is not part of this match');
    const key = `${gameId}:${playerId}:${actionId}`;
    const fingerprint = JSON.stringify(payload);
    const prior = this.actions.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new ConflictException('Action ID was reused with a different command');
      return prior.revision;
    }
    if (since && (expectedRevision < since(game) || expectedRevision > game.revision)) throw new ConflictException('Stale game revision');
    try {
      transition(game);
    } catch (error) {
      this.throwRuleError(error);
    }
    this.endLobbyIfOver(game);
    this.actions.set(key, { fingerprint, revision: game.revision });
    this.changed(game);
    return game.revision;
  }

  /** After every committed transition: restart the turn deadline if the wait changed, re-arm the timer, notify. */
  private changed(game: GameState, left: LeftPlayer[] = []): void {
    refreshDeadline(game, Date.now());
    this.schedule(game);
    for (const listener of this.changeListeners) listener(game.gameId, left);
  }

  private schedule(game: GameState): void {
    clearTimeout(this.timers.get(game.gameId));
    this.timers.delete(game.gameId);
    if (game.deadlineMs === undefined || this.shuttingDown) return;
    const timer = setTimeout(() => this.expire(game.gameId), Math.max(0, game.deadlineMs - Date.now()) + 25);
    timer.unref();
    this.timers.set(game.gameId, timer);
  }

  /** Timer callback. expireTurn re-checks the deadline itself, so a stale or early timer changes nothing. */
  private expire(gameId: string): void {
    this.timers.delete(gameId);
    const game = this.games.get(gameId);
    if (!game) return;
    const revision = game.revision;
    expireTurn(game, Date.now());
    this.endLobbyIfOver(game);
    if (game.revision === revision) {
      this.schedule(game);
      return;
    }
    this.changed(game);
  }

  private forgetSwaps(lobby: Lobby, ...playerIds: string[]): void {
    lobby.swaps = lobby.swaps.filter(({ from, to }) => !playerIds.includes(from) && !playerIds.includes(to));
  }

  private trade(lobby: Lobby, a: LobbyPlayer, b: LobbyPlayer): void {
    [a.seat, b.seat] = [b.seat, a.seat];
    this.forgetSwaps(lobby, a.id, b.id);
  }

  private newBot(lobby: Lobby, seat: number): LobbyPlayer {
    const name = BOT_NAMES.find((each) => !lobby.players.some((player) => player.name === each)) ?? 'Bot';
    return { id: `bot-${randomUUID()}`, name, seat, isBot: true };
  }

  /** In an empty seat, or else in a bot's. */
  private seat(lobby: Lobby, player: { id: string; name: string }): void {
    const free = [0, 1, 2, 3].find((seat) => !lobby.players.some((each) => each.seat === seat));
    const bot = lobby.players.find((each) => each.isBot);
    const seat = free ?? bot?.seat;
    if (seat === undefined) throw new ConflictException('This lobby is full');
    // Kept in join order, so ownership always passes to whoever has waited longest.
    lobby.players = lobby.players.filter((each) => each.seat !== seat);
    lobby.players.push({ ...player, seat });
  }

  private removeFromLobby(gameId: string, playerId: string): void {
    const lobby = this.lobbyForGame(gameId);
    if (lobby?.players.some((player) => player.id === playerId)) this.leaveLobby(lobby.id, playerId);
  }

  /** ElBat7a may set `targetScore` (1000 or 2000) and `turnTimeoutSeconds` (integer, 10–300); other keys are rejected. */
  private parseGameConfig(config: Record<string, unknown>): { turnTimeoutMs: number; targetScore: TargetScore } {
    const { turnTimeoutSeconds: seconds, targetScore = 1000, ...unknown } = config;
    // ElBat7a sends its lobby-wide settings to every game; these two have no meaning here.
    const unknownKeys = Object.keys(unknown).filter((key) => key !== 'afkPreset' && key !== 'voteKickEnabled');
    if (unknownKeys.length > 0) throw new ConflictException(`Unsupported Belote configuration: ${unknownKeys.join(', ')}`);
    if (!TARGET_SCORES.includes(targetScore as TargetScore)) {
      throw new BadRequestException(`targetScore must be ${TARGET_SCORES.join(' or ')}`);
    }
    const { min, max } = TURN_TIMEOUT_LIMITS_SECONDS;
    if (seconds !== undefined && (!Number.isInteger(seconds) || (seconds as number) < min || (seconds as number) > max)) {
      throw new BadRequestException(`turnTimeoutSeconds must be an integer from ${min} to ${max}`);
    }
    return {
      turnTimeoutMs: seconds === undefined ? DEFAULT_TURN_TIMEOUT_MS : (seconds as number) * 1000,
      targetScore: targetScore as TargetScore,
    };
  }

  private throwRuleError(error: unknown): never {
    if (!(error instanceof Error)) throw error;
    switch (error.message) {
      case 'NOT_A_PLAYER':
        throw new ForbiddenException('Player is not part of this match');
      case 'ILLEGAL_BID':
        throw new ConflictException('That bid is not allowed now');
      case 'BID_NEEDS_BELOTE':
        throw new ConflictException('Bidding 170 or 180 takes the king and queen of that suit');
      case 'ILLEGAL_CARD':
        throw new ConflictException('You cannot play that card');
      case 'CANNOT_ROLL':
        throw new ConflictException('You are not rolling now');
      case 'CANNOT_CLAIM':
        throw new ConflictException('You can only claim the rest when you lead, with at least two cards');
      case 'BID_PAUSE':
        throw new ConflictException('Wait a moment: the last bid can still get a contré');
      case 'NOT_YOUR_TURN':
        throw new ConflictException('It is not your turn');
      case 'WRONG_PHASE':
        throw new ConflictException('That is not possible at this point of the hand');
      case 'SUSPENDED':
        throw new ConflictException('You are away from the table; resume first');
      case 'GAME_OVER':
        throw new ConflictException('The game is over');
      default:
        throw error;
    }
  }

  private getGame(gameId: string): GameState {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundException('Game instance not found');
    return game;
  }

  /** Reopen an ENDED lobby with the owner plus everyone who pressed Ready. */
  private restartLobby(lobby: Lobby) {
    lobby.players = lobby.players.filter((player) => player.isBot || player.id === lobby.ownerId || lobby.ready.includes(player.id));
    lobby.ready = [];
    lobby.status = 'WAITING';
  }

  private endLobbyIfOver(game: GameState) {
    const lobby = this.lobbyForGame(game.gameId);
    if (game.phase !== 'GAME_OVER' || !lobby || lobby.gameId !== game.gameId) return;
    lobby.status = 'ENDED';
    lobby.previousGameId = lobby.gameId;
    lobby.ready = [];
    delete lobby.gameId;
    // Only the owner can restart, so an owner who is away hands over to the earliest joiner who is here.
    const isAway = (id: string) => game.players.find((player) => player.id === id)?.suspendedAt !== undefined;
    if (isAway(lobby.ownerId)) lobby.ownerId = lobby.players.find((player) => !player.isBot && !isAway(player.id))?.id ?? lobby.ownerId;
  }

  private lobbyForGame(gameId: string): Lobby | undefined {
    for (const lobby of this.lobbies.values()) {
      if (lobby.gameId === gameId || lobby.previousGameId === gameId) return lobby;
    }
    return undefined;
  }

  private getLobbyRecord(lobbyId: string) {
    const lobby = this.lobbies.get(lobbyId);
    if (!lobby) throw new NotFoundException('Lobby not found');
    return lobby;
  }

  private lobbyView(lobby: Lobby) {
    return {
      id: lobby.id,
      ownerId: lobby.ownerId,
      maxPlayers: PLAYERS,
      targetScore: lobby.targetScore,
      isPrivate: lobby.passcode !== undefined,
      players: inSeatOrder(lobby),
      swaps: lobby.swaps,
      status: lobby.status,
      ...(lobby.gameId ? { gameId: lobby.gameId } : {}),
    };
  }
}
