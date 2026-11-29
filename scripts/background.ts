import type {
  ApiKeys,
  ExtensionMessage,
  ModelId,
  Suggestion,
  SuggestionsResponse,
  SuggestionTypes
} from './types';
import { DEFAULT_PARAPHRASES, errorMessage, getStored, MODEL_LABELS, normalizeParaphraseCount } from './types';

interface ApiConfig {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string } }[];
}

interface ClaudeResponse {
  content?: { text?: string }[];
}

interface ApiErrorBody {
  error?: { message?: string };
}

const DEFAULT_FOCUS_AREAS: SuggestionTypes = {
  grammar: true,
  style: true,
  structure: true
};

// Get API key for a specific model
async function getApiKey(model: ModelId): Promise<string> {
  try {
    const { apiKeys } = (await browser.storage.local.get('apiKeys')) as { apiKeys?: Partial<ApiKeys> };
    if (!apiKeys || typeof apiKeys !== 'object') {
      throw new Error('API keys not properly initialized');
    }
    return apiKeys[model] || '';
  } catch (error) {
    console.error('Error getting API key:', error);
    return '';
  }
}

// Read enabled focus areas from storage
async function getFocusAreas(): Promise<SuggestionTypes> {
  try {
    const stored = await getStored({ suggestions: DEFAULT_FOCUS_AREAS });
    const raw = stored.suggestions;
    if (!raw || typeof raw !== 'object') {
      return DEFAULT_FOCUS_AREAS;
    }
    return {
      grammar: typeof raw.grammar === 'boolean' ? raw.grammar : true,
      style: typeof raw.style === 'boolean' ? raw.style : true,
      structure: typeof raw.structure === 'boolean' ? raw.structure : true
    };
  } catch (error) {
    console.error('Error getting focus areas:', error);
    return DEFAULT_FOCUS_AREAS;
  }
}

// Build system prompt dynamically from enabled focus areas
function buildSystemPrompt(focusAreas: SuggestionTypes): string {
  const criteria: string[] = [];

  if (focusAreas.grammar) {
    criteria.push('Grammar, spelling, and punctuation accuracy');
  }
  if (focusAreas.style) {
    criteria.push('Style consistency, clarity, tone appropriateness, and word choice precision');
  }
  if (focusAreas.structure) {
    criteria.push('Paragraph structure, sentence flow, and logical organization');
  }

  // Fallback if all toggles were unchecked so the model still returns valid suggestions
  if (criteria.length === 0) {
    criteria.push(
      'Grammar, spelling, and punctuation accuracy',
      'Style consistency, clarity, and word choice precision',
      'Paragraph structure and logical flow'
    );
  }

  const numberedCriteria = criteria.map((item, index) => `${index + 1}. ${item}`).join('\n');

  return `You are an expert writing assistant specializing in improving text quality. Analyze the text focusing specifically on:
${numberedCriteria}

Format your response as a valid JSON object with the following format:
{ "results": [
  {
    "improvedText": "string",
    "explanation": ["string"]
  }
] }

improvedText is the revised version of the text that improves quality.
explanation is an array of concise bullet strings explaining the changes made.
If the text already reads well with no needed changes, return { "results": [] }.`;
}

async function getParaphraseCount(): Promise<number> {
  try {
    const { paraphrases } = await getStored({ paraphrases: DEFAULT_PARAPHRASES });
    return normalizeParaphraseCount(paraphrases);
  } catch (error) {
    console.error('Error getting paraphrase count:', error);
    return DEFAULT_PARAPHRASES;
  }
}

const RESULT_FORMAT = `Format your response as a valid JSON object with the following format:
{ "results": [
  {
    "improvedText": "string",
    "explanation": ["string"]
  }
] }

improvedText is one complete rewritten version of the ORIGINAL TEXT.
explanation is an array of concise bullet strings describing how this version differs.`;

function buildAlternativesPrompt(count: number): string {
  const ask =
    count === 1
      ? 'Write one alternative version'
      : `Write ${count} alternative versions`;
  return `You are an expert writing assistant. The user has their ORIGINAL TEXT and a CURRENT SUGGESTION (an improved version of it). ${ask} of the ORIGINAL TEXT that improve it with clearly different wording from the CURRENT SUGGESTION${count === 1 ? '' : ' and from each other'}. Preserve the original meaning and language, and do not add new information.

${RESULT_FORMAT}`;
}

function buildRewritePrompt(): string {
  return `You are an expert writing assistant. The user has their ORIGINAL TEXT, a CURRENT SUGGESTION (the latest rewritten version), and an INSTRUCTION describing how they want the text changed. Rewrite the ORIGINAL TEXT following the INSTRUCTION. Treat relative instructions (for example "less formal", "shorter", "more confident") as relative to the CURRENT SUGGESTION. Preserve the original meaning unless the INSTRUCTION asks otherwise. Return exactly one result.

${RESULT_FORMAT}`;
}

function buildContextMessage(text: string, current: string, instruction?: string): string {
  const parts = [`ORIGINAL TEXT:\n"""\n${text}\n"""`, `CURRENT SUGGESTION:\n"""\n${current}\n"""`];
  if (instruction !== undefined) {
    parts.push(`INSTRUCTION:\n"""\n${instruction}\n"""`);
  }
  return parts.join('\n\n');
}

// Global error handler for background script
if (typeof window !== 'undefined') {
  window.onerror = (message, source, lineno, colno, error) => {
    console.error('Background Script Error:', { message, source, lineno, colno, error });
  };

  window.onunhandledrejection = (event) => {
    console.error('Unhandled Promise Rejection in Background Script:', event.reason);
  };
}

// Initialize default settings when the extension is installed
browser.runtime.onInstalled.addListener(async () => {
  try {
    const settings = await browser.storage.local
      .get({
        model: 'gpt',
        enabled: true,
        suggestions: { ...DEFAULT_FOCUS_AREAS },
        paraphrases: DEFAULT_PARAPHRASES,
        apiKeys: {
          gpt: '',
          claude: '',
          llama: '',
          deepseek: ''
        }
      })
      .catch((error: unknown) => {
        throw new Error(`Failed to get initial settings: ${errorMessage(error)}`);
      });

    await browser.storage.local.set(settings).catch((error: unknown) => {
      throw new Error(`Failed to save initial settings: ${errorMessage(error)}`);
    });

    console.log('Extension installed successfully');
  } catch (error) {
    console.error('Error during extension installation:', error);
  }
});

const USER_PROMPT = (text: string): string => text;

function getApiConfig(
  model: ModelId,
  apiKey: string,
  text: string,
  systemPrompt: string
): ApiConfig | undefined {
  const configs: Partial<Record<ModelId, ApiConfig>> = {
    gpt: {
      url: 'https://api.openai.com/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: {
        model: 'gpt-3.5-turbo',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: USER_PROMPT(text) }
        ]
      }
    },
    claude: {
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      },
      body: {
        model: 'claude-2',
        messages: [{ role: 'user', content: `${systemPrompt}\n\n${USER_PROMPT(text)}` }]
      }
    },
    deepseek: {
      url: 'https://api.deepseek.com/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: {
        model: 'deepseek-chat',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: USER_PROMPT(text) }
        ]
      }
    }
  };
  return configs[model];
}

// Extract the raw JSON text produced by the model from the provider response
function extractContent(model: ModelId, data: unknown): string | undefined {
  if (model === 'claude') {
    return (data as ClaudeResponse).content?.[0]?.text;
  }
  return (data as ChatCompletionResponse).choices?.[0]?.message?.content;
}

function stripMarkdownFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function sanitizeSuggestion(raw: unknown): Suggestion | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.improvedText !== 'string' || !record.improvedText.trim()) return undefined;
  const suggestion: Suggestion = { improvedText: record.improvedText };
  if (Array.isArray(record.explanation)) {
    suggestion.explanation = record.explanation.filter((e): e is string => typeof e === 'string');
  }
  return suggestion;
}

function parseSuggestions(model: ModelId, data: unknown, limit = Infinity): Suggestion[] {
  const label = MODEL_LABELS[model];
  const content = extractContent(model, data);
  if (!content) {
    throw new Error(`Invalid response format from ${label} API`);
  }

  try {
    const jsonContent = JSON.parse(stripMarkdownFence(content)) as { results?: unknown };
    if (Array.isArray(jsonContent.results)) {
      return jsonContent.results
        .map(sanitizeSuggestion)
        .filter((s): s is Suggestion => s !== undefined)
        .slice(0, limit);
    }
    throw new Error(`Invalid JSON format from ${label} API`);
  } catch (error) {
    console.error(`Error parsing ${label} response:`, error);
    throw new Error(`Failed to parse ${label} response as JSON`);
  }
}

async function requestSuggestions(
  model: ModelId,
  userContent: string,
  systemPrompt: string,
  limit = Infinity
): Promise<SuggestionsResponse> {
  const apiKey = await getApiKey(model);
  if (!apiKey) {
    return { error: 'Please set up your API key in the extension settings.' };
  }

  const config = getApiConfig(model, apiKey, userContent, systemPrompt);
  if (!config) {
    return { error: 'Selected model is not yet supported.' };
  }

  const response = await fetch(config.url, {
    method: 'POST',
    headers: config.headers,
    body: JSON.stringify(config.body)
  });

  if (!response.ok) {
    const errorData = (await response.json().catch(() => ({}))) as ApiErrorBody;
    throw new Error(`API error (${response.status}): ${errorData.error?.message || response.statusText}`);
  }

  const data: unknown = await response.json();
  if (!data) {
    throw new Error('Empty response from API');
  }

  return { suggestions: parseSuggestions(model, data, limit) };
}

// Handle messages from content script and popup
browser.runtime.onMessage.addListener(async (rawMessage: unknown) => {
  const message = rawMessage as ExtensionMessage;
  try {
    switch (message.type) {
      case 'getApiKey':
        return { apiKey: await getApiKey(message.model) };

      case 'requestSuggestions':
        return await requestSuggestions(
          message.model,
          message.text,
          buildSystemPrompt(await getFocusAreas())
        );

      case 'requestAlternatives': {
        const count = await getParaphraseCount();
        return await requestSuggestions(
          message.model,
          buildContextMessage(message.text, message.current),
          buildAlternativesPrompt(count),
          count
        );
      }

      case 'requestRewrite': {
        const instruction = message.instruction.trim();
        if (!instruction) {
          return { error: 'Please enter an instruction.' };
        }
        return await requestSuggestions(
          message.model,
          buildContextMessage(message.text, message.current, instruction),
          buildRewritePrompt(),
          1
        );
      }

      case 'openSettings':
        await browser.runtime.openOptionsPage();
        return { ok: true };

      case 'settingsUpdated': {
        // Broadcast settings update to all tabs
        const tabs = await browser.tabs.query({});
        tabs.forEach((tab) => {
          if (tab.id === undefined) return;
          browser.tabs
            .sendMessage(tab.id, { type: 'settingsUpdated', settings: message.settings })
            .catch(console.error);
        });
        return;
      }

      default:
        throw new Error(`Unknown message type: ${(message as { type?: unknown }).type}`);
    }
  } catch (error) {
    console.error('Error in message handler:', error);
    return { error: errorMessage(error) };
  }
});
