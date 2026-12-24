import { HttpException, HttpStatus, NotFoundException } from '@nestjs/common';

export const AssistantErrors = {
  notFound: () => new NotFoundException({ code: 'QUESTION_NOT_FOUND', message: 'This question was not found.' }),
  enoughToday: (n: number) => new HttpException({ code: 'ENOUGH_TODAY', message: `Your business has asked ${n} questions today, which is the most for one day. The ready-made questions still work.` }, HttpStatus.TOO_MANY_REQUESTS),
};
