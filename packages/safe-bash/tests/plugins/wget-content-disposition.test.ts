import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget saves the server's extended filename in the selected directory", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Disposition", "attachment; filename=plain; filename*=UTF-8''caf%C3%A9%3Bfinal.txt"]],
    body: toByteSource("download"), async dispose() {},
  }) }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget -q --content-disposition -P /downloads https://example.test/file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/downloads/café;final.txt")), "download");
});
