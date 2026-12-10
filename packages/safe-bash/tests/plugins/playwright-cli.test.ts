import { mkdirFusePath, readFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Volume } from 'memfs';
import { createPlaywrightCli } from '../../src/commands/playwright/index.js';
import { Shell } from '../../src/shell/index.js';
import { agentCommands } from '../../src/plugins/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { PlaywrightResourceLimitError, type PlaywrightAdapter, type PlaywrightPage } from '../../src/playwright/index.js';
import type { PlaywrightDownload, PlaywrightFileChooser, PlaywrightFrame, SnapshotNode } from '../../src/playwright/adapter.js';
import { createSnapshotFrame } from '../helpers/playwright-snapshot.js';

function fixture() {
  const volume = Volume.fromJSON({ '/work/.keep': '' });
  const output: string[] = [];
  let releases = 0;
  const adapter: PlaywrightAdapter = {
    browsers: { chromium: { headed: false } },
    async acquire(request) {
      output.push(request.session);
      volume.appendFileSync('/work/acquisitions', request.session + '\n');
      const page = { goto: async (url: string) => { output.push(url); }, url: () => 'about:blank' } as PlaywrightPage;
      return { context: { newPage: async () => page, pages: () => [page], close: async () => {}, on() {}, off() {} }, onClosed() { return () => {}; }, async release() { releases++; } };
    },
  };
  return { volume, output, adapter, get releases() { return releases; } };
}

test('standard help works through the shell with and without a configured adapter and never acquires a browser', async () => {
  const configured = fixture();
  for (const options of [{ adapter: configured.adapter }, {}]) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
    const cli = createPlaywrightCli(options);
    shell.use(cli.plugin);
    try {
      for (const args of ['--help', '-h', 'help']) {
        const result = await shell.exec(`playwright-cli ${args}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        for (const expected of ['Usage:', 'close-all', '-s=', '--json', '--raw', '--version']) assert.ok(result.stdout.includes(expected), expected);
        for (const expected of ['open [url]', 'goto <url>', 'snapshot [target]', 'click <target> [button]', 'fill <target> <text>', 'press <key>', 'screenshot [target]', 'tab-list', 'tab-new', 'tab-select', 'tab-close']) assert.ok(result.stdout.includes(expected), expected);
        assert.ok(result.stdout.includes('  cookie-list'));
        assert.ok(result.stdout.includes('Network:'));
      }
      const unsupported = await shell.exec('playwright-cli run-code --help');
      assert.equal(unsupported.exitCode, 0);
      assert.ok(unsupported.stdout.startsWith('playwright-cli run-code'));
      for (const args of ['click e1 right', 'snapshot e1', 'screenshot e1', 'cookie-list', 'requests', 'webmcp-list']) {
        const result = await shell.exec(`playwright-cli ${args}`);
        assert.equal(result.exitCode, 1, args);
        assert.ok(result.stdout.startsWith('### Error\nError: '), args);
        assert.equal(result.stderr, '', args);
      }
      for (const args of ['--json list', '--raw list', '--version']) assert.equal((await shell.exec(`playwright-cli ${args}`)).exitCode, 0, args);
      const failure = await shell.exec('playwright-cli --json click e1');
      assert.equal(failure.exitCode, 1);
      assert.equal(failure.stderr, '');
      assert.equal(JSON.parse(failure.stdout).isError, true);
    } finally { await shell.dispose(); }
  }
  assert.deepEqual(configured.output, []);
  assert.equal(configured.releases, 0);
});

for (const dashboard of [false, true]) test(`plain and JSON help disclose dashboard support (${dashboard}) without host I/O`, async () => {
  const configured = fixture();
  let shows = 0;
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  shell.use(createPlaywrightCli({ adapter: configured.adapter, ...(dashboard ? {
    abilities: { show: { async execute() { shows++; } } },
  } : {}) }).plugin);
  try {
    for (const args of ['--help', '-h', 'help', '--help show', 'show --help', 'help show', '-s=login show --help']) {
      for (const json of [false, true]) {
        const result = await shell.exec(`playwright-cli ${json ? '--json ' : ''}${args}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        const help = json ? JSON.parse(result.stdout).help : result.stdout;
        assert.ok(help.includes(`show: ${dashboard ? 'supported' : 'unsupported'}`), args);
        assert.equal(help.includes('interactive local browser login are unavailable'), !dashboard, args);
      }
    }
    assert.equal(shows, 0);
    const result = await shell.exec('playwright-cli -s=login show');
    assert.equal(result.exitCode, dashboard ? 0 : 1, result.stderr);
    assert.equal(shows, dashboard ? 1 : 0);
    assert.equal(result.stderr, '');
    if (!dashboard) assert.equal(result.stdout, '### Error\nError: Playwright ability not enabled: show\n');
    assert.deepEqual(configured.output, []);
    assert.equal(configured.releases, 0);
  } finally { await shell.dispose(); }
});

test('CLI errors preserve original execution and cleanup causes in plain and JSON output', async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  shell.use(createPlaywrightCli({ abilities: { requests: { async execute() {
    throw new AggregateError([new Error('native trace resource name'), new Error('tracing cleanup closed')], 'Playwright command and cleanup failed');
  } } } }).plugin);
  try {
    for (const args of ['', '--json']) {
      const result = await shell.exec(`playwright-cli ${args} requests`);
      assert.equal(result.exitCode, 1);
      const message = args ? JSON.parse(result.stdout).error : result.stdout;
      assert.match(message, /native trace resource name/);
      assert.match(message, /tracing cleanup closed/);
    }
  } finally { await shell.dispose(); }
});

for (const discardFails of [false, true]) test(`a failed trace export receives fresh discard cleanup (discard fails: ${discardFails})`, async () => {
  const f = fixture();
  const stops: (string | undefined)[] = [];
  const failure = new PlaywrightResourceLimitError('Browser trace archive byte limit exceeded');
  const cleanupFailure = new Error('Native trace discard failed');
  const containsCleanupFailure = (error: unknown): boolean => error === cleanupFailure
    || error instanceof AggregateError && error.errors.some(containsCleanupFailure);
  const cli = createPlaywrightCli({ adapter: { ...f.adapter, async acquire(options) {
    const lease = await f.adapter.acquire(options);
    return { ...lease, context: { ...lease.context, tracing: {
      async start() {},
      async stop(options?: { path?: string }) {
        stops.push(options?.path);
        if (options?.path) throw failure;
        if (discardFails) throw cleanupFailure;
      },
    } }, async captureArtifact(produce) {
      await produce('/private/trace.zip');
      return Uint8Array.of(80, 75);
    } };
  } } });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(cli.plugin);
  let completed = false;
  try {
    assert.equal((await shell.exec('playwright-cli open')).exitCode, 0);
    assert.equal((await shell.exec('playwright-cli tracing-start')).exitCode, 0);
    if (discardFails) {
      let stderr = '';
      await assert.rejects(shell.exec('playwright-cli tracing-stop', {
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }), containsCleanupFailure);
      assert.match(stderr, /Browser trace archive byte limit exceeded/);
      assert.match(stderr, /Native trace discard failed/);
    } else {
      const result = await shell.exec('playwright-cli tracing-stop');
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /Browser trace archive byte limit exceeded/);
    }
    assert.deepEqual(stops, ['/private/trace.zip', undefined]);
    assert.equal(f.releases, 1);
    assert.deepEqual(cli.inspectSessions(), []);
    if (!discardFails) for (const command of ['open', 'goto https://example.test/recovered', 'close'])
      assert.equal((await shell.exec(`playwright-cli ${command}`)).exitCode, 0);
    completed = true;
  } finally {
    // Preserve the original regression assertion when failed retirement also poisons disposal.
    if (completed && discardFails) await assert.rejects(shell.dispose(), containsCleanupFailure);
    else if (completed) await shell.dispose();
    else await shell.dispose().catch(() => {});
  }
});

test('command help accepts standard prefix and suffix forms without arguments or browser capabilities', async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  shell.use(createPlaywrightCli().plugin);
  try {
    for (const args of ['--help screenshot', 'screenshot --help', 'help screenshot']) {
      const result = await shell.exec(`playwright-cli ${args}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.startsWith('playwright-cli screenshot'));
      assert.ok(!result.stdout.includes('Not enabled by this client'));
      assert.ok(result.stdout.includes('--filename'));
      assert.ok(result.stdout.includes('--full-page'));
    }
    for (const args of ['open --help', 'goto --help', 'list --help', 'close --help', 'close-all --help', 'snapshot --help', 'click --help', 'fill --help', 'press --help', 'tab-list --help', 'tab-new --help', 'tab-select --help', 'tab-close --help', 'tab new --help', 'help tab', '--session research --help']) {
      const result = await shell.exec(`playwright-cli ${args}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes('playwright-cli'));
    }
    const open = await shell.exec('playwright-cli open');
    assert.equal(open.exitCode, 1);
    assert.match(open.stdout, /not enabled/i);
  } finally { await shell.dispose(); }
});

test('opt-in plugin uses exported session values, shell pipelines and canonical virtual redirects', async () => {
  const f = fixture();
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  const shell = new Shell({ fs: fs, cwd: '/work' });
  shell.use(agentCommands());
  await shell.exec('true');
  assert.equal(shell.commands.has('playwright-cli'), false);
  const controller = createPlaywrightCli({ adapter: f.adapter });
  shell.use(controller.plugin);
  const result = await shell.exec('PLAYWRIGHT_CLI_SESSION=local; playwright-cli open > opened; export PLAYWRIGHT_CLI_SESSION=exported; playwright-cli open; playwright-cli -s=flag open; playwright-cli list | cat > sessions');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(f.output, ['default', 'exported', 'flag']);
  assert.equal(f.volume.readFileSync('/work/acquisitions', 'utf8'), 'default\nexported\nflag\n');
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/work/opened')), /^### Browser `default` opened\.\n/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/sessions')), '### Browsers\n- default:\n  - status: open\n- exported:\n  - status: open\n- flag:\n  - status: open\n');
  assert.equal(f.releases, 0);
  const closing = await shell.exec('playwright-cli close-all; playwright-cli -s=flag goto https://example.com');
  assert.equal(closing.exitCode, 1);
  assert.match(closing.stdout, /closed.*reopen/);
  assert.equal(f.releases, 3);
  await controller.dispose();
  await shell.dispose();
  assert.equal(f.releases, 3);
});

test('registration collision fails without replacement; unsupported flags are diagnostics before acquisition', async () => {
  const f = fixture();
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  const first = createPlaywrightCli({ adapter: f.adapter });
  shell.use(first.plugin);
  await shell.exec('playwright-cli list');
  assert.throws(() => createPlaywrightCli({ adapter: f.adapter }).plugin.setup(shell), /registered/);
  const result = await shell.exec('playwright-cli open --browser=webkit');
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /Unsupported browser/);
  assert.deepEqual(f.output, []);
  await shell.dispose();
});

type PageListenerArguments =
  | [event: 'framenavigated', listener: (frame?: PlaywrightFrame) => void]
  | [event: 'close', listener: () => void]
  | [event: 'filechooser', listener: (chooser: PlaywrightFileChooser) => void]
  | [event: 'download', listener: (download: PlaywrightDownload) => void];

function interactiveFixture(limits = {}) {
  const volume = Volume.fromJSON({ '/work/.keep': '' });
  const fs = createMemoryFuseFileSystem();
  const events: string[] = [];
  const pages: PlaywrightPage[] = [];
  const dom: { connected: boolean; name: string }[] = [];
  const listeners = new Map<PlaywrightPage, Map<string, Set<() => void>>>();
  let screenshotOptions: unknown;
  let screenshots = 0;
  const bytes = Buffer.from([0, 255, 128, 10]);
  function newPage() {
    let url = 'about:blank';
    const node = { connected: true, name: 'Same' }; dom.push(node);
    const elements = [0, 1].map(index => {
      const element = { tagName: 'BUTTON', get textContent() { return node.name; }, get isConnected() { return node.connected; }, getAttribute: () => null };
      const native = {
        async evaluate<T, Argument = undefined>(callback: (node: SnapshotNode, argument: Argument) => T, argument?: Argument) { return callback(element, argument!); },
        async click() { events.push(`click:${pages.indexOf(page)}:${index}`); },
        async fill(value: string) { events.push(`fill:${pages.indexOf(page)}:${index}:${value}`); },
        async dispose() { events.push('handle:dispose'); },
      };
      return { node: element, native };
    });
    const snapshot = createSnapshotFrame(elements);
    const page: PlaywrightPage = {
      async goto(value) { url = value; for (const callback of listeners.get(page)?.get('framenavigated') ?? []) callback(); },
      url: () => url,
      locator: () => { throw new Error('Guest locator evaluation forbidden'); },
      frames: () => [snapshot.frame],
      async evaluate<Result>() { return { width: 1280, height: 720 } as Result; },
      keyboard: { async press(key) { events.push(`press:${key}`); } },
      async screenshot(options) { screenshots++; screenshotOptions = options; return bytes.subarray(0); },
      async close() { pages.splice(pages.indexOf(page), 1); for (const callback of listeners.get(page)?.get('close') ?? []) callback(); },
      on(...[event, listener]: PageListenerArguments) {
        if (event !== 'framenavigated' && event !== 'close') return;
        const map = listeners.get(page)!, set = map.get(event) ?? new Set<() => void>();
        set.add(listener); map.set(event, set);
      },
      off(...[event, listener]: PageListenerArguments) {
        if (event === 'framenavigated' || event === 'close') listeners.get(page)?.get(event)?.delete(listener);
      },
    };
    listeners.set(page, new Map()); pages.push(page); return page;
  }
  const adapter: PlaywrightAdapter = { browsers: { chromium: { headed: false } }, async acquire() { events.push('acquire'); return {
    context: { newPage: async () => newPage(), pages: () => pages, async close() { events.push('release'); }, on() {}, off() {} },
    onClosed: () => () => {}, async release() { events.push('release'); },
  }; } };
  const controller = createPlaywrightCli({ adapter, limits });
  const shell = new Shell({ fs: fs, cwd: '/work' }).use(agentCommands()).use(controller.plugin);
  return { volume, fs, shell, controller, events, pages, dom, bytes, newPage, get screenshotOptions() { return screenshotOptions; }, get screenshots() { return screenshots; } };
}

test('help preserves retained sessions and literal help-like action values', async () => {
  const fixture = interactiveFixture();
  try {
    const result = await fixture.shell.exec('playwright-cli open; playwright-cli snapshot; playwright-cli --help; playwright-cli fill e1 -- --help; playwright-cli press -- --help');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(fixture.events, ['acquire', 'fill:0:0:--help', 'handle:dispose', 'press:--help']);
  } finally { await fixture.shell.dispose(); }
});

test('open rejects an injected context already at the tab limit before creating or navigating a page', async () => {
  const f = interactiveFixture({ maxTabs: 1 });
  f.newPage();
  const result = await f.shell.exec('playwright-cli open https://example.com');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /tab limit/);
  assert.equal(f.pages.length, 1);
  assert.equal(f.pages[0]!.url(), 'about:blank');
  assert.deepEqual(f.events, ['acquire', 'release']);
  f.pages.splice(0);
  const reopened = await f.shell.exec('playwright-cli open; playwright-cli tab-list');
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  assert.match(reopened.stdout, /- 0: \(current\) \[\]\(about:blank\)/);
  const full = await f.shell.exec('playwright-cli tab-new');
  assert.equal(full.exitCode, 1);
  assert.match(full.stderr, /tab limit/);
  assert.equal(f.pages.length, 1);
  assert.deepEqual(f.events, ['acquire', 'release', 'acquire']);
  await f.shell.dispose();
});

test('actual shell invokes snapshot, quoted ref actions, streams, statuses, and tab subset through middleware', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  const middleware: string[] = [];
  f.shell.use(async (context, next) => { if (context.command === 'playwright-cli') middleware.push(context.args.join('|')); return await next(); });
  const result = await f.shell.exec(`playwright-cli open; playwright-cli snapshot | cat > refs; playwright-cli click e2; playwright-cli fill e1 'a "quote"; $(literal)'; playwright-cli press 'Control+Enter'; playwright-cli tab-new https://example.com; playwright-cli tab-list; playwright-cli tab-select 0; playwright-cli tab-close 1`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(f.fs, '/work/refs')), /Same.*ref=e2/);
  assert.ok(f.events.includes('click:0:1'));
  assert.ok(f.events.includes('fill:0:0:a "quote"; $(literal)'));
  assert.ok(f.events.includes('press:Control+Enter'));
  assert.equal(f.pages.length, 1);
  assert.equal(middleware.length, 9);
  const stale = await f.shell.exec('playwright-cli click e1 > errors; echo $?');
  assert.equal(stale.stdout, '1\n');
  assert.match(new TextDecoder().decode(await readFuseFile(f.fs, '/work/errors')), /not found|stale/);
  await f.shell.dispose();
});

test('screenshots are path-free bytes copied before awaited canonical VFS writes; limits reject before writes', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  await mkdirFusePath(f.fs, '/artifacts'); await symlinkFusePath(f.fs, '/artifacts', '/work/link');
  const core = f.fs;
  const target = await core.lookup(core.root, new TextEncoder().encode('artifacts'));
  const create = core.create!.bind(core), write = core.write!.bind(core);
  let artifact: Awaited<ReturnType<typeof create>> | undefined;
  core.create = async (parent, name, options) => {
    const created = await create(parent, name, options);
    if (new TextDecoder().decode(name) === 'a b.png') {
      assert.equal(parent, target.ino);
      artifact = created;
    }
    return created;
  };
  let settled = false;
  core.write = async (ino, fh, offset, incoming, options) => {
    if (fh !== artifact?.fh) return write(ino, fh, offset, incoming, options);
    // Buffer-only library callers receive an explicit Buffer conversion.
    const owned = Buffer.from(incoming);
    f.bytes.fill(7);
    await Promise.resolve();
    f.volume.writeFileSync('/work/a b.png', owned);
    const count = await write(ino, fh, offset, incoming, options); settled = true;
    return count;
  };
  const result = await f.shell.exec(`playwright-cli open; playwright-cli screenshot --filename='link/a b.png' --full-page`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(settled, true);
  assert.deepEqual([...await readFuseFile(f.fs, '/artifacts/a b.png')], [0, 255, 128, 10]);
  assert.deepEqual([...f.volume.readFileSync('/work/a b.png') as Buffer], [0, 255, 128, 10]);
  assert.deepEqual(f.screenshotOptions, { type: 'png', fullPage: true, timeout: 0, scale: 'css', clip: { x: 0, y: 0, width: 1280, height: 720 } });
  await f.shell.dispose();
  await core.forget(target.ino, 1);
  const bounded = interactiveFixture({ maxArtifactBytes: 1000 }); await mkdirFusePath(bounded.fs, '/work');
  assert.equal((await bounded.shell.exec('playwright-cli open')).exitCode, 0);
  bounded.pages[0]!.screenshot = async () => new Uint8Array(1001);
  const rejected = await bounded.shell.exec('playwright-cli screenshot --filename=x.png');
  assert.equal(rejected.exitCode, 1); assert.match(rejected.stderr, /limit/);
  await assert.rejects(readFuseFile(bounded.fs, '/work/x.png'));
  await bounded.shell.dispose();
});

test('unsupported commands, options and invalid arguments are preflighted before effects', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  for (const args of ['pdf', 'run-code "process.exit()"', 'install --global', 'video-start', 'tracing-start', 'open --browser=webkit', 'screenshot --filename=x.pdf', 'click "page.locator(123)"', 'tab-new javascript:alert', 'tab-select -1', 'fill e1', 'snapshot --depth=3', 'screenshot --quality=90']) {
    const result = await f.shell.exec(`playwright-cli ${args}`);
    assert.equal(result.exitCode, 1, args);
  }
  assert.deepEqual(f.events, []);
  await f.shell.dispose();
});

test('install initializes VFS and supported preinstalled browsers require no acquisition', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  try {
    for (const args of ['install --skills=agents', 'install-browser chromium', 'kill-all']) {
      const result = await f.shell.exec(`playwright-cli ${args}`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.match(new TextDecoder().decode(await readFuseFile(f.fs, '/work/.agents/skills/playwright-cli/SKILL.md')), /playwright-cli/);
    assert.deepEqual(f.events, []);
  } finally { await f.shell.dispose(); }
});

test('navigation, dynamic DOM, external tabs and session generations invalidate refs without replay', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  const run = async (source: string) => { const result = await f.shell.exec(source); assert.equal(result.exitCode, 0, result.stderr); return result; };
  await run('playwright-cli open; playwright-cli snapshot');
  f.dom[0]!.connected = false;
  const detached = await f.shell.exec('playwright-cli click e1');
  assert.equal(detached.exitCode, 1); assert.match(detached.stdout, /not found|stale/);
  f.dom[0]!.connected = true; f.dom[0]!.name = 'Changed';
  const next = await run('playwright-cli snapshot'); assert.match(next.stdout, /Changed.*e1/);
  await f.pages[0]!.goto('https://external.example');
  assert.equal((await f.shell.exec('playwright-cli click e3')).exitCode, 1);
  await run('playwright-cli snapshot; playwright-cli goto https://example.com');
  assert.equal((await f.shell.exec('playwright-cli click e3')).exitCode, 1);
  await run('playwright-cli snapshot');
  f.pages.push(f.pages[0]!); // Fake host-observed tab change.
  assert.equal((await f.shell.exec('playwright-cli click e5')).exitCode, 1); f.pages.pop();
  await run('playwright-cli close; playwright-cli open; playwright-cli snapshot');
  assert.equal((await f.shell.exec('playwright-cli click e1')).exitCode, 1);
  assert.equal(f.events.filter(event => event.startsWith('click:')).length, 0);
  await f.shell.dispose();
});

test('closing the last tab keeps the session usable for list/new/select, including externally closed selection', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  for (const source of ['playwright-cli open; playwright-cli tab close', 'playwright-cli tab list', 'playwright-cli tab new', 'playwright-cli tab new']) {
    const result = await f.shell.exec(source); assert.equal(result.exitCode, 0, result.stderr);
  }
  await f.pages[1]!.close();
  const result = await f.shell.exec('playwright-cli tab-select 0; playwright-cli snapshot');
  assert.equal(result.exitCode, 0, result.stderr);
  await f.shell.dispose();
});

test('borrowed mutable tab arrays cannot hide external tab changes from snapshot invalidation', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  const opened = await f.shell.exec('playwright-cli open; playwright-cli snapshot');
  assert.equal(opened.exitCode, 0, opened.stderr);
  // This injected context returns its live array. Mutating it must not also
  // mutate the controller's retained observation of the previous tab topology.
  f.newPage();
  const stale = await f.shell.exec('playwright-cli click e1');
  assert.equal(stale.exitCode, 1);
  assert.match(stale.stdout, /not found|stale/);
  assert.equal(f.events.some(event => event.startsWith('click:')), false);
  f.pages.pop();
  const refreshed = await f.shell.exec('playwright-cli snapshot; playwright-cli click e3');
  assert.equal(refreshed.exitCode, 0, refreshed.stderr);
  await f.shell.dispose();
});

test('screenshot file bytes stream through pipelines and propagate awaited destination failure', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  const result = await f.shell.exec('playwright-cli open; playwright-cli screenshot --filename=captured.png; cat captured.png > shot.png');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...await readFuseFile(f.fs, '/work/shot.png')], [0, 255, 128, 10]);
  f.fs.write = async () => { await Promise.resolve(); throw new Error('artifact destination failed'); };
  const failed = await f.shell.exec('playwright-cli screenshot --filename=x.png');
  assert.equal(failed.exitCode, 1); assert.match(failed.stdout, /artifact destination failed/);
  await f.shell.dispose();
});

test('middleware denial prevents effects and preserves command and pipeline statuses', async () => {
  const f = interactiveFixture(); await mkdirFusePath(f.fs, '/work');
  await f.shell.exec('playwright-cli open; playwright-cli snapshot');
  f.shell.use(async (context, next) => context.command === 'playwright-cli' && context.args[0] === 'click' ? { exitCode: 42 } : await next());
  const denied = await f.shell.exec('playwright-cli click e1 | cat; printf "%s\\n" "${PIPESTATUS[@]}"');
  assert.equal(denied.exitCode, 0, denied.stderr);
  assert.equal(denied.stdout, '42\n0\n');
  assert.equal(f.events.some(event => event.startsWith('click:')), false);
  await f.shell.dispose();
});

test('initial snapshot byte limits and tab limits leave sessions usable', async () => {
  const limited = interactiveFixture({ maxSnapshotBytes: 1 }); await mkdirFusePath(limited.fs, '/work');
  const opened = await limited.shell.exec('playwright-cli open');
  assert.equal(opened.exitCode, 1, opened.stderr);
  assert.match(opened.stderr, /Snapshot byte limit exceeded/);
  assert.equal(limited.controller.inspectSessions().length, 1);
  assert.equal(limited.events.filter(event => event === 'release').length, 0);
  assert.equal((await limited.shell.exec('playwright-cli tab-list')).exitCode, 0);
  assert.equal(limited.events.filter(event => event === 'acquire').length, 1);
  await limited.shell.dispose();
  const f = interactiveFixture({ maxTabs: 1 }); await mkdirFusePath(f.fs, '/work');
  assert.equal((await f.shell.exec('playwright-cli open')).exitCode, 0);
  const tab = await f.shell.exec('playwright-cli tab-new');
  assert.equal(tab.exitCode, 1); assert.match(tab.stderr, /limit/); assert.equal(f.pages.length, 1);
  assert.equal((await f.shell.exec('playwright-cli tab-list')).exitCode, 0);
  await f.shell.dispose();
});

test('separate shell calls retain refs across snapshot, find, actions and screenshot export', async () => {
  const f = interactiveFixture();
  await mkdirFusePath(f.fs, '/work');
  try {
    for (const command of [
      'open', 'snapshot', 'fill e1 value', 'click e2', 'find Same',
      'fill e1 next', 'snapshot', 'click e2', 'screenshot --filename=/work/capture.png',
    ]) {
      const result = await f.shell.exec(`playwright-cli ${command}`);
      assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
    }
    assert.deepEqual([...await readFuseFile(f.fs, '/work/capture.png')], [...f.bytes]);
    assert.equal(f.events.filter(event => event === 'acquire').length, 1);
    assert.equal(f.events.filter(event => event.startsWith('click:')).length, 2);
    assert.equal(f.events.filter(event => event.startsWith('fill:')).length, 2);
    const raw = await f.shell.exec('playwright-cli --json snapshot --filename=current.yml');
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.deepEqual(JSON.parse(raw.stdout), { snapshot: { file: 'current.yml' } });
    assert.match(new TextDecoder().decode(await readFuseFile(f.fs, '/work/current.yml')), /ref=e1/);
  } finally { await f.shell.dispose(); }
});

test('native negative click envelope matches stdout and the session recovers', async () => {
  const f = interactiveFixture();
  try {
    assert.equal((await f.shell.exec('playwright-cli open')).exitCode, 0);
    assert.equal((await f.shell.exec('playwright-cli snapshot')).exitCode, 0);
    const result = await f.shell.exec('playwright-cli click e999999');
    // Recorded native playwright-cli 0.1.19 result from issue 877.
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 1,
      stdout: '### Error\nError: Ref e999999 not found in the current page snapshot. Try capturing new snapshot.\n',
      stderr: '',
    });
    assert.equal((await f.shell.exec('playwright-cli snapshot')).exitCode, 0);
    assert.equal(f.pages.length, 1);
  } finally { await f.shell.dispose(); }
});
