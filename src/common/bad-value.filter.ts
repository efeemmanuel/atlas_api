/** What the database refuses because of what was sent is a mistake in the request (400), not a crash of Atlas (500). It is still written in the log. */
import { ArgumentsHost, BadRequestException, Catch, ConflictException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { QueryFailedError } from 'typeorm';
import { isRetryable, tryAgain } from './database/retry';

/** Postgres: a required value left empty, or outside what a column allows. Class 22 is a value it can't read at all (too long, not a date, a strange character). */
const NOT_ALLOWED = ['23502', '23514'];
const TWICE = '23505';

@Catch(QueryFailedError)
export class BadValueFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('BadValue');

  catch(e: QueryFailedError, host: ArgumentsHost) {
    const code = String((e.driverError as { code?: string })?.code ?? '');
    const answer = isRetryable(e) ? tryAgain() : code.startsWith('22') || NOT_ALLOWED.includes(code)
      ? new BadRequestException({ code: 'BAD_VALUE', message: 'Something you filled in is empty or has characters Atlas can’t save. Check it and try again.' })
      : code === TWICE ? new ConflictException({ code: 'SAVED_TWICE', message: 'This was just saved by somebody else. Reload the page and look first.' }) : null;
    if (answer) this.logger.warn(`${code} ${e.message}`); // the message names the column, never the value of another row
    super.catch(answer ?? e, host);
  }
}
