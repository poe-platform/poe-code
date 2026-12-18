import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, createNcalCommand } from "./index.js";

async function run(args: readonly string[], maxArgumentBytes: number, ncal = false) {
  let stdout = "", stderr = "";
  const command = (ncal ? createNcalCommand : createCalCommand)({ limits: { maxArgumentBytes } });
  const result = await command.execute({
    command: command.name, args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const [name, args, bytes] of [
  ["ASCII", ["a"], 1],
  ["two-byte code point", ["é"], 2],
  ["three-byte code point", ["中"], 3],
  ["supplementary code point", ["😀"], 4],
  ["lone high surrogate", ["\ud800"], 3],
  ["lone low surrogate", ["\udc00"], 3],
  ["surrogates in separate arguments", ["\ud800", "\udc00"], 6],
  ["mixed code points", ["aé中😀\ud800"], 13],
] as const) {
  test(`cal counts ${name} as UTF-8 before displaying help`, async () => {
    const exact = await run(["--help", ...args], 6 + bytes);
    assert.equal(exact.exitCode, 0);
    assert.equal(exact.stderr, "");
    assert.ok(exact.stdout.startsWith("Usage:\n"));
    assert.deepEqual(await run(["--help", ...args], 5 + bytes), {
      exitCode: 1, stdout: "", stderr: "cal: argument list too long\n",
    });
  });
}

test("cal rejects excess UTF-8 bytes before parsing historical options", async () => {
  assert.deepEqual(await run(["--reform=invalid", "é"], 17), {
    exitCode: 1, stdout: "", stderr: "cal: argument list too long\n",
  });
});

test("ncal shares the argument byte limit", async () => {
  assert.deepEqual(await run(["--help", "😀"], 9, true), {
    exitCode: 1, stdout: "", stderr: "cal: argument list too long\n",
  });
});

test("unlimited arguments still allow help", async () => {
  const result = await run(["--help", "😀é\ud800"], Infinity);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("Usage:\n"));
});
