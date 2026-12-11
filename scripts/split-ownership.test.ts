import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
test('split owns its behavioral regressions and extraction plan', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-split/src/', import.meta.url));
  for (const name of ['buffer-admission', 'options-compatibility', 'elide']) assert.ok(files.includes(`${name}.test.ts`), `Missing owned ${name} suite`);
  assert.ok(readFileSync(new URL('../docs/plans/safe-bash-command-split.md', import.meta.url), 'utf8').includes('private'));
  assert.deepEqual(json('turbo.json').tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(json('turbo.json').tasks.build.dependsOn, []);
});
