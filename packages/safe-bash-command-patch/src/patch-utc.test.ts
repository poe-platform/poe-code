import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { contents, filesystem, run } from "./helpers.test.js";

if (process.env.TZ !== "America/New_York") {
  test("-Z uses UTC on a non-UTC host", () => {
    const child = spawnSync(process.execPath, ["--import", "tsx", "--test", fileURLToPath(import.meta.url)], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, TZ: "America/New_York" }, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
  });
} else {
  // GNU patch -t -Z: winter original and summer replacement, including fractions.
  const cases = [
    ["traditional", "Mon Jan 15 12:34:56 2024", "Mon Jul 15 13:45:57 2024", 0n],
    ["ISO", "2024-01-15 12:34:56.123456789", "2024-07-15 13:45:57.123456789", 123456789n],
    ["ISO T", "2024-01-15T12:34:56.123456789", "2024-07-15T13:45:57.123456789", 123456789n],
    ["explicit UTC", "Mon Jan 15 12:34:56 2024 UTC", "Mon Jul 15 13:45:57 2024 UTC", 0n],
    ["explicit offset", "Mon Jan 15 13:34:56 +0100 2024", "Mon Jul 15 09:45:57 -0400 2024", 0n],
    ["named zone", "Mon Jan 15 07:34:56 EST 2024", "Mon Jul 15 09:45:57 EDT 2024", 0n],
    ["hour offset", "Mon Jan 15 13:34:56 +01 2024", "Mon Jul 15 09:45:57 -04 2024", 0n],
    ["ISO offset", "2024-01-15 13:34:56.123456789 +0100", "2024-07-15 09:45:57.123456789 -0400", 123456789n],
    ["ISO Z", "2024-01-15T12:34:56.123456789Z", "2024-07-15T13:45:57.123456789Z", 123456789n],
    ["ISO colon offset", "2024-01-15T13:34:56.123456789+01:00", "2024-07-15T09:45:57.123456789-04:00", 123456789n],
  ] as const;
  for (const [name, oldDate, newDate, nanos] of cases) {
    for (const TZ of ["UTC", "Asia/Kathmandu"]) {
      for (const force of [false, true]) {
        test(`-Z ${name}, context TZ=${TZ}, force=${force}`, async () => {
          assert.equal(new Date("2024-01-15T12:34:56Z").getTimezoneOffset(), 300);
          const fs = await filesystem({ target: "old\n" });
          const entry = await resolveFusePath(fs, "/work/target");
          await fs.setattr!(entry.ino, { mtimeNs: 1705322096000000000n + nanos });
          const actual = await run("patch", ["-t", "-Z", ...(force ? ["--force"] : [])], {
            fs, env: { TZ }, input: `--- target\t${oldDate}\n+++ target\t${newDate}\n@@ -1 +1 @@\n-old\n+new\n`,
          });
          assert.equal(actual.exitCode, 0);
          assert.equal(actual.stderr, "");
          assert.equal(actual.stdout, "patching file target\n");
          const stat = (await resolveFusePath(fs, "/work/target")).attr;
          assert.equal(stat.mtimeNs, 1721051157000000000n + nanos);
          assert.equal(stat.atimeNs, 1721051157000000000n + nanos);
          assert.equal(await contents(fs, "target"), "new\n");
        });
      }
    }
  }
}
