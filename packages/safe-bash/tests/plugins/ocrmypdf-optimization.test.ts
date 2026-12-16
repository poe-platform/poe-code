import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR image-quality controls reach the engine through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ocrmypdfCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/scanned.pdf", import.meta.url));
  const result = await shell.exec("ocrmypdf --optimize 3 --jpeg-quality 45 --png-quality 100 --pages 2 --output-type pdf - /out.pdf --sidecar /out.txt", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(Buffer.from((await readFuseFile(fs, "/out.pdf")).subarray(0, 5)).toString(), "%PDF-");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out.txt")).toString(), "[OCR skipped on page(s) 1]");
});
