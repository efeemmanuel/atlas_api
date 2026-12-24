/**
 * The providers each kind supports: which settings and secrets they need, and the default model
 * suggestion for AI. Plain data, so the API can list them and the DTO can be checked against them.
 */
import { IntegrationKind } from './integration.entity';

export interface ProviderDef {
  kind: IntegrationKind;
  label: string;
  settings: string[];
  optionalSettings?: string[];
  secrets: string[];
  example?: Record<string, string>;
}

export const PROVIDERS: Record<string, ProviderDef> = {
  zeptomail: { kind: IntegrationKind.EMAIL, label: 'ZeptoMail', settings: ['fromEmail', 'fromName'], secrets: ['token'] },
  sendgrid: { kind: IntegrationKind.EMAIL, label: 'SendGrid', settings: ['fromEmail', 'fromName'], secrets: ['apiKey'] },
  brevo: { kind: IntegrationKind.EMAIL, label: 'Brevo', settings: ['fromEmail', 'fromName'], secrets: ['apiKey'] },
  termii: { kind: IntegrationKind.SMS, label: 'Termii', settings: ['senderId'], secrets: ['apiKey'] },
  africastalking: { kind: IntegrationKind.SMS, label: "Africa's Talking", settings: ['username'], optionalSettings: ['senderId'], secrets: ['apiKey'] },
  whatsapp_cloud: { kind: IntegrationKind.WHATSAPP, label: 'WhatsApp Business (Meta)', settings: ['phoneNumberId', 'templateName', 'templateLanguage'], secrets: ['accessToken'], example: { templateName: 'delivery_update', templateLanguage: 'en' } },
  cloudinary: { kind: IntegrationKind.STORAGE, label: 'Cloudinary', settings: ['cloudName'], optionalSettings: ['folder'], secrets: ['apiKey', 'apiSecret'] },
  anthropic: { kind: IntegrationKind.AI, label: 'Anthropic (Claude)', settings: ['model'], secrets: ['apiKey'], example: { model: 'claude-sonnet-5-6' } },
  openai: { kind: IntegrationKind.AI, label: 'OpenAI', settings: ['model'], secrets: ['apiKey'], example: { model: 'gpt-5' } },
  gemini: { kind: IntegrationKind.AI, label: 'Google Gemini', settings: ['model'], secrets: ['apiKey'], example: { model: 'gemini-3.5-flash-lite' } },
};
