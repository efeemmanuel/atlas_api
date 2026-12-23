/** Errors only AI order capture returns. */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const CaptureErrors = {
  nothingGiven: () => new BadRequestException({ code: 'MESSAGE_REQUIRED', message: 'Paste the message or upload a screenshot.' }),
  imageType: () => new BadRequestException({ code: 'IMAGE_TYPE_NOT_ALLOWED', message: 'Screenshots must be JPG, PNG or WEBP.' }),
  unreadable: (captureId: string) =>
    new UnprocessableEntityException({ code: 'AI_UNREADABLE', message: "Couldn't read an order from this message. Create the order by hand.", captureId }),
  notFound: () => new NotFoundException({ code: 'CAPTURE_NOT_FOUND', message: 'Capture not found.' }),
  notInReview: (status: string) => new ConflictException({ code: 'CAPTURE_NOT_IN_REVIEW', message: `This capture is ${status} and can't be changed.` }),
};
