/**
 * Integrations tests against a real Postgres database (separate atlas_test_integrations database).
 * No provider is ever called: global fetch is replaced and the requests it receives are checked.
 */
import { CONSENT_ENTITIES } from '../consent/consent.entity';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { User } from '../auth/entities/user.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { Integration, IntegrationCheck, IntegrationKind, StoredFile } from './integration.entity';
import { ProviderBusy } from './integrations.errors';
import { call } from './provider-call';
import { IntegrationsService } from './integrations.service';
import { AiService, FilesService, MessagingService } from './senders.service';

const T = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000bb';
const ada = { userId: '00000000-0000-4000-8000-000000000101', tenantId: T, email: 'ada@chifoods.com' };

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('Integrations (real database, providers faked)', () => {
  let db: DataSource, env: Record<string, string>, audit: { record: jest.Mock };
  let integrations: IntegrationsService, messaging: MessagingService, files: FilesService, ai: AiService;
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const reply = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  const lastRequest = () => {
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    return { url: String(url), headers: init.headers as Record<string, string>, body: init.body };
  };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_integrations', [...CONSENT_ENTITIES, Integration, IntegrationCheck, StoredFile, AuditLog, User, PlatformAdmin, PlatformRole]);
    env = { NODE_ENV: 'test', INTEGRATIONS_KEY: 'a-long-random-master-key-for-tests' };
    const config = { get: (k: string) => env[k] } as unknown as ConfigService;
    const real = new AuditService(db.getRepository(AuditLog));
    audit = { record: jest.fn((e) => real.record(e)) };
    integrations = new IntegrationsService(db.getRepository(Integration), config, audit as unknown as AuditService, db.getRepository(IntegrationCheck));
    messaging = new MessagingService(integrations, config, {} as any);
    files = new FilesService(integrations, db.getRepository(StoredFile));
    ai = new AiService(integrations);
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await db?.destroy();
  });

  beforeEach(() => fetchMock.mockReset());

  /** Connect, pass a check, and use it. */
  const golive = async (provider: string, dto: { settings: Record<string, string>; secrets: Record<string, string> }) => {
    reply({});
    await integrations.save(ada, provider, dto);
    return integrations.use(ada, provider);
  };

  it('asks again only when the service surely did nothing', async () => {
    const at = 'https://service.example.com';
    const fails = (code: string) => fetchMock.mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code } }));
    fails('ECONNREFUSED');
    reply({}, 429);
    reply({ ok: true });
    expect(await call('Service', at, { method: 'POST' })).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // It may have gone out: once is enough.
    for (const bad of [() => fails('ECONNRESET'), () => reply({}, 500), () => reply({}, 401)]) {
      fetchMock.mockReset();
      bad();
      await expect(call('Service', at, { method: 'POST' })).rejects.not.toBeInstanceOf(ProviderBusy);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    fetchMock.mockReset();
    for (let i = 0; i < 3; i++) reply({ message: 'Slow down' }, 429);
    await expect(call('Service', at, {})).rejects.toBeInstanceOf(ProviderBusy);
  });

  it('saves keys encrypted, never shows them, and keeps them when only settings change', async () => {
    const saved: any = await integrations.save(ada, 'zeptomail', { settings: { fromEmail: 'noreply@chifoods.com', fromName: 'Chi Foods' }, secrets: { token: 'zepto-secret-9f3a' } });
    expect(saved).toMatchObject({ key: 'zeptomail', canCheck: false, connection: { live: false, secretHint: { token: '…9f3a' }, lastTestOk: null } });
    expect(JSON.stringify([saved, await integrations.list(T), await integrations.get(T, 'zeptomail')])).not.toContain('zepto-secret');

    const [raw] = await db.query(`SELECT secret FROM integrations WHERE tenant_id = $1`, [T]);
    expect(raw.secret).not.toContain('zepto-secret'); // stored encrypted
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('zepto-secret'); // audit never has it

    await integrations.save(ada, 'zeptomail', { settings: { fromEmail: 'orders@chifoods.com', fromName: 'Chi Foods' } });
    expect((await integrations.resolveOne(T, 'zeptomail')).secrets.token).toBe('zepto-secret-9f3a');
  });

  it('is not used until a test has worked and someone switches it on', async () => {
    expect(await integrations.resolve(T, IntegrationKind.EMAIL)).toBeNull();
    await expectError(integrations.use(ada, 'zeptomail'), 'TEST_FIRST');
    await expectError(integrations.check(T, 'zeptomail'), 'NO_QUICK_CHECK');
    await integrations.noteTest(T, 'zeptomail', true, 'Test email sent.');
    expect(await integrations.use(ada, 'zeptomail')).toMatchObject({ connection: { live: true }, checks: [{ ok: true, source: 'test' }] });
    expect(await integrations.resolve(T, IntegrationKind.EMAIL)).toMatchObject({ provider: 'zeptomail', source: 'business' });
  });

  it('checks each provider’s required and unknown fields', async () => {
    for (const bad of ['pigeon', 'constructor']) await expectError(integrations.save(ada, bad, { secrets: { apiKey: 'x' } }), 'PROVIDER_UNKNOWN');
    await expectError(integrations.save(ada, 'termii', { settings: {}, secrets: { apiKey: 'x' } }), 'FIELD_REQUIRED');
    await expectError(integrations.save(ada, 'termii', { settings: { senderId: 'ChiFoods', colour: 'red' }, secrets: { apiKey: 'x' } }), 'FIELD_UNKNOWN');
    await expectError(integrations.save(ada, 'sendgrid', { settings: { fromEmail: 'a@chifoods.com', fromName: 'Chi' } }), 'FIELD_REQUIRED');
  });

  it('without INTEGRATIONS_KEY, keys cannot be saved', async () => {
    delete env.INTEGRATIONS_KEY;
    reply({});
    await expectError(integrations.save(ada, 'anthropic', { settings: { model: 'claude-sonnet-5-6' }, secrets: { apiKey: 'k' }, agreed: 0 }), 'INTEGRATIONS_KEY_MISSING');
    env.INTEGRATIONS_KEY = 'a-long-random-master-key-for-tests';
  });

  it('email goes through the business’s ZeptoMail; another business falls back to the platform account', async () => {
    reply({ data: [{ code: 'EM_104' }] });
    expect(await messaging.email(T, 'bisi@gmail.com', 'Hello', '<p>Hi</p>')).toEqual({ sent: true, provider: 'zeptomail', source: 'business' });
    const r = lastRequest();
    expect(r.url).toBe('https://api.zeptomail.com/v1.1/email');
    expect(r.headers.Authorization).toBe('Zoho-enczapikey zepto-secret-9f3a');
    expect(JSON.parse(r.body as string)).toMatchObject({ from: { address: 'orders@chifoods.com' }, to: [{ email_address: { address: 'bisi@gmail.com' } }] });

    expect(await messaging.email(OTHER, 'x@y.com', 'Hi', 'Hi')).toEqual({ sent: false, error: 'No email service is connected.' }); // no platform default yet
    Object.assign(env, { ZEPTOMAIL_TOKEN: 'platform-token', MAIL_FROM_EMAIL: 'noreply@atlas.ng' });
    reply({});
    expect(await messaging.email(OTHER, 'x@y.com', 'Hi', 'Hi')).toMatchObject({ sent: true, source: 'platform' });
    expect(lastRequest().headers.Authorization).toBe('Zoho-enczapikey platform-token');
  });

  it('a refusal in real use is kept in the history; working again clears it', async () => {
    reply({ error: { message: 'Invalid API Token found' } }, 401);
    expect(await messaging.email(T, 'bisi@gmail.com', 'Hi', 'Hi')).toMatchObject({ sent: false });
    expect(await integrations.get(T, 'zeptomail')).toMatchObject({ connection: { lastTestOk: false }, checks: [{ ok: false, source: 'use', detail: 'ZeptoMail refused the request: Invalid API Token found' }, {}] });
    reply({ error: { message: 'Invalid API Token found' } }, 401);
    const err: any = await messaging.email(T, 'bisi@gmail.com', 'Hi', 'Hi', { throwOnFail: true }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'PROVIDER_FAILED', message: 'ZeptoMail refused the request: Invalid API Token found' });
    reply({});
    await messaging.email(T, 'bisi@gmail.com', 'Hi', 'Hi');
    expect((await integrations.get(T, 'zeptomail')).connection).toMatchObject({ lastTestOk: true });
  });

  it('SMS via Termii sends the number without "+"', async () => {
    await golive('termii', { settings: { senderId: 'ChiFoods' }, secrets: { apiKey: 'termii-key' } });
    reply({ code: 'ok', message_id: '1' });
    expect(await messaging.sms(T, '+2348031234567', 'Your code is 123456')).toMatchObject({ sent: true, provider: 'termii' });
    expect(JSON.parse(lastRequest().body as string)).toMatchObject({ api_key: 'termii-key', to: '2348031234567', from: 'ChiFoods', sms: 'Your code is 123456' });
  });

  it('WhatsApp fills the approved template in order, and says why when Meta refuses', async () => {
    const p: any = { provider: 'whatsapp_cloud', source: 'business', settings: { phoneNumberId: '1055', templateName: 'delivery_update', templateLanguage: 'en' }, secrets: { accessToken: 'wa-token' } };
    reply({ messages: [{ id: 'wamid.1' }] });
    expect(await messaging.whatsapp(T, '+2348031234567', ['Ada', 'SHP-1'], { using: p })).toMatchObject({ sent: true });
    const [url, init] = (global.fetch as jest.Mock).mock.calls.at(-1)!;
    expect(String(url)).toMatch(/graph\.facebook\.com\/v\d+\.0\/1055\/messages$/);
    expect(JSON.parse(init.body)).toMatchObject({ to: '2348031234567', type: 'template', template: { name: 'delivery_update', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Ada' }, { type: 'text', text: 'SHP-1' }] }] } });
  });

  it('one failed send does not make a service with a good key "not working"', async () => {
    reply({ message: 'Invalid phone number' }, 400);
    reply({ balance: 500, currency: 'NGN' });
    expect(await messaging.sms(T, '+2340000', 'Hi')).toMatchObject({ sent: false });
    const s = await integrations.get(T, 'termii');
    expect(s.connection).toMatchObject({ lastTestOk: true });
    expect(s.checks.slice(0, 2)).toMatchObject([{ ok: true, source: 'check', detail: 'Termii accepted the key. Balance: 500 NGN. No SMS was sent.' }, { ok: false, source: 'use' }]);
  });

  it('uploads go to Cloudinary signed, in the business’s own folder, and are recorded', async () => {
    await expectError(files.upload(ada, { buffer: Buffer.from('x'), originalname: 'a.exe', mimetype: 'application/x-msdownload', size: 1 }), 'FILE_TYPE_NOT_ALLOWED');
    await expectError(files.upload(ada, { buffer: Buffer.from('x'), originalname: 'a.png', mimetype: 'image/png', size: 1 }), 'NOT_CONFIGURED');
    await golive('cloudinary', { settings: { cloudName: 'chifoods' }, secrets: { apiKey: '1234', apiSecret: 'shh' } });
    reply({ secure_url: 'https://res.cloudinary.com/chifoods/image/upload/v1/pod.png', public_id: `atlas/${T}/pod` });
    const f = await files.upload(ada, { buffer: Buffer.from('png-bytes'), originalname: 'pod.png', mimetype: 'image/png', size: 9 });
    const r = lastRequest();
    expect(r.url).toBe('https://api.cloudinary.com/v1_1/chifoods/auto/upload');
    const form = r.body as FormData;
    expect(form.get('folder')).toBe(`atlas/${T}`);
    expect(String(form.get('signature'))).toMatch(/^[0-9a-f]{40}$/);
    expect(form.has('api_secret')).toBe(false); // the secret only signs; it's never sent
    expect(await files.get(T, f.id)).toMatchObject({ originalName: 'pod.png', size: 9, url: expect.stringContaining('cloudinary') });
    await expectError(files.get(OTHER, f.id), 'FILE_NOT_FOUND');
  });

  it('AI uses the business’s own provider and model; switching keeps the other one saved', async () => {
    await expectError(ai.ask(T, 'hi'), 'NOT_CONFIGURED');
    expect(await integrations.aiStatus(T)).toEqual({ connected: false, working: null, key: null, provider: null, model: null });
    reply({});
    // Nothing did this job yet and the key works, so it is in use straight away.
    const key = { settings: { model: 'claude-sonnet-5-6' }, secrets: { apiKey: 'sk-ant-test' } };
    await expectError(integrations.save(ada, 'anthropic', key), 'CONSENT_NEEDED');
    expect((await integrations.get(T, 'anthropic')).consent).toMatchObject({ kind: 'ai', version: 0 });
    await integrations.save(ada, 'anthropic', { ...key, agreed: 0 });
    expect((await integrations.get(T, 'openai')).consent).toBeNull();
    expect((await integrations.get(OTHER, 'anthropic')).consent).not.toBeNull();
    expect(await integrations.aiStatus(T)).toEqual({ connected: true, working: true, key: 'anthropic', provider: 'Anthropic (Claude)', model: 'claude-sonnet-5-6' });
    reply({ content: [{ type: 'text', text: 'OK' }] });
    expect(await ai.ask(T, 'Reply OK', { system: 'Be brief' })).toEqual({ text: 'OK', provider: 'anthropic', model: 'claude-sonnet-5-6' });
    const r = lastRequest();
    expect(r.headers['x-api-key']).toBe('sk-ant-test');
    expect(JSON.parse(r.body as string)).toMatchObject({ model: 'claude-sonnet-5-6', system: 'Be brief', messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply OK' }] }] });

    await golive('openai', { settings: { model: 'gpt-5' }, secrets: { apiKey: 'sk-openai' } });
    reply({ choices: [{ message: { content: 'OK' } }] });
    expect((await ai.ask(T, 'Reply OK')).provider).toBe('openai');
    expect((await integrations.get(T, 'anthropic')).connection).toMatchObject({ live: false, lastTestOk: true });
    expect((await integrations.aiStatus(OTHER)).connected).toBe(false);
  });

  it('a service in use refuses new details that do not work, and keeps the old ones', async () => {
    reply({ error: { message: 'Incorrect API key provided' } }, 401);
    await expectError(integrations.save(ada, 'openai', { settings: { model: 'gpt-5' }, secrets: { apiKey: 'sk-wrong' } }), 'CHANGE_REFUSED');
    expect((await integrations.resolve(T, IntegrationKind.AI))!.secrets.apiKey).toBe('sk-openai');
  });

  it('the half-hourly check notices a key that stopped working, and history stays at 50', async () => {
    fetchMock.mockImplementation(async (url) => new Response('{"error":{"message":"Key revoked"}}', { status: String(url).includes('openai') ? 401 : 200 }));
    await integrations.checkAll();
    expect(await integrations.aiStatus(T)).toMatchObject({ connected: true, working: false });
    expect((await integrations.get(T, 'cloudinary')).connection).toMatchObject({ lastTestOk: true });
    for (let i = 0; i < 52; i++) await integrations.noteTest(T, 'openai', true, 'ok');
    expect(await db.getRepository(IntegrationCheck).countBy({ integrationId: (await integrations.get(T, 'openai')).connection!.id })).toBe(50);
  });

  it('switching off keeps the details; removing goes back to the platform default', async () => {
    expect(await integrations.off(ada, 'zeptomail')).toMatchObject({ connection: { live: false }, atlasDefault: true });
    expect(await integrations.resolve(T, IntegrationKind.EMAIL)).toMatchObject({ source: 'platform' });
    const after = await integrations.remove(ada, 'zeptomail');
    expect(after).toMatchObject({ connection: null, atlasDefault: true });
    expect(after.changes.map((c: { action: string }) => c.action)).toEqual(['integration.removed', 'integration.switched_off', 'integration.switched_on', 'integration.changed', 'integration.connected']);
    await expectError(integrations.remove(ada, 'zeptomail'), 'NOT_CONNECTED');
    await expectError(integrations.off({ ...ada, tenantId: OTHER }, 'openai'), 'NOT_CONNECTED'); // another business's
  });
});
