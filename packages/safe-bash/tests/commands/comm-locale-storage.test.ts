import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { commCommands } from "../../src/commands/comm/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled comm decodes a retained locale record only once", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new TextEncoder().encode("z".repeat(512) + "\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("a\n".repeat(32)));
  const shell = new Shell({ fs, env: { LC_ALL: "en_US.utf8" } }).use(commCommands());
  const OriginalDecoder = TextDecoder;
  let retainedDecodes = 0;
  globalThis.TextDecoder = class extends OriginalDecoder {
    override decode(...args: Parameters<TextDecoder["decode"]>) {
      if (this.fatal && this.ignoreBOM && args[0]?.byteLength === 512) retainedDecodes++;
      return super.decode(...args);
    }
  };
  try {
    const result = await shell.exec("comm --check-order -123 /left /right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(retainedDecodes, 1);
  } finally {
    globalThis.TextDecoder = OriginalDecoder;
    await shell.dispose();
  }
});
