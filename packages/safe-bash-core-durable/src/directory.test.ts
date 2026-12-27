import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";

test("cd preserves directory state and relative redirections at every boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/one/child", { recursive: true });
  const files = new Map<string, FileBinding>();
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: async context => {
    observed.push([context.cwd, ...context.args]);
    await context.stdout.write(new TextEncoder().encode(context.cwd + "\n"));
    return { exitCode: 0 };
  } }]);
  const source = 'cd /one; record "$PWD" "$OLDPWD" > first; cd child; record "$PWD" "$OLDPWD" > second; cd ..; record';
  let execution = new DurableExecution(source, { commands, fs, files, env: { PWD: "/" } });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/one", "/one", "/"], ["/one/child", "/one/child", "/one"], ["/one"]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/one/first")), "/one\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/one/child/second")), "/one/child\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("logical and physical cd resolve symlink parents and reject missing intermediate directories", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/real/leaf", { recursive: true });
  await symlinkFusePath(fs, "/real/leaf", "/link");
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `cd /link; record; cd ..; record;
    cd -P /link; record; cd ..; record; cd -P /link/..; record;
    cd -L /link/..; record; cd /missing/..; record "$?"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/link"], ["/"], ["/real/leaf"], ["/real"], ["/real"], ["/"], ["/", "1"]]);
  } finally { await fs.destroy(); }
});

test("cd uses HOME, OLDPWD and CDPATH including temporary assignments and printed destinations", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/home", "/search/project", "/local/project"]) await mkdirFusePath(fs, path, { recursive: true });
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `HOME=/home cd; record "$HOME"; cd -; record;
    CDPATH=/missing:/search cd project; record "$CDPATH";
    cd /local; CDPATH=:/search cd project; record;
    HOME= cd; record; cd ''; record; cd /local; HOME=project CDPATH=/search cd; record`;
  let execution = new DurableExecution(source, { commands, fs, env: { PWD: "/" } });
  try {
    for (let count = 0; count < 210; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/home", ""], ["/"], ["/search/project", ""], ["/local/project"], ["/local/project"], ["/local/project"], ["/local/project"]]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "/\n/search/project\n");
  } finally { await fs.destroy(); }
});

test("cd changes shared function state but child stages and substitutions restore parent directories", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/one", "/two"]) await mkdirFusePath(fs, path);
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `f() { cd /one; }; f; (cd /two; record); record;
    { cd /two; record; } | record; value=$(cd /two; record); record "$PWD"`;
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/two"], ["/one"], ["/one"], ["/two"], ["/two"], ["/one", "/one"]]);
  } finally { await fs.destroy(); }
});

test("failed cd leaves directory and variables intact and returns shell diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = `cd; record "$?"; cd -; record "$?"; cd -z /; record "$?";
    cd / /; record "$?"; cd /file; record "$?"; cd /absent; record "$?" "$PWD" "$OLDPWD"`;
  let execution = new DurableExecution(source, { commands, fs, env: { PWD: "/" } });
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/", "1"], ["/", "1"], ["/", "2"], ["/", "1"], ["/", "1"], ["/", "1", "/", ""]]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /HOME not set/);
    assert.match(new TextDecoder().decode(execution.result.stderr), /OLDPWD not set/);
  } finally { await fs.destroy(); }
});

test('cd transfers pending authorization and restores its accepted result without repeating access', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const access = fs.access.bind(fs); let checks = 0;
  fs.access = async (...args) => { checks++; started.resolve(); await finish.promise; return access(...args); };
  const observed: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { observed.push(context.cwd); return { exitCode: 0 }; } }]);
  const source = 'cd /target; record'; let execution = new DurableExecution(source, { commands, fs });
  try {
    let reached = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'directory-check-started') { reached = true; break; }
    assert.ok(reached); await started.promise; const snapshot = execution.snapshot();
    execution = DurableExecution.restore(source, snapshot, { fs, commands, directoryChecks: execution.directoryChecks }); finish.resolve();
    for (const binding of execution.directoryChecks.values()) await binding.check.finished;
    assert.equal(execution.snapshot(), snapshot); assert.equal((await execution.step()).kind, 'after-directory-check');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); await execution.run();
    assert.deepEqual(observed, ['/target']); assert.equal(checks, 1);
  } finally { finish.resolve(); await fs.destroy(); }
});

test("cd authorization failure preserves the parent and cleanup failures are never retried", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target");
  const commands = new CommandRegistry();
  const access = fs.access.bind(fs);
  try {
    fs.access = async () => { throw new FsError("EACCES"); };
    const denied = new DurableExecution('cd /target', { commands, fs });
    await denied.run();
    assert.equal(denied.result.exitCode, 1);
    assert.match(new TextDecoder().decode(denied.result.stderr), /EACCES/);
    fs.access = access;
    const forget = fs.forget.bind(fs);
    let calls = 0;
    const reason = new FsError("EIO");
    fs.forget = async (...args) => { calls++; await forget(...args); throw reason; };
    const failed = new DurableExecution('cd /target', { commands, fs });
    await assert.rejects(failed.run(), error => error === reason);
    const released = calls;
    await assert.rejects(failed.step(), error => error === reason);
    assert.equal(calls, released);
    assert.equal(failed.executionState, "failed");
    fs.forget = forget;
  } finally { await fs.destroy(); }
});

test("cd retains the successful directory change when printing its destination fails", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/one");
  const observed: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { observed.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = 'cd /one; cd - 1>&-; record "$?" "$PWD" "$OLDPWD"';
  let execution = new DurableExecution(source, { commands, fs, env: { PWD: "/" } });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [["/", "1", "/", "/one"]]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /cd: write error/);
  } finally { await fs.destroy(); }
});

test("cd updates PWD and OLDPWD while preserving their export and local attributes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/one");
  const observed: { cwd: string; args: string[]; env: Record<string, string> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    observed.push({ cwd: context.cwd, args: [...context.args], env: { ...context.env } }); return { exitCode: 0 };
  } }]);
  const source = `PWD=fake cd /one; record "$OLDPWD";
    f() { local PWD=local; cd /; record "$OLDPWD"; }; f; record "$PWD";
    unset PWD OLDPWD; cd /one; record "$PWD" "$OLDPWD"`;
  let execution = new DurableExecution(source, { commands, fs, env: { PWD: "/" } });
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(observed, [
      { cwd: "/one", args: ["fake"], env: { PWD: "/one" } },
      { cwd: "/", args: ["local"], env: { PWD: "/" } },
      { cwd: "/", args: ["/one"], env: { PWD: "/one" } },
      { cwd: "/one", args: ["/one", ""], env: {} },
    ]);
  } finally { await fs.destroy(); }
});

test("working-directory inputs and snapshot paths reject relative paths and NUL bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  try {
    for (const cwd of ["relative", "/bad\0path"]) {
      assert.throws(() => new DurableExecution("cd /", { commands, fs, cwd }), /directory|path/i);
      const execution = new DurableExecution("cd /", { commands, fs });
      const state = JSON.parse(execution.snapshot()) as { cwd: string };
      state.cwd = cwd;
      assert.throws(() => DurableExecution.restore("cd /", JSON.stringify(state), { commands, fs }), /snapshot/i);
    }
  } finally { await fs.destroy(); }
});
