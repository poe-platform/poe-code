import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

function createContext(args: readonly string[]) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "uname", args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr.push(bytes); } },
    signal: new AbortController().signal,
  };
  return { context, stdout, stderr };
}

for (const args of [[], ["--help"], ["--version"], ["--unknown"]]) {
  test(`uname ${args.join(" ")} preserves the owning budget refusal without output`, async () => {
    const { context, stdout, stderr } = createContext(args);
    const reason = { budget: "exhausted" };
    await assert.rejects(async () => createUnameCommand().execute({
      ...context,
      checkBudget() { throw reason; },
    }), error => error === reason);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
  });
}

test("uname checks the owning budget before reading arguments or reporting local quotas", async () => {
  const { context, stdout, stderr } = createContext(["--help"]);
  const reason = new Error("owning budget refused");
  await assert.rejects(async () => createUnameCommand({ limits: { maxArgumentBytes: 1 } }).execute({
    ...context,
    get args(): readonly string[] { return assert.fail("read arguments before budget admission"); },
    get argumentValues(): never { return assert.fail("read owned arguments before budget admission"); },
    checkBudget() { throw reason; },
  }), error => error === reason);
  assert.deepEqual(stdout, []);
  assert.deepEqual(stderr, []);
});

test("uname preabort takes precedence over the owning budget and argument reads", async () => {
  const { context, stdout, stderr } = createContext([]);
  const reason = { aborted: true };
  await assert.rejects(async () => createUnameCommand().execute({
    ...context,
    signal: AbortSignal.abort(reason),
    get args(): readonly string[] { return assert.fail("read arguments after abort"); },
    get argumentValues(): never { return assert.fail("read owned arguments after abort"); },
    checkBudget() { assert.fail("checked budget after abort"); },
  }), error => error === reason);
  assert.deepEqual(stdout, []);
  assert.deepEqual(stderr, []);
});

test("uname preserves virtual identity when the owning budget admits execution", async () => {
  const { context, stdout, stderr } = createContext(["-a"]);
  let admitted = false;
  const result = await createUnameCommand({ kernelName: "Virtual" }).execute({
    ...context,
    get args() { assert.ok(admitted); return context.args; },
    checkBudget() { admitted = true; },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(stdout).toString("utf8"),
    "Virtual sandbox 6.6.0-sandbox-vfs #1 SMP Sandbox VFS-ish/GNU x86_64 GNU/Linux\n");
  assert.deepEqual(stderr, []);
});
