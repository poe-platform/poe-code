import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

// jq 1.8.2 advances empty matches by bytes despite its UTF-8 regex encoding.
// Expectations use codepoints, including separate positions for combining marks.
const inputs = ['', 'a', 'abc', 'é', '界', '🙂', 'e\u0301', 'aé🙂e\u0301\nz', '\0é'];
const cases = [
  { filter: '[match("(?=.)"; "g") | .offset]', expected: (chars: string[]) => chars.flatMap((char, i) => char === '\n' ? [] : [i]) },
  { filter: '[match("(?=.)"; "gm") | .offset]', expected: (chars: string[]) => chars.map((_, i) => i) },
  { filter: '[match(""; "g") | .offset]', expected: (chars: string[]) => Array.from({ length: chars.length + 1 }, (_, i) => i) },
  { filter: 'gsub(""; "|")', expected: (chars: string[]) => '|' + chars.map(char => char + '|').join('') },
  { filter: 'split(""; "")', expected: (chars: string[]) => ['', ...chars, ''] },
  { filter: '[match("$"; "gs") | .offset]', expected: (chars: string[]) => [chars.length] },
  { filter: '[match(""; "gn")]', expected: () => [] },
  { filter: 'gsub(""; "|"; "n")', expected: (chars: string[]) => chars.join('') },
  { filter: 'split(""; "n")', expected: (chars: string[]) => [chars.join('')] },
  { filter: 'split("")', expected: (chars: string[]) => chars },
  { filter: '[match("(?<char>.)"; "gm")]', expected: (chars: string[]) => chars.map((char, i) => ({
    offset: i, length: 1, string: char,
    captures: [{ offset: i, length: 1, string: char, name: 'char' }],
  })) },
  { filter: '[match("(?<empty>)"; "g")]', expected: (chars: string[]) => Array.from({ length: chars.length + 1 }, (_, i) => ({
    offset: i, length: 0, string: '',
    captures: [{ offset: i, string: '', length: 0, name: 'empty' }],
  })) },
  { filter: '[match(".|$"; "gm") | [.offset, .length]]', expected: (chars: string[]) => [...chars.map((_, i) => [i, 1]), [chars.length, 0]] },
];

for (const fragmented of [false, true]) {
  for (const { filter, expected } of cases) {
    test(`jq ${filter} uses codepoint boundaries with ${fragmented ? 'one-byte' : 'whole'} file reads`, async () => {
      const memory = createMemoryFuseFileSystem();
      const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
        if (fragmented) args[3] = Math.min(args[3], 1);
        return memory.read(...args);
      } };
      try {
        for (const input of inputs) {
          const source = new TextEncoder().encode(JSON.stringify(input) + '\n');
          await writeFuseFile(memory, '/input.json', source);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await createJqCommand().execute({ command: 'jq', args: ['-c', filter, '/input.json'],
            fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() },
            { exitCode: 0, stdout: JSON.stringify(expected([...input])) + '\n', stderr: '' }, JSON.stringify(input));
          assert.deepEqual(await readFuseFile(memory, '/input.json'), source);
        }
      } finally { await memory.destroy(); }
    });
  }
}
