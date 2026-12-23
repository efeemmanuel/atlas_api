/** Errors only chain of custody returns. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

export const CustodyErrors = {
  notFound: () => new NotFoundException({ code: 'HANDOVER_NOT_FOUND', message: 'Handover not found.' }),
  invalidStatus: (number: string, status: string, action: string) =>
    new ConflictException({ code: 'HANDOVER_INVALID_STATUS', message: `${number} is ${status.replace('_', ' ')} and can't be ${action}.` }),
  samePerson: () =>
    new ForbiddenException({ code: 'SAME_PERSON', message: 'The checker must be a different person from the maker.' }),
  notYourTurn: (why: string) => new ConflictException({ code: 'NOT_YOUR_TURN', message: why }),
  countsDiffer: (number: string, lines: number[], round: number) =>
    new ConflictException({
      code: 'COUNTS_DIFFER',
      message: `The counts on ${number} don't match on line${lines.length > 1 ? 's' : ''} ${lines.join(', ')}. Both of you recount (round ${round}).`,
      lines,
      round,
    }),
  countMissing: (line: number) => new BadRequestException({ code: 'COUNT_MISSING', message: `Enter a count for line ${line}.` }),
  unknownLine: (key: string) => new BadRequestException({ code: 'HANDOVER_LINE_NOT_FOUND', message: `Line ${key} isn't on this handover.` }),
  sourceRequired: () => new BadRequestException({ code: 'SOURCE_REQUIRED', message: 'Give the transfer or shipment this handover is for.' }),
  productionRequired: () => new BadRequestException({ code: 'PRODUCTION_DETAILS_REQUIRED', message: 'Give the production details (warehouse, product, batch).' }),
  stepNotOpen: (number: string, status: string) =>
    new ConflictException({ code: 'STEP_NOT_OPEN', message: `${number} is ${status.replace('_', ' ')}; this step isn't open for it.` }),
  alreadyOpen: () => new ConflictException({ code: 'HANDOVER_ALREADY_OPEN', message: 'There is already an open handover for this step.' }),
  cancelReasonRequired: () => new BadRequestException({ code: 'CANCEL_REASON_REQUIRED', message: 'Give a reason for cancelling.' }),
};
