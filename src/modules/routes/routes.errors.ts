import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const RouteErrors = {
  notFound: () => new NotFoundException({ code: 'ROUTE_NOT_FOUND', message: 'Route not found.' }),
  noShipments: () => new BadRequestException({ code: 'ROUTE_EMPTY', message: 'Choose at least one delivery.' }),
  shipmentNotFound: () => new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'One of these deliveries is no longer there. Open the form again.' }),
  notWaiting: (number: string) => new ConflictException({ code: 'SHIPMENT_NOT_WAITING', message: `${number} already left, so it can't go on a route.` }),
  external: (number: string) => new ConflictException({ code: 'SHIPMENT_WITH_PROVIDER', message: `${number} goes with a rider from outside. Assign it to your own rider first.` }),
  onOther: (number: string, route: string) => new ConflictException({ code: 'SHIPMENT_ON_ROUTE', message: `${number} is already on ${route}.` }),
  startNotOnMap: (name: string) => new UnprocessableEntityException({ code: 'START_NOT_ON_MAP', message: `${name} isn't on the map yet. Set its place under Branches, then plan again.` }),
  wrongOrder: () => new BadRequestException({ code: 'ROUTE_WRONG_ORDER', message: 'Goods have to be picked up before they are delivered, and every stop has to be there once.' }),
  branchNotFound: () => new NotFoundException({ code: 'BRANCH_NOT_FOUND', message: 'Branch not found, or it is closed.' }),
  inPast: () => new BadRequestException({ code: 'ROUTE_IN_PAST', message: 'Choose today or a later day.' }),
  left: (number: string) => new ConflictException({ code: 'ROUTE_LEFT', message: `${number} has already left or was cancelled, so it can't be changed.` }),
  notToday: (number: string, day: string) => new ConflictException({ code: 'ROUTE_OTHER_DAY', message: `${number} is planned for ${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}. Change its day to send it out now.` }),
};
