import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, mkdirFusePath, readFuseFile, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("source snapshots retain read text and dynamic definitions without rereading changed files", async () => {
  const fs = createMemoryFuseFileSystem();
  const body = 'record first; f() { record "$1"; }; record last';
  await writeFuseFile(fs, "/script", new TextEncoder().encode(body));
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source /script; f later';
  let execution = new DurableExecution(source, { commands, fs });
  const events: string[] = [];
  const read = fs.read.bind(fs);
  let reads = 0;
  fs.read = (...args) => { reads++; return read(...args); };
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === "before-source-read" || event.kind === "source-enter" || event.kind === "source-leave") events.push(event.kind);
      if (event.kind === "before-source-read") assert.equal(reads, 0);
      if (event.kind === "source-enter") await writeFuseFile(fs, "/script", new TextEncoder().encode("record changed"));
      if (event.kind === "before-dispatch" && event.args[0] === "record") assert.equal(event.source, body);
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["first"], ["last"], ["later"]]);
    assert.deepEqual(events, ["before-source-read", "source-enter", "source-leave"]);
    assert.equal(reads, 2);
  } finally { await fs.destroy(); }
});

test("sourced return targets, arguments and prefix assignments restore independently of function callers", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/args", new TextEncoder().encode('record "$1" "$x"; shift; x=changed; return 7; record bad'));
  await writeFuseFile(fs, "/shift", new TextEncoder().encode('shift; local y=inside; return 6'));
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args, context.env.x ?? "private"]); return { exitCode: 0 }; } }]);
  const source = `x=outer; f() { x=temp source /args supplied second; record "$?" "$1" "$x";
    . /shift; record "$?" "$1" "$y"; }; f first next; record "$x" "$y"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 170; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["supplied", "temp", "temp"], ["7", "first", "outer", "private"], ["6", "next", "inside", "private"], ["outer", "", "private"]]);
  } finally { await fs.destroy(); }
});

test("nested source and eval return to the nearest source while loop transfers cross source scopes", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, body] of [
    ["/outer", 'source /inner nested; record "$?" "$1"; eval "return 8"; record bad'],
    ["/inner", 'record "$1"; return 3; record bad'],
    ["/loop", 'record "$item" "$x"; continue; record bad'],
  ]) await writeFuseFile(fs, path!, new TextEncoder().encode(body));
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = `source /outer outer; record "$?"; x=parent;
    for item in a b; do x=child . /loop >> /log; record bad; done; record "$x"`;
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 210; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "nested\n3|outer\n8\nparent\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "a|child\nb|child\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("sourced returns in child scopes finish only the child and preserve parent source progress", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", new TextEncoder().encode(`(record child; return 4; record bad); record "$?";
    value=$(record capture; return 5; record bad); record "$?" "$value";
    { record stage; return 6; record bad; } | record last;
    record "$1"; return 7`));
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|") + "\n")); return { exitCode: 0 };
  } }]);
  const source = 'source /script argument; record "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 230; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "child\n4\n5|capture\nlast\nargument\n7\n");
  } finally { await fs.destroy(); }
});

test("source searches PATH without requiring executable files and falls back to the current directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scripts");
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/scripts/shared", new TextEncoder().encode('record path "$1"'));
  await writeFuseFile(fs, "/work/local", new TextEncoder().encode('record local'));
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'PATH=/absent:/scripts source shared arg; PATH=/absent . local; . ./local';
  let execution = new DurableExecution(source, { commands, fs, cwd: "/work" });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["path", "arg"], ["local"], ["local"]]);
  } finally { await fs.destroy(); }
});

test("source syntax and input errors run no partial body and preserve temporary assignments", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad", new TextEncoder().encode('record bad; )'));
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=old; x=temp source /bad; record "$?" "$x"; source /empty; record "$?";
    x=temp source /missing; record "$?" "$x"; source; record "$?"; source -z; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 130; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["2", "old"], ["0"], ["1", "old"], ["2"], ["2"]]);
  } finally { await fs.destroy(); }
});

test("sourced file reads and nested calls preserve cumulative budgets across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  const body = 'effect; source /recursive';
  await writeFuseFile(fs, "/recursive", new TextEncoder().encode(body));
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'source /recursive';
  try {
    for (const limits of [{ maxInputBytes: body.length * 2 }, { maxCallDepth: 2 }, { maxCommands: 5 }]) {
      effects = 0;
      let execution = new DurableExecution(source, { commands, fs, limits });
      await assert.rejects(async () => {
        for (let count = 0; count < 100; count++) {
          const event = await execution.step();
          assert.notEqual(event.kind, "finished");
          execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs, limits: { maxInputBytes: 10000, maxCallDepth: 100, maxCommands: 100 } });
        }
      }, /limit/i);
      assert.equal(effects, 2);
    }
  } finally { await fs.destroy(); }
});

test("signals before source installation preserve handler changes and source arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", new TextEncoder().encode('record "$x" "$1"; return 6'));
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=old; trap 'x=after' USR1; f() { x=temp source /script supplied; record "$?" "$x" "$1"; }; f original`;
  try {
    for (const boundary of ["before-source-read", "source-enter"] as const) {
      calls.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 130; count++) {
        const event = await execution.step();
        if (event.kind === boundary) execution.deliverSignal("USR1");
        execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(calls, [["temp", "supplied"], ["6", "after", "original"]]);
    }
  } finally { await fs.destroy(); }
});

test("EXIT handlers see sourced arguments and assignments before resumable cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", new TextEncoder().encode(`trap 'record "$x" "$1" "$?"; return 9' EXIT; exit 7`));
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args.join("|"))); return { exitCode: 0 };
  } }]);
  const source = 'x=temp source /script supplied > /out; record bad';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 9);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "temp|supplied|7");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("malformed source phase, argument and dynamic-body snapshots reject before command effects", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", new TextEncoder().encode("effect"));
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'source /script argument';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    const snapshots: string[] = [];
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      if (event.kind === "source-enter") snapshots.push(execution.snapshot());
      if (event.kind === "before-dispatch" && event.args[0] === "effect") { snapshots.push(execution.snapshot()); break; }
    }
    assert.equal(snapshots.length, 2);
    for (const checkpoint of snapshots) for (const mutation of ["phase", "body", "path", "positional", "text"] as const) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === "source")!;
      assert.equal(frame.kind, "source");
      if (mutation === "phase") frame.phase = "read";
      else if (mutation === "body") frame.body = 0;
      else if (mutation === "path") frame.path = "relative";
      else if (mutation === "positional") frame.positional = frame.positional === null ? [] : null;
      else frame.source = null;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test("source removes NUL text, preserves raw command failures and never retries failed handle release", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/nul", new Uint8Array([58, 0]));
  await writeFuseFile(fs, "/invalid", new Uint8Array([255]));
  await writeFuseFile(fs, "/valid", new TextEncoder().encode("effect"));
  let effects = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    for (const [path, status] of [["/nul", 0], ["/invalid", 127]] as const) {
      const execution = new DurableExecution(`source ${path}`, { commands, fs });
      await execution.run();
      assert.equal(execution.result.exitCode, status);
    }
    const release = fs.release.bind(fs);
    let releases = 0;
    const reason = new FsError("EIO");
    fs.release = async (...args) => { releases++; await release(...args); throw reason; };
    const execution = new DurableExecution('source /valid', { commands, fs });
    await assert.rejects(execution.run(), error => error === reason);
    await assert.rejects(execution.step(), error => error === reason);
    assert.equal(releases, 1);
    assert.equal(effects, 0);
    fs.release = release;
  } finally { await fs.destroy(); }
});

test("source decodes UTF-8 across read chunks and charges the exact byte length", async () => {
  const fs = createMemoryFuseFileSystem();
  const argument = "é";
  const bytes = new TextEncoder().encode(`#${" ".repeat(65525)}\nrecord "${argument}"`);
  await writeFuseFile(fs, "/script", bytes);
  let observed: string | undefined;
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed = context.args[0]; return { exitCode: 0 }; } }]);
  const source = 'source /script';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxInputBytes: bytes.length } });
  try {
    for (let count = 0; count < 40; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(observed, argument);
    const snapshot = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(snapshot.inputBytes, bytes.length);
    assert.throws(() => DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs, limits: { maxInputBytes: bytes.length - 1 } }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test("function returns inside a source leave the source active and its outer caller arguments intact", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", new TextEncoder().encode(`g() { return 4; }; for x in a b; do g; record "$?" "$1"; done; return 7`));
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'f() { source /script supplied; record "$?" "$1"; }; f original';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [["4", "supplied"], ["4", "supplied"], ["7", "original"]]);
  } finally { await fs.destroy(); }
});
