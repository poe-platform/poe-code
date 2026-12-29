import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { CommandRegistry, toByteSource } from 'safe-bash-contracts';
import * as printf from './index.js';

test('shell hosts recognize factory and plugin formatters after registry registration', () => {
  const commands = new CommandRegistry([printf.createPrintfCommand()]);
  assert.deepEqual(printf.printfCommandLimits.get(commands.get('printf')!.execute), { maxWidth: Infinity, maxPrecision: Infinity });
  const custom = { name: 'printf', execute: () => ({ exitCode: 0 }) };
  commands.register(custom, { replace: true });
  assert.equal(printf.printfCommandLimits.get(commands.get('printf')!.execute), undefined);
  printf.printfCommands({ replace: true, limits: { maxWidth: 8 } }).setup({ commands, use() {}, registerFileSystem() {} });
  assert.deepEqual(printf.printfCommandLimits.get(commands.get('printf')!.execute), { maxWidth: 8, maxPrecision: Infinity });
  assert.deepEqual(printf.printfCommandLimits.get(printf.printfCommand.execute), { maxWidth: Infinity, maxPrecision: Infinity });
});

test('formatter ownership exposes immutable limits matching the executing command', async () => {
  const requested = { maxWidth: 3, maxPrecision: 2 };
  const command = printf.createPrintfCommand({ limits: requested });
  const limits = printf.printfCommandLimits.get(command.execute)!;
  requested.maxWidth = 9;
  assert.deepEqual(limits, { maxWidth: 3, maxPrecision: 2 });
  assert.throws(() => Object.assign(limits, { maxWidth: 9 }), TypeError);
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await command.execute({ command: 'printf', args: ['%4s', 'x'], cwd: '/', env: {}, fs,
      stdin: toByteSource(new Uint8Array()), stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }, signal: new AbortController().signal });
    assert.equal(result.exitCode, 1); assert.equal(Buffer.concat(stdout).length, 0);
    assert.equal(Buffer.concat(stderr).toString(), 'printf: format width or precision is too large\n');
  } finally { await fs.destroy(); }
});
