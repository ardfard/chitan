import type { ExtensionMessage, Settings, Suggestion, SuggestionsResponse } from './types';
import { getStored, MODEL_LABELS } from './types';
import { debounce } from './utils';

// Global error handlers
window.addEventListener('error', (event) => {
  console.error('Content Script Error:', {
    message: event.message,
    filename: event.filename,
    lineno: event.lineno,
    colno: event.colno,
    error: event.error
  });
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection in Content Script:', event.reason);
});

const MIN_TEXT_LENGTH = 20;
const VIEWPORT_MARGIN = 12;
const POPOVER_GAP = 8;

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

interface TargetUI {
  indicator: HTMLButtonElement;
  container?: HTMLDivElement;
  resizeObserver: ResizeObserver;
  suggestions: Suggestion[];
  state: IndicatorState;
  lastError?: string;
  requestToken: number;
}

const tracked = new Map<HTMLElement, TargetUI>();

// Flag to ignore input events caused by applying a suggestion
let isApplyingSuggestion = false;

const TOOLTIPS = {
  loading: 'Refining your draft...',
  success: 'Suggestions ready — click to view',
  looksGood: 'Looks good — no changes suggested',
  error: 'Needs attention — click for details',
  disabled: 'Chitan is paused. Click to enable.',
  waiting: `Type at least ${MIN_TEXT_LENGTH} characters to analyze`,
  applied: 'Suggestion applied',
  applyFailed: 'Failed to apply suggestion'
} as const;

// ============================================================================
// Pure SVG Builders (zero innerHTML for AMO compliance & XSS safety)
// ============================================================================

const SVG_NS = 'http://www.w3.org/2000/svg';

function createStrokeIcon(paths: string[], size: number, strokeWidth = 2, className?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

function createSpinnerIcon(size: number, className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);

  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', '12');
  track.setAttribute('cy', '12');
  track.setAttribute('r', '9');
  track.setAttribute('stroke', 'currentColor');
  track.setAttribute('stroke-width', '2.5');
  track.setAttribute('opacity', '0.22');
  svg.appendChild(track);

  const arc = document.createElementNS(SVG_NS, 'path');
  arc.setAttribute('d', 'M12 3a9 9 0 0 1 9 9');
  arc.setAttribute('stroke', 'currentColor');
  arc.setAttribute('stroke-width', '2.5');
  arc.setAttribute('stroke-linecap', 'round');
  svg.appendChild(arc);

  return svg;
}

function createFeatherIcon(size: number): SVGSVGElement {
  return createStrokeIcon(
    ['M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z', 'M16 8L2 22', 'M17.5 15H9'],
    size,
    2.1
  );
}

function createCheckIcon(size: number): SVGSVGElement {
  return createStrokeIcon(['M20 6L9 17l-5-5'], size, 2.3);
}

function createCopyIcon(size: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '9');
  rect.setAttribute('width', '13');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2');
  svg.appendChild(rect);

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
  svg.appendChild(path);

  return svg;
}

function createCloseIcon(size: number): SVGSVGElement {
  return createStrokeIcon(['M18 6L6 18', 'M6 6l12 12'], size, 2.2);
}

function createAlertIcon(size: number): SVGSVGElement {
  const svg = createStrokeIcon(['M12 8v4', 'M12 16h.01'], size, 2.2);
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9.5');
  svg.insertBefore(circle, svg.firstChild);
  return svg;
}

function createClockIcon(size: number): SVGSVGElement {
  const svg = createStrokeIcon(['M12 7v5l3 2'], size, 2.1);
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9');
  svg.insertBefore(circle, svg.firstChild);
  return svg;
}

function createPausedIcon(size: number): SVGSVGElement {
  const svg = createStrokeIcon(['M5 5l14 14'], size, 2.1);
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9');
  svg.insertBefore(circle, svg.firstChild);
  return svg;
}

function createSettingsIcon(size: number): SVGSVGElement {
  const svg = createStrokeIcon(
    [
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z'
    ],
    size,
    1.9
  );
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '3');
  svg.appendChild(circle);
  return svg;
}

// ============================================================================
// Theme, Positioning & Utility Helpers
// ============================================================================

function syncThemeClass(target: HTMLElement, overlayEl: HTMLElement): void {
  const isDarkAncestor = Boolean(target.closest('.chitan-dark'));
  const isLightAncestor = Boolean(target.closest('.chitan-light'));
  overlayEl.classList.toggle('chitan-dark', isDarkAncestor);
  overlayEl.classList.toggle('chitan-light', isLightAncestor && !isDarkAncestor);
}

function buildAnalyzingCaption(): string {
  const areas: string[] = [];
  if (settings.suggestions.grammar) areas.push('grammar');
  if (settings.suggestions.style) areas.push('style');
  if (settings.suggestions.structure) areas.push('structure');

  if (areas.length === 0) return 'Analyzing your draft...';
  if (areas.length === 1) return `Analyzing ${areas[0]}...`;
  if (areas.length === 2) return `Analyzing ${areas[0]} and ${areas[1]}...`;
  return `Analyzing ${areas[0]}, ${areas[1]}, and ${areas[2]}...`;
}

function formatSuggestionCount(count: number): string {
  return count === 1 ? '1 suggestion' : `${count} suggestions`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted contexts (e.g., file://)
  }

  try {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    helper.style.pointerEvents = 'none';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    return ok;
  } catch {
    return false;
  }
}

function createSuggestionContainer(target: HTMLElement): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'llm-suggestion-container';
  container.setAttribute('role', 'dialog');
  container.setAttribute('aria-label', 'Chitan writing suggestions');
  container.style.display = 'none';
  syncThemeClass(target, container);
  document.body.appendChild(container);
  positionContainer(target, container);
  return container;
}

function positionContainer(target: HTMLElement, container: HTMLElement): void {
  syncThemeClass(target, container);
  const rect = target.getBoundingClientRect();
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  const containerWidth = container.offsetWidth || Math.min(380, viewportWidth - VIEWPORT_MARGIN * 2);
  const containerHeight = container.offsetHeight || 220;

  // Clamp horizontally so the popover never runs off either edge
  const minLeft = scrollX + VIEWPORT_MARGIN;
  const maxLeft = Math.max(minLeft, scrollX + viewportWidth - containerWidth - VIEWPORT_MARGIN);
  const idealLeft = rect.left + scrollX;
  const clampedLeft = Math.max(minLeft, Math.min(idealLeft, maxLeft));

  // Flip above the target if near the bottom of the viewport and there's more room above
  const spaceBelow = viewportHeight - rect.bottom - VIEWPORT_MARGIN;
  const spaceAbove = rect.top - VIEWPORT_MARGIN;

  let top: number;
  if (spaceBelow < containerHeight + POPOVER_GAP && spaceAbove > spaceBelow) {
    top = Math.max(scrollY + VIEWPORT_MARGIN, rect.top + scrollY - containerHeight - POPOVER_GAP);
  } else {
    top = rect.bottom + scrollY + POPOVER_GAP;
  }

  container.style.left = `${Math.round(clampedLeft)}px`;
  container.style.top = `${Math.round(top)}px`;
}

function positionIndicator(target: HTMLElement, indicator: HTMLElement): void {
  syncThemeClass(target, indicator);
  const rect = target.getBoundingClientRect();

  if (rect.width === 0 && rect.height === 0) {
    indicator.style.display = 'none';
    return;
  }

  indicator.style.display = 'flex';
  const badgeSize = 26;
  const insetX = rect.height <= 46 ? 8 : 10;

  const left = rect.right + window.scrollX - badgeSize - insetX;
  const top =
    rect.height <= 46
      ? rect.top + window.scrollY + (rect.height - badgeSize) / 2
      : rect.bottom + window.scrollY - badgeSize - 10;

  indicator.style.left = `${Math.round(left)}px`;
  indicator.style.top = `${Math.round(top)}px`;
}

function isContainerVisible(target: HTMLElement): boolean {
  const container = tracked.get(target)?.container;
  return Boolean(container && container.style.display !== 'none');
}

function showContainer(target: HTMLElement): HTMLDivElement | undefined {
  const ui = tracked.get(target);
  if (!ui) return undefined;
  ui.container ??= createSuggestionContainer(target);
  ui.container.style.display = 'flex';
  ui.indicator.setAttribute('aria-expanded', 'true');
  positionContainer(target, ui.container);
  return ui.container;
}

function hideContainer(target: HTMLElement): void {
  const ui = tracked.get(target);
  if (!ui) return;
  if (ui.container) {
    ui.container.style.display = 'none';
  }
  ui.indicator.setAttribute('aria-expanded', 'false');
}

function repositionAll(): void {
  tracked.forEach((ui, target) => {
    positionIndicator(target, ui.indicator);
    if (ui.container && ui.container.style.display !== 'none') {
      positionContainer(target, ui.container);
    }
  });
}

// ============================================================================
// Indicator Rendering
// ============================================================================

function updateIndicatorState(
  target: HTMLElement,
  state: IndicatorState,
  message = '',
  badgeCount?: number
): void {
  const ui = tracked.get(target);
  if (!ui) return;

  ui.state = state;
  const { indicator } = ui;
  indicator.classList.remove('loading', 'success', 'error', 'disabled', 'waiting');
  indicator.classList.add(state);

  if (state === 'success' && typeof badgeCount === 'number' && badgeCount > 0) {
    const countSpan = document.createElement('span');
    countSpan.className = 'chitan-indicator-count';
    countSpan.textContent = badgeCount > 99 ? '99+' : String(badgeCount);
    indicator.replaceChildren(countSpan);
  } else if (state === 'success') {
    indicator.replaceChildren(createCheckIcon(14));
  } else if (state === 'loading') {
    indicator.replaceChildren(createSpinnerIcon(15, 'chitan-indicator-spinner'));
  } else if (state === 'waiting') {
    indicator.replaceChildren(createClockIcon(14));
  } else if (state === 'error') {
    indicator.replaceChildren(createAlertIcon(14));
  } else {
    indicator.replaceChildren(createPausedIcon(14));
  }

  const tooltip = message || TOOLTIPS[state];
  indicator.setAttribute('data-tooltip', tooltip);
  indicator.setAttribute('aria-label', `Chitan: ${tooltip}`);
  positionIndicator(target, indicator);
}

// ============================================================================
// Editorial Popover Rendering
// ============================================================================

interface PopoverHeaderOptions {
  statusText: string;
  showSpinner?: boolean;
  isError?: boolean;
}

function buildPopoverFrame(
  target: HTMLElement,
  container: HTMLDivElement,
  headerOpts: PopoverHeaderOptions
): HTMLDivElement {
  const header = document.createElement('div');
  header.className = 'chitan-popover-header';

  // Left: brand mark + Chitan + active model pill
  const brand = document.createElement('div');
  brand.className = 'chitan-header-brand';

  const brandMark = document.createElement('span');
  brandMark.className = 'chitan-brand-mark';
  brandMark.appendChild(createFeatherIcon(11));

  const brandName = document.createElement('span');
  brandName.className = 'chitan-brand-name';
  brandName.textContent = 'Chitan';

  const modelPill = document.createElement('span');
  modelPill.className = 'chitan-model-pill';
  modelPill.textContent = MODEL_LABELS[settings.model];

  brand.append(brandMark, brandName, modelPill);

  // Right: status text (+ optional spinner) + close button
  const meta = document.createElement('div');
  meta.className = 'chitan-header-meta';

  const statusWrap = document.createElement('span');
  statusWrap.className = 'chitan-status-wrap';

  if (headerOpts.showSpinner) {
    statusWrap.appendChild(createSpinnerIcon(13, 'chitan-header-spinner'));
  }

  const statusSpan = document.createElement('span');
  statusSpan.className = headerOpts.isError
    ? 'chitan-status-text chitan-status-text--error'
    : 'chitan-status-text';
  statusSpan.textContent = headerOpts.statusText;
  statusWrap.appendChild(statusSpan);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'chitan-close-btn';
  closeBtn.setAttribute('aria-label', 'Close suggestions');
  closeBtn.setAttribute('title', 'Close (Esc)');
  closeBtn.appendChild(createCloseIcon(13));
  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    hideContainer(target);
  });

  meta.append(statusWrap, closeBtn);
  header.append(brand, meta);

  const body = document.createElement('div');
  body.className = 'chitan-popover-body';

  container.replaceChildren(header, body);
  return body;
}

function updateHeaderStatus(container: HTMLDivElement, statusText: string): void {
  const statusEl = container.querySelector('.chitan-status-text');
  if (statusEl) {
    statusEl.textContent = statusText;
  }
}

function createSuggestionCard(
  suggestion: Suggestion | string,
  target: HTMLElement,
  container: HTMLDivElement
): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'suggestion-item';

  const textDiv = document.createElement('div');
  textDiv.className = 'suggestion-text';
  card.appendChild(textDiv);

  let improvedText = '';

  if (typeof suggestion === 'string') {
    improvedText = suggestion;
    const improvedDiv = document.createElement('div');
    improvedDiv.className = 'improved-text';
    improvedDiv.textContent = improvedText;
    textDiv.appendChild(improvedDiv);
  } else if (suggestion && typeof suggestion.improvedText === 'string') {
    improvedText = suggestion.improvedText;
    const improvedDiv = document.createElement('div');
    improvedDiv.className = 'improved-text';
    improvedDiv.textContent = improvedText;
    textDiv.appendChild(improvedDiv);

    if (Array.isArray(suggestion.explanation) && suggestion.explanation.length > 0) {
      const list = document.createElement('ul');
      list.className = 'explanation-list';
      for (const exp of suggestion.explanation) {
        if (typeof exp !== 'string' || !exp.trim()) continue;
        const li = document.createElement('li');
        li.textContent = exp;
        list.appendChild(li);
      }
      if (list.childElementCount > 0) {
        textDiv.appendChild(list);
      }
    }
  } else {
    const fallback = document.createElement('div');
    fallback.className = 'improved-text';
    fallback.textContent = 'Invalid suggestion format';
    textDiv.appendChild(fallback);
    return card;
  }

  // Action bar: Apply + Copy on left, Dismiss on right
  const actions = document.createElement('div');
  actions.className = 'chitan-suggestion-actions';

  const leftGroup = document.createElement('div');
  leftGroup.className = 'chitan-action-group';

  // Primary Apply button (preserving .paste-button class for compatibility)
  const applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'paste-button';
  applyBtn.setAttribute('aria-label', 'Apply this suggestion');
  const applyLabel = document.createElement('span');
  applyLabel.textContent = 'Apply';
  applyBtn.append(createCheckIcon(13), applyLabel);

  applyBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    isApplyingSuggestion = true;
    try {
      setElementText(target, improvedText);
      target.focus();

      const ui = tracked.get(target);
      if (ui) {
        ui.suggestions = [];
        ui.lastError = undefined;
      }

      applyLabel.textContent = 'Applied';
      updateIndicatorState(target, 'success', TOOLTIPS.applied, 0);

      setTimeout(() => {
        hideContainer(target);
      }, 240);
    } catch (error) {
      console.error('Error applying suggestion:', error);
      updateIndicatorState(target, 'error', TOOLTIPS.applyFailed);
    } finally {
      setTimeout(() => {
        isApplyingSuggestion = false;
      }, 1000);
    }
  });

  // Secondary Copy button
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'chitan-copy-btn';
  copyBtn.setAttribute('aria-label', 'Copy suggestion to clipboard');
  const copyLabel = document.createElement('span');
  copyLabel.textContent = 'Copy';
  copyBtn.append(createCopyIcon(13), copyLabel);

  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  copyBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    const ok = await copyToClipboard(improvedText);
    if (!ok) return;

    if (copyResetTimer !== undefined) clearTimeout(copyResetTimer);
    copyBtn.classList.add('is-copied');
    const copiedLabel = document.createElement('span');
    copiedLabel.textContent = 'Copied';
    copyBtn.replaceChildren(createCheckIcon(13), copiedLabel);

    copyResetTimer = setTimeout(() => {
      copyBtn.classList.remove('is-copied');
      const resetLabel = document.createElement('span');
      resetLabel.textContent = 'Copy';
      copyBtn.replaceChildren(createCopyIcon(13), resetLabel);
    }, 1500);
  });

  leftGroup.append(applyBtn, copyBtn);

  // Subtle Dismiss button
  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'chitan-dismiss-btn';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.setAttribute('aria-label', 'Dismiss this suggestion');

  dismissBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const ui = tracked.get(target);
    if (!ui) return;

    const index = ui.suggestions.indexOf(suggestion as Suggestion);
    if (index !== -1) {
      ui.suggestions.splice(index, 1);
    }
    card.remove();

    const remaining = ui.suggestions.length;
    if (remaining === 0) {
      updateIndicatorState(target, 'success', TOOLTIPS.looksGood, 0);
      hideContainer(target);
    } else {
      updateHeaderStatus(container, formatSuggestionCount(remaining));
      updateIndicatorState(target, 'success', formatSuggestionCount(remaining), remaining);
      positionContainer(target, container);
    }
  });

  actions.append(leftGroup, dismissBtn);
  card.appendChild(actions);

  return card;
}

function renderLoadingPopover(target: HTMLElement): void {
  const container = showContainer(target);
  if (!container) return;

  const body = buildPopoverFrame(target, container, {
    statusText: 'Refining draft...',
    showSpinner: true
  });

  const loadingWrap = document.createElement('div');
  loadingWrap.className = 'chitan-loading-state';

  const bar1 = document.createElement('div');
  bar1.className = 'chitan-skeleton-bar';

  const bar2 = document.createElement('div');
  bar2.className = 'chitan-skeleton-bar chitan-skeleton-bar--short';

  const caption = document.createElement('div');
  caption.className = 'chitan-loading-caption';
  caption.textContent = buildAnalyzingCaption();

  loadingWrap.append(bar1, bar2, caption);
  body.appendChild(loadingWrap);
  positionContainer(target, container);
}

function renderSuggestionsPopover(target: HTMLElement, suggestions: Suggestion[]): void {
  const container = showContainer(target);
  if (!container) return;

  if (suggestions.length === 0) {
    const body = buildPopoverFrame(target, container, { statusText: 'Looks good' });
    const emptyWrap = document.createElement('div');
    emptyWrap.className = 'chitan-empty-state';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'chitan-empty-icon';
    iconWrap.appendChild(createCheckIcon(13));

    const msg = document.createElement('div');
    msg.className = 'chitan-empty-message';
    msg.textContent = 'Looks good — no changes suggested.';

    emptyWrap.append(iconWrap, msg);
    body.appendChild(emptyWrap);
    positionContainer(target, container);
    return;
  }

  const body = buildPopoverFrame(target, container, {
    statusText: formatSuggestionCount(suggestions.length)
  });

  for (const suggestion of suggestions) {
    body.appendChild(createSuggestionCard(suggestion, target, container));
  }

  positionContainer(target, container);
}

function renderErrorPopover(target: HTMLElement, errorMsg: string): void {
  const container = showContainer(target);
  if (!container) return;

  const body = buildPopoverFrame(target, container, {
    statusText: 'Needs attention',
    isError: true
  });

  const stateWrap = document.createElement('div');
  stateWrap.className = 'chitan-error-state';

  const box = document.createElement('div');
  box.className = 'chitan-error-box';

  const row = document.createElement('div');
  row.className = 'chitan-error-row';

  const iconWrap = document.createElement('span');
  iconWrap.className = 'chitan-error-icon';
  iconWrap.appendChild(createAlertIcon(16));

  const msg = document.createElement('div');
  msg.className = 'chitan-error-message';
  msg.textContent = errorMsg;

  row.append(iconWrap, msg);
  box.appendChild(row);

  if (/api\s*key/i.test(errorMsg)) {
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'chitan-settings-btn';
    const label = document.createElement('span');
    label.textContent = 'Open Settings';
    settingsBtn.append(createSettingsIcon(13), label);

    settingsBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const message: ExtensionMessage = { type: 'openSettings' };
      browser.runtime.sendMessage(message).catch((err: unknown) => {
        console.error('Failed to open settings:', err);
      });
    });

    box.appendChild(settingsBtn);
  }

  stateWrap.appendChild(box);
  body.appendChild(stateWrap);
  positionContainer(target, container);
}

function renderWaitingPopover(target: HTMLElement, charCount: number): void {
  const container = showContainer(target);
  if (!container) return;

  const remaining = Math.max(0, MIN_TEXT_LENGTH - charCount);
  const body = buildPopoverFrame(target, container, {
    statusText: `${charCount}/${MIN_TEXT_LENGTH} chars`
  });

  const wrap = document.createElement('div');
  wrap.className = 'chitan-waiting-state';

  const iconWrap = document.createElement('span');
  iconWrap.className = 'chitan-waiting-icon';
  iconWrap.appendChild(createClockIcon(13));

  const msg = document.createElement('div');
  msg.className = 'chitan-waiting-message';
  msg.textContent =
    remaining === 1
      ? 'Type 1 more character to analyze your draft.'
      : `Type ${remaining} more characters to analyze your draft.`;

  wrap.append(iconWrap, msg);
  body.appendChild(wrap);
  positionContainer(target, container);
}

// ============================================================================
// Suggestion Fetching & Analysis Lifecycle
// ============================================================================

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
  return getElementText(target).trim().length >= MIN_TEXT_LENGTH ? 'success' : 'waiting';
}

async function analyzeTarget(target: HTMLElement): Promise<void> {
  if (isApplyingSuggestion || !settings.enabled) return;

  const ui = tracked.get(target);
  if (!ui) return;

  const text = getElementText(target);
  const trimmedLength = text.trim().length;

  if (trimmedLength < MIN_TEXT_LENGTH) {
    ui.suggestions = [];
    ui.lastError = undefined;
    updateIndicatorState(target, 'waiting', `${trimmedLength}/${MIN_TEXT_LENGTH} chars — ${TOOLTIPS.waiting}`);
    hideContainer(target);
    return;
  }

  const token = ++ui.requestToken;
  ui.lastError = undefined;

  try {
    updateIndicatorState(target, 'loading', TOOLTIPS.loading);
    renderLoadingPopover(target);

    const result = await getSuggestions(text);

    // Ignore stale response if a newer request ran or assistant was disabled
    if (ui.requestToken !== token || !settings.enabled || !tracked.has(target)) {
      return;
    }

    if (typeof result === 'string') {
      ui.suggestions = [];
      ui.lastError = result;
      updateIndicatorState(target, 'error', result);
      renderErrorPopover(target, result);
      return;
    }

    ui.suggestions = result;
    if (result.length > 0) {
      updateIndicatorState(target, 'success', formatSuggestionCount(result.length), result.length);
    } else {
      updateIndicatorState(target, 'success', TOOLTIPS.looksGood, 0);
    }
    renderSuggestionsPopover(target, result);
  } catch (error) {
    if (ui.requestToken !== token || !tracked.has(target)) return;
    console.error('Error getting suggestions:', error);
    const errText = 'Error getting suggestions';
    ui.suggestions = [];
    ui.lastError = errText;
    updateIndicatorState(target, 'error', errText);
    renderErrorPopover(target, errText);
  }
}

const handleInput = debounce((target: HTMLElement) => {
  void analyzeTarget(target);
}, 1000);

// ============================================================================
// Target Tracking & Interactive Indicator Click
// ============================================================================

function trackTarget(target: HTMLElement): void {
  if (tracked.has(target)) return;

  const indicator = document.createElement('button');
  indicator.type = 'button';
  indicator.className = 'llm-textarea-indicator';
  indicator.setAttribute('aria-expanded', 'false');
  syncThemeClass(target, indicator);
  document.body.appendChild(indicator);

  indicator.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();

    const ui = tracked.get(target);
    if (!ui) return;

    // Clicking when disabled enables Chitan and persists to storage
    if (!settings.enabled) {
      const updated: Settings = { ...settings, enabled: true };
      applySettings(updated);
      browser.storage.local.set({ enabled: true }).catch((err: unknown) => {
        console.error('Failed to persist enabled state:', err);
      });
      if (getElementText(target).trim().length >= MIN_TEXT_LENGTH) {
        void analyzeTarget(target);
      }
      return;
    }

    // If popover is already open, close it
    if (isContainerVisible(target)) {
      hideContainer(target);
      return;
    }

    // Otherwise open the most relevant popover state
    if (ui.suggestions.length > 0) {
      renderSuggestionsPopover(target, ui.suggestions);
      return;
    }

    if (ui.state === 'loading') {
      renderLoadingPopover(target);
      return;
    }

    if (ui.state === 'error' && ui.lastError) {
      renderErrorPopover(target, ui.lastError);
      return;
    }

    const trimmedLength = getElementText(target).trim().length;
    if (trimmedLength < MIN_TEXT_LENGTH) {
      renderWaitingPopover(target, trimmedLength);
      return;
    }

    void analyzeTarget(target);
  });

  const resizeObserver = new ResizeObserver(() => {
    const ui = tracked.get(target);
    if (!ui) return;
    positionIndicator(target, ui.indicator);
    if (ui.container && ui.container.style.display !== 'none') {
      positionContainer(target, ui.container);
    }
  });
  resizeObserver.observe(target);

  tracked.set(target, {
    indicator,
    resizeObserver,
    suggestions: [],
    state: idleState(target),
    requestToken: 0
  });

  updateIndicatorState(target, idleState(target));
}

function cleanupTarget(target: HTMLElement): void {
  const ui = tracked.get(target);
  if (!ui) return;
  ui.resizeObserver.disconnect();
  ui.indicator.remove();
  ui.container?.remove();
  tracked.delete(target);
}

function trackIfValid(element: Element): void {
  if (element instanceof HTMLElement && isValidInputElement(element)) {
    trackTarget(element);
  }
}

function initializeAllTextAreas(root: ParentNode = document): void {
  root.querySelectorAll(INPUT_SELECTOR).forEach(trackIfValid);
}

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

// ============================================================================
// Settings Sync & Global Dismissal Handlers
// ============================================================================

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
  settings = {
    enabled: Boolean(newSettings.enabled),
    model: newSettings.model,
    suggestions: {
      grammar: Boolean(newSettings.suggestions?.grammar ?? true),
      style: Boolean(newSettings.suggestions?.style ?? true),
      structure: Boolean(newSettings.suggestions?.structure ?? true)
    }
  };

  tracked.forEach((ui, target) => {
    if (!settings.enabled) {
      ui.requestToken++;
      updateIndicatorState(target, 'disabled');
      hideContainer(target);
    } else if (ui.suggestions.length > 0) {
      updateIndicatorState(target, 'success', formatSuggestionCount(ui.suggestions.length), ui.suggestions.length);
      if (isContainerVisible(target)) {
        renderSuggestionsPopover(target, ui.suggestions);
      }
    } else {
      updateIndicatorState(target, idleState(target));
    }
  });
}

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
          if (!isApplyingSuggestion && settings.enabled) {
            const len = getElementText(target).trim().length;
            if (len < MIN_TEXT_LENGTH) {
              updateIndicatorState(target, 'waiting', `${len}/${MIN_TEXT_LENGTH} chars — ${TOOLTIPS.waiting}`);
            }
          }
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

    // Close popover on Escape
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      tracked.forEach((_ui, target) => {
        if (isContainerVisible(target)) {
          hideContainer(target);
        }
      });
    });

    // Close popover when clicking outside input, indicator, and popover
    document.addEventListener(
      'mousedown',
      (event) => {
        const eventTarget = event.target;
        if (!(eventTarget instanceof Node)) return;

        tracked.forEach((ui, target) => {
          if (!ui.container || ui.container.style.display === 'none') return;
          if (
            ui.container.contains(eventTarget) ||
            ui.indicator.contains(eventTarget) ||
            target.contains(eventTarget)
          ) {
            return;
          }
          hideContainer(target);
        });
      },
      true
    );

    const reposition = debounce(repositionAll, 80);
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);

    void loadSettings();
  } catch (error) {
    console.error('Error initializing content script:', error);
  }
}

// ============================================================================
// Input Element Detection & Text Accessors
// ============================================================================

function isValidInputElement(element: HTMLElement | null): element is HTMLElement {
  if (!element) return false;

  // Ignore our own UI
  if (element.closest('.llm-suggestion-container, .llm-textarea-indicator')) return false;

  if (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && element.type === 'text')
  ) {
    return true;
  }

  const attr = (name: string) => element.getAttribute(name);
  const hasClass = (name: string) => element.classList.contains(name);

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

  // Monaco editor
  if (hasClass('monaco-editor') || hasClass('react-monaco-editor-container')) {
    return true;
  }

  // Generic rich text editors
  if (
    ['ql-editor', 'tox-edit-area', 'jodit-wysiwyg', 'fr-element', 'cke_editable', 'trumbowyg-editor'].some(
      hasClass
    )
  ) {
    return true;
  }

  return attr('role') === 'textbox';
}

function isTextField(element: HTMLElement): element is HTMLTextAreaElement | HTMLInputElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && element.type === 'text')
  );
}

function getElementText(element: HTMLElement): string {
  try {
    if (isTextField(element)) {
      return element.value;
    }

    if (element.classList.contains('kix-lineview')) {
      const words = element.querySelectorAll('.kix-wordhtmlgenerator-word-node');
      return Array.from(words, (el) => el.textContent ?? '').join('');
    }

    if (element.classList.contains('monaco-editor')) {
      const lines = element.querySelectorAll('.view-line');
      return Array.from(lines, (line) => line.textContent ?? '').join('\n');
    }

    return element.textContent || element.innerText || '';
  } catch (error) {
    console.error('Error getting element text:', error);
    return '';
  }
}

function setElementText(element: HTMLElement, text: string): void {
  if (isTextField(element)) {
    element.value = text;
  } else if (element.classList.contains('kix-lineview') || element.classList.contains('monaco-editor')) {
    throw new Error('Cannot set text in this editor');
  } else {
    element.textContent = text;
  }

  ['input', 'change', 'keyup'].forEach((eventType) => {
    element.dispatchEvent(new Event(eventType, { bubbles: true }));
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
