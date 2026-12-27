import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("here-documents restore nested expansion once and retain the prepared input", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { calls.push(["value", ...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { calls.push(["copy"]); for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = ['name=before; copy <<EOF >/log', 'prefix ${name:=bad} $(value first) ${missing:-$(value second)}', "'\"literal quotes\"' * ? [x] ${assigned:=saved}", 'EOF', 'copy <<END', '$assigned', 'END'].join('\n');
  let execution = new DurableExecution(source, { commands, fs, files });
  let preparations = 0;
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === "before-here-document") preparations++;
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["value", "first"], ["value", "second"], ["copy"], ["copy"]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), 'prefix before first second\n\'"literal quotes"\' * ? [x] saved\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), "\n");
    assert.equal(preparations, 2);
    assert.equal(files.size, 0);
    assert.deepEqual(Object.keys((JSON.parse(execution.snapshot()) as Snapshot).descriptions).sort(), ["stderr", "stdin", "stdout"]);
  } finally { await fs.destroy(); }
});

test("quoted delimiters, tab stripping and continued lines preserve recorded shell text", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const fixtures: [string, string][] = [
    [['x=expanded; copy <<\'EOF\'', '$x $(missing) `literal` ${bad:syntax} \\', 'EOF'].join('\n'), '$x $(missing) `literal` ${bad:syntax} \\\n'],
    [['x=expanded; copy <<E"O"F', '$x', 'EOF'].join('\n'), '$x\n'],
    [['x=expanded; copy <<\\EOF', '$x', 'EOF'].join('\n'), '$x\n'],
    [['x=expanded; copy <<$NAME', '$x', '$NAME'].join('\n'), 'expanded\n'],
    [['x=expanded; copy <<$(echo "x")', '$x', '$(echo "x")'].join('\n'), 'expanded\n'],
    [['x=expanded; copy <<${x:-"end"}', '$x', '${x:-"end"}'].join('\n'), 'expanded\n'],
    [['copy <<-EOF', '\tfirst\\', '\tsecond', '\tEOF'].join('\n'), 'first\tsecond\n'],
    [['copy <<-\'EOF\'', '\tfirst\\', '\tsecond', '\tEOF'].join('\n'), 'first\\\nsecond\n'],
    [['copy <<EOF', 'joined\\', 'EOF', 'not delimiter', 'EOF'].join('\n'), 'joinedEOF\nnot delimiter\n'],
    [['x=expanded; copy <<EOF', '\\"quoted\\" \\q \\$x \\\\ $\'literal\'', 'EOF'].join('\n'), '\\"quoted\\" \\q $x \\ $\'literal\'\n'],
    [['copy <<EOF', '${x:-\'a b\'} ${x:-"a b"}', 'EOF'].join('\n'), "'a b' a b\n"],
    [['copy <<EOF', 'EOF'].join('\n'), ''],
  ];
  try {
    for (const [source, expected] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), expected, source);
      assert.equal(execution.result.stderr.length, 0, source);
    }
  } finally { await fs.destroy(); }
});

test("queued documents follow command lines and nested substitutions have independent queues", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: "record", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string][] = [
    [['copy <<A; copy <<B', 'one', 'A', 'two', 'B'].join('\n'), 'one\ntwo\n'],
    [['copy <<A <<B', 'unused', 'A', 'selected', 'B'].join('\n'), 'selected\n'],
    [['copy <<A |', 'first', 'A', 'copy <<B', 'second', 'B'].join('\n'), 'second\n'],
    [[': <<A &&', 'discarded', 'A', 'copy <<B', 'selected', 'B'].join('\n'), 'selected\n'],
    [['if copy <<A', 'condition', 'A', 'then copy <<B', 'body', 'B', 'fi'].join('\n'), 'condition\nbody\n'],
    [['for item in a b; do copy <<END', '$item', 'END', 'done'].join('\n'), 'a\nb\n'],
    [['record "$(copy <<INNER', 'inside', 'INNER', ')" <<OUTER', 'outside', 'OUTER'].join('\n'), 'inside\n'],
    [['copy <<OUTER; record "$(copy <<INNER', 'inside', 'INNER', ')"', 'outside', 'OUTER'].join('\n'), 'outside\ninside\n'],
    [['copy <<OUTER', 'before $(copy <<INNER', 'inside', 'INNER', ') after', 'OUTER'].join('\n'), 'before inside after\n'],
    [['f() { copy <<END', 'inside function', 'END', '}; f'].join('\n'), 'inside function\n'],
  ];
  try {
    for (const [source, expected] of fixtures) {
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), expected, source);
    }
  } finally { await fs.destroy(); }
});

test("skipped here-documents never expand and multiple active targets expand left to right", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { calls.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = [': || copy <<SKIP', '$(value skipped)', 'SKIP', 'copy <<A <<B', '$(value first)', 'A', '$(value second)', 'B'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["first", "second"]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "second\n");
  } finally { await fs.destroy(); }
});

test("document cursor aliases survive partial reads, child scopes and every checkpoint", async () => {
  const fs = createMemoryFuseFileSystem();
  const chunks: string[] = [];
  const commands = new CommandRegistry([{ name: "take", execute: async context => {
    for await (const bytes of context.stdin!) { chunks.push(new TextDecoder().decode(bytes)); break; }
    return { exitCode: 0 };
  } }]);
  const body = "a".repeat(65536) + "tail\n";
  const source = '{ take; ( take ); take; } 3<<EOF 0<&3\n' + body + 'EOF';
  let execution = new DurableExecution(source, { commands, fs });
  let partial = false;
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      if (event.kind === "after-command" && chunks.length === 1) {
        partial = true;
        const document = Object.values((JSON.parse(execution.snapshot()) as Snapshot).descriptions).find(description => description.kind === "document");
        assert.equal(document?.position, 65536);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.ok(partial);
    assert.deepEqual(chunks, ["a".repeat(65536), "tail\n"]);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.inputBytes, 65541);
    assert.deepEqual(Object.keys(state.descriptions).sort(), ["stderr", "stdin", "stdout"]);
  } finally { await fs.destroy(); }
});

test("here-document command events retain original offsets after tab stripping and joins", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = ['copy <<-EOF', '\tbefore\\', 'after $(value one)', '\t$(value "two")', '\tEOF'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  const offsets: number[] = [];
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === "before-dispatch" && event.args[0] === "value") { assert.equal(event.source, source); offsets.push(event.offset); }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(offsets, [source.indexOf("value one"), source.indexOf('value "two"')]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "beforeafter one\ntwo\n");
  } finally { await fs.destroy(); }
});

test("incomplete or unsupported here-document syntax rejects before any effects", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const source of ['effect; copy <<', 'effect; copy <<\'unclosed', 'effect; copy <<<<word']) {
      assert.throws(() => new DurableExecution(source, { commands, fs }), SyntaxError, source);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("document buffers enforce retained and input byte ceilings across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "copy", execute: async context => { effects++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  try {
    const source = 'copy <<A <<B\na\nA\nb\nB';
    let execution = new DurableExecution(source, { commands, fs, limits: { maxHereDocumentBytes: 3 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 60; count++) {
        const event = await execution.step();
        if (event.kind === "after-redirection") assert.throws(() => DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxHereDocumentBytes: 1 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxHereDocumentBytes: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /here-document byte limit/i);
    assert.equal(effects, 0);
    const consumed = 'copy <<A\na\nA\ncopy <<B\nb\nB';
    execution = new DurableExecution(consumed, { commands, fs, limits: { maxHereDocumentBytes: 2, maxInputBytes: 3 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 80; count++) {
        await execution.step();
        execution = DurableExecution.restore(consumed, execution.snapshot(), { invocations: execution.invocations, commands, fs, limits: { maxInputBytes: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
    }, /input byte limit/i);
    assert.equal(effects, 2);
    execution = new DurableExecution('copy <<EOF\nbody\nEOF', { commands, fs, limits: { maxCommands: 0 } });
    await assert.rejects(execution.run(), /command limit/i);
    assert.equal(effects, 2);
  } finally { await fs.destroy(); }
});

test("document snapshot validation rejects forged bytes, cursors and ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'effect <<EOF\nbody\nEOF';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 12; count++) if ((await execution.step()).kind === "after-redirection") break;
    const snapshot = execution.snapshot();
    for (const mutation of ["bytes", "cursor", "owner", "duplicate", "saved", "limit"]) {
      const state = JSON.parse(snapshot) as Snapshot;
      const [id, document] = Object.entries(state.descriptions).find(([, description]) => description.kind === "document")!;
      assert.equal(document.kind, "document");
      const frame = state.frames.find(frame => frame.kind === "redirect")!;
      assert.equal(frame.kind, "redirect");
      if (mutation === "bytes") document.bytes = [256];
      else if (mutation === "cursor") document.position = document.bytes.length + 1;
      else if (mutation === "owner") frame.resources = [];
      else if (mutation === "duplicate") frame.resources.push(id);
      else if (mutation === "saved") frame.saved["0"] = id;
      else state.limits.maxHereDocumentBytes = -1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
    const restored = DurableExecution.restore(source, snapshot, { commands, fs });
    await restored.run();
    assert.equal(effects, 1);
    assert.deepEqual(Object.keys((JSON.parse(restored.snapshot()) as Snapshot).descriptions).sort(), ["stderr", "stdin", "stdout"]);
  } finally { await fs.destroy(); }
});

test("live document pauses precede expansion and prepared input survives signals", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: "value", execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'copy(){ command copy; }; trap "x=early" USR1; trap "x=late" USR2; x=initial; copy <<EOF\n$(value "$x")\nEOF';
  const controller = new AbortController();
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === "before-here-document") { reached.resolve(); return "pause"; } } });
  const stopped = assert.rejects(running, error => error === controller.signal.reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(effects, 0);
    const snapshot = execution.snapshot();
    controller.abort(); await stopped;
    let restored = DurableExecution.restore(source, snapshot, { commands, fs });
    restored.deliverSignal("USR1");
    for (let count = 0; count < 100; count++) {
      const event = await restored.step();
      if (event.kind === "before-redirection") restored.deliverSignal("USR2");
      restored = DurableExecution.restore(source, restored.snapshot(), { invocations: restored.invocations, commands, fs, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(restored.executionState, "finished");
    assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(restored.result.stdout), "early\n");
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).variables.x, "late");
  } finally { controller.abort(); await stopped; await fs.destroy(); }
});

test("document resources unwind with return, expansion errors and default termination", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: "copy", execute: async context => { calls.push(["copy"]); for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const fixtures: [string, string[][], number, string | null][] = [
    ['f() { return 7; }\nf <<EOF\ninput\nEOF\nrecord "$?"', [["7"]], 0, null],
    ['trap copy EXIT; { : ${missing:?required}; } <<EOF >/log\ncleanup\nEOF', [["copy"]], 127, ""],
    ['trap copy EXIT; : <<EOF >/log\ncleanup\nEOF', [["copy"]], 143, "cleanup\n"],
  ];
  try {
    for (const [source, expected, status, output] of fixtures) {
      calls.length = 0;
      let execution = new DurableExecution(source, { commands, fs, files });
      for (let count = 0; count < 130; count++) {
        const event = await execution.step();
        if (status === 143 && event.kind === "after-redirection" && event.fd === 1) execution.deliverSignal("TERM");
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.deepEqual(calls, expected, source);
      assert.equal(execution.result.exitCode, status, source);
      if (output !== null) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), output);
      assert.equal(files.size, 0);
      assert.deepEqual(Object.keys((JSON.parse(execution.snapshot()) as Snapshot).descriptions).sort(), ["stderr", "stdin", "stdout"]);
    }
    const closed = new DurableExecution('missing 2<<EOF\nignored\nEOF', { commands, fs });
    assert.equal((await closed.run()).exitCode, 127);
    assert.equal(closed.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test("malformed substitutions in tab-stripped documents fail during expansion", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'copy <<-EOF\n\t$(value\n\tEOF';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    let prepared = false;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-here-document') { prepared = true; assert.equal(event.source, source); }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations });
    }
    assert.ok(prepared); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.match(new TextDecoder().decode(execution.result.stderr), /command substitution/);
  } finally { await fs.destroy(); }
});

test("document scalar expansion preserves positional arguments, UTF-8 and caller variables", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "copy", execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = ['name=outer; f() { name=temporary copy <<END', '\ufeffλ $name "$@" \'$*\' ${name:-fallback}', 'END', '}; f a "b c"; f'].join('\n');
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(execution.result.stdout), '\ufeffλ outer "a b c" \'a b c\' outer\n\ufeffλ outer "" \'\' outer\n');
  } finally { await fs.destroy(); }
});
