import assert from "node:assert/strict";
import test from "node:test";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createPatchCommand } from "./index.js";
import { contents, filesystem, run } from "./helpers.test.js";

// Recorded GNU patch 2.8.1 -t -T results, LC_ALL=C. January and July use
// different seasonal offsets in New York and Chatham; fractions stay exact.
const references = [
  ["America/New_York", 1705340096123456789n, 1721065557123456789n],
  ["Asia/Kathmandu", 1705301396123456789n, 1721030457123456789n],
  ["Pacific/Chatham", 1705272596123456789n, 1721005257123456789n],
  ["UTC", 1705322096123456789n, 1721051157123456789n],
] as const;

for (const form of ["iso", "iso-spaced", "traditional", "explicit", "utc"] as const) {
  for (const force of [false, true]) {
    test(`${form} timestamps reuse one command across context timezones${force ? " with --force" : ""}`, async t => {
      const command = createPatchCommand();
      const ambient = process.env.TZ;
      for (const [tz, localOld, localNew] of references) {
        await t.test(tz, async () => {
          const utc = form === "explicit" || form === "utc";
          const oldTime = utc ? references[3][1] : localOld;
          const newTime = utc ? references[3][2] : localNew;
          const oldNs = form === "traditional" ? oldTime - 123456789n : oldTime;
          const newNs = form === "traditional" ? newTime - 123456789n : newTime;
          const suffix = form === "explicit" ? " +0000" : "";
          const space = form === "iso-spaced" ? "  " : " ";
          const oldHeader = form === "traditional" ? "Mon Jan 15 12:34:56 2024" : `2024-01-15${space}12:34:56.123456789${suffix}`;
          const newHeader = form === "traditional" ? "Mon Jul 15 13:45:57 2024" : `2024-07-15${space}13:45:57.123456789${suffix}`;
          const fs = await filesystem({ target: "old\n" });
          const entry = await resolveFusePath(fs, "/work/target");
          await fs.setattr!(entry.ino, { mtimeNs: oldNs + (force ? 1n : 0n) });
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const env = Object.freeze({ TZ: tz });
          const result = await command.execute({
            command: "patch", args: ["-t", form === "utc" ? "-Z" : "-T", ...(force ? ["--force"] : [])],
            fs, cwd: "/work", env, signal: new AbortController().signal,
            stdin: toByteSource(`--- target\t${oldHeader}\n+++ target\t${newHeader}\n@@ -1 +1 @@\n-old\n+new\n`),
            stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(Buffer.concat(stdout).toString(), "patching file target\n");
          assert.equal(Buffer.concat(stderr).toString(), "");
          const stat = (await resolveFusePath(fs, "/work/target")).attr;
          assert.equal(stat.mtimeNs, newNs);
          assert.equal(stat.atimeNs, newNs);
          assert.equal(await contents(fs, "target"), "new\n");
          assert.equal(process.env.TZ, ambient);
        });
      }
    });
  }
}

for (const tz of [undefined, "America/New_York"]) {
  test(`-T ${tz ?? "defaults to UTC"} keeps the exact original-time check`, async () => {
    const fs = await filesystem({ target: "old\n" });
    const entry = await resolveFusePath(fs, "/work/target");
    const oldNs = tz ? references[0][1] : references[3][1];
    const newNs = tz ? references[0][2] : references[3][2];
    // The local case differs by one nanosecond, so it must refuse to set time.
    await fs.setattr!(entry.ino, { mtimeNs: oldNs + (tz ? 1n : 0n) });
    const result = await run("patch", ["-T"], { fs, env: tz ? { TZ: tz } : {}, input:
      "--- target\t2024-01-15 12:34:56.123456789\n+++ target\t2024-07-15 13:45:57.123456789\n@@ -1 +1 @@\n-old\n+new\n",
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `patching file target\n${tz ? "Not setting time of file target (time mismatch)\n" : ""}`);
    const stat = (await resolveFusePath(fs, "/work/target")).attr;
    if (tz) assert.notEqual(stat.mtimeNs, newNs);
    else assert.equal(stat.mtimeNs, newNs);
    assert.equal(await contents(fs, "target"), "new\n");
  });
}
