import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProcessSignalChannel } from 'safe-bash-contracts/process';
import { createEnvCommand } from '../../src/commands/env/index.js';
import { setup } from './helpers.js';

test('published env inherits and resets signal handling through nested shell invocations', async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  commands.register(createEnvCommand());
  const result = await shell.exec('env --ignore-signal=PIPE --block-signal=TERM env --default-signal=PIPE --list-signal-handling status 7');
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'TERM       (15): BLOCK\n');
  const ordinary = await shell.exec('env --list-signal-handling status 3');
  assert.equal(ordinary.exitCode, 3);
  assert.equal(ordinary.stderr, '');
});

test('published env forwards its signal policy to a registered child command', async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  const source = createProcessSignalChannel();
  const received: number[] = [];
  commands.register(createEnvCommand());
  commands.register({ name: 'signal-probe', async execute(child) {
    const stop = child.processSignals!.subscribe(async event => { received.push(event.number); return { sequence: event.sequence }; });
    try {
      await source.send({ name: 'TERM', number: 15, target: 'process-group' });
      await source.send({ name: 'INT', number: 2, target: 'process-group' });
      return { exitCode: 0 };
    } finally { await stop(); }
  } });
  const result = await shell.exec('env --ignore-signal=TERM signal-probe', { processSignals: source });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, [2]);
});
