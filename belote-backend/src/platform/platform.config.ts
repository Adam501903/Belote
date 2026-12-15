export const PLATFORM_CONFIG = Symbol('PLATFORM_CONFIG');

export interface PlatformConfig {
  /** ElBat7a base URL (no `/api` prefix). Reporting is disabled when unset outside production. */
  baseUrl?: string;
  secret?: string;
  heartbeatMs: number;
  requestTimeoutMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
  maxAttempts: number;
}

const positive = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** CURRENT_ENV picks the platform URL (`prod` → PLATFORM_URL_PROD, otherwise PLATFORM_URL_DEV), as in ElBat7a. */
export function loadPlatformConfig(env: NodeJS.ProcessEnv = process.env): PlatformConfig {
  const baseUrl = env.CURRENT_ENV === 'prod' ? env.PLATFORM_URL_PROD : env.PLATFORM_URL_DEV;
  return {
    baseUrl: baseUrl?.replace(/\/+$/, '') || undefined,
    secret: env.INTERNAL_API_SECRET || undefined,
    heartbeatMs: positive(env.PLATFORM_HEARTBEAT_MS, 30_000),
    requestTimeoutMs: positive(env.PLATFORM_REQUEST_TIMEOUT_MS, 5_000),
    retryBaseMs: positive(env.PLATFORM_RETRY_BASE_MS, 1_000),
    retryMaxMs: positive(env.PLATFORM_RETRY_MAX_MS, 5 * 60_000),
    maxAttempts: positive(env.PLATFORM_MAX_ATTEMPTS, 10),
  };
}
