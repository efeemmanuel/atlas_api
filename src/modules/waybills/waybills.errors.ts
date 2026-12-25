/** Errors only waybills, checkpoints and counts return. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const WaybillErrors = {
  papersMissing: (what: string) => new ConflictException({ code: 'PAPERS_MISSING', message: `Not on board yet: ${what}. Tick them on the waybill once they are, or take them off its list.` }),
  countFirst: () => new ConflictException({ code: 'COUNT_FIRST', message: 'Two people count what is loaded first. The driver can be one of them, on their link.' }),
  countAgain: () => new ConflictException({ code: 'COUNTS_DIFFER', message: 'The two counts are not the same. Count again before it leaves.' }),
  unloadFirst: () => new ConflictException({ code: 'UNLOADING_COUNT_FIRST', message: 'The driver, or somebody from the office, counts what comes off the vehicle first. Then the receiver counts it.' }),
  otherReceiver: () => new ConflictException({ code: 'COUNTED_BY_YOU', message: 'You counted what came off the vehicle yourself, so somebody else has to confirm what arrived.' }),
  countOff: () => new ConflictException({ code: 'COUNTING_OFF', message: 'Counting by two people is switched off in the settings.' }),
  notNow: () => new ConflictException({ code: 'NOT_NOW', message: "That can't be counted at this moment." }),
  countAll: () => new BadRequestException({ code: 'COUNT_ALL', message: 'Count every item, also when there are none.' }),
  closed: () => new ConflictException({ code: 'LOAD_CLOSED', message: 'This load is finished or cancelled.' }),
  passedStays: (name: string) => new ConflictException({ code: 'ALREADY_PASSED', message: `${name} was passed already, so it stays.` }),
  pointNotFound: () => new NotFoundException({ code: 'CHECKPOINT_NOT_FOUND', message: 'This checkpoint was not found.' }),
  notOnRoad: () => new ConflictException({ code: 'NOT_ON_THE_ROAD', message: 'Checkpoints are passed while the load is on the road.' }),
  noWaybill: () => new NotFoundException({ code: 'NO_WAYBILL', message: 'There is no waybill for this load yet.' }),
  paperNotFound: () => new NotFoundException({ code: 'PAPER_NOT_FOUND', message: 'This paper is not on the list.' }),
};
