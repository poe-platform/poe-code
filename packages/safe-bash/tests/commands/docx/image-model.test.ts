import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { paragraph, textFixture, textContext } from "../../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { rasterPng } from "../../../../safe-bash-docx-engine/tests/fixtures/raster.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { agentCommands } from "../../../src/plugins/index.js";
import { Shell } from "../../../src/shell/index.js";

test("explicit docx plugin awaits image factories through a virtual script and preserves the input", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const input = await textFixture(paragraph("Harbor"));
  await writeFuseFile(fs, "/work/input.docx", input);
  await writeFuseFile(fs, "/work/Map.PNG", rasterPng());
  const batch = { version: 1, operations: [
    { operation: "model.image.image.Image.from_file.call", arguments: { imageDescriptor: { kind: "vfs", path: "Map.PNG", capability: "command" } }, resultHandle: "image" },
    { operation: "model.image.image.Image.filename.get", receiver: { resultHandle: "image" }, arguments: {} },
    { operation: "model.image.image.Image.sha1.get", receiver: { resultHandle: "image" }, arguments: {} }
  ] };
  await writeFuseFile(fs, "/work/ops.json", new TextEncoder().encode(JSON.stringify(batch)));
  await writeFuseFile(fs, "/work/image.sh", new TextEncoder().encode("docx batch input.docx --ops-json \"$(cat ops.json)\" --json > result.json\ncat result.json\n"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands()).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try {
    const result = await shell.exec("sh image.sh");
    assert.equal(result.exitCode, 0);
    const envelope = JSON.parse(result.stdout);
    assert.equal(envelope.affected, 0);
    assert.equal(envelope.data.publication, null);
    assert.equal(envelope.data.results[0].data.owner, "batch");
    assert.equal(envelope.data.results[1].data, "Map.PNG");
    assert.equal(envelope.data.results[2].data.length, 40);
    assert.deepEqual(envelope.data.results.map((item: {operation: string; version: number; ok: boolean}) => [item.operation, item.version, item.ok]), batch.operations.map(item => [item.operation, 1, true]));
    assert.deepEqual(await readFuseFile(fs, "/work/input.docx"), input);
  } finally { await shell.dispose(); }
});
