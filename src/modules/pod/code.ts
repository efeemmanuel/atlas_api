/**
 * The delivery code: 4 digits that only the receiver sees (on their tracking page, or by SMS), and gives to the rider once the goods are there.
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
