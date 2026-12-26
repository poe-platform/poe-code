import { describe, expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';

// Compact native ast-grep 0.45.3 results, recorded with scan --json=compact
// and a separate scan -U invocation (native JSON mode does not update files).
const cases = [
  {input: 'HTTPServer', toCase: 'pascalCase', expected: 'HTTPServer'},
  {input: 'XML_HTTP', toCase: 'pascalCase', expected: 'XMLHTTP'},
  {input: 'fooBAR', toCase: 'pascalCase', expected: 'FooBAR'},
  {input: 'HTTPServer', toCase: 'camelCase', expected: 'httpServer'},
  {input: 'XML_HTTP', toCase: 'camelCase', expected: 'xmlHTTP'},
  {input: 'fooBAR', toCase: 'camelCase', expected: 'fooBAR'},
  {input: 'foo_bar', toCase: 'camelCase', expected: 'fooBar'},
  {input: 'FOO_BAR', toCase: 'camelCase', separatedBy: ['underscore'], expected: 'fooBAR'},
  {input: 'fooBAR', toCase: 'camelCase', separatedBy: ['underscore'], expected: 'foobar'},
  {input: 'fooBAR', toCase: 'pascalCase', separatedBy: ['underscore'], expected: 'FooBAR'},
  {input: 'FOO_BAR', toCase: 'pascalCase', separatedBy: ['underscore'], expected: 'FOOBAR'},
  {input: 'HTTPServer', toCase: 'pascalCase', separatedBy: ['caseChange'], expected: 'HTTPServer'},
  {input: 'fooBAR', toCase: 'camelCase', separatedBy: ['caseChange'], expected: 'fooBAR'},
  {input: 'XML_HTTP', toCase: 'pascalCase', separatedBy: ['caseChange'], expected: 'XML_HTTP'},
  {input: 'XML_HTTP', toCase: 'snakeCase', expected: 'xml_http'},
  {input: 'XML_HTTP', toCase: 'kebabCase', expected: 'xml-http'},
  {input: 'fooBAR', toCase: 'snakeCase', separatedBy: ['underscore'], expected: 'foobar'},
  {input: 'XML_HTTP', toCase: 'lowerCase', expected: 'xml_http'},
  {input: 'fooBAR', toCase: 'upperCase', expected: 'FOOBAR'},
  {input: 'fooBAR', toCase: 'capitalize', expected: 'FooBAR'}
];

describe.each(['object', 'shorthand'])('%s convert transforms preserve native word casing', syntax => {
  it.each(cases)('$toCase $input with $separatedBy → $expected', async ({input, toCase, separatedBy, expected}) => {
    const rule = {
      id: 'convert', language: 'TypeScript', rule: {pattern: 'f($X)'},
      transform: {
        TEXT: {substring: {source: '$X', startChar: 1, endChar: -1}},
        Y: syntax === 'object'
          ? {convert: {source: '$TEXT', toCase, ...(separatedBy ? {separatedBy} : {})}}
          : `convert($TEXT, toCase=${toCase}${separatedBy ? `, separatedBy=[${separatedBy.join(',')}]` : ''})`
      },
      message: 'Convert $TEXT to $Y', fix: 'g("$Y")'
    };
    const source = `f("${input}");\n`;
    const replacement = `g("${expected}")`;
    for (const flags of [['--json=compact'], ['--json=compact', '-U'], ['-U']]) {
      const result = await run(['scan', '--inline-rules', JSON.stringify(rule), ...flags, 'input.ts'], {'/input.ts': source});
      try {
        expect(result.stderr).toBe(flags.includes('--json=compact') ? '' : 'Applied 1 changes\n');
        expect(result.exitCode).toBe(0);
        if (flags.includes('--json=compact')) {
          expect(JSON.parse(result.stdout)).toMatchObject([{
            text: `f("${input}")`,
            message: `Convert ${input} to ${expected}`,
            replacement,
            metaVariables: {transformed: {TEXT: input, Y: expected}}
          }]);
        }
        expect(await readFuseFile(result.fs, '/input.ts')).toEqual(
          new TextEncoder().encode(flags.includes('-U') ? `${replacement};\n` : source)
        );
      } finally {
        await result.fs.destroy();
      }
    }
  });
});
