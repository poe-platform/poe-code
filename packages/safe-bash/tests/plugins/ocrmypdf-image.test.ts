import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR command converts image stdin through the shell adapter", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ocrmypdfCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  const result = await shell.exec("ocrmypdf --image-dpi 300 --output-type pdf - /out.pdf --sidecar /out.txt", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(Buffer.from((await readFuseFile(fs, "/out.pdf")).subarray(0, 5)).toString(), "%PDF-");
  assert.match(Buffer.from(await readFuseFile(fs, "/out.txt")).toString(), /HELLO WORLD/);
});
