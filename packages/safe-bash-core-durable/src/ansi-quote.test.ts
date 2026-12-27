import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('ANSI-C quoted literals decode recorded Bash escapes and retain exact Unicode across restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string][] = [
    [String.raw`\a\b\e\E\f\n\r\t\v`, '\x07\b\x1b\x1b\f\n\r\t\v'],
    [String.raw`\\\'\"\?`, '\\\'"?'],
    [String.raw`\z\x\u\U`, String.raw`\z\x\u\U`],
    [String.raw`\🙂\é`, String.raw`\🙂\é`],
    [String.raw`\0123\101\x123`, '\n3A\x123'],
    [String.raw`\u0061f\U00000062f`, 'afbf'],
    [String.raw`\cA\ca\c?\c[\c\\`, '\x01\x01\x7f\x1b\x1c'],
    [String.raw`\c\q\c\n\c\'\c`, '\x1cq\x1cn\x1c\'\\c'],
    [String.raw`\u00e9\xc3\xa9\303\251\U0001f642\uFEFF`, 'ééé🙂\ufeff'],
    [String.raw`a\0discarded\xff`, 'a'],
    [String.raw`a\c@discarded`, 'a'],
    [String.raw`a\400discarded`, 'a'],
    [String.raw`a\u0000discarded`, 'a'],
    ['a\\\nb', 'a\\\nb'],
    ['🙂é', '🙂é'],
  ];
  try {
    for (const [body, expected] of fixtures) {
      rows.length = 0;
      const source = "record $'" + body + "'";
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 20; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.stderr.length, 0, body);
      assert.deepEqual(rows, [[expected]], body);
    }
  } finally { await fs.destroy(); }
});

test('double-quoted parameter words parse decoded ANSI-C text while unquoted words keep literals', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('called')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = "x=value; record ${missing:-$'$x $(emit)'} \"${missing:-$'$x $(emit)'}\" \"${missing:-$'a\\\nb'}\" \"${missing:-$'\\x4\\\n1'}\" \"${missing:-$'a\"b\"c'}\" \"${missing:-$'\\\\$x'}\"; record \"${other:-$'$(\\x65mit)'}\"; present=yes; record \"${present:-$'$(emit)'}\"";
  const offsets: number[] = [];
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.source === source && (event.offset === source.indexOf('$(emit)', source.indexOf('"${missing')) + 2 || event.offset === source.indexOf('\\x65'))) offsets.push(event.offset);
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['$x $(emit)', 'value called', 'ab', '\x041', 'abc', '$x'], ['called'], ['yes']]);
    assert.equal(effects, 2);
    assert.deepEqual(offsets, [source.indexOf('$(emit)', source.indexOf('"${missing')) + 2, source.indexOf('\\x65')]);
    for (const bad of ["record \"${missing:-$'a\\0b'}\"", "record \"${missing:?$'\\x00'}\"", "record \"${missing:-$'\\\"'}\""]) {
      assert.throws(() => new DurableExecution(bad, { commands, fs }), SyntaxError, bad);
    }
  } finally { await fs.destroy(); }
});

test('decoded ANSI-C continuations retain expansion token boundaries across restore', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string, string[]?][] = [
    ['$\\\nx', '$x'],
    ['$x\\\ny', 'valuey'],
    ['$\\\n(emit wrong)$x', '$(emit wrong)value'],
    ['$(emit yes)$\\\nx', 'yes$x', ['yes']],
    ['$\\\n{x}', '${x}'],
    [String.raw`$\x5c\nx`, '$x'],
    ['${missing:-$\\\nx}', '$x'],
    ['$(emit $\\\nx)', 'value', ['value']],
    ['$(emit $x\\\ny)', 'joined', ['joined']],
    ['$(emit "${missing:-$\\\nx}")', 'value', ['value']],
    ['$((1+\\\n2))', '3'],
    ['$((emit yes)\\\n)', 'yes', ['yes']],
    ['$((emit $(emit one))\\\n)', 'one', ['one', 'one']],
  ];
  try {
    for (const [body, expected, expectedEffects = []] of fixtures) {
      rows.length = 0; effects.length = 0;
      const source = 'x=value; xy=joined; record "${missing:-$\'' + body + '\'}"';
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished', body);
      assert.equal(execution.result.stderr.length, 0, body);
      assert.deepEqual(rows, [[expected]], body);
      assert.deepEqual(effects, expectedEffects, body);
    }
  } finally { await fs.destroy(); }
});

test('ANSI-C quoting stays literal inside here-document parameter fallbacks', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = "copy <<END\n${missing:-$'a\\nb'}\n${missing:-$'a\\0b'}\nEND";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), "$'a\\nb'\n$'a\\0b'\n");
  } finally { await fs.destroy(); }
});

test('ANSI-C literals survive retained source, signal delivery and dynamically decoded EXIT handlers', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('mid')); return { exitCode: 0 }; } },
    { name: 'record', execute: async context => { rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n')); return { exitCode: 0 }; } },
  ]);
  const body = "x=$'a\\nb'; record \"$x\"; trap $'record exit\\nrecord done' EXIT; record $'left\\t'$(emit)$'right'; record \"$x\"";
  const source = 'trap "x=changed" USR1; source /body >/out';
  await writeFuseFile(fs, '/body', new TextEncoder().encode(body));
  let offsets = 0;
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      if (event.kind === 'source-enter') await writeFuseFile(fs, '/body', new TextEncoder().encode('exit 77'));
      if (event.kind === 'substitution-enter') execution.deliverSignal('USR1');
      if (event.kind === 'before-command' && event.source === body && event.offset === body.indexOf('emit')) offsets++;
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1); assert.equal(offsets, 1);
    assert.deepEqual(rows, [['a\nb'], ['left\tmidright'], ['changed'], ['exit'], ['done']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'a\nb\nleft\tmidright\nchanged\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'exit\ndone\n');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('live ANSI-C word recovery preserves completed captures, literal boundaries and original budgets', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = "record $'pre\\n'$(emit one)$'mid\\t'$(emit two)$'post'";
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxOutputBytes: 6, maxCommands: 3 } });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'substitution-enter' && effects.length === 1) { reached.resolve(); return 'pause'; }
  } });
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    const checkpoint = execution.snapshot();
    assert.deepEqual(effects, ['one']); assert.deepEqual(rows, []);
    const old = JSON.parse(checkpoint); old.version = 33;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(old), { commands, fs }), /Invalid durable shell snapshot/);
    controller.abort(); await stopped;
    const resumed = DurableExecution.restore(source, checkpoint, { commands, fs, limits: { maxOutputBytes: 100, maxCommands: 100 } });
    await resumed.run();
    assert.deepEqual(effects, ['one', 'two']);
    assert.deepEqual(rows, [['pre\nonemid\ttwopost']]);
    const state = JSON.parse(resumed.snapshot()) as Snapshot;
    assert.equal(state.limits.maxOutputBytes, 6); assert.equal(state.limits.maxCommands, 3);
    assert.equal(state.outputBytes, 6);
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test('ANSI-C quoting preserves lexical words, concatenation and literal expansion characters', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = "x=$'a b'; export y=$'c\\nd'; $'record' pre$'a\\tb'post $'' $'a\\0ignored'tail $'$(effect) ${x} `effect`' \"$'a\\nb'\" \"$x\" \"$y\"; record $\\\n'continued'; na$'me'=value; record \"$?\"";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 0);
    assert.deepEqual(rows, [['prea\tbpost', '', 'atail', '$(effect) ${x} `effect`', "$'a\\nb'", 'a b', 'c\nd'], ['continued'], ['127']]);
  } finally { await fs.destroy(); }
});

test('ANSI-C parameter words and patterns retain quote provenance through nested expansion', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/one.txt', new Uint8Array());
  const source = "record ${missing:-$'a b'} \"${missing:-$'a\\nb'}\"; IFS=$'\\n'; x=$'a\\nb'; record $x \"$x\"; unset IFS; record $'*.txt' ${missing:-$'*.txt'}; x='*tail'; record \"${x#$'*'}\"; case '*' in $'*') record literal;; esac";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['a b', 'a\nb'], ['a', 'b', 'a\nb'], ['*.txt', '*.txt'], ['tail'], ['literal']]);
  } finally { await fs.destroy(); }
});

test('ANSI-C here-document delimiters are quoted while bodies retain dollar-single-quote text', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = "x=value; { copy <<$'E\\x4eD'\n$x $'a\\nb'\nEND\ncopy <<pre$'END'\n$x\npreEND\ncopy <<RAW\n$x $'a\\nb'\nRAW\ncopy <<$''\nempty delimiter\n\n} >/out";
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), "$x $'a\\nb'\n$x\nvalue $'a\\nb'\nempty delimiter\n");
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('unclosed ANSI-C quotes reject before host effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const source of ["effect; : $'unclosed", "effect; : $'escaped\\'", "effect; : $'nul\\0unclosed", "effect; : <<$'unclosed"]) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});
