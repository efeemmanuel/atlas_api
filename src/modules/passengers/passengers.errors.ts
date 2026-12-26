/** Errors only passenger transport returns. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

const conflict = (code: string, message: string) => new ConflictException({ code, message });
const missing = (code: string, message: string) => new NotFoundException({ code, message });
export const BusErrors = {
  terminalNotFound: () => missing('TERMINAL_NOT_FOUND', 'This terminal was not found.'),
  terminalTaken: (name: string) => conflict('TERMINAL_EXISTS', `There is a terminal called ${name} already.`),
  lineNotFound: () => missing('BUS_ROUTE_NOT_FOUND', 'This bus route was not found.'),
  lineTaken: () => conflict('BUS_ROUTE_EXISTS', 'There is a bus route between these two terminals already.'),
  sameTerminal: () => new BadRequestException({ code: 'SAME_TERMINAL', message: 'Choose two different terminals.' }),
  closed: (what: string) => conflict('NOT_IN_USE', `${what} is not in use any more.`),
  otherBranch: () => new ForbiddenException({ code: 'OTHER_BRANCH', message: "This belongs to a branch you don't work in." }),
  branchNotFound: () => missing('BRANCH_NOT_FOUND', 'This branch was not found.'),
  tripNotFound: () => missing('BUS_TRIP_NOT_FOUND', 'This trip was not found.'),
  past: () => new BadRequestException({ code: 'TIME_PASSED', message: 'That time has passed. Choose a later one.' }),
  tripClosed: (number: string, what: string) => conflict('TRIP_CLOSED', `${number} ${what}.`),
  crewBusy: (who: string, number: string) => conflict('CREW_BUSY', `${who} is on ${number} at that time.`),
  noCrew: () => conflict('NO_BUS_OR_DRIVER', 'Choose the bus and the driver first.'),
  nobody: () => conflict('NOBODY_BOARDED', 'Nobody has boarded yet. Tick who is on the bus first.'),
  crewOut: (who: string) => conflict('CREW_OUT', `${who} is still on another trip. Write down that it ended first.`),
  seatTaken: (seat: number) => conflict('SEAT_TAKEN', `Seat ${seat} is taken. Choose another one.`),
  noSuchSeat: (seats: number) => new BadRequestException({ code: 'NO_SUCH_SEAT', message: `This bus has seats 1 to ${seats}.` }),
  full: (left: number) => conflict('BUS_FULL', left ? `Only ${left} ${left === 1 ? 'seat is' : 'seats are'} left.` : 'Every seat is taken.'),
  seatsInUse: (seat: number) => conflict('SEATS_IN_USE', `Seat ${seat} is sold, so the bus needs at least ${seat} seats.`),
  ticketNotFound: () => missing('TICKET_NOT_FOUND', 'This ticket was not found.'),
  ticketClosed: () => conflict('TICKET_CLOSED', 'This ticket was cancelled, or the bus has left.'),
  paidAlready: () => conflict('PAID_ALREADY', 'This ticket is paid already.'),
  notPaid: (name: string) => conflict('NOT_PAID', `${name} hasn't paid yet. Write down the payment first.`),
  notBoarding: () => conflict('NOT_BOARDING', 'Start boarding first.'),
  noDriver: () => conflict('NO_DRIVER', 'Choose the driver first.'),
  linkInvalid: () => missing('LINK_INVALID', 'This link does not work any more. Ask the office for a new one.'),
  notOnTheWay: () => conflict('NOT_ON_THE_WAY', 'The bus is not on the way, so its position is not taken.'),
  tripOver: () => conflict('TRIP_OVER', 'This trip has ended, so nothing can be reported on it. Call the office.'),
  mayNotRefund: () => new ForbiddenException({ code: 'MAY_NOT_REFUND', message: "This ticket is paid. You don't have permission to cancel paid tickets." }),
};
