import { expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';

it('loads reusable contextual rules, filters captures/files and applies transformed object fixes', async () => {
  const rule = {
    id: 'rename', language: 'TypeScript',
    rule: {matches: 'call'},
    utils: {call: {pattern: {context: 'f($X)', selector: 'CallExpression', strictness: 'smart'}}},
    constraints: {X: {regex: '^old$'}},
    transform: {NEW: {replace: {source: '$X', replace: 'old', by: 'new'}}},
    fix: {template: 'g($NEW)'},
    files: ['*.ts'], ignores: ['skip*'],
    message: 'Rename $X', note: 'Migration', url: 'https://example.com/rule', metadata: {team: 'tools'}
  };
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '--json=compact', '-U'], {
    '/a.ts': 'f(old); f(other);', '/skip.ts': 'f(old);', '/b.js': 'f(old);'
  });
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject([{text: 'f(old)', message: 'Rename old', replacement: 'g(new)', metaVariables: {transformed: {NEW: 'new'}}}]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('g(new); f(other);');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/skip.ts'))).toBe('f(old);');
});

it('rewrites captured subtrees with local rewriters and transform dependencies', async () => {
  const rule = {id: 'rewrite', language: 'TS', rule: {pattern: 'f($X)'},
    transform: {UPPER: {convert: {source: '$REWRITTEN', toCase: 'upperCase'}}, REWRITTEN: {rewrite: {source: '$X', rewriters: ['number']}}},
    rewriters: [{id: 'number', rule: {kind: 'Number'}, fix: 'zero'}], fix: {template: 'g($UPPER)'}};
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '--json=compact', '-U', 'a.ts'], {'/a.ts': 'f(1 + 2);'});
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)[0]).toMatchObject({replacement: 'g(ZERO + ZERO)', metaVariables: {transformed: {REWRITTEN: 'zero + zero', UPPER: 'ZERO + ZERO'}}});
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('g(ZERO + ZERO);');
});

it('expands a fix over adjacent punctuation without changing the matched range', async () => {
  const rule = {id: 'remove', language: 'TS', rule: {kind: 'VariableName', regex: '^a$'}, fix: {template: '', expandEnd: {regex: '^,$'}}};
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '--json=compact', '-U', 'a.ts'], {'/a.ts': 'f(a, b);'});
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)[0]).toMatchObject({text: 'a', range: {byteOffset: {start: 2, end: 3}}, replacementOffsets: {start: 2, end: 4}});
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('f( b);');
});

it.each([
  {rule: {matches: 'missing'}},
  {rule: {matches: 'loop'}, utils: {loop: {matches: 'loop'}}},
  {rule: {pattern: {context: 'f($X)', strictness: 'invalid'}}},
  {rule: {kind: 'VariableName', nthChild: 'oops'}},
  {rule: {range: {start: {line: 2}, end: {line: 1}}}},
  {rule: {pattern: 'f($X)'}, transform: {A: {substring: {source: '$B'}}, B: {substring: {source: '$A'}}}, fix: '$A'},
  {rule: {pattern: 'f($X)'}, transform: {A: {rewrite: {source: '$X', rewriters: ['missing']}}}, fix: '$A'}
])('rejects invalid rules before file effects: %j', async extra => {
  const result = await run(['scan', '--inline-rules', JSON.stringify({id: 'invalid', language: 'TS', ...extra}), '-U', 'a.ts'], {'/a.ts': 'f(a);'});
  expect(result.exitCode).toBe(2);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('f(a);');
});

it('retains limits for transformed output and handles severity off', async () => {
  const rule = {id: 'limit', language: 'TS', rule: {pattern: 'f($X)'}, transform: {Y: {replace: {source: '$X', replace: 'a', by: '0123456789'}}}, fix: '$Y'};
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '-U', 'a.ts'], {'/a.ts': 'f(a);'}, '', {maxOutputBytes: 5});
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('output byte limit');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('f(a);');
  const off = await run(['scan', '--inline-rules', JSON.stringify({...rule, severity: 'off'}), '--json=compact', '-U', 'a.ts'], {'/a.ts': 'f(a);'});
  expect(off.exitCode).toBe(0);
  expect(off.stdout).toBe('[]\n');
  expect(new TextDecoder().decode(await readFuseFile(off.fs, '/a.ts'))).toBe('f(a);');
});

it('supports shorthand transformations, Unicode slicing and case-insensitive file filters', async () => {
  const rule = {id: 'slice', language: 'TS', rule: {pattern: 'f($X)'},
    transform: {TEXT: 'substring($X, startChar=1, endChar=-1)', NAME: 'convert($TEXT, toCase=camelCase, separatedBy=[underscore])'},
    files: [{glob: '*.TS', caseInsensitive: true}], fix: [{title: 'Use name', template: 'g($NAME)'}]};
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '--json=compact', '-U', 'a.ts'], {'/a.ts': 'f("é_foo");'});
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)[0].replacement).toBe('g(éFoo)');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('g(éFoo);');
});
