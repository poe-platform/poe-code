import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { duCommands } from "../src/commands/du/index.js";

test("bundled du falls back to long-iso for inherited TIME_STYLE=locale", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C", TIME_STYLE: "locale" } }).use(duCommands());
  const path = "/proc/self/fd/3";
  const content = new Uint8Array(1025).fill(97);
  try {
    await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
    await writeFuseFile(fs, path, content);
    await setattrFusePath(fs, path, { mtimeNs: 1_580_515_200_987_654_321n, atimeNs: 1_577_836_800_123_456_789n });
    const before = await statFusePath(fs, path);
    for (const [zone, timestamp] of [["UTC", "2020-02-01 00:00"], ["America/New_York", "2020-01-31 19:00"]]) {
      assert.partialDeepStrictEqual(await shell.exec(`TZ=${zone} du -L -b --time ${path}`), {
        exitCode: 0, stdout: `1025\t${timestamp}\t${path}\n`, stderr: "",
      });
    }
    assert.deepEqual(await statFusePath(fs, path), before);
    assert.deepEqual(await readFuseFile(fs, path), content);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
