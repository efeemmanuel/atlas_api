import { NotFoundException } from '@nestjs/common';

export const AssistantErrors = { notFound: () => new NotFoundException({ code: 'QUESTION_NOT_FOUND', message: 'This question was not found.' }) };
