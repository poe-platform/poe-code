import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
const json = (path: string) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
test('hexdump owns direct regressions and declares unit build prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-hexdump/src/', import.meta.url));
  for (const name of ['native.test.ts', 'fresh.test.ts', 'path.test.ts', 'lifecycle.test.ts', 'acquisition-close.test.ts']) assert.ok(files.includes(name), `Missing hexdump ownership: ${name}`);
  const turbo = json('turbo.json');
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
