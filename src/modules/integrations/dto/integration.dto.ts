/** Request DTOs for integrations. Which keys each provider needs is checked in the service. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveIntegrationDto {
  @ApiProperty({ example: 'zeptomail', description: 'See GET /integrations/providers' })
  @IsString() @MaxLength(30)
  provider: string;

  @ApiPropertyOptional({ example: { fromEmail: 'noreply@chifoods.com', fromName: 'Chi Foods' } })
  @IsOptional() @IsObject()
  settings?: Record<string, string>;

  @ApiPropertyOptional({ example: { token: 'your-key' }, description: 'Leave out to keep the saved keys (when the provider is unchanged)' })
  @IsOptional() @IsObject()
  secrets?: Record<string, string>;
}

export class TestIntegrationDto {
  @ApiPropertyOptional({ example: '08031234567', description: 'Email: defaults to your own address. SMS: required' })
  @IsOptional() @IsString() @MaxLength(200)
  to?: string;
}
