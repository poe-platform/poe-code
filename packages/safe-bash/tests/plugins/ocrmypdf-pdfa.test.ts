import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR runtime defaults to PDF/A-2b through the shell adapter", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ocrmypdfCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/scanned.pdf", import.meta.url));
  const result = await shell.exec("ocrmypdf - /out.pdf --sidecar /out.txt", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  const pdf = Buffer.from(await readFuseFile(fs, "/out.pdf"));
  assert.ok(pdf.includes("<pdfaid:part>2</pdfaid:part>"));
  assert.ok(pdf.includes("<pdfaid:conformance>B</pdfaid:conformance>"));
  assert.match(Buffer.from(await readFuseFile(fs, "/out.txt")).toString(), /HELLO WORLD/);
});
