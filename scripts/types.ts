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

// "Suggest alternative" on a suggestion card. Rewrites `text` (the original
// field text) into one alternative that differs from `current` (the version
// shown on the card). Returns SuggestionsResponse with one suggestion.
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

// Right-click "Alternatives for selection" on a word/phrase inside a suggestion
// card. Returns drop-in replacements for `selection` at [start, end) in `sentence`.
export interface RequestSpanAlternativesMessage {
  type: 'requestSpanAlternatives';
  sentence: string;
  selection: string;
  start: number;
  end: number;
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
  | RequestSpanAlternativesMessage
  | SettingsUpdatedMessage
  | OpenSettingsMessage;

export interface SuggestionsResponse {
  suggestions?: Suggestion[];
  error?: string;
}

export interface SpanAlternativesResponse {
  alternatives?: string[];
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
