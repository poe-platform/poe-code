import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";

test('html-to-markdown owns its rendering and limit regression suites and builds unit prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-html-to-markdown/src/', import.meta.url));
  for (const name of ['render', 'limits', 'repair', 'adversarial']) assert.ok(files.includes(`${name}.test.ts`), `Missing owned ${name} suite`);
  const turbo = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'));
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
