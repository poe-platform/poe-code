import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory } from '@poe-code/safe-fs/core';
import {toByteSource} from 'safe-bash-contracts';
import {createLlmCommand} from './command.js';
import {createOpenAiProvider} from './openai.js';
import fixtures from './fixtures/chat-wire-0.27.1.json' with {type: 'json'};

for (const source of [false, true]) for (const fixture of fixtures) test(`native chat wire: ${fixture.name}, source=${source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/config/templates', {recursive: true});
  await writeFuseFile(fs, '/config/templates/input.yaml', new TextEncoder().encode('prompt: "$input"\nsystem: system\n'));
  await writeFuseFile(fs, '/config/templates/dynamic.yaml', new TextEncoder().encode('prompt: "$input"\nsystem: "$input"\n'));
  const initial = await readFuseDirectory(fs, '/');
  let stdout = '', stderr = '';
  const requests: unknown[] = [];
  const provider = createOpenAiProvider({apiKey: 'synthetic', models: [{id: 'fixture', endpoint: 'chat', inputSources: source, capabilities: ['messages', 'tools'], attachmentTypes: ['image/png']}], transport: async request => {
    let body = ''; const decoder = new TextDecoder();
    for await (const bytes of request.body!) body += decoder.decode(bytes, {stream: true});
    requests.push(JSON.parse(body + decoder.decode()).messages);
    const message = fixture.responses[requests.length - 1];
    assert.ok(message, 'unexpected provider call');
    return {status: 200, statusText: 'OK', headers: [], body: toByteSource(JSON.stringify({choices: [{message: {role: 'assistant', ...message}}]})), async dispose() {}};
  }});
  const command = createLlmCommand({defaultModel: 'fixture', providers: [provider], fragmentLoaders: new Map([['image', async function* () {yield {type: 'attachment' as const, mimeType: 'image/png', source: {bytes: toByteSource('abc'), async dispose() {}}};}]]), loadTools: async () => ({tools: [{name: 'lookup', inputSchema: {type: 'object', properties: {}}, implementation() {
    return {output: 'tool value', ...(fixture.name === 'tool-attachment' ? {attachments: [{mimeType: 'image/png', source: {bytes: toByteSource('abc'), async dispose() {}}}]} : {})};
  }}], async close() {}})});
  const result = await command.execute({command: 'llm', args: ['chat', '--no-stream', ...fixture.args], fs: fs, cwd: '/', env: {LLM_USER_PATH: '/config'}, signal: new AbortController().signal,
    stdin: toByteSource(fixture.input), stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, fixture.exitCode, stderr); assert.equal(stdout, fixture.stdout); assert.equal(stderr, fixture.stderr);
  assert.deepEqual(requests, fixture.requests);
  assert.deepEqual(await readFuseDirectory(fs, '/'), initial);
});

for (const cancel of [false, true]) test(`system comparison handles partial retained reads and cancellation=${cancel}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), encoder = new TextEncoder();
  const prefix = 'x'.repeat(97), reason = new Error('cancel system comparison');
  await mkdirFusePath(backing, '/config/templates', {recursive: true});
  await writeFuseFile(backing, '/config/templates/input.yaml', encoder.encode('prompt: "$input"\nsystem: "' + prefix + '$input"\n'));
  let opened = 0, closed = 0, calls = 0, interrupt = false, intercepted = false, stderr = '';
  const core=backing;
  const widths=new Map<import('@poe-code/safe-fs').FuseFileHandle,number>();
  const fs={...core,
    async open(...args:Parameters<typeof core.open>){const fh=await core.open(...args);widths.set(fh,++opened%2?7:11);return fh;},
    async openSnapshot(...args:Parameters<NonNullable<typeof core.openSnapshot>>){const fh=await core.openSnapshot!(...args);widths.set(fh,++opened%2?7:11);return fh;},
    async createAnonymous(...args:Parameters<NonNullable<typeof core.createAnonymous>>){const entry=await core.createAnonymous!(...args);widths.set(entry.fh,++opened%2?7:11);return entry;},
    async release(...args:Parameters<typeof core.release>){closed++;widths.delete(args[1]);await core.release(...args);},
    async read(...args:Parameters<typeof core.read>){
      const stat=await core.getattr(args[0],args[1]);
      if(stat.size===100n)assert.ok(args[3]<=16384);
      if(cancel&&interrupt&&stat.size===100n){intercepted=true;queueMicrotask(()=>controller.abort(reason));return new Promise<Uint8Array>(()=>{});}
      return core.read(args[0],args[1],args[2],Math.min(args[3],widths.get(args[1])!),args[4]);
    },
  };
  const systems: string[][] = [];
  const command = createLlmCommand({defaultModel: 'fixture', providers: [{name: 'fixture', models: [{id: 'fixture', capabilities: ['messages']}], complete() {throw new Error('buffered fallback');}, async *completeSources(request) {
    const current: string[] = [];
    const sources = [...(request.system ? [request.system] : []), ...request.messages?.filter(message => message.role === 'system').map(message => message.content) ?? []];
    for (const source of sources) {let text = ''; for await (const bytes of source.bytes) text += new TextDecoder().decode(bytes); current.push(text);}
    systems.push(current); calls++; yield 'ok'; interrupt = true;
  }}]});
  const run = command.execute({command: 'llm', args: ['chat', '-t', 'input'], fs, cwd: '/', env: {LLM_USER_PATH: '/config'}, signal: controller.signal,
    stdin: toByteSource('one\none\ntwo\nexit\n'), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  if (cancel) {await assert.rejects(async () => run, error => error === reason); assert.equal(intercepted, true); assert.equal(calls, 1);}
  else {assert.equal((await run).exitCode, 0, stderr); assert.deepEqual(systems, [[prefix + 'one'], [prefix + 'one'], [prefix + 'one', prefix + 'two']]);}
  assert.equal(closed, opened); assert.deepEqual((await readFuseDirectory(backing, '/')).map(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)), ['config']);
});
