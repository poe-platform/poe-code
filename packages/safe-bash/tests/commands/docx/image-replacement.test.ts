import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { replacementFixture, replacementPng, textContext } from "../../../../safe-bash-docx-engine/tests/fixtures/image-replacement.js";
import { rasterGif } from "../../../../safe-bash-docx-engine/tests/fixtures/raster.js";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { agentCommands } from "../../../src/plugins/index.js";
import { Shell } from "../../../src/shell/index.js";

test("explicit image replacement preserves other occurrences through a virtual script and binary pipeline", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work");
  const input = await replacementFixture(2); await writeFuseFile(fs, "/work/input.docx", input); await writeFuseFile(fs, "/work/Map.GIF", rasterGif());
  await writeFuseFile(fs, "/work/replace.sh", new TextEncoder().encode("docx images replace input.docx --image 1 --file Map.GIF --output - | docx images list - --json > result.json\ncat result.json\n"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands()).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try { const result = await shell.exec("sh replace.sh"); assert.equal(result.exitCode, 0, result.stderr); const envelope = JSON.parse(result.stdout); assert.deepEqual(envelope.data.items.map((item: { details: { mime: string } }) => item.details.mime), ["image/gif", "image/png"]); assert.deepEqual(await readFuseFile(fs, "/work/input.docx"), input); } finally { await shell.dispose(); }
});
test("explicit shared image replacement reports every physical owner in command JSON", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); const input = await replacementFixture(2); await writeFuseFile(fs, "/work/input.docx", input); await writeFuseFile(fs, "/work/Map.PNG", replacementPng(89));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands()).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try { const result = await shell.exec("docx images replace input.docx --image 1 --file Map.PNG --shared --dry-run --json"); assert.equal(result.exitCode, 0, result.stderr); const envelope = JSON.parse(result.stdout); assert.equal(envelope.affected, 2); assert.equal(envelope.locations.length, 2); assert.deepEqual(envelope.data.changes.map((change: { kind: string }) => change.kind), ["replace", "replace"]); assert.deepEqual(await readFuseFile(fs, "/work/input.docx"), input); } finally { await shell.dispose(); }
});
