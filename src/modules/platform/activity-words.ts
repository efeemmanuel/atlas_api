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
  'platform.pack_created': 'made the sector pack {it}',
  'platform.pack_changed': 'changed the sector pack {it}',
  'platform.pack_deleted': 'deleted the sector pack {it}',
  'platform.packs_reordered': 'put the sector packs in another order',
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
  'invitation.sent': 'invited {it} to {biz}',
  'invitation.resent': 'sent {it} the invitation to {biz} again',
  'invitation.revoked': 'cancelled the invitation of {it} to {biz}',
  'auth.password_reset_requested': 'sent a new-password link to {it}',
  'platform.staff_exported': 'saved the {it} of the Atlas team to a file',
  'stock_count.started': 'started the stock count {it}',
  'stock_count.submitted': 'counted {it} and sent it for approval',
  'stock_count.taken_back': 'took back the stock count {it}',
  'stock_count.recount': 'asked for a recount of {it}',
  'stock_count.approved': 'approved the stock count {it}',
  'stock_count.cancelled': 'cancelled the stock count {it}',
  'handover.started': 'started the handover {it}',
  'handover.counts_differ': 'counted a different figure on the handover {it}',
  'handover.confirmed': 'counted the same on the handover {it}, so it went through',
  'handover.settled': 'settled the handover {it} after the counts differed',
  'handover.cancelled': 'cancelled the handover {it}',
  'handover.swapped': 'had somebody else picked to check the handover {it}',
  'staff.out_of_office': 'went out of office',
  'staff.back': 'came back to the office',
  'staff.placed': 'changed the job or place of {it}',
  'staff.allowance_changed': 'changed the leave days of {it}',
  'staff.department_added': 'made the department {it}',
  'staff.department_changed': 'changed the department {it}',
  'staff.department_deleted': 'deleted the department {it}',
  'staff.team_added': 'made the team {it}',
  'staff.team_changed': 'changed the team {it}',
  'staff.team_deleted': 'deleted the team {it}',
  'staff.leave_rules_changed': 'changed the leave rules',
  'staff.leave_type_added': 'added the leave {it}',
  'staff.leave_type_changed': 'changed the leave {it}',
  'staff.leave_asked': 'asked for leave ({it})',
  'staff.leave_approved': 'approved the leave {it}',
  'staff.leave_declined': 'declined the leave {it}',
  'staff.leave_cancelled': 'called off their leave {it}',
  'staff.leave_ended_early': 'came back early from their leave {it}',
  'settings.organisation_updated': 'changed the settings of {biz}',
};
const NOUN: Record<string, string> = {
  partner: 'customer or supplier', location: 'warehouse', cost: 'delivery cost', unit: 'unit of measure', alert: 'notification', alert_rules: 'notification rules', bulk_job: 'import', process_run: 'job', custody: 'handover',
  location_zone: 'zone', order_capture: 'order from a picture', document_capture: 'document from a picture',
};
/** 'order.created' = 'created the order {it}'; 'vehicle.maintenance_started' = 'vehicle {it}: maintenance started'. */
export function sentence(action: string) {
  if (DID[action]) return DID[action];
  const [thing, verb = ''] = action.split('.');
  const noun = NOUN[thing] ?? thing.replaceAll('_', ' ');
  return /^[a-z]+ed$/.test(verb) ? `${verb} the ${noun} {it}` : `did this to the ${noun} {it}: ${verb.replaceAll('_', ' ')}`;
}


/** 'Ada Okafor suspended Chi Foods Ltd' */
export function inWords(action: string, admin: string, subject: string | null, tenant: string | null) {
  const said = sentence(action);
  const text = said.replace(subject ? '{it}' : ' {it}', subject ?? '').replace('{biz}', tenant ?? 'a business');
  return `${admin} ${text}${tenant && !said.includes('{biz}') ? ` in ${tenant}` : ''}`;
}
