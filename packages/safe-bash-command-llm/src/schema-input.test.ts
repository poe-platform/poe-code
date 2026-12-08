import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { resolveLlmSchemaInput } from './schema-input.js';

test('schema file admission rejects oversize controls before reading and always closes retained reads', async () => {
  const backing = new MemoryFileSystem();
  const bytes = new TextEncoder().encode(JSON.stringify({type: 'object', description: 'x'.repeat(40000)}));
  await backing.writeFile('/schema', bytes);
  let opens = 0, closes = 0, largest = 0;
  const core = backing.fuse!;
  const fs = {...core,
    async open(...args: Parameters<typeof core.open>) {opens++; return core.open(...args);},
    async read(...args: Parameters<typeof core.read>) {largest=Math.max(largest,args[3]); return core.read(...args);},
    async release(...args: Parameters<typeof core.release>) {closes++; await core.release(...args);},
  };
  const context = {fs, cwd: '/', signal: new AbortController().signal};
  const options = {loadTemplate: async () => ({name: 'empty'})};
  await assert.rejects(resolveLlmSchemaInput(context, '/schema', {...options, maxBytes: 8}), /byte limit/);
  assert.equal(opens, 0);
  let admitted = 0;
  const result = await resolveLlmSchemaInput(context, '/schema', {...options, admitBytes: size => {admitted += size;}});
  assert.equal(result.description, 'x'.repeat(40000)); assert.equal(admitted, bytes.length); assert.ok(largest > 0 && largest <= 16384); assert.equal(closes, opens);
  await assert.rejects(resolveLlmSchemaInput(context, '/schema', {...options, admitBytes: () => {throw new Error('caller quota');}}), /caller quota/);
  assert.equal(closes, opens);
});

test('shared schema resolver rejects unknown IDs, malformed controls and cancellation', async () => {
  const fs = new MemoryFileSystem();
  const controller = new AbortController();
  const context = {fs: fs.fuse!, cwd: '/', signal: controller.signal};
  const options = {loadTemplate: async () => ({name: 'empty'})};
  await assert.rejects(resolveLlmSchemaInput(context, 'missing', options), /Invalid schema/);
  await assert.rejects(resolveLlmSchemaInput(context, 't:empty', options), /has no schema/);
  await fs.writeFile('/array', new TextEncoder().encode('[]'));
  await assert.rejects(resolveLlmSchemaInput(context, '/array', options), /Invalid schema/);
  controller.abort(new Error('cancelled'));
  await assert.rejects(resolveLlmSchemaInput(context, '{}', options), /cancelled/);
});
