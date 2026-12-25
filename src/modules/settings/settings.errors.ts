/** Every error the settings module can return (Nest built-in exceptions, specific code + message). */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

export const SettingsErrors = {
  limitReached: (kind: 'users' | 'branches', max: number) =>
    new ForbiddenException({ code: 'LIMIT_REACHED', message: `Your plan allows ${max} ${kind === 'users' ? (max === 1 ? 'person' : 'people') : max === 1 ? 'branch' : 'branches'}. Ask Atlas support for more.` }),

  themeNotInPlan: () => new ForbiddenException({ code: 'THEME_NOT_IN_PLAN', message: 'This theme is not in your plan. Ask Atlas support to add it.' }),

  scenePackNotInPlan: () => new ForbiddenException({ code: 'SCENE_PACK_NOT_IN_PLAN', message: 'This 3D pack is not in your plan. Ask Atlas support to add it.' }),

  notPlainStock: () => new ConflictException({ code: 'NOT_PLAIN_STOCK', message: 'Here goods come in and are counted through processes, so that somebody else approves it.' }),
  moduleDisabled: (module: string) =>
    new ForbiddenException({ code: 'MODULE_DISABLED', message: `The ${module} module is switched off for this business.` }),

  useStockCounts: () => new ConflictException({ code: 'USE_STOCK_COUNTS', message: 'Counts go through Stock counts, where somebody else approves them. Start one there.' }),

  reportLoss: () => new ConflictException({ code: 'REPORT_LOSS', message: 'Damage, losses and finds are reported first, and somebody else approves them. Use Damage & losses.' }),

  somebodyElseVoids: () => new ForbiddenException({ code: 'VOID_BY_SOMEBODY_ELSE', message: 'You recorded these goods, so somebody else has to void them.' }),

  invalidPhone: (example: string) =>
    new BadRequestException({ code: 'INVALID_PHONE', message: `Enter a valid phone number, e.g. ${example}.` }),

  invalidCurrency: (code: string) => new BadRequestException({ code: 'INVALID_CURRENCY', message: `Unknown currency code: ${code}.` }),

  invalidTimezone: (tz: string) => new BadRequestException({ code: 'INVALID_TIMEZONE', message: `Unknown time zone: ${tz}.` }),
  checkRequired: () =>
    new ConflictException({
      code: 'CHECK_REQUIRED',
      message: 'Two people must count the goods at this step. Start a handover instead.',
    }),
};
