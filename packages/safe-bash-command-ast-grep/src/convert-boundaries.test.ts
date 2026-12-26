import { readFileSync } from 'node:fs';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import { run } from './test-support.js';

const { inputs, cases } = JSON.parse(readFileSync(new URL('../fixtures/native-case-boundaries.json', import.meta.url), 'utf8')) as {
  inputs: string[];
  cases: { name: string; toCase: string; separatedBy?: string[]; expected: string[] }[];
};

it.each(cases)('matches native $name boundaries in JSON and updated bytes', async ({ toCase, separatedBy, expected }) => {
  const source = inputs.map(input => `f(${JSON.stringify(input)});\n`).join('');
  const rule = {
    id: 'convert', language: 'TypeScript', rule: { pattern: 'f($X)' },
    transform: {
      TEXT: { substring: { source: '$X', startChar: 1, endChar: -1 } },
      Y: { convert: { source: '$TEXT', toCase, separatedBy } }
    },
    message: 'replace with $Y', fix: 'g("$Y")'
  };
  for (const flags of [['--json=compact'], ['-U']]) {
    const result = await run(['scan', '--inline-rules', JSON.stringify(rule), ...flags, 'input.ts'], { '/input.ts': source });
    try {
      const update = flags.includes('-U');
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe(update ? `Applied ${inputs.length} changes\n` : '');
      if (update) expect(result.stdout).toBe('');
      else expect(JSON.parse(result.stdout)).toMatchObject(expected.map((value, i) => ({
        text: `f(${JSON.stringify(inputs[i])})`,
        replacement: `g(${JSON.stringify(value)})`,
        message: `replace with ${value}`,
        metaVariables: { transformed: { TEXT: inputs[i], Y: value } }
      })));
      const content = update ? expected.map(value => `g(${JSON.stringify(value)});\n`).join('') : source;
      expect(await readFuseFile(result.fs, '/input.ts')).toEqual(new TextEncoder().encode(content));
    } finally {
      await result.fs.destroy();
    }
  }
});
