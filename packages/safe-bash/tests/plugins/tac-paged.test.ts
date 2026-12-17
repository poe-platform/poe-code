import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

test("published tac preserves partial output at a regex work limit", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/", env: { LC_ALL: "C.UTF-8" } })
    .use(tacCommands({ limits: { maxSteps: 18000 } }));
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("a".repeat(16383) + "é文💜b\nc");
  shell.register({ name: "emit-input", async execute(context) {
    for (let offset = 0; offset < input.length; offset += 509) await context.stdout.write(input.subarray(offset, offset + 509));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("emit-input | tac -r");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "c");
  assert.equal(result.stderr, "tac: EFBIG: regex work limit exceeded\n");
});

test("published tac reverses 8 KiB ASCII in UTF-8 without scratch storage", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" }, limits: { maxMemoryBytes: 1024 * 1024 } })
    .use(tacCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("a\nb\n".repeat(2048));
  shell.register({ name: "emit-input", async execute(context) {
    await context.stdout.write(input);
    return { exitCode: 0 };
  } });
  const opened = t.mock.fn(fs.createAnonymous!.bind(fs));
  fs.createAnonymous = opened;
  const result = await shell.exec("emit-input | tac -r");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "b\na\n".repeat(2048));
  assert.equal(opened.mock.callCount(), 0);
});

test("published tac spills piped UTF-8 input within the shell memory budget", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" }, limits: { maxMemoryBytes: 1024 * 1024 } })
    .use(tacCommands());
  t.after(() => shell.dispose());
  const body = "é😀".repeat(5600);
  const input = new TextEncoder().encode("first::" + body + "::last");
  await writeFuseFile(fs, "/input", input);
  shell.register({ name: "emit-input", async execute(context) {
    await context.stdout.write(input);
    return { exitCode: 0 };
  } });
  const opened = t.mock.fn(fs.createAnonymous!.bind(fs));
  fs.createAnonymous = opened;
  const released = t.mock.method(fs, "release");
  const result = await shell.exec("emit-input | tac -rs '::' > /output");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "last" + body + "::first::");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  assert.equal(opened.mock.callCount(), 1);
  const scratch = await opened.mock.calls[0]!.result;
  assert.ok(scratch);
  assert.equal(released.mock.calls.filter(call => call.arguments[1] === scratch.fh).length, 1);
});
