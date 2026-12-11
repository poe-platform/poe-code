import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
import { isolatedPackage } from "./isolated-package.mjs";

test('html-to-markdown owns its rendering and limit regression suites and builds unit prerequisites', () => {
  const files = readdirSync(new URL('../packages/safe-bash-command-html-to-markdown/src/', import.meta.url));
  for (const name of ['render', 'limits', 'repair', 'adversarial']) assert.ok(files.includes(`${name}.test.ts`), `Missing owned ${name} suite`);
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('../packages/safe-bash-command-html-to-markdown/package.json', import.meta.url), 'utf8'));
  const configuration = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'));
  const directory = 'safe-bash-command-html-to-markdown';
  const { turbo } = isolatedPackage(root, new Map([[manifest.name, { directory, manifest }]]), directory, configuration);
  assert.deepEqual(turbo.tasks['test:unit'].dependsOn, ['build']);
  assert.deepEqual(turbo.tasks.build.dependsOn, []);
});
