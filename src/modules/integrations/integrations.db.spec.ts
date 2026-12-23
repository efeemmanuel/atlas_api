/**
 * Integrations tests against a real Postgres database (separate atlas_test_integrations database).
 * No provider is ever called: global fetch is replaced and the requests it receives are checked.
 */
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { Integration, IntegrationKind, StoredFile } from './integration.entity';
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
    db = await openTestDb('atlas_test_integrations', [Integration, StoredFile]);
    env = { NODE_ENV: 'test', INTEGRATIONS_KEY: 'a-long-random-master-key-for-tests' };
    const config = { get: (k: string) => env[k] } as unknown as ConfigService;
    audit = { record: jest.fn() };
    integrations = new IntegrationsService(db.getRepository(Integration), config, audit as unknown as AuditService);
    messaging = new MessagingService(integrations, config);
    files = new FilesService(integrations, db.getRepository(StoredFile));
    ai = new AiService(integrations);
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await db?.destroy();
  });

  beforeEach(() => fetchMock.mockReset());

  it('saves keys encrypted, never shows them, and keeps them when only settings change', async () => {
    const saved: any = await integrations.save(ada, IntegrationKind.EMAIL, { provider: 'zeptomail', settings: { fromEmail: 'noreply@chifoods.com', fromName: 'Chi Foods' }, secrets: { token: 'zepto-secret-9f3a' } });
    expect(saved).toMatchObject({ source: 'business', provider: 'zeptomail', secretHint: { token: '…9f3a' } });
    expect(saved).not.toHaveProperty('secret');
    expect(JSON.stringify(await integrations.list(T))).not.toContain('zepto-secret');

    const [raw] = await db.query(`SELECT secret FROM integrations WHERE tenant_id = $1`, [T]);
    expect(raw.secret).not.toContain('zepto-secret'); // stored encrypted
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('zepto-secret'); // audit never has it

    await integrations.save(ada, IntegrationKind.EMAIL, { provider: 'zeptomail', settings: { fromEmail: 'orders@chifoods.com', fromName: 'Chi Foods' } });
    expect((await integrations.resolve(T, IntegrationKind.EMAIL))!.secrets.token).toBe('zepto-secret-9f3a');
  });

  it('checks each provider’s required and unknown fields', async () => {
    await expectError(integrations.save(ada, IntegrationKind.EMAIL, { provider: 'termii', secrets: { apiKey: 'x' } }), 'PROVIDER_UNKNOWN');
    await expectError(integrations.save(ada, IntegrationKind.SMS, { provider: 'termii', settings: {}, secrets: { apiKey: 'x' } }), 'FIELD_REQUIRED');
    await expectError(integrations.save(ada, IntegrationKind.SMS, { provider: 'termii', settings: { senderId: 'ChiFoods', colour: 'red' }, secrets: { apiKey: 'x' } }), 'FIELD_UNKNOWN');
    // Switching provider needs new keys: the old provider's aren't carried over.
    await expectError(integrations.save(ada, IntegrationKind.EMAIL, { provider: 'sendgrid', settings: { fromEmail: 'a@chifoods.com', fromName: 'Chi' } }), 'FIELD_REQUIRED');
  });

  it('without INTEGRATIONS_KEY, keys cannot be saved', async () => {
    delete env.INTEGRATIONS_KEY;
    await expectError(integrations.save(ada, IntegrationKind.AI, { provider: 'anthropic', settings: { model: 'claude-sonnet-5-6' }, secrets: { apiKey: 'k' } }), 'INTEGRATIONS_KEY_MISSING');
    env.INTEGRATIONS_KEY = 'a-long-random-master-key-for-tests';
  });

  it('email goes through the business’s ZeptoMail; another business falls back to the platform account', async () => {
    reply({ data: [{ code: 'EM_104' }] });
    expect(await messaging.email(T, 'bisi@gmail.com', 'Hello', '<p>Hi</p>')).toEqual({ sent: true, provider: 'zeptomail', source: 'business' });
    const r = lastRequest();
    expect(r.url).toBe('https://api.zeptomail.com/v1.1/email');
    expect(r.headers.Authorization).toBe('Zoho-enczapikey zepto-secret-9f3a');
    expect(JSON.parse(r.body as string)).toMatchObject({ from: { address: 'orders@chifoods.com' }, to: [{ email_address: { address: 'bisi@gmail.com' } }] });

    expect(await messaging.email(OTHER, 'x@y.com', 'Hi', 'Hi')).toEqual({ sent: false }); // no platform default yet
    Object.assign(env, { ZEPTOMAIL_TOKEN: 'platform-token', MAIL_FROM_EMAIL: 'noreply@atlas.ng' });
    reply({});
    expect(await messaging.email(OTHER, 'x@y.com', 'Hi', 'Hi')).toMatchObject({ sent: true, source: 'platform' });
    expect(lastRequest().headers.Authorization).toBe('Zoho-enczapikey platform-token');
  });

  it('a provider refusal: callers get sent:false, the test route gets PROVIDER_FAILED with the reason', async () => {
    reply({ error: { message: 'Invalid API Token found' } }, 401);
    expect(await messaging.email(T, 'bisi@gmail.com', 'Hi', 'Hi')).toMatchObject({ sent: false });
    reply({ error: { message: 'Invalid API Token found' } }, 401);
    const err: any = await messaging.email(T, 'bisi@gmail.com', 'Hi', 'Hi', { throwOnFail: true }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'PROVIDER_FAILED', message: 'ZeptoMail refused the request: Invalid API Token found' });
  });

  it('SMS via Termii sends the number without "+"', async () => {
    await integrations.save(ada, IntegrationKind.SMS, { provider: 'termii', settings: { senderId: 'ChiFoods' }, secrets: { apiKey: 'termii-key' } });
    reply({ code: 'ok', message_id: '1' });
    expect(await messaging.sms(T, '+2348031234567', 'Your code is 123456')).toMatchObject({ sent: true, provider: 'termii' });
    expect(JSON.parse(lastRequest().body as string)).toMatchObject({ api_key: 'termii-key', to: '2348031234567', from: 'ChiFoods', sms: 'Your code is 123456' });
  });

  it('uploads go to Cloudinary signed, in the business’s own folder, and are recorded', async () => {
    await expectError(files.upload(ada, { buffer: Buffer.from('x'), originalname: 'a.exe', mimetype: 'application/x-msdownload', size: 1 }), 'FILE_TYPE_NOT_ALLOWED');
    await expectError(files.upload(ada, { buffer: Buffer.from('x'), originalname: 'a.png', mimetype: 'image/png', size: 1 }), 'NOT_CONFIGURED');
    await integrations.save(ada, IntegrationKind.STORAGE, { provider: 'cloudinary', settings: { cloudName: 'chifoods' }, secrets: { apiKey: '1234', apiSecret: 'shh' } });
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

  it('AI uses the business’s own provider and model', async () => {
    await expectError(ai.ask(T, 'hi'), 'NOT_CONFIGURED');
    await integrations.save(ada, IntegrationKind.AI, { provider: 'anthropic', settings: { model: 'claude-sonnet-5-6' }, secrets: { apiKey: 'sk-ant-test' } });
    reply({ content: [{ type: 'text', text: 'OK' }] });
    expect(await ai.ask(T, 'Reply OK', { system: 'Be brief' })).toEqual({ text: 'OK', provider: 'anthropic', model: 'claude-sonnet-5-6' });
    const r = lastRequest();
    expect(r.headers['x-api-key']).toBe('sk-ant-test');
    expect(JSON.parse(r.body as string)).toMatchObject({ model: 'claude-sonnet-5-6', system: 'Be brief', messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply OK' }] }] });

    await integrations.save(ada, IntegrationKind.AI, { provider: 'openai', settings: { model: 'gpt-5' }, secrets: { apiKey: 'sk-openai' } });
    reply({ choices: [{ message: { content: 'OK' } }] });
    expect((await ai.ask(T, 'Reply OK')).provider).toBe('openai');
  });

  it('removing goes back to the platform default', async () => {
    expect(await integrations.remove(ada, IntegrationKind.EMAIL)).toMatchObject({ source: 'platform', provider: 'zeptomail' });
    await expectError(integrations.remove(ada, IntegrationKind.EMAIL), 'NOT_CONNECTED');
  });
});
