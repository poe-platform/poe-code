import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash signal listing in the C locale; tests never invoke a native shell.
const listing = " 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 4) SIGILL\t 5) SIGTRAP\n 6) SIGABRT\t 7) SIGBUS\t 8) SIGFPE\t 9) SIGKILL\t10) SIGUSR1\n11) SIGSEGV\t12) SIGUSR2\t13) SIGPIPE\t14) SIGALRM\t15) SIGTERM\n16) SIGSTKFLT\t17) SIGCHLD\t18) SIGCONT\t19) SIGSTOP\t20) SIGTSTP\n21) SIGTTIN\t22) SIGTTOU\t23) SIGURG\t24) SIGXCPU\t25) SIGXFSZ\n26) SIGVTALRM\t27) SIGPROF\t28) SIGWINCH\t29) SIGIO\t30) SIGPWR\n31) SIGSYS\t34) SIGRTMIN\t35) SIGRTMIN+1\t36) SIGRTMIN+2\t37) SIGRTMIN+3\n38) SIGRTMIN+4\t39) SIGRTMIN+5\t40) SIGRTMIN+6\t41) SIGRTMIN+7\t42) SIGRTMIN+8\n43) SIGRTMIN+9\t44) SIGRTMIN+10\t45) SIGRTMIN+11\t46) SIGRTMIN+12\t47) SIGRTMIN+13\n48) SIGRTMIN+14\t49) SIGRTMIN+15\t50) SIGRTMAX-14\t51) SIGRTMAX-13\t52) SIGRTMAX-12\n53) SIGRTMAX-11\t54) SIGRTMAX-10\t55) SIGRTMAX-9\t56) SIGRTMAX-8\t57) SIGRTMAX-7\n58) SIGRTMAX-6\t59) SIGRTMAX-5\t60) SIGRTMAX-4\t61) SIGRTMAX-3\t62) SIGRTMAX-2\n63) SIGRTMAX-1\t64) SIGRTMAX\t\n";
const names = listing.split('\n').flatMap(line => line.split('\t')).filter(Boolean).map(cell => cell.split(') SIG')[1]!);

for (const option of ['-l', '-lp USR1', '-pl invalid', '-l -- invalid'])
  test(`trap ${option} lists all signals without changing handlers across checkpoints`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const source = `trap : USR1; trap ${option}; trap -p`;
    let execution = new DurableExecution(source, { fs, commands });
    const boundaries: string[] = [];
    try {
      for (let step = 0; step < 2000 && execution.executionState !== 'finished'; step++) {
        const event = await execution.step();
        if (event.kind === 'before-signal-list') boundaries.push(event.signal);
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), listing + "trap -- ':' SIGUSR1\n");
      assert.equal(execution.result.stderr.length, 0); assert.deepEqual(boundaries, names);
    } finally { await fs.destroy(); }
  });

test('every advertised signal is accepted and listed by its canonical name', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'trap : ' + names.map(name => 'SIG' + name).join(' ') + '; trap -p';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    await execution.run(); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), names.map(name => `trap -- ':' SIG${name}\n`).join(''));
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('signal listings stream through a bounded pipe without repeating the consumer', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'trap -l | copy';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  try {
    for (let step = 0; step < 8000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), listing);
  } finally { await fs.destroy(); }
});

for (const [source, status, stderr] of [
  ['trap -l -x', 2, 'trap: -x: invalid option\n'],
  ['trap -l >&-', 1, 'trap: write error: bad file descriptor\n'],
  ['set -o pipefail; trap -l | read -n 1 byte', 141, ''],
] as const) test(`signal listing handles output and option failures: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let step = 0; step < 3000 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
    assert.equal(execution.result.stdout.length, 0); assert.equal(new TextDecoder().decode(execution.result.stderr), stderr);
  } finally { await fs.destroy(); }
});

test('signal listing snapshots validate their cursor, owning arguments and work ceiling', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'trap -l';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let checkpoint = '';
    for (let step = 0; step < 100; step++) if ((await execution.step()).kind === 'before-signal-list') { checkpoint = execution.snapshot(); break; }
    assert.ok(checkpoint);
    for (const mutation of ['negative', 'past-end', 'args', 'phase', 'status', 'version']) {
      const state = JSON.parse(checkpoint), frame = state.frames.at(-1);
      if (mutation === 'negative') frame.index = -1;
      if (mutation === 'past-end') frame.index = names.length;
      if (mutation === 'args') frame.args = ['trap', '-p'];
      if (mutation === 'phase') frame.phase = 'finish';
      if (mutation === 'status') frame.status = 2;
      if (mutation === 'version') state.version = 145;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: JSON.parse(checkpoint).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/); assert.equal(restored.result.stdout.length, 0);
  } finally { await fs.destroy(); }
});

for (const signal of ['CHLD', 'URG', 'WINCH'] as const) test(`untrapped ${signal} retains execution after its boundary`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'value=alive; :';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    execution.deliverSignal(signal);
    const event = await execution.step(); assert.equal(event.kind, 'signal');
    if (event.kind === 'signal') assert.equal(event.action, 'ignore');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal(JSON.parse(execution.snapshot()).variables.value, 'alive');
  } finally { await fs.destroy(); }
});

for (const [operand, canonical] of [['RTMIN+0', 'RTMIN'], ['SIGRTMIN+30', 'RTMAX'], ['rtmin+016', 'RTMAX-14']])
  test(`real-time signal spelling ${operand} uses its canonical handler across restore`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = `trap : ${operand}; trap -p`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), `trap -- ':' SIG${canonical}\n`);
    } finally { await fs.destroy(); }
  });

for (const operand of ['RTMIN+31', 'RTMIN+1x', 'RTMIN+-1', 'RTMAX-0', 'RTMAX-15', 'RTMAX-01'])
  test(`invalid real-time signal spelling ${operand} fails`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(`trap : ${operand}`, { fs, commands });
    try {
      await execution.run(); assert.equal(execution.result.exitCode, 1); assert.equal(execution.result.stdout.length, 0);
      assert.equal(new TextDecoder().decode(execution.result.stderr), `trap: ${operand}: invalid signal specification\n`);
    } finally { await fs.destroy(); }
  });

for (const signal of ['ILL', 'CHLD', 'RTMIN', 'RTMAX'] as const)
  test(`advertised host signal ${signal} resumes its handler once`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = `seen=0; trap 'seen=$((seen+1))' ${signal}; : marker; result=$seen`;
    let execution = new DurableExecution(source, { fs, commands }), sent = false;
    try {
      for (let step = 0; step < 250 && execution.executionState !== 'finished'; step++) {
        const event = await execution.step();
        if (!sent && event.kind === 'before-dispatch' && event.args[1] === 'marker') { execution.deliverSignal(signal); sent = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(sent, true);
      assert.equal(JSON.parse(execution.snapshot()).variables.result, '1');
    } finally { await fs.destroy(); }
  });

test('live pause in the signal catalog retains completed output when a handler runs after restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  const source = "seen=0; trap 'seen=$((seen+1))' USR1; trap -l";
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-signal-list' && event.signal === 'RTMIN') { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(new TextDecoder().decode(execution.result.stdout), listing.slice(0, listing.indexOf('34) SIGRTMIN')));
    const checkpoint = execution.snapshot(); controller.abort(); await stopped;
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands });
    restored.deliverSignal('USR1'); await restored.run();
    assert.equal(restored.result.exitCode, 0); assert.equal(new TextDecoder().decode(restored.result.stdout), listing);
    assert.equal(JSON.parse(restored.snapshot()).variables.seen, '1');
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});
