import { DEFAULT_OPERATIONAL_SETTINGS, OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { offBecause } from './templates.service';

const rules = (c: Partial<OperationalSettings> = {}) => ({ ...DEFAULT_OPERATIONAL_SETTINGS, customerUpdates: true, ...c });

describe('messages that never go out with these settings', () => {
  it('delivery updates are off when customers are not told', () => {
    expect(offBecause('update.on_the_way', rules({ customerUpdates: false }))).toMatch(/not told/);
    expect(offBecause('sms.delivered', rules({ customerUpdates: false }))).toMatch(/not told/);
  });
  it('only the channel customers hear by is on', () => {
    expect(offBecause('update.on_the_way', rules({ customerUpdatesBy: ['email'] }))).toBeNull();
    expect(offBecause('sms.on_the_way', rules({ customerUpdatesBy: ['email'] }))).toMatch(/by email, not SMS/);
    expect(offBecause('update.on_the_way', rules({ customerUpdatesBy: ['sms'] }))).toMatch(/by SMS, not email/);
    expect(offBecause('sms.on_the_way', rules({ customerUpdatesBy: ['email', 'sms'] }))).toBeNull();
  });
  it('where it is goes out only with a time between two messages', () => {
    expect(offBecause('update.where_now', rules())).toMatch(/every so many minutes/);
    expect(offBecause('update.where_now', rules({ customerUpdatesEvery: 5 }))).toBeNull();
  });
  it('a moment left out of the list is off', () => {
    expect(offBecause('update.nearby', rules({ customerUpdatesWhen: ['on_the_way', 'delivered'] }))).toMatch(/"Almost there"/);
    expect(offBecause('update.delivered', rules({ customerUpdatesWhen: ['on_the_way', 'delivered'] }))).toBeNull();
  });
  it('delivery code texts need deliveries that ask for a code', () => {
    expect(offBecause('sms.code', rules({ proofOfDeliveryRequired: true, deliveryCode: false, proofMethod: 'code' }))).toBeNull();
    expect(offBecause('sms.code', rules({ proofOfDeliveryRequired: true, deliveryCode: false, proofMethod: 'both' }))).toBeNull();
    expect(offBecause('sms.no_code', rules({ proofOfDeliveryRequired: true, deliveryCode: false, proofMethod: 'signature' }))).toMatch(/do not ask for a code/);
    expect(offBecause('sms.code', rules({ proofOfDeliveryRequired: false, deliveryCode: false }))).toMatch(/do not ask for a code/);
    expect(offBecause('sms.code', rules({ proofMethod: 'signature', deliveryCode: true }))).toBeNull();
  });
  it('other messages and the Atlas team are never marked', () => {
    expect(offBecause('invoice', rules({ customerUpdates: false }))).toBeNull();
    expect(offBecause('update.on_the_way', null)).toBeNull();
  });
});
