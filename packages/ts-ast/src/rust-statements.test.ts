import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';
import { patternNode } from './pattern.js';

// Statement selections and updates recorded with ast-grep 0.45.3.
const source = 'fn main() { let old = 1; foo(old); old; wrap(foo(old)); 1; let n = 1; true; let ok = true; }\n';
for (const strictness of ['smart', 'template'] as const) {
  it.each<[string, [number, number], string]>([
    ['old;', [35, 39], 'fn main() { let old = 1; foo(old); changed(); wrap(foo(old)); 1; let n = 1; true; let ok = true; }\n'],
    ['foo(old);', [25, 34], 'fn main() { let old = 1; changed(); old; wrap(foo(old)); 1; let n = 1; true; let ok = true; }\n'],
    ['1;', [56, 58], 'fn main() { let old = 1; foo(old); old; wrap(foo(old)); changed(); let n = 1; true; let ok = true; }\n'],
    ['true;', [70, 75], 'fn main() { let old = 1; foo(old); old; wrap(foo(old)); 1; let n = 1; changed(); let ok = true; }\n']
  ])(`preserves Rust statement %s under ${strictness} matching`, (pattern, range, expected) => {
    const selected = patternNode(pattern, 'rust');
    expect(selected.kind).toBe('expression_statement');
    expect(selected.text).toBe(pattern);
    const tree = parseCode(source, 'rust');
    const rule = { pattern: { context: pattern, strictness } };
    expect(findMatches(tree, rule).map(match => match.node.range)).toEqual([range]);
    expect(rewriteCode(tree, rule, 'changed();')).toBe(expected);
  });

  it(`keeps Rust expression and explicit-selector controls under ${strictness} matching`, () => {
    const tree = parseCode(source, 'rust');
    expect(findMatches(tree, { pattern: { context: 'foo(old)', strictness } })
      .map(match => match.node.text)).toEqual(['foo(old)', 'foo(old)']);
    expect(findMatches(tree, { pattern: { context: 'fn probe() { foo(old); }', selector: 'expression_statement', strictness } })
      .map(match => [match.node.text, match.node.range])).toEqual([['foo(old);', [25, 34]]]);
  });
}
