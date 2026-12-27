import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("read loops restore line assignments and preserve the final unterminated input", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let override = 0;
  const commands = new CommandRegistry([
    { name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "read", execute: () => { override++; return { exitCode: 0 }; } },
  ]);
  const source = ['while read -r first rest; do record "$first" "$rest"; done <<EOF', '  one   two  three  ', 'four', 'EOF', 'record "$?" "$first" "$rest"', 'emit tail | { read last; record "$?" "$last"; read last; record "$?" "$last"; }'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 210; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["one", "two  three"], ["four", ""], ["0", "", ""], ["1", "tail"], ["1", ""]]);
    assert.equal(override, 0);
  } finally { await fs.destroy(); }
});

test("read handles IFS fields, escaped separators, raw input and REPLY", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string, string[]][] = [
    ['read', '  one\\ two  ', ['  one two  ']],
    ['read -r', '  one\\ two  ', ['  one\\ two  ']],
    ['read a b', 'a\\ b c\\ d', ['a b', 'c d']],
    ['read a b', ' a \\  b\\ ', ['a', '  b']],
    ['IFS= read a b', '  a b  ', ['  a b  ', '']],
    ['IFS=: read a b c', 'a::b:', ['a', '', 'b']],
    ['IFS=: read a b c', 'a::b::', ['a', '', 'b::']],
    ['IFS=: read a', 'a:', ['a']],
    ['IFS=: read a', 'a:b:', ['a:b:']],
    ["IFS=' :' read a b", '  a : b : c : ', ['a', 'b : c :']],
    ['IFS=: read a b', 'a\\:b:c', ['a:b', 'c']],
    ['IFS=λ read a b', 'aλbλc', ['a', 'bλc']],
  ];
  try {
    for (const [read, input, expected] of fixtures) {
      rows.length = 0;
      const names = read === 'read' || read === 'read -r' ? ['REPLY'] : ['a', 'b', 'c'].slice(0, expected.length);
      const source = read + " <<'EOF'\n" + input + '\nEOF\nrecord ' + names.map(name => '"$' + name + '"').join(' ');
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.deepEqual(rows, [expected], source);
    }
  } finally { await fs.destroy(); }
});

test("read character and delimiter options retain unread bytes on aliased descriptors", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = ['{ read -ru3 -n2 a; record "$?" "$a"; read -u3 -d: b; record "$?" "$b"; read -u3 -N5 c d; record "$?" "$c" "$d"; copy <&3; } 3<<EOF', 'λ😀tail:a b', 'cde', 'EOF'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [["0", "λ😀"], ["0", "tail"], ["0", "a b\nc", ""]]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "de\n");
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, new TextEncoder().encode('λ😀tail:a b\ncde\n').length);
  } finally { await fs.destroy(); }
});

test("read restores cached file tails without rereading mutations or changing command input", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('first\nsecond\nthird\n'));
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = '{ read first; record "$first"; ( read second; record "$second"; ); copy; } </input >/output';
  let execution = new DurableExecution(source, { commands, fs, files });
  let changed = false;
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      if (event.kind === "before-read-assignment" && !changed) { await writeFuseFile(fs, '/input', new TextEncoder().encode('changed')); changed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.ok(changed);
    assert.deepEqual(rows, [["first"], ["second"]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/output')), 'third\n');
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, 19);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("read frames retain partial UTF-8 and escaped newlines between chunks", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push(context.args[0]!); return { exitCode: 0 }; } }]);
  try {
    for (const suffix of ['λ\n', '\\\ntail\n']) {
      const prefix = 'a'.repeat(65535);
      const source = '{ read value; record "$value"; } <<\'EOF\'\n' + prefix + suffix + 'EOF';
      let execution = new DurableExecution(source, { commands, fs });
      let inputs = 0;
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        if (event.kind === "before-read") inputs++;
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.ok(inputs >= 2);
      assert.equal(rows.at(-1), prefix + (suffix.startsWith('λ') ? 'λ' : 'tail'));
    }
  } finally { await fs.destroy(); }
});

test("read assigns in dynamic local scope while temporary target bindings stay temporary", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args, context.env.x ?? '']); return { exitCode: 0 }; } }]);
  const source = ['export x=outer; f() { local x=local; read x; record "$x"; }; { x=temporary read x; record "$x"; f; record "$x"; read __proto__; record "$__proto__"; } <<EOF', 'discarded', 'inner', 'safe', 'EOF'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [['outer', 'outer'], ['inner', 'inner'], ['outer', 'outer'], ['safe', 'outer']]);
  } finally { await fs.destroy(); }
});

test("read rejects invalid operands without consuming input and assigns earlier valid names", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = ['{ x=old; read -nabc x; record "$?" "$x"; read -u999 x; record "$?" "$x"; read a bad-name b; record "$?" "$a" "$b"; read c; record "$c"; } <<EOF', 'one two three', 'next', 'EOF'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(rows, [['1', 'old'], ['1', 'old'], ['1', 'one', ''], ['next']]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /invalid number/);
    assert.match(new TextDecoder().decode(execution.result.stderr), /invalid file descriptor/);
    assert.match(new TextDecoder().decode(execution.result.stderr), /not a valid identifier/);
    assert.equal((await new DurableExecution('read -t 1 x', { commands, fs }).run()).exitCode, 1);
  } finally { await fs.destroy(); }
});

test("read counts delivered bytes rather than prefetched tails and preserves tightened budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('a\nlonger\n'));
  try {
    for (const source of ['read x </input', 'read x <<EOF\na\nlonger\nEOF']) {
      let execution = new DurableExecution(source, { commands, fs, limits: { maxInputBytes: 2, maxReadBytes: 1 } });
      for (let count = 0; count < 35; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxInputBytes: 100, maxReadBytes: 100 } });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      assert.equal(state.variables.x, 'a');
      assert.equal(state.inputBytes, 2);
      assert.equal(state.limits.maxInputBytes, 2);
      assert.equal(state.limits.maxReadBytes, 1);
    }
    for (const limits of [{ maxInputBytes: 2 }, { maxReadBytes: 2 }, { maxCommands: 2 }]) {
      const source = '{ read a; read b; } </input';
      let execution = new DurableExecution(source, { commands, fs, limits });
      await assert.rejects(async () => {
        for (let count = 0; count < 55; count++) {
          assert.notEqual((await execution.step()).kind, 'finished');
          execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        }
      }, /limit/i);
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("read pauses during backend input and resumes assignments without rereading", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('first\nsecond\n'));
  const read = fs.read.bind(fs);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let reads = 0;
  fs.read = async (...args) => { reads++; started.resolve(); await finish.promise; return read(...args); };
  const commands = new CommandRegistry();
  const source = '{ read first; read second; } </input';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'before-read') break;
    assert.equal(reads, 0);
    assert.equal((await execution.step()).kind, 'before-file-read');
    assert.equal((await execution.step()).kind, 'file-read-started');
    await started.promise;
    await execution.pause();
    assert.doesNotThrow(() => execution.snapshot());
    finish.resolve();
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.variables.first, undefined);
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.equal(reads, 1);
    assert.deepEqual((JSON.parse(restored.snapshot()) as Snapshot).variables, {"FUNCNAME":{"kind":"indexed","elements":[],"unassigned":true,"callStack":true},"BASH_SOURCE":{"kind":"indexed","elements":[],"callStack":true},"BASH_ARGC":{"kind":"indexed","elements":[],"callStack":true,"argumentStack":{"count":true,"values":[]}},"BASH_ARGV":{"kind":"indexed","elements":[],"callStack":true,"argumentStack":{"count":false,"values":[]}},"BASH_LINENO":{"kind":"indexed","elements":[],"callStack":true},"LINENO":{"kind":"line","value":"1"},"BASH_ARGV0":{"kind":"shell-name","value":"safe-bash-core-durable"},"BASH_COMMAND":{"kind":"command","value":"","current":"read second"},"BASHPID":{"kind":"pid","value":"2","pid":"2"},"PPID":"1","RANDOM":{"kind":"random","value":""},"SRANDOM":{"kind":"srandom"},"EPOCHSECONDS":{"kind":"epoch-seconds"},"EPOCHREALTIME":{"kind":"epoch-realtime"},"SECONDS":{"kind":"seconds","value":"0"},"BASH_SUBSHELL":{"kind":"subshell","value":"0","level":0},"OPTIND":"1","OPTERR":"1","first":"first","PIPESTATUS":{"kind":"indexed","elements":[["0","0"]]},"second":"second"});
    assert.equal(restored.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test("signals preserve read assignments and shared input while EXIT cleans interrupted frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  await writeFuseFile(fs, '/input', new TextEncoder().encode('first\nhandler\nlast\n'));
  try {
    for (const signal of ['USR1', 'TERM'] as const) {
      rows.length = 0;
      const source = `trap 'read handler; IFS=:; x=signal; record "$handler"' USR1; { trap 'read tail; record "$tail" "$x" "$?"' EXIT; read x; record "$x"; exit 7; } </input`;
      let execution = new DurableExecution(source, { commands, fs });
      let delivered = false;
      for (let count = 0; count < 140; count++) {
        const event = await execution.step();
        if (event.kind === 'before-read-assignment' && !delivered) { execution.deliverSignal(signal); delivered = true; }
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, signal === 'USR1' ? 7 : 143);
      assert.deepEqual(rows, signal === 'USR1' ? [['handler'], ['first'], ['last', 'first', '0']] : [['handler', '', '0']]);
      assert.equal(execution.files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("read rejects malformed progress and file buffers before assignments or effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('λ\nnext\n'));
  const source = 'read x </input';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 30; count++) if ((await execution.step()).kind === 'before-read-assignment') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['phase', 'fd', 'raw', 'delimiter', 'count', 'names', 'bytes', 'protected', 'continuation', 'characters', 'status', 'limit', 'cache', 'cursor', 'position']) {
      const state = JSON.parse(snapshot) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'read')!;
      assert.equal(frame.kind, 'read');
      const file = Object.values(state.descriptions).find(description => description.kind === 'file')!;
      assert.equal(file.kind, 'file');
      if (mutation === 'phase') Object.assign(frame, { phase: 'body' });
      else if (mutation === 'fd') frame.fd = -1;
      else if (mutation === 'raw') { frame.raw = true; frame.escaped = true; }
      else if (mutation === 'delimiter') frame.delimiter = 256;
      else if (mutation === 'count') frame.count = -1;
      else if (mutation === 'names') frame.names = [];
      else if (mutation === 'bytes') frame.bytes = [256];
      else if (mutation === 'protected') frame.protected = [1];
      else if (mutation === 'continuation') frame.continuation = 1;
      else if (mutation === 'characters') frame.characters = 2;
      else if (mutation === 'status') frame.status = 2;
      else if (mutation === 'limit') state.limits.maxReadBytes = 1;
      else if (mutation === 'cache') file.bytes = Array(65537).fill(0);
      else if (mutation === 'cursor') file.cursor = file.bytes.length;
      else file.position = '0';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxReadBytes: 1 } }), /snapshot/i);
    const restored = DurableExecution.restore(source, snapshot, { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).variables.x, 'λ');
  } finally { await fs.destroy(); }
});

test("read handles NUL delimiters, zero counts, EOF escapes and arbitrary bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(Uint8Array.from([97, 0, 98, 10, 99, 92])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `emit | { read -n0 a; record "$?" "$a"; read -d '' a; record "$?" "$a"; read a; record "$?" "$a"; read a; record "$?" "$a"; }; emit | { read -N4 a; record "$?" "$a"; }`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['0', ''], ['0', 'a'], ['0', 'b'], ['1', 'c'], ['0', 'ab\nc']]);
    for (const bytes of [[255, 10], [224, 128, 128, 10], [240, 159]]) {
      await writeFuseFile(fs, '/invalid', Uint8Array.from(bytes));
      const invalid = new DurableExecution('read x </invalid', { commands, fs });
      assert.equal((await invalid.run()).exitCode, bytes.at(-1) === 10 ? 0 : 1);
      assert.deepEqual(JSON.parse(invalid.snapshot()).variables.x, bytes.at(-1) === 10 ? bytes.slice(0, -1) : bytes);
      assert.equal(invalid.files.size, 0);
    }
    await writeFuseFile(fs, '/invalid', Uint8Array.from([224, 128, 128, 10]));
    const invalid = new DurableExecution('read x </invalid', { commands, fs });
    for (let count = 0; count < 20; count++) if ((await invalid.step()).kind === 'before-read') break;
    for (let count = 0; count < 20; count++) if ((await invalid.step()).kind === 'before-read-assignment') break;
    await invalid.run();
    assert.deepEqual(JSON.parse(invalid.snapshot()).variables.x, [224, 128, 128]);
  } finally { await fs.destroy(); }
});

test("read diagnostics preserve targets and input on invalid options and closed descriptors", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const [command, status] of [['read -z x', 2], ['read -n', 2], ['read -u-1 x', 1], ['read -n-1 x', 1], ['read x <&-', 1], ['read -u1 x', 1]] as const) {
      const source = `x=old; ${command}; status=$?`;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 40; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      assert.equal(state.variables.x, 'old', command);
      assert.equal(state.variables.status, String(status), command);
      assert.equal(state.inputBytes, 0, command);
    }
    const execution = new DurableExecution('read -z x 2>&-', { commands, fs });
    await execution.run();
    assert.equal(execution.result.exitCode, 2);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("read failures release retained files once and cancellation never applies pending assignments", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('value\n'));
  const read = fs.read.bind(fs);
  const release = fs.release.bind(fs);
  const commands = new CommandRegistry();
  let releases = 0;
  fs.release = (...args) => { releases++; return release(...args); };
  const failure = new Error('backend read failed');
  fs.read = async () => { throw failure; };
  const source = 'read x </input';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    await assert.rejects(execution.run(), error => error === failure);
    await assert.rejects(execution.step(), error => error === failure);
    assert.equal(releases, 1);
    assert.equal(execution.files.size, 0);
    fs.read = read;
    const controller = new AbortController();
    const cancelled = new DurableExecution(source, { commands, fs, signal: controller.signal });
    for (let count = 0; count < 20; count++) if ((await cancelled.step()).kind === 'before-read-assignment') break;
    assert.equal((JSON.parse(cancelled.snapshot()) as Snapshot).variables.x, undefined);
    controller.abort();
    await assert.rejects(cancelled.step(), error => error === controller.signal.reason);
    assert.equal(releases, 2);
    assert.equal(cancelled.files.size, 0);
  } finally { await fs.destroy(); }
});
