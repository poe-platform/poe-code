import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { textFixture, run, table, textContext } from "../../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

test("docx bookmark policies run through a VFS shell script with stdin and binary pipes", async () => {
  const bytes = await textFixture(table([`<w:p><w:bookmarkStart w:id="4" w:name="Survey"/>${run("North ")}${run("coast")}<w:bookmarkEnd w:id="4"/></w:p>`]));
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/input.docx": Buffer.from(bytes), "/work/rename.sh": 'docx bookmarks set input.docx --bookmark 1 --name "FinalSurvey" --references update --output - | docx bookmarks list - --json\n' })) {
    await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const fs = volume;
  const shell = new Shell({ fs, cwd: "/work" }).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try {
    const result = await shell.exec("sh ./rename.sh");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).data.items[0].name, "FinalSurvey");
    assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/input.docx")), Buffer.from(bytes));
    const missingPolicy = await shell.exec("docx bookmarks remove input.docx --bookmark 1 --dry-run --json");
    assert.equal(missingPolicy.exitCode, 2);
    assert.equal(JSON.parse(missingPolicy.stdout).affected, 0);
  } finally { await shell.dispose(); }
});
