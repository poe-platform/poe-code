import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

for (const [code, offset] of [["x", "c"], ["o", "14"], ["d", "12"]] as const) {
  const format = `1/1 "%02x" "end=%_A${code}\\n"`;

  test(`custom _A${code} suppresses the final record for an empty async source`, async () => {
    let pulls = 0, returns = 0;
    const result = await run(["-e", format], undefined, {}, {
      stdin: {
        [Symbol.asyncIterator]() {
          return {
            async next() { pulls++; return { done: true, value: undefined }; },
            async return() { returns++; return { done: true, value: undefined }; },
          };
        },
      },
      stdout: { async write() { assert.fail("empty input must not write a final record"); } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(pulls, 1);
    assert.equal(returns, 0, "completed input needs no iterator return");
  });

  for (const skip of [false, true]) {
    test(`custom _A${code} retains the final offset after ${skip ? "skipping all input" : "reading input"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", Buffer.alloc(12, 0x61));
      let completed = false;
      const result = await run(["-v", "-e", format, ...(skip ? ["-s", "20", "/input"] : [])], undefined, {}, {
        fs,
        stdin: (async function* () {
          yield Buffer.alloc(12, 0x61);
          completed = true;
        })(),
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdout, "hex").toString(), `${skip ? "" : "61".repeat(12)}end=${offset}\n`);
      assert.equal(completed, !skip);
    });
  }

  test(`custom _A${code} with -n0 does not acquire input`, async () => {
    const result = await run(["-n0", "-e", format], undefined, {}, {
      stdin: { [Symbol.asyncIterator]() { assert.fail("zero count must not acquire input"); } },
      stdout: { async write() { assert.fail("zero count must not write output"); } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  });
}

test("suppressed final addresses do not expand strings or spend output and work budgets", async () => {
  const result = await run(["-e", '1/1 "%02x" "end=%10000_Ax\\n"'], undefined, {
    limits: { maxOutputBytes: 1, maxWork: 1000, maxBufferedBytes: 100000 },
  }, {
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("suppressed final record must not reach output"); } },
  });
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
});

for (const [limits, diagnostic] of [
  [{ maxOutputBytes: 10 }, "output bytes limit"],
  [{ maxWork: 1000 }, "work limit"],
] as const) test(`nonempty final addresses retain the ${diagnostic}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a"));
  const result = await run(["-s", "1", "-e", '1/1 "%02x" "%10000_Ax\\n"', "/input"], undefined, { limits }, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(Buffer.from(result.stderr, "hex").toString().includes(diagnostic));
});

test("a count-limited custom dump returns its iterator and emits the final address", async () => {
  let returned = false;
  const result = await run(["-n", "1", "-e", '1/1 "%02x" "end=%_Ax\\n"'], undefined, {}, {
    stdin: (async function* () {
      try { yield Buffer.from("ab"); assert.fail("count limit must stop input"); }
      finally { returned = true; }
    })(),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdout, "hex").toString(), "61end=1\n");
  assert.equal(returned, true);
});
