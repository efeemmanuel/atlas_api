/** Who hears about a delivery: the client, who tells their own customer; or the receiver, when the business chose to tell receivers directly. */
import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings } from '../settings/entities/organisation-settings.entity';

export type ToldTo = 'client' | 'receiver';
export const toldTo = (settings: Partial<OperationalSettings> | null | undefined): ToldTo => ({ ...DEFAULT_OPERATIONAL_SETTINGS, ...settings }.tellReceivers ? 'receiver' : 'client');
/** The same in SQL, for a query with organisation_settings as `o`. */
export const TELLS_RECEIVERS = `coalesce((o.settings->>'tellReceivers')::boolean, false)`;
