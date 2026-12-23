/** Errors only AI paperwork returns (shared ones come from ai-orders). */
import { BadRequestException, ConflictException } from '@nestjs/common';

export const PaperworkErrors = {
  fileRequired: () => new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the document in the "file" field.' }),
  fileType: () => new BadRequestException({ code: 'FILE_TYPE_NOT_ALLOWED', message: 'Documents must be JPG, PNG, WEBP or PDF.' }),
  pdfNotSupported: (provider: string) =>
    new BadRequestException({ code: 'PDF_NOT_SUPPORTED', message: `Your AI provider (${provider}) can't read PDFs here. Upload a photo of the page, or connect Anthropic or Gemini.` }),
  targetRequired: (what: string) => new BadRequestException({ code: 'TARGET_REQUIRED', message: `Give the ${what} this document is for.` }),
  wrongKind: (kind: string) => new ConflictException({ code: 'WRONG_DOCUMENT_KIND', message: `This capture is a ${kind}; save it with the ${kind} route.` }),
};
