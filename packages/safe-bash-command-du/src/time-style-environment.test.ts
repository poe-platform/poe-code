import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadata, run } from "./test-helpers.js";

// GNU du 9.4 reference: 1025 bytes, mtime 1580515200987654321ns, LC_ALL=C.
for (const [zone, date, minute, full] of [
  ["UTC", "2020-02-01", "2020-02-01 00:00", "2020-02-01 00:00:00.987654321 +0000"],
  ["America/New_York", "2020-01-31", "2020-01-31 19:00", "2020-01-31 19:00:00.987654321 -0500"],
] as const) {
  test(`du strips repeated environment posix prefixes in ${zone}`, async t => {
    const backing = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(backing, "/proc/self/fd", { recursive: true });
      await writeFuseFile(backing, "/proc/self/fd/3", new Uint8Array(1025));
      const fs = metadata(backing, stat => ({ ...stat, mtimeNs: 1_580_515_200_987_654_321n }));
      const args = ["-L", "-b", "--time"];
      const path = "/proc/self/fd/3";
      for (const prefix of ["posix-", "posix-posix-"]) {
        for (const [style, expected] of [
          ["full-iso", full], ["long-iso", minute], ["iso", date],
          ["+%s.%N", "1580515200.987654321"], ["+first\nsecond", "first\nsecond"],
        ]) {
          await t.test(`${prefix}${style}`, async () => {
            const env = { TZ: zone, LC_ALL: "C", TIME_STYLE: prefix + style };
            assert.deepEqual(await run([...args, path], {}, { fs, env }), {
              exitCode: 0, stdout: `1025\t${expected}\t${path}\n`, stderr: "",
            });
            const explicit = await run([...args, `--time-style=${prefix}${style}`, path], {}, { fs, env });
            assert.equal(explicit.exitCode, 1);
            assert.equal(explicit.stdout, "");
            assert.match(explicit.stderr, /invalid argument/u);
            assert.deepEqual(await run([...args, "--time-style=+%s.%N", path], {}, { fs, env }), {
              exitCode: 0, stdout: `1025\t1580515200.987654321\t${path}\n`, stderr: "",
            });
          });
        }
      }
      for (const style of ["posix-", "posix-posix-bogus", "posix-full-iso-extra", "xposix-iso"]) {
        const result = await run([...args, path], {}, { fs, env: { TZ: zone, LC_ALL: "C", TIME_STYLE: style } });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /invalid argument/u);
      }
    } finally { await backing.destroy(); }
  });
}
