import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("id bounds account reads through the bundled command", async t => {
  for (const path of ["/etc/passwd", "/etc/group"]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/etc", { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode("oversized"));
    let readBytes = 0;
    const shell = new Shell({ fs: { ...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      readBytes += bytes.byteLength;
      return bytes;
    } } }).use(idCommands({ limits: { maxPasswdBytes: 2 } }));
    t.after(() => shell.dispose());
    assert.partialDeepStrictEqual(await shell.exec("id -u"), {
      exitCode: 1, stdout: "", stderr: `id: ${path} exceeds size limit\n`,
    });
    assert.equal(readBytes, 0);
    await writeFuseFile(fs, path, new TextEncoder().encode("#\n"));
    assert.partialDeepStrictEqual(await shell.exec("id -u"), { exitCode: 0, stdout: "1000\n", stderr: "" });
  }
});
