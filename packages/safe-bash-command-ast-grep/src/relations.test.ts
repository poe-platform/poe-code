import { expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';
import { parseRules } from './rules.js';

it.each([
  ['', 1, false],
  [', stopBy: neighbor', 1, false],
  [', stopBy: end', 0, true],
  [', stopBy: {kind: statement_block}', 1, false],
  [', stopBy: {kind: function_declaration}', 0, true]
])('limits scan matches and edits with inside {%s}', async (stopBy, status, matched) => {
  const source = '// é\nfunction outer() { f(a); } f(b);';
  const rules = `id: nested\nlanguage: TypeScript\nrule:\n  pattern: f($X)\n  inside: {kind: function_declaration${stopBy}}\nfix: g($X)\n`;
  const result = await run(['scan', '--inline-rules', rules, '--json=compact', '-U', 'a.ts'], { '/a.ts': source });
  expect(result.exitCode).toBe(status);
  expect(result.stderr).toBe('');
  const output = JSON.parse(result.stdout);
  expect(output).toHaveLength(matched ? 1 : 0);
  if (matched) expect(output[0]).toMatchObject({ text: 'f(a)', replacement: 'g(a)', metaVariables: { single: { X: { text: 'a' } } } });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe(matched ? source.replace('f(a)', 'g(a)') : source);
});

it.each(['sideways', 'true', '[]', '{}', '{kind: 42}', '{unknown: foo}'])('rejects invalid stopBy %s without writing', async stopBy => {
  const source = 'f(a);';
  const rules = `id: invalid\nlanguage: TypeScript\nrule: {pattern: f($X), inside: {kind: function_declaration, stopBy: ${stopBy}}}\nfix: g($X)\n`;
  const result = await run(['scan', '--inline-rules', rules, '-U', 'a.ts'], { '/a.ts': source });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).not.toBe('');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe(source);
});

it('keeps stop rules inside relations and enforces the existing nesting limit', () => {
  expect(() => parseRules('id: bad\nlanguage: TypeScript\nrule: {pattern: f($X), stopBy: end}')).toThrow('unsupported rule field: stopBy');
  let rule: object = { kind: 'call_expression' };
  for (let i = 0; i < 65; i++) rule = { inside: { kind: 'function_declaration', stopBy: rule } };
  expect(() => parseRules(JSON.stringify({ id: 'deep', language: 'TypeScript', rule }))).toThrow('rule nesting limit exceeded');
});
