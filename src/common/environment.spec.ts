import { checkEnvironment } from './environment';

const good = {
  NODE_ENV: 'production', DB_HOST: 'db', DB_PORT: '5432', DB_USERNAME: 'atlas', DB_PASSWORD: 'b7Kq', DB_NAME: 'atlas', DB_SSL: 'true',
  JWT_ACCESS_SECRET: 'a'.repeat(64), INTEGRATIONS_KEY: 'b'.repeat(64), DELIVERY_CODE_KEY: 'c'.repeat(64), WEB_APP_URL: 'https://atlas.example.com',
};

describe('Settings check at start', () => {
  it('lets good settings through, and development stay simple', () => {
    expect(checkEnvironment(good)).toBe(good);
    expect(() => checkEnvironment({ ...good, NODE_ENV: 'development', JWT_ACCESS_SECRET: 'short', INTEGRATIONS_KEY: '', DELIVERY_CODE_KEY: '', WEB_APP_URL: '' })).not.toThrow();
  });

  it.each([
    [{ DB_HOST: '' }, 'DB_HOST is missing'],
    [{ JWT_ACCESS_SECRET: 'change-me-access-secret-and-some-more-text' }, 'JWT_ACCESS_SECRET must be'],
    [{ INTEGRATIONS_KEY: 'short' }, 'INTEGRATIONS_KEY must be'],
    [{ INTEGRATIONS_KEY: good.JWT_ACCESS_SECRET }, 'must differ'],
    [{ DELIVERY_CODE_KEY: '' }, 'DELIVERY_CODE_KEY must be'],
    [{ DELIVERY_CODE_KEY: 'dev' }, 'DELIVERY_CODE_KEY must be'],
    [{ DELIVERY_CODE_KEY: good.INTEGRATIONS_KEY }, 'must differ'],
    [{ DB_SSL: '' }, 'DB_SSL must be'],
    [{ WEB_APP_URL: 'http://atlas.example.com' }, 'https://'],
  ])('refuses to start live with %j', (change, says) => {
    expect(() => checkEnvironment({ ...good, ...change })).toThrow(says);
  });

  it('never prints a secret', () => {
    try {
      checkEnvironment({ ...good, INTEGRATIONS_KEY: 'my-secret' });
    } catch (e) {
      expect((e as Error).message).not.toContain('my-secret');
    }
  });
});
