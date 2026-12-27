import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution } from "./index.js";
import type { Snapshot } from "./machine.js";

test("set replaces and clears arguments at durable command boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  let overrides = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'set', execute: () => { overrides++; return { exitCode: 9 }; } },
  ]);
  const source = `set -- 'one two' '' -e; record "$?" "$#" "$@"; shift; record "$#" "$@"; set --; record "$#" "$@"; set x y; record "$@"; set '' -z; record "$@"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['0', '3', 'one two', '', '-e'], ['2', '', '-e'], ['0'], ['x', 'y'], ['', '-z']]);
    assert.equal(overrides, 0);
  } finally { await fs.destroy(); }
});

test("set keeps function, child, pipeline and eval argument scope across restores", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  const source = `set -- root; f() { set -- local ''; record "$@"; }; f caller; record "$@"; (set -- child; record "$@"); record "$@"; value=$(set -- substitution; emit "$1"); record "$value" "$@"; : | { set -- pipeline; record "$@"; }; record "$@"; eval 'set -- evaluated'; record "$@"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['local', ''], ['root'], ['child'], ['root'], ['substitution', 'root'], ['pipeline'], ['root'], ['evaluated']]);
  } finally { await fs.destroy(); }
});

test("set inside sourced files shares or restores the caller vector according to source arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/body', new TextEncoder().encode('record "$@"; set -- changed ""; return 7'));
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'set -- root; source /body supplied; record "$?" "$@"; source /body; record "$?" "$@"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 90; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['supplied'], ['7', 'root'], ['root'], ['7', 'changed', '']]);
  } finally { await fs.destroy(); }
});

test("set expansion is saved before signals and prefix assignments remain temporary", async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('new:value')); return { exitCode: 0 }; } },
  ]);
  const source = `IFS=:; x=old; set -- original; trap 'set -- signal; x=changed' USR1; x=temporary set -- $(emit) "$1"; record "$@" "$x"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 90; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'set' && event.args[2] === 'new') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(effects, 1);
    assert.deepEqual(rows, [['new', 'value', 'original', 'changed']]);
  } finally { await fs.destroy(); }
});

test("set pauses before mutation and consumes the retained command budget once", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'set -- first; set -- second';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxCommands: 1 } });
  try {
    assert.equal((await execution.step()).kind, 'before-command');
    assert.equal((await execution.step()).kind, 'before-dispatch');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).positional, []);
    execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs });
    assert.equal((await execution.step()).kind, 'before-positional-assignment');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).positional, []);
    execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, commands, fs });
    assert.equal((await execution.step()).kind, 'after-command');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).positional, ['first']);
    execution = DurableExecution.restore(source, execution.snapshot(), { files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, commands, fs, limits: { maxCommands: 10 } });
    await assert.rejects(execution.run(), /Command limit/);
    for (const source of ['set -x', 'set +x', 'set -o xtrace']) {
      await assert.rejects(new DurableExecution(source, { commands, fs }).run(), /Unsupported set/i, source);
    }
  } finally { await fs.destroy(); }
});
