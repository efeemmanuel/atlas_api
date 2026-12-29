import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { DELIVERS, Delivers } from '../settings/entities/organisation-settings.entity';
import { PASSWORD_MESSAGE, PASSWORD_RULE } from '../auth/dto/auth.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class StartSignUpDto {
  @ApiPropertyOptional({ enum: DELIVERS, description: 'Whose goods they deliver: of clients, or their own' }) @IsOptional() @IsIn([...DELIVERS], { message: 'Say what you deliver.' })
  delivers?: Delivers;
  @ApiProperty({ example: 'Adebayo Dispatch' }) @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter the name of your business.' })
  businessName: string;
  @ApiProperty({ example: 'Amaka Eze' }) @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter your name.' })
  fullName: string;
  @ApiProperty({ example: 'amaka@adebayodispatch.com' }) @Transform(trimLower) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email: string;
  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @Transform(trim) @MaxLength(30)
  phone?: string;
  @ApiProperty({ description: PASSWORD_MESSAGE }) @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;
  @ApiPropertyOptional({ description: 'The version of the terms they ticked, when there are terms' }) @IsOptional() @IsInt() @Min(0)
  termsVersion?: number;
}

export class ConfirmSignUpDto {
  @ApiProperty({ example: '482913' }) @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value)) @Matches(/^\d{6}$/, { message: 'Enter the 6 digits from the email.' })
  code: string;
  @ApiPropertyOptional({ example: 'Chrome on Android', description: 'Added by the web app' }) @IsOptional() @IsString() @MaxLength(60)
  deviceName?: string;
}

export class SignUpSettingsDto {
  @ApiProperty() @IsBoolean()
  open: boolean;
  @ApiProperty() @IsBoolean()
  approveFirst: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID()
  planId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'AI questions a month without a plan. Null = no limit' }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000)
  maxQuestions?: number | null;
}
