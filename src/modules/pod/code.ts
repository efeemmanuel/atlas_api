/**
 * The delivery code: 4 digits that the client gets when the rider sets off and passes on to the receiver (or the receiver sees
 * themselves, when the business tells receivers directly), who says it to the rider once the goods are there. Never shown to the rider or the office.
 * It is worked out from the delivery and the server's own key, so it is nowhere in the database for anybody to look up.
 */
import { createHmac } from 'crypto';
import type { OperationalSettings } from '../settings/entities/organisation-settings.entity';

export const codeOf = (key: string, shipmentId: string) =>
  String(createHmac('sha256', key).update(`delivery-code:${shipmentId}`).digest().readUInt32BE(0) % 10_000).padStart(4, '0');

export type Proof = 'none' | OperationalSettings['proofMethod'];
/** How a delivery is proved. Where the code is always asked, a signature alone is not enough: the rider could sign. */
export function proofOf(ops: Pick<OperationalSettings, 'proofOfDeliveryRequired' | 'proofMethod' | 'deliveryCode'>): Proof {
  const asked = ops.proofOfDeliveryRequired ? ops.proofMethod : 'none';
  if (!ops.deliveryCode) return asked;
  return asked === 'signature' || asked === 'both' ? 'both' : 'code';
}
export const asksCode = (p: Proof) => p === 'code' || p === 'both';
