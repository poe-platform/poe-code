import assert from "node:assert/strict";
import test from "node:test";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { contents, filesystem, run } from "./helpers.test.js";

// GNU patch -T/-Z preserves header precision and only sets time on an exact
// original-time match, unless --force bypasses that check.
for (const option of ["-T", "-Z"]) {
  for (const [fraction, nanos] of [["", 0n], [".123", 123000000n], [".123456789", 123456789n]] as const) {
    test(`${option} preserves ${fraction || "whole-second"} timestamps`, async () => {
      const fs = await filesystem({ target: "old\n" });
      const entry = await resolveFusePath(fs, "/work/target");
      await fs.setattr!(entry.ino, { mtimeNs: 1704067200000000000n + nanos });
      const actual = await run("patch", [option], { fs, env: { TZ: "Pacific/Chatham" }, input:
        `--- target\t2024-01-01 01:00:00${fraction} +0100\n+++ target\t2024-01-02 00:00:00${fraction} +0000\n@@ -1 +1 @@\n-old\n+new\n`,
      });
      assert.equal(actual.exitCode, 0);
      assert.equal(actual.stderr, "");
      assert.equal(actual.stdout, "patching file target\n");
      const stat = (await resolveFusePath(fs, "/work/target")).attr;
      assert.equal(stat.mtimeNs, 1704153600000000000n + nanos);
      assert.equal(stat.atimeNs, 1704153600000000000n + nanos);
      assert.equal(await contents(fs, "target"), "new\n");
    });
  }
}

for (const force of [false, true]) {
  test(`nanosecond mismatch ${force ? "is overridden by force" : "prevents setting time"}`, async () => {
    const fs = await filesystem({ target: "old\n" });
    const entry = await resolveFusePath(fs, "/work/target");
    await fs.setattr!(entry.ino, { mtimeNs: 1704067200123456788n });
    const actual = await run("patch", ["-Z", ...(force ? ["--force"] : [])], { fs, input:
      "--- target\t2024-01-01 00:00:00.123456789 +0000\n+++ target\t1969-12-31 23:59:59.987654321 +0000\n@@ -1 +1 @@\n-old\n+new\n",
    });
    assert.equal(actual.exitCode, 0);
    assert.equal(actual.stderr, "");
    assert.equal(actual.stdout, `patching file target\n${force ? "" : "Not setting time of file target (time mismatch)\n"}`);
    assert.equal(await contents(fs, "target"), "new\n");
    const stat = (await resolveFusePath(fs, "/work/target")).attr;
    if (force) assert.equal(stat.mtimeNs, -12345679n);
    else assert.notEqual(stat.mtimeNs, -12345679n);
  });
}
