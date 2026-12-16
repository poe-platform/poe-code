import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createLlmCommand } from './command.js';
import type { LlmCommandsOptions } from './types.js';

const models = [{ id: 'gpt-4', object: 'model', created: 1687882411, owned_by: 'openai' }];
async function run(args: string[], options: LlmCommandsOptions = {}, extra: Partial<CommandContext> = {}) {
  let stdout = '', stderr = '';
  const result = await createLlmCommand(options).execute({
    command: 'llm', args, fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { return assert.fail('model listing acquired stdin'); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...extra,
  });
  return { ...result, stdout, stderr };
}

// LLM 0.27.1 default_plugins/openai_models.py: register_commands uses
// GET /v1/models, json.dumps(data, indent=4), and dicts_to_table_string.
test('openai models lists accessible API models as a table and JSON', async () => {
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/models');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-key');
    assert.ok(init?.signal);
    return Response.json({ data: models });
  };
  const extra = { capabilities: { fetch }, env: { OPENAI_API_KEY: 'test-key' } };
  assert.deepEqual(await run(['openai', 'models'], {}, extra), {
    exitCode: 0, stderr: '',
    stdout: 'id       owned_by    created                  \ngpt-4    openai      2023-06-27T16:13:31+00:00\n',
  });
  assert.deepEqual(await run(['openai', 'models', '--json'], {}, extra), {
    exitCode: 0, stderr: '', stdout: JSON.stringify(models, null, 4) + '\n',
  });
  assert.equal(calls, 2);
});

test('host plugin commands receive arguments and retain neighboring prompt behavior', async () => {
  const options: LlmCommandsOptions = {
    commands: [{ name: 'demo', description: 'Inspect demo models', async execute(context) {
      assert.deepEqual(context.args, ['models', '--json']);
      await context.stdout.write(new TextEncoder().encode('[]\n'));
      return { exitCode: 7 };
    } }],
    providers: [{ name: 'test', models: [{ id: 'test' }], async *complete(request) { yield request.prompt; } }],
    defaultModel: 'test',
  };
  assert.deepEqual(await run(['demo', 'models', '--json'], options), { exitCode: 7, stdout: '[]\n', stderr: '' });
  assert.deepEqual(await run(['prompt', 'demo'], options, { stdin: toByteSource('') }), { exitCode: 0, stdout: 'demo\n', stderr: '' });
  assert.match((await run(['--help'], options)).stdout, /demo\s+Inspect demo models/);
});

test('openai help and usage never access the network', async () => {
  const extra = { capabilities: { fetch: async () => assert.fail('unexpected request') } };
  for (const args of [['openai', '--help'], ['openai', 'models', '-h']]) {
    const result = await run(args, {}, extra);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, '');
    assert.match(result.stdout, /OpenAI API/);
  }
  for (const args of [['openai', 'missing'], ['openai', 'models', '--bad'], ['openai', 'models', '--key']]) {
    const result = await run(args, {}, extra);
    assert.equal(result.exitCode, 2); assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: llm openai/);
  }
  assert.deepEqual(await run(['openai', 'models']), { exitCode: 1, stdout: '', stderr: 'Error: OpenAI model listing requires host-provided fetch\n' });
});

test('openai models resolves virtual keys and preserves HTTP errors without following redirects', async () => {
  const fs = createMemoryFuseFileSystem();
  const { createLlmConfiguration } = await import('./configuration.js');
  await createLlmConfiguration({ fs, cwd: '/', env: {}, signal: new AbortController().signal }).setKey('custom', 'stored-key');
  let canceled = 0;
  const fetch: typeof globalThis.fetch = async (_, init) => {
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer stored-key');
    assert.equal(init?.redirect, 'manual');
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('denied')); },
      pull(controller) { controller.close(); },
      cancel() { canceled++; },
    }), { status: 401 });
  };
  assert.deepEqual(await run(['openai', 'models', '--key=custom'], {}, { fs, capabilities: { fetch } }), {
    exitCode: 1, stdout: '', stderr: 'Error: Error 401 from OpenAI API: denied\n',
  });
  assert.equal(canceled, 0); // Fully consumed response is already closed.
});

test('model discovery and plugin commands retain byte limits and release response bodies', async () => {
  let canceled = 0;
  const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ data: models }))); },
    cancel() { canceled++; },
  }));
  const result = await run(['openai', 'models'], { limits: { maxBufferedInputBytes: 20 } }, { capabilities: { fetch } });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, '');
  assert.match(result.stderr, /buffered input byte limit/); assert.equal(canceled, 1);
  const output = await run(['openai', 'models'], { limits: { maxOutputBytes: 3 } }, { capabilities: { fetch: async () => Response.json({ data: models }) } });
  assert.equal(output.exitCode, 1); assert.equal(output.stdout, ''); assert.match(output.stderr, /output byte limit/);
  let cleaned = 0;
  const plugin = await run(['demo'], { limits: { maxOutputBytes: 3 }, commands: [{ name: 'demo', async execute(context) {
    context.registerCleanup?.(() => { cleaned++; });
    await context.stderr.write(new TextEncoder().encode('overflow'));
    return { exitCode: 0 };
  } }] });
  assert.equal(plugin.exitCode, 1); assert.equal(plugin.stdout, ''); assert.match(plugin.stderr, /output byte limit/); assert.equal(cleaned, 1);
});

test('model discovery cancellation releases a late response and preserves the abort reason', async () => {
  const controller = new AbortController();
  const reason = new Error('stop discovery');
  let finish!: (response: Response) => void, started!: () => void, canceled!: () => void;
  const acquired = new Promise<void>(resolve => { started = resolve; });
  const disposed = new Promise<void>(resolve => { canceled = resolve; });
  const fetch: typeof globalThis.fetch = async () => { started(); return new Promise(resolve => { finish = resolve; }); };
  const pending = run(['openai', 'models'], {}, { signal: controller.signal, capabilities: { fetch } });
  await acquired; controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  finish(new Response(new ReadableStream({ cancel() { canceled(); } })));
  await disposed;
});
