/**
 * The providers each kind supports: which settings and secrets they need. Plain data, so the API can list them and the DTO can be checked against them.
 */
import { IntegrationKind } from './integration.entity';

export interface ProviderDef {
  kind: IntegrationKind;
  label: string;
  settings: string[];
  optionalSettings?: string[];
  secrets: string[];
  example?: Record<string, string>;
  /** An AI that speaks the usual "chat completions": where, and what it calls the most it may write. Fixed here, so nobody can make Atlas call an address of their own. */
  chat?: { url: string; most: 'max_tokens' | 'max_completion_tokens' };
}

export const PROVIDERS: Record<string, ProviderDef> = {
  zeptomail: { kind: IntegrationKind.EMAIL, label: 'ZeptoMail', settings: ['fromEmail', 'fromName'], secrets: ['token'] },
  sendgrid: { kind: IntegrationKind.EMAIL, label: 'SendGrid', settings: ['fromEmail', 'fromName'], secrets: ['apiKey'] },
  brevo: { kind: IntegrationKind.EMAIL, label: 'Brevo', settings: ['fromEmail', 'fromName'], secrets: ['apiKey'] },
  termii: { kind: IntegrationKind.SMS, label: 'Termii', settings: ['senderId'], secrets: ['apiKey'] },
  africastalking: { kind: IntegrationKind.SMS, label: "Africa's Talking", settings: ['username'], optionalSettings: ['senderId'], secrets: ['apiKey'] },
  whatsapp_cloud: { kind: IntegrationKind.WHATSAPP, label: 'WhatsApp Business (Meta)', settings: ['phoneNumberId', 'templateName', 'templateLanguage'], secrets: ['accessToken'], example: { templateName: 'delivery_update', templateLanguage: 'en' } },
  cloudinary: { kind: IntegrationKind.STORAGE, label: 'Cloudinary', settings: ['cloudName'], optionalSettings: ['folder'], secrets: ['apiKey', 'apiSecret'] },
  // AI: the business (or Atlas, in .env) picks the service and types the model, so a new model needs no new version of Atlas.
  openai: { kind: IntegrationKind.AI, label: 'OpenAI', settings: ['model'], secrets: ['apiKey'], example: { model: 'gpt-5.4-mini' }, chat: { url: 'https://api.openai.com/v1/chat/completions', most: 'max_completion_tokens' } },
  gemini: { kind: IntegrationKind.AI, label: 'Google Gemini', settings: ['model'], secrets: ['apiKey'], example: { model: 'gemini-3.8-flash' } },
  openrouter: { kind: IntegrationKind.AI, label: 'OpenRouter', settings: ['model'], secrets: ['apiKey'], example: { model: 'openai/gpt-5.4-mini' }, chat: { url: 'https://openrouter.ai/api/v1/chat/completions', most: 'max_tokens' } },
  groq: { kind: IntegrationKind.AI, label: 'Groq', settings: ['model'], secrets: ['apiKey'], example: { model: 'openai/gpt-oss-120b' }, chat: { url: 'https://api.groq.com/openai/v1/chat/completions', most: 'max_completion_tokens' } },
  deepseek: { kind: IntegrationKind.AI, label: 'DeepSeek', settings: ['model'], secrets: ['apiKey'], example: { model: 'deepseek-flash' }, chat: { url: 'https://api.deepseek.com/chat/completions', most: 'max_tokens' } },
  anthropic: { kind: IntegrationKind.AI, label: 'Anthropic', settings: ['model'], secrets: ['apiKey'], example: { model: 'claude-sonnet-5-6' } },
};
