import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';
import { findMatches, parseCode } from '../../src/ts-ast.js';

test('published relational rules bound both SDK matches and shell rewrites', async () => {
  const source = 'function outer() { f(a); } f(b);';
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    await writeFuseFile(fs, '/a.ts', new TextEncoder().encode(source));
    const rule = { pattern: 'f($X)', inside: { kind: 'function_declaration' } };
    assert.equal(findMatches(parseCode(source, 'ts'), rule).length, 0);
    const recursive = { ...rule, inside: { ...rule.inside, stopBy: 'end' as const } };
    assert.deepEqual(findMatches(parseCode(source, 'ts'), recursive).map(m => m.node.text), ['f(a)']);
    for (const [selected, expected] of [[rule, []], [recursive, ['f(a)']]] as const) {
      const rules = JSON.stringify({ id: 'nested', language: 'TypeScript', rule: selected, fix: 'g($X)' });
      const result = await shell.exec(`sg scan --inline-rules '${rules}' -U --json=compact a.ts`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout).map((row: { text: string }) => row.text), expected);
      if (expected.length) {
        const [row] = JSON.parse(result.stdout);
        const secondary = {
          text: 'function outer() { f(a); }',
          range: { byteOffset: { start: 0, end: 26 }, start: { line: 0, column: 0 }, end: { line: 0, column: 26 } }
        };
        assert.deepEqual(row.metaVariables.multi.secondary, [secondary]);
        assert.deepEqual(row.labels.slice(1), [{ ...secondary, style: 'secondary' }]);
        assert.equal(row.metaVariables.single.X.text, 'a');
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), expected.length ? source.replace('f(a)', 'g(a)') : source);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
