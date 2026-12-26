import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

export const SignUpErrors = {
  closed: () => new ForbiddenException({ code: 'SIGN_UP_CLOSED', message: "Companies can't sign up by themselves right now. Contact Atlas to join." }),
  tooMany: () => new HttpException({ code: 'TOO_MANY_REQUESTS', message: 'Too many tries. Wait an hour and try again.' }, HttpStatus.TOO_MANY_REQUESTS),
  wait: (seconds: number) => new HttpException({ code: 'WAIT_FOR_CODE', message: `Wait ${seconds} second${seconds === 1 ? '' : 's'} before asking for another code.` }, HttpStatus.TOO_MANY_REQUESTS),
  notSent: () => new ServiceUnavailableException({ code: 'EMAIL_NOT_SENT', message: "We couldn't send the email just now. Try again in a few minutes." }),
  gone: () => new NotFoundException({ code: 'SIGN_UP_GONE', message: 'This sign-up has expired. Start again.' }),
  codeWrong: (left: number) => new BadRequestException({ code: 'CODE_WRONG', message: `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.` }),
  codeOver: () => new BadRequestException({ code: 'CODE_OVER', message: 'This code no longer works. Ask for a new one.' }),
  hasAccount: (email: string) => new ConflictException({ code: 'EMAIL_TAKEN', message: `${email} already has an Atlas account. Sign in instead.` }),
  notWaiting: () => new NotFoundException({ code: 'SIGN_UP_NOT_WAITING', message: 'This company no longer waits. Somebody may have answered it already.' }),
};
