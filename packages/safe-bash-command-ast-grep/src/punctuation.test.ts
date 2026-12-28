import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import { run } from './test-support.js';

// Actual update results recorded with ast-grep 0.45.3, without JSON output.
for (const [extension, language] of [['ts', 'TypeScript'], ['js', 'JavaScript']]) {
  for (const mode of ['run', 'scan']) {
    for (const strictness of ['smart', 'template', 'cst']) {
      it.each([
        ['f($X,)', 'g($X)', 'call_expression', 'f(x);\nf(y,);\n', 'f(x);\ng(y);\n', 1],
        ['const $X = $Y;', 'let $X = $Y;', 'lexical_declaration', 'const a = 1;\nconst b = 2\n', 'let a = 1;\nconst b = 2\n', 1],
        ['const $X = $Y', 'let $X = $Y;', 'lexical_declaration', 'const a = 1;\nconst b = 2\n',
          strictness === 'smart' ? 'let a = 1;\nlet b = 2;\n' : 'const a = 1;\nlet b = 2;\n', strictness === 'smart' ? 2 : 1]
      ])(`${language} ${mode} ${strictness} selectively updates %s`, async (pattern, fix, kind, source, expected, count) => {
        const file = `a.${extension}`;
        const rule = `id: punctuation\nlanguage: ${language}\nrule:\n  all:\n    - kind: ${kind}\n    - pattern:\n        context: '${pattern}'\n        strictness: ${strictness}\nfix: '${fix}'\nseverity: warning\n`;
        const args = mode === 'run'
          ? ['run', '-p', pattern, '--strictness', strictness, '-r', fix, '-U', file]
          : ['scan', '-r', 'rule.yml', '-U', file];
        const result = await run(args, { [`/${file}`]: source, '/rule.yml': rule }, '', {}, { command: 'sg' });
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe(`Applied ${count} changes\n`);
        expect(new TextDecoder().decode(await readFuseFile(result.fs, `/${file}`))).toBe(expected);
      });
    }
  }
}
