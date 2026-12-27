/** Wrong tries at a password, for the people of a business (`users`) and the Atlas team (`platform_admins`). */
import { createHash } from 'crypto';
import type { Repository } from 'typeorm';

// Brute-force protection settings.
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

/**
 * Takes one try BEFORE the password is looked at, in one step in the database, so many guesses at the same moment can't slip past the limit.
 * The last one locks the account; signing in after all clears it. null = locked, so nothing may be looked at.
 */
export async function takeTry(repo: Repository<any>, table: 'users' | 'platform_admins', id: string): Promise<{ failures: number; locked: boolean } | null> {
  const [rows] = await repo.query(
    `UPDATE ${table} SET failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
            locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + $3 * interval '1 minute' END
      WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING failed_login_count AS n`,
    [id, MAX_FAILED_LOGINS, LOCK_MINUTES],
  );
  return rows.length ? { failures: rows[0].n || MAX_FAILED_LOGINS, locked: !rows[0].n } : null;
}

/** Goes into a sign-in, and is compared on every request: a new password ends every older sign-in at once. */
export const passwordMark = (passwordHash: string) => createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
