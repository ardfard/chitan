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

export interface GetApiKeyMessage {
  type: 'getApiKey';
  model: ModelId;
}

export interface RequestSuggestionsMessage {
  type: 'requestSuggestions';
  text: string;
  model: ModelId;
}

export interface SettingsUpdatedMessage {
  type: 'settingsUpdated';
  settings: Settings;
}

export type ExtensionMessage =
  | GetApiKeyMessage
  | RequestSuggestionsMessage
  | SettingsUpdatedMessage;

export interface SuggestionsResponse {
  suggestions?: Suggestion[];
  error?: string;
}

export const MODEL_IDS: readonly ModelId[] = ['gpt', 'claude', 'llama', 'deepseek'];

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
