import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// Recorded GNU du 9.4 results with LC_ALL=C and an ordinary 1025-byte file.
for (const [TZ, timestamp] of [["UTC", "2020-02-01 00:00"], ["America/New_York", "2020-01-31 19:00"]] as const) {
  test(`du uses long-iso only for the exact environment style locale in ${TZ}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const path = "/proc/self/fd/3";
    const content = new Uint8Array(1025).fill(97);
    try {
      await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
      await writeFuseFile(fs, path, content);
      await setattrFusePath(fs, path, { mtimeNs: 1_580_515_200_987_654_321n, atimeNs: 1_577_836_800_123_456_789n });
      const before = await statFusePath(fs, path);
      const env = { LC_ALL: "C", TZ, TIME_STYLE: "locale" };
      assert.deepEqual(await run(["-L", "-b", "--time", path], {}, { fs, env }), {
        exitCode: 0, stdout: `1025\t${timestamp}\t${path}\n`, stderr: "",
      });
      assert.deepEqual(await run(["-L", "-b", "--time", "--time-style=+%s", path], {}, { fs, env }), {
        exitCode: 0, stdout: `1025\t1580515200\t${path}\n`, stderr: "",
      });
      for (const style of ["locale", "posix-locale", "localeX", "locale "]) {
        const cli = await run(["-b", "--time", `--time-style=${style}`, path], {}, { fs, env });
        assert.equal(cli.exitCode, 1);
        assert.equal(cli.stdout, "");
        assert.match(cli.stderr, /invalid argument .* for '--time-style'/u);
        if (style === "locale") continue;
        const inherited = await run(["-b", "--time", path], {}, { fs, env: { ...env, TIME_STYLE: style } });
        assert.equal(inherited.exitCode, 1);
        assert.equal(inherited.stdout, "");
        assert.match(inherited.stderr, /invalid argument .* for '--time-style'/u);
      }
      assert.deepEqual(env, { LC_ALL: "C", TZ, TIME_STYLE: "locale" });
      assert.deepEqual(await statFusePath(fs, path), before);
      assert.deepEqual(await readFuseFile(fs, path), content);
    } finally { await fs.destroy(); }
  });
}
