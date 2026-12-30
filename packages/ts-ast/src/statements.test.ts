import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';
import { patternNode } from './pattern.js';

// Statement spans and updates recorded with ast-grep 0.45.3.
for (const language of ['javascript', 'typescript', 'c'] as const) {
  const source = language === 'c'
    ? '// π🙂\nvoid f() { foo(old); wrap(foo(old)); }\n'
    : '// π🙂\nfoo(old); wrap(foo(old));\n';
  const range = language === 'c' ? [21, 30] : [10, 19];
  for (const strictness of ['smart', 'template'] as const) {
    it(`preserves ${language} statement spans with ${strictness}`, () => {
      const selected = patternNode('foo(old);', language);
      expect(selected.kind).toBe(language === 'c' ? 'expression_statement' : 'ExpressionStatement');
      expect(selected.text).toBe('foo(old);');
      const tree = parseCode(source, language);
      const rule = { pattern: { context: 'foo(old);', strictness } };
      expect(findMatches(tree, rule).map(match => match.node.range)).toEqual([range]);
      expect(rewriteCode(tree, rule, 'bar(old);')).toBe(source.replace('foo(old);', 'bar(old);'));
      expect(findMatches(tree, { pattern: { ...rule.pattern, selector: 'expression_statement' } })
        .map(match => match.node.range)).toEqual([range]);
    });

    it(`preserves ${language} expression matching with ${strictness}`, () => {
      const tree = parseCode(source, language);
      const rule = { pattern: { context: 'foo(old)', strictness } };
      expect(findMatches(tree, rule).map(match => match.node.text)).toEqual(['foo(old)', 'foo(old)']);
      expect(rewriteCode(tree, rule, 'bar(old)')).toBe(source.replaceAll('foo(old)', 'bar(old)'));
    });
  }
}
