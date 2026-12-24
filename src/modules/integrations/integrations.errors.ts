/** Errors only integrations return. */
import { BadGatewayException, BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/** The service was busy or away, so the same request may work later. */
export class ProviderBusy extends BadGatewayException {}

export const IntegrationErrors = {
  unknownProvider: (provider: string) => new NotFoundException({ code: 'PROVIDER_UNKNOWN', message: `${provider} isn't a service Atlas can connect to.` }),
  fieldRequired: (field: string) => new BadRequestException({ code: 'FIELD_REQUIRED', message: `${field} is required for this provider.` }),
  unknownField: (field: string) => new BadRequestException({ code: 'FIELD_UNKNOWN', message: `${field} isn't a setting for this provider.` }),
  keyMissing: () =>
    new ServiceUnavailableException({ code: 'INTEGRATIONS_KEY_MISSING', message: 'The server has no INTEGRATIONS_KEY set, so keys cannot be stored safely. Ask your administrator.' }),
  notConnected: (label: string) => new NotFoundException({ code: 'NOT_CONNECTED', message: `${label} isn't connected.` }),
  testFirst: (label: string) => new ConflictException({ code: 'TEST_FIRST', message: `Test ${label} first. It can be used once a test works.` }),
  changeRefused: (reason: string) => new BadRequestException({ code: 'CHANGE_REFUSED', message: `Nothing was changed, because the new details don't work. ${reason}` }),
  noQuickCheck: (label: string) => new BadRequestException({ code: 'NO_QUICK_CHECK', message: `${label} can only be checked by sending a test.` }),
  notConfigured: (kind: string) =>
    new ConflictException({ code: 'NOT_CONFIGURED', message: `No ${kind} provider is set up for your business yet. Connect one under Integrations.` }),
  providerFailed: (provider: string, detail: string) =>
    new BadGatewayException({ code: 'PROVIDER_FAILED', message: `${provider} refused the request: ${detail}` }),
  providerBusy: (provider: string, detail: string) => new ProviderBusy({ code: 'PROVIDER_FAILED', message: `${provider} can't be reached right now: ${detail}` }),
  testTargetRequired: () => new BadRequestException({ code: 'TEST_TARGET_REQUIRED', message: 'Give a phone number to send the test SMS to.' }),
  fileRequired: () => new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a file in the "file" field.' }),
  fileType: () => new BadRequestException({ code: 'FILE_TYPE_NOT_ALLOWED', message: 'Allowed files: images (JPG, PNG, WEBP), PDF, CSV and Excel.' }),
  fileNotFound: () => new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'File not found.' }),
};
