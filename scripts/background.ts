import type {
  ApiKeys,
  ExtensionMessage,
  ModelId,
  Suggestion,
  SuggestionsResponse
} from './types';
import { errorMessage } from './types';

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
        suggestions: {
          grammar: true,
          style: true,
          structure: true
        },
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

// Unified system prompt for all models
const SYSTEM_PROMPT = `You are an expert writing assistant specializing in improving text quality. Analyze the text for:
1. Grammar, spelling, and punctuation accuracy
2. Clarity and readability of expression
3. Paragraph structure and logical flow
4. Word choice precision and effectiveness
5. Style consistency and tone appropriateness

Format your response as a valid JSON object with the following format:
{ "results": [
  {
    "improvedText": "string",
    "explanation": [ "string"]
  },
  {
    "improvedText": "string",
    "explanation": [ "string"]
  },
  ...
]
}

improvedText is the text that has been changed to improve the text quality.
explanation is an array of strings, each representing an explanation for the suggestion
`;

const USER_PROMPT = (text: string): string => `${text}"`;

function getApiConfig(model: ModelId, apiKey: string, text: string): ApiConfig | undefined {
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
          { role: 'system', content: SYSTEM_PROMPT },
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
        messages: [{ role: 'user', content: `${SYSTEM_PROMPT}\n\n${USER_PROMPT(text)}` }]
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
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: USER_PROMPT(text) }
        ]
      }
    }
  };
  return configs[model];
}

const MODEL_LABELS: Record<ModelId, string> = {
  gpt: 'GPT',
  claude: 'Claude',
  llama: 'LLaMA',
  deepseek: 'DeepSeek'
};

// Extract the raw JSON text produced by the model from the provider response
function extractContent(model: ModelId, data: unknown): string | undefined {
  if (model === 'claude') {
    return (data as ClaudeResponse).content?.[0]?.text;
  }
  return (data as ChatCompletionResponse).choices?.[0]?.message?.content;
}

function parseSuggestions(model: ModelId, data: unknown): Suggestion[] {
  const label = MODEL_LABELS[model];
  const content = extractContent(model, data);
  if (!content) {
    throw new Error(`Invalid response format from ${label} API`);
  }

  try {
    const jsonContent = JSON.parse(content) as { results?: unknown };
    if (Array.isArray(jsonContent.results)) {
      return jsonContent.results as Suggestion[];
    }
    throw new Error(`Invalid JSON format from ${label} API`);
  } catch (error) {
    console.error(`Error parsing ${label} response:`, error);
    throw new Error(`Failed to parse ${label} response as JSON`);
  }
}

async function requestSuggestions(model: ModelId, text: string): Promise<SuggestionsResponse> {
  const apiKey = await getApiKey(model);
  if (!apiKey) {
    return { error: 'Please set up your API key in the extension settings.' };
  }

  const config = getApiConfig(model, apiKey, text);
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

  return { suggestions: parseSuggestions(model, data) };
}

// Handle messages from content script and popup
browser.runtime.onMessage.addListener(async (rawMessage: unknown) => {
  const message = rawMessage as ExtensionMessage;
  try {
    switch (message.type) {
      case 'getApiKey':
        return { apiKey: await getApiKey(message.model) };

      case 'requestSuggestions':
        return await requestSuggestions(message.model, message.text);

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
