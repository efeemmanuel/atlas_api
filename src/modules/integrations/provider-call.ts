/** One request to a provider (plain fetch, no SDKs), and a harmless one that only proves the key works. */
import { IntegrationErrors, ProviderBusy } from './integrations.errors';
import type { ResolvedIntegration } from './integrations.service';

/** It never reached the provider, so asking again can't send or charge anything twice. */
const NOT_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];
/** Too many requests, or closed for a moment: the provider did nothing with it. */
const BUSY = [429, 503];
const WAITS_MS = process.env.NODE_ENV === 'test' ? [0, 0] : [500, 1500];

/**
 * One request, and a readable error from the provider's reply when it fails. Tried again (twice, shortly after) only when the
 * provider surely did nothing: after a timeout a message may have gone out, and must not go twice. Still busy is a ProviderBusy.
 */
export async function call(provider: string, url: string, init: RequestInit): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      return await once(provider, url, init);
    } catch (e) {
      if (!(e instanceof ProviderBusy) || i >= WAITS_MS.length) throw e;
      await new Promise((r) => setTimeout(r, WAITS_MS[i]));
    }
  }
}

async function once(provider: string, url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause;
    throw NOT_SENT.includes(cause?.code ?? '') ? IntegrationErrors.providerBusy(provider, cause!.code!) : IntegrationErrors.providerFailed(provider, (e as Error).message);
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
    throw BUSY.includes(res.status) ? IntegrationErrors.providerBusy(provider, String(detail)) : IntegrationErrors.providerFailed(provider, String(detail));
  }
  return body;
}

export const WHATSAPP_URL = 'https://graph.facebook.com/v23.0';

type Connection = Pick<ResolvedIntegration, 'provider' | 'settings' | 'secrets'>;

/** Reads something small with the saved key: nothing is sent or stored. AI asks a tiny question (a few tokens). Providers without such a request are missing here. */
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
  // AI: a tiny real question (a few tokens), because a model can be listed yet closed to the key, as Gemini does with retired models.
  anthropic: async ({ settings: s, secrets: k }) => {
    await call('Anthropic', 'https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': k.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: s.model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    return `${s.model} answered a tiny test question.`;
  },
  openai: async ({ settings: s, secrets: k }) => {
    await call('OpenAI', 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: s.model, max_completion_tokens: 16, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    return `${s.model} answered a tiny test question.`;
  },
  gemini: async ({ settings: s, secrets: k }) => {
    await call('Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': k.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hi' }] }], generationConfig: { maxOutputTokens: 16 } }),
    });
    return `${s.model} answered a tiny test question.`;
  },
};

export const canCheck = (provider: string) => provider in CHECKS;
export const checkConnection = (c: Connection) => CHECKS[c.provider](c);
