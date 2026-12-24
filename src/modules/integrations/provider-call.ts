/** One request to a provider (plain fetch, no SDKs), and a harmless one that only proves the key works. */
import { IntegrationErrors } from './integrations.errors';
import type { ResolvedIntegration } from './integrations.service';

/** fetch, and a readable error from the provider's reply when it fails. */
export async function call(provider: string, url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw IntegrationErrors.providerFailed(provider, (e as Error).message);
  }
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const detail = body?.error?.message ?? body?.message ?? body?.error?.details?.[0]?.message ?? body?.errors?.[0]?.message ?? (typeof body === 'string' ? body.slice(0, 200) : `HTTP ${res.status}`);
    throw IntegrationErrors.providerFailed(provider, String(detail));
  }
  return body;
}

export const WHATSAPP_URL = 'https://graph.facebook.com/v23.0';

type Connection = Pick<ResolvedIntegration, 'provider' | 'settings' | 'secrets'>;

/** Reads something small with the saved key: nothing is sent, stored or charged. Providers without such a request are missing here. */
const CHECKS: Record<string, (c: Connection) => Promise<string>> = {
  sendgrid: async ({ secrets: k }) => {
    await call('SendGrid', 'https://api.sendgrid.com/v3/scopes', { headers: { Authorization: `Bearer ${k.apiKey}` } });
    return 'SendGrid accepted the key. No email was sent.';
  },
  brevo: async ({ secrets: k }) => {
    await call('Brevo', 'https://api.brevo.com/v3/account', { headers: { 'api-key': k.apiKey, Accept: 'application/json' } });
    return 'Brevo accepted the key. No email was sent.';
  },
  termii: async ({ secrets: k }) => {
    const r = await call('Termii', `https://api.ng.termii.com/api/get-balance?api_key=${encodeURIComponent(k.apiKey)}`, {});
    return `Termii accepted the key.${r?.balance !== undefined ? ` Balance: ${r.balance} ${r.currency ?? ''}`.trimEnd() + '.' : ''} No SMS was sent.`;
  },
  africastalking: async ({ settings: s, secrets: k }) => {
    const host = s.username === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
    await call("Africa's Talking", `https://${host}/version1/user?username=${encodeURIComponent(s.username)}`, { headers: { apiKey: k.apiKey, Accept: 'application/json' } });
    return "Africa's Talking accepted the key. No SMS was sent.";
  },
  whatsapp_cloud: async ({ settings: s, secrets: k }) => {
    const r = await call('WhatsApp', `${WHATSAPP_URL}/${encodeURIComponent(s.phoneNumberId)}?fields=display_phone_number`, { headers: { Authorization: `Bearer ${k.accessToken}` } });
    return `WhatsApp accepted the token${r?.display_phone_number ? ` for ${r.display_phone_number}` : ''}. No message was sent.`;
  },
  cloudinary: async ({ settings: s, secrets: k }) => {
    const basic = Buffer.from(`${k.apiKey}:${k.apiSecret}`).toString('base64');
    await call('Cloudinary', `https://api.cloudinary.com/v1_1/${encodeURIComponent(s.cloudName)}/ping`, { headers: { Authorization: `Basic ${basic}` } });
    return 'Cloudinary accepted the key. Nothing was uploaded.';
  },
  anthropic: async ({ settings: s, secrets: k }) => {
    await call('Anthropic', `https://api.anthropic.com/v1/models/${encodeURIComponent(s.model)}`, { headers: { 'x-api-key': k.apiKey, 'anthropic-version': '2023-06-01' } });
    return `Anthropic accepted the key and has the model ${s.model}.`;
  },
  openai: async ({ settings: s, secrets: k }) => {
    await call('OpenAI', `https://api.openai.com/v1/models/${encodeURIComponent(s.model)}`, { headers: { Authorization: `Bearer ${k.apiKey}` } });
    return `OpenAI accepted the key and has the model ${s.model}.`;
  },
  gemini: async ({ settings: s, secrets: k }) => {
    await call('Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}`, { headers: { 'x-goog-api-key': k.apiKey } });
    return `Gemini accepted the key and has the model ${s.model}.`;
  },
};

export const canCheck = (provider: string) => provider in CHECKS;
export const checkConnection = (c: Connection) => CHECKS[c.provider](c);
