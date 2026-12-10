import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { snapshotFiles } from "./filesystem.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { paragraph, textContext, textFixture } from "../../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

async function fixture(body: string) {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/input.docx": Buffer.from(await textFixture(body)), "/work/existing.docx": "retained destination" })) {
    await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const fs = volume;
  const shell = new Shell({ fs, cwd: "/work" }).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  return { shell, volume };
}

test("docx seeded visible text replacement repeats binary output through pipes and script files", async () => {
  const { shell, volume } = await fixture(paragraph("海岸 עברית é") + paragraph("Northern meadow") + "<w:p/>");
  try {
    await writeFuseFile(volume, "/work/replace.sh", Buffer.from("docx lorem set input.docx --seed 1 --paragraph 1 --output - | docx text -\n"));
    const before = (await snapshotFiles(volume));
    for (const [selection, affected, expected] of [
      ["--paragraph 1", 1, "birch cedar delta\nNorthern meadow\n"],
      ["--all", 2, "birch cedar delta\nbirch cedar\n"]
    ] as const) {
      const command = `docx lorem set input.docx --seed 1 ${selection}`;
      const dry = await shell.exec(`${command} --dry-run --json`);
      assert.equal(dry.exitCode, 0, dry.stderr);
      const report = JSON.parse(dry.stdout);
      assert.equal(report.operation, "lorem.set");
      assert.equal(report.ok, true);
      assert.equal(report.affected, affected);
      assert.equal(report.data.dryRun, true);
      const first = await shell.exec(`${command} --output -`);
      const second = await shell.exec(`${command} --output -`);
      assert.equal(first.exitCode, 0, first.stderr);
      assert.equal(second.exitCode, 0, second.stderr);
      assert.equal(first.stderr, "");
      assert.deepEqual(first.stdoutBytes, second.stdoutBytes);
      const piped = await shell.exec(`${command} --output - | docx text -`);
      assert.equal(piped.exitCode, 0, piped.stderr);
      assert.equal(piped.stdout, expected);
      assert.deepEqual((await snapshotFiles(volume)), before);
    }
    const scripted = await shell.exec("sh ./replace.sh");
    assert.equal(scripted.exitCode, 0, scripted.stderr);
    assert.equal(scripted.stdout, "birch cedar delta\nNorthern meadow\n");
    assert.deepEqual((await snapshotFiles(volume)), before);
  } finally { await shell.dispose(); }
});

test("docx dummy text rejects missing intent and generation limits without changing virtual files", async () => {
  const { shell, volume } = await fixture(paragraph("Retained orchard"));
  try {
    const before = (await snapshotFiles(volume));
    for (const [flags, status] of [
      ["--paragraph 1", 2],
      ["--seed 1", 2],
      ["--seed 1 --all --limit matches=0", 4]
    ] as const) {
      const result = await shell.exec(`docx lorem set input.docx ${flags} --output existing.docx --force --json`);
      assert.equal(result.exitCode, status, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.operation, "lorem.set");
      assert.equal(report.ok, false);
      assert.equal(report.affected, 0);
      assert.deepEqual((await snapshotFiles(volume)), before);
    }
  } finally { await shell.dispose(); }
});
