import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, renameFusePath, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test('errexit restores root redirects and call locals before EXIT while retaining function compound redirects', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':'))); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string, string][] = [
    ['fail >/out', 'root:7:arg', ''],
    ['{ fail; } >/out', 'root:7:arg', ''],
    ['(fail) >/out', 'root:7:arg', ''],
    ['f(){ local x=inside; fail; }; f inner >/out', 'root:7:arg', ''],
    ['f(){ local x=inside; fail; } >/out; f inner', '', 'root:7:inner'],
    ['f(){ local x=inside; fail; } >/out; f inner >/other', 'root:7:arg', ''],
    ['f(){ local x=inside; { fail; } >/out; }; f inner', '', 'root:7:inner'],
    ['f(){ local x=inside; eval "fail" >/out; }; f inner', 'root:7:inner', ''],
    ['{ fail >/other; } >/out', 'root:7:arg', ''],
    ['((0)) >/out', 'root:1:arg', ''],
    ['f(){ local x=inside; ((0)); }; f inner >/out', '', 'root:1:inner'],
    ['f(){ local x=inside; fail | fail; }; f inner >/out', '', 'root:7:inner'],
  ];
  try {
    for (const [body, stdout, file] of fixtures) {
      await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
      const source = 'set -- arg; x=root; set -e; trap \'record "$x" "$?" "$@"\' EXIT; ' + body;
      let execution = new DurableExecution(source, { commands, fs });
      let traps = 0;
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        if (event.kind === 'trap-enter') traps++;
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(traps, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), stdout, body);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), file, body);
      assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test('a live pause after errexit unwinding retains compound files for EXIT and validates cleanup ownership', async () => {
  const fs = createMemoryFuseFileSystem();
  let failures = 0, handlers = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 7 }; } },
    { name: 'record', execute: async context => { handlers++; await context.stdout.write(new TextEncoder().encode(context.args.join(':'))); return { exitCode: 0 }; } },
  ]);
  const source = 'x=root; set -e; trap \'record "$x" "$?" "$@"; exit 9\' EXIT; f(){ local x=inside; fail; } &>/out; f arg';
  const controller = new AbortController(), reached = Promise.withResolvers<void>();
  try {
    const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 10 } });
    const running = execution.run({ onBoundary: event => { if (event.kind === 'trap-enter') { reached.resolve(); return 'pause'; } } });
    const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.equal(failures, 1); assert.equal(handlers, 0); assert.equal(execution.files.size, 1);
    for (const mutation of ['missing', 'phase', 'resource', 'duplicate', 'fds', 'saved', 'positional', 'early']) {
      const saved = JSON.parse(checkpoint) as Snapshot;
      const unwind = saved.frames.find(frame => frame.kind === 'unwind')!;
      assert.equal(unwind.kind, 'unwind'); const cleanup = unwind.cleanup!;
      if (mutation === 'missing') delete unwind.cleanup;
      else if (mutation === 'phase') Object.assign(cleanup, { phase: 'invalid' });
      else if (mutation === 'resource') saved.retained[0] = 'stdout';
      else if (mutation === 'duplicate') saved.retained.push(saved.retained[0]!);
      else if (mutation === 'fds') cleanup.fds['1'] = 'missing';
      else if (mutation === 'saved') cleanup.saved['1'] = 'missing';
      else if (mutation === 'positional') Object.assign(cleanup, { positional: [1] });
      else cleanup.phase = 'unwind';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    await renameFusePath(fs, '/out', '/moved'); await writeFuseFile(fs, '/out', new TextEncoder().encode('replacement'));
    let restored = DurableExecution.restore(source, checkpoint, { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxCommands: 1000 } });
    controller.abort(); await stopped;
    for (let count = 0; count < 80; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, 9);
    assert.equal(failures, 1); assert.equal(handlers, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'root:7:arg');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'replacement');
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).limits.maxCommands, 10);
    assert.equal(restored.files.size, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test("errexit respects conditional and compound status rules across every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'ok', execute: () => ({ exitCode: 0 }) },
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, number, string[]][] = [
    ['fail; record after', 7, []],
    ['fail && :; record after', 0, ['after']],
    ['ok && fail; record after', 7, []],
    ['fail || fail; record after', 7, []],
    ['! ok; record after', 0, ['after']],
    ['if fail; then record wrong; fi; record after', 0, ['after']],
    ['while fail; do record wrong; done; record after', 0, ['after']],
    ['until ok; do record wrong; done; record after', 0, ['after']],
    ['{ fail && :; }; record after', 0, ['after']],
    ['if ok; then fail && :; fi; record after', 0, ['after']],
    ['for x in a; do fail && :; done; record after', 0, ['after']],
    ['case a in a) fail && :;; esac; record after', 0, ['after']],
    ['for x in a; do fail; record wrong; done; record after', 7, []],
    ['f() { fail && :; }; f; record after', 7, []],
    ['eval "fail && :"; record after', 7, []],
    ['(fail && :); record after', 7, []],
    ['f() { return 3; }; f; record after', 3, []],
  ];
  try {
    for (const [body, status, expected] of fixtures) {
      calls.length = 0;
      const source = 'set -e; ' + body;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 140; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(calls, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("function and eval failures inherit ignored contexts even when they enable errexit", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, number, string[]][] = [
    [`set -e; f() { fail; record inside; }; if f; then record chosen; fi; record after`, 0, ['inside', 'chosen', 'after']],
    [`f() { set -e; fail; record inside; }; f && record chosen; fail; record after`, 1, ['inside', 'chosen']],
    [`set -e; ! { fail; record inside; }; record after`, 0, ['inside', 'after']],
    [`set -e; if eval 'fail; record inside'; then record chosen; fi`, 0, ['inside', 'chosen']],
    [`set -e; if (fail; record inside); then record chosen; fi; record after`, 0, ['inside', 'chosen', 'after']],
  ];
  try {
    for (const [source, status, expected] of fixtures) {
      calls.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 170; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(calls, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("substitution resets errexit while subshells and pipeline stages inherit it", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, number, string[]][] = [
    ['x=$(fail; emit inside); record "$x"', 0, ['inside']],
    ['x=$(fail); record after', 1, []],
    ['x=$(set -e; fail; emit wrong); record after', 1, []],
    ['(fail; record wrong); record after', 1, []],
    ['fail | :; record after', 0, ['after']],
    [': | fail; record after', 1, []],
    ['{ fail; record wrong; } | :; record after', 0, ['after']],
    ['f() { fail; record wrong; }; f | :; record after', 0, ['after']],
    ['if { fail; record producer; } | :; then record chosen; fi', 0, ['producer', 'chosen']],
    ['(set +e; fail; record child); fail; record wrong', 1, ['child']],
  ];
  try {
    for (const [body, status, expected] of fixtures) {
      calls.length = 0;
      const source = 'set -e; ' + body;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(calls, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("errexit runs EXIT once after restoring caller state and retains handler exit decisions", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args.join(':'))); return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap 'record "$x" "$?"; exit 9' EXIT; f() { local x=inside; fail; record wrong; }; f >/out; record wrong`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 9);
    assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), '');
    assert.equal(new TextDecoder().decode(execution.result.stdout), ':7');
    assert.equal(execution.files.size, 0);
    const handlerSource = `set -e; trap 'fail; record wrong' EXIT; exit 3`;
    let handler = new DurableExecution(handlerSource, { commands, fs });
    for (let count = 0; count < 90; count++) {
      const event = await handler.step();
      handler = DurableExecution.restore(handlerSource, handler.snapshot(), { invocations: handler.invocations, commands, fs, fileOpenings: handler.fileOpenings, predicateChecks: handler.predicateChecks, directoryChecks: handler.directoryChecks, descriptorResolutions: handler.descriptorResolutions, globStats: handler.globStats, directoryOpenings: handler.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(handler.executionState, 'finished');
    assert.equal(handler.result.exitCode, 7);
    assert.equal(effects, 1);
    const recoveredSource = `set -e; trap 'exit 0' EXIT; fail`;
    let recovered = new DurableExecution(recoveredSource, { commands, fs });
    for (let count = 0; count < 70; count++) {
      const event = await recovered.step();
      recovered = DurableExecution.restore(recoveredSource, recovered.snapshot(), { invocations: recovered.invocations, commands, fs, fileOpenings: recovered.fileOpenings, predicateChecks: recovered.predicateChecks, directoryChecks: recovered.directoryChecks, descriptorResolutions: recovered.descriptorResolutions, globStats: recovered.globStats, directoryOpenings: recovered.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(recovered.executionState, 'finished');
    assert.equal(recovered.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test("source and redirection failures use errexit without replaying completed input", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  await writeFuseFile(fs, '/body', new TextEncoder().encode('fail && :'));
  try {
    for (const source of ['set -e; source /body; record wrong', 'set -e; : </missing; record wrong', 'set -e; { record wrong; } </missing; record wrong', 'set -e; IFS=:; x=a:b; : >$x; record wrong']) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 90; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, 1, source);
      assert.equal(execution.files.size, 0);
    }
    assert.deepEqual(calls, []);
  } finally { await fs.destroy(); }
});

test("set errexit option forms preserve positional arguments and can disable the option", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -- old; set -e; record "$@"; set +e; fail; record survived; set -o errexit -- new ''; record "$@"; set +o errexit; fail; record "$@"; set -ee +e; fail; record final`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, [['old'], ['survived'], ['new', ''], ['new', ''], ['final']]);
  } finally { await fs.destroy(); }
});

test("a live pause after failure retains its exit decision across signals and tighter budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  let failures = 0;
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => { failures++; return { exitCode: 3 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `set -e; trap 'set +e; effect' USR1; trap effect EXIT; fail; effect`;
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxCommands: 5 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === 'after-command' && event.exitCode === 3) { reached.resolve(); return 'pause'; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot();
    assert.equal(failures, 1);
    assert.equal(effects, 0);
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, snapshot, { commands, fs, limits: { maxCommands: 100 } });
    restored.deliverSignal('USR1');
    for (let count = 0; count < 65; count++) {
      const event = await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(restored.executionState, 'finished');
    assert.equal(restored.result.exitCode, 3);
    assert.equal(effects, 1);
    assert.equal(failures, 1);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).commands, 5);
  } finally { controller.abort(); await fs.destroy(); }
});

test("signal handlers reset interrupted condition suppression but retain their own conditions", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  try {
    for (const handler of ['fail; record wrong', 'fail && :; record handled']) {
      calls.length = 0;
      const source = `set -e; trap '${handler}' USR1; if record condition; then record chosen; fi; record after`;
      let execution = new DurableExecution(source, { commands, fs });
      let signalled = false;
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (event.kind === 'before-dispatch' && event.args[1] === 'condition') { execution.deliverSignal('USR1'); signalled = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.ok(signalled);
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, handler.includes('&&') ? 0 : 7);
      assert.deepEqual(calls, handler.includes('&&') ? ['handled', 'condition', 'chosen', 'after'] : []);
    }
  } finally { await fs.destroy(); }
});

test("explicitly enabled substitution errexit stays suppressed by its outer condition", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode('inside')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
  ]);
  const source = 'set -e; if x=$(set -e; fail; emit); then record "$x"; fi; x=$(set -e; fail; emit) || record wrong; record "$x"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, ['inside', 'inside']);
  } finally { await fs.destroy(); }
});

test("signals before child installation preserve the updated parent errexit option", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { calls.push(context.args[0]!); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode('inside')); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string, number, string[]][] = [
    [`trap 'set -e' USR1; x=$(fail; emit); record "$x"; fail; record wrong`, 'substitution-enter', 1, ['inside']],
    [`trap 'set -e' USR1; (fail; record wrong); record wrong`, 'subshell-enter', 1, []],
    [`set -e; trap 'set +e' USR1; : | { fail; record inside; }; fail; record after`, 'pipeline-stage-enter', 0, ['inside', 'after']],
  ];
  try {
    for (const [source, boundary, status, expected] of fixtures) {
      calls.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      let signalled = false;
      for (let count = 0; count < 140; count++) {
        const event = await execution.step();
        if (event.kind === boundary && !signalled) { execution.deliverSignal('USR1'); signalled = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.ok(signalled);
      assert.equal(execution.executionState, 'finished', source);
      assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(calls, expected, source);
    }
  } finally { await fs.destroy(); }
});

test("restore validates errexit options, saved child options and pending failure exits", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'fail', execute: () => ({ exitCode: 4 }) }]);
  try {
    for (const source of ['set -e; fail', 'set -e; (:)']) {
      const execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 30; count++) {
        const event = await execution.step();
        if (event.kind === 'after-command' && event.exitCode === 4 || event.kind === 'subshell-enter') break;
      }
      const snapshot = execution.snapshot();
      const state = JSON.parse(snapshot) as Snapshot;
      Object.assign(state, { errexit: 'yes' });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i);
      const missing = JSON.parse(snapshot) as Snapshot;
      Reflect.deleteProperty(missing, 'errexit');
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(missing), { commands, fs }), /snapshot/i);
      for (const mutation of ['status', 'action']) {
        const saved = JSON.parse(snapshot) as Snapshot;
        const pending = saved.frames.at(-1)!;
        if (pending.kind === 'unwind') {
          if (mutation === 'status') pending.status = 257;
          else pending.action = 'continue';
        } else {
          assert.equal(pending.kind, 'subshell');
          Object.assign(pending.saved!, { errexit: null });
        }
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /snapshot/i);
      }
      await DurableExecution.restore(source, snapshot, { commands, fs }).run();
    }
  } finally { await fs.destroy(); }
});

test("errexit does not turn host failures or exhausted quotas into shell exits", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const failure = new Error('host failure');
  const commands = new CommandRegistry([
    { name: 'reject', execute: () => { throw failure; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  try {
    const rejected = new DurableExecution('set -e; trap effect EXIT; reject >/out', { commands, fs });
    await assert.rejects(rejected.run(), error => error === failure);
    assert.equal(rejected.files.size, 0);
    assert.equal(effects, 0);
    const limited = new DurableExecution('set -e; trap effect EXIT; effect', { commands, fs, limits: { maxCommands: 2 } });
    await assert.rejects(limited.run(), /Command limit/);
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});
