import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { dirname } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_TEST_MODULE || 'playwright-core');
const root = process.env.SAFE_BASH_TEST_ROOT || new URL('../../dist/', import.meta.url).href;
const { createPlaywrightAdapter, createPlaywrightController } = await import(new URL('playwright/index.js', root));
const { createPlaywrightCli } = await import(new URL('commands/playwright/index.js', root));
const { Shell } = await import(new URL('shell/index.js', root));
const { createMemoryFuseFileSystem } = await import(new URL('fs/memory/index.js', root));

for (const interfaceName of ['controller', 'cli']) {
  test(`${interfaceName}: form navigation retains its action handle and session`, { timeout: 15000 }, async () => {
    const server = await chromium.launchServer({ headless: true });
    const browser = await chromium.connect(server.wsEndpoint());
    const held = Promise.withResolvers();
    const committed = Promise.withResolvers();
    const childCommitted = Promise.withResolvers();
    const submitted = Promise.withResolvers();
    const response = Promise.withResolvers();
    let releases = 0;
    const adapter = createPlaywrightAdapter({ chromium: { async acquireBrowser() {
      return { browser: {
        isConnected: () => browser.isConnected(), on: browser.on.bind(browser), off: browser.off.bind(browser),
        async newContext() {
          const context = await browser.newContext();
          context.on('page', page => page.on('framenavigated', frame => {
            if (frame.url() === 'https://example.test/frame') childCommitted.resolve();
          }));
          await context.route('**/*', async route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/save') { submitted.resolve(); await response.promise; }
            if (path === '/frame') {
              await submitted.promise;
              await route.fulfill({ contentType: 'text/html', body: '<p>Child frame navigated</p>' });
              return;
            }
            if (path === '/hold') {
              committed.resolve();
              await held.promise;
              await route.fulfill({ body: '', contentType: 'image/png' }).catch(() => {});
            } else await route.fulfill({ contentType: 'text/html', body: path === '/save'
              ? '<h1>Saved</h1><img src="/hold"><button>Continue</button>'
              : '<iframe id="child"></iframe><form action="/save" method="post"><label>Name<input name="name"></label><button onclick="document.getElementById(\'child\').src=\'/frame\'">Save</button></form>' });
          });
          return context;
        },
      }, release: async () => { releases++; held.resolve(); await browser.close(); } };
    } } });
    const controller = createPlaywrightController({ adapter, limits: { actionTimeoutMs: 5000 } });
    const cli = createPlaywrightCli({ adapter, limits: { actionTimeoutMs: 5000 } });
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(cli.plugin);
    const run = async args => {
      if (interfaceName === 'cli') {
        const result = await shell.exec(`playwright-cli -s=research ${args.join(' ')}`);
        assert.equal(result.exitCode, 0, result.stderr);
        return result.stdout;
      }
      let output = '';
      await controller.run({ args: ['-s=research', ...args], env: {}, signal: AbortSignal.timeout(10000),
        write: async text => { output += text; }, writeArtifact: async (bytes, filename) => {
          const path = filename.startsWith('/') ? filename : '/' + filename;
          await mkdirFusePath(fs, dirname(path), { recursive: true });
          await writeFuseFile(fs, path, bytes);
        } });
      return output;
    };
    try {
      await run(['open', 'https://example.test/']);
      const initial = await run(['snapshot']);
      const save = initial.match(/button "Save" \[ref=(e\d+)\]/)?.[1];
      const input = initial.match(/textbox[^\n]*\[ref=(e\d+)\]/)?.[1];
      assert.ok(save, initial);
      assert.ok(input, initial);
      await run(['fill', input, 'Ada']);
      let settled = false;
      const click = run(['click', save]).then(() => { settled = true; }, error => { settled = true; throw error; });
      void click.catch(() => {});
      await Promise.race([submitted.promise, click]);
      await Promise.race([childCommitted.promise, click]);
      await setTimeout(50);
      const settledBeforeCommit = settled;
      response.resolve();
      await Promise.race([committed.promise, click]);
      await setTimeout(50);
      held.resolve();
      await click;
      assert.equal(settledBeforeCommit, false, 'click must retain normal navigation waiting');
      assert.equal(releases, 0);
      const snapshot = await run(['snapshot']);
      assert.ok(snapshot.includes('Saved'));
      const next = snapshot.match(/(?:button|link) "Continue" \[ref=(e\d+)\]/)?.[1];
      assert.ok(next, snapshot);
      await run(['screenshot', '--filename=/saved.png']);
      const png = await readFuseFile(fs, '/saved.png');
      assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      await run(['click', next]);
    } finally {
      held.resolve();
      response.resolve();
      await Promise.allSettled([controller.dispose(), shell.dispose()]);
      await browser.close();
      await server.close();
    }
    assert.equal(releases, 1);
  });
}
