/** Errors only shipments return (driver and vehicle errors come from their modules). */
import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { qty } from '../../common/numbers';

export const ShipmentErrors = {
  notFound: () => new NotFoundException({ code: 'SHIPMENT_NOT_FOUND', message: 'Delivery not found.' }),
  invalidStatus: (number: string, status: string, action: string) =>
    new ConflictException({ code: 'SHIPMENT_INVALID_STATUS', message: `${number} is ${status.replace('_', ' ')} and can't be ${action}.` }),
  notDraft: (number: string, status: string) =>
    new ConflictException({ code: 'SHIPMENT_NOT_DRAFT', message: `${number} is ${status.replace('_', ' ')} and can't be edited.` }),
  branchNotAllowed: () => new BadRequestException({ code: 'BRANCH_NOT_ALLOWED', message: "You can't add deliveries for that branch." }),
  rowWrong: (row: number, name: string, why: string) => new BadRequestException({ code: 'ROW_WRONG', message: `Delivery ${row}, ${name}: ${why}` }),
  customerNotFound: () => new BadRequestException({ code: 'CUSTOMER_NOT_FOUND', message: 'That client was not found.' }),
  assignmentIncomplete: () =>
    new UnprocessableEntityException({ code: 'ASSIGNMENT_INCOMPLETE', message: 'Choose both a rider and a vehicle.' }),
  followerNotFound: () => new BadRequestException({ code: 'FOLLOWER_NOT_FOUND', message: 'Choose somebody who works here and can sign in.' }),
  providerRequired: () => new BadRequestException({ code: 'PROVIDER_REQUIRED', message: "Enter the transport provider's name." }),
  driverBusy: (name: string, number: string) => new ConflictException({ code: 'DRIVER_BUSY', message: `${name} is already on ${number}.` }),
  vehicleBusy: (reg: string, number: string) => new ConflictException({ code: 'VEHICLE_BUSY', message: `${reg} is already on ${number}.` }),
  notAssigned: (number: string) => new UnprocessableEntityException({ code: 'ASSIGNMENT_INCOMPLETE', message: `${number} has no rider, vehicle or provider yet.` }),
  loadedExceedsPlanned: (line: number, loading: number, planned: number) =>
    new BadRequestException({ code: 'LOADED_EXCEEDS_PLANNED', message: `Line ${line}: loading ${qty(loading)}, but ${qty(planned)} is planned.` }),
  deliveredExceedsLoaded: (line: number, delivering: number, loaded: number) =>
    new BadRequestException({ code: 'DELIVERED_EXCEEDS_LOADED', message: `Line ${line}: delivering ${qty(delivering)}, but only ${qty(loaded)} was loaded.` }),
  failureReasonRequired: () => new BadRequestException({ code: 'FAILURE_REASON_REQUIRED', message: 'Choose why the delivery failed.' }),
  delayReasonRequired: () => new BadRequestException({ code: 'DELAY_REASON_REQUIRED', message: 'Choose why the delivery was late.' }),
  reasonNotFound: () => new NotFoundException({ code: 'REASON_NOT_FOUND', message: 'Reason not found.' }),
  proofRequired: () =>
    new UnprocessableEntityException({
      code: 'PROOF_REQUIRED',
      message: "Proof of delivery is required. Record the delivery through the receiver's delivery link.",
    }),
  notLate: (number: string) => new ConflictException({ code: 'SHIPMENT_NOT_LATE', message: `${number} isn't late.` }),
  unknownLine: (id: string) => new BadRequestException({ code: 'SHIPMENT_LINE_NOT_FOUND', message: `Line ${id} isn't on this delivery.` }),
};
