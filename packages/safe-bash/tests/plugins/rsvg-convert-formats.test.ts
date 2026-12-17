import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert exports formats and assembles document pages", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const input = new TextEncoder().encode('<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
    await writeFuseFile(fs, "/diagram.svg", input);
    for (const format of ["pdf", "ps", "eps", "svg"]) {
      const inputs = format === "svg" ? "/diagram.svg" : "/diagram.svg /diagram.svg";
      const result = await shell.exec(`rsvg-convert -f ${format} -o /output ${inputs}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/output");
      if (format === "pdf") assert.equal(PdfDocument.load(bytes).pageCount, 2);
      else {
        const text = new TextDecoder().decode(bytes);
        assert.ok(text.includes(format === "svg" ? "<path" : "%%Pages: 2"));
      }
      const invalid = await shell.exec("rsvg-convert -f png -o /output /diagram.svg /diagram.svg");
      assert.equal(invalid.exitCode, 1);
      assert.equal(invalid.stdout, "");
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes);
    }
    assert.deepEqual(await readFuseFile(fs, "/diagram.svg"), input);
  } finally { await shell.dispose(); }
});
