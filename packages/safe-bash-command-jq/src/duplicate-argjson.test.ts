import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { run } from "./test-helpers.js";

for (const fileArgs of [[], ["--rawfile", "z", "/z"]]) {
  const route = fileArgs.length ? "file variables" : "synchronous";
  for (const first of [["--arg", "x", "first"], ["--argjson", "x", '"first"']]) {
    for (const duplicate of ["invalid", '{"replacement":true}']) {
      test(`jq keeps ${first[0]} before duplicate --argjson ${duplicate} (${route})`, async () => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/z", new Uint8Array());
        const result = await run(["-nc", ...first, "--argjson", "x", duplicate, "$x", ...fileArgs], "", {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, '"first"\n');
        assert.equal(result.stderr, "");
      });
    }
  }

  test(`jq does not charge retained values for duplicate --argjson (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/z", new Uint8Array());
    const duplicates = Array.from({ length: 20 }, () => ["--argjson", "x", '"replacement"']).flat();
    const result = await run(["-nc", "--arg", "x", "first", ...duplicates, "$x", ...fileArgs], "", {
      limits: { maxValueBytes: 64, maxSteps: 1000 },
    }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '"first"\n');
    assert.equal(result.stderr, "");
  });

  for (const [limit, value, json] of [
    ["maxSteps", 50, JSON.stringify(Array(40).fill(0))],
    ["maxValueBytes", 64, JSON.stringify("a".repeat(62))],
  ] as const) {
    test(`jq skips duplicate JSON work but bounds new values with ${limit} (${route})`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/z", new Uint8Array());
      const options = { limits: { [limit]: value } };
      const duplicate = await run(["-nc", "--arg", "x", "first", "--argjson", "x", json, "$x", ...fileArgs], "", options, { fs });
      assert.equal(duplicate.exitCode, 0, duplicate.stderr);
      assert.equal(duplicate.stdout, '"first"\n');
      const unique = await run(["-nc", "--argjson", "x", json, "$x", ...fileArgs], "", options, { fs });
      assert.notEqual(unique.exitCode, 0);
      assert.equal(unique.stdout, "");
      assert.equal(unique.stderr, `jq: ${limit} limit exceeded\n`);
    });
  }

  for (const limits of [{ maxInputBytes: 30 }, { maxCollectionSize: 7 }]) {
    test(`jq includes duplicate arguments in ${JSON.stringify(limits)} (${route})`, async () => {
      const result = await run(["-nc", "--arg", "x", "first", "--argjson", "x", "invalid", "$x", ...fileArgs], "", { limits });
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `jq: ${Object.keys(limits)[0]} limit exceeded\n`);
    });
  }
}
