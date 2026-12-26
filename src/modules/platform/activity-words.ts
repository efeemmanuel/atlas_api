/** What someone did, as a sentence: the Activity screen and its exports read these. */
/** After the person's name. {it} is what it was done to, {biz} the business. Without {biz}, "in <business>" is added. */
const DID: Record<string, string> = {
  'platform.login': 'signed in',
  'platform.logout': 'signed out',
  'platform.login_failed': 'could not sign in',
  'platform.locked': 'was locked out after too many wrong tries',
  'platform.set_up': 'set up their account',
  'platform.admin_created': 'became a platform admin',
  'platform.admin_reset': 'had their sign-in reset',
  'platform.refresh_token_reused': 'was signed out for safety: an old session was used again',
  'platform.tenant_created': 'brought in {biz}',
  'platform.setup_changed': 'changed what {biz} has',
  'platform.tenant_suspended': 'suspended {biz}',
  'platform.tenant_reactivated': 'reactivated {biz}',
  'platform.entered': 'went into {biz}',
  'platform.person_unlocked': 'unlocked {it}',
  'platform.plan_created': 'made the plan {it}',
  'platform.plan_changed': 'changed the plan {it}',
  'platform.plan_deleted': 'deleted the plan {it}',
  'platform.plans_reordered': 'put the plans in another order',
  'platform.member_added': 'added {it} to the Atlas team',
  'platform.member_renamed': 'changed the name of {it}',
  'platform.member_roles_changed': 'changed what {it} can do',
  'platform.member_reset': 'reset the sign-in of {it}',
  'platform.member_turned_off': 'turned off the account of {it}',
  'platform.member_turned_on': 'turned the account of {it} back on',
  'platform.role_created': 'made the role {it}',
  'platform.role_changed': 'changed the role {it}',
  'platform.role_deleted': 'deleted the role {it}',
  'support.request_sent': 'started the support conversation {it} with {biz}',
  'support.replied': 'answered {biz} on {it}',
  'support.solved': 'marked {it} from {biz} as solved',
  'export.downloaded': 'saved {it} to a file in {biz}',
  'platform.activity_exported': 'saved the activity to a file',
  'billing.settings_changed': 'changed the billing settings',
  'billing.account_changed': 'changed how {biz} is billed',
  'billing.invoice_created': 'made the invoice {it} for {biz}',
  'billing.invoice_changed': 'changed the invoice {it} for {biz}',
  'billing.invoice_cancelled': 'cancelled the invoice {it} for {biz}',
  'billing.invoice_sent': 'emailed the invoice {it} to {biz}',
  'billing.payment_recorded': 'recorded a payment on {it} from {biz}',
  'billing.payment_reversed': 'reversed a payment on {it} from {biz}',
  'billing.payment_told': 'said {it} was paid for {biz}',
  'billing.payment_not_found': 'marked a payment on {it} from {biz} as not found',
  'invitation.accepted': 'joined {biz}',
  'tenant.registered': 'started {biz} on Atlas',
  'role.assigned': 'gave somebody a role',
  'employee.created': 'added an employee',
  'shipment.ready': 'marked the delivery {it} as ready',
  'shipment.delivered_with_proof': 'closed the delivery {it}: the receiver confirmed it',
  'custody.loading_confirmed': 'noted that the rider confirmed the load',
  'partner.address_added': 'added an address for a client',
  'partner.address_updated': 'changed an address of a client',
  'partner.address_removed': 'removed an address of a client',
  'role.scope_changed': 'changed the branches somebody works in',
  'road.reported': 'noted what the rider of {it} reported from the road',
  'road.handled': 'handled a problem on the road with {it}',
  'client_link.made': 'made the page of the client {it}',
  'client_link.renewed': 'gave the client {it} a new page address',
  'client_link.closed': 'closed the page of the client {it}',
  'delivery_request.accepted': 'accepted a delivery {it} sent',
  'delivery_request.refused': 'refused a delivery {it} sent',
  'zone.created': 'marked the zone {it} on the map',
  'zone.updated': 'changed the zone {it} on the map',
  'zone.removed': 'removed the zone {it} from the map',
  'message.sent': 'sent a message about {it}',
  'message.ready_saved': 'changed the ready message {it}',
  'message.ready_removed': 'removed the ready message {it}',
  'shipment.in_transit': 'marked the delivery {it} as on the road',
  'invitation.sent': 'invited {it} to {biz}',
  'invitation.resent': 'sent {it} the invitation to {biz} again',
  'invitation.revoked': 'cancelled the invitation of {it} to {biz}',
  'auth.password_reset_requested': 'sent a new-password link to {it}',
  'consent.published': 'put new words in use for {it}',
  'consent.exported': 'saved who agreed to what to a file',
  'template.made': 'made the message template {it}',
  'template.changed': 'changed the message template {it}',
  'template.used': 'chose the message template {it} to go out',
  'template.standard': 'stopped using the message template {it}',
  'template.deleted': 'deleted the message template {it}',
  'template.sent': 'sent the message {it}',
  'template.send_cancelled': 'cancelled the message {it}',
  'invoice.made': 'made invoice {it}',
  'invoice.voided': 'cancelled invoice {it}',
  'invoice.invoice_sent': 'sent invoice {it} to the client',
  'invoice.reminder_sent': 'reminded the client of invoice {it}',
  'invoice.receipt_sent': 'sent the client a receipt for {it}',
  'invoice.settings_changed': 'changed what goes on invoices',
  'payment.recorded': 'recorded payment {it}',
  'payment.reversed': 'took back payment {it}',
  'route.planned': 'planned the route {it}',
  'route.changed': 'changed the route {it}',
  'route.cancelled': 'cancelled the route {it}',
  'route.sent': 'sent out the route {it}',
  'shipment.delivered_without_code': 'marked {it} as delivered without the code',
  'rider_page.renewed': 'gave {it} a new address for their page',
  'shipment.receiver_said_came': 'got an answer of the receiver, if the rider came with {it}',
  'shipment.customer_answered': 'got an answer of the receiver about {it}',
  'shipment.truck_changed': 'changed the vehicle, or who goes along, of {it}',
  'cash.counted': 'counted cash for {it}',
  'cash.confirmed': 'counted {it} a second time',
  'cash.count_differed': 'counted another amount for {it}',
  'cash.count_cancelled': 'cancelled the cash count {it}',
  'cash.short_paid': 'wrote down missing cash that came in for {it}',
  'cash.short_let_off': 'let off missing cash of {it}',
  'cash.transfer_seen': 'saw the transfer for {it} in the bank',
  'cash.transfer_missing': 'found no transfer for {it} in the bank',
  'cash.corrected': 'changed what was collected for {it}',
  'cash.client_paid': 'paid a client, {it}',
  'rider_pay.rate_changed': 'changed how {it} is paid',
  'rider_pay.paid': 'paid a rider, {it}',
  'rider_pay.reversed': 'took back the payment to a rider {it}',
  'cash.payout_reversed': 'took back the payment to a client {it}',
  'vehicle.assigned': 'gave the vehicle {it} to a rider',
  'vehicle.taken_back': 'took the vehicle {it} back from its rider',
  'settings.organisation_updated': 'changed the settings of {biz}',
};
const NOUN: Record<string, string> = {
  partner: 'client', alert: 'notification', alert_rules: 'notification rules', bulk_job: 'import', custody: 'handover',
  location_zone: 'zone', driver: 'rider', shipment: 'delivery', shipment_reason: 'delivery reason', driver_document: 'rider document',
};
/** 'route.planned' = 'planned the route {it}'; 'vehicle.maintenance_started' = 'vehicle {it}: maintenance started'. */
export function sentence(action: string) {
  if (DID[action]) return DID[action];
  const [thing, verb = ''] = action.split('.');
  const noun = NOUN[thing] ?? thing.replaceAll('_', ' ');
  return /^[a-z]+ed$/.test(verb) ? `${verb} the ${noun} {it}` : `did this to the ${noun} {it}: ${verb.replaceAll('_', ' ')}`;
}


/** For the business itself, after the person's name: 'created the shipment SHP-00012'. Never an email: that can be private. */
export function didWhat(action: string, details: Record<string, unknown> | null, person: string | null, tenant: string) {
  const subject = ['name', 'number', 'code'].map((k) => details?.[k]).find((v) => typeof v === 'string' && v) as string | undefined;
  const it = subject ?? person ?? (action.startsWith('invitation.') ? 'somebody' : null);
  return sentence(action).replace(it ? '{it}' : ' {it}', it ?? '').replace('{biz}', tenant);
}

/** 'Ada Okafor suspended Chi Foods Ltd' */
export function inWords(action: string, admin: string, subject: string | null, tenant: string | null) {
  const said = sentence(action);
  const text = said.replace(subject ? '{it}' : ' {it}', subject ?? '').replace('{biz}', tenant ?? 'a business');
  return `${admin} ${text}${tenant && !said.includes('{biz}') ? ` in ${tenant}` : ''}`;
}
