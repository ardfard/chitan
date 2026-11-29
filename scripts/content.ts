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

type IndicatorState = 'loading' | 'success' | 'error' | 'disabled' | 'idle';

type VersionOrigin = 'Original' | 'Alternative' | 'Custom rewrite';

interface CardVersion {
  suggestion: Suggestion;
  origin: VersionOrigin;
}

type CardRetryAction =
  | { kind: 'alternatives' }
  | { kind: 'rewrite'; instruction: string };

interface CardState {
  versions: CardVersion[];
  activeIndex: number;
  loading: boolean;
  loadingLabel: string;
  error?: string;
  lastFailedAction?: CardRetryAction;
  inputOpen: boolean;
  draftInstruction: string;
  requestToken: number;
  syncUI?: () => void;
}

interface TargetUI {
  indicator: HTMLButtonElement;
  container?: HTMLDivElement;
  resizeObserver: ResizeObserver;
  cards: CardState[];
  originalText: string;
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
  idle: 'Click to check your writing',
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

function createRefreshIcon(size: number): SVGSVGElement {
  return createStrokeIcon(
    [
      'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
      'M21 3v5h-5',
      'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
      'M3 21v-5h5'
    ],
    size,
    2
  );
}

function createSparklesIcon(size: number): SVGSVGElement {
  return createStrokeIcon(
    [
      'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z',
      'M20 3v4',
      'M22 5h-4'
    ],
    size,
    1.95
  );
}

function createChevronLeftIcon(size: number): SVGSVGElement {
  return createStrokeIcon(['M15 18l-6-6 6-6'], size, 2.2);
}

function createChevronRightIcon(size: number): SVGSVGElement {
  return createStrokeIcon(['M9 18l6-6-6-6'], size, 2.2);
}

function createArrowUpIcon(size: number): SVGSVGElement {
  return createStrokeIcon(['M12 19V5', 'M5 12l7-7 7 7'], size, 2.2);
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
  indicator.classList.remove('loading', 'success', 'error', 'disabled', 'idle');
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
  } else if (state === 'idle') {
    indicator.replaceChildren(createFeatherIcon(14));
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

function normalizeSuggestion(suggestion: Suggestion | string): Suggestion | null {
  if (typeof suggestion === 'string') {
    const trimmed = suggestion.trim();
    return trimmed ? { improvedText: suggestion } : null;
  }
  if (suggestion && typeof suggestion.improvedText === 'string' && suggestion.improvedText.trim()) {
    return suggestion;
  }
  return null;
}

function createCardState(suggestion: Suggestion): CardState {
  return {
    versions: [{ suggestion, origin: 'Original' }],
    activeIndex: 0,
    loading: false,
    loadingLabel: '',
    inputOpen: false,
    draftInstruction: '',
    requestToken: 0
  };
}

function createSuggestionCard(
  cardState: CardState,
  target: HTMLElement,
  container: HTMLDivElement
): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'suggestion-item';

  // Version history bar (hidden while card has only 1 version)
  const historyBar = document.createElement('div');
  historyBar.className = 'chitan-history-bar';

  const originLabel = document.createElement('span');
  originLabel.className = 'chitan-version-origin';

  const stepper = document.createElement('div');
  stepper.className = 'chitan-history-stepper';
  stepper.setAttribute('role', 'group');
  stepper.setAttribute('aria-label', 'Suggestion versions');

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'chitan-history-btn chitan-history-prev';
  prevBtn.setAttribute('aria-label', 'Previous version');
  prevBtn.appendChild(createChevronLeftIcon(12));

  const counterSpan = document.createElement('span');
  counterSpan.className = 'chitan-history-counter';
  counterSpan.setAttribute('aria-live', 'polite');

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'chitan-history-btn chitan-history-next';
  nextBtn.setAttribute('aria-label', 'Next version');
  nextBtn.appendChild(createChevronRightIcon(12));

  stepper.append(prevBtn, counterSpan, nextBtn);
  historyBar.append(originLabel, stepper);
  card.appendChild(historyBar);

  // Text area (quote box + optional explanation bullets, or loading skeleton)
  const textDiv = document.createElement('div');
  textDiv.className = 'suggestion-text';
  card.appendChild(textDiv);

  const improvedDiv = document.createElement('div');
  improvedDiv.className = 'improved-text';
  textDiv.appendChild(improvedDiv);

  const explanationList = document.createElement('ul');
  explanationList.className = 'explanation-list';
  textDiv.appendChild(explanationList);

  // Per-card inline error banner (keeps current version visible)
  const errorBox = document.createElement('div');
  errorBox.className = 'chitan-card-error';
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const errorCopyRow = document.createElement('div');
  errorCopyRow.className = 'chitan-card-error-copy';

  const errorIconWrap = document.createElement('span');
  errorIconWrap.className = 'chitan-card-error-icon';
  errorIconWrap.appendChild(createAlertIcon(14));

  const errorMessageEl = document.createElement('span');
  errorMessageEl.className = 'chitan-card-error-message';

  errorCopyRow.append(errorIconWrap, errorMessageEl);

  const errorActions = document.createElement('div');
  errorActions.className = 'chitan-card-error-actions';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'chitan-card-retry-btn';
  retryBtn.textContent = 'Retry';

  const dismissErrorBtn = document.createElement('button');
  dismissErrorBtn.type = 'button';
  dismissErrorBtn.className = 'chitan-card-error-dismiss';
  dismissErrorBtn.setAttribute('aria-label', 'Dismiss error');
  dismissErrorBtn.appendChild(createCloseIcon(12));

  errorActions.append(retryBtn, dismissErrorBtn);
  errorBox.append(errorCopyRow, errorActions);
  card.appendChild(errorBox);

  // Action bar: Apply + Copy + Suggest alternatives + Custom instruction on left, Dismiss on right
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

  // Secondary Copy button
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'chitan-copy-btn';
  copyBtn.setAttribute('aria-label', 'Copy suggestion to clipboard');
  const copyLabel = document.createElement('span');
  copyLabel.textContent = 'Copy';
  copyBtn.append(createCopyIcon(13), copyLabel);

  // Suggest alternatives icon button
  const altBtn = document.createElement('button');
  altBtn.type = 'button';
  altBtn.className = 'chitan-icon-action-btn chitan-alternatives-btn';
  altBtn.setAttribute('aria-label', 'Suggest alternatives');
  altBtn.setAttribute('data-tooltip', 'Suggest alternatives');
  altBtn.appendChild(createRefreshIcon(13));

  // Custom instruction icon button
  const rewriteBtn = document.createElement('button');
  rewriteBtn.type = 'button';
  rewriteBtn.className = 'chitan-icon-action-btn chitan-rewrite-btn';
  rewriteBtn.setAttribute('aria-label', 'Custom instruction');
  rewriteBtn.setAttribute('data-tooltip', 'Custom instruction');
  rewriteBtn.setAttribute('aria-expanded', 'false');
  rewriteBtn.appendChild(createSparklesIcon(13));

  leftGroup.append(applyBtn, copyBtn, altBtn, rewriteBtn);

  // Subtle Dismiss button
  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'chitan-dismiss-btn';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.setAttribute('aria-label', 'Dismiss this suggestion');

  actions.append(leftGroup, dismissBtn);
  card.appendChild(actions);

  // Inline custom instruction tray (hidden until toggled)
  const instructionTray = document.createElement('div');
  instructionTray.className = 'chitan-instruction-tray';
  instructionTray.hidden = true;

  const instructionInput = document.createElement('input');
  instructionInput.type = 'text';
  instructionInput.className = 'chitan-instruction-input';
  instructionInput.placeholder = 'e.g. make it less formal, or pitch it to investors';
  instructionInput.setAttribute('aria-label', 'Custom rewrite instruction');
  instructionInput.autocomplete = 'off';

  const sendInstructionBtn = document.createElement('button');
  sendInstructionBtn.type = 'button';
  sendInstructionBtn.className = 'chitan-instruction-send';
  sendInstructionBtn.setAttribute('aria-label', 'Send instruction');
  sendInstructionBtn.appendChild(createArrowUpIcon(13));

  const cancelInstructionBtn = document.createElement('button');
  cancelInstructionBtn.type = 'button';
  cancelInstructionBtn.className = 'chitan-instruction-cancel';
  cancelInstructionBtn.setAttribute('aria-label', 'Cancel instruction');
  cancelInstructionBtn.appendChild(createCloseIcon(12));

  instructionTray.append(instructionInput, sendInstructionBtn, cancelInstructionBtn);
  card.appendChild(instructionTray);

  const getActiveVersion = (): CardVersion => {
    const idx = Math.max(0, Math.min(cardState.activeIndex, cardState.versions.length - 1));
    return cardState.versions[idx];
  };

  const repositionIfVisible = (): void => {
    if (isContainerVisible(target)) {
      positionContainer(target, container);
    }
  };

  const syncSendDisabled = (): void => {
    sendInstructionBtn.disabled = cardState.loading || !instructionInput.value.trim();
  };

  const syncCard = (): void => {
    const current = getActiveVersion();
    const total = cardState.versions.length;
    const loading = cardState.loading;

    card.classList.toggle('is-loading', loading);

    // History bar
    if (total > 1) {
      historyBar.hidden = false;
      originLabel.textContent = current.origin;
      counterSpan.textContent = `${cardState.activeIndex + 1}/${total}`;
      prevBtn.disabled = loading || cardState.activeIndex <= 0;
      nextBtn.disabled = loading || cardState.activeIndex >= total - 1;
    } else {
      historyBar.hidden = true;
    }

    // Quote box & explanation bullets (or loading skeleton)
    if (loading) {
      improvedDiv.classList.add('is-loading');
      const loadHead = document.createElement('div');
      loadHead.className = 'chitan-card-loading-head';
      loadHead.appendChild(createSpinnerIcon(13, 'chitan-card-spinner'));
      const loadLabel = document.createElement('span');
      loadLabel.className = 'chitan-card-loading-label';
      loadLabel.textContent = cardState.loadingLabel || 'Working...';
      loadHead.appendChild(loadLabel);

      const bar1 = document.createElement('div');
      bar1.className = 'chitan-skeleton-bar';
      const bar2 = document.createElement('div');
      bar2.className = 'chitan-skeleton-bar chitan-skeleton-bar--short';

      improvedDiv.replaceChildren(loadHead, bar1, bar2);
      explanationList.hidden = true;
      explanationList.replaceChildren();
    } else {
      improvedDiv.classList.remove('is-loading');
      improvedDiv.textContent = current.suggestion.improvedText;

      explanationList.replaceChildren();
      const bullets = Array.isArray(current.suggestion.explanation)
        ? current.suggestion.explanation.filter((e): e is string => typeof e === 'string' && Boolean(e.trim()))
        : [];
      if (bullets.length > 0) {
        for (const exp of bullets) {
          const li = document.createElement('li');
          li.textContent = exp;
          explanationList.appendChild(li);
        }
        explanationList.hidden = false;
      } else {
        explanationList.hidden = true;
      }
    }

    // Inline error banner
    if (cardState.error && !loading) {
      errorMessageEl.textContent = cardState.error;
      retryBtn.hidden = !cardState.lastFailedAction;
      errorBox.hidden = false;
    } else {
      errorBox.hidden = true;
      errorMessageEl.textContent = '';
    }

    // Action buttons disabled while card is loading
    applyBtn.disabled = loading;
    copyBtn.disabled = loading;
    altBtn.disabled = loading;
    rewriteBtn.disabled = loading;
    dismissBtn.disabled = loading;

    // Custom instruction tray
    rewriteBtn.classList.toggle('is-active', cardState.inputOpen);
    rewriteBtn.setAttribute('aria-expanded', cardState.inputOpen ? 'true' : 'false');
    instructionTray.hidden = !cardState.inputOpen;
    if (instructionInput.value !== cardState.draftInstruction) {
      instructionInput.value = cardState.draftInstruction;
    }
    instructionInput.disabled = loading;
    cancelInstructionBtn.disabled = loading;
    syncSendDisabled();

    if (card.isConnected) {
      repositionIfVisible();
    }
  };

  cardState.syncUI = syncCard;

  const isRequestFresh = (ui: TargetUI, targetToken: number, cardToken: number): boolean => {
    return (
      ui.requestToken === targetToken &&
      cardState.requestToken === cardToken &&
      settings.enabled &&
      tracked.has(target) &&
      ui.cards.includes(cardState)
    );
  };

  const runAlternatives = async (): Promise<void> => {
    const ui = tracked.get(target);
    if (!ui || cardState.loading) return;

    const targetToken = ui.requestToken;
    const cardToken = ++cardState.requestToken;
    const currentText = getActiveVersion().suggestion.improvedText;
    const originalText = ui.originalText || getElementText(target);

    cardState.loading = true;
    cardState.loadingLabel = 'Suggesting alternatives...';
    cardState.error = undefined;
    cardState.lastFailedAction = undefined;
    cardState.syncUI?.();

    const result = await getAlternatives(originalText, currentText);

    if (!isRequestFresh(ui, targetToken, cardToken)) return;

    cardState.loading = false;

    if (typeof result === 'string') {
      cardState.error = result;
      cardState.lastFailedAction = { kind: 'alternatives' };
      cardState.syncUI?.();
      return;
    }

    const validAlts = result
      .map(normalizeSuggestion)
      .filter((s): s is Suggestion => s !== null);

    if (validAlts.length === 0) {
      cardState.error = 'No alternatives were returned.';
      cardState.lastFailedAction = { kind: 'alternatives' };
      cardState.syncUI?.();
      return;
    }

    const firstNewIndex = cardState.versions.length;
    for (const alt of validAlts) {
      cardState.versions.push({ suggestion: alt, origin: 'Alternative' });
    }
    cardState.activeIndex = firstNewIndex;
    cardState.error = undefined;
    cardState.lastFailedAction = undefined;
    cardState.syncUI?.();
  };

  const runRewrite = async (rawInstruction: string): Promise<void> => {
    const instruction = rawInstruction.trim();
    if (!instruction) return;

    const ui = tracked.get(target);
    if (!ui || cardState.loading) return;

    const targetToken = ui.requestToken;
    const cardToken = ++cardState.requestToken;
    const currentText = getActiveVersion().suggestion.improvedText;
    const originalText = ui.originalText || getElementText(target);

    cardState.loading = true;
    cardState.loadingLabel = 'Rewriting...';
    cardState.error = undefined;
    cardState.lastFailedAction = undefined;
    cardState.syncUI?.();

    const result = await getRewrite(originalText, currentText, instruction);

    if (!isRequestFresh(ui, targetToken, cardToken)) return;

    cardState.loading = false;

    if (typeof result === 'string') {
      cardState.error = result;
      cardState.lastFailedAction = { kind: 'rewrite', instruction };
      cardState.syncUI?.();
      return;
    }

    const firstValid = result.map(normalizeSuggestion).find((s): s is Suggestion => s !== null);
    if (!firstValid) {
      cardState.error = 'No rewrite was returned.';
      cardState.lastFailedAction = { kind: 'rewrite', instruction };
      cardState.syncUI?.();
      return;
    }

    cardState.versions.push({ suggestion: firstValid, origin: 'Custom rewrite' });
    cardState.activeIndex = cardState.versions.length - 1;
    cardState.inputOpen = false;
    cardState.draftInstruction = '';
    cardState.error = undefined;
    cardState.lastFailedAction = undefined;
    cardState.syncUI?.();
  };

  // History navigation handlers
  prevBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (cardState.loading || cardState.activeIndex <= 0) return;
    cardState.activeIndex -= 1;
    cardState.syncUI?.();
  });

  nextBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (cardState.loading || cardState.activeIndex >= cardState.versions.length - 1) return;
    cardState.activeIndex += 1;
    cardState.syncUI?.();
  });

  // Apply handler (always applies currently shown version)
  applyBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (cardState.loading) return;
    const textToApply = getActiveVersion().suggestion.improvedText;

    isApplyingSuggestion = true;
    try {
      setElementText(target, textToApply);
      target.focus();

      const ui = tracked.get(target);
      if (ui) {
        ui.requestToken++;
        for (const c of ui.cards) c.requestToken++;
        ui.cards = [];
        ui.originalText = '';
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

  // Copy handler (always copies currently shown version)
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  copyBtn.addEventListener('click', async (event) => {
    event.stopPropagation();
    if (cardState.loading) return;
    const ok = await copyToClipboard(getActiveVersion().suggestion.improvedText);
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

  // Suggest alternatives handler
  altBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    void runAlternatives();
  });

  // Toggle custom instruction input
  const closeInstructionInput = (focusToggle: boolean): void => {
    cardState.inputOpen = false;
    cardState.syncUI?.();
    if (focusToggle) {
      rewriteBtn.focus();
    }
  };

  rewriteBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (cardState.loading) return;
    cardState.inputOpen = !cardState.inputOpen;
    cardState.syncUI?.();
    if (cardState.inputOpen) {
      instructionInput.focus();
    }
  });

  instructionInput.addEventListener('input', (event) => {
    event.stopPropagation();
    cardState.draftInstruction = instructionInput.value;
    syncSendDisabled();
  });

  instructionInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (!cardState.loading && instructionInput.value.trim()) {
        void runRewrite(instructionInput.value);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!cardState.loading) {
        closeInstructionInput(true);
      }
    }
  });

  sendInstructionBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!cardState.loading && instructionInput.value.trim()) {
      void runRewrite(instructionInput.value);
    }
  });

  cancelInstructionBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!cardState.loading) {
      closeInstructionInput(true);
    }
  });

  // Inline error Retry / Dismiss handlers
  retryBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const action = cardState.lastFailedAction;
    if (!action || cardState.loading) return;
    if (action.kind === 'alternatives') {
      void runAlternatives();
    } else {
      void runRewrite(action.instruction);
    }
  });

  dismissErrorBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    cardState.error = undefined;
    cardState.lastFailedAction = undefined;
    cardState.syncUI?.();
  });

  // Dismiss card handler
  dismissBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (cardState.loading) return;
    const ui = tracked.get(target);
    if (!ui) return;

    cardState.requestToken++;
    cardState.syncUI = undefined;
    const index = ui.cards.indexOf(cardState);
    if (index !== -1) {
      ui.cards.splice(index, 1);
    }
    card.remove();

    const remaining = ui.cards.length;
    if (remaining === 0) {
      ui.originalText = '';
      updateIndicatorState(target, 'success', TOOLTIPS.looksGood, 0);
      hideContainer(target);
    } else {
      updateHeaderStatus(container, formatSuggestionCount(remaining));
      updateIndicatorState(target, 'success', formatSuggestionCount(remaining), remaining);
      positionContainer(target, container);
    }
  });

  // Initial sync after mount
  syncCard();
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

function renderSuggestionsPopover(target: HTMLElement, cards: CardState[]): void {
  const container = showContainer(target);
  if (!container) return;

  if (cards.length === 0) {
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
    statusText: formatSuggestionCount(cards.length)
  });

  for (const cardState of cards) {
    body.appendChild(createSuggestionCard(cardState, target, container));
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

function renderEmptyPopover(target: HTMLElement): void {
  const container = showContainer(target);
  if (!container) return;

  const body = buildPopoverFrame(target, container, {
    statusText: 'Empty'
  });

  const wrap = document.createElement('div');
  wrap.className = 'chitan-waiting-state';

  const iconWrap = document.createElement('span');
  iconWrap.className = 'chitan-waiting-icon';
  iconWrap.appendChild(createClockIcon(13));

  const msg = document.createElement('div');
  msg.className = 'chitan-waiting-message';
  msg.textContent = 'Write something first, then click to analyze your draft.';

  wrap.append(iconWrap, msg);
  body.appendChild(wrap);
  positionContainer(target, container);
}

// ============================================================================
// Suggestion Fetching & Analysis Lifecycle
// ============================================================================

async function sendSuggestionRequest(
  message: ExtensionMessage,
  fallbackError: string
): Promise<Suggestion[] | string> {
  try {
    const response = (await browser.runtime.sendMessage(message)) as SuggestionsResponse | undefined;

    if (!response) {
      throw new Error('No response from background script');
    }
    if (response.error) {
      throw new Error(response.error);
    }

    return response.suggestions ?? [];
  } catch (error) {
    console.error(`Error in ${message.type}:`, error);
    return (error instanceof Error && error.message) || fallbackError;
  }
}

async function getSuggestions(text: string): Promise<Suggestion[] | string> {
  if (!text) {
    return 'Invalid input text';
  }
  return sendSuggestionRequest(
    { type: 'requestSuggestions', text, model: settings.model },
    'Failed to get suggestions'
  );
}

async function getAlternatives(text: string, current: string): Promise<Suggestion[] | string> {
  return sendSuggestionRequest(
    { type: 'requestAlternatives', text, current, model: settings.model },
    'Failed to get alternatives'
  );
}

async function getRewrite(
  text: string,
  current: string,
  instruction: string
): Promise<Suggestion[] | string> {
  return sendSuggestionRequest(
    { type: 'requestRewrite', text, current, instruction, model: settings.model },
    'Failed to rewrite suggestion'
  );
}

function idleState(): IndicatorState {
  if (!settings.enabled) return 'disabled';
  return 'idle';
}

function clearTargetCards(ui: TargetUI): void {
  for (const card of ui.cards) {
    card.requestToken++;
    card.syncUI = undefined;
  }
  ui.cards = [];
  ui.originalText = '';
}

async function analyzeTarget(target: HTMLElement): Promise<void> {
  if (isApplyingSuggestion || !settings.enabled) return;

  const ui = tracked.get(target);
  if (!ui) return;

  const text = getElementText(target);

  if (!text.trim()) {
    clearTargetCards(ui);
    ui.lastError = undefined;
    updateIndicatorState(target, 'idle');
    renderEmptyPopover(target);
    return;
  }

  const token = ++ui.requestToken;
  clearTargetCards(ui);
  ui.originalText = text;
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
      clearTargetCards(ui);
      ui.lastError = result;
      updateIndicatorState(target, 'error', result);
      renderErrorPopover(target, result);
      return;
    }

    const validSuggestions = result
      .map(normalizeSuggestion)
      .filter((s): s is Suggestion => s !== null);
    ui.cards = validSuggestions.map(createCardState);
    if (ui.cards.length > 0) {
      updateIndicatorState(target, 'success', formatSuggestionCount(ui.cards.length), ui.cards.length);
    } else {
      updateIndicatorState(target, 'success', TOOLTIPS.looksGood, 0);
    }
    renderSuggestionsPopover(target, ui.cards);
  } catch (error) {
    if (ui.requestToken !== token || !tracked.has(target)) return;
    console.error('Error getting suggestions:', error);
    const errText = 'Error getting suggestions';
    clearTargetCards(ui);
    ui.lastError = errText;
    updateIndicatorState(target, 'error', errText);
    renderErrorPopover(target, errText);
  }
}

// Typing makes previous results stale (suggestion text may no longer match),
// so drop them and return to idle. Analysis only runs when the user clicks.
function invalidateResults(target: HTMLElement): void {
  const ui = tracked.get(target);
  if (!ui || ui.state === 'idle' || ui.state === 'disabled') return;
  ui.requestToken++;
  clearTargetCards(ui);
  ui.lastError = undefined;
  updateIndicatorState(target, 'idle');
  hideContainer(target);
}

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
      void analyzeTarget(target);
      return;
    }

    // If popover is already open, close it
    if (isContainerVisible(target)) {
      hideContainer(target);
      return;
    }

    // Otherwise open the most relevant popover state
    if (ui.cards.length > 0) {
      renderSuggestionsPopover(target, ui.cards);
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
    cards: [],
    originalText: '',
    state: idleState(),
    requestToken: 0
  });

  updateIndicatorState(target, idleState());
}

function cleanupTarget(target: HTMLElement): void {
  const ui = tracked.get(target);
  if (!ui) return;
  ui.requestToken++;
  clearTargetCards(ui);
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
      for (const card of ui.cards) {
        card.requestToken++;
        card.loading = false;
      }
      updateIndicatorState(target, 'disabled');
      hideContainer(target);
    } else if (ui.cards.length > 0) {
      updateIndicatorState(target, 'success', formatSuggestionCount(ui.cards.length), ui.cards.length);
      if (isContainerVisible(target)) {
        renderSuggestionsPopover(target, ui.cards);
      }
    } else {
      updateIndicatorState(target, idleState());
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
            invalidateResults(target);
          }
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
