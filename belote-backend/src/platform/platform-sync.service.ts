import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { GameService, LeftPlayer, PlatformGameSummary } from '../game/game.service';
import { PlatformClient } from './platform.client';
import { loadPlatformConfig, PLATFORM_CONFIG, PlatformConfig } from './platform.config';

type Step = 'match-finish' | 'session-end' | 'session-player-exit' | 'match-player-exit';

interface DeliveryJob {
  id: string;
  gameId: string;
  matchId: number;
  step: Step;
  path: string;
  /** Frozen when the job is created; every retry resends exactly this. */
  body: object;
  status: 'pending' | 'exhausted';
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  createdAt: number;
}

export type MatchResult = {
  userUid: string;
  result: 'win' | 'lose';
  score: number;
  placement: number;
  teamId: string;
  exitReason?: 'ABANDON';
};

/** Partners share their team's result, score and place, except that a player who left always loses. */
export function matchResults(players: PlatformGameSummary['players']): MatchResult[] {
  return players.map(({ id, team, won, left, score }) => ({
    userUid: id,
    result: won ? 'win' : 'lose',
    score,
    placement: won ? 1 : 2,
    teamId: `team-${team + 1}`,
    ...(left && { exitReason: 'ABANDON' }),
  }));
}

/**
 * Reports platform matches' lifecycle to ElBat7a: heartbeat, player exits, match finish and session end.
 * Each delivery is an independent job in an in-memory outbox, retried with exponential backoff and jitter.
 * The store is process memory (documented nonrecoverable policy): pending deliveries are lost on restart.
 */
@Injectable()
export class PlatformSyncService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(PlatformSyncService.name);
  private readonly config: PlatformConfig;
  private readonly client?: PlatformClient;
  /** Pending and exhausted jobs only; delivered ones are counted and dropped so memory stays bounded. */
  private jobs: DeliveryJob[] = [];
  private deliveredCount = 0;
  /** Games whose final outcome was already frozen and queued, so it is never settled twice. */
  private readonly settled = new Set<string>();
  private heartbeat?: NodeJS.Timeout;
  private pumpTimer?: NodeJS.Timeout;
  private pumping = false;
  private stopped = false;

  constructor(
    private readonly games: GameService,
    @Optional() @Inject(PLATFORM_CONFIG) config?: PlatformConfig,
  ) {
    this.config = config ?? loadPlatformConfig();
    if (this.config.baseUrl && this.config.secret) {
      this.client = new PlatformClient(this.config.baseUrl, this.config.secret, this.config.requestTimeoutMs);
    } else if (process.env.NODE_ENV === 'production') {
      throw new Error('PLATFORM_URL_PROD (with CURRENT_ENV=prod) and INTERNAL_API_SECRET are required in production');
    }
  }

  get enabled(): boolean {
    return this.client !== undefined;
  }

  onApplicationBootstrap(): void {
    if (!this.client) {
      this.logger.warn('Platform reporting is disabled: set PLATFORM_URL_DEV and INTERNAL_API_SECRET to enable it.');
      return;
    }
    this.games.onGameChanged((gameId, left) => this.onGameChanged(gameId, left));
    this.heartbeat = setInterval(() => void this.sendHeartbeat(), this.config.heartbeatMs);
    this.heartbeat.unref();
  }

  beforeApplicationShutdown(): void {
    this.stopped = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.pumpTimer);
    const pending = this.jobs.filter((job) => job.status === 'pending').length;
    if (pending > 0) this.logger.error(`Shutting down with ${pending} undelivered platform reports; reconcile them manually.`);
  }

  /** For operators: what is waiting, what gave up, and how much was delivered. */
  report() {
    const view = (job: DeliveryJob) => ({
      id: job.id,
      gameId: job.gameId,
      matchId: job.matchId,
      step: job.step,
      path: job.path,
      attempts: job.attempts,
      lastError: job.lastError,
      createdAt: new Date(job.createdAt).toISOString(),
    });
    return {
      enabled: this.enabled,
      pending: this.jobs.filter((job) => job.status === 'pending').map(view),
      exhausted: this.jobs.filter((job) => job.status === 'exhausted').map(view),
      delivered: this.deliveredCount,
    };
  }

  /** Operator retry after fixing the cause: exhausted jobs go back in the queue with the same body. */
  retryExhausted(): { requeued: number } {
    const exhausted = this.jobs.filter((job) => job.status === 'exhausted');
    for (const job of exhausted) {
      job.status = 'pending';
      job.attempts = 0;
      job.nextAttemptAt = Date.now();
    }
    this.schedulePump();
    return { requeued: exhausted.length };
  }

  private onGameChanged(gameId: string, left: LeftPlayer[]): void {
    const summary = this.games.platformSummary(gameId);
    if (!summary) return;
    for (const { playerId, reason } of left) {
      this.enqueue(summary, 'session-player-exit', '/game-sessions/player-exit', { userId: playerId, reason });
      this.enqueue(summary, 'match-player-exit', '/matches/player-exit', {
        userUid: playerId,
        exitReason: reason,
        matchId: summary.matchId,
      });
    }
    if (summary.ended && !this.settled.has(gameId)) {
      this.settled.add(gameId);
      // The platform rates the match from these results, so statsAlreadyProcessed must stay false.
      this.enqueue(summary, 'match-finish', `/matches/${summary.matchId}/finish`, {
        results: matchResults(summary.players),
        statsAlreadyProcessed: false,
      });
      this.enqueue(summary, 'session-end', '/game-sessions/end', { gameBackendId: gameId });
    }
  }

  private enqueue(summary: PlatformGameSummary, step: Step, path: string, body: object): void {
    const now = Date.now();
    this.jobs.push({
      id: randomUUID(),
      gameId: summary.gameId,
      matchId: summary.matchId,
      step,
      path,
      body,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
    });
    this.schedulePump();
  }

  private async sendHeartbeat(): Promise<void> {
    const ids = this.games.activePlatformGameIds();
    if (!this.client || ids.length === 0) return;
    // Not queued: the next beat 30 s later is the retry.
    const result = await this.client.post('/game-sessions/game-heartbeat/bulk', { gameBackendIds: ids });
    if (!result.ok) this.logger.warn(`Heartbeat for ${ids.length} games failed: ${result.error}`);
  }

  private schedulePump(): void {
    if (this.stopped || this.pumping) return;
    clearTimeout(this.pumpTimer);
    const next = this.jobs
      .filter((job) => job.status === 'pending')
      .reduce((earliest, job) => Math.min(earliest, job.nextAttemptAt), Number.POSITIVE_INFINITY);
    if (next === Number.POSITIVE_INFINITY) return;
    this.pumpTimer = setTimeout(() => void this.pump(), Math.max(0, next - Date.now()));
    this.pumpTimer.unref();
  }

  /** Delivers due jobs one at a time; game play never waits on the platform. */
  private async pump(): Promise<void> {
    if (!this.client || this.pumping || this.stopped) return;
    this.pumping = true;
    try {
      for (;;) {
        const job = this.jobs.find((candidate) => candidate.status === 'pending' && candidate.nextAttemptAt <= Date.now());
        if (!job || this.stopped) break;
        await this.deliver(job);
      }
    } finally {
      this.pumping = false;
      this.schedulePump();
    }
  }

  private async deliver(job: DeliveryJob): Promise<void> {
    job.attempts += 1;
    const result = await this.client!.post(job.path, job.body, `${job.gameId}:${job.step}:${job.id}`);
    const valid = result.ok && (job.step !== 'match-finish' || this.isMatchFinishResponse(result.body));
    if (valid) {
      this.jobs = this.jobs.filter((candidate) => candidate !== job);
      this.deliveredCount += 1;
      return;
    }
    job.lastError = result.ok ? 'Unexpected response shape (expected { message, match })' : result.error;
    const retryable = !result.ok && result.retryable;
    if (!retryable || job.attempts >= this.config.maxAttempts) {
      job.status = 'exhausted';
      this.logger.error(`Platform ${job.step} for match ${job.matchId} needs reconciliation: ${job.lastError}`);
      return;
    }
    const backoff = Math.min(this.config.retryMaxMs, this.config.retryBaseMs * 2 ** (job.attempts - 1));
    job.nextAttemptAt = Date.now() + backoff * (0.5 + Math.random() * 0.5);
  }

  /** Match finish answers `{ message, match }`, not a `success` flag (guide §9). */
  private isMatchFinishResponse(body: unknown): boolean {
    return typeof body === 'object' && body !== null && 'match' in body;
  }
}
