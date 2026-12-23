import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tesseractCommands } from "../../src/commands/tesseract/index.js";

test("published Tesseract writes multiple renderer artifacts through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const input = await readFile(new URL("../../../tesseract-rust/tests/fixtures/english.png", import.meta.url));
  const result = await shell.exec("tesseract stdin /result pdf txt alto page get.images", { stdin: input });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", "Estimating resolution as 720\n"]);
  for (const [extension, marker] of [["pdf", "%PDF-"], ["txt", "HELLO WORLD"], ["xml", "<alto "], ["page.xml", "<PcGts "], ["processed.tif", "II"]]) {
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, `/result.${extension}`)).includes(marker!), extension);
  }
  await assert.rejects(statFusePath(fs, "/result.tsv"));
  const invalid = await shell.exec("tesseract stdin /invalid missing-config", { stdin: input });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.length > 0);
  await assert.rejects(statFusePath(fs, "/invalid.txt"));
});
