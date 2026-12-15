import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { evalSyncCmp } from "./index.js";
import { run } from "./test-helpers.js";

// GNU diffutils 3.12 parses signed counts and rejects negative results, so
// negative zero is valid in byte limits and both forms of initial skips.
for (const value of ["0", "+0", "-0", "-00", "-0x0", "-0KiB", " \t-0"]) {
  test(`zero byte limit ${JSON.stringify(value)} compares no bytes`, async () => {
    assert.deepEqual(await run(["-n", value, "left", "right"], Buffer.from("a"), Buffer.from("b")), {
      exitCode: 0, stdout: "", stderr: "",
    });
  });
  test(`zero skip ${JSON.stringify(value)} preserves the first difference`, async () => {
    for (const args of [["-i", `${value}:${value}`, "left", "right"], ["--", "left", "right", value, value]]) {
      assert.deepEqual(await run(args, Buffer.from("a"), Buffer.from("b")), {
        exitCode: 1, stdout: "left right differ: char 1, line 1\n", stderr: "",
      });
    }
  });
}

test("negative-zero byte limit opens inputs without reading stdin", async () => {
  const stdin = { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { assert.fail("zero limit must not read stdin"); } };
  assert.deepEqual(await run(["--bytes=-0", "left", "-"], undefined, undefined, { stdin }), {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.deepEqual(await run(["-n-0", "missing", "-"], undefined, undefined, { stdin }), {
    exitCode: 2, stdout: "", stderr: "cmp: missing: No such file or directory\n",
  });
});

test("negative nonzero and malformed signed counts fail before opening inputs", async () => {
  const fs = { ...createMemoryFuseFileSystem(), async lookup(): Promise<never> { assert.fail("invalid count must not open inputs"); } };
  for (const value of ["-1", "-01", "-0x1", "-1K", "-9223372036854775809", "-", "-K", "-+0", "--0", "-0x", "-0bad"]) {
    for (const option of ["bytes", "ignore-initial"]) {
      assert.deepEqual(await run([`--${option}=${value}`, "left", "right"], undefined, undefined, { fs }), {
        exitCode: 2, stdout: "", stderr: `cmp: invalid --${option} value '${value}'\ncmp: Try 'cmp --help' for more information.\n`,
      });
    }
  }
});

test("synchronous cmp shares signed-zero parsing", () => {
  const left = Buffer.from("a"), right = Buffer.from("b");
  assert.equal(evalSyncCmp(right, ["-n", "-0", "left", "-"], () => left), "");
  assert.equal(evalSyncCmp(left, ["-i-0", "left", "-"], () => left), "");
  assert.equal(evalSyncCmp(right, ["-n", "-1", "left", "-"], () => left), undefined);
});
