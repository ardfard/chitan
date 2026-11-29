import type { ApiKeys, ModelId } from '../scripts/types';
import { errorMessage, isModelId } from '../scripts/types';

// Global error handler
window.addEventListener('error', (event) => {
  console.error('Settings Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

// Global promise rejection handler
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Settings:', event.reason);
});

function getInputModel(input: HTMLInputElement): ModelId {
  const model = input.dataset.model;
  if (!isModelId(model)) {
    throw new Error('Invalid model data attribute');
  }
  return model;
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const apiKeyInputs = document.querySelectorAll<HTMLInputElement>('.api-key-input');
    const showHideButtons = document.querySelectorAll<HTMLButtonElement>('.show-hide-btn');
    const saveButton = document.getElementById('save') as HTMLButtonElement | null;

    if (!apiKeyInputs.length || !showHideButtons.length || !saveButton) {
      throw new Error('Failed to initialize UI elements');
    }

    // Load saved API keys
    const { apiKeys } = (await browser.storage.local.get('apiKeys').catch((error: unknown) => {
      throw new Error(`Failed to load API keys: ${errorMessage(error)}`);
    })) as { apiKeys?: Partial<ApiKeys> };

    if (!apiKeys || typeof apiKeys !== 'object') {
      throw new Error('API keys not properly initialized');
    }

    // Apply saved API keys to UI
    try {
      apiKeyInputs.forEach((input) => {
        input.value = apiKeys[getInputModel(input)] || '';
      });
    } catch (error) {
      throw new Error(`Failed to apply API keys to UI: ${errorMessage(error)}`);
    }

    // Handle show/hide password buttons
    showHideButtons.forEach((button) => {
      button.addEventListener('click', () => {
        try {
          const input = button.previousElementSibling;
          if (!(input instanceof HTMLInputElement)) {
            throw new Error('Failed to find input element');
          }

          if (input.type === 'password') {
            input.type = 'text';
            button.textContent = 'Hide';
          } else {
            input.type = 'password';
            button.textContent = 'Show';
          }
        } catch (error) {
          console.error('Error toggling password visibility:', error);
          alert('Failed to toggle password visibility');
        }
      });
    });

    // Save API keys
    saveButton.addEventListener('click', async () => {
      try {
        const newApiKeys: Partial<ApiKeys> = {};

        // Validate and collect API keys
        for (const input of apiKeyInputs) {
          const model = getInputModel(input);
          const apiKey = input.value.trim();
          // Basic API key validation
          if (apiKey && !isValidApiKey(apiKey, model)) {
            throw new Error(`Invalid API key format for ${model}`);
          }

          newApiKeys[model] = apiKey;
        }

        // Save to storage
        await browser.storage.local.set({ apiKeys: newApiKeys }).catch((error: unknown) => {
          throw new Error(`Failed to save API keys: ${errorMessage(error)}`);
        });

        showSuccessMessage(saveButton);
      } catch (error) {
        console.error('Error saving API keys:', error);
        showErrorMessage(saveButton, errorMessage(error));
      }
    });
  } catch (error) {
    console.error('Error initializing settings:', error);
    showErrorContainer(errorMessage(error));
  }
});

// Helper function to validate API keys
function isValidApiKey(apiKey: string, model: ModelId): boolean {
  const patterns: Record<ModelId, RegExp> = {
    gpt: /^sk-[a-zA-Z0-9]{32,}$/,
    claude: /^[a-zA-Z0-9_-]{40,}$/,
    llama: /^[a-zA-Z0-9_-]{32,}$/,
    deepseek: /^[a-zA-Z0-9_-]{32,}$/
  };

  if (!apiKey) return true; // Empty key is valid (for removal)
  return patterns[model].test(apiKey);
}

// Show a transient message next to the given element
function showTransientMessage(anchor: HTMLElement, className: string, text: string, duration: number): void {
  const element = document.createElement('div');
  element.className = className;
  element.textContent = text;
  anchor.parentElement?.appendChild(element);

  setTimeout(() => element.classList.add('show'), 10);
  setTimeout(() => {
    element.classList.remove('show');
    setTimeout(() => element.remove(), 300);
  }, duration);
}

function showSuccessMessage(anchor: HTMLElement): void {
  showTransientMessage(anchor, 'success-message', 'API keys saved successfully!', 3000);
}

function showErrorMessage(anchor: HTMLElement, message: string): void {
  showTransientMessage(anchor, 'error-message', `Error: ${message}`, 5000);
}

// Replace innerHTML error container with safe DOM manipulation
function showErrorContainer(message: string): void {
  const container = document.createElement('div');
  container.className = 'error-container';

  const heading = document.createElement('h3');
  heading.textContent = 'Error Initializing Settings';
  container.appendChild(heading);

  const text = document.createElement('p');
  text.textContent = message;
  container.appendChild(text);

  const button = document.createElement('button');
  button.textContent = 'Retry';
  button.onclick = () => window.location.reload();
  container.appendChild(button);

  // Clear and append
  document.body.textContent = '';
  document.body.appendChild(container);
}
