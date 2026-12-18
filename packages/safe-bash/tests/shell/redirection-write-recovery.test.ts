import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/index.js";

for (const script of [
  "echo record >o || echo ok >flag",
  "exec 3>o; echo record >&3 || echo ok >flag",
  "exec 3<>o; echo record >&3 || echo ok >flag",
  "{ echo record >&3 || echo ok >flag; } 3>o",
  "exec 3>>o; echo record >&3 || echo ok >flag; exec 3>&-",
  "exec 3>o; exec 4>&3; exec 3>&-; echo record >&4 || echo ok >flag; exec 4>&-",
]) {
  test(`handled write failure preserves recovery: ${script}`, async t => {
    const fs = createMemoryFuseFileSystem({ maxFileBytes: 4 });
    const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/flag")), "ok\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  });
}

for (const operation of ["flush", "release"] as const) {
  test(`persistent output still surfaces a new ${operation} failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    const original = fs[operation]!.bind(fs);
    const failure = new Error(`${operation} failed`);
    let calls = 0;
    t.mock.method(fs, operation, async (...[ino, handle]: Parameters<typeof fs.release>) => {
      await original(ino, handle);
      calls++;
      throw failure;
    }, {});
    const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());
    await assert.rejects(shell.exec("exec 3>o; echo ok >&3"), error => error === failure);
    assert.equal(calls, 1);
  });
}

test("handled write failure does not hide a new release failure", async t => {
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 4 });
  const write = fs.write!.bind(fs);
  const release = fs.release.bind(fs);
  let failedInode: Parameters<typeof write>[0] | undefined;
  const failure = new Error("release failed after write");
  let closes = 0;
  t.mock.method(fs, "write", async (...args: Parameters<typeof write>) => {
    try { return await write(...args); }
    catch (error) { failedInode = args[0]; throw error; }
  }, {});
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    await release(...args);
    if (args[0] === failedInode) { closes++; throw failure; }
  });
  const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("exec 3>o; echo record >&3 || echo ok >flag"), error => error === failure);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/flag")), "ok\n");
  assert.equal(closes, 1);
});

test("a command can report its own persistent write failure", async t => {
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 4 });
  const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  shell.register({ name: "writer", async execute(context) {
    try { await context.stdout.write(new TextEncoder().encode("record\n")); }
    catch {
      await context.stderr.write(new TextEncoder().encode("writer: write failed\n"));
      return { exitCode: 7 };
    }
    return { exitCode: 0 };
  } });
  const result = await shell.exec("exec 3>o; writer >&3 || { echo ok >flag; exit 7; }");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/flag")), "ok\n");
  assert.equal(result.exitCode, 7);
  assert.equal(result.stderr, "writer: write failed\n");
});

test("an unrelated failure does not acknowledge an ignored write error", async t => {
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 4 });
  const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  shell.register({ name: "ignore", async execute(context) {
    try { await context.stdout.write(new TextEncoder().encode("record\n")); } catch {}
    return { exitCode: 0 };
  } });
  shell.register({ name: "refuse", execute() { return { exitCode: 1 }; } });
  await assert.rejects(shell.exec("exec 3>o; ignore >&3; refuse; :"), { code: "EFBIG" });
});
