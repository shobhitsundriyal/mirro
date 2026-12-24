// `board` is a fresh board with a user per role, deleted afterwards, and `open` gives one of
// them a browser of their own.
import type { Role } from '@mirro/shared';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

import { createSession, deleteBoard, signedIn, type SignedIn, type TestBoard } from './api';

export interface OpenOptions {
  /** Runs before the page is opened. */
  before?: (context: BrowserContext) => Promise<void>;
}

export interface Opened {
  context: BrowserContext;
  page: Page;
}

/** Makes the context's pages start signed in, as the app keeps it in localStorage. */
export const signIn = (context: BrowserContext, session: SignedIn) =>
  context.addInitScript((value) => {
    // about:blank, which a new page starts on, has no storage.
    if (window.location.protocol.startsWith('http')) {
      window.localStorage.setItem('mirro.session', value);
    }
  }, JSON.stringify(session));

export const test = base.extend<{
  board: TestBoard;
  open: (role: Role, options?: OpenOptions) => Promise<Opened>;
}>({
  // Playwright wants the pattern, empty or not.
  // eslint-disable-next-line no-empty-pattern
  board: async ({}, use) => {
    const board = await createSession();
    try {
      await use(board);
    } finally {
      await deleteBoard(board.id, board.tokens.owner);
    }
  },

  open: async ({ browser, contextOptions, baseURL, viewport, board }, use) => {
    const contexts: BrowserContext[] = [];
    const errors: string[] = [];
    await use(async (role, { before } = {}) => {
      const context = await browser.newContext({ ...contextOptions, baseURL, viewport });
      contexts.push(context);
      context.on('weberror', (error) => errors.push(`${role}: ${error.error().message}`));
      await signIn(context, await signedIn(board.tokens[role]));
      await before?.(context);
      const page = await context.newPage();
      await page.goto(`/boards/${board.id}`);
      await expect(page.locator('canvas').first()).toBeVisible();
      return { context, page };
    });
    await Promise.all(contexts.map((context) => context.close()));
    expect(errors, 'uncaught errors in the pages').toEqual([]);
  },
});

export { expect };
