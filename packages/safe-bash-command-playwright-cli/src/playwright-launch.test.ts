import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createPlaywrightAdapter, type PlaywrightAcquireOptions, type PlaywrightContextOptions, type PlaywrightPage } from './playwright/adapter.js';
import { resolvePlaywrightOpenOptions } from './playwright/open-options.js';
import { checkpointBrowserProfile, parseBrowserProfile, restoreBrowserProfile } from './playwright/profile.js';
import { createPlaywrightCli } from './index.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { CommandRegistry, toByteSource } from 'safe-bash-contracts';

function host(customization = true) {
  const acquisitions: PlaywrightAcquireOptions[] = [];
  const contexts: PlaywrightContextOptions[] = [];
  let releases = 0;
  const source = { headed: true, ...(customization ? { launchOptions: true } : {}), async acquireBrowser(options: PlaywrightAcquireOptions) {
    acquisitions.push(options);
    return { browser: Object.assign(new EventEmitter(), { isConnected: () => true, async newContext(settings?: PlaywrightContextOptions) {
      contexts.push(settings ?? {});
      const pages: PlaywrightPage[] = [];
      const context = Object.assign(new EventEmitter(), { pages: () => [...pages],
        async storageState() { return { cookies: [], origins: [] }; },
        async newPage() {
          const page: PlaywrightPage = Object.assign(new EventEmitter(), { url: () => 'about:blank', async goto() {}, async title() { return 'Launch'; },
            async close() {}, async screenshot() { return new Uint8Array(); }, locator() { throw new Error('unexpected locator'); }, keyboard: { async press() {} } });
          pages.push(page);
          return page;
        }, async close() { context.emit('close'); } });
      return context;
    } }), async release() { releases++; } };
  } };
  const adapter = createPlaywrightAdapter({ chromium: source, firefox: source, webkit: source });
  return { adapter, acquisitions, contexts, get releases() { return releases; } };
}

for (const [name, options, config] of [
  ['advertised msedge', { browser: 'msedge' }, {}],
  ['documented WebMCP launch arguments', {}, { launchOptions: { args: ['--enable-features=WebMCP'] } }],
  ['native service workers', {}, { contextOptions: { serviceWorkers: 'allow' } }],
] as const) test(`accepts ${name}`, async () => {
  const result = await resolvePlaywrightOpenOptions(options, { args: [], env: {}, signal: new AbortController().signal,
    async write() {}, async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: config })); },
  }, { browsers: { chromium: { headed: true, launchOptions: true } }, async acquire() { throw new Error('unexpected acquisition'); } }, 4096);
  assert.equal(result.browser, 'chromium');
});

// Captured CLI 0.1.20 open help advertises chrome/firefox/webkit/msedge;
// its bundled skill documents args: ["--enable-features=WebMCP"].
test('advertised browsers and config channels resolve with CLI > environment > config precedence', async () => {
  const fixture = host();
  const cases = [
    { options: { browser: 'msedge' }, env: {}, config: {}, browser: 'chromium', channel: 'msedge' },
    { options: { browser: 'chrome' }, env: { PLAYWRIGHT_MCP_BROWSER: 'msedge' }, config: { browserName: 'firefox' }, browser: 'chromium', channel: 'chrome' },
    { options: {}, env: { PLAYWRIGHT_MCP_BROWSER: 'msedge' }, config: { launchOptions: { channel: 'chrome' } }, browser: 'chromium', channel: 'msedge' },
    { options: {}, env: {}, config: { browserName: 'chromium', launchOptions: { channel: 'msedge' } }, browser: 'chromium', channel: 'msedge' },
    { options: { browser: 'firefox' }, env: {}, config: { launchOptions: { channel: 'msedge' } }, browser: 'firefox', channel: undefined },
    { options: { browser: 'webkit' }, env: {}, config: {}, browser: 'webkit', channel: undefined },
  ];
  for (const entry of cases) {
    const result = await resolvePlaywrightOpenOptions(entry.options, { args: [], env: entry.env, signal: new AbortController().signal,
      async write() {}, async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: entry.config })); },
    }, fixture.adapter, 4096);
    assert.equal(result.browser, entry.browser);
    assert.equal(result.configuration?.launchOptions?.channel, entry.channel);
  }
});

test('shell open forwards launch settings and service workers, prints them and restores them from a checkpoint', async () => {
  const fixture = host();
  const commands = new CommandRegistry();
  const cli = createPlaywrightCli({ adapter: fixture.adapter });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  const launchOptions = { channel: 'msedge', args: ['--enable-features=WebMCP'], slowMo: 10, timeout: 5000,
    firefoxUserPrefs: { 'dom.modelcontext.enabled': true }, chromiumSandbox: true };
  await writeFuseFile(fs, '/work/browser.json', new TextEncoder().encode(JSON.stringify({ browser: { launchOptions: { ...launchOptions, headless: false }, contextOptions: { serviceWorkers: 'allow' } } })));
  await cli.plugin.setup({ commands, use() {}, registerFileSystem() {} });
  const run = async (args: string[]) => {
    let stdout = '', stderr = '';
    const result = await commands.get('playwright-cli')!.execute({ command: 'playwright-cli', args, cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stdout, stderr };
  };
  try {
    const opened = await run(['open', '--browser=msedge', '--config=browser.json', '--headless']);
    assert.equal(opened.exitCode, 0, opened.stdout + opened.stderr);
    assert.ok(opened.stdout.includes('Browser `default` opened'));
    assert.equal(opened.stderr, '');
    assert.deepEqual(fixture.acquisitions[0]!.launchOptions, launchOptions);
    assert.equal(fixture.acquisitions[0]!.headless, true);
    assert.equal(fixture.contexts[0]!.serviceWorkers, 'allow');
    const printed = await run(['--raw', 'config-print']);
    assert.equal(printed.exitCode, 0, printed.stdout);
    const config = JSON.parse(printed.stdout);
    assert.deepEqual(config.browser.launchOptions, { ...launchOptions, headless: true });
    assert.equal(config.browser.contextOptions.serviceWorkers, 'allow');
    const checkpoint = parseBrowserProfile(new TextEncoder().encode(JSON.stringify({ state: { cookies: [], origins: [] }, tabs: ['about:blank'], selected: 0,
      contextOptions: { serviceWorkers: 'allow' }, configuration: { browserName: 'chromium', headless: true, launchOptions } })));
    const restored = await restoreBrowserProfile({ adapter: fixture.adapter, profile: checkpoint, name: 'saved', signal: new AbortController().signal });
    try {
      assert.deepEqual(fixture.acquisitions.at(-1)!.launchOptions, launchOptions);
      const saved = parseBrowserProfile(await checkpointBrowserProfile({ name: 'saved', context: restored.lease.context,
        selectedPage: restored.selectedPage!, configuration: restored.configuration! }, undefined, new AbortController().signal));
      assert.deepEqual(saved.configuration?.launchOptions, launchOptions);
    } finally { await restored.lease.release(); }
    const count = fixture.acquisitions.length;
    const invalid = await run(['open', '--browser=unknown']);
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stdout.includes('Unsupported browser: unknown'));
    assert.equal(fixture.acquisitions.length, count);
    assert.ok(!(await readFuseDirectory(fs, '/work')).some(entry => new TextDecoder().decode(entry.name) === 'profiles'));
  } finally { await cli.dispose(); }
  assert.equal(fixture.releases, 2);
});

test('unsupported launch customization and invalid settings fail before provider acquisition', async () => {
  const fixture = host(false);
  const invocation = { args: [], env: {}, signal: new AbortController().signal, async write() {} };
  await assert.rejects(resolvePlaywrightOpenOptions({ browser: 'msedge' }, invocation, fixture.adapter, 4096), /launch options are unsupported/);
  await assert.rejects(fixture.adapter.acquire({ acquisitionId: 'test', session: 'default', browser: 'chromium', headless: true,
    launchOptions: { args: ['--enable-features=WebMCP'] }, signal: invocation.signal }), /launch options are unsupported/);
  assert.equal((await resolvePlaywrightOpenOptions({}, invocation, fixture.adapter, 4096)).browser, 'chromium');
  assert.equal(fixture.acquisitions.length, 0);
  const capable = host();
  for (const launchOptions of [{ args: 'not-an-array' }, { channel: 1 }, { timeout: -1 }, { env: { A: 1 } }, { proxy: { server: 1 } }, { firefoxUserPrefs: { flag: {} } }, { unknown: true }]) {
    await assert.rejects(resolvePlaywrightOpenOptions({}, { ...invocation,
      async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: { launchOptions } })); },
    }, capable.adapter, 4096), /browser launch option/);
  }
  await assert.rejects(resolvePlaywrightOpenOptions({}, { ...invocation,
    async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: { launchOptions: { args: ['x'.repeat(100)] } } })); },
  }, capable.adapter, 64), /byte limit/);
  assert.equal(capable.acquisitions.length, 0);
});

test('INI launch arguments retain order and explicit service-worker blocking overrides config', async () => {
  const fixture = host();
  const result = await resolvePlaywrightOpenOptions({ config: 'browser.ini' }, {
    args: [], env: { PLAYWRIGHT_MCP_BLOCK_SERVICE_WORKERS: 'true' }, signal: new AbortController().signal, async write() {},
    async readArtifact() { return new TextEncoder().encode('[browser.launchOptions]\nchannel=msedge\nargs[]=--enable-features=WebMCP\nargs[]=--lang=pl\n[browser.contextOptions]\nserviceWorkers=allow\n'); },
  }, fixture.adapter, 4096);
  assert.deepEqual(result.configuration?.launchOptions, { channel: 'msedge', args: ['--enable-features=WebMCP', '--lang=pl'] });
  assert.equal(result.contextOptions.serviceWorkers, 'block');
});

test('launch argument arrays retain configuration structure limits', async () => {
  const fixture = host();
  const invocation = { args: [], env: {}, signal: new AbortController().signal, async write() {},
    async readArtifact() { return new TextEncoder().encode(JSON.stringify({ browser: { launchOptions: { args: ['one', 'two'] } } })); } };
  for (const limits of [{ maxConfigEntries: 7 }, { maxConfigDepth: 4 }]) {
    await assert.rejects(resolvePlaywrightOpenOptions({}, invocation, fixture.adapter, 4096, limits), /structure limit/);
  }
  assert.equal(fixture.acquisitions.length, 0);
});
