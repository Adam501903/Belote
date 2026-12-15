# Belote backend

NestJS and Socket.IO server that owns the rules, cards and clock. Node.js 22+. See the [main README](../README.md) to run it.

- `npm run start:dev`: run and reload on changes.
- `npm run dev:launch -- --players=n=North,e=East,s=South,w=West`: create a signed match without the lobby.
- `npm run platform:stub`: a local stand-in for ElBat7a on port 3000; `curl localhost:3000/_stub/calls` shows what was reported.
- `UPDATE_FIXTURES=1 npm test`: regenerate `docs/fixtures/` after a protocol change.

Games and lobbies live in memory and are lost on restart. Production needs Firebase credentials, `INTERNAL_API_SECRET` and `PLATFORM_URL_PROD`, and refuses to start without them.
