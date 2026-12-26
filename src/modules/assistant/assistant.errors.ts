import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

export const AssistantErrors = {
  notFound: () => new NotFoundException({ code: 'QUESTION_NOT_FOUND', message: 'This question was not found.' }),
  notForYou: () => new ForbiddenException({ code: 'PERMISSION_DENIED', message: "You don't have permission to do this." }),
  notAudio: () => new BadRequestException({ code: 'NOT_AUDIO', message: 'Choose a recording or a voice note (OGG, M4A, MP3, WAV or WebM).' }),
  cannotListen: (why: string) => new ConflictException({ code: 'CANNOT_LISTEN', message: `${why} Type it instead.` }),
  heardNothing: () => new BadRequestException({ code: 'HEARD_NOTHING', message: 'No words were heard. Speak close to the microphone and try again, or type it.' }),
};
