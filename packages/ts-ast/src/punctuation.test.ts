import { expect, it } from 'vitest';
import { findMatches, parseCode, type Strictness } from './index.js';

// Match selections recorded with ast-grep 0.45.3.
for (const language of ['js', 'ts']) {
  it.each(['smart', 'template', 'cst'] as const)(`requires pattern punctuation in ${language} %s matches`, strictness => {
    const calls = findMatches(parseCode('f(x); f(y,);', language), {
      pattern: { context: 'f($X,)', strictness }
    });
    expect(calls.map(match => match.node.text)).toEqual(['f(y,)']);
    expect(calls[0]!.captures.X!.text).toBe('y');
    expect(findMatches(parseCode('const a = 1;\nconst b = 2\n', language), {
      pattern: { context: 'const $X = $Y;', strictness }
    }).map(match => match.node.text)).toEqual(['const a = 1;']);
  });

  it.each<[Strictness, string[]]>([
    ['smart', ['const a = 1;', 'const b = 2']],
    ['template', ['const b = 2']],
    ['cst', ['const b = 2']]
  ])(`handles omitted semicolons in ${language} %s matches`, (strictness, expected) => {
    expect(findMatches(parseCode('const a = 1;\nconst b = 2\n', language), {
      pattern: { context: 'const $X = $Y', strictness }
    }).map(match => match.node.text)).toEqual(expected);
  });
}

it.each(['smart', 'template'] as const)('preserves variadic captures and array elisions in %s matches', strictness => {
  const matches = findMatches(parseCode('f(stop); f(a,stop,b);'), {
    pattern: { context: 'f($$$A,stop,$$$B)', strictness }
  });
  expect(matches.map(match => [match.captures.A!.text, match.captures.B!.text])).toEqual([['', ''], ['a', 'b']]);
  expect(findMatches(parseCode('[a,,b]; [a,b];'), {
    pattern: { context: '[a,b]', strictness }
  }).map(match => match.node.text)).toEqual(['[a,b]']);
  expect(findMatches(parseCode('[a,b]; [,,a,b];'), {
    pattern: { context: '[,,$$$A]', strictness }
  }).map(match => match.node.text)).toEqual(['[,,a,b]']);
  const trailing = findMatches(parseCode('f(x); f(x,y,);'), {
    pattern: { context: 'f($$$ARGS,)', strictness }
  });
  expect(trailing.map(match => match.node.text)).toEqual(['f(x,y,)']);
  expect(trailing[0]!.captures.ARGS!.nodes.map(node => node.text)).toEqual(['x', 'y']);
  expect(trailing[0]!.captures.ARGS!.text).toBe('x,y');
});

it.each(['smart', 'template', 'cst'] as const)('handles omitted trailing commas in %s matches', strictness => {
  expect(findMatches(parseCode('f(x); f(y,);'), {
    pattern: { context: 'f($X)', strictness }
  }).map(match => match.node.text)).toEqual(strictness === 'smart' ? ['f(x)', 'f(y,)'] : ['f(x)']);
});
