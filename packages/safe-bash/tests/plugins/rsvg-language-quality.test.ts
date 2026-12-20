import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert excludes zero quality and preserves output on invalid quality", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  const source = '<svg width="4" height="4"><switch><rect systemLanguage="fr" width="4" height="4" fill="blue"/><rect width="4" height="4" fill="red"/></switch></svg>';
  try {
    const result = await shell.exec("rsvg-convert --accept-language='fr;q=0' -o /out.png", { stdin: source });
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, "/out.png");
    assert.deepEqual([...decodePng(bytes).data.slice(0, 4)], [255, 0, 0, 255]);
    const invalid = await shell.exec("rsvg-convert --accept-language='fr;q=0.1234' -o /out.png", { stdin: source });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stderr, "rsvg-convert: Invalid accept-language quality\n");
    assert.deepEqual(await readFuseFile(fs, "/out.png"), bytes);
  } finally { await shell.dispose(); }
});
