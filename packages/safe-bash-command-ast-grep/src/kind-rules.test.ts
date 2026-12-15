import { expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';

it.each(['ast-grep', 'sg'])('%s scans upstream kind rules with captures and targeted writes', async command => {
  const source = '// é\nfunction outer() { f(a); } function* gen() { f(b); } f(c);';
  const rules = 'id: nested\nlanguage: TypeScript\nrule:\n  all:\n    - pattern: f($X)\n    - inside: {kind: function_declaration, stopBy: end}\nfix: g($X)\n';
  const result = await run(['scan', '--inline-rules', rules, '--json=compact', '-U', 'a.ts'], { '/a.ts': source }, '', {}, { command });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toMatchObject([{
    text: 'f(a)', ruleId: 'nested', replacement: 'g(a)',
    range: { byteOffset: { start: 25, end: 29 } },
    metaVariables: { single: { X: { text: 'a' } } }
  }]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe(
    '// é\nfunction outer() { g(a); } function* gen() { f(b); } f(c);'
  );
});

it('returns no matches without changing files when the selected kind is absent', async () => {
  const source = 'const f = function() {};';
  const rules = 'id: declarations\nlanguage: TypeScript\nrule: {kind: function_declaration}\nfix: removed\n';
  const result = await run(['scan', '--inline-rules', rules, '--json=compact', '-U', 'a.ts'], { '/a.ts': source });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual([]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe(source);
});
