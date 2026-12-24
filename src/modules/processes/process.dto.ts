import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsDay } from '../billing/days';
import { LINK_TYPES, LinkType, Moment, MOMENT_KEYS } from './process.entity';
import { GOODS_KEYS, GoodsKind } from './goods.entity';
import { TEMPLATES } from './templates';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);
const given = (_: unknown, v: unknown) => v !== null;

export class StepDto {
  @ApiProperty({ example: 'Pick and pack' })
  @IsString() @MinLength(2, { message: 'Give every step a name.' }) @MaxLength(100) @Transform(trim)
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  help?: string | null;

  @ApiPropertyOptional({ description: 'How long it should take' }) @IsOptional() @ValidateIf(given) @IsInt() @Min(1) @Max(525_600)
  minutes?: number | null;

  @ApiPropertyOptional({ enum: MOMENT_KEYS, description: 'What finishes it by itself' }) @IsOptional() @ValidateIf(given) @IsIn(MOMENT_KEYS)
  doneWhen?: Moment | null;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  needsCheck?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  shared?: boolean;

  @ApiPropertyOptional({ enum: GOODS_KEYS, description: 'Goods are counted at this step, and somebody else approves the count' }) @IsOptional() @ValidateIf(given) @IsIn(GOODS_KEYS)
  goods?: GoodsKind | null;
}

export class SaveProcessDto {
  @ApiProperty({ example: 'Order to delivery' })
  @IsString() @MinLength(2, { message: 'Give the process a name.' }) @MaxLength(120) @Transform(trim)
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  description?: string | null;

  @ApiPropertyOptional({ description: 'What changed and why' }) @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  note?: string | null;

  @ApiProperty({ type: [StepDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one step.' }) @ArrayMaxSize(30, { message: 'A process can have 30 steps at most.' }) @ValidateNested({ each: true }) @Type(() => StepDto)
  steps: StepDto[];
}

export class DecideDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  note?: string | null;
}
export class ActiveDto {
  @ApiProperty() @IsBoolean()
  isActive: boolean;
}

export class ListProcessesQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ enum: ['ready', 'plain', 'waiting', 'off'], description: 'plain: ready, and without goods to count' }) @IsOptional() @IsIn(['ready', 'plain', 'waiting', 'off'])
  show?: 'ready' | 'plain' | 'waiting' | 'off';

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class GoodsDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1e10)
  planned: number;
}
export class LinkDto {
  @ApiProperty({ enum: LINK_TYPES }) @IsIn(LINK_TYPES)
  recordType: LinkType;

  @ApiProperty() @IsUUID()
  recordId: string;
}

export class RecordsQuery {
  @ApiProperty({ enum: LINK_TYPES }) @IsIn(LINK_TYPES)
  type: LinkType;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ default: 30, maximum: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30)
  limit: number = 30;
}

/** What a plan is about: enough to work out what it needs. */
export class EstimateDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  processId?: string;

  @ApiPropertyOptional({ enum: TEMPLATES.map((t) => t.key), description: 'A ready-made process, used as Atlas wrote it' }) @IsOptional() @IsIn(TEMPLATES.map((t) => t.key))
  template?: string;

  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiPropertyOptional({ description: 'Left out or today: now' }) @IsOptional() @ValidateIf(given) @IsDay()
  startsOn?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsDay()
  dueOn?: string | null;

  @ApiPropertyOptional({ type: [GoodsDto], description: 'Left out: taken from the linked order, shipment or transfer' })
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => GoodsDto)
  goods?: GoodsDto[];

  @ApiPropertyOptional({ type: [LinkDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => LinkDto)
  links?: LinkDto[];
}

export class StartRunDto extends EstimateDto {
  @ApiProperty({ example: 'Rice for Mama Ngozi' }) @IsString() @MinLength(2, { message: 'Give the process a name.' }) @MaxLength(150) @Transform(trim)
  title: string;

  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsUUID()
  locationId?: string | null;

  @ApiPropertyOptional({ enum: ['bought', 'made', 'stock'], description: 'Where the goods of a process come from' }) @IsOptional() @IsIn(['bought', 'made', 'stock'])
  comesFrom?: 'bought' | 'made' | 'stock';

  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsUUID()
  supplierPartnerId?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsInt() @Min(1) @Max(1000)
  plannedVehicles?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(blankToNull)
  note?: string | null;
}
/** The branch, the process and the links stay; those have their own buttons. */
export class ChangeRunDto extends OmitType(StartRunDto, ['processId', 'template', 'branchId', 'links'] as const) {}

export class WaysQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;
  @ApiPropertyOptional({ default: 30, maximum: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30)
  limit: number = 30;
}

export class PlacesQuery extends WaysQuery {
  @ApiPropertyOptional({ enum: ['true'], description: 'Only where this person may start a process' }) @IsOptional() @IsIn(['true'])
  mine?: 'true';
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

export const STEP_ACTIONS = ['done', 'check', 'send_back', 'skip', 'reopen', 'problem', 'solved', 'note'] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];
export class StepActionDto {
  @ApiProperty({ enum: STEP_ACTIONS }) @IsIn(STEP_ACTIONS)
  action: StepAction;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  note?: string | null;
}
export class CancelRunDto {
  @ApiProperty() @IsString() @MinLength(2, { message: 'Say why.' }) @MaxLength(500) @Transform(trim)
  reason: string;
}

export const RUN_VIEWS = ['open', 'to_count', 'to_approve', 'planned', 'running', 'late', 'problem', 'checking', 'done', 'cancelled'] as const;
export class ListRunsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ enum: RUN_VIEWS }) @IsOptional() @IsIn(RUN_VIEWS)
  show?: (typeof RUN_VIEWS)[number];

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  processId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ enum: LINK_TYPES }) @IsOptional() @IsIn(LINK_TYPES)
  recordType?: LinkType;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  recordId?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
export class RunSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}
