import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd expands components before separators in output and execution', async () => {
  const fs = await fixture({ 'sub/a.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  shell.use({ name: 'fd-template-probe', setup({ commands }) {
    commands.register({ name: 'inspect', async execute(context) {
      await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n'));
      return { exitCode: 0 };
    } });
  } });
  try {
    for (const command of [
      "fd -I --path-separator :: --format 'literal/{/}|{//}/{.}' '' sub",
      "fd -I --path-separator :: '' sub -x inspect 'literal/{/}|{//}/{.}'",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, 'literal/a.txt|sub/sub::a\n', command);
    }
  } finally { await shell.dispose(); }
});

test('bundled fd removes the current-directory prefix only for no-extension placeholders', async () => {
  const fs = await fixture({ 'a.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  shell.use({ name: 'fd-no-extension-probe', setup({ commands }) {
    commands.register({ name: 'inspect', async execute(context) {
      await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n'));
      return { exitCode: 0 };
    } });
  } });
  try {
    for (const [script, expected] of [
      ['fd -I -x inspect {.}', 'a\n'],
      ['fd -I -X inspect {.}', 'a\n'],
      ['fd -I -x inspect {}', './a.txt\n'],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, expected, script);
    }
  } finally { await shell.dispose(); }
});
