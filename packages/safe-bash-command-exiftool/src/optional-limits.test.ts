import assert from 'node:assert/strict';
import test from 'node:test';
import { Resources, exiftoolLimits } from './resources.js';
import { createExiftoolArguments } from './sdk.js';
import { encodeJsonScalar } from './scalar.js';

test('omitted ExifTool quotas are unlimited and individual quotas stay independent', () => {
  for (const limit of Object.values(exiftoolLimits)) assert.equal(limit, Infinity);
  const resources = new Resources({ signal: new AbortController().signal, maxOutputBytes: 0 });
  resources.admit('input', 16_777_217);
  assert.throws(() => resources.admit('output', 1), /budget/);
});
test('ExifTool SDK admits omitted argument and file quotas', () => {
  const files = Array.from({ length: 4097 }, (_, index) => `file${index}.png`);
  const engine = { signal: new AbortController().signal };
  assert.ok(createExiftoolArguments({ files }, engine));
  assert.throws(() => createExiftoolArguments({ files }, { ...engine, maxArguments: 4096 }), /argument count/);
  assert.throws(() => createExiftoolArguments({ files }, { ...engine, maxFiles: 64 }), /file count/);
});
test('ExifTool scalar accepts unlimited resolved quotas', () => {
  assert.equal(encodeJsonScalar('hello', exiftoolLimits), '"hello"');
  assert.throws(() => encodeJsonScalar('hello', { maxOutputBytes: 1 }), /output/);
});
