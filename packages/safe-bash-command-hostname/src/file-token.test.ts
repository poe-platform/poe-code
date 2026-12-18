import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createHostnameCommand } from "./index.js";

function context(args: string[]): CommandContext {
  return {
    command: "hostname", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable, stdout: createBytePipe().writable,
    stderr: createBytePipe().writable, signal: new AbortController().signal, registerCleanup() {},
  };
}

// GNU inetutils 2.5 parse_file selects the first whitespace-delimited name.
for (const content of [
  "one two\n", "one\ttwo\n", " \t\r\n\n# comment\n  # another comment\n\tone two\nignored\n",
  "one\rtwo", "one\vtwo", "one\ftwo", "one", "one # comment\n", "one#comment\n",
]) {
  test(`file setter persists the first hostname token: ${JSON.stringify(content)}`, async () => {
    const ctx = context(["-F", "/name"]);
    await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode(content));
    assert.deepEqual(await createHostnameCommand({ allowSet: true }).execute(ctx), { exitCode: 0 });
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "one\n");
  });
}

test("file setter reads the current virtual file on every invocation", async () => {
  const ctx = context(["-F", "/name"]);
  const command = createHostnameCommand({ allowSet: true });
  for (const name of ["one", "two"]) {
    await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode(`${name}\tignored\n`));
    assert.deepEqual(await command.execute(ctx), { exitCode: 0 });
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), `${name}\n`);
  }
});

test("bare hostname operands retain embedded whitespace", async () => {
  const ctx = context(["one two"]);
  assert.deepEqual(await createHostnameCommand({ allowSet: true }).execute(ctx), { exitCode: 0 });
  assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "one two\n");
});

test("file setter preserves output budget failures", async () => {
  const ctx = context(["-F", "/name"]);
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("one two\n"));
  const error = new Error("output budget exceeded");
  bindFileOutputBudget(ctx, () => ({ async write() { throw error; } }));
  await assert.rejects(async () => createHostnameCommand({ allowSet: true }).execute(ctx), value => value === error);
});
