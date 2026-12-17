import assert from "node:assert/strict";
import { test } from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evalSyncTruncate, truncateCommands } from "../../src/commands/truncate/index.js";

test("published truncate shortcut preserves Unicode target and reference paths", () => {
  const volume = Volume.fromJSON({ "/é": "abcd", "/réf": "a", "/Ã©": "untouched" });
  const fs = createFsFromVolume(volume);
  for (const [args, expected] of [
    [["-s2", "/é"], "ab"],
    [["--reference=/réf", "/é"], "a"],
  ] as const) {
    assert.equal(evalSyncTruncate(args,
      path => fs.existsSync(path) ? fs.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { fs.writeFileSync(path, bytes); return true; }), "");
    assert.deepEqual(volume.toJSON(), { "/é": expected, "/réf": "a", "/Ã©": "untouched" });
  }
});

test("truncate shell plugin preserves Unicode paths and silent success", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(truncateCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/é", new TextEncoder().encode("abcd"));
  await writeFuseFile(fs, "/réf", new TextEncoder().encode("a"));
  await writeFuseFile(fs, "/Ã©", new TextEncoder().encode("untouched"));
  for (const [script, expected] of [["truncate -s2 /é", "ab"], ["truncate --reference=/réf /é", "a"]] as const) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/é")), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/Ã©")), "untouched");
  }
});
