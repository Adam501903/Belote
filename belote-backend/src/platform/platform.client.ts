import { createHmac } from 'node:crypto';

/**
 * ElBat7a's internal HMAC: hex HMAC-SHA256 of `${timestamp}.${JSON.stringify(body)}`, timestamp in Unix ms.
 * The exact string that was signed is the one sent, so sender and receiver see the same JSON.
 */
export function signInternalRequest(body: unknown, secret: string, timestamp = Date.now().toString()) {
  const payload = JSON.stringify(body);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return {
    payload,
    headers: {
      'Content-Type': 'application/json',
      'x-internal-timestamp': timestamp,
      'x-internal-signature': signature,
    },
  };
}

export type PlatformResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; retryable: boolean; error: string };

/** Signed, time-limited POSTs to ElBat7a. Never throws: failures come back classified as retryable or not. */
export class PlatformClient {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
    private readonly timeoutMs: number,
  ) {}

  async post(path: string, body: object, idempotencyKey?: string): Promise<PlatformResult> {
    const { payload, headers } = signInternalRequest(body, this.secret);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: idempotencyKey ? { ...headers, 'x-idempotency-key': idempotencyKey } : headers,
        body: payload,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // Network failure or timeout. The platform may still have accepted it, so retries resend the identical body.
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : String(error);
      return { ok: false, retryable: true, error: `request failed: ${reason}` };
    }
    const text = await response.text().catch(() => '');
    let parsed: unknown = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (response.ok) return { ok: true, status: response.status, body: parsed };
    // 5xx, 408 and 429 are temporary; any other 4xx means the request itself is wrong and needs an operator.
    const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
    return { ok: false, retryable, error: `HTTP ${response.status}: ${text.slice(0, 200)}` };
  }
}
