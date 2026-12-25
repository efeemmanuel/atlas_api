import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsLatitude, IsLongitude, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { CountAt, POINT_KINDS, PointKind } from './waybill.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PaperDto {
  @ApiProperty({ example: 'Packing list' }) @IsString() @IsNotEmpty({ message: 'Give each paper a name.' }) @MaxLength(80) @Transform(trim) name: string;
  @ApiProperty() @IsBoolean() onBoard: boolean;
  @ApiPropertyOptional({ example: 'C-20418' }) @IsOptional() @IsString() @MaxLength(60) @Transform(trim) number?: string | null;
}
/** Left out = stays as it is. */
export class WaybillDto {
  @ApiPropertyOptional({ example: 28000 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(1e9) weightKg?: number | null;
  @ApiPropertyOptional({ example: 12000000 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e12) declaredValue?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string | null;
  @ApiPropertyOptional({ description: "Starts the list of papers with the business's own" }) @IsOptional() @IsBoolean() crossesBorder?: boolean;
  @ApiPropertyOptional({ type: [PaperDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique((p: PaperDto) => p.name?.toLowerCase(), { message: 'Each paper needs its own name.' }) @ValidateNested({ each: true }) @Type(() => PaperDto) papers?: PaperDto[];
}
export class PointDto {
  @ApiPropertyOptional({ description: 'One that is there already' }) @IsOptional() @IsUUID() id?: string;
  @ApiProperty({ example: 'Lokoja' }) @IsString() @IsNotEmpty({ message: 'Give each checkpoint a name.' }) @MaxLength(80) @Transform(trim) name: string;
  @ApiProperty({ enum: POINT_KINDS }) @IsIn(POINT_KINDS) kind: PointKind;
  @ApiPropertyOptional() @IsOptional() @IsLatitude() latitude?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsLongitude() longitude?: number | null;
}
export class PointsDto {
  @ApiProperty({ type: [PointDto], description: 'All of them, in order' }) @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => PointDto) points: PointDto[];
}
export class PassDto {
  @ApiPropertyOptional({ default: true, description: 'false takes it back' }) @IsOptional() @IsBoolean() passed?: boolean;
  @ApiPropertyOptional({ example: 'Weighed: 28.4 tons' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
export class CountedLineDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(1e9) quantity: number;
}
export class CountDto {
  @ApiProperty({ enum: ['loading', 'unloading'] }) @IsIn(['loading', 'unloading']) at: CountAt;
  @ApiProperty({ type: [CountedLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CountedLineDto) lines: CountedLineDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
