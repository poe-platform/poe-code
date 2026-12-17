import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("published rg honors repository and virtual global excludes through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo/.git/info", { recursive: true });
  await mkdirFusePath(fs, "/home/user/.config/git", { recursive: true });
  for (const [path, text] of [
    ["/repo/.git/info/exclude", "repo.txt\n"],
    ["/home/user/.config/git/ignore", "global.txt\n"],
    ["/repo/repo.txt", "needle\n"],
    ["/repo/global.txt", "needle\n"],
    ["/repo/keep.txt", "needle\n"],
  ] as const) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const shell = new Shell({ fs, cwd: "/repo", env: { HOME: "/home/user" } }).use(rgCommands());
  try {
    for (const [flags, stdout] of [["", "keep.txt:needle\n"], ["--no-ignore-global", "global.txt:needle\nkeep.txt:needle\n"]]) {
      const result = await shell.exec(`rg ${flags} needle`);
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        exitCode: 0, stdout, stderr: "",
      });
    }
    for (const name of ["repo", "global", "keep"]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/repo/${name}.txt`)), "needle\n");
    }
  } finally { await shell.dispose(); }
});
