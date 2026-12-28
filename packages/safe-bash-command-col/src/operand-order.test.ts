import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColCommand } from "./index.js";
import optionCases from "./options-cases.json" with { type: "json" };

async function run(args: string[], posix: string | undefined) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand().execute({
    command: "col", args, cwd: "/", fs: createMemoryFuseFileSystem(),
    env: { LC_ALL: "C.UTF-8", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) },
    signal: new AbortController().signal, stdin: toByteSource("abc\n"),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded util-linux 2.39.3 behavior: even an empty POSIXLY_CORRECT stops
// option scanning at the first operand; col accepts no operands.
const badUsage = { exitCode: 1, stdout: "", stderr: "col: bad usage\nTry 'col --help' for more information.\n" };

for (const posix of ["1", "", undefined]) {
  for (const option of ["--help", "--version", "--bad"]) {
    test(`col trailing ${option}: POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      const result = await run(["file", option], posix);
      if (posix !== undefined) assert.deepEqual(result, badUsage);
      else {
        const { exitCode, stdout, stderr } = optionCases.find(({ args }) => args[0] === option)!;
        assert.deepEqual(result, { exitCode, stdout, stderr });
      }
    });
  }

  for (const option of ["--help", "--version"]) {
    test(`col leading ${option}: POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      const { exitCode, stdout, stderr } = optionCases.find(({ args }) => args[0] === option)!;
      assert.deepEqual(await run([option, "file", "--bad"], posix), { exitCode, stdout, stderr });
    });
  }

  test(`col operand rejection: POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
    for (const args of [["file"], ["file", "-x"], ["--", "file", "--help"]]) {
      assert.deepEqual(await run(args, posix), badUsage);
    }
  });
}
