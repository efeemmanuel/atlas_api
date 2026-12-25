/** Request DTOs for integrations. Which keys each provider needs is checked in the service. */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class SaveIntegrationDto {
  @ApiPropertyOptional({ example: { fromEmail: 'noreply@chifoods.com', fromName: 'Chi Foods' } })
  @IsOptional() @IsObject()
  settings?: Record<string, string>;

  @ApiPropertyOptional({ example: { token: 'your-key' }, description: 'Leave out to keep the saved keys' })
  @IsOptional() @IsObject()
  secrets?: Record<string, string>;

  @ApiPropertyOptional({ description: 'For an AI: the version of the words about what goes to it, once somebody ticked the box' })
  @IsOptional() @IsInt() @Min(0)
  agreed?: number;
}

export class TestIntegrationDto {
  @ApiPropertyOptional({ example: '08031234567', description: 'Email: defaults to your own address. SMS: required' })
  @IsOptional() @IsString() @MaxLength(200)
  to?: string;
}
