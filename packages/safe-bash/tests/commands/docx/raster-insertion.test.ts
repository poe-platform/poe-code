import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { paragraph, table, textFixture, textContext } from "../../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { rasterPng, rasterJpeg, rasterGif } from "../../../../safe-bash-docx-engine/tests/fixtures/raster.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { agentCommands } from "../../../src/plugins/index.js";
import { Shell } from "../../../src/shell/index.js";

async function setup(bytes: Uint8Array, script = "") {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/survey notes.docx": Buffer.from(bytes), "/work/survey.sh": script })) {
    await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  await mkdirFusePath(volume, "/work/out");
  const fs = volume;
  return { volume, fs, shell: new Shell({ fs, cwd: "/work" }).use(agentCommands()).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) })) };
}
test("docx inserts original alpha PNG through quoted VFS script and binary pipeline", async () => {
  const bytes = await textFixture(paragraph("Garden")), image = rasterPng(), { shell, volume } = await setup(bytes, "docx images add 'survey notes.docx' --paragraph 1 --file 'leaf image.png' --alt Leaf --output - | docx images get - --image 1 --json > inventory.json\ncat inventory.json\n");
  await writeFuseFile(volume, "/work/leaf image.png", Buffer.from(image));
  try {
    const result = await shell.exec("sh survey.sh"); assert.equal(result.exitCode, 0, result.stderr); const report = JSON.parse(result.stdout); assert.equal(report.ok, true, JSON.stringify(report.errors));
    const item = report.data.item; assert.equal(item.details.mime, "image/png"); assert.equal(item.details.widthEmu, 12700); assert.equal(item.details.heightEmu, 12700); assert.equal(item.details.alt, "Leaf");
    assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/survey notes.docx")), Buffer.from(bytes)); assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/leaf image.png")), Buffer.from(image));
  } finally { await shell.dispose(); }
});
for (const [name, width, height] of [["portrait", 2, 3], ["landscape", 3, 2]] as const) test(`docx inserts ${name} JPEG with native per-axis density`, async () => {
  const image = rasterJpeg(width, height, [1, 144, 72]), { shell, volume } = await setup(await textFixture(paragraph("Photo"))); await writeFuseFile(volume, "/work/photo.jpg", Buffer.from(image));
  try {
    const result = await shell.exec("docx images add 'survey notes.docx' --file photo.jpg --paragraph 1 --output - | docx images get - --image 1 --json");
    assert.equal(result.exitCode, 0, result.stderr); const item = JSON.parse(result.stdout).data.item; assert.equal(item.details.mime, "image/jpeg"); assert.equal(item.details.widthEmu, width * 6350); assert.equal(item.details.heightEmu, height * 12700);
  } finally { await shell.dispose(); }
});
for (const [extension, image] of [["png", rasterPng()], ["gif", rasterGif()]] as const) test(`docx named ${extension} insertion extracts byte-identical source and reports publication`, async () => {
  const { shell, volume } = await setup(await textFixture(paragraph("Source"))); await writeFuseFile(volume, `/work/leaf.${extension}`, Buffer.from(image));
  try {
    const insertion = await shell.exec(`docx images add 'survey notes.docx' --file leaf.${extension} --output inserted.docx --json`); assert.equal(insertion.exitCode, 0, insertion.stderr); const report = JSON.parse(insertion.stdout); assert.equal(report.affected, 1); assert.equal(report.data.output.path, "/work/inserted.docx");
    const extraction = await shell.exec("docx images extract inserted.docx --output-dir out --allow-partial-output --json"); assert.equal(extraction.exitCode, 0, extraction.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(volume, `/work/out/image-1.${extension}`)), Buffer.from(image));
  } finally { await shell.dispose(); }
});
test("docx cell insertion keeps existing text and admits decorative intent", async () => {
  const { shell, volume } = await setup(await textFixture(table([paragraph("Cell")]))); await writeFuseFile(volume, "/work/leaf.png", Buffer.from(rasterPng()));
  try {
    const result = await shell.exec("docx images add 'survey notes.docx' --table 1 --cell A1 --file leaf.png --decorative true --width 1in --height 2in --fit stretch --output - | docx images get - --table 1 --cell A1 --image 1 --json");
    assert.equal(result.exitCode, 0, result.stderr); const item = JSON.parse(result.stdout).data.item; assert.equal(item.details.decorative, true); assert.equal(item.details.widthEmu, 914400); assert.equal(item.details.heightEmu, 1828800);
  } finally { await shell.dispose(); }
});
for (const [name, image] of [["wrong.jpg", rasterPng()], ["truncated.gif", rasterGif().subarray(0, 6)]] as const) test(`docx refuses ${name} image insertion before publication`, async () => {
  const bytes = await textFixture(paragraph("Keep")), { shell, volume } = await setup(bytes); await writeFuseFile(volume, `/work/${name}`, Buffer.from(image));
  try { const result = await shell.exec(`docx images add 'survey notes.docx' --file ${name} --output refused.docx --json`); assert.notEqual(result.exitCode, 0); const report = JSON.parse(result.stdout); assert.equal(report.ok, false); assert.equal(report.affected, 0); assert.equal((await readFuseDirectory(volume, "/work")).some(entry => Buffer.from(entry.name).toString() === "/work/refused.docx".slice("/work/".length)), false); assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/survey notes.docx")), Buffer.from(bytes)); } finally { await shell.dispose(); }
});
test("docx decorative text conflicts and all insertion fail before any output", async () => {
  const { shell, volume } = await setup(await textFixture(paragraph("Keep"))); await writeFuseFile(volume, "/work/leaf.png", Buffer.from(rasterPng()));
  try { for (const flags of ["--decorative true --alt Leaf", "--all"]) { const result = await shell.exec(`docx images add 'survey notes.docx' --file leaf.png ${flags} --output refused.docx --json`); assert.notEqual(result.exitCode, 0); assert.equal((await readFuseDirectory(volume, "/work")).some(entry => Buffer.from(entry.name).toString() === "/work/refused.docx".slice("/work/".length)), false); } } finally { await shell.dispose(); }
});
test("docx dry-run insertion reports the sole add change without publication", async () => {
  const bytes = await textFixture(paragraph("Keep")), { shell, volume } = await setup(bytes); await writeFuseFile(volume, "/work/leaf.png", Buffer.from(rasterPng()));
  try { const result = await shell.exec("docx images add 'survey notes.docx' --file leaf.png --paragraph 1 --dry-run --json"); assert.equal(result.exitCode, 0, result.stderr); const report = JSON.parse(result.stdout); assert.equal(report.affected, 1); assert.equal(report.data.dryRun, true); assert.equal(report.data.changes[0].kind, "add"); assert.equal(report.data.output, null); assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/survey notes.docx")), Buffer.from(bytes)); } finally { await shell.dispose(); }
});
test("docx explicitly empty header insertion succeeds with zero affected owners and no publication", async () => {
  const bytes = await textFixture(paragraph("Keep") + "<w:sectPr/>"), { shell, volume } = await setup(bytes);
  await writeFuseFile(volume, "/work/leaf.png", Buffer.from(rasterPng()));
  try { const result = await shell.exec("docx images add 'survey notes.docx' --scope headers --section 1 --file leaf.png --allow-empty --dry-run --json"); assert.equal(result.exitCode, 0, result.stderr); const report = JSON.parse(result.stdout); assert.equal(report.ok, true); assert.equal(report.affected, 0); assert.equal(report.data.changed, false); assert.deepEqual(report.data.changes, []); assert.deepEqual(report.locations, []); assert.equal(report.data.output, null); assert.deepEqual(Buffer.from(await readFuseFile(volume, "/work/survey notes.docx")), Buffer.from(bytes)); } finally { await shell.dispose(); }
});
