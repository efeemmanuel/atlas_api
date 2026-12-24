/** Checks the settings in .env when Atlas starts, so a mistake stops it there and not in front of a customer. */
const NEEDED = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME', 'JWT_ACCESS_SECRET'];
/** Live: whoever knows these can sign in as anyone, or read every saved provider key. */
const SECRETS = ['JWT_ACCESS_SECRET', 'INTEGRATIONS_KEY'];
const SECRET_LENGTH = 32;

export function checkEnvironment(env: Record<string, unknown>) {
  const value = (k: string) => String(env[k] ?? '').trim();
  const wrong = NEEDED.filter((k) => !value(k)).map((k) => `${k} is missing.`);
  if (value('NODE_ENV') === 'production') {
    for (const k of SECRETS) if (value(k).length < SECRET_LENGTH || value(k).includes('change-me')) wrong.push(`${k} must be a random text of at least ${SECRET_LENGTH} characters (openssl rand -hex 32).`);
    if (value('JWT_ACCESS_SECRET') && value('JWT_ACCESS_SECRET') === value('INTEGRATIONS_KEY')) wrong.push('JWT_ACCESS_SECRET and INTEGRATIONS_KEY must differ.');
    if (value('DB_PASSWORD') === 'change-me') wrong.push('DB_PASSWORD is still the example.');
    if (!value('WEB_APP_URL').startsWith('https://')) wrong.push('WEB_APP_URL must start with https://.');
  }
  // Never the values themselves: this ends up in logs.
  if (wrong.length) throw new Error(`Atlas can't start. Check .env:\n- ${wrong.join('\n- ')}`);
  return env;
}
