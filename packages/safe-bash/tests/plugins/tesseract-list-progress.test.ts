import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract list progress follows shell stderr redirection", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const image = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  await writeFuseFile(fs, "/scan.png", image);
  await writeFuseFile(fs, "/pages.txt", new TextEncoder().encode("scan.png\nscan.png\n"));
  const result = await shell.exec("tesseract /pages.txt stdout --dpi 300 2>/progress.txt", { cwd: "/" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "HELLO WORLD 12345\n\fHELLO WORLD 12345\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/progress.txt")), "Page 0 : scan.png\nPage 1 : scan.png\n");
});
