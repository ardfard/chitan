export type ModelId = 'gpt' | 'claude' | 'llama' | 'deepseek';

export interface SuggestionTypes {
  grammar: boolean;
  style: boolean;
  structure: boolean;
}

export interface Settings {
  enabled: boolean;
  model: ModelId;
  suggestions: SuggestionTypes;
}

export type ApiKeys = Record<ModelId, string>;

export interface Suggestion {
  improvedText: string;
  explanation?: string[];
}

// Number of alternatives returned per "Suggest alternatives" click
// (stored in browser.storage.local under the key `paraphrases`)
export const MIN_PARAPHRASES = 1;
export const MAX_PARAPHRASES = 5;
export const DEFAULT_PARAPHRASES = 3;

export function normalizeParaphraseCount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_PARAPHRASES;
  return Math.min(MAX_PARAPHRASES, Math.max(MIN_PARAPHRASES, Math.round(n)));
}

export interface GetApiKeyMessage {
  type: 'getApiKey';
  model: ModelId;
}

export interface RequestSuggestionsMessage {
  type: 'requestSuggestions';
  text: string;
  model: ModelId;
}

// "Suggest alternatives" on a suggestion card. Rewrites `text` (the original
// field text) into N alternatives that differ from `current` (the version shown
// on the card). Returns SuggestionsResponse with up to N suggestions.
export interface RequestAlternativesMessage {
  type: 'requestAlternatives';
  text: string;
  current: string;
  model: ModelId;
}

// "Custom instruction" on a suggestion card. Rewrites `text` (the original field
// text) following `instruction`, interpreting relative instructions ("less
// formal", "shorter") against `current`. Returns SuggestionsResponse with one
// suggestion.
export interface RequestRewriteMessage {
  type: 'requestRewrite';
  text: string;
  current: string;
  instruction: string;
  model: ModelId;
}

export interface SettingsUpdatedMessage {
  type: 'settingsUpdated';
  settings: Settings;
}

export interface OpenSettingsMessage {
  type: 'openSettings';
}

export type ExtensionMessage =
  | GetApiKeyMessage
  | RequestSuggestionsMessage
  | RequestAlternativesMessage
  | RequestRewriteMessage
  | SettingsUpdatedMessage
  | OpenSettingsMessage;

export interface SuggestionsResponse {
  suggestions?: Suggestion[];
  error?: string;
}

export const MODEL_IDS: readonly ModelId[] = ['gpt', 'claude', 'llama', 'deepseek'];

export const MODEL_LABELS: Record<ModelId, string> = {
  gpt: 'GPT',
  claude: 'Claude',
  llama: 'LLaMA',
  deepseek: 'DeepSeek'
};

export function isModelId(value: unknown): value is ModelId {
  return typeof value === 'string' && (MODEL_IDS as readonly string[]).includes(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Typed wrapper around storage.local.get with defaults
export async function getStored<T extends object>(defaults: T): Promise<T> {
  return (await browser.storage.local.get({ ...defaults } as Record<string, unknown>)) as unknown as T;
}
