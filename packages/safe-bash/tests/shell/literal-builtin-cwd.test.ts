import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const command of [":", "echo ok", "shift", "set -- ok", "let x+=1", "export x=ok"]) {
  test(`literal builtin keeps cwd requests constant: ${command}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    let paths = 0;
    const { getpath } = fs;
    fs.getpath = (...args) => { paths++; return getpath!(...args); };
    const counts: number[] = [];
    for (const iterations of [1, 16, 100]) {
      paths = 0;
      const result = await shell.exec(`set -- {1..100}; for i in {1..${iterations}}; do ${command}; done`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, command === "echo ok" ? "ok\n".repeat(iterations) : "", ""]);
      counts.push(paths);
    }
    assert.ok(counts[0]! > 0, "the initial directory is pinned");
    assert.deepEqual(counts, [counts[0], counts[0], counts[0]]);
  });
}

for (const [source, expected] of [
  ["echo() { say \"$(<note)\"; }; relocate; echo ok", "original\n"],
  ["relocate; echo ok >note; say \"$(<note)\"", "ok\n"],
  ["relocate; echo *", "note\n"],
  ["relocate; set -- *; say \"$@\"", "note\n"],
  ["relocate; echo \"$(<note)\"", "original\n"],
  ["relocate; echo \"${missing:-$(<note)}\"", "original\n"],
  ["relocate; export x=$(<note); say \"$x\"", "original\n"],
  ["a=(7 99); indirect='a[$(<index)]'; relocate; let x=indirect; say \"$x\"", "7\n"],
] as const) {
  test(`literal builtin deferral preserves renamed cwd: ${source}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/note", new TextEncoder().encode("original"));
    if (source.includes("indirect")) await writeFuseFile(fs, "/work/index", new TextEncoder().encode("0"));
    shell.commands.register({ name: "relocate", async execute() {
      await renameFusePath(fs, "/work", "/moved");
      await mkdirFusePath(fs, "/work");
      await writeFuseFile(fs, "/work/replacement", new TextEncoder().encode("wrong"));
      return { exitCode: 0 };
    } });
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
  });
}

test("middleware sees the renamed directory before a literal builtin", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  const seen: string[] = [];
  shell.use(async (command, next) => {
    seen.push(command.cwd);
    const result = await next();
    if (seen.length === 1) await renameFusePath(fs, "/work", "/moved");
    return result;
  });
  const result = await shell.exec("set -- one two; shift; export x=ok; let x=1");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(seen, ["/work", "/moved", "/moved", "/moved"]);
});

test("a registered echo override sees the renamed directory", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  const seen: string[] = [];
  shell.register({ name: "echo", async execute(command) {
    seen.push(command.cwd);
    if (seen.length === 1) await renameFusePath(fs, "/work", "/moved");
    return { exitCode: 0 };
  } });
  const result = await shell.exec("echo ok; echo ok");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(seen, ["/work", "/moved"]);
});

test("an extension builtin override reads from the renamed directory", async context => {
  let calls = 0;
  const { fs, shell } = setup({ cwd: "/work", extensions: [{ name: "replace-shift", create: () => ({
    builtins: [{ name: "shift", replace: true, async execute(command) {
      calls++;
      return command.evaluate('say "$(<note)"');
    } }],
  }) }] });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/note", new TextEncoder().encode("original"));
  shell.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/note", new TextEncoder().encode("replacement"));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("relocate; shift; shift");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "original\noriginal\n", ""]);
  assert.equal(calls, 2);
});
