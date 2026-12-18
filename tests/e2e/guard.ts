import { expect, test as base } from '@playwright/test';

/**
 * A Playwright `test` that fails on any console error, uncaught page error or request to another
 * origin than the app's own (docs/spec.md, sections 12 and 13: nothing is fetched from another
 * origin). Requests to another origin are also blocked, so a test never reaches the network.
 *
 * The checks run after the test body, as an automatic fixture: a smoke test only drives the app.
 */
export const test = base.extend<{ guard: undefined }>({
  guard: [
    async ({ context, page, baseURL }, use, testInfo) => {
      const origin = new URL(baseURL ?? 'http://127.0.0.1').origin;
      const errors: string[] = [];
      const foreign = new Set<string>();
      const isForeign = (url: string): boolean => {
        const parsed = new URL(url);
        // data: and blob: URLs never leave the page.
        return ['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)
          ? parsed.origin.replace(/^ws/, 'http') !== origin
          : false;
      };

      // Blocked before it leaves the browser, and recorded.
      await context.route(
        (url) => isForeign(url.href),
        async (route) => {
          foreign.add(route.request().url());
          await route.abort('blockedbyclient');
        },
      );
      // Every request the browser reports, also those a route may not see (a dedicated worker's
      // requests in some browsers, a service worker).
      context.on('request', (request) => {
        if (isForeign(request.url())) foreign.add(request.url());
      });
      page.on('websocket', (ws) => {
        if (isForeign(ws.url())) foreign.add(ws.url());
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('pageerror', (err) => errors.push(err.message));

      await use(undefined);

      // A skipped test (no WebGL) has nothing to check.
      if (testInfo.status === 'skipped') return;
      expect([...foreign], 'requests to another origin than the app').toEqual([]);
      expect(errors, 'console and page errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
