import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import assert from "node:assert/strict";
import test from "node:test";
import { Volume } from "memfs";
import * as sdk from "safe-bash-command-docx/sdk";
import { Shell, agentCommands } from "@poe-platform/safe-bash";
import { docxCommands, type DocxCommandEngine } from "@poe-platform/safe-bash/commands/docx";
import { rasterPng, rasterGif } from "../engine-fixtures/fixtures/raster.js";

const limits: sdk.ArchiveLimits = {
  maxArchiveBytes: 131072, maxEntryBytes: 65536, maxTotalBytes: 131072,
  maxMembers: 32, maxPathBytes: 256, maxDepth: 32, maxExtraBytes: 1024,
  maxCommentBytes: 1024, maxRetainedBytes: 32 * 1024 * 1024, chunkSize: 1024
};
const context = () => ({ limits, signal: new AbortController().signal });
const content: sdk.DocxContent = { version: 1, blocks: [
  { kind: "paragraph", runs: [{ text: 'Coast café 日本語 "quoted"', bold: true }] }
] };

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/content.json", new TextEncoder().encode(JSON.stringify(content)));
  const engine: DocxCommandEngine = sdk.createDocxInspectionCommandEngine({ limits });
  const shell = new Shell({ fs, cwd: "/work", deviceView: "provided" }).use(agentCommands()).use(docxCommands({ engine }));
  return { fs, shell };
}

test("built workspace SDK and plugin use their declared subpaths", () => {
  assert.ok(import.meta.resolve("safe-bash-command-docx/sdk").endsWith("/dist/sdk.js"));
  assert.ok(import.meta.resolve("@poe-platform/safe-bash/commands/docx").endsWith("/dist/commands/docx/index.js"));
});

test("built shell inserts floating SVG pictures and replaces both resources through stdin", async () => {
  const { fs, shell } = await fixture();
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
  const replacement = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>');
  try {
    for (const [name, bytes] of [["logo.svg", svg], ["revised.svg", replacement], ["preview.png", rasterPng()], ["preview.gif", rasterGif()]] as const)
      await writeFuseFile(fs, "/work/" + name, bytes);
    const created = await shell.exec("docx create --content-file content.json -o seed.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const inserted = await shell.exec("docx images add seed.docx --paragraph 1 --placement floating --file logo.svg --fallback preview.png -o floating.docx --json");
    assert.equal(inserted.exitCode, 0, inserted.stdout + inserted.stderr);
    assert.equal(JSON.parse(inserted.stdout).affected, 1);
    const original = await readFuseFile(fs, "/work/floating.docx");
    const replaced = await shell.exec("cat revised.svg | docx images replace floating.docx --image 1 --file - --fallback preview.gif -o revised.docx --json");
    assert.equal(replaced.exitCode, 0, replaced.stdout + replaced.stderr);
    assert.equal(JSON.parse(replaced.stdout).affected, 1);
    const inspected = await shell.exec("docx images get revised.docx --image 1 --json");
    assert.equal(inspected.exitCode, 0, inspected.stderr);
    const details = JSON.parse(inspected.stdout).data.item.details;
    assert.equal(details.placement, "floating"); assert.equal(details.wrap, "square");
    assert.equal(details.mime, "image/gif"); assert.equal(details.alternateParts.length, 1);
    const archive = await sdk.readDocumentArchive(new Uint8Array(await readFuseFile(fs, "/work/revised.docx") as Uint8Array), context());
    assert.deepEqual(archive.members.find(member => member.name.endsWith(".svg"))?.bytes, replacement);
    assert.deepEqual(archive.members.find(member => member.name.endsWith(".gif"))?.bytes, rasterGif());
    assert.deepEqual(await readFuseFile(fs, "/work/floating.docx"), original);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built public output types save and reopen staged bytes and scoped VFS paths", async () => {
  const { fs, shell } = (await fixture());
  const capability: sdk.DocumentVfsCapability = { filesystem: fs, open: path => readFuseFileStream(fs, path) };
  const stage: sdk.StagedByteSink = {
    async write(chunk) { await writeFuseFile(fs, "/work/staged", chunk, { flag: "a" }); },
    async close() { assert.ok((await statFusePath(fs, "/work/staged")).size > 0); },
    async commit() { await renameFusePath(fs, "/work/staged", "/work/bytes.docx"); },
    async abort() { await removeFusePath(fs, "/work/staged", { force: true }); }
  };
  const sink: sdk.ByteSink = { async stage(signal) { signal?.throwIfAborted(); await writeFuseFile(fs, "/work/staged", new TextEncoder().encode("")); return stage; } };
  const path: sdk.VfsPath = { path: "/work/path.docx", capability };
  const options: sdk.DocumentSaveOptions = { force: false };
  const outputs: readonly sdk.DocumentOutput[] = [sink, path];
  try {
    const document = await sdk.Document(undefined, { ...context(), vfs: capability });
    document.paragraphs[0]!.text = "Public output consumer";
    for (const output of outputs) await document.save(output, options);
    const reopened = await sdk.Document(path, { ...context(), vfs: capability });
    assert.equal(reopened.paragraphs[0]!.text, "Public output consumer");
    assert.deepEqual((await readFuseFile(fs, "/work/path.docx")), (await readFuseFile(fs, "/work/bytes.docx")));
    assert.equal(sdk.validateDocumentArchive(await sdk.readDocumentArchive(new Uint8Array((await readFuseFile(fs, "/work/bytes.docx")) as Uint8Array), context())).valid, true);
    const applied = await sdk.applyStyleModelBatch(new Uint8Array((await readFuseFile(fs, "/work/bytes.docx")) as Uint8Array), {
      version: 1, operations: [{ operation: "model.document.Document.add_paragraph.call", receiver: { resultHandle: "document" }, arguments: { text: "Typed batch save" } }]
    }, { ...context(), vfs: capability });
    await applied.save({ path: "/work/batch.docx", capability });
    assert.equal((await sdk.Document({ path: "/work/batch.docx", capability }, { ...context(), vfs: capability })).paragraphs.at(-1)!.text, "Typed batch save");
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built shell creates from JSON stdin and retains binary bytes through pipes and redirection", async () => {
  const { shell, fs } = (await fixture());
  try {
    const result = await shell.exec("cat content.json | docx create --content-file - --output - | cat > 'coast café.docx'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdoutBytes.length, 0);
    assert.equal(result.stderr, "");
    const bytes = new Uint8Array((await readFuseFile(fs, "/work/coast café.docx")) as Uint8Array);
    assert.deepEqual(bytes.slice(0, 4), Uint8Array.of(80, 75, 3, 4));
    const archive = await sdk.readDocumentArchive(bytes, context());
    assert.equal(sdk.validateDocumentArchive(archive).valid, true);
    const sdkText = await sdk.extractDocumentText(bytes, context());
    assert.equal(sdkText.segments.find(segment => segment.kind === "text")?.formatting.bold, true);
    const read = await shell.exec("cat 'coast café.docx' | docx text - --json");
    assert.equal(read.exitCode, 0, read.stderr);
    const envelope = JSON.parse(read.stdout);
    assert.equal(envelope.operation, "text.get");
    assert.equal(envelope.ok, true);
    assert.equal(envelope.affected, 0);
    assert.deepEqual(envelope.data, sdkText);
    const expected = Volume.fromJSON({ "/bytes": "" });
    await sdk.createDocument({ content }, { output: "-" }, { ...context(),
      encoding: { order: "name", compression: "deflate" }, stdout: {
        async write(chunk) { expected.appendFileSync("/bytes", chunk); }
      } });
    assert.deepEqual(bytes, new Uint8Array(expected.readFileSync("/bytes") as Uint8Array));
    await writeFuseFile(fs, "/work/deflated.docx", new TextEncoder().encode(""));
    await sdk.writeDocumentArchive(archive, {
      async write(chunk) { await writeFuseFile(fs, "/work/deflated.docx", chunk, { flag: "a" }); }
    }, { order: "name", compression: "deflate" }, context());
    const inflated = await shell.exec("cat deflated.docx | docx text - --json");
    assert.equal(inflated.exitCode, 0, inflated.stderr);
    const compressedBytes = new Uint8Array((await readFuseFile(fs, "/work/deflated.docx")) as Uint8Array);
    assert.deepEqual(JSON.parse(inflated.stdout).data, await sdk.extractDocumentText(compressedBytes, context()));
    assert.equal(JSON.parse(inflated.stdout).data.text, sdkText.text);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built DOCX create and edit preserve binary capture, overwrite, append and pipeline output", async () => {
  const { shell, fs } = await fixture();
  try {
    const created = await shell.exec("docx create --content-file content.json -o -");
    assert.equal(created.exitCode, 0, created.stderr);
    await writeFuseFile(fs, "/work/source.docx", created.stdoutBytes);
    for (const command of [
      "docx create --content-file content.json -o -",
      "docx text replace source.docx --find Coast --with 'Harbor 🌊' --all -o -"
    ]) {
      const captured = await shell.exec(command);
      assert.equal(captured.exitCode, 0, captured.stderr);
      const archive = await sdk.readDocumentArchive(captured.stdoutBytes, context());
      assert.equal(sdk.validateDocumentArchive(archive).valid, true);
      for (const redirect of ["> output.docx", ">> output.docx", "| cat > output.docx"]) {
        const prefix = Uint8Array.of(0, 255, 10, 128);
        await writeFuseFile(fs, "/work/output.docx", prefix);
        const result = await shell.exec(`${command} ${redirect}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdoutBytes.length, 0);
        assert.deepEqual(await readFuseFile(fs, "/work/output.docx"), redirect.startsWith(">>")
          ? new Uint8Array([...prefix, ...captured.stdoutBytes]) : captured.stdoutBytes);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/work/source.docx"), created.stdoutBytes);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built stored sh workflow preserves quoted replacements and CLI SDK mutation parity", async () => {
  const { shell, fs } = (await fixture());
  await writeFuseFile(fs, "/work/edit.sh", new TextEncoder().encode(`set -e\nset -o pipefail\ncat content.json | docx create --content-file - -o - > 'source doc.docx'\ndocx text replace 'source doc.docx' --find 'Coast café' --with 'Harbor 🌊' --all -o - | cat > 'edited doc.docx'\ndocx text 'edited doc.docx' --json\n`));
  try {
    const result = await shell.exec("sh edit.sh");
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = new Uint8Array((await readFuseFile(fs, "/work/source doc.docx")) as Uint8Array);
    const expected = Volume.fromJSON({ "/bytes": "" });
    await sdk.replaceDocumentText(bytes, { find: "Coast café", with: "Harbor 🌊", all: true, output: "-" }, {
      ...context(), encoding: { order: "input", compression: "deflate" }, stdout: {
        async write(chunk) { expected.appendFileSync("/bytes", chunk); }
      }
    });
    assert.deepEqual(new Uint8Array((await readFuseFile(fs, "/work/edited doc.docx")) as Uint8Array), new Uint8Array(expected.readFileSync("/bytes") as Uint8Array));
    assert.equal(JSON.parse(result.stdout).data.text, 'Harbor 🌊 日本語 "quoted"');
    assert.equal(JSON.parse(result.stdout).data.segments.find((segment: sdk.TextSegment) => segment.kind === "text")?.formatting.bold, true);
    const edited = new Uint8Array((await readFuseFile(fs, "/work/edited doc.docx")) as Uint8Array);
    const different = await shell.exec("docx diff 'source doc.docx' 'edited doc.docx' --mode text --scope body --json");
    assert.equal(different.exitCode, 1, different.stderr);
    assert.equal(JSON.parse(different.stdout).ok, true);
    const comparison = await sdk.compareDocument(bytes, edited, context(), { mode: "text", scope: "body" });
    assert.equal(comparison.equal, false);
    assert.deepEqual(JSON.parse(different.stdout).data, comparison);
    const equal = await shell.exec("docx diff 'source doc.docx' 'source doc.docx' --mode parts --scope package --json");
    assert.equal(equal.exitCode, 0, equal.stderr);
    assert.equal(JSON.parse(equal.stdout).data.equal, true);
    await writeFuseFile(fs, "/work/invalid comparison.docx", new TextEncoder().encode("Invalid archive"));
    const trouble = await shell.exec("docx diff 'source doc.docx' 'invalid comparison.docx' --mode parts --scope package --json");
    assert.equal(trouble.exitCode, 2, trouble.stderr);
    assert.equal(JSON.parse(trouble.stdout).ok, false);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built shell validates JSON stdin through the same batch schema as SDK", async () => {
  const { shell, fs } = (await fixture());
  const batch: sdk.DocumentBatchInput = { version: 1, operations: [
    { operation: "text.replace", arguments: { find: "Coast", with: "Harbor", all: true } }
  ] };
  await writeFuseFile(fs, "/work/ops.json", new TextEncoder().encode(JSON.stringify(batch)));
  try {
    assert.equal((await shell.exec("docx create --content-file content.json -o - > source.docx")).exitCode, 0);
    const input = new Uint8Array((await readFuseFile(fs, "/work/source.docx")) as Uint8Array);
    const result = await shell.exec("cat ops.json | docx batch source.docx --ops-file - --dry-run --json");
    assert.equal(result.exitCode, 0, result.stderr);
    const data = await sdk.executeDocumentBatch(input, batch, { dryRun: true, json: true }, { ...context(), encoding: { order: "input", compression: "store" } });
    assert.deepEqual(JSON.parse(result.stdout).data, data);
    const invalid = { ...batch, unexpected: true };
    await assert.rejects(sdk.executeDocumentBatch(input, invalid, { dryRun: true }, { ...context(), encoding: { order: "input", compression: "store" } }), sdk.DocxUsageError);
    const refused = await shell.exec("docx batch source.docx --ops-file - --dry-run --json", { stdin: new TextEncoder().encode(JSON.stringify(invalid)) });
    assert.equal(refused.exitCode, 2);
    assert.equal(JSON.parse(refused.stdout).ok, false);
    assert.deepEqual(new Uint8Array((await readFuseFile(fs, "/work/source.docx")) as Uint8Array), input);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built explicit plugin collisions preserve registry and deliberate replacement", async () => {
  const { shell, fs } = (await fixture());
  const replacement: DocxCommandEngine = { async execute() { return { exitCode: 4 }; } };
  try {
    assert.equal((await shell.exec("docx version --json")).exitCode, 0);
    const original = shell.commands.get("docx");
    const collision = new Shell({ fs, commands: shell.commands }).use(docxCommands({ engine: replacement }));
    await assert.rejects(collision.exec("docx version"), /already registered/);
    assert.equal(shell.commands.get("docx"), original);
    await collision.dispose();
    shell.use(docxCommands({ engine: replacement, replace: true }));
    assert.equal((await shell.exec("docx version")).exitCode, 4);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built owned numbering creation agrees across the public SDK and explicit shell plugin", async () => {
  const { shell, fs } = (await fixture());
  const operations: readonly sdk.DocxBatchItem[] = [
    { operation: "model.document.Document.part.get", receiver: { resultHandle: "document" }, arguments: {}, resultHandle: "main" },
    { operation: "model.parts.document.DocumentPart.package.get", receiver: { resultHandle: "main" }, arguments: {}, resultHandle: "package" },
    { operation: "model.parts.numbering.NumberingPart.new.call", arguments: { ownerPackage: { resultHandle: "package" } }, resultHandle: "numbering" },
    { operation: "model.parts.numbering.NumberingPart.numbering_definitions.get", receiver: { resultHandle: "numbering" }, arguments: {}, resultHandle: "definitions" },
    { operation: "model.NumberingDefinitionsView.length.get", receiver: { resultHandle: "definitions" }, arguments: {} }
  ];
  await writeFuseFile(fs, "/work/numbering.json", new TextEncoder().encode(JSON.stringify({ version: 1, operations })));
  try {
    const created = await shell.exec("docx create --content-file content.json -o - > source.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const input = new Uint8Array((await readFuseFile(fs, "/work/source.docx")) as Uint8Array);
    const model = await sdk.Document(input, context());
    const part: sdk.NumberingPart = sdk.NumberingPart.new(model.part.package);
    assert.equal(part.package, model.part.package);
    assert.equal(model.part.numbering_part, part);
    assert.equal(part.numbering_definitions.length, 0);
    const batch = await sdk.applyStyleModelBatch(input, { version: 1, operations }, context());
    const dry = await shell.exec("docx batch source.docx --ops-file numbering.json --dry-run --json");
    assert.equal(dry.exitCode, 0, dry.stderr);
    assert.deepEqual(JSON.parse(dry.stdout).data.results, batch.operationResults);
    const edited = await shell.exec("docx batch source.docx --ops-file numbering.json -o - > numbered.docx");
    assert.equal(edited.exitCode, 0, edited.stderr);
    const output = new Uint8Array((await readFuseFile(fs, "/work/numbered.docx")) as Uint8Array);
    const loaded = await sdk.Document(output, context());
    assert.equal(loaded.part.numbering_part.numbering_definitions.length, 0);
    assert.deepEqual(loaded.part.numbering_part.blob, part.blob);
    const reused = await shell.exec("docx batch numbered.docx --ops-file numbering.json -o - > reused.docx");
    assert.equal(reused.exitCode, 0, reused.stderr);
    const reusedBytes = new Uint8Array((await readFuseFile(fs, "/work/reused.docx")) as Uint8Array);
    const reopened = await sdk.Document(reusedBytes, context());
    assert.deepEqual(reopened.part.numbering_part.blob, part.blob);
    assert.deepEqual(reusedBytes, output);
    assert.deepEqual(new Uint8Array((await readFuseFile(fs, "/work/source.docx")) as Uint8Array), input);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built shell publishes pipeline statuses and applies pipefail to document failures", async () => {
  const { shell, fs } = (await fixture());
  await writeFuseFile(fs, "/work/bad.docx", new TextEncoder().encode("Invalid archive"));
  try {
    assert.equal((await shell.exec("docx text bad.docx | cat")).exitCode, 0);
    const failed = await shell.exec("set -o pipefail; docx text bad.docx --json | cat");
    assert.equal(failed.exitCode, 1);
    assert.equal(JSON.parse(failed.stdout).ok, false);
    const statuses = await shell.exec('docx text bad.docx | cat; printf "%s\\n" "${PIPESTATUS[@]}"');
    assert.equal(statuses.stdout, "1\n0\n");
    const usage = await shell.exec("set -o pipefail; docx text bad.docx --surprise | cat");
    assert.equal(usage.exitCode, 2);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built shell caller cancellation stops document admission before binary publication", async () => {
  const { shell, fs } = (await fixture());
  const controller = new AbortController();
  const reason = new Error("Stopped document input");
  const originalRead = fs.read;
  let reads = 0;
  fs.read = async (...args) => {
    reads++; controller.abort(reason);
    return originalRead(...args);
  };
  try {
    await assert.rejects(shell.exec("docx create --content-file content.json -o -", { signal: controller.signal }), error => error === reason);
    assert.equal(reads, 1);
    assert.equal((await statFusePath(fs, "/work/output.docx").then(() => true, () => false)), false);
    fs.read = originalRead;
    assert.equal((await shell.exec("docx version --json")).exitCode, 0);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built discovery and end-of-options retain common names and real failure categories", async () => {
  const { shell, fs } = (await fixture());
  try {
    const created = await shell.exec("docx create --content-file content.json -o - > ./--survey.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const text = await shell.exec("docx text --json -- '--survey.docx'");
    assert.equal(text.exitCode, 0, text.stderr);
    assert.equal(JSON.parse(text.stdout).data.text, 'Coast café 日本語 "quoted"');
    for (const resource of ["images", "tables", "properties"]) {
      const schema = await shell.exec(`docx schema ${resource} list --json`);
      assert.equal(schema.exitCode, 0, schema.stderr);
      assert.equal(JSON.parse(schema.stdout).data.operations[0].id, `${resource}.list`);
    }
    for (const alias of ["image", "table", "metadata", "replace"]) {
      assert.equal((await shell.exec(`docx ${alias} --help`)).exitCode, 2);
    }
    const missing = await shell.exec("docx text missing.docx --json");
    assert.equal(missing.exitCode, 3);
    assert.equal(JSON.parse(missing.stdout).errors[0].code, "source-failure");
    const limited = await shell.exec("docx text ./--survey.docx --limit compressedInput=1 --json");
    assert.equal(limited.exitCode, 4, limited.stderr);
    assert.equal(JSON.parse(limited.stdout).errors[0].code, "limit-exceeded");
    const bytes = new Uint8Array((await readFuseFile(fs, "/work/--survey.docx")) as Uint8Array);
    await assert.rejects(sdk.extractDocumentText(bytes, context(), { limit: [{ name: "compressedInput", value: 1 }] }), sdk.ResourceLimitError);
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});

test("built shell repeats prefixed relationships through the installed DOCX command", async () => {
  const { shell, fs } = await fixture();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relationships = `<pkg:Relationships xmlns:pkg="http://schemas.openxmlformats.org/package/2006/relationships"><pkg:Relationship Id="link" Type="${r}/hyperlink" Target="https://example.test/harbor" TargetMode="External"/></pkg:Relationships>`;
  const document = `<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:body><w:sdt><w:sdtPr><w:tag w:val="items"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><v:repeatingSectionItem/></w:sdtPr><w:sdtContent><w:p><w:hyperlink r:id="link"><w:r><w:t>Harbor</w:t></w:r></w:hyperlink></w:p></w:sdtContent></w:sdt></w:sdtContent></w:sdt></w:body></w:document>`;
  try {
    const created = await shell.exec("docx create --content-file content.json -o seed.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await sdk.readDocumentArchive(new Uint8Array(await readFuseFile(fs, "/work/seed.docx") as Uint8Array), context());
    const replacement = new Map([
      ["word/document.xml", document], ["word/_rels/document.xml.rels", relationships]
    ]);
    assert.ok([...replacement.keys()].every(name => archive.members.some(member => member.name === name)));
    await sdk.writeDocumentArchive({ ...archive, members: archive.members.map(member => replacement.has(member.name)
      ? { ...member, bytes: new TextEncoder().encode(replacement.get(member.name)!) } : member) }, {
      async write(chunk) { await writeFuseFile(fs, "/work/input.docx", chunk, { flag: "a" }); }
    }, { order: "input", compression: "store" }, context());
    const original = await readFuseFile(fs, "/work/input.docx");
    await writeFuseFile(fs, "/work/records.json", new TextEncoder().encode('[{"values":[]},{"values":[]}]'));
    for (const operation of ["controls repeat --control 1", "template apply"]) {
      const result = await shell.exec(`docx ${operation} input.docx --data-file records.json --force -o repeated.docx --json`);
      assert.equal(result.exitCode, 0, result.stdout + result.stderr);
      assert.equal(JSON.parse(result.stdout).ok, true);
      const output = new Uint8Array(await readFuseFile(fs, "/work/repeated.docx") as Uint8Array);
      assert.equal(sdk.validateDocumentArchive(await sdk.readDocumentArchive(output, context())).valid, true);
      assert.equal((await sdk.extractDocumentText(output, context())).text, "Harbor\nHarbor");
      assert.deepEqual(await readFuseFile(fs, "/work/input.docx"), original);
    }
  } finally { try { await shell.dispose(); } finally { await fs.destroy(); } }
});
