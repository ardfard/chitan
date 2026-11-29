import type { ApiKeys, ModelId } from '../scripts/types';
import {
  DEFAULT_PARAPHRASES,
  errorMessage,
  isModelId,
  MAX_PARAPHRASES,
  MIN_PARAPHRASES,
  normalizeParaphraseCount
} from '../scripts/types';

// Global error handlers
window.addEventListener('error', (event) => {
  console.error('Settings Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Settings:', event.reason);
});

const DEFAULT_API_KEYS: ApiKeys = {
  gpt: '',
  claude: '',
  llama: '',
  deepseek: ''
};

const VALIDATION_ERROR_MESSAGES: Record<ModelId, string> = {
  gpt: 'OpenAI keys should start with sk- and be at least 20 characters.',
  claude: 'Anthropic keys should start with sk-ant- and be at least 20 characters.',
  deepseek: 'DeepSeek keys should start with sk- and be at least 20 characters.',
  llama: 'LLaMA keys should be at least 16 characters.'
};

interface ProviderField {
  model: ModelId;
  card: HTMLElement;
  input: HTMLInputElement;
  inputGroup: HTMLElement;
  statusPill: HTMLElement | null;
  clearBtn: HTMLButtonElement | null;
  errorEl: HTMLElement | null;
}

function getInputModel(input: HTMLInputElement): ModelId {
  const model = input.dataset.model;
  if (!isModelId(model)) {
    throw new Error('Invalid model data attribute');
  }
  return model;
}

function isValidApiKey(apiKey: string, model: ModelId): boolean {
  if (!apiKey) {
    return true; // Empty string is always valid (clears key)
  }

  switch (model) {
    case 'gpt':
      return /^sk-[a-zA-Z0-9_-]{20,}$/.test(apiKey);
    case 'claude':
      return /^sk-ant-[a-zA-Z0-9_-]{20,}$/.test(apiKey);
    case 'deepseek':
      return /^sk-[a-zA-Z0-9_-]{20,}$/.test(apiKey);
    case 'llama':
      return apiKey.length >= 16;
  }
}

function normalizeStoredApiKeys(raw: unknown): ApiKeys {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_API_KEYS };
  }

  const record = raw as Partial<Record<ModelId, unknown>>;
  return {
    gpt: typeof record.gpt === 'string' ? record.gpt : '',
    claude: typeof record.claude === 'string' ? record.claude : '',
    llama: typeof record.llama === 'string' ? record.llama : '',
    deepseek: typeof record.deepseek === 'string' ? record.deepseek : ''
  };
}

function setFieldError(field: ProviderField, message: string | null): void {
  if (message) {
    field.inputGroup.classList.add('input-group--error');
    field.input.setAttribute('aria-invalid', 'true');
    if (field.errorEl) {
      field.errorEl.textContent = message;
      field.errorEl.hidden = false;
    }
  } else {
    field.inputGroup.classList.remove('input-group--error');
    field.input.removeAttribute('aria-invalid');
    if (field.errorEl) {
      field.errorEl.textContent = '';
      field.errorEl.hidden = true;
    }
  }
}

function setStatusPill(
  pill: HTMLElement | null,
  variant: 'configured' | 'empty' | 'error' | 'soon',
  label: string
): void {
  if (!pill) return;
  pill.className = `status-pill status-pill--${variant}`;
  pill.textContent = label;
}

function syncFieldState(field: ProviderField, showErrorIfInvalid: boolean): boolean {
  if (field.input.disabled) {
    return true;
  }

  const rawValue = field.input.value;
  const trimmed = rawValue.trim();

  if (field.clearBtn) {
    field.clearBtn.hidden = rawValue.length === 0;
  }

  if (trimmed.length === 0) {
    setFieldError(field, null);
    setStatusPill(field.statusPill, 'empty', 'Not set');
    return true;
  }

  if (isValidApiKey(trimmed, field.model)) {
    setFieldError(field, null);
    setStatusPill(field.statusPill, 'configured', 'Configured');
    return true;
  }

  const alreadyShowingError = field.errorEl !== null && !field.errorEl.hidden;
  if (showErrorIfInvalid || alreadyShowingError) {
    setFieldError(field, VALIDATION_ERROR_MESSAGES[field.model]);
    setStatusPill(field.statusPill, 'error', 'Invalid');
  } else {
    setStatusPill(field.statusPill, 'empty', 'Not set');
  }

  return false;
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const apiKeyInputs = document.querySelectorAll<HTMLInputElement>('.api-key-input');
    const showHideButtons = document.querySelectorAll<HTMLButtonElement>('.show-hide-btn');
    const paraphraseButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.segmented-option[data-paraphrases]')
    );
    const saveButton = document.getElementById('save') as HTMLButtonElement | null;
    const statusToast = document.getElementById('status-toast');
    const statusToastText = document.getElementById('status-toast-text');

    if (
      !apiKeyInputs.length ||
      !paraphraseButtons.length ||
      !saveButton ||
      !statusToast ||
      !statusToastText
    ) {
      throw new Error('Failed to initialize UI elements');
    }

    let toastTimer: number | null = null;

    const showToast = (state: 'success' | 'error', message: string, durationMs?: number): void => {
      if (toastTimer !== null) {
        window.clearTimeout(toastTimer);
        toastTimer = null;
      }

      statusToast.dataset.state = state;
      statusToastText.textContent = message;

      if (durationMs !== undefined) {
        toastTimer = window.setTimeout(() => {
          statusToast.dataset.state = 'idle';
          toastTimer = null;
        }, durationMs);
      }
    };

    const clearToast = (): void => {
      if (toastTimer !== null) {
        window.clearTimeout(toastTimer);
        toastTimer = null;
      }
      statusToast.dataset.state = 'idle';
      statusToastText.textContent = '';
    };

    // Build structured field list
    const fields: ProviderField[] = [];
    apiKeyInputs.forEach((input) => {
      const model = getInputModel(input);
      const card = input.closest<HTMLElement>('.provider-card');
      const inputGroup = input.closest<HTMLElement>('.input-group');
      if (!card || !inputGroup) {
        throw new Error(`Missing container for provider: ${model}`);
      }

      fields.push({
        model,
        card,
        input,
        inputGroup,
        statusPill: card.querySelector<HTMLElement>(`[data-status-for="${model}"]`),
        clearBtn: card.querySelector<HTMLButtonElement>('.clear-key-btn'),
        errorEl: card.querySelector<HTMLElement>('.field-error')
      });
    });

    // Load saved settings safely (defaults cleanly on fresh install)
    const stored = (await browser.storage.local.get(['apiKeys', 'paraphrases']).catch((error: unknown) => {
      throw new Error(`Failed to load settings: ${errorMessage(error)}`);
    })) as { apiKeys?: unknown; paraphrases?: unknown };

    const apiKeys = normalizeStoredApiKeys(stored?.apiKeys);
    let selectedParaphrases = normalizeParaphraseCount(stored?.paraphrases ?? DEFAULT_PARAPHRASES);

    const syncParaphrasesUI = (moveFocus: boolean): void => {
      for (const button of paraphraseButtons) {
        const value = Number(button.dataset.paraphrases);
        const isSelected = value === selectedParaphrases;
        button.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        button.tabIndex = isSelected ? 0 : -1;
        if (isSelected && moveFocus) {
          button.focus();
        }
      }
    };

    const setParaphrases = (nextValue: number, moveFocus: boolean): void => {
      const normalized = normalizeParaphraseCount(nextValue);
      if (normalized !== selectedParaphrases) {
        selectedParaphrases = normalized;
        if (statusToast.dataset.state === 'success') {
          clearToast();
        }
      }
      syncParaphrasesUI(moveFocus);
    };

    syncParaphrasesUI(false);

    // Apply saved keys and sync UI badges
    for (const field of fields) {
      field.input.value = apiKeys[field.model] || '';
      syncFieldState(field, false);
    }

    let isSaving = false;

    const handleSave = async (): Promise<void> => {
      if (isSaving) return;

      const newApiKeys: ApiKeys = { ...DEFAULT_API_KEYS };
      const invalidFields: ProviderField[] = [];

      for (const field of fields) {
        const trimmed = field.input.value.trim();

        if (!field.input.disabled) {
          field.input.value = trimmed;
          const valid = syncFieldState(field, true);
          if (!valid) {
            invalidFields.push(field);
          }
        }

        newApiKeys[field.model] = trimmed;
      }

      if (invalidFields.length > 0) {
        const summary =
          invalidFields.length === 1
            ? 'Please fix the highlighted API key.'
            : `Please fix the ${invalidFields.length} highlighted API keys.`;
        showToast('error', summary);
        invalidFields[0].input.focus();
        return;
      }

      isSaving = true;
      saveButton.disabled = true;

      try {
        await browser.storage.local
          .set({ apiKeys: newApiKeys, paraphrases: selectedParaphrases })
          .catch((error: unknown) => {
            throw new Error(`Failed to save settings: ${errorMessage(error)}`);
          });

        showToast('success', 'Settings saved locally', 3500);
      } catch (error) {
        console.error('Error saving settings:', error);
        showToast('error', errorMessage(error));
      } finally {
        isSaving = false;
        saveButton.disabled = false;
      }
    };

    // Wire Paraphrases segmented radio control (click + keyboard navigation)
    for (const button of paraphraseButtons) {
      const optionValue = Number(button.dataset.paraphrases);

      button.addEventListener('click', () => {
        setParaphrases(optionValue, false);
      });

      button.addEventListener('keydown', (event) => {
        let nextValue: number | null = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          nextValue = selectedParaphrases >= MAX_PARAPHRASES ? MIN_PARAPHRASES : selectedParaphrases + 1;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          nextValue = selectedParaphrases <= MIN_PARAPHRASES ? MAX_PARAPHRASES : selectedParaphrases - 1;
        } else if (event.key === 'Home') {
          nextValue = MIN_PARAPHRASES;
        } else if (event.key === 'End') {
          nextValue = MAX_PARAPHRASES;
        }

        if (nextValue !== null) {
          event.preventDefault();
          setParaphrases(nextValue, true);
        }
      });
    }

    // Wire live input, blur, and clear button events
    for (const field of fields) {
      if (field.input.disabled) {
        continue;
      }

      field.input.addEventListener('input', () => {
        syncFieldState(field, false);
        if (statusToast.dataset.state === 'success') {
          clearToast();
        }
      });

      field.input.addEventListener('blur', () => {
        if (field.input.value.trim().length > 0) {
          syncFieldState(field, true);
        }
      });

      field.input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void handleSave();
        }
      });

      if (field.clearBtn) {
        field.clearBtn.addEventListener('click', () => {
          field.input.value = '';
          syncFieldState(field, false);
          if (statusToast.dataset.state !== 'idle') {
            clearToast();
          }
          field.input.focus();
        });
      }
    }

    // Wire Show/Hide toggle buttons using closest('.input-group')
    showHideButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const input = button.closest('.input-group')?.querySelector<HTMLInputElement>('.api-key-input');
        if (!input || input.disabled) {
          return;
        }

        const reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        button.setAttribute('aria-pressed', reveal ? 'true' : 'false');
        const label = reveal ? 'Hide API key' : 'Show API key';
        button.setAttribute('aria-label', label);
        button.title = label;
      });
    });

    saveButton.addEventListener('click', () => {
      void handleSave();
    });

    // Support Ctrl+S / Cmd+S keyboard shortcut to save
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
      }
    });
  } catch (error) {
    console.error('Error initializing settings:', error);
    showErrorContainer(errorMessage(error));
  }
});

// Safe DOM error fallback (zero innerHTML)
function showErrorContainer(message: string): void {
  const container = document.createElement('div');
  container.className = 'error-container';
  container.setAttribute('role', 'alert');

  const heading = document.createElement('h3');
  heading.textContent = 'Error Initializing Settings';
  container.appendChild(heading);

  const text = document.createElement('p');
  text.textContent = message;
  container.appendChild(text);

  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Retry';
  button.addEventListener('click', () => window.location.reload());
  container.appendChild(button);

  document.body.textContent = '';
  document.body.appendChild(container);
}
