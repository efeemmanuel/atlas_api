/** Checks the settings in .env when Atlas starts, so a mistake stops it there and not in front of a customer. */
const NEEDED = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME', 'JWT_ACCESS_SECRET'];
/** Live: whoever knows these can sign in as anyone, read every saved provider key, or work out every delivery code. */
const SECRETS = ['JWT_ACCESS_SECRET', 'INTEGRATIONS_KEY', 'DELIVERY_CODE_KEY'];
const SECRET_LENGTH = 32;

export function checkEnvironment(env: Record<string, unknown>) {
  const value = (k: string) => String(env[k] ?? '').trim();
  const wrong = NEEDED.filter((k) => !value(k)).map((k) => `${k} is missing.`);
  if (value('NODE_ENV') === 'production') {
    for (const k of SECRETS) if (value(k).length < SECRET_LENGTH || value(k).includes('change-me')) wrong.push(`${k} must be a random text of at least ${SECRET_LENGTH} characters (openssl rand -hex 32).`);
    for (const [i, a] of SECRETS.entries()) for (const b of SECRETS.slice(i + 1)) if (value(a) && value(a) === value(b)) wrong.push(`${a} and ${b} must differ.`);
    if (value('DB_PASSWORD') === 'change-me') wrong.push('DB_PASSWORD is still the example.');
    if (!['true', 'private'].includes(value('DB_SSL'))) wrong.push('DB_SSL must be true (encrypted to the database), or private when the database is on the same closed network.');
    if (!value('WEB_APP_URL').startsWith('https://')) wrong.push('WEB_APP_URL must start with https://.');
  }
  // Never the values themselves: this ends up in logs.
  if (wrong.length) throw new Error(`Atlas can't start. Check .env:\n- ${wrong.join('\n- ')}`);
  return env;
}
