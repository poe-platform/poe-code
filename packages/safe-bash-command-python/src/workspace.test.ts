import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('Python package declares published dependencies and explicit host-only exports', () => {
  const command = json('packages/safe-bash-command-python/package.json');
  assert.equal(command.name, 'safe-bash-command-python');
  assert.equal(command.private, true);
  assert.ok(command.devDependencies['safe-bash-contracts'].startsWith('npm:@poe-platform/safe-bash-contracts@'));
  assert.equal(command.devDependencies['@poe-platform/safe-bash'], undefined);
  for (const route of ['./node', './docker', './llm-assets-node']) {
    for (const profile of ['workerd', 'worker', 'browser']) assert.equal(command.exports[route][profile], null);
  }
  assert.ok(readFileSync(new URL('packages/safe-bash-command-python/src/executor.ts', root), 'utf8').includes('createPythonExecutorCommands'));
});
