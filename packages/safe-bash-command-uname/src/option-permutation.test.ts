import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

async function runUname(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const cmd = createUnameCommand();
  const result = await cmd.execute({
    command: "uname",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs,
    stdin: createBytePipe().readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  const readAll = async (src: typeof stdoutPipe.readable) => {
    const chunks: Uint8Array[] = [];
    for await (const c of src) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };
  return {
    exitCode: result.exitCode,
    stdout: await readAll(stdoutPipe.readable),
    stderr: await readAll(stderrPipe.readable),
  };
}

// GNU coreutils 9.7 getopt_long scans options past operands by default.
for (const option of ["--help", "--version"]) {
  test(`uname handles ${option} after operands`, async () => {
    const expected = await runUname([option]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: uname" : "uname ("));
    for (const operand of ["extra", "-", ""]) {
      assert.deepEqual(await runUname([operand, "-s", "second", option]), expected);
    }
  });
}

test("uname retains the first operand error after parsing ordinary options", async () => {
  for (const args of [["extra"], ["extra", "-s", "second"], ["-s", "extra"], ["", "-s"]]) {
    assert.deepEqual(await runUname(args), {
      exitCode: 1,
      stdout: "",
      stderr: `uname: extra operand '${args.find(arg => arg !== "-s")}'\nTry 'uname --help' for more information.\n`,
    });
  }
});

test("uname reports invalid options after operands", async () => {
  for (const args of [["extra", "-z"], ["extra", "--bogus"]]) {
    assert.deepEqual(await runUname(args), await runUname(args.slice(1)));
  }
});

test("uname stops option parsing at -- or a POSIXLY_CORRECT operand", async () => {
  for (const args of [["extra", "--", "--help"], ["--", "extra", "--help"]]) {
    assert.deepEqual(await runUname(args), await runUname(["extra"]));
  }
  for (const POSIXLY_CORRECT of ["1", ""]) {
    assert.deepEqual(await runUname(["extra", "--help"], { POSIXLY_CORRECT }), await runUname(["extra"]));
    assert.deepEqual(await runUname(["--help", "extra"], { POSIXLY_CORRECT }), await runUname(["--help"]));
  }
  assert.deepEqual(await runUname(["-s", "--"]), { exitCode: 0, stdout: "Linux\n", stderr: "" });
});
