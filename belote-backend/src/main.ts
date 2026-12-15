import 'reflect-metadata';
import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { GameService } from './game/game.service';
import { getCorsOrigins } from './config/cors';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  }));
  app.enableCors({ origin: getCorsOrigins() });
  app.getHttpAdapter().get('/health/live', (_request, response) => response.status(200).json({ status: 'ok' }));
  const games = app.get(GameService);
  // Not ready once shutdown starts, so a load balancer stops sending new games before the process exits.
  app.getHttpAdapter().get('/health/ready', (_request, response) => {
    const ready = games.isReady();
    response.status(ready ? 200 : 503).json({ ready });
  });
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3020), '0.0.0.0');
}

void bootstrap();
