import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";

test("published empty inspections compose without an audio memory reservation", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", limits: { maxMemoryBytes: 1024 * 1024 } }).use(soxCommands());
  let reads = 0;
  try {
    const result = await shell.exec("soxi -r && sox --i -a && soxi -Ts > total.txt && sox --info -Td", {
      stdin: (async function* () { reads++; yield new Uint8Array([0]); })()
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "00:00:00.00\n");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/total.txt")), "0.000000\n");
    assert.equal(reads, 0);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
