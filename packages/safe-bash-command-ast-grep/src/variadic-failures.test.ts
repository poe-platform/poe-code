import { afterEach, expect, it, vi } from 'vitest';
import * as ast from '@poe-code/ts-ast';
import { run } from './test-support.js';

vi.mock('@poe-code/ts-ast', { spy: true });
afterEach(() => vi.restoreAllMocks());

it('prunes zero-result variadic searches on stdin even with maxMatches=1', async () => {
  const actual = await vi.importActual<typeof ast>('@poe-code/ts-ast');
  const tree = actual.parseCode('f(a,a,a,a,a,a,a,a);');
  const reads = [...tree.walk()].filter(node => node.text === 'a').map(node => {
    const get = vi.fn(() => 'a');
    Object.defineProperty(node, 'text', { get });
    return get;
  });
  vi.mocked(ast.parseCode).mockReturnValue(tree);
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  const result = await run(['--stdin', '--lang', 'ts', '-p', 'f($$$A,$$$B,$$$C,$$$D,stop);', '--json=stream'],
    {}, tree.source, { maxMatches: 1 });
  expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: '' });
  expect(ast.parseCode).toHaveBeenCalledWith(tree.source, 'typescript');
  expect(reads.map(get => get.mock.calls.length)).toEqual(Array(8).fill(1));
  expect(encode.mock.calls.filter(([text]) => text === '(a,a,a,a,a,a,a,a)').length).toBeLessThanOrEqual(40);
});
