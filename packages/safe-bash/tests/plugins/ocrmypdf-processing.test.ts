import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ocrmypdfCommands } from "../../src/commands/ocrmypdf/index.js";

test("published OCR processing options reach the engine through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ocrmypdfCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/mixed-packet.pdf", import.meta.url));
  const rotated = await shell.exec("ocrmypdf --skip-text --rotate-pages --rotate-pages-threshold 2 --output-type pdf - /out.pdf --sidecar /out.txt", { stdin: input });
  assert.deepEqual([rotated.exitCode, rotated.stdout, rotated.stderr], [0, "", ""]);
  const text = Buffer.from(await readFuseFile(fs, "/out.txt")).toString();
  assert.ok(text.includes("INVOICE INV-00731"));
  assert.ok(text.includes("DELIVERY NOTE DN-0042"));
  assert.ok(Buffer.from(await readFuseFile(fs, "/out.pdf")).includes(Buffer.from("/Rotate 90")));
  const redone = await shell.exec("ocrmypdf --redo-ocr --pages 2 --clean --output-type pdf /out.pdf /redo.pdf --sidecar /redo.txt");
  assert.deepEqual([redone.exitCode, redone.stdout, redone.stderr], [0, "", ""]);
  const sidecar = Buffer.from(await readFuseFile(fs, "/redo.txt")).toString();
  assert.ok(sidecar.startsWith("[OCR skipped on page(s) 1]\fINVOICE"));
  assert.ok(sidecar.endsWith("\f[OCR skipped on page(s) 3]"));
});
