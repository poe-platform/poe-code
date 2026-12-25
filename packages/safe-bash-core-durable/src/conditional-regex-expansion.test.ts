import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expand, type Expansion } from './parse.js';

test('regex expansion retains quoted raw fragments without field splitting or glob escaping', () => {
  const state: Expansion = { fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false };
  for (const part of [
    { kind: 'text', value: '(', quoted: false }, { kind: 'value', value: '\\b.* ', quoted: true },
    { kind: 'value', value: [255], quoted: false }, { kind: 'text', value: ')', quoted: false },
  ] as const) expand(part.kind === 'value' && typeof part.value !== 'string' ? { ...part, value: [...part.value] } : part,
    {}, 0, [], 'regex', state, 'bash', () => {});
  assert.deepEqual(state.fields, []);
  assert.deepEqual(state.regex, [
    { value: '(', quoted: false }, { value: '\\b.* ', quoted: true },
    { value: [255], quoted: false }, { value: ')', quoted: false },
  ]);
  assert.deepEqual(state.value, [40, 92, 98, 46, 42, 32, 255, 41]);
});
