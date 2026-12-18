import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncSplit } from "./index.js";
import { files, run } from "./test-helpers.js";

for (const failure of ["false", "throw"] as const) {
  for (const failedName of ["xaa", "xab"]) {
    test(`sync split terminates when ${failedName} writes then fails with ${failure}`, () => {
      const written = new Map<string, Uint8Array>();
      const calls: string[] = [];
      const error = new Error("write failed");
      assert.throws(() => evalSyncSplit(Buffer.from("a\nb\nc\n"), ["-l1"], undefined, (name, bytes) => {
        calls.push(name);
        written.set(name, bytes);
        if (name === failedName) {
          if (failure === "throw") throw error;
          return false;
        }
        return true;
      }), failure === "throw" ? (caught: unknown) => caught === error : { message: `split: failed to write '${failedName}'` });
      assert.deepEqual(calls, failedName === "xaa" ? ["xaa"] : ["xaa", "xab"]);
      assert.deepEqual(written.get("xaa"), Buffer.from("a\n"));
      if (failedName === "xab") assert.deepEqual(written.get("xab"), Buffer.from("b\n"));
    });
  }
}

test("sync split falls back before writing when output names are exhausted", () => {
  let writes = 0;
  const result = evalSyncSplit(Buffer.from("a\nb\n"), ["-l1", "--numeric-suffixes=99"], undefined, () => {
    writes++;
    return true;
  });
  assert.equal(result, undefined);
  assert.equal(writes, 0);
});

test("ordinary async split still writes each line once", async () => {
  const result = await run(["-l1"], "a\nb\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await files(result.fs), { xaa: "610a", xab: "620a" });
});
