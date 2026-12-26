/**
 * The delivery code: 4 digits that the client gets when the rider sets off and passes on to the receiver (or the receiver sees
 * themselves, when the business tells receivers directly), who says it to the rider once the goods are there. Never shown to the rider or the office.
 * It is worked out from the delivery and a key of its own (DELIVERY_CODE_KEY), so it is nowhere in the database for anybody to look up.
 * It has only 10,000 possibilities, so wrong tries count per delivery, over all its links, and nothing gives new ones.
 */
import { createHmac, randomBytes } from 'crypto';
import type { ConfigService } from '@nestjs/config';
import type { OperationalSettings } from '../settings/entities/organisation-settings.entity';

/** On a developer's computer without the key: a new one each time Atlas starts. Live it doesn't start without it (common/environment.ts). */
const UNTIL_RESTART = randomBytes(32).toString('hex');

export const codeOf = (config: ConfigService, shipmentId: string) =>
  String(createHmac('sha256', config.get<string>('DELIVERY_CODE_KEY') || UNTIL_RESTART).update(`delivery-code:${shipmentId}`).digest().readUInt32BE(0) % 10_000).padStart(4, '0');

export type Proof = 'none' | OperationalSettings['proofMethod'];
/** How a delivery is proved. Where the code is always asked, a signature alone is not enough: the rider could sign. */
export function proofOf(ops: Pick<OperationalSettings, 'proofOfDeliveryRequired' | 'proofMethod' | 'deliveryCode'>): Proof {
  const asked = ops.proofOfDeliveryRequired ? ops.proofMethod : 'none';
  if (!ops.deliveryCode) return asked;
  return asked === 'signature' || asked === 'both' ? 'both' : 'code';
}
export const asksCode = (p: Proof) => p === 'code' || p === 'both';
