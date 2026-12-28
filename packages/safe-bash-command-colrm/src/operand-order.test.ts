import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createColrmCommand } from "./index.js";

async function run(args: string[], posix: string | undefined, chunkSize = 4096) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColrmCommand().execute({
    command: "colrm", args, cwd: "/", fs: createMemoryFuseFileSystem(),
    env: { LC_ALL: "C.UTF-8", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) },
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      const bytes = Buffer.from("abcdef\n");
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded util-linux 2.39.3 results: POSIXLY_CORRECT stops option scanning
// at the first operand, and colrm ignores operands after its two columns.
for (const posix of ["1", "", undefined]) {
  for (const chunkSize of [1, 4096]) {
    test(`colrm operand ordering: POSIXLY_CORRECT=${JSON.stringify(posix)}, chunks=${chunkSize}`, async () => {
      const filtered = { exitCode: 0, stdout: "adef\n", stderr: "" };
      for (const args of [["2", "3"], ["+2", "+3", "ignored"]]) {
        assert.deepEqual(await run(args, posix, chunkSize), filtered);
      }
    });
    for (const option of ["--help", "--version", "--bad"]) {
      test(`colrm trailing ${option}: POSIXLY_CORRECT=${JSON.stringify(posix)}, chunks=${chunkSize}`, async () => {
        const result = await run(["2", "3", option], posix, chunkSize);
        if (posix !== undefined) assert.deepEqual(result, { exitCode: 0, stdout: "adef\n", stderr: "" });
        else if (option === "--bad") {
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /unrecognized option '--bad'/u);
        } else assert.deepEqual(result, await run([option], posix, chunkSize));
      });
    }
  }

  for (const option of ["--help", "--version"]) {
    test(`colrm leading ${option}: POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      const result = await run([option, "2", "3", "--bad"], posix);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.startsWith(option === "--help" ? "Usage: colrm " : "colrm (safe-bash"));
      assert.deepEqual(result, await run([option], posix));
    });
  }
}
