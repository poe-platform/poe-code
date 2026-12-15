import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';

it.each([
  ['python', 'example.py', 'print(value)', 'print($X)', 'value'],
  ['rust', 'example.rs', 'fn main() { print(value); }', 'print($X)', 'value'],
  ['go', 'example.go', 'package main\nfunc main() { print(value) }', 'print($X)', 'value'],
  ['java', 'Example.java', 'class Example { void main() { print(value); } }', 'print($X)', 'value'],
  ['c', 'example.c', 'void main() { print(value); }', 'print($X)', 'value'],
  ['cpp', 'example.cpp', 'void main() { print(value); }', 'print($X)', 'value'],
  ['bash', 'example.sh', 'echo value', 'echo $X', 'value'],
  ['ruby', 'example.rb', 'print(value)', 'print($X)', 'value'],
  ['csharp', 'example.cs', 'class C { void F() { print(value); } }', 'print($X)', 'value'],
  ['dart', 'example.dart', 'void main() { print(value); }', 'print($X)', 'value'],
  ['elixir', 'example.ex', 'print(value)', 'print($X)', 'value'],
  ['haskell', 'example.hs', 'main = print value', 'print $X', 'value'],
  ['hcl', 'example.tf', 'value = 1', 'value = $X', '1'],
  ['kotlin', 'example.kt', 'fun main() { print(value) }', 'print($X)', 'value'],
  ['lua', 'example.lua', 'print(value)', 'print($X)', 'value'],
  ['markdown', 'example.md', '# Heading\n', '# $X', 'Heading'],
  ['nix', 'example.nix', '{ value = 1; }', '{ value = $X; }', '1'],
  ['php', 'example.php', '<?php echo(value);', 'echo($X);', 'value'],
  ['scala', 'example.scala', 'object Main { print(value) }', 'print($X)', 'value'],
  ['solidity', 'example.sol', 'contract C { function f() public { print(value); } }', 'print($X)', 'value'],
  ['swift', 'example.swift', 'print(value)', 'print($X)', 'value'],
  ['typescript', 'example.ts', 'print(value);', 'print($X)', 'value']
])('searches and rewrites %s with lossless spans', (language, filename, source, pattern, capture) => {
  const tree = parseCode(source, filename);
  expect(tree.language).toBe(language);
  expect(tree.errors).toEqual([]);
  expect([...tree.walk()].filter(n => !n.children.length).map(n => n.text).join('')).toBe(source);
  const matches = findMatches(tree, pattern);
  expect(matches).toHaveLength(1);
  expect(matches[0]!.captures.X!.text).toBe(capture);
  expect(rewriteCode(tree, pattern, 'changed($X)')).toBe(source.replace(matches[0]!.node.text, `changed(${capture})`));
  expect(findMatches(tree, { kind: 'missing' })).toEqual([]);
});

it('keeps Python strings and comments literal and reports UTF-8 capture spans', () => {
  const source = '# print(no) 😀\r\nprint("é")\r\n"print(no)"\r\n';
  const tree = parseCode(source, 'python');
  const matches = findMatches(tree, 'print($X)');
  expect(matches).toHaveLength(1);
  expect(matches[0]!.captures.X!.text).toBe('"é"');
  expect(matches[0]!.node.start).toEqual({ line: 1, column: 0 });
  expect(matches[0]!.node.end).toEqual({ line: 1, column: 11 });
  expect(rewriteCode(tree, 'print($X)', 'log($X)')).toBe(source.replace('print("é")', 'log("é")'));
  expect(findMatches(parseCode('print("$X")\nprint("other")', 'python'), 'print("$X")')).toHaveLength(1);
});

it('supports repeated and variadic Python captures and native kind rules', () => {
  const tree = parseCode('f(a, a)\nf(a, b)\nf()\n', 'python');
  expect(findMatches(tree, 'f($X, $X)')).toHaveLength(1);
  expect(findMatches(tree, 'f($$$ARGS)').map(m => m.captures.ARGS!.text)).toEqual(['a, a', 'a, b', '']);
  expect(findMatches(tree, { kind: 'call' })).toHaveLength(3);
  expect(() => findMatches(tree, 'f(')).toThrow('Invalid python pattern');
});

it('finds HCL attributes and Markdown headings among neighboring constructs', () => {
  expect(findMatches(parseCode('other = 2\nvalue = 1\nlast = 3\n', 'hcl'), 'value = $X')
    .map(m => m.captures.X!.text)).toEqual(['1']);
  expect(findMatches(parseCode('# Heading\n\nParagraph\n\n# Another\n', 'markdown'), '# Heading')
    .map(m => m.node.text.trim())).toEqual(['# Heading']);
});
