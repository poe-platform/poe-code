import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
test('install owns its argument regressions and builds canonical prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-install/src/', import.meta.url));
  assert.ok(files.includes('grammar.test.ts'));
  const turbo = json('turbo.json');
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
