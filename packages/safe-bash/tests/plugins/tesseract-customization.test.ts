import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract applies shell config and dictionary files with command-line overrides", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/settings", Buffer.from("tessedit_char_blacklist 2\n"));
  await writeFuseFile(fs, "/words", Buffer.from("2345\n"));
  await writeFuseFile(fs, "/patterns", Buffer.from(String.raw`\d\d\d\d`));
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/digits.png", import.meta.url));
  const result = await shell.exec("tesseract stdin /result --psm 6 --oem 3 --user-words /words --user-patterns /patterns -c tessedit_char_blacklist=1 /settings", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(Buffer.from(await readFuseFile(fs, "/result.txt")).toString().trim(), "2345");
});
