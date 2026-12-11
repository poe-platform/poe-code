import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
test('file owns direct classification and budget regressions with built unit prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-file/src/', import.meta.url));
  for (const name of ['behavior.test.ts', 'stress.test.ts']) assert.ok(files.includes(name), `Missing file regression owner: ${name}`);
  const turbo = json('turbo.json');
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
