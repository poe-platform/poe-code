import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR command composes languages and reads recognition settings from the shell filesystem", async context => {
  const fs = createMemoryFuseFileSystem();
  const english = await readFile(new URL("../../../tesseract-rust/assets/eng.traineddata", import.meta.url));
  const shell = new Shell({ fs }).use(ocrmypdfCommands({ models: { second: english } }));
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/digits", Buffer.from("tessedit_char_whitelist 0123456789\n"));
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/scanned.pdf", import.meta.url));
  const result = await shell.exec("ocrmypdf -l eng -l second --tesseract-pagesegmode 6 --tesseract-oem 3 --tesseract-config /digits --output-type pdf - /out.pdf --sidecar /out.txt", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out.txt")).toString().trim(), "12345");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out.pdf")).subarray(0, 5).toString(), "%PDF-");
});
