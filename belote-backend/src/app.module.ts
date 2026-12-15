import { Module } from '@nestjs/common';
import { AuthService } from './auth/auth.service';
import { InternalAuthGuard } from './auth/internal-auth.guard';
import { PlayerAuthGuard } from './auth/player-auth.guard';
import { DevGameController, GameController } from './game/game.controller';
import { GameGateway } from './game/game.gateway';
import { GameService } from './game/game.service';
import { PlatformSyncService } from './platform/platform-sync.service';

@Module({
  controllers: [GameController, DevGameController],
  providers: [AuthService, InternalAuthGuard, PlayerAuthGuard, GameGateway, GameService, PlatformSyncService],
})
export class AppModule {}
