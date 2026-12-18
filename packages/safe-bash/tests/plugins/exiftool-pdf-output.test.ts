import assert from "node:assert/strict";
import test from "node:test";
import { cosDict, cosName, cosNumber, cosRef, serializeCosDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled PDF writes admit each revision and backup once across repeated files", async t => {
  const input = serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(0) }) },
  ] });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  const baseline = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => baseline.dispose());
  const edit = 'exiftool -Author="Zoë 世界" -Title="Budget test"';
  const created = await baseline.exec(edit + " -o /expected.pdf /input.pdf");
  assert.equal(created.exitCode, 0, created.stderr);
  const expected = await readFuseFile(fs, "/expected.pdf");
  const summary = "    2 image files updated\n";
  const bounded = new Shell({ fs }).use(exiftoolCommands({ limits: {
    maxOutputBytes: expected.length * 2 + input.length + summary.length * 3,
  } }));
  t.after(() => bounded.dispose());
  const result = await bounded.exec(edit + " /input.pdf /input.pdf");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, summary);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), expected);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf_original"), input);
});
