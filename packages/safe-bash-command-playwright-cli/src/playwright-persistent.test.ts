import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createPlaywrightAdapter, type PlaywrightAcquireOptions, type PlaywrightContext, type PlaywrightPage } from './playwright/adapter.js';
import { createPlaywrightController } from './playwright/controller.js';
import { resolvePlaywrightOpenOptions } from './playwright/open-options.js';
import { checkpointBrowserProfile, parseBrowserProfile, restoreBrowserProfile } from './playwright/profile.js';

function host() {
  const profiles = new Map<string, Map<string, string>>();
  const acquisitions: PlaywrightAcquireOptions[] = [];
  let isolatedContexts = 0, releases = 0, closes = 0;
  let current = new Map<string, string>();
  const context = (): PlaywrightContext => {
    const pages: PlaywrightPage[] = [];
    const result = Object.assign(new EventEmitter(), {
      pages: () => [...pages],
      async storageState() { return { cookies: [], origins: [] }; },
      async newPage() {
        let url = 'about:blank';
        const page: PlaywrightPage = Object.assign(new EventEmitter(), {
          url: () => url, async goto(value: string) { url = value; },
          async title() { return 'Profile'; }, async close() { pages.splice(pages.indexOf(page), 1); },
          async screenshot() { return new Uint8Array(); },
          locator() { throw new Error('unexpected locator'); }, keyboard: { async press() {} },
        });
        pages.push(page);
        return page;
      },
      async close() { closes++; result.emit('close'); },
    });
    return result;
  };
  const adapter = createPlaywrightAdapter({ chromium: {
    persistent: true,
    async acquireBrowser(options) {
      acquisitions.push(options);
      const browser = Object.assign(new EventEmitter(), {
        isConnected: () => true,
        async newContext() { isolatedContexts++; current = new Map(); return context(); },
      });
      if (!options.persistent) return { browser, async release() { releases++; } };
      const key = options.userDataDir ?? options.session;
      current = profiles.get(key) ?? new Map();
      profiles.set(key, current);
      const persistentContext = context();
      await persistentContext.newPage(); // launchPersistentContext's initial tab
      return { browser, context: persistentContext, async release() { releases++; } };
    },
  } });
  const controller = createPlaywrightController({ adapter, limits: { maxTabs: 1 } });
  return { adapter, controller, acquisitions,
    get current() { return current; }, get counts() { return { isolatedContexts, releases, closes }; },
    async run(args: string[]) {
      let output = '';
      await controller.run({ args, env: {}, signal: new AbortController().signal,
        async write(value) { output += value; }, async writeArtifact() {} });
      return output;
    },
  };
}

test('documented persistent open preserves the host profile across close/open and reuses the initial tab', async () => {
  const fixture = host();
  try {
    for (const args of [['--persistent'], ['--profile=profiles/customer']]) {
      assert.match(await fixture.run(['open', ...args]), /Browser `default` opened/);
      fixture.current.set('browser-preference', 'retained outside storageState');
      const config = await fixture.run(['config-print']);
      assert.match(config, /"isolated": false/);
      if (args[0]!.startsWith('--profile')) assert.match(config, /"userDataDir": "profiles\/customer"/);
      await fixture.run(['close']);
      await fixture.run(['open', ...args]);
      assert.equal(fixture.current.get('browser-preference'), 'retained outside storageState');
      await fixture.run(['close']);
    }
    assert.deepEqual(fixture.counts, { isolatedContexts: 0, releases: 4, closes: 4 });
    await fixture.run(['open']);
    assert.equal(fixture.current.size, 0);
    assert.equal(fixture.acquisitions.at(-1)!.persistent, undefined);
  } finally { await fixture.controller.dispose(); }
  assert.deepEqual(fixture.counts, { isolatedContexts: 1, releases: 5, closes: 5 });
});

test('profile CLI, environment and config settings reach the trusted provider with normal precedence', async () => {
  const fixture = host();
  const cases = [
    { options: { persistent: true }, env: {}, config: {}, expected: { persistent: true } },
    { options: { profile: 'cli' }, env: { PLAYWRIGHT_MCP_USER_DATA_DIR: 'env' }, config: { userDataDir: 'config' }, expected: { persistent: true, userDataDir: 'cli' } },
    { options: {}, env: { PLAYWRIGHT_MCP_USER_DATA_DIR: 'env' }, config: {}, expected: { persistent: true, userDataDir: 'env' } },
    { options: {}, env: {}, config: { userDataDir: 'config' }, expected: { persistent: true, userDataDir: 'config' } },
    { options: {}, env: { PLAYWRIGHT_MCP_ISOLATED: 'false' }, config: {}, expected: { persistent: true } },
    { options: {}, env: {}, config: { isolated: false }, expected: { persistent: true } },
    { options: {}, env: { PLAYWRIGHT_MCP_ISOLATED: 'true' }, config: { isolated: false }, expected: {} },
  ];
  for (const entry of cases) {
    const result = await resolvePlaywrightOpenOptions(entry.options, { args: [], env: entry.env, signal: new AbortController().signal,
      async write() {}, async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: entry.config })); },
    }, fixture.adapter, 4096);
    assert.deepEqual({ ...result.configuration }, { ...entry.expected, configFile: '.playwright/cli.config.json' });
  }
});

test('unsupported providers reject persistent requests before acquisition', async () => {
  let acquisitions = 0;
  const adapter = createPlaywrightAdapter({ chromium: { async acquireBrowser() { acquisitions++; throw new Error('unexpected'); } } });
  await assert.rejects(resolvePlaywrightOpenOptions({ persistent: true }, {
    args: [], env: {}, signal: new AbortController().signal, async write() {},
  }, adapter, 4096), /Persistent browser profiles are unsupported/);
  await assert.rejects(adapter.acquire({ acquisitionId: 'test', session: 'default', browser: 'chromium', headless: true,
    persistent: true, signal: new AbortController().signal }), /Persistent browser profiles are unsupported/);
  assert.equal(acquisitions, 0);
});

test('persistent leases cannot be replaced by an isolated storage-state context', async () => {
  const fixture = host();
  const lease = await fixture.adapter.acquire({ acquisitionId: 'test', session: 'default', browser: 'chromium', headless: true,
    persistent: true, userDataDir: 'owned', signal: new AbortController().signal });
  try {
    await assert.rejects(lease.replaceContext!({ cookies: [], origins: [] }), /persistent context/);
    assert.equal(fixture.counts.isolatedContexts, 0);
  } finally { await lease.release(); }
});

test('documented --persistent is accepted for a provider declaring native profile support', async () => {
  const result = await resolvePlaywrightOpenOptions({ persistent: true }, {
    args: [], env: {}, signal: new AbortController().signal, async write() {},
  }, { browsers: { chromium: { headed: false, persistent: true } }, async acquire() { throw new Error('not acquired during option resolution'); } }, 4096);
  assert.equal(result.configuration?.persistent, true);
});

test('profile checkpoints reacquire native storage without overwriting it from storageState', async () => {
  const fixture = host();
  const signal = new AbortController().signal;
  const profile = parseBrowserProfile(new TextEncoder().encode(JSON.stringify({ state: { cookies: [], origins: [] },
    tabs: ['about:blank'], selected: 0, configuration: { persistent: true, userDataDir: 'owned' } })));
  fixture.current.set('unused', 'isolated');
  const restored = await restoreBrowserProfile({ adapter: fixture.adapter, profile, name: 'saved', signal, limits: { maxTabs: 1 } });
  fixture.current.set('native-preference', 'keep');
  assert.equal(fixture.acquisitions.at(-1)!.contextOptions?.storageState, undefined);
  const saved = parseBrowserProfile(await checkpointBrowserProfile({ name: 'saved', context: restored.lease.context,
    selectedPage: restored.selectedPage!, configuration: restored.configuration! }, undefined, signal));
  assert.equal(saved.configuration?.userDataDir, 'owned');
  await restored.lease.release();
  const reopened = await restoreBrowserProfile({ adapter: fixture.adapter, profile: saved, name: 'saved', signal, limits: { maxTabs: 1 } });
  try {
    assert.equal(fixture.current.get('native-preference'), 'keep');
    assert.equal(fixture.counts.isolatedContexts, 0);
  } finally { await reopened.lease.release(); }
  const count = fixture.acquisitions.length;
  await assert.rejects(restoreBrowserProfile({ adapter: fixture.adapter, profile: saved, name: 'saved', signal, recovery: true }), /explicit open/);
  assert.equal(fixture.acquisitions.length, count);
});

test('invalid profile selectors and oversized profile settings fail before acquisition', async () => {
  const fixture = host();
  for (const profile of ['', 'bad\0path']) {
    await assert.rejects(resolvePlaywrightOpenOptions({ profile }, {
      args: [], env: {}, signal: new AbortController().signal, async write() {},
    }, fixture.adapter, 4096), /Invalid persistent browser profile/);
  }
  await assert.rejects(resolvePlaywrightOpenOptions({ profile: 'x'.repeat(100) }, {
    args: [], env: {}, signal: new AbortController().signal, async write() {},
  }, fixture.adapter, 64), /byte limit/);
  assert.equal(fixture.acquisitions.length, 0);
});

test('missing native contexts fail closed and release the acquired browser', async () => {
  let releases = 0, contexts = 0;
  const adapter = createPlaywrightAdapter({ chromium: { persistent: true, async acquireBrowser() {
    return { browser: Object.assign(new EventEmitter(), { isConnected: () => true,
      async newContext() { contexts++; throw new Error('unexpected'); } }), async release() { releases++; } };
  } } });
  await assert.rejects(adapter.acquire({ acquisitionId: 'test', session: 'default', browser: 'chromium', headless: true,
    persistent: true, signal: new AbortController().signal }), /did not supply a persistent context/);
  assert.equal(contexts, 0);
  assert.equal(releases, 1);
});

test('cancellation closes a late persistent context and releases its provider', async () => {
  const fixture = host();
  const cancellation = new AbortController();
  const pending = fixture.adapter.acquire({ acquisitionId: 'test', session: 'default', browser: 'chromium', headless: true,
    persistent: true, signal: cancellation.signal });
  cancellation.abort(new Error('cancelled'));
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(fixture.counts, { isolatedContexts: 0, releases: 1, closes: 1 });
});

test('shell command reports persistent open success and invalid profiles without escaping its VFS', async () => {
  const { createMemoryFuseFileSystem } = await import('@poe-code/safe-fs/core');
  const { mkdirFusePath, readFuseDirectory } = await import('@poe-code/safe-fs/runtime-core');
  const { CommandRegistry, toByteSource } = await import('safe-bash-contracts');
  const { createPlaywrightCli } = await import('./index.js');
  const fixture = host();
  const commands = new CommandRegistry();
  const cli = createPlaywrightCli({ adapter: fixture.adapter });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  await cli.plugin.setup({ commands, use() {}, registerFileSystem() {} });
  let stdout = '', stderr = '';
  const run = (args: string[]) => commands.get('playwright-cli')!.execute({ command: 'playwright-cli', args, cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  try {
    assert.equal((await run(['open', '--profile=profiles/customer'])).exitCode, 0, stdout + stderr);
    assert.match(stdout, /Browser `default` opened/);
    assert.equal(stderr, '');
    assert.equal(fixture.acquisitions[0]!.userDataDir, 'profiles/customer');
    assert.ok(!(await readFuseDirectory(fs, '/work')).some(entry => new TextDecoder().decode(entry.name) === 'profiles'));
    stdout = '';
    assert.equal((await run(['open', '--profile='])).exitCode, 1);
    assert.match(stdout, /Invalid persistent browser profile/);
    assert.equal(fixture.acquisitions.length, 1);
  } finally { await cli.dispose(); await fixture.controller.dispose(); }
});
