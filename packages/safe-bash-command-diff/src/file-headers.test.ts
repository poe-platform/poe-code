import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystem, run } from "./helpers.test-support.js";

// GNU diffutils 3.10, LC_ALL=C TZ=UTC: timestamps retain all nine fractional digits.
for (const buffered of [false, true]) for (const format of ["-u", "-c"]) {
  test(`${format} file headers preserve names and nanosecond mtimes, buffered=${buffered}`, async () => {
    const core = await filesystem({ old: "old\n", new: "new\n" });
    const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, mtimeNs: 1_700_000_000_123_456_789n } };
    } };
    const args = [format, "-I", "^NEVER$"];
    const first = format === "-u" ? "---" : "***", second = format === "-u" ? "+++" : "---";
    const date = "2023-11-14 22:13:20.123456789 +0000";
    const body = format === "-u" ? "@@ -1 +1 @@\n-old\n+new\n" : "***************\n*** 1 ****\n! old\n--- 1 ----\n! new\n";
    const actual = await run("diff", [...args, "old", "new"], { fs, buffered });
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.stderr, "");
    assert.equal(actual.stdout, `${first} old\t${date}\n${second} new\t${date}\n${body}`);
    const labeled = await run("diff", [...args, "--label=BEFORE", "--label=AFTER", "old", "new"], { fs, buffered });
    assert.equal(labeled.exitCode, 1);
    assert.equal(labeled.stderr, "");
    assert.equal(labeled.stdout, `${first} BEFORE\n${second} AFTER\n${body}`);
    const same = await run("diff", [...args, "old", "old"], { fs, buffered });
    assert.equal(same.exitCode, 0);
    assert.equal(same.stdout, "");
    assert.equal(same.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/old")), "old\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/new")), "new\n");
  });

  test(`${format} missing operands retain requested names and epoch timestamps, buffered=${buffered}`, async () => {
    const core = await filesystem({ present: "new\n" });
    const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, mtimeNs: -1n } };
    } };
    const first = format === "-u" ? "---" : "***", second = format === "-u" ? "+++" : "---";
    const missing = "missing\t1970-01-01 00:00:00.000000000 +0000";
    const present = "present\t1969-12-31 23:59:59.999999999 +0000";
    for (const reverse of [false, true]) {
      const actual = await run("diff", [format, "-N", "-I", "^NEVER$", ...(reverse ? ["present", "missing"] : ["missing", "present"])], { fs, buffered });
      const body = format === "-u"
        ? reverse ? "@@ -1 +0,0 @@\n-new\n" : "@@ -0,0 +1 @@\n+new\n"
        : reverse ? "***************\n*** 1 ****\n- new\n--- 0 ----\n" : "***************\n*** 0 ****\n--- 1 ----\n+ new\n";
      assert.equal(actual.exitCode, 1);
      assert.equal(actual.stderr, "");
      assert.equal(actual.stdout, `${first} ${reverse ? present : missing}\n${second} ${reverse ? missing : present}\n${body}`);
    }
    await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
  });
}
