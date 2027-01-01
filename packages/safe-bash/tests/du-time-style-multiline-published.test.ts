import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { duCommands } from "../src/commands/du/index.js";

for (const TZ of ["UTC", "America/New_York"]) {
  test(`bundled du uses only the first custom environment format in ${TZ}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C", TZ } }).use(duCommands());
    const path = "/proc/self/fd/3";
    const content = new Uint8Array(1025).fill(65);
    try {
      await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
      await writeFuseFile(fs, path, content);
      await setattrFusePath(fs, path, { mtimeNs: 1_580_515_200_987_654_321n, atimeNs: 1_577_836_800_123_456_789n });
      const before = await statFusePath(fs, path);
      // Recorded GNU du 9.4 output for the same size and timestamps.
      for (const [style, expected] of [
        ["+first\nsecond", "first"],
        ["+%s.%N\nignored", "1580515200.987654321"],
        ["+\nsecond", ""],
      ]) {
        assert.partialDeepStrictEqual(await shell.exec(`TIME_STYLE='${style}' du -L -b --time ${path}`), {
          exitCode: 0, stdout: `1025\t${expected}\t${path}\n`, stderr: "",
        });
        assert.partialDeepStrictEqual(await shell.exec(`TIME_STYLE='${style}' du -L -b --time --time-style='+cli\nline' ${path}`), {
          exitCode: 0, stdout: `1025\tcli\nline\t${path}\n`, stderr: "",
        });
      }
      assert.deepEqual(await statFusePath(fs, path), before);
      assert.deepEqual(await readFuseFile(fs, path), content);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
