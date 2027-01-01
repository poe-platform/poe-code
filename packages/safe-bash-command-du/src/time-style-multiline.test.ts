import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadata, run } from "./test-helpers.js";

// GNU du 9.4 recordings: only custom TIME_STYLE values that start with '+'
// lose the first LF and everything after it. CLI formats keep all bytes.
const formats = [
  ["+first\nsecond", "first", "first\nsecond"],
  ["+%s.%N\nignored", "1580515200.987654321", "1580515200.987654321\nignored"],
  ["+\nsecond", "", "\nsecond"],
] as const;

for (const TZ of ["UTC", "America/New_York"]) {
  test(`du applies the first custom environment format in ${TZ}`, async t => {
    const backing = createMemoryFuseFileSystem();
    try {
      const path = "/proc/self/fd/3";
      const content = new Uint8Array(1025).fill(65);
      await mkdirFusePath(backing, "/proc/self/fd", { recursive: true });
      await writeFuseFile(backing, path, content);
      const fs = metadata(backing, stat => ({ ...stat,
        mtimeNs: 1_580_515_200_987_654_321n, atimeNs: 1_577_836_800_123_456_789n }));
      for (const [style, first, full] of formats) {
        for (const route of ["environment", "cli", "override"] as const) {
          await t.test(`${route}: ${JSON.stringify(style)}`, async () => {
            const before = await statFusePath(backing, path);
            const env = Object.freeze({ TZ, LC_ALL: "C",
              ...(route === "environment" ? { TIME_STYLE: style }
                : route === "override" ? { TIME_STYLE: "+unused\nignored" } : {}) });
            const args = Object.freeze(["-L", "-b", "--time",
              ...(route === "environment" ? [] : ["--time-style", style]), path]);
            const originalEnv = { ...env }, originalArgs = [...args];
            const stdout: Uint8Array[] = [];
            const result = await run(args, {}, { fs, env,
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
            assert.equal(result.exitCode, 0);
            assert.equal(result.stderr, "");
            assert.deepEqual(Buffer.concat(stdout), Buffer.from(`1025\t${route === "environment" ? first : full}\t${path}\n`));
            assert.deepEqual(env, originalEnv);
            assert.deepEqual(args, originalArgs);
            assert.deepEqual(await statFusePath(backing, path), before);
            assert.deepEqual(await readFuseFile(backing, path), content);
          });
        }
      }
    } finally { await backing.destroy(); }
  });
}
