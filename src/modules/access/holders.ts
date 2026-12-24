/** People whose role holds permission $2 in branch $3 of business $1. Starts at FROM; add conditions with AND. */
export const HOLDERS = `FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id
  WHERE u.tenant_id = $1 AND u.status = 'active' AND (r.is_system OR r.permissions ? $2) AND (a.scope_type = 'tenant' OR $3::uuid = ANY(a.branch_ids))`;
