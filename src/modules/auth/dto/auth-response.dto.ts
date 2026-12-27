/**
 * Response shapes, used only so Swagger can show what each endpoint returns.
 * Secrets are removed by @Exclude() on the entities, not here.
 */
import { ApiProperty } from '@nestjs/swagger';

class UserDoc {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() email: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ nullable: true, type: String }) phone: string | null;
  @ApiProperty({ enum: ['active', 'invited', 'deactivated'] }) status: string;
  @ApiProperty() isOwner: boolean;
}

class TenantDoc {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
  @ApiProperty({ example: 'NG' }) country: string;
  @ApiProperty({ enum: ['active', 'suspended'] }) status: string;
}

export class AuthTokensResponse {
  @ApiProperty({ description: 'Short-lived JWT. Send as "Authorization: Bearer <token>".' }) accessToken: string;
  @ApiProperty({ description: 'Use with POST /auth/refresh to get a new access token.' }) refreshToken: string;
  @ApiProperty({ example: 'Bearer' }) tokenType: string;
}

export class AuthResponse extends AuthTokensResponse {
  @ApiProperty({ type: UserDoc }) user: UserDoc;
  @ApiProperty({ type: TenantDoc }) tenant: TenantDoc;
  @ApiProperty({ required: false, description: 'The key of a new phone or computer: send it as `device` next time' }) device?: string;
}

export class MeResponse {
  @ApiProperty({ type: UserDoc }) user: UserDoc;
  @ApiProperty({ type: TenantDoc }) tenant: TenantDoc;
  @ApiProperty({ description: 'A platform admin working inside this business' }) platform: boolean;
}

export class MessageResponse {
  @ApiProperty() message: string;
}
