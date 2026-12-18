import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert preserves solid overrides and inherited miter limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const input = new TextEncoder().encode('<svg width="40" height="24"><g fill="none" stroke="black" stroke-dasharray="3 2" stroke-miterlimit="2"><path d="M0 4H40"/><g stroke-dasharray="none" stroke-miterlimit="8"><path d="M0 12H40"/></g><path d="M0 20H40"/></g></svg>');
    await writeFuseFile(fs, "/input.svg", input);
    const result = await shell.exec("rsvg-convert -f pdf < /input.svg > /output.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const paths = PdfDocument.load(await readFuseFile(fs, "/output.pdf")).getPage(0).evaluateDisplayList().paths;
    assert.deepEqual(paths.map(path => path.dashArray ?? []), [[3, 2], [], [3, 2]]);
    assert.deepEqual(paths.map(path => path.miterLimit), [2, 8, 2]);
    assert.deepEqual(await readFuseFile(fs, "/input.svg"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
