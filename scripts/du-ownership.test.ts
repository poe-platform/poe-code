import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
test('du owns regression coverage and declares unit build prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-du/src/', import.meta.url));
  assert.ok(files.includes('accounting.test.ts'));
  const turbo = json('turbo.json');
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
