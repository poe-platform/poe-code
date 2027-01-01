import assert from "node:assert/strict";
import test from "node:test";
import { setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { duCommands } from "../src/commands/du/index.js";

for (const [TZ, timestamp] of [
  ["UTC", "2020-02-01 00:00:00.987654321 +0000"],
  ["America/New_York", "2020-01-31 19:00:00.987654321 -0500"],
] as const) {
  test(`bundled du normalizes only environment time-style prefixes in ${TZ}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C", TZ } }).use(duCommands());
    try {
      await writeFuseFile(fs, "/file", new Uint8Array(1025));
      await setattrFusePath(fs, "/file", { mtimeNs: 1_580_515_200_987_654_321n });
      for (const [style, expected] of [
        ["posix-full-iso", timestamp],
        ["posix-posix-+%s.%N", "1580515200.987654321"],
        ["posix-+first\nsecond", "first\nsecond"],
      ]) {
        assert.partialDeepStrictEqual(await shell.exec(`TIME_STYLE='${style}' du -b --time /file`), {
          exitCode: 0, stdout: `1025\t${expected}\t/file\n`, stderr: "",
        });
      }
      assert.partialDeepStrictEqual(await shell.exec("TIME_STYLE=posix-bad du -b --time --time-style=+%s.%N /file"), {
        exitCode: 0, stdout: "1025\t1580515200.987654321\t/file\n", stderr: "",
      });
      for (const script of [
        "TIME_STYLE=posix-iso du -b --time --time-style=posix-full-iso /file",
        "TIME_STYLE=posix-posix-invalid du -b --time /file",
      ]) {
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /invalid argument/u);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
