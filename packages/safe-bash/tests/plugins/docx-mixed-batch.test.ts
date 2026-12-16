import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { docxCommands } from "../../src/commands/docx/index.js";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("bundled docx mixes utility and model edits with atomic publication", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(docxCommands());
  try {
    await writeFuseFile(fs, "/content.json", encode({ version: 1, blocks: [{ kind: "paragraph", runs: [{ text: "First" }] }] }));
    const created = await shell.exec("docx create --content-file /content.json -o /input.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const input = await readFuseFile(fs, "/input.docx");
    const operations = [
      { operation: "text.replace", arguments: { find: "First", with: "Second", all: true } },
      { operation: "paragraphs.get", arguments: { paragraph: 1 }, resultHandle: "paragraph" },
      { operation: "model.text.paragraph.Paragraph.text.set", receiver: { resultHandle: "paragraph" }, arguments: { value: "Third" } },
      { operation: "text.get", arguments: {} }
    ];
    await writeFuseFile(fs, "/ops.json", encode({ version: 1, operations }));
    const edited = await shell.exec("docx batch /input.docx --ops-file /ops.json -o /output.docx --json");
    assert.equal(edited.exitCode, 0, edited.stdout + edited.stderr);
    assert.equal(JSON.parse(edited.stdout).data.results.at(-1).data.text, "Third");
    const read = await shell.exec("docx text /output.docx --json");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(JSON.parse(read.stdout).data.text, "Third");
    const output = await readFuseFile(fs, "/output.docx");
    await writeFuseFile(fs, "/ops.json", encode({ version: 1, operations: [...operations,
      { id: "missing", operation: "paragraphs.get", arguments: { paragraph: 999 } }
    ] }));
    const failed = await shell.exec("docx batch /input.docx --ops-file /ops.json -o /output.docx --force --json");
    assert.equal(failed.exitCode, 1, failed.stdout + failed.stderr);
    assert.equal(JSON.parse(failed.stdout).errors[0].code, "missing-selection");
    assert.deepEqual(await readFuseFile(fs, "/output.docx"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
