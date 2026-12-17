import assert from "node:assert/strict";
import { test } from "node:test";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

test("bundled touch updates a dangling link and the following file without creating the referent", async context => {
 const fs = createMemoryFuseFileSystem();
 const shell = new Shell({ fs }).use(touchCommands());
 context.after(() => shell.dispose());
 const link = await fs.symlink!(fs.root, new TextEncoder().encode("link"), new TextEncoder().encode("missing"));
 await fs.forget(link.ino, 1);
 await writeFuseFile(fs, "/ordinary", new TextEncoder().encode("preserved"));
 const result = await shell.exec("touch --no-dereference -d '2020-01-02 03:04:05.125' /link /ordinary");
 assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
 for (const path of ["/link", "/ordinary"]) {
  const stat = await statFusePath(fs, path, { followFinal: false });
  assert.equal(stat.atimeNs, 1577934245125000000n);
  assert.equal(stat.mtimeNs, 1577934245125000000n);
 }
 await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
});
