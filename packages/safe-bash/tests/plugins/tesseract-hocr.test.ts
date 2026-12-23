import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract returns a complete hOCR document through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  await writeFuseFile(fs, "/scan & copy.png", input);
  const result = await shell.exec('tesseract "./scan & copy.png" stdout hocr', { cwd: "/" });
  assert.deepEqual([result.exitCode, result.stderr], [0, "Estimating resolution as 720\n"]);
  assert.ok(result.stdout.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html PUBLIC '));
  assert.ok(result.stdout.includes("name='ocr-capabilities'"));
  assert.ok(result.stdout.includes("HELLO"));
  assert.ok(result.stdout.includes('image "./scan &amp; copy.png";'), result.stdout);
  assert.ok(result.stdout.endsWith(" </body>\n</html>\n"));
});
