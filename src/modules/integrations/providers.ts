/**
 * The providers each kind supports: which settings and secrets they need. Plain data, so the API can list them and the DTO can be checked against them.
 */
import type { ConsentKind } from '../consent/consent.entity';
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
  /** Speech to text: where the recording goes, and what the service calls each part. All of them take a form and answer { text }. */
  hears?: { url: string; file: string; model?: string; language?: string; key: (k: string) => Record<string, string>; also?: Record<string, string> };
}

/** What somebody agrees to before a key of this kind is saved. */
export const CONSENT_FOR: Partial<Record<IntegrationKind, ConsentKind>> = { [IntegrationKind.AI]: 'ai', [IntegrationKind.SPEECH]: 'voice' };
const bearer = (k: string) => ({ Authorization: `Bearer ${k}` });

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
  // Speech to text, chosen the same way. The language is optional: without it the service finds out by itself.
  openai_speech: { kind: IntegrationKind.SPEECH, label: 'OpenAI speech', settings: ['model'], secrets: ['apiKey'], example: { model: 'gpt-transcribe' }, hears: { url: 'https://api.openai.com/v1/audio/transcriptions', file: 'file', model: 'model', key: bearer, also: { response_format: 'json' } } },
  groq_speech: { kind: IntegrationKind.SPEECH, label: 'Groq speech', settings: ['model'], optionalSettings: ['language'], secrets: ['apiKey'], example: { model: 'whisper-large-v3-turbo', language: 'en' }, hears: { url: 'https://api.groq.com/openai/v1/audio/transcriptions', file: 'file', model: 'model', language: 'language', key: bearer, also: { response_format: 'json' } } },
  elevenlabs: { kind: IntegrationKind.SPEECH, label: 'ElevenLabs', settings: ['model'], optionalSettings: ['language'], secrets: ['apiKey'], example: { model: 'scribe_v2', language: 'en' }, hears: { url: 'https://api.elevenlabs.io/v1/speech-to-text', file: 'file', model: 'model_id', language: 'language_code', key: (k) => ({ 'xi-api-key': k }), also: { tag_audio_events: 'false' } } },
  spitch: { kind: IntegrationKind.SPEECH, label: 'Spitch', settings: [], optionalSettings: ['language'], secrets: ['apiKey'], example: { language: 'en' }, hears: { url: 'https://api.spitch.app/v1/transcriptions', file: 'content', language: 'language', key: bearer } },
};
