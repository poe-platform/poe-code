import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, createMemoryFuseFileSystem } from '../../src/index.js';
import { csvcutCommands } from '../../src/commands/csvcut/index.js';

test('bundled csvcut accepts verbose abbreviations and reports argparse errors', async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvcutCommands());
  t.after(() => shell.dispose());
  for (const command of ['csvcut --verb --col=2', 'csvcut -vc2']) {
    const result = await shell.exec(command, { stdin: 'a,b\nx,y\n' });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, 'b\ny\n');
    assert.equal(result.stderr, '');
  }
  const ambiguous = await shell.exec('csvcut --ver');
  assert.equal(ambiguous.exitCode, 2);
  assert.equal(ambiguous.stdout, '');
  assert.ok(ambiguous.stderr.startsWith('usage: csvcut '));
  assert.ok(ambiguous.stderr.endsWith('csvcut: error: ambiguous option: --ver could match --verbose, --version\n'));
  const version = await shell.exec('csvcut --vers -c');
  assert.equal(version.exitCode, 0);
  assert.equal(version.stdout, 'csvcut 2.2.0\n');
  assert.equal(version.stderr, '');
  const missing = await shell.exec('csvcut -cabsent', { stdin: 'name\nAda\n' });
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, "ColumnIdentifierError: Column 'absent' is invalid. It is neither an integer nor a column name. Column names are: 'name'\n");
});
