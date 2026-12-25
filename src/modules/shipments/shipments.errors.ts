/** Errors only shipments return (driver, vehicle, stock and location errors come from their modules). */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../inventory/inventory.errors';

export const ShipmentErrors = {
  notFound: () => new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' }),
  orderNotFound: () => new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' }),
  throughProcess: () => new ConflictException({ code: 'THROUGH_PROCESS', message: 'Here goods leave through a process: one person counts them and another approves.' }),
  invalidStatus: (number: string, status: string, action: string) =>
    new ConflictException({ code: 'SHIPMENT_INVALID_STATUS', message: `${number} is ${status.replace('_', ' ')} and can't be ${action}.` }),
  notDraft: (number: string, status: string) =>
    new ConflictException({ code: 'SHIPMENT_NOT_DRAFT', message: `${number} is ${status.replace('_', ' ')} and can't be edited.` }),
  sourceRequired: () => new BadRequestException({ code: 'SOURCE_REQUIRED', message: 'A shipment carries exactly one order or one transfer.' }),
  sourceNotShippable: (number: string, status: string) =>
    new UnprocessableEntityException({
      code: 'SOURCE_NOT_SHIPPABLE',
      message: status === 'draft' ? `${number} is still a draft. Confirm it first.` : `${number} is ${status.replace('_', ' ')} and can't be shipped.`,
    }),
  transferAlreadyCarried: (number: string) =>
    new ConflictException({ code: 'TRANSFER_ALREADY_CARRIED', message: `${number} is already on another shipment.` }),
  originMismatch: () =>
    new BadRequestException({ code: 'ORIGIN_MISMATCH', message: 'All lines on one shipment must ship from the same warehouse.' }),
  lineNotOnSource: (id: string) => new BadRequestException({ code: 'LINE_NOT_ON_SOURCE', message: `Line ${id} isn't on this order or transfer.` }),
  exceedsRemaining: (line: number, planned: number, left: number, unit: string, number: string) =>
    new BadRequestException({
      code: 'QUANTITY_EXCEEDS_REMAINING',
      message: `Line ${line}: ${qty(planned)} planned, but only ${qty(left)} ${unit} left to ship on ${number}.`,
    }),
  branchNotAllowed: () => new BadRequestException({ code: 'BRANCH_NOT_ALLOWED', message: "You can't add deliveries for that branch." }),
  customerNotFound: () => new BadRequestException({ code: 'CUSTOMER_NOT_FOUND', message: 'That customer was not found.' }),
  assignmentIncomplete: () =>
    new UnprocessableEntityException({ code: 'ASSIGNMENT_INCOMPLETE', message: 'Internal shipments need both a driver and a vehicle.' }),
  followerNotFound: () => new BadRequestException({ code: 'FOLLOWER_NOT_FOUND', message: 'Choose somebody who works here and can sign in.' }),
  providerRequired: () => new BadRequestException({ code: 'PROVIDER_REQUIRED', message: "Enter the transport provider's name." }),
  driverBusy: (name: string, number: string) => new ConflictException({ code: 'DRIVER_BUSY', message: `${name} is already on ${number}.` }),
  vehicleBusy: (reg: string, number: string) => new ConflictException({ code: 'VEHICLE_BUSY', message: `${reg} is already on ${number}.` }),
  notAssigned: (number: string) => new UnprocessableEntityException({ code: 'ASSIGNMENT_INCOMPLETE', message: `${number} has no driver, vehicle or provider yet.` }),
  loadedExceedsPlanned: (line: number, loading: number, planned: number) =>
    new BadRequestException({ code: 'LOADED_EXCEEDS_PLANNED', message: `Line ${line}: loading ${qty(loading)}, but ${qty(planned)} is planned.` }),
  deliveredExceedsLoaded: (line: number, delivering: number, loaded: number) =>
    new BadRequestException({ code: 'DELIVERED_EXCEEDS_LOADED', message: `Line ${line}: delivering ${qty(delivering)}, but only ${qty(loaded)} was loaded.` }),
  failureReasonRequired: () => new BadRequestException({ code: 'FAILURE_REASON_REQUIRED', message: 'Choose why the delivery failed.' }),
  delayReasonRequired: () => new BadRequestException({ code: 'DELAY_REASON_REQUIRED', message: 'Choose why the delivery was late.' }),
  reasonNotFound: () => new NotFoundException({ code: 'REASON_NOT_FOUND', message: 'Reason not found.' }),
  returnLocationRequired: () => new BadRequestException({ code: 'RETURN_LOCATION_REQUIRED', message: 'Choose where the returned goods go.' }),
  proofRequired: () =>
    new UnprocessableEntityException({
      code: 'PROOF_REQUIRED',
      message: "Proof of delivery is required. Record the delivery through the receiver's delivery link.",
    }),
  writeOffReported: () =>
    new ConflictException({ code: 'REPORT_LOSS', message: 'Goods can\'t be written off here. Bring them back to a warehouse, then report them under Damage & losses, where somebody else approves it.' }),
  notLate: (number: string) => new ConflictException({ code: 'SHIPMENT_NOT_LATE', message: `${number} isn't late.` }),
  unknownLine: (id: string) => new BadRequestException({ code: 'SHIPMENT_LINE_NOT_FOUND', message: `Line ${id} isn't on this shipment.` }),
};
