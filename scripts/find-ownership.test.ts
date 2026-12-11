import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "vitest";
test('find owns direct option regressions while Shell retains integration coverage', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-find/src/', import.meta.url));
  for (const name of ['options.test.ts', 'expression.test.ts', 'expression.ts', 'invocation.ts', 'find-format.ts', 'find.ts']) {
    assert.ok(files.includes(name), `Missing find ownership: ${name}`);
  }

});
