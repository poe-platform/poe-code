import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from 'safe-bash-command-python';
import { createNodePythonWorker } from 'safe-bash-command-python/node';
import { msoffcryptoTool } from '../dist/index.js';

// Native msoffcrypto-tool 6.1.0 independently verified the plaintext SHA-256.
// All execution and output below use the real command and its virtual filesystem.
test('Python command decrypts, edits and encrypts Agile XLSX with offline wheels', { timeout: 30000 }, async () => {
  const fixture = JSON.parse(await readFile(new URL('fixtures/agile-xlsx.json', import.meta.url), 'utf8'));
  const source = await readFile(new URL('fixtures/office-encryption.py', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/source.xlsx', Buffer.from(fixture.encryptedBase64, 'base64'));
    const values = createCommandArguments(['-c', source, fixture.password, fixture.plainSha256]);
    const stdout = [], stderr = [];
    const command = createPythonCommands({ libraries: [msoffcryptoTool],
      createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL: import.meta.resolve('pyodide') }) })[0];
    const result = await command.execute({ command: 'python', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(30000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), 'Agile encryption and negative cases passed\n');
    assert.deepEqual([...await readFuseFile(fs, '/encrypted.xlsx')].slice(0, 8), [208, 207, 17, 224, 161, 177, 26, 225]);
  } finally { await fs.destroy(); }
});
