import { shellValueFromBytes } from "safe-bash-contracts/value";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDocxCommand, createDocxCommands } from "./index.js";

test("docx exposes grouped factories and rejects argument overflow before invoking the engine", async () => {
  let invoked = false;
  const engine = { async execute() { invoked = true; return { exitCode: 0 }; } };
  assert.equal(createDocxCommands({ engine }).length, 1);
  let guarded = false;
  const values = createCommandArguments(["é"], {
    assertOpen() {},
    reserve() {
      if (guarded) throw new Error("argument copied before admission");
      return { commit() {}, release() {} };
    }
  });
  guarded = true;
  const command = createDocxCommand({ engine, limits: { maxArgumentBytes: 1 } });
  await assert.rejects(Promise.resolve(command.execute({
    command: "docx", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  })), (error: unknown) => error instanceof Error && 'code' in error && error.code === "EFBIG");
  assert.equal(invoked, false);
});

for (const maxArgumentBytes of [Infinity, 2]) test("docx preserves raw arguments with one admitted copy", async () => {
  let copies = 0;
  let counting = false;
  const values = createCommandArguments([shellValueFromBytes(new Uint8Array([0xff, 0xfe]))], {
    assertOpen() {},
    reserve() {
      if (counting) copies++;
      return { commit() {}, release() {} };
    }
  });
  counting = true;
  const engine = { async execute(request: { args: readonly Uint8Array[] }) {
    assert.deepEqual(request.args, [new Uint8Array([0xff, 0xfe])]);
    return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
  } };
  const result = await createDocxCommand({ engine, limits: { maxArgumentBytes } }).execute({
    command: "docx", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal
  });
  assert.equal(result.exitCode, 0);
  assert.equal(copies, 1);
});


test("docx binary creation and editing pass only bytes to the shell sink", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createDocxCommand();
  const content = JSON.stringify({ version: 1, blocks: [{ kind: "paragraph", text: "Coast café 日本語" }] });
  const stdout = {
    async write(...args: [Uint8Array, ...unknown[]]) {
      calls.push(args);
      await writeFuseFile(fs, "/output", args[0], { flag: "a" });
    }
  };
  const calls: unknown[][] = [];
  try {
    for (const args of [
      ["create", "--content-json", content, "-o", "-"],
      ["text", "replace", "/source.docx", "--find", "Coast", "--with", "Harbor 🌊", "--all", "-o", "-"]
    ]) {
      calls.length = 0;
      await writeFuseFile(fs, "/output", new Uint8Array());
      const result = await command.execute({
        command: "docx", args, cwd: "/", env: {}, fs, stdin: toByteSource(""), stdout,
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        signal: new AbortController().signal
      });
      assert.equal(result.exitCode, 0);
      assert.ok(calls.length > 0);
      assert.deepEqual(calls.map(args => args.length), calls.map(() => 1));
      const bytes = await readFuseFile(fs, "/output");
      assert.deepEqual(bytes.slice(0, 4), Uint8Array.of(80, 75, 3, 4));
      await writeFuseFile(fs, "/source.docx", bytes);
    }
  } finally { await fs.destroy(); }
});
