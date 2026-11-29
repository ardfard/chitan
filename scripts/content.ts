import type { ExtensionMessage, Settings, Suggestion, SuggestionsResponse } from './types';
import { getStored } from './types';
import { debounce } from './utils';

console.log('Content script starting to load...');

// Global error handler
window.addEventListener('error', (event) => {
  console.error('Content Script Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

// Global promise rejection handler
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Content Script:', event.reason);
});

const MIN_TEXT_LENGTH = 20;

const INPUT_SELECTOR =
  'textarea, input[type="text"], [contenteditable="true"], [data-contents="true"] [data-block="true"], .editable[role="textbox"]';

let settings: Settings = {
  enabled: true,
  model: 'gpt',
  suggestions: {
    grammar: true,
    style: true,
    structure: true
  }
};

type IndicatorState = 'loading' | 'success' | 'error' | 'disabled' | 'waiting';

interface PathSpec {
  d: string;
  opacity?: string;
}

// SVG paths for the different indicator states
const ICONS: Record<IndicatorState, PathSpec[]> = {
  loading: [
    { d: 'M12 2A10 10 0 1 0 22 12A10 10 0 0 0 12 2Zm0 18a8 8 0 1 1 8-8A8 8 0 0 1 12 20Z', opacity: '.5' },
    { d: 'M20 12h2A10 10 0 0 0 12 2V4A8 8 0 0 1 20 12Z' }
  ],
  success: [{ d: 'M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z' }],
  error: [
    { d: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z' }
  ],
  disabled: [
    {
      d: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8 0-1.85.63-3.55 1.69-4.9L16.9 18.31C15.55 19.37 13.85 20 12 20zm6.31-3.1L7.1 5.69C8.45 4.63 10.15 4 12 4c4.42 0 8 3.58 8 8 0 1.85-.63 3.55-1.69 4.9z'
    }
  ],
  waiting: [
    {
      d: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm1-13h-2v6l5.25 3.15.75-1.23-4-2.42z'
    }
  ]
};

const PASTE_ICON =
  'M19 2h-4.18C14.4.84 13.3 0 12 0S9.6.84 9.18 2H5c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm7 20H5V4h2v3h10V4h2v18z';

// Tooltip messages
const TOOLTIPS = {
  loading: 'Analyzing your text with AI...',
  success: 'Suggestions ready',
  error: 'Error occurred while processing',
  disabled: 'AI Assistant is disabled. Click to enable.',
  waiting: 'Waiting for more text...',
  noSuggestions: 'No suggestions available',
  applied: 'Suggestion applied',
  applyFailed: 'Failed to apply suggestion',
  charCount: {
    notReady: `Type at least ${MIN_TEXT_LENGTH} characters to get suggestions`,
    ready: 'Text length is sufficient for analysis'
  }
} as const;

// UI attached to each tracked input element
interface TargetUI {
  indicator: HTMLDivElement;
  container?: HTMLDivElement;
  resizeObserver: ResizeObserver;
}

const tracked = new Map<HTMLElement, TargetUI>();

// Flag to ignore input events caused by applying a suggestion
let isApplyingSuggestion = false;

// Create an SVG element from path specs without using innerHTML
function createSVGElement(paths: PathSpec[], size?: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  if (size !== undefined) {
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
  }

  for (const { d, opacity } of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    if (opacity) path.setAttribute('opacity', opacity);
    svg.appendChild(path);
  }

  return svg;
}

function createMessageElement(className: string, message: string): HTMLDivElement {
  const div = document.createElement('div');
  div.className = className;
  div.textContent = message;
  return div;
}

// Create suggestion container below the target
function createSuggestionContainer(target: HTMLElement): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'llm-suggestion-container';
  container.style.display = 'none';
  document.body.appendChild(container);
  positionContainer(target, container);
  return container;
}

function positionContainer(target: HTMLElement, container: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  container.style.top = `${rect.bottom + window.scrollY + 5}px`;
  container.style.left = `${rect.left + window.scrollX}px`;
  container.style.width = `${rect.width}px`;
}

// Position indicator at the bottom-right corner of the target
function positionIndicator(target: HTMLElement, indicator: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  indicator.style.position = 'absolute';
  indicator.style.left = `${rect.right + window.scrollX - 40}px`;
  indicator.style.top = `${rect.bottom + window.scrollY - 40}px`;
}

function repositionAll(): void {
  tracked.forEach((ui, target) => {
    positionIndicator(target, ui.indicator);
    if (ui.container && ui.container.style.display !== 'none') {
      positionContainer(target, ui.container);
    }
  });
}

function hideContainer(target: HTMLElement): void {
  const container = tracked.get(target)?.container;
  if (container) container.style.display = 'none';
}

// Create suggestion element with paste button
function createSuggestionElement(suggestion: Suggestion | string, target: HTMLElement): HTMLDivElement {
  const suggestionDiv = document.createElement('div');
  suggestionDiv.className = 'suggestion-item';

  const textDiv = document.createElement('div');
  textDiv.className = 'suggestion-text';
  suggestionDiv.appendChild(textDiv);

  // Handle both string and object formats
  if (typeof suggestion === 'string') {
    textDiv.textContent = suggestion;
  } else if (suggestion && typeof suggestion.improvedText === 'string') {
    textDiv.appendChild(createMessageElement('improved-text', suggestion.improvedText));

    if (Array.isArray(suggestion.explanation) && suggestion.explanation.length > 0) {
      const explanationList = document.createElement('ul');
      explanationList.className = 'explanation-list';
      suggestion.explanation.forEach((exp) => {
        const li = document.createElement('li');
        li.textContent = exp;
        explanationList.appendChild(li);
      });
      textDiv.appendChild(explanationList);
    }
  } else {
    textDiv.textContent = 'Invalid suggestion format';
    return suggestionDiv;
  }

  const newText = typeof suggestion === 'string' ? suggestion : suggestion.improvedText;

  const pasteButton = document.createElement('button');
  pasteButton.className = 'paste-button';
  pasteButton.setAttribute('title', 'Apply this suggestion');
  pasteButton.appendChild(createSVGElement([{ d: PASTE_ICON }], 16));

  pasteButton.addEventListener('click', () => {
    isApplyingSuggestion = true;
    try {
      setElementText(target, newText);
      target.focus();
      updateIndicatorState(target, 'success', TOOLTIPS.applied);
      hideContainer(target);
    } catch (error) {
      console.error('Error applying suggestion:', error);
      updateIndicatorState(target, 'error', TOOLTIPS.applyFailed);
    } finally {
      // Reset flag after the triggered input events have been processed
      setTimeout(() => {
        isApplyingSuggestion = false;
      }, 1000);
    }
  });

  suggestionDiv.appendChild(pasteButton);
  return suggestionDiv;
}

// Update indicator state
function updateIndicatorState(target: HTMLElement, state: IndicatorState, message = ''): void {
  const indicator = tracked.get(target)?.indicator;
  if (!indicator) return;

  indicator.classList.remove('loading', 'success', 'error', 'disabled', 'waiting');
  indicator.classList.add(state);
  indicator.replaceChildren(createSVGElement(ICONS[state]));
  indicator.setAttribute('data-tooltip', message || TOOLTIPS[state]);

  // Update position in case the target size changed
  positionIndicator(target, indicator);
}

// Get suggestions from the selected LLM via the background script
async function getSuggestions(text: string): Promise<Suggestion[] | string> {
  try {
    if (!text) {
      throw new Error('Invalid input text');
    }

    const message: ExtensionMessage = { type: 'requestSuggestions', text, model: settings.model };
    const response = (await browser.runtime.sendMessage(message)) as SuggestionsResponse | undefined;

    if (!response) {
      throw new Error('No response from background script');
    }
    if (response.error) {
      throw new Error(response.error);
    }

    return response.suggestions ?? [];
  } catch (error) {
    console.error('Error in getSuggestions:', error);
    return (error instanceof Error && error.message) || 'Failed to get suggestions';
  }
}

function idleState(target: HTMLElement): IndicatorState {
  if (!settings.enabled) return 'disabled';
  return getElementText(target).length >= MIN_TEXT_LENGTH ? 'success' : 'waiting';
}

// Create indicator for a target and start tracking it
function trackTarget(target: HTMLElement): void {
  if (tracked.has(target)) return;

  const indicator = document.createElement('div');
  indicator.className = 'llm-textarea-indicator';
  document.body.appendChild(indicator);

  // Toggle suggestions on click
  indicator.addEventListener('click', () => {
    settings.enabled = !settings.enabled;
    updateIndicatorState(target, idleState(target));
    if (!settings.enabled) {
      hideContainer(target);
    } else if (getElementText(target).length >= MIN_TEXT_LENGTH) {
      handleInput(target);
    }
  });

  // Follow target resizing
  const resizeObserver = new ResizeObserver(() => {
    const ui = tracked.get(target);
    if (!ui) return;
    positionIndicator(target, ui.indicator);
    if (ui.container && ui.container.style.display !== 'none') {
      positionContainer(target, ui.container);
    }
  });
  resizeObserver.observe(target);

  tracked.set(target, { indicator, resizeObserver });
  updateIndicatorState(target, settings.enabled ? 'success' : 'disabled');
}

// Remove UI for a target that left the DOM
function cleanupTarget(target: HTMLElement): void {
  const ui = tracked.get(target);
  if (!ui) return;
  ui.resizeObserver.disconnect();
  ui.indicator.remove();
  ui.container?.remove();
  tracked.delete(target);
}

// Render suggestions into the container
function updateSuggestionContainer(container: HTMLElement, suggestions: Suggestion[], target: HTMLElement): void {
  container.textContent = '';

  if (suggestions.length === 0) {
    container.appendChild(createMessageElement('error', TOOLTIPS.noSuggestions));
    return;
  }

  suggestions.forEach((suggestion) => {
    container.appendChild(createSuggestionElement(suggestion, target));
  });
}

// Handle text input with debounce
const handleInput = debounce(async (target: HTMLElement) => {
  // Skip if we're applying a suggestion or if suggestions are disabled
  if (isApplyingSuggestion || !settings.enabled) return;

  const ui = tracked.get(target);
  if (!ui) return;

  const text = getElementText(target);

  if (text.length < MIN_TEXT_LENGTH) {
    updateIndicatorState(target, 'waiting', TOOLTIPS.charCount.notReady);
    hideContainer(target);
    return;
  }

  ui.container ??= createSuggestionContainer(target);
  const container = ui.container;

  try {
    updateIndicatorState(target, 'loading', TOOLTIPS.loading);

    container.style.display = 'block';
    container.textContent = '';
    container.appendChild(createMessageElement('loading', 'Loading suggestions...'));
    positionContainer(target, container);

    const suggestions = await getSuggestions(text);

    // String response is an error message
    if (typeof suggestions === 'string') {
      updateIndicatorState(target, 'error', suggestions);
      container.textContent = '';
      container.appendChild(createMessageElement('error', suggestions));
      return;
    }

    if (suggestions.length > 0) {
      updateIndicatorState(target, 'success', TOOLTIPS.success);
    } else {
      updateIndicatorState(target, 'error', TOOLTIPS.noSuggestions);
    }
    updateSuggestionContainer(container, suggestions, target);
  } catch (error) {
    console.error('Error getting suggestions:', error);
    updateIndicatorState(target, 'error', TOOLTIPS.error);
    container.textContent = '';
    container.appendChild(createMessageElement('error', 'Error getting suggestions'));
  }
}, 1000);

function trackIfValid(element: Element): void {
  if (element instanceof HTMLElement && isValidInputElement(element)) {
    trackTarget(element);
  }
}

// Initialize indicators for all existing input elements
function initializeAllTextAreas(root: ParentNode = document): void {
  root.querySelectorAll(INPUT_SELECTOR).forEach(trackIfValid);
}

// Watch for input elements being added or removed
function watchForNewTextAreas(): MutationObserver {
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        if (node instanceof Element) {
          trackIfValid(node);
          initializeAllTextAreas(node);
        }
      });

      mutation.removedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        tracked.forEach((_ui, target) => {
          if (node === target || node.contains(target)) {
            cleanupTarget(target);
          }
        });
      });
    });
  });

  observer.observe(document.body, { childList: true, subtree: true });
  return observer;
}

// Listen for settings updates
browser.runtime.onMessage.addListener((rawMessage: unknown) => {
  try {
    if (!rawMessage || typeof rawMessage !== 'object') {
      throw new Error('Invalid message format');
    }

    const message = rawMessage as ExtensionMessage;
    if (message.type === 'settingsUpdated') {
      if (!message.settings || typeof message.settings !== 'object') {
        throw new Error('Invalid settings format');
      }
      applySettings(message.settings);
    }
  } catch (error) {
    console.error('Error handling message:', error);
  }
});

function applySettings(newSettings: Settings): void {
  settings = newSettings;
  tracked.forEach((_ui, target) => {
    updateIndicatorState(target, idleState(target));
    if (!settings.enabled) hideContainer(target);
  });
}

// Load persisted settings so the content script respects the popup state
async function loadSettings(): Promise<void> {
  try {
    applySettings(await getStored(settings));
  } catch (error) {
    console.error('Error loading settings:', error);
  }
}

function init(): void {
  try {
    initializeAllTextAreas();
    watchForNewTextAreas();

    document.addEventListener('input', (event) => {
      try {
        const target = event.target;
        if (target instanceof HTMLElement && isValidInputElement(target)) {
          trackTarget(target);
          handleInput(target);
        }
      } catch (error) {
        console.error('Error in input event handler:', error);
      }
    });

    document.addEventListener(
      'focus',
      (event) => {
        const target = event.target;
        if (target instanceof HTMLElement && isValidInputElement(target)) {
          trackTarget(target);
        }
      },
      true
    );

    const reposition = debounce(repositionAll, 100);
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);

    void loadSettings();

    console.log('Content script initialized!');
  } catch (error) {
    console.error('Error initializing content script:', error);
  }
}

// Helper function to check if an element is a valid input element
function isValidInputElement(element: HTMLElement | null): element is HTMLElement {
  if (!element) return false;

  // Ignore our own UI
  if (element.closest('.llm-suggestion-container, .llm-textarea-indicator')) return false;

  // Textarea and text input
  if (element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement && element.type === 'text')) {
    return true;
  }

  const attr = (name: string) => element.getAttribute(name);
  const hasClass = (name: string) => element.classList.contains(name);

  // Contenteditable div
  if (attr('contenteditable') === 'true' || attr('g_editable') === 'true') {
    return true;
  }

  // Twitter editor div (Draft.js)
  if (attr('data-block') === 'true' && element.closest('[data-contents="true"]')) {
    return true;
  }

  // Gmail composer
  if ((hasClass('editable') && attr('role') === 'textbox') || (hasClass('Am') && hasClass('Al'))) {
    return true;
  }

  // WordPress Gutenberg editor
  if (hasClass('block-editor-rich-text__editable') || hasClass('wp-block-paragraph')) {
    return true;
  }

  // Google Docs
  if (hasClass('kix-lineview') || hasClass('docs-texteventtarget-iframe')) {
    return true;
  }

  // Slack input
  if (attr('data-qa') === 'message_input') {
    return true;
  }

  // Discord input
  if (hasClass('markup-2BOw-j') || hasClass('editor-H2NA06')) {
    return true;
  }

  // LinkedIn post editor
  if (hasClass('editor-content') || hasClass('mentions-texteditor')) {
    return true;
  }

  // Jira/Confluence editor
  if (hasClass('ProseMirror') || hasClass('ak-editor-content-area')) {
    return true;
  }

  // Monaco editor (VS Code web, GitHub web editor)
  if (hasClass('monaco-editor') || hasClass('react-monaco-editor-container')) {
    return true;
  }

  // Generic rich text editors: Quill, TinyMCE, Jodit, Froala, CKEditor, Trumbowyg
  if (['ql-editor', 'tox-edit-area', 'jodit-wysiwyg', 'fr-element', 'cke_editable', 'trumbowyg-editor'].some(hasClass)) {
    return true;
  }

  // Any element with role="textbox" (also covers Facebook post/comment inputs)
  return attr('role') === 'textbox';
}

function isTextField(element: HTMLElement): element is HTMLTextAreaElement | HTMLInputElement {
  return element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && element.type === 'text');
}

// Helper function to get element's text content
function getElementText(element: HTMLElement): string {
  try {
    if (isTextField(element)) {
      return element.value;
    }

    // Google Docs
    if (element.classList.contains('kix-lineview')) {
      const words = element.querySelectorAll('.kix-wordhtmlgenerator-word-node');
      return Array.from(words, (el) => el.textContent ?? '').join('');
    }

    // Monaco editor
    if (element.classList.contains('monaco-editor')) {
      const lines = element.querySelectorAll('.view-line');
      return Array.from(lines, (line) => line.textContent ?? '').join('\n');
    }

    // Contenteditable and other div-based editors
    return element.textContent || element.innerText || '';
  } catch (error) {
    console.error('Error getting element text:', error);
    return '';
  }
}

// Helper function to set element's text content
function setElementText(element: HTMLElement, text: string): void {
  if (isTextField(element)) {
    element.value = text;
  } else if (element.classList.contains('kix-lineview') || element.classList.contains('monaco-editor')) {
    throw new Error('Cannot set text in this editor');
  } else {
    element.textContent = text;
  }

  // Trigger multiple events to ensure the change is registered by page frameworks
  ['input', 'change', 'keyup'].forEach((eventType) => {
    element.dispatchEvent(new Event(eventType, { bubbles: true }));
  });
}

// Initialize when the DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
