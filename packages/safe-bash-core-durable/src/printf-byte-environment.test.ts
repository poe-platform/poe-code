import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const name of ['LC_ALL', 'LC_CTYPE', 'LC_NUMERIC', 'LC_TIME', 'LANG', 'TZ']) for (const binding of ['variable', 'prefix', 'nameref']) for (const restore of [false, true]) test(`printf retains raw locale values: ${name}, ${binding}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { ...createPrintfCommand(), name: 'reference' }]);
  const results: { stdout: number[]; stderr: number[]; status: number }[] = [];
  try {
    for (const command of ['reference', 'printf']) {
      const setup = binding === 'prefix' ? `${name}=$'\\377' ` : binding === 'nameref' ? `raw=$'\\377'; declare -n ${name}=raw; export ${name}; ` : `${name}=$'\\377'; export ${name}; `;
      const source = `LC_ALL=C.UTF-8; TZ=UTC; ${setup}${command} '%s:%q:%g${name === 'TZ' ? '' : ':%(%Y)T'}\\n' plain 'é' 1.5 ${name === 'TZ' ? '' : '0'}`;
      let execution = new DurableExecution(source, { fs, commands }); let captured = false;
      for (let steps = 0; steps < 600 && execution.executionState !== 'finished'; steps++) {
        await execution.step();
        const state = JSON.parse(execution.snapshot()) as { frames: { kind: string; env?: Record<string, unknown> }[] };
        const frame = state.frames.find(frame => frame.kind === 'printf');
        if (frame) { assert.deepEqual(frame.env?.[name], [255]); captured = true; }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished');
      if (command === 'printf') assert.equal(captured, true);
      results.push({ stdout: [...execution.result.stdout], stderr: [...execution.result.stderr], status: execution.result.exitCode });
    }
    assert.deepEqual(results[1], results[0]); assert.equal(results[1]!.status, 0); assert.deepEqual(results[1]!.stderr, []);
    assert.deepEqual(results[1]!.stdout, [...new TextEncoder().encode(name === 'TZ' ? 'plain:é:1.5\n' : 'plain:é:1.5:1970\n')]);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`unsupported raw time zone reports a shell diagnostic: restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `TZ=$'\\377' printf 'before:%(%Y)T' 0`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 200 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'before:');
    assert.match(new TextDecoder().decode(execution.result.stderr), /^printf: unsupported virtual TZ:/);
  } finally { await fs.destroy(); }
});

for (const capacity of ['direct', 1, 3]) for (const rawSource of [false, true]) test(`printf keeps captured locale through a signal: capacity=${capacity}, rawSource=${rawSource}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const locale = rawSource ? "'@BYTE@'" : "$'\\377'";
  const body = `LC_ALL=${locale}; trap 'LC_ALL=C; record signal' USR1; printf 'before:%q%n:after:%q\\n' 'é' count 'é'; record after "$count"`;
  const text = capacity === 'direct' ? body : `{ ${body}; } | while IFS= read -r line; do record line "$line"; done`;
  const source = rawSource ? Uint8Array.from(text.split('@BYTE@').flatMap((part, index) => [...(index ? [255] : []), ...new TextEncoder().encode(part)])) : text;
  let delivered = false;
  try {
    let execution = new DurableExecution(source, { fs, commands, ...(typeof capacity === 'number' ? { limits: { maxPipelineBytes: capacity } } : {}) });
    for (let steps = 0; steps < 1500 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-printf-assignment' && event.name === 'count') { execution.deliverSignal('USR1', event.task ?? '0'); delivered = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(delivered, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows.filter(row => row[0] !== 'line'), [['signal'], ['after', '9']]);
    if (capacity === 'direct') assert.equal(new TextDecoder().decode(execution.result.stdout), 'before:é:after:é\n');
    else { assert.deepEqual(rows.filter(row => row[0] === 'line'), [['line', 'before:é:after:é']]); assert.equal(execution.result.stdout.length, 0); }
    assert.equal(execution.result.stderr.length, 0); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const value of [[65], [256], [], { value: 'forged' }]) test(`printf rejects malformed captured locale values: ${JSON.stringify(value)}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `LC_ALL=$'\\377'; printf '%q' 'é'`;
  try {
    const execution = new DurableExecution(source, { fs, commands }); let reached = false;
    for (let steps = 0; steps < 100; steps++) if ((await execution.step()).kind === 'before-printf-format') { reached = true; break; }
    assert.equal(reached, true);
    const state = JSON.parse(execution.snapshot()) as { frames: { kind: string; env: Record<string, unknown> }[] };
    state.frames.find(frame => frame.kind === 'printf')!.env.LC_ALL = value;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    assert.equal(execution.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});
