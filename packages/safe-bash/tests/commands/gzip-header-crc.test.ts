import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGzipCommand } from "../../src/commands/gzip/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled gzip validates listing header CRC without spending decoded bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const valid = Buffer.from("1f8b081e000000000003020041426e616d6500636f6d6d656e7400e6b6cb48cdc9c9e7020020303a3606000000", "hex");
  const corrupt = Buffer.from(valid);
  corrupt[25]! ^= 1;
  await writeFuseFile(fs, "/good.gz", valid);
  await writeFuseFile(fs, "/bad.gz", corrupt);
  const shell = new Shell({ fs, commands: new CommandRegistry([createGzipCommand({ maxDecodedBytes: 0 })]) });
  try {
    const result = await shell.exec("gzip -ql /bad.gz /good.gz");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "gzip: /bad.gz: header crc mismatch\n");
    assert.equal(result.stdout, "                 45                   6 -33.3% /good\n");
  } finally { await shell.dispose(); }
});
