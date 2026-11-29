import type { Settings } from '../scripts/types';
import { errorMessage, getStored, isModelId } from '../scripts/types';

// Global error handler
window.addEventListener('error', (event) => {
  console.error('Popup Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

// Global promise rejection handler
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Popup:', event.reason);
});

function getElement<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

document.addEventListener('DOMContentLoaded', async () => {
  console.log('DOMContentLoaded');
  try {
    const modelSelect = getElement<HTMLSelectElement>('model');
    const saveButton = getElement<HTMLButtonElement>('save');
    const enableButton = getElement<HTMLButtonElement>('enable');
    const settingsButton = getElement<HTMLButtonElement>('settings');
    const grammarCheckbox = getElement<HTMLInputElement>('grammar');
    const styleCheckbox = getElement<HTMLInputElement>('style');
    const structureCheckbox = getElement<HTMLInputElement>('structure');

    if (!modelSelect || !saveButton || !enableButton || !settingsButton ||
        !grammarCheckbox || !styleCheckbox || !structureCheckbox) {
      throw new Error('Failed to initialize UI elements');
    }

    // Load saved settings
    const defaults: Settings = {
      model: 'gpt',
      enabled: false,
      suggestions: {
        grammar: true,
        style: true,
        structure: true
      }
    };
    const settings = await getStored(defaults).catch((error: unknown) => {
      throw new Error(`Failed to load settings: ${errorMessage(error)}`);
    });

    // Apply saved settings to UI
    try {
      modelSelect.value = settings.model;
      enableButton.classList.toggle('active', settings.enabled);
      enableButton.textContent = settings.enabled ? 'Disable Assistant' : 'Enable Assistant';
      grammarCheckbox.checked = settings.suggestions.grammar;
      styleCheckbox.checked = settings.suggestions.style;
      structureCheckbox.checked = settings.suggestions.structure;
    } catch (error) {
      throw new Error(`Failed to apply settings to UI: ${errorMessage(error)}`);
    }

    // Open settings page
    settingsButton.addEventListener('click', () => {
      browser.runtime.openOptionsPage().catch((error: unknown) => {
        console.error('Error opening settings:', error);
        alert('Failed to open settings page. Please try again.');
      });
    });

    // Save settings
    saveButton.addEventListener('click', async () => {
      try {
        const model = modelSelect.value;
        if (!isModelId(model)) {
          throw new Error(`Unknown model: ${model}`);
        }

        const newSettings: Settings = {
          model,
          enabled: enableButton.classList.contains('active'),
          suggestions: {
            grammar: grammarCheckbox.checked,
            style: styleCheckbox.checked,
            structure: structureCheckbox.checked
          }
        };

        await browser.storage.local.set({ ...newSettings }).catch((error: unknown) => {
          throw new Error(`Failed to save settings: ${errorMessage(error)}`);
        });

        // Notify the content script about the changes
        const tabs = await browser.tabs
          .query({ active: true, currentWindow: true })
          .catch((error: unknown) => {
            throw new Error(`Failed to query tabs: ${errorMessage(error)}`);
          });

        const tabId = tabs[0]?.id;
        if (tabId !== undefined) {
          await browser.tabs
            .sendMessage(tabId, { type: 'settingsUpdated', settings: newSettings })
            .catch((error: unknown) => {
              throw new Error(`Failed to notify content script: ${errorMessage(error)}`);
            });
        }

        // Show success message
        const successMessage = document.createElement('div');
        successMessage.className = 'success-message';
        successMessage.textContent = 'Settings saved successfully!';
        saveButton.parentElement?.appendChild(successMessage);
        setTimeout(() => successMessage.remove(), 2000);
      } catch (error) {
        console.error('Error saving settings:', error);
        const errorElement = document.createElement('div');
        errorElement.className = 'error-message';
        errorElement.textContent = `Error: ${errorMessage(error)}`;
        saveButton.parentElement?.appendChild(errorElement);
        setTimeout(() => errorElement.remove(), 3000);
      }
    });

    // Toggle enable/disable
    enableButton.addEventListener('click', () => {
      const isEnabled = enableButton.classList.toggle('active');
      enableButton.textContent = isEnabled ? 'Disable Assistant' : 'Enable Assistant';
    });
  } catch (error) {
    console.error('Error initializing popup:', error);
    showErrorContainer(errorMessage(error));
  }
});

// Replace innerHTML error container with safe DOM manipulation
function showErrorContainer(message: string): void {
  const container = document.createElement('div');
  container.className = 'error-container';

  const heading = document.createElement('h3');
  heading.textContent = 'Error Initializing Extension';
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
