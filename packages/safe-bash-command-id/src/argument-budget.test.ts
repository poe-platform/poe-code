import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

async function run(args: string[], maxArgumentBytes?: number) {
  let stdout = "", stderr = "";
  const command = createIdCommand({
    accounts: args.slice(1).map(user => ({ user, uid: 42, gid: 42 })),
    limits: maxArgumentBytes === undefined ? undefined : { maxArgumentBytes },
  });
  const result = await command.execute({
    command: "id", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

const rejected = { exitCode: 1, stdout: "", stderr: "id: argument budget exceeded\n" };

test("id rejects an oversized argument without encoding it", async t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.deepEqual(await run(["abcdefgh"], 1), rejected);
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== "abcdefgh"));
});

test("id stops counting once the argument allowance is exceeded", async t => {
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  assert.deepEqual(await run(["abcdefgh"], 1), rejected);
  assert.ok(codePointAt.mock.calls.length < 8);
});

test("id rejects a two-byte character at a one-byte cap", async () => {
  assert.deepEqual(await run(["é"], 1), rejected);
});

test("id counts exact UTF-8 bytes across arguments, including unmatched surrogates", async () => {
  for (const [users, bytes] of [
    [["abcd"], 4],
    [["é"], 2],
    [["中"], 3],
    [["😀"], 4],
    [["\ud800"], 3],
    [["\udc00"], 3],
    [["\ud800x"], 4],
    [["a", "é", "😀"], 7],
  ] as const) {
    const args = ["-u", ...users];
    assert.deepEqual(await run(args, bytes + 2), {
      exitCode: 0, stdout: "42\n".repeat(users.length), stderr: "",
    });
    assert.deepEqual(await run(args, bytes + 1), rejected);
  }
});

test("id keeps the unlimited argument default without encoding arguments", async t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const limit of [undefined, Infinity]) {
    assert.deepEqual(await run(["-u", "é😀"], limit), {
      exitCode: 0, stdout: "42\n", stderr: "",
    });
  }
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== "é😀"));
});
