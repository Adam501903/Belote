import 'dotenv/config';
import { createHmac } from 'node:crypto';

const secret = process.env.INTERNAL_API_SECRET;
if (!secret) throw new Error('Set INTERNAL_API_SECRET in belote-backend/.env first.');
if (process.env.NODE_ENV === 'production') throw new Error('The development launcher is disabled in production.');

async function main(): Promise<void> {
  const argument = process.argv.find((value) => value.startsWith('--players='))?.slice('--players='.length);
  const players = (argument ?? 'north=North,east=East,south=South,west=West')
    .split(',')
    .map((entry) => {
      const [id, ...nameParts] = entry.split('=');
      const name = nameParts.join('=').trim();
      if (!id || !name) throw new Error('Player format: --players=player-id=Player Name[,other-id=Other Name]');
      return { id: id.trim(), name };
    });
  const matchId = Number(process.env.DEV_MATCH_ID ?? Date.now());
  const body = { matchId, players, allowSpectating: false, gameConfig: {} };
  const timestamp = Date.now().toString();
  const signature = createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(body)}`).digest('hex');
  const origin = process.env.GAME_BACKEND_URL_DEV ?? 'http://localhost:3020';
  const response = await fetch(`${origin}/api/games/initialize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-timestamp': timestamp,
      'x-internal-signature': signature,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Initialize failed with HTTP ${response.status}: ${await response.text()}`);
  const result = await response.json() as { data: { gameId: string; matchId: number } };
  console.log(`Match ${result.data.matchId} created.`);
  console.log(`Game ID: ${result.data.gameId}`);
  console.log(`Backend: ${origin}`);
  console.log('For local development only, player tokens are dev:<player-id>.');
}

void main();
