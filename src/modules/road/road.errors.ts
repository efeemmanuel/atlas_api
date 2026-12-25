import { ConflictException, NotFoundException } from '@nestjs/common';

export const RoadErrors = {
  zoneNotFound: () => new NotFoundException({ code: 'ZONE_NOT_FOUND', message: 'This zone no longer exists.' }),
  eventNotFound: () => new NotFoundException({ code: 'ROAD_EVENT_NOT_FOUND', message: 'This was not found, or it is in a branch you have no access to.' }),
  handled: () => new ConflictException({ code: 'ALREADY_HANDLED', message: 'Somebody handled this already.' }),
  noQuestion: () => new ConflictException({ code: 'NOTHING_ASKED', message: 'This question is closed. You can drive on.' }),
  notOnTheWay: () => new ConflictException({ code: 'NOT_ON_THE_WAY', message: 'This delivery has ended, so nothing can be reported on it. Call the office.' }),
};
