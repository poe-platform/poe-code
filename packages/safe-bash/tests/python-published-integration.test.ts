import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Shell } from '../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { pythonCommands } from '../src/commands/python/index.js';

test('Safe Bash exposes the portable Python package through a thin adapter', () => {
  const root = new URL('../', import.meta.url);
  const parent = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.ok(parent.devDependencies['safe-bash-command-python']);
  assert.equal(parent.poeCode.integration.privateWorkspaces['safe-bash-command-python'].portable, true);
  assert.equal(readFileSync(new URL('src/commands/python/index.ts', root), 'utf8').trim(), 'export * from "safe-bash-command-python";');
});

test('published Python runs asyncio through the Safe Bash plugin', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  shell.use(pythonCommands());
  const result = await shell.exec(`python3 -c 'import asyncio
async def main():
 return await asyncio.sleep(0.001, result=42)
print(asyncio.run(main()))'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n');
  assert.equal(result.stderr, '');
});
