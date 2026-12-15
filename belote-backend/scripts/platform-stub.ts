/**
 * Local stand-in for the ElBat7a platform's lifecycle endpoints (development and tests only).
 * It verifies the internal HMAC exactly like the platform, records every call, answers with realistic bodies,
 * and can simulate failures. Routes under /_stub are stub-only controls, not platform endpoints.
 *
 *   npm run platform:stub                 # listens on PLATFORM_STUB_PORT or 3000
 *   curl localhost:3000/_stub/calls       # what the game backend sent
 *   curl -X POST localhost:3000/_stub/mode -d '{"mode":"fail","failFirst":3}'
 */
import 'dotenv/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

/**
 * ok: answer normally. fail: HTTP 500. reject: HTTP 400. timeout: answer after 30 s.
 * lose-response: accept and record the call, then drop the connection, so the sender never sees the answer.
 */
export type StubMode = 'ok' | 'fail' | 'reject' | 'timeout' | 'lose-response';

export interface RecordedCall {
  path: string;
  body: unknown;
  signatureValid: boolean;
  /** An identical path+body arrived before: a retry, which the real platform must deduplicate. */
  duplicate: boolean;
  answeredWith: number | 'dropped';
  at: string;
}

export interface PlatformStub {
  url: string;
  calls: RecordedCall[];
  /** With failFirst, only the next N calls behave as `mode` (`ok` meaning HTTP 500); after that, calls succeed. */
  setMode(mode: StubMode, failFirst?: number): void;
  close(): Promise<void>;
}

const ROUTES: Array<[RegExp, (path: string, body: Record<string, unknown>) => unknown]> = [
  [/^\/game-sessions\/game-heartbeat\/bulk$/, (_path, body) => ({ success: true, refreshed: (body.gameBackendIds as unknown[] | undefined)?.length ?? 0 })],
  [/^\/matches\/(\d+)\/finish$/, (path) => ({ message: 'Match finished', match: { id: Number(path.split('/')[2]), status: 'FINISHED' } })],
  [/^\/game-sessions\/end$/, () => ({ success: true })],
  [/^\/game-sessions\/player-exit$/, () => ({ success: true })],
  [/^\/matches\/player-exit$/, () => ({ success: true })],
];

export function startPlatformStub(options: { secret: string; port?: number; mode?: StubMode }): Promise<PlatformStub> {
  let mode: StubMode = options.mode ?? 'ok';
  // With failFirst > 0, only the next N calls use `mode` (plain `ok` then means fail); later calls succeed.
  let failuresLeft = 0;
  let limited = false;
  const calls: RecordedCall[] = [];

  const verify = (request: IncomingMessage, raw: string): boolean => {
    const timestamp = request.headers['x-internal-timestamp'];
    const signature = request.headers['x-internal-signature'];
    if (typeof timestamp !== 'string' || typeof signature !== 'string' || !/^\d{13}$/.test(timestamp)) return false;
    if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000) return false;
    const expected = Buffer.from(createHmac('sha256', options.secret).update(`${timestamp}.${raw}`).digest('hex'), 'hex');
    const supplied = Buffer.from(signature, 'hex');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  };

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  };

  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => {
      const path = (request.url ?? '/').split('?')[0];
      if (path === '/_stub/calls') return send(response, 200, calls);
      if (path === '/_stub/mode' && request.method === 'POST') {
        const next = JSON.parse(raw || '{}') as { mode?: StubMode; failFirst?: number };
        mode = next.mode ?? mode;
        failuresLeft = next.failFirst ?? 0;
        limited = failuresLeft > 0;
        return send(response, 200, { mode, failFirst: failuresLeft });
      }
      if (path === '/_stub/reset' && request.method === 'POST') {
        calls.length = 0;
        return send(response, 200, { reset: true });
      }
      const route = ROUTES.find(([pattern]) => pattern.test(path));
      if (request.method !== 'POST' || !route) return send(response, 404, { message: `Not a platform route: ${path}` });

      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw || '{}') as Record<string, unknown>;
      } catch {
        return send(response, 400, { message: 'Invalid JSON' });
      }
      const signatureValid = verify(request, raw);
      const duplicate = calls.some((call) => call.path === path && JSON.stringify(call.body) === JSON.stringify(body));
      const call: RecordedCall = { path, body, signatureValid, duplicate, answeredWith: 200, at: new Date().toISOString() };
      calls.push(call);
      if (!signatureValid) {
        call.answeredWith = 401;
        return send(response, 401, { message: 'Invalid internal signature' });
      }
      let effective: StubMode = mode;
      if (limited) {
        effective = failuresLeft > 0 ? (mode === 'ok' ? 'fail' : mode) : 'ok';
        if (failuresLeft > 0) failuresLeft -= 1;
      }
      switch (effective) {
        case 'fail':
          call.answeredWith = 500;
          return send(response, 500, { message: 'Simulated platform failure' });
        case 'reject':
          call.answeredWith = 400;
          return send(response, 400, { message: 'Simulated validation error' });
        case 'timeout':
          call.answeredWith = 200;
          setTimeout(() => send(response, 200, route[1](path, body)), 30_000).unref();
          return;
        case 'lose-response':
          call.answeredWith = 'dropped';
          request.socket.destroy();
          return;
        default:
          return send(response, 200, route[1](path, body));
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        calls,
        setMode: (next, failFirst = 0) => {
          mode = next;
          failuresLeft = failFirst;
          limited = failFirst > 0;
        },
        close: () => new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}

if (require.main === module) {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) throw new Error('Set INTERNAL_API_SECRET in belote-backend/.env first.');
  if (process.env.NODE_ENV === 'production') throw new Error('The platform stub is for development only.');
  void startPlatformStub({ secret, port: Number(process.env.PLATFORM_STUB_PORT ?? 3000) }).then((stub) => {
    console.log(`Platform stub listening on ${stub.url}`);
    console.log(`Point the backend at it with PLATFORM_URL_DEV=${stub.url}`);
    setInterval(() => undefined, 1 << 30);
  });
}
