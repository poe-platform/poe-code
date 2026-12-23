import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract preserves the virtual input name in combined ALTO and PAGE output", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  await writeFuseFile(fs, "/scan & copy.png", input);
  const result = await shell.exec('tesseract "./scan & copy.png" /result --dpi 300 alto page', { cwd: "/" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  const alto = new TextDecoder().decode(await readFuseFile(fs, "/result.xml"));
  assert.ok(alto.includes("<fileName>./scan &amp; copy.png</fileName>"), alto);
  const page = new TextDecoder().decode(await readFuseFile(fs, "/result.page.xml"));
  assert.ok(page.includes("HELLO WORLD 12345"));
  assert.ok(page.endsWith("</Page>\n</PcGts>\n"));
});
