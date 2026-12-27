import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  Length,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { BidInput, Rank, Suit, TARGET_SCORES, TargetScore } from '../domain/belote';

export class InitializePlayerDto {
  @IsString()
  @Length(1, 128)
  id!: string;

  @IsString()
  @Length(1, 48)
  name!: string;

  @IsOptional()
  @IsString()
  @Length(1, 128)
  avatar?: string;

  @IsOptional()
  @IsBoolean()
  isBot?: boolean;

  /** ElBat7a's mark for a bot. Both levels play the same. */
  @IsOptional()
  @IsIn(['normal', 'hard'])
  botDifficulty?: 'normal' | 'hard';
}

export class InitializeGameDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  matchId!: number;

  @ArrayMinSize(4)
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => InitializePlayerDto)
  players!: InitializePlayerDto[];

  @IsOptional()
  @IsBoolean()
  allowSpectating?: boolean;

  @IsOptional()
  @Matches(/^\d{1,20}$/)
  idempotencyKey?: string;

  @IsOptional()
  @IsObject()
  gameConfig?: Record<string, unknown>;
}

export class CreateLobbyDto {
  @IsString()
  @Length(1, 128)
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  playerId!: string;

  @IsString()
  @Length(1, 48)
  name!: string;

  @IsOptional()
  @IsIn(TARGET_SCORES)
  targetScore?: TargetScore;

  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;
}

export class JoinLobbyDto {
  @IsString()
  @Length(1, 128)
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  playerId!: string;

  @IsString()
  @Length(1, 48)
  name!: string;

  @IsOptional()
  @Matches(/^\d{4}$/)
  passcode?: string;
}

export class LobbyPlayerDto {
  @IsString()
  @Length(1, 128)
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  playerId!: string;
}

export class ChooseSeatDto extends LobbyPlayerDto {
  @IsIn([0, 1, 2, 3])
  seat!: number;
}

export class AnswerSwapDto extends LobbyPlayerDto {
  @IsString()
  @Length(1, 128)
  from!: string;

  @IsBoolean()
  accept!: boolean;
}

export class CommandDto {
  @IsString()
  @Length(8, 80)
  @Matches(/^[A-Za-z0-9_-]+$/)
  actionId!: string;

  @IsInt()
  @Min(0)
  expectedRevision!: number;
}

const SUITS: readonly Suit[] = ['spades', 'hearts', 'clubs', 'diamonds'];
const RANKS: readonly Rank[] = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

/** The rules check which bids are legal; this only checks the shape. */
export class BidDto extends CommandDto {
  @IsIn(['pass', 'bid', 'contre', 'surcontre'])
  kind!: BidInput['kind'];

  @ValidateIf((bid: BidDto) => bid.kind === 'bid')
  @IsInt()
  points?: number;

  @ValidateIf((bid: BidDto) => bid.kind === 'bid')
  @IsIn(SUITS)
  suit?: Suit;
}

export function toBid({ kind, points, suit }: BidDto): BidInput {
  return kind === 'bid' ? { kind, points: points!, suit: suit! } : { kind };
}

export class PlayCardDto extends CommandDto {
  @IsIn(SUITS)
  suit!: Suit;

  @IsIn(RANKS)
  rank!: Rank;
}

export class AbandonDto {
  @IsString()
  @Length(1, 128)
  playerId!: string;

  /** ElBat7a sends none. */
  @IsOptional()
  @IsIn(['ABANDON', 'AFK_KICK', 'DISCONNECT'])
  reason?: string;
}
