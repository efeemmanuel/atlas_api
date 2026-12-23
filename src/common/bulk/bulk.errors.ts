/** File-level and job-level errors for bulk uploads. Row errors are stored on each row instead. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const MAX_ROWS = 2000;

export const BulkErrors = {
  fileMissing: () => new BadRequestException({ code: 'FILE_MISSING', message: 'Attach a .csv or .xlsx file in the "file" field.' }),

  fileTypeInvalid: () => new BadRequestException({ code: 'FILE_TYPE_INVALID', message: 'Upload a .csv or .xlsx file.' }),

  fileUnreadable: () => new BadRequestException({ code: 'FILE_UNREADABLE', message: "We couldn't read this file. Check it opens correctly and try again." }),

  fileEmpty: () => new BadRequestException({ code: 'FILE_EMPTY', message: 'The file has no rows under the header.' }),

  fileTooLarge: () => new BadRequestException({ code: 'FILE_TOO_LARGE', message: `Maximum ${MAX_ROWS.toLocaleString('en')} rows per file.` }),

  columnsMissing: (cols: string[]) =>
    new BadRequestException({ code: 'FILE_COLUMNS_MISSING', message: `Missing column${cols.length > 1 ? 's' : ''}: ${cols.join(', ')}.` }),

  jobNotFound: () => new NotFoundException({ code: 'BULK_JOB_NOT_FOUND', message: 'Bulk job not found.' }),

  jobNotReady: (status: string) =>
    new ConflictException({ code: 'BULK_JOB_NOT_READY', message: `This job is ${status}. Only a job waiting for confirmation can be started.` }),

  jobFinished: (status: string) => new ConflictException({ code: 'BULK_JOB_FINISHED', message: `This job is already ${status}.` }),

  jobAlreadyRunning: () =>
    new ConflictException({ code: 'BULK_JOB_RUNNING', message: 'Another bulk job is running for this business. Wait for it to finish.' }),

  nothingToRun: () => new ConflictException({ code: 'BULK_JOB_NO_VALID_ROWS', message: 'There are no valid rows to run. Fix the file and upload it again.' }),
};
