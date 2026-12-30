import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';
import { patternNode } from './pattern.js';

// Byte ranges recorded with ast-grep 0.45.3, including a multibyte prefix.
for (const [language, source, offsets] of [
  ['rust', '// π🙂\nfn main() { let x = 1; foo(x); ; }\n', [31, 39, 41]],
  ['c', '// π🙂\nvoid f() { int x = 1; foo(x); ; }\n', [30, 38, 40]],
  ['javascript', '// π🙂\nlet x = 1; foo(x); ;\n', [19, 27, 29]],
  ['typescript', '// π🙂\nlet x: number = 1; foo(x); ;\n', [27, 35, 37]]
] as const) {
  it.each([';', ' \n;\t'])(`selects semicolon tokens for ${language} pattern %j`, pattern => {
    expect(patternNode(pattern, language).kind).toBe(';');
    const tree = parseCode(source, language);
    expect(findMatches(tree, { pattern }).map(match => match.node.range))
      .toEqual(offsets.map(start => [start, start + 1]));
    expect(rewriteCode(tree, { pattern }, '; /* marker */'))
      .toBe(source.replaceAll(';', '; /* marker */'));
    const withoutEmptyStatement = parseCode(source.replace('; ;', ';'), language);
    expect(findMatches(withoutEmptyStatement, { pattern }).map(match => match.node.range))
      .toEqual(offsets.slice(0, 2).map(start => [start, start + 1]));
  });

  it(`preserves explicit wrapper selection in ${language}`, () => {
    const kind = language === 'rust' ? 'empty_statement' : language === 'c' ? 'expression_statement' : 'Script';
    expect(patternNode(';', language, node => node.kind === kind).kind).toBe(kind);
  });
}
