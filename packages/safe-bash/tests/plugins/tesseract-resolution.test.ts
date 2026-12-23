import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract preserves absent and explicit DPI through the shell", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  for (const [args, dpi] of [["", 70], ["--dpi 150", 150]] as const) {
    const result = await shell.exec(`tesseract stdin stdout hocr ${args}`, { stdin: input });
    assert.deepEqual([result.exitCode, result.stderr], [0, args ? "" : "Estimating resolution as 720\n"]);
    assert.ok(result.stdout.includes(`scan_res ${dpi} ${dpi}`), result.stdout);
    assert.ok(result.stdout.includes("HELLO"));
  }
});

test("automatic resolution follows shell stderr redirection", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  const result = await shell.exec("tesseract stdin stdout 2>/diagnostics.txt", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "HELLO WORLD 12345\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/diagnostics.txt")), "Estimating resolution as 720\n");
});
