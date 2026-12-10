import { mkdirFusePath, readFuseDirectory, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { extractDocumentObjects, inspectDocumentObjects } from "../../../../safe-bash-docx-engine/src/objects.js";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { chartFixture, chartContext, sheetMime } from "../../../../safe-bash-docx-engine/tests/fixtures/charts.js";
import { r } from "../../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

const workbook = Uint8Array.of(80, 75, 0, 255, 17, 0, 29);
async function input(linked = false) {
  return chartFixture({
    definitions: [],
    body: '<w:p><w:r><w:t>Coast object area</w:t></w:r><w:r><w:object xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml"><v:shape id="previewShape"><v:imagedata r:id="preview"/></v:shape><o:OLEObject ShapeID="previewShape" r:id="book"/></w:object></w:r></w:p>',
    resources: [
      { name: "word/embeddings/coast.bin", type: sheetMime, bytes: workbook },
      { name: "word/media/coast.png", type: "image/png", bytes: Uint8Array.of(137, 80, 78, 71) }
    ],
    relationships: [
      {
        owner: "/word/document.xml",
        id: "book",
        type: r + "/package",
        target: linked
          ? "https://user:credential@coast.invalid/book?token=private-value"
          : "embeddings/coast.bin",
        ...(linked ? { external: true } : {})
      },
      { owner: "/word/document.xml", id: "preview", type: r + "/image", target: "media/coast.png" }
    ]
  });
}
async function setup(bytes: Uint8Array, t: TestContext) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.docx", bytes);
  await mkdirFusePath(fs, "/out");
  return {
    fs,
    shell: new Shell({ fs, cwd: "/" }).use(
      docxCommands({ engine: createDocxInspectionCommandEngine({ limits: chartContext.limits }) })
    )
  };
}

test("docx objects list matches SDK snapshots and keeps preview payloads inert", async t => {
  const bytes = await input(),
    { shell, fs } = await setup(bytes, t);
  try {
    const result = await shell.exec("docx objects list input.docx --json");
    assert.equal(result.exitCode, 0, result.stderr);
    const report = JSON.parse(result.stdout),
      sdk = await inspectDocumentObjects(bytes, { json: true }, chartContext);
    assert.deepEqual(report.data, { items: sdk.items, document: sdk.document });
    assert.deepEqual(report.warnings, sdk.warnings);
    assert.equal(report.affected, 0);
    assert.equal(report.operation, "objects.list");
    assert.equal(report.data.items[0].details.resource.bytes, workbook.length);
    assert.equal(report.data.items[0].details.previews[0].resource.part, "/word/media/coast.png");
    assert.ok(result.stderr.includes("opaque-object-content"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.docx")), Buffer.from(bytes));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => entry.name), []);
  } finally {
    await shell.dispose();
  }
});

test("docx objects extract publishes exact workbook bytes and a JSON receipt to VFS", async t => {
  const bytes = await input(),
    { shell, fs } = await setup(bytes, t);
  try {
    const result = await shell.exec(
      "docx objects extract input.docx --output-dir /out --allow-partial-output --json"
    );
    assert.equal(result.exitCode, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    const sdkFilesystem = createMemoryFuseFileSystem();
    t.after(() => sdkFilesystem.destroy());
    await writeFuseFile(sdkFilesystem, "/input.docx", bytes);
    await mkdirFusePath(sdkFilesystem, "/out");
    const sdk = await extractDocumentObjects(
      bytes,
      { outputDir: "/out", allowPartialOutput: true, json: true },
      {
        ...chartContext,
        encoding: { compression: "store", order: "input" },
        filesystem: sdkFilesystem
      }
    );
    const { warnings, ...data } = sdk;
    assert.deepEqual(report.data, data);
    assert.deepEqual(report.warnings, warnings);
    assert.equal(report.operation, "objects.extract");
    assert.equal(report.affected, 0);
    assert.equal(report.data.complete, true);
    assert.equal(report.data.manifest.published, true);
    assert.equal(report.data.entries.length, 1);
    assert.equal(report.data.entries[0].published, true);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, report.data.entries[0].path)), Buffer.from(workbook));
    const manifest = JSON.parse(String(Buffer.from(await readFuseFile(fs, report.data.manifest.path))));
    assert.equal(manifest.kind, "objects");
    assert.equal(manifest.entries[0].path, "object-1.bin");
    assert.equal(manifest.entries[0].sha256, report.data.entries[0].sha256);
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["manifest.json", "object-1.bin"]);
    assert.ok(result.stderr.includes("opaque-object-content"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.docx")), Buffer.from(bytes));
  } finally {
    await shell.dispose();
  }
});

test("docx objects extraction refuses symlink destinations without publishing", async t => {
  const bytes = await input(),
    { shell, fs } = await setup(bytes, t);
  await mkdirFusePath(fs, "/elsewhere");
  await symlinkFusePath(fs, "/elsewhere", "/out/alias");
  try {
    const result = await shell.exec(
      "docx objects extract input.docx --output-dir /out/alias --allow-partial-output --json"
    );
    assert.notEqual(result.exitCode, 0);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.affected, 0);
    assert.equal(report.errors[0].code, "unsupported-publication");
    assert.deepEqual((await readFuseDirectory(fs, "/elsewhere")).map(entry => entry.name), []);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.docx")), Buffer.from(bytes));
  } finally {
    await shell.dispose();
  }
});

test("docx objects list redacts linked target credentials from stdout and diagnostics", async t => {
  const bytes = await input(true),
    { shell, fs } = await setup(bytes, t);
  try {
    const result = await shell.exec("docx objects list input.docx --json");
    assert.equal(result.exitCode, 0, result.stderr);
    const report = JSON.parse(result.stdout),
      linked = report.data.items.find(
        (item: { details: { status: string } }) => item.details.status === "external"
      );
    assert.ok(linked);
    assert.equal(linked.details.resource, null);
    assert.ok(
      linked.references.some(
        (reference: { external: boolean; target: string }) =>
          reference.external && reference.target === "[redacted external target]"
      )
    );
    for (const secret of ["credential", "private-value", "coast.invalid"])
      assert.equal((result.stdout + result.stderr).includes(secret), false);
    assert.ok(result.stderr.includes("unresolved-object-binding"));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => entry.name), []);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.docx")), Buffer.from(bytes));
  } finally {
    await shell.dispose();
  }
});
