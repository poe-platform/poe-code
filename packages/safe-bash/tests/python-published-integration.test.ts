import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Safe Bash exposes the portable Python package through a thin adapter', () => {
  const root = new URL('../', import.meta.url);
  const parent = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.ok(parent.devDependencies['safe-bash-command-python']);
  assert.equal(parent.poeCode.integration.privateWorkspaces['safe-bash-command-python'].portable, true);
  assert.equal(readFileSync(new URL('src/commands/python/index.ts', root), 'utf8').trim(), 'export * from "safe-bash-command-python";');
});
