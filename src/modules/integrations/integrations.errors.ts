/** Errors only integrations return. */
import { BadGatewayException, BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

export const IntegrationErrors = {
  unknownProvider: (kind: string, provider: string) =>
    new BadRequestException({ code: 'PROVIDER_UNKNOWN', message: `${provider} isn't a supported ${kind} provider.` }),
  fieldRequired: (field: string) => new BadRequestException({ code: 'FIELD_REQUIRED', message: `${field} is required for this provider.` }),
  unknownField: (field: string) => new BadRequestException({ code: 'FIELD_UNKNOWN', message: `${field} isn't a setting for this provider.` }),
  keyMissing: () =>
    new ServiceUnavailableException({ code: 'INTEGRATIONS_KEY_MISSING', message: 'The server has no INTEGRATIONS_KEY set, so keys cannot be stored safely. Ask your administrator.' }),
  notConnected: (kind: string) => new NotFoundException({ code: 'NOT_CONNECTED', message: `No ${kind} provider is connected.` }),
  notConfigured: (kind: string) =>
    new ConflictException({ code: 'NOT_CONFIGURED', message: `No ${kind} provider is set up for your business yet. Connect one under Settings → Integrations.` }),
  providerFailed: (provider: string, detail: string) =>
    new BadGatewayException({ code: 'PROVIDER_FAILED', message: `${provider} refused the request: ${detail}` }),
  testTargetRequired: () => new BadRequestException({ code: 'TEST_TARGET_REQUIRED', message: 'Give a phone number to send the test SMS to.' }),
  fileRequired: () => new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a file in the "file" field.' }),
  fileType: () => new BadRequestException({ code: 'FILE_TYPE_NOT_ALLOWED', message: 'Allowed files: images (JPG, PNG, WEBP), PDF, CSV and Excel.' }),
  fileNotFound: () => new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'File not found.' }),
};
