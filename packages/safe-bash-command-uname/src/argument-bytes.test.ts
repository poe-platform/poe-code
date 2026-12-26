import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createBytePipe,
  createCommandArguments,
  shellValueFromBytes,
  type CommandArguments,
} from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

async function runUname(args: readonly string[] | CommandArguments, maxArgumentBytes: number) {
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const result = await createUnameCommand({ limits: { maxArgumentBytes } }).execute({
    command: "uname",
    ...("args" in args ? { args: args.args, argumentValues: args } : { args }),
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable,
    stdout: stdout.writable,
    stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  const read = async (pipe: typeof stdout) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of pipe.readable) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  };
  return { exitCode: result.exitCode, stdout: await read(stdout), stderr: await read(stderr) };
}

const budgetExceeded = { exitCode: 1, stdout: "", stderr: "uname: argument budget exceeded\n" };

test("uname counts owned bytes despite identical replacement-character text", async () => {
  const rawByte = createCommandArguments([shellValueFromBytes(Uint8Array.of(0xff))]);
  const replacement = createCommandArguments([shellValueFromBytes(Uint8Array.of(0xef, 0xbf, 0xbd))]);
  assert.deepEqual(rawByte.args, replacement.args);
  const operandError = {
    exitCode: 1, stdout: "",
    stderr: "uname: extra operand '�'\nTry 'uname --help' for more information.\n",
  };
  assert.deepEqual(await runUname(rawByte, 1), operandError);
  assert.deepEqual(await runUname(replacement, 1), budgetExceeded);
  assert.deepEqual(await runUname(replacement, 3), operandError);
});

test("uname preserves UTF-8 byte limits for legacy string arguments", async () => {
  for (const [operand, bytes] of [["é", 2], ["�", 3], ["😀", 4]] as const) {
    assert.deepEqual(await runUname([operand], bytes - 1), budgetExceeded);
    assert.deepEqual(await runUname([operand], bytes), {
      exitCode: 1, stdout: "",
      stderr: `uname: extra operand '${operand}'\nTry 'uname --help' for more information.\n`,
    });
  }
});

test("uname sums the bytes of every argument", async () => {
  const mixed = createCommandArguments(["-s", shellValueFromBytes(Uint8Array.of(0xff))]);
  assert.deepEqual(await runUname(mixed, 2), budgetExceeded);
  assert.deepEqual(await runUname(mixed, 3), {
    exitCode: 1, stdout: "",
    stderr: "uname: extra operand '�'\nTry 'uname --help' for more information.\n",
  });
  for (const args of [["-s", "-m"], createCommandArguments(["-s", "-m"])]) {
    assert.deepEqual(await runUname(args, 3), budgetExceeded);
    assert.deepEqual(await runUname(args, 4), { exitCode: 0, stdout: "Linux x86_64\n", stderr: "" });
  }
});
