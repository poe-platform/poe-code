import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPythonLlmCapability } from '../../src/commands/python/llm-capability.js';
import { createLlmService } from '../../src/commands/llm/service.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';

test('Python combines inline historical attachments with retained current attachments', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/current.txt', new Uint8Array([68]));
  const received: number[] = [];
  const service = createLlmService({ defaultModel: 'fixture', providers: [{ name: 'fixture', models: [{ id: 'fixture', capabilities: ['messages'], attachmentTypes: ['text/plain'] }],
    complete() { return assert.fail('attachments require source transport'); },
    async *completeSources(request) {
      for (const attachment of [...request.messages![0]!.attachments!, ...request.attachments]) {
        for await (const chunk of attachment.source!.bytes) received.push(...chunk);
      }
      yield 'ok';
    },
  }] });
  const capability = createPythonLlmCapability({ fs:fs, cwd: '/' }, service, { maxInputBytes: 1024, maxBufferedInputBytes: 512 });
  await capability.call!({ operation: 'complete', payload: {
    messages: [{ role: 'user', content: 'before', attachments: [{ content: [65,66,67], mimeType: 'text/plain' }] }],
    attachments: [{ path: '/current.txt', mimeType: 'text/plain' }],
  } }, { signal: new AbortController().signal });
  assert.deepEqual(received, [65,66,67,68]);
});

for (const current of [false, true]) test(`Python preserves history attachments with current attachments=${current}`, async () => {
  const original = createMemoryFuseFileSystem();
  await writeFuseFile(original, '/history.txt', new Uint8Array(20_000).fill(65));
  await writeFuseFile(original, '/current.txt', new Uint8Array([66]));
  let closed = 0, historical = 0, latest = 0;
  const core = original;
  const fs = new Proxy(core, { get(target, property) {
    if (property === 'release') return async (...args: Parameters<typeof core.release>) => {closed++; await target.release(...args);};
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const service = createLlmService({ defaultModel: 'fixture', providers: [{ name: 'fixture', models: [{ id: 'fixture', capabilities: ['messages'], attachmentTypes: ['text/plain'] }],
    complete() { return assert.fail('history attachment must use source transport'); },
    async *completeSources(request) {
      const attachments = request.messages?.[0]?.attachments;
      assert.equal(attachments?.length, 1);
      for await (const chunk of attachments![0]!.source!.bytes) { assert.ok(chunk.length <= 16384); historical += chunk.length; }
      for (const attachment of request.attachments) for await (const chunk of attachment.source!.bytes) latest += chunk.length;
      yield 'ok';
    },
  }] });
  const capability = createPythonLlmCapability({ fs, cwd: '/' }, service, { maxInputBytes: 30_000, maxBufferedInputBytes: 512 });
  await capability.call!({ operation: 'complete', payload: { prompt: 'now', messages: [{ role: 'user', content: 'before', attachments: [{ path: '/history.txt' }] }], attachments: current ? [{ path: '/current.txt' }] : [] } }, { signal: new AbortController().signal });
  assert.equal(historical, 20_000);
  assert.equal(latest, current ? 1 : 0);
  assert.equal(closed, current ? 2 : 1);
});

test('Python history and current attachments share one total input budget', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/history.txt', new Uint8Array(600));
  await writeFuseFile(fs, '/current.txt', new Uint8Array(600));
  let calls = 0;
  const service = createLlmService({ defaultModel: 'fixture', providers: [{ name: 'fixture', models: [{ id: 'fixture', capabilities: ['messages'], attachmentTypes: ['text/plain'] }], async *complete() { calls++; yield 'wrong'; }, async *completeSources() { calls++; yield 'wrong'; } }] });
  const capability = createPythonLlmCapability({ fs:fs, cwd: '/' }, service, { maxInputBytes: 1000, maxBufferedInputBytes: 512 });
  await assert.rejects(capability.call!({ operation: 'complete', payload: { messages: [{ role: 'user', content: 'before', attachments: [{ path: '/history.txt', mimeType: 'text/plain' }] }], attachments: [{ path: '/current.txt', mimeType: 'text/plain' }] } }, { signal: new AbortController().signal }), /input byte limit/);
  assert.equal(calls, 0);
});
