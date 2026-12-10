import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, statFusePath, removeFusePath, setattrFusePath } from '@poe-code/safe-fs/core';
import {toByteSource, type CommandContext} from 'safe-bash-contracts';
import {createLlmCommand} from './command.js';
import fixtures from './fixtures/chat-0.27.1.json' with {type: 'json'};
for (const fixture of fixtures) test(`pinned chat ${JSON.stringify([fixture.args, fixture.input])}`, async () => {
  let stdout = '', stderr = '';
  const calls: unknown[] = [];
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/config/templates', {recursive: true});
  await writeFuseFile(fs, '/config/templates/input.yaml', new TextEncoder().encode('prompt: "$input"\nsystem: Template system\noptions:\n  count: 9\nfragments: [ignored]\n'));
  await writeFuseFile(fs, '/config/templates/prefix.yaml', new TextEncoder().encode('prompt: Prefix\nsystem: Template system\noptions:\n  count: 9\nfragments: [ignored]\n'));
  await writeFuseFile(fs, '/frag.txt', new TextEncoder().encode('Fragment'));
  const initial = await readFuseDirectory(fs, '/');
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture', canStream: false, capabilities: ['messages'], options: {count: {type: 'integer'}}}], async *complete(request) {
    const messages = request.messages ?? [];
    const previous = messages.flatMap((message, index) => message.role === 'user' ? [{prompt: message.content, text: messages[index + 1]?.content}] : []);
    calls.push({prompt: request.prompt, system: request.system || messages.filter(message => message.role === 'system').at(-1)?.content || '', options: {count: request.options.count ?? 1}, stream: request.stream, previous});
    yield 'reply:' + request.prompt;
  }}]});
  const result = await command.execute({command: 'llm', args: ['chat', ...fixture.args], fs: fs, cwd: '/', env: {LLM_USER_PATH: '/config'}, signal: new AbortController().signal,
    stdin: toByteSource(fixture.input), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}} as CommandContext);
  // Native Prompt.system may repeat a template system already present in the
  // conversation. Compare the effective system context, as well as raw turns.
  let system = '';
  const expectedCalls = fixture.calls.map(call => {system = call.system || system; return {...call, system};});
  assert.deepEqual({stdout, stderr, calls, exitCode: result.exitCode}, {stdout: fixture.args.includes('--help') ? fixture.stdout.split('\n').filter(line => !['  -c, --continue ', '  --cid, --conversation ', '  -d, --database '].some(prefix => line.startsWith(prefix))).join('\n') : fixture.stdout, stderr: fixture.stderr, calls: expectedCalls, exitCode: fixture.exitCode});
  assert.deepEqual(await readFuseDirectory(fs, '/'), initial);
});

for (const edit of ['saved', 'unchanged', 'failure', 'cancelled'] as const) test(`chat editor ${edit} uses caller invocation and cleans scratch`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const prompts: string[] = []; let stdout = '', stderr = '';
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], async *complete(request) {prompts.push(request.prompt); yield 'ok';}}]});
  const run = command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {EDITOR: 'fixture-editor'}, signal: controller.signal,
    stdin: toByteSource('!edit\nexit\n'), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    async invoke(name, args) {
      assert.equal(name, 'sh'); assert.equal(args[1], 'fixture-editor "$1"');
      const path = args[args.length - 1]!;
      const before = await statFusePath(fs, path);
      assert.ok(before.atimeNs !== undefined && before.mtimeNs !== undefined);
      if (edit !== 'unchanged') {await writeFuseFile(fs, path, new TextEncoder().encode('  edited\ntext \n')); await setattrFusePath(fs, path, { atimeNs: before.atimeNs, mtimeNs: before.mtimeNs + 1_000_000_000n });}
      if (edit === 'cancelled') {controller.abort(new Error('editor cancelled')); throw controller.signal.reason;}
      return {exitCode: edit === 'failure' ? 1 : 0};
    }
  } as CommandContext);
  if (edit === 'cancelled') await assert.rejects(async () => run, (error: unknown) => error === controller.signal.reason);
  else {const result = await run; assert.equal(result.exitCode, edit === 'failure' ? 1 : 0, stderr);}
  assert.deepEqual(prompts, edit === 'saved' ? ['edited\ntext'] : []);
  if (edit === 'unchanged') assert.equal(stderr, 'Editor closed without saving.\n');
  if (edit === 'saved') assert.ok(stdout.includes('ok\n'));
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('chat streams large prompts and prior context with bounded caller filesystem reads', async () => {
  const backing = createMemoryFuseFileSystem(); let maximum = 0;
  const fs = backing, core = fs, read = core.read;
  core.read = async (...args) => {maximum = Math.max(maximum, args[3]); assert.ok(args[3] <= 16384); return read(...args);};
  const sizes: number[] = [], previous: number[][] = [];
  const command = createLlmCommand({defaultModel: 'fixture', limits: {maxInputBytes: 2_000_000, maxBufferedInputBytes: 128}, providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], complete() {throw new Error('buffered fallback');}, async *completeSources(request) {
    let size = 0; for await (const bytes of request.prompt.bytes) size += bytes.length; await request.prompt.dispose(); sizes.push(size);
    const history: number[] = [];
    for (const message of request.messages ?? []) {let size = 0; for await (const bytes of message.content.bytes) size += bytes.length; await message.content.dispose(); history.push(size);}
    previous.push(history); yield 'ok';
  }}]});
  const bytes = new TextEncoder().encode('😀'.repeat(50000) + '\nsecond\nexit\n');
  const result = await command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: {async *[Symbol.asyncIterator]() {for (let offset = 0; offset < bytes.length; offset += 4093) yield bytes.subarray(offset, offset + 4093);}},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}} as CommandContext);
  assert.equal(result.exitCode, 0); assert.deepEqual(sizes, [200000, 6]); assert.deepEqual(previous, [[], [200000, 2]]); assert.ok(maximum > 0);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('chat cancellation retires a pending stdin read and caller staging', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let retired = 0;
  const reason = new Error('stop chat');
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture'}], complete() {throw new Error('unexpected model request');}}]});
  const run = command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {}, signal: controller.signal,
    stdin: {[Symbol.asyncIterator]() {return {next() {queueMicrotask(() => controller.abort(reason)); return new Promise<IteratorResult<Uint8Array>>(() => {});}, async return() {retired++; return {done: true, value: undefined};}};}},
    stdout: {async write() {}}, stderr: {async write() {}}} as CommandContext);
  await assert.rejects(async () => run, error => error === reason);
  assert.equal(retired, 1); assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('chat shares input with approvals and retains one tool runtime until exit', async () => {
  const fs = createMemoryFuseFileSystem(); let loaded = 0, closed = 0, executed = 0, stdout = '', stderr = '';
  const command = createLlmCommand({defaultModel: 'fixture', loadTools: async () => {loaded++; return {tools: [{name: 'counter', inputSchema: {}, implementation() {return {output: ++executed};}}], async close() {closed++;}};},
    providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages', 'tools']}], async *complete(request) {
      assert.ok(!(request.messages ?? []).some(message => message.role === 'user' && message.content === ''), 'native conversation replay omits empty tool continuation prompts');
      if (request.prompt) return {toolCalls: [{name: 'counter', arguments: {}, id: 'call'}]};
      yield 'done';
    }}]});
  const result = await command.execute({command: 'llm', args: ['chat', '--functions', 'code', '--ta'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource('one\ny\ntwo\ny\nexit\n'), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}} as CommandContext);
  assert.equal(result.exitCode, 0, stderr); assert.equal(loaded, 1); assert.equal(closed, 1); assert.equal(executed, 2);
  assert.ok(stdout.endsWith('> Approve tool call? [y/N]: done\n> '), stdout);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

for (const replacement of [false, true]) test(`chat editor shares stdin and processes fragment lines (replacement=${replacement})`, async () => {
  const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder(); let stderr = '';
  await writeFuseFile(fs, '/frag.txt', encoder.encode('Fragment'));
  const prompts: string[] = [];
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], async *complete(request) {prompts.push(request.prompt); yield 'ok';}}]});
  const result = await command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {EDITOR: 'fixture'}, signal: new AbortController().signal,
    stdin: toByteSource('!edit\neditor input\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    async invoke(_name, args, options) {
      const input = options!.stdin![Symbol.asyncIterator]();
      assert.equal(new TextDecoder().decode((await input.next()).value), 'editor input\n');
      await input.return?.();
      const path = args.at(-1)!, stat = await statFusePath(fs, path);
      assert.ok(stat.atimeNs !== undefined && stat.mtimeNs !== undefined);
      if (replacement) await removeFusePath(fs, path);
      await writeFuseFile(fs, path, encoder.encode('!fragment frag.txt\nbody\n!fragment frag.txt'));
      await setattrFusePath(fs, path, { atimeNs: stat.atimeNs, mtimeNs: stat.mtimeNs + 1_000_000_000n });
      return {exitCode: 0};
    }
  } as CommandContext);
  assert.equal(result.exitCode, 0, stderr); assert.deepEqual(prompts, ['Fragment\nFragment\nbody']);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)), ['frag.txt']);
});

test('chat context is discarded between invocations of the same command', async () => {
  const fs = createMemoryFuseFileSystem(), contexts: number[] = [];
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], async *complete(request) {contexts.push(request.messages?.length ?? 0); yield 'ok';}}]});
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource('one\ntwo\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseDirectory(fs, '/'), []);
  }
  assert.deepEqual(contexts, [0, 2, 0, 2]);
});

for (const quota of ['input', 'buffered', 'output'] as const) test(`chat obeys ${quota} admission and cleans retained context`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, stderr = '';
  const command = createLlmCommand({defaultModel: 'fixture', limits: quota === 'output' ? {maxOutputBytes: 500} : quota === 'input' ? {maxInputBytes: 128} : {maxBufferedInputBytes: 128},
    providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], async *complete() {calls++; yield 'x'.repeat(1000);}}]});
  const result = await command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource((quota === 'output' ? 'hello' : 'x'.repeat(256)) + '\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 1); assert.equal(calls, quota === 'output' ? 1 : 0); assert.ok(stderr.includes('byte limit'), stderr);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('initial chat fragments are snapshotted once before stdin and charged once', async () => {
  const backing = createMemoryFuseFileSystem(), encoder = new TextEncoder(); let reads = 0, stderr = '';
  await writeFuseFile(backing, '/fragment', encoder.encode('a'.repeat(512)));
  const fs = backing, core = fs, open = core.open;
  const observed = await core.lookup(core.root, encoder.encode('fragment'));
  core.open = async (...args) => {if (args[0] === observed.ino && args[1]?.access === 'read') reads++; return open(...args);};
  const prompts: string[] = [];
  const command = createLlmCommand({defaultModel: 'fixture', limits: {maxInputBytes: 700, maxBufferedInputBytes: 128}, providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}],
    complete() {throw new Error('buffered fallback');}, async *completeSources(request) {let prompt = ''; const decoder = new TextDecoder(); for await (const bytes of request.prompt.bytes) prompt += decoder.decode(bytes, {stream: true}); prompts.push(prompt + decoder.decode()); yield 'ok';}
  }]});
  const result = await command.execute({command: 'llm', args: ['chat', '-f', '/fragment'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: {async *[Symbol.asyncIterator]() {await writeFuseFile(backing, '/fragment', encoder.encode('changed')); yield encoder.encode('hello\nsecond\nexit\n');}},
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  await core.forget(observed.ino, 1);
  assert.equal(result.exitCode, 0, stderr); assert.equal(reads, 1); assert.deepEqual(prompts, ['a'.repeat(512) + '\nhello', 'second']);
  assert.deepEqual((await readFuseDirectory(backing, '/')).map(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)), ['fragment']);
});

test('invalid UTF8 in an initial fragment fails before banner or stdin acquisition', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/fragment', Uint8Array.of(255)); let stdout = '', stderr = '', reads = 0;
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture'}], complete() {throw new Error('unexpected model call');}}]});
  const result = await command.execute({command: 'llm', args: ['chat', '-f', '/fragment'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: {async *[Symbol.asyncIterator]() {reads++; yield new TextEncoder().encode('exit\n');}}, stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 1); assert.equal(stdout, ''); assert.equal(reads, 0); assert.ok(stderr.includes('encoded data'), stderr);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)), ['fragment']);
});

test('inline fragment control materialization does not count stdin bytes twice', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, stderr = '';
  const command = createLlmCommand({defaultModel: 'fixture', limits: {maxInputBytes: 80, maxBufferedInputBytes: 32}, providers: [{name: 'fixture', models: [{id: 'fixture'}], complete() {throw new Error('buffered fallback');},
    async *completeSources(request) {let length = 0; for await (const bytes of request.prompt.bytes) length += bytes.length; assert.equal(length, 58); calls++; yield 'ok';}
  }]});
  const result = await command.execute({command: 'llm', args: ['chat'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource('!fragment -\n' + 'x'.repeat(52) + '\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 1); assert.equal(stderr, 'Aborted!\n'); assert.equal(calls, 1); assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('startup fragment admission bounds an empty plugin stream before retaining every item', async () => {
  const fs = createMemoryFuseFileSystem(); let loaded = 0, stderr = '';
  const command = createLlmCommand({defaultModel: 'fixture', limits: {maxInputBytes: 96}, fragmentLoaders: new Map([['empty', async function* () {
    for (let index = 0; index < 200; index++) {loaded++; yield {type: 'text' as const, source: {bytes: toByteSource(''), async dispose() {}}};}
  }]]), providers: [{name: 'fixture', models: [{id: 'fixture'}], complete() {throw new Error('unexpected model call');}}]});
  const result = await command.execute({command: 'llm', args: ['chat', '-f', 'empty:items'], fs: fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource('hello\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 1); assert.ok(stderr.includes('byte limit'), stderr); assert.ok(loaded <= 96, String(loaded)); assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});
