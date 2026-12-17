import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract preserves absent and explicit DPI through the shell", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  for (const [args, dpi] of [["", 70], ["--dpi 150", 150]] as const) {
    const result = await shell.exec(`tesseract stdin stdout hocr ${args}`, { stdin: input });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.ok(result.stdout.includes(`scan_res ${dpi} ${dpi}`), result.stdout);
    assert.ok(result.stdout.includes("HELLO"));
  }
});
