import type { ApiKeys, ModelId, Settings, SettingsUpdatedMessage, SuggestionTypes } from '../scripts/types';
import { errorMessage, getStored, isModelId } from '../scripts/types';

interface PopupStorage {
  model: ModelId;
  enabled: boolean;
  suggestions: SuggestionTypes;
  apiKeys: Partial<ApiKeys>;
}

const PROVIDER_NAMES: Record<ModelId, string> = {
  gpt: 'OpenAI',
  claude: 'Anthropic',
  deepseek: 'DeepSeek',
  llama: 'LLaMA'
};

// Global error handlers
window.addEventListener('error', (event) => {
  console.error('Popup Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Popup:', event.reason);
});

function getElement<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function hasConfiguredKey(apiKeys: Partial<ApiKeys>, model: ModelId): boolean {
  const key = apiKeys[model];
  return typeof key === 'string' && key.trim().length > 0;
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const modelSelect = getElement<HTMLSelectElement>('model');
    const enableButton = getElement<HTMLButtonElement>('enable');
    const settingsButton = getElement<HTMLButtonElement>('settings');
    const bannerAddKeyButton = getElement<HTMLButtonElement>('banner-add-key');
    const grammarCheckbox = getElement<HTMLInputElement>('grammar');
    const styleCheckbox = getElement<HTMLInputElement>('style');
    const structureCheckbox = getElement<HTMLInputElement>('structure');
    const statusBadge = getElement<HTMLSpanElement>('status-badge');
    const statusBadgeText = getElement<HTMLSpanElement>('status-badge-text');
    const missingKeyBanner = getElement<HTMLDivElement>('missing-key-banner');
    const missingKeyTitle = getElement<HTMLParagraphElement>('missing-key-title');
    const missingKeySubtitle = getElement<HTMLParagraphElement>('missing-key-subtitle');
    const keyStatusBadge = getElement<HTMLSpanElement>('key-status-badge');
    const keyStatusText = getElement<HTMLSpanElement>('key-status-text');
    const saveStatus = getElement<HTMLSpanElement>('save-status');

    if (
      !modelSelect ||
      !enableButton ||
      !settingsButton ||
      !bannerAddKeyButton ||
      !grammarCheckbox ||
      !styleCheckbox ||
      !structureCheckbox ||
      !statusBadge ||
      !statusBadgeText ||
      !missingKeyBanner ||
      !missingKeyTitle ||
      !missingKeySubtitle ||
      !keyStatusBadge ||
      !keyStatusText ||
      !saveStatus
    ) {
      throw new Error('Failed to initialize popup UI elements');
    }

    const defaults: PopupStorage = {
      model: 'gpt',
      enabled: true,
      suggestions: {
        grammar: true,
        style: true,
        structure: true
      },
      apiKeys: {}
    };

    const stored = await getStored<PopupStorage>(defaults).catch((error: unknown) => {
      throw new Error(`Failed to load settings: ${errorMessage(error)}`);
    });

    let currentEnabled = typeof stored.enabled === 'boolean' ? stored.enabled : true;
    let currentModel: ModelId = isModelId(stored.model) ? stored.model : 'gpt';
    let currentApiKeys: Partial<ApiKeys> =
      stored.apiKeys && typeof stored.apiKeys === 'object' ? stored.apiKeys : {};

    const initialSuggestions: SuggestionTypes = {
      grammar: stored.suggestions?.grammar ?? true,
      style: stored.suggestions?.style ?? true,
      structure: stored.suggestions?.structure ?? true
    };

    let saveStatusTimer: ReturnType<typeof setTimeout> | undefined;
    let saveSequence = 0;

    function updateStatusIndicator(enabled: boolean): void {
      enableButton!.setAttribute('aria-checked', String(enabled));
      statusBadge!.classList.toggle('is-active', enabled);
      statusBadgeText!.textContent = enabled ? 'Active' : 'Paused';
    }

    function updateKeyStatusUI(model: ModelId): void {
      if (model === 'llama') {
        keyStatusBadge!.className = 'key-badge is-soon';
        keyStatusText!.textContent = 'Coming soon';

        missingKeyBanner!.classList.add('is-neutral');
        missingKeyTitle!.textContent = 'LLaMA integration coming soon';
        missingKeySubtitle!.textContent = 'Select OpenAI, Anthropic, or DeepSeek to start';
        bannerAddKeyButton!.hidden = true;
        missingKeyBanner!.hidden = false;
        return;
      }

      missingKeyBanner!.classList.remove('is-neutral');

      if (hasConfiguredKey(currentApiKeys, model)) {
        keyStatusBadge!.className = 'key-badge is-ready';
        keyStatusText!.textContent = 'Key ready';
        missingKeyBanner!.hidden = true;
      } else {
        keyStatusBadge!.className = 'key-badge is-missing';
        keyStatusText!.textContent = 'No key';

        missingKeyTitle!.textContent = `No ${PROVIDER_NAMES[model]} key configured`;
        missingKeySubtitle!.textContent = 'Add your key in Settings to start';
        bannerAddKeyButton!.hidden = false;
        missingKeyBanner!.hidden = false;
      }
    }

    function setSaveStatus(mode: 'idle' | 'saved' | 'error', detail?: string): void {
      if (saveStatusTimer !== undefined) {
        clearTimeout(saveStatusTimer);
        saveStatusTimer = undefined;
      }

      saveStatus!.classList.remove('is-saved', 'is-error');
      saveStatus!.removeAttribute('title');

      if (mode === 'saved') {
        saveStatus!.classList.add('is-saved');
        saveStatus!.textContent = '\u2713 Saved';
        saveStatusTimer = setTimeout(() => {
          saveStatus!.classList.remove('is-saved');
          saveStatus!.textContent = 'Auto-save on';
          saveStatusTimer = undefined;
        }, 1800);
      } else if (mode === 'error') {
        saveStatus!.classList.add('is-error');
        saveStatus!.textContent = 'Save failed';
        if (detail) {
          saveStatus!.title = detail;
        }
      } else {
        saveStatus!.textContent = 'Auto-save on';
      }
    }

    async function notifyActiveTab(settings: Settings): Promise<void> {
      try {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        const tabId = tabs[0]?.id;
        if (tabId !== undefined) {
          const message: SettingsUpdatedMessage = {
            type: 'settingsUpdated',
            settings
          };
          await browser.tabs.sendMessage(tabId, message);
        }
      } catch {
        // Privileged tabs (about:addons, about:newtab, etc.) or pages without
        // the content script reject sendMessage — safe to ignore.
      }
    }

    async function persistSettings(): Promise<void> {
      const sequence = ++saveSequence;

      const selectedModel = modelSelect!.value;
      if (!isModelId(selectedModel)) {
        setSaveStatus('error', `Unknown model: ${selectedModel}`);
        return;
      }

      currentModel = selectedModel;

      const newSettings: Settings = {
        model: currentModel,
        enabled: currentEnabled,
        suggestions: {
          grammar: grammarCheckbox!.checked,
          style: styleCheckbox!.checked,
          structure: structureCheckbox!.checked
        }
      };

      try {
        await browser.storage.local.set({ ...newSettings });
        if (sequence === saveSequence) {
          setSaveStatus('saved');
        }
        await notifyActiveTab(newSettings);
      } catch (error: unknown) {
        console.error('Error saving settings:', error);
        if (sequence === saveSequence) {
          setSaveStatus('error', errorMessage(error));
        }
      }
    }

    function openOptions(): void {
      browser.runtime.openOptionsPage().catch((error: unknown) => {
        console.error('Error opening settings:', error);
        setSaveStatus('error', `Could not open settings: ${errorMessage(error)}`);
      });
    }

    // Apply initial state to UI
    modelSelect.value = currentModel;
    grammarCheckbox.checked = initialSuggestions.grammar;
    styleCheckbox.checked = initialSuggestions.style;
    structureCheckbox.checked = initialSuggestions.structure;
    updateStatusIndicator(currentEnabled);
    updateKeyStatusUI(currentModel);
    setSaveStatus('idle');

    // Event bindings — zero-friction auto-save on every interaction
    enableButton.addEventListener('click', () => {
      currentEnabled = !currentEnabled;
      updateStatusIndicator(currentEnabled);
      void persistSettings();
    });

    modelSelect.addEventListener('change', () => {
      const nextModel = modelSelect.value;
      if (isModelId(nextModel)) {
        currentModel = nextModel;
        updateKeyStatusUI(currentModel);
      }
      void persistSettings();
    });

    for (const checkbox of [grammarCheckbox, styleCheckbox, structureCheckbox]) {
      checkbox.addEventListener('change', () => {
        void persistSettings();
      });
    }

    settingsButton.addEventListener('click', openOptions);
    bannerAddKeyButton.addEventListener('click', openOptions);

    // Keep API key badges in sync if keys are updated in Settings while popup is open
    if (browser.storage?.onChanged) {
      browser.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') {
          return;
        }
        if (changes.apiKeys?.newValue && typeof changes.apiKeys.newValue === 'object') {
          currentApiKeys = changes.apiKeys.newValue as Partial<ApiKeys>;
          updateKeyStatusUI(currentModel);
        }
      });
    }
  } catch (error: unknown) {
    console.error('Error initializing popup:', error);
    showErrorContainer(errorMessage(error));
  }
});

function showErrorContainer(message: string): void {
  const container = document.createElement('div');
  container.className = 'error-container';
  container.setAttribute('role', 'alert');

  const heading = document.createElement('h2');
  heading.textContent = 'Unable to load Chitan';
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
