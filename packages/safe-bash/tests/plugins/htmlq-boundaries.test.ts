import { readFuseDirectory, readFuseFile, realpathFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { htmlq, htmlqCommands } from '../../src/commands/htmlq/index.js';
import { independentFixtures } from "../fixtures/htmlq.js";

const encoder = new TextEncoder();

test('saved independent fixtures qualify CLI status, bytes and read-only effects', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(htmlqCommands());
  t.after(() => shell.dispose());
  for (const [id, source, argv, expected] of independentFixtures) {
    await writeFuseFile(fs, '/fixture', encoder.encode(source));
    const quote = (value: string) => "'" + value.split("'").join("'\\''") + "'";
    const result = await shell.exec('htmlq ' + argv.map(quote).join(' ') + ' -f /fixture');
    assert.equal(result.exitCode, 0, id);
    assert.equal(result.stderr, '', id);
    assert.deepEqual(encoder.encode(result.stdout), encoder.encode(expected), id);
    assert.deepEqual(await readFuseFile(fs, '/fixture'), encoder.encode(source), id);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['fixture'], id);
  }
});

test('independent htmlq extraction composes with sort/uniq and jq without VFS effects', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(htmlqCommands({ replace: true }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/saved.html', encoder.encode('<p>B</p><p>A</p><p>B</p><a href="/b"></a><a href="/a"></a>'));
  const before = await readFuseFile(fs, '/saved.html');
  const sorted = await shell.exec('htmlq p -t -f /saved.html | sort | uniq');
  assert.equal(sorted.exitCode, 0);
  assert.equal(sorted.stderr, '');
  assert.equal(sorted.stdout, 'A\nB\n');
  const json = await shell.exec('htmlq a -a href -f /saved.html | jq -R -s \'split("\\n") | map(select(length > 0))\'');
  assert.equal(json.exitCode, 0);
  assert.equal(json.stderr, '');
  assert.deepEqual(JSON.parse(json.stdout), ['/b', '/a']);
  assert.deepEqual(await readFuseFile(fs, '/saved.html'), before);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['saved.html']);
});

test('htmlq actual pipeline, redirect and VFS script agree with typed SDK', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(htmlqCommands({ replace: true }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input', encoder.encode('<p>A<b>B</b></p><p>C</p>'));
  await writeFuseFile(fs, '/run.sh', encoder.encode('cat /input | htmlq p -t > /output; cat /output'));
  const result = await shell.exec('sh /run.sh');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'AB\nC\n');
  assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode('AB\nC\n'));
  shell.use({ name: 'sdk-htmlq-boundary', setup(host) {
    host.commands.register({ name: 'sdk-htmlq', execute(context) {
      return htmlq(context, { selector: 'p', text: true, filename: '/input' });
    } });
  } });
  assert.deepEqual(await shell.exec('sdk-htmlq'), await shell.exec('htmlq p -t -f /input'));
});

test('htmlq atomic output reads source aliases fully and rejects destination symlinks', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(htmlqCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/source', encoder.encode('<p>A</p>'));
  await symlinkFusePath(fs, '/source', '/alias');
  assert.equal(await realpathFusePath(fs, '/alias'), await realpathFusePath(fs, '/source'));
  const result = await shell.exec('htmlq p -t -f /alias -o /source');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, '/source'), encoder.encode('A\n'));
  const denied = await shell.exec('htmlq p -t -f /source -o /alias');
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stderr, 'htmlq: E_UNSUPPORTED: Output must be a regular VFS file\n');
  assert.equal((await statFusePath(fs, '/alias', {followFinal:false})).type, 'symlink');
  assert.deepEqual(await readFuseFile(fs, '/source'), encoder.encode('A\n'));
});

test('htmlq output quota rolls back files while stdout exposes an admitted prefix', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(htmlqCommands({ limits: { outputBytes: 3 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input', encoder.encode('<p>A</p><p>B</p>'));
  await writeFuseFile(fs, '/existing', encoder.encode('KEEP'));
  for (const destination of ['/existing', '/new']) {
    const result = await shell.exec(`htmlq p -t -f /input -o ${destination}`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  assert.deepEqual(await readFuseFile(fs, '/existing'), encoder.encode('KEEP'));
  await assert.rejects(statFusePath(fs, '/new', {followFinal:false}), { code: 'ENOENT' });
  const streamed = await shell.exec('htmlq p -t -f /input');
  assert.equal(streamed.exitCode, 1);
  assert.equal(streamed.stdout, 'A\nB');
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['existing', 'input']);
});

test('htmlq shell redirect truncation is distinct from atomic output', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(htmlqCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input', encoder.encode('<p>KEEP</p>'));
  await symlinkFusePath(fs, '/input', '/alias');
  const result = await shell.exec('htmlq p -t -f /input > /alias');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, '/input'), new Uint8Array());
});

test('htmlq denied host paths and URLs never fetch or execute inert HTML', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, env: { SECRET: 'denied-credential' } }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('network denied'); });
  for (const filename of ['/etc/passwd', '/etc/htmlq-host-only', 'https://example.invalid/secret']) {
    const result = await shell.exec(`htmlq -f '${filename}'`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.startsWith('htmlq: ENOENT: no such file or directory, lookup '), result.stderr);
    assert.ok(result.stderr.includes(filename), result.stderr);
  }
  assert.deepEqual(await shell.exec('/usr/bin/htmlq -f /etc/passwd'), await shell.exec('htmlq -f /etc/passwd'));
  assert.equal((await shell.exec('/usr/local/bin/htmlq')).exitCode, 127);
  await writeFuseFile(fs, '/input', encoder.encode('<script>fetch("https://example.invalid/")</script><a href="javascript:SECRET">X</a>'));
  const raw = await shell.exec('htmlq script -t -f /input');
  assert.equal(raw.stdout, 'fetch("https://example.invalid/")\n');
  assert.equal((await shell.exec('htmlq a -a href -f /input')).stdout, 'javascript:SECRET\n');
  assert.equal(network.mock.callCount(), 0);
});

for (const existing of [false, true]) test(`htmlq native publication rejects concurrent destination changes, existing=${existing}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await writeFuseFile(fs, '/input', encoder.encode('<p>NEW</p>'));
  if (existing) await writeFuseFile(fs, '/output', encoder.encode('OLD'));
  let injected = 0;
  const provider = { ...core, async publish(...[parent, name, source, options]: Parameters<NonNullable<typeof core.publish>>) {
    assert.equal(options.expected === null, !existing);
    const chunks: Uint8Array[] = [];
    for await (const chunk of source) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'NEW\n');
    await writeFuseFile(fs, '/output', encoder.encode('CONCURRENT'));
    injected++;
    return core.publish!(parent, name, { async *[Symbol.asyncIterator]() { yield* chunks; } }, options);
  } };
  const shell = new Shell({ fs: provider }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('htmlq p -t -f /input -o /output');
  assert.equal(injected, 1);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.startsWith(`htmlq: ${existing ? 'EAGAIN' : 'EEXIST'}: `), result.stderr);
  assert.ok(result.stderr.includes('publish'), result.stderr);
  assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode('CONCURRENT'));
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input', 'output']);
});

test('disposing a Shell cancels htmlq pending parsing and awaits producer cleanup once', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs });
  let started!: () => void, returned = 0;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const source = { [Symbol.asyncIterator]() { return {
    next() { started(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
    async return() { returned++; return { done: true as const, value: undefined }; }
  }; } };
  shell.use({ name: 'htmlq-disposal-control', setup(host) {
    host.commands.register({ name: 'pending-htmlq', execute(context) {
      return htmlq({ ...context, stdin: source }, { selector: 'p' });
    } });
  } });
  const result = shell.exec('pending-htmlq').then(value => ({ value }), error => ({ error }));
  await reading;
  await shell.dispose();
  const ended = await result;
  assert.ok('error' in ended || ended.value.exitCode !== 0);
  assert.equal(returned, 1);
  await shell.dispose();
  assert.equal(returned, 1);
});

test('htmlq substitutions preserve inherited stdin and explicit input sources', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(htmlqCommands({ replace: true }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input.html', encoder.encode('<p>File</p>'));
  for (const [source, expected] of [
    ['printf "<p>Hello</p>\\n" | htmlq --text p', 'Hello\n'],
    ['printf "<p>Hello</p>\\n" | { echo "$(htmlq --text p)"; }', 'Hello\n'],
    ['printf "<p>Hello</p>" | { echo "$(htmlq --text -f - p)"; }', 'Hello\n'],
    ['printf "<p>Hello</p>" | { echo "$(htmlq --text -f /input.html p)"; }', 'File\n'],
    ['printf "<p>Hello</p>" | { echo "$(htmlq --text p <<< \'<p>Here</p>\')"; }', 'Here\n'],
    ['echo "$(htmlq --text p < /input.html)"', 'File\n'],
    ['echo "$(htmlq --text p <<< \'\')"', '\n'],
    ['echo "$(htmlq --text p)"', '\n'],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, source);
    assert.equal(result.stderr, '', source);
    assert.equal(result.stdout, expected, source);
  }
});
