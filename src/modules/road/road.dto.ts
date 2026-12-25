import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Reason, REASONS, Report, REPORTS, Tell, TELLS } from './road.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ZoneDto {
  @ApiProperty({ example: 'Lokoja junction' }) @IsString() @Transform(trim) @Length(2, 100, { message: 'Give the zone a name of 2 to 100 letters.' }) name: string;
  @ApiProperty({ description: 'A place loads should stay out of' }) @IsBoolean() danger: boolean;
  @ApiProperty({ example: 7.8023 }) @IsLatitude({ message: 'Choose the place on the map.' }) latitude: number;
  @ApiProperty({ example: 6.7333 }) @IsLongitude({ message: 'Choose the place on the map.' }) longitude: number;
  @ApiProperty({ example: 500, description: 'Metres' }) @IsInt() @Min(100, { message: 'A zone is at least 100 metres wide: phones are not exact enough for less.' }) @Max(20_000, { message: 'A zone can be 20 km at most.' }) radiusM: number;
  @ApiProperty({ enum: TELLS }) @IsIn([...TELLS]) tell: Tell;
  @ApiPropertyOptional({ description: 'Null = for every branch' }) @ValidateIf((o) => o.branchId !== null && o.branchId !== undefined) @IsUUID() branchId?: string | null;
}

export class HandleDto {
  @ApiProperty({ example: 'Called Musa. A tyre was changed and he drives on.' }) @IsString() @Transform(trim) @Length(3, 300, { message: 'Write in a few words what was done.' }) note: string;
}

export class ReportDto {
  @ApiProperty({ enum: ['sos', ...REPORTS] }) @IsIn(['sos', ...REPORTS]) kind: 'sos' | Report;
  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(300) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsLatitude() latitude?: number;
  @ApiPropertyOptional() @IsOptional() @IsLongitude() longitude?: number;
}

export class AnswerDto {
  @ApiProperty({ enum: REASONS }) @IsIn([...REASONS]) reason: Reason;
  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(300) note?: string;
}
