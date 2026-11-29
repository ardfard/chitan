import type { Browser } from 'webextension-polyfill';

declare global {
  // Firefox exposes the WebExtension API as a global `browser` object.
  const browser: Browser;
}

export {};
