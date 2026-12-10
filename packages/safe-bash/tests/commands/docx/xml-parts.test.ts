import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { snapshotFiles } from "./filesystem.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentArchive, readDocumentArchive, writeArchive } from "../../../../safe-bash-docx-engine/src/index.js";
import { createDocxInspectionCommandEngine } from "../../../../safe-bash-command-docx/src/inspection-command.js";
import { docxCommands } from "../../../src/commands/docx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { agentCommands } from "../../../src/plugins/index.js";
import { Shell } from "../../../src/shell/index.js";

const encoder = new TextEncoder();
const limits = { maxArchiveBytes: 131072, maxEntryBytes: 65536, maxTotalBytes: 131072, maxMembers: 32,
  maxPathBytes: 256, maxDepth: 32, maxExtraBytes: 1024, maxCommentBytes: 1024,
  maxRetainedBytes: 32 * 1024 * 1024, chunkSize: 1024 };
const context = { limits, signal: new AbortController().signal };
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const replacement = encoder.encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t xml:space="preserve">  Bay café 日本語  </w:t></w:r></w:p></w:body></w:document>`);

async function fixture(utf16 = false, binary = false) {
  const archive = await createDocumentArchive({}, context);
  const xml = utf16 ? new Uint8Array(Buffer.concat([Buffer.from([255, 254]), Buffer.from(`<?xml version="1.0" encoding="UTF-16"?>${new TextDecoder().decode(replacement)}`, "utf16le")]))
    : encoder.encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Harbor draft</w:t></w:r></w:p></w:body></w:document>`);
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/source.docx": "", "/work/change.xml": Buffer.from(replacement), "/work/existing.docx": "Keep this destination" })) {
    await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const members = archive.members.map(member => member.name === "word/document.xml" ? { ...member, bytes: xml } : member);
  if (binary) {
    const types = members.findIndex(member => member.name === "[Content_Types].xml");
    members[types] = { ...members[types]!, bytes: encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>') };
    members.push({ ...members[0]!, name: "word/payload.bin", bytes: new Uint8Array([0, 255, 128, 13, 10]) });
  }
  await writeArchive({ ...archive, members },
    { async write(bytes) { await writeFuseFile(volume, "/work/source.docx", Buffer.from(bytes), {flag:'a'}); } }, { order: "input", compression: "store" }, context);
  const fs = volume;
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands()).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits }) }));
  return { shell, volume, xml, fs };
}

test("docx XML raw bytes survive UTF-16 Shell pipes and redirection", async () => {
  const { shell, volume, xml } = await fixture(true);
  try {
    const direct = await shell.exec("docx xml get source.docx --part /word/document.xml --raw");
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.deepEqual(direct.stdoutBytes, xml);
    assert.equal(direct.stderr, "");
    const piped = await shell.exec("docx xml get source.docx --part /word/document.xml --raw | cat > raw.xml");
    assert.equal(piped.exitCode, 0, piped.stderr);
    assert.deepEqual(await readFuseFile(volume, "/work/raw.xml"), xml);
    const pretty = await shell.exec("docx xml get source.docx --part /word/document.xml --pretty");
    assert.equal(pretty.exitCode, 0, pretty.stderr);
    assert.ok(pretty.stdout.includes("  Bay café 日本語  "));
  } finally { await shell.dispose(); }
});

test("docx XML replacement stdin publishes pure package stdout and retains unrelated parts", async () => {
  const { shell, volume } = await fixture();
  const before = await readFuseFile(volume, "/work/source.docx");
  try {
    const result = await shell.exec("cat change.xml | docx xml set source.docx --part /word/document.xml --file - --output -");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = await readDocumentArchive(result.stdoutBytes, context);
    const original = await readDocumentArchive(before, context);
    for (const member of original.members) {
      assert.deepEqual(output.members.find(candidate => candidate.name === member.name)?.bytes,
        member.name === "word/document.xml" ? replacement : member.bytes, member.name);
    }
    assert.deepEqual(await readFuseFile(volume, "/work/source.docx"), before);
  } finally { await shell.dispose(); }
});

test("docx XML dry run validates without mutation and rejects dual stdin before reading", async () => {
  const { shell, volume } = await fixture();
  const before = (await snapshotFiles(volume));
  try {
    const result = await shell.exec("docx xml set source.docx --part /word/document.xml --file change.xml --dry-run --output - --json");
    assert.equal(result.exitCode, 0, result.stderr);
    const envelope = JSON.parse(result.stdout) as { ok: boolean; operation: string; data: { dryRun: boolean; output: unknown } };
    assert.equal(envelope.ok, true);
    assert.equal(envelope.operation, "xml.set");
    assert.equal(envelope.data.dryRun, true);
    assert.equal(envelope.data.output, null);
    assert.deepEqual((await snapshotFiles(volume)), before);
    const conflict = await shell.exec("docx xml set - --part /word/document.xml --file - --output -", {
      stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("conflicting stdin was acquired"); } },
    });
    assert.equal(conflict.exitCode, 2);
    assert.equal(conflict.stdout, "");
  } finally { await shell.dispose(); }
});

test("docx XML rejects malformed replacement and dangling relationships before publication", async () => {
  const { shell, volume } = await fixture();
  const before = (await snapshotFiles(volume));
  try {
    for (const [part, bytes] of [
      ["/word/document.xml", encoder.encode("<w:document>")],
      ["/word/document.xml", new Uint8Array([255, 0, 60, 0])],
      ["/word/document.xml", encoder.encode(`<w:document xmlns:w="${namespace}" xmlns:v="urn:coastal:extension"><w:body><v:unknown>opaque</v:unknown></w:body></w:document>`)],
      ["/_rels/.rels", encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="missing" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/absent.xml"/></Relationships>')],
    ] as const) {
      const result = await shell.exec(`docx xml set source.docx --part '${part}' --file - --output existing.docx --force --json`, { stdin: bytes });
      assert.equal(result.exitCode, 1, result.stderr);
      const envelope = JSON.parse(result.stdout) as { ok: boolean; affected: number; data: unknown };
      assert.equal(envelope.ok, false);
      assert.equal(envelope.affected, 0);
      assert.equal(envelope.data, null);
      assert.deepEqual((await snapshotFiles(volume)), before);
    }
  } finally { await shell.dispose(); }
});

test("docx XML rejects binary part reads and replacements without publication", async () => {
  const { shell, volume } = await fixture(false, true);
  const before = (await snapshotFiles(volume));
  try {
    for (const command of [
      "docx xml get source.docx --part /word/payload.bin --raw",
      "docx xml set source.docx --part /word/payload.bin --file change.xml --output result.docx",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("unsupported-edit"));
      assert.deepEqual((await snapshotFiles(volume)), before);
    }
  } finally { await shell.dispose(); }
});

test("docx XML file publication honors explicit output force alias and in-place intent", async () => {
  const { shell, volume } = await fixture();
  const before = await readFuseFile(volume, "/work/source.docx");
  const base = "docx xml set source.docx --part /word/document.xml --file change.xml";
  try {
    const dryRun = await shell.exec(`${base} --output reviewed.docx --dry-run --json`);
    assert.equal(dryRun.exitCode, 0, dryRun.stderr);
    assert.equal((await readFuseDirectory(volume, "/work")).some(entry => Buffer.from(entry.name).toString() === "/work/reviewed.docx".slice("/work/".length)), false);
    const created = await shell.exec(`${base} --output reviewed.docx --json`);
    assert.equal(created.exitCode, 0, created.stderr);
    const envelope = JSON.parse(created.stdout) as { ok: boolean; affected: number; data: { output: { path: string } } };
    assert.equal(envelope.ok, true);
    assert.equal(envelope.affected, 1);
    assert.equal(envelope.data.output.path, "/work/reviewed.docx");
    const output = await readDocumentArchive(await readFuseFile(volume, "/work/reviewed.docx"), context);
    assert.deepEqual(output.members.find(member => member.name === "word/document.xml")?.bytes, replacement);
    assert.deepEqual(await readFuseFile(volume, "/work/source.docx"), before);
    const conflict = await shell.exec(`${base} --output existing.docx --json`);
    assert.equal(conflict.exitCode, 1, conflict.stderr);
    assert.equal(JSON.parse(conflict.stdout).errors[0].code, "conflict");
    assert.equal(Buffer.from(await readFuseFile(volume, "/work/existing.docx")).toString("utf8"), "Keep this destination");
    const forced = await shell.exec(`${base} --output existing.docx --force --json`);
    assert.equal(forced.exitCode, 0, forced.stderr);
    assert.deepEqual(await readFuseFile(volume, "/work/existing.docx"), await readFuseFile(volume, "/work/reviewed.docx"));
    await linkFusePath(volume, "/work/source.docx", "/work/alias.docx");
    const alias = await shell.exec(`${base} --output alias.docx --force --json`);
    assert.equal(alias.exitCode, 1, alias.stderr);
    assert.equal(JSON.parse(alias.stdout).errors[0].code, "conflict");
    assert.deepEqual(await readFuseFile(volume, "/work/source.docx"), before);
    const inPlace = await shell.exec(`${base} --in-place --json`);
    assert.equal(inPlace.exitCode, 0, inPlace.stderr);
    const changed = await readDocumentArchive(await readFuseFile(volume, "/work/source.docx"), context);
    assert.deepEqual(changed.members.find(member => member.name === "word/document.xml")?.bytes, replacement);
    assert.equal((await readFuseDirectory(volume, "/work")).map(entry => Buffer.from(entry.name).toString()).some(name => String(name).startsWith(".docx-stage-")), false);
  } finally { await shell.dispose(); }
});

test("docx XML engine bounds publication metadata before creating a long output destination", async () => {
  const { shell, volume, fs } = await fixture();
  const directory = "/work/" + Array.from({ length: 35 }, () => "coastal".repeat(28)).join("/");
  await mkdirFusePath(volume, directory, { recursive: true });
  try {
    const result = await createDocxInspectionCommandEngine({ limits }).execute({
      args: ["xml", "set", "source.docx", "--part", "/word/document.xml", "--file", "change.xml", "--output", `${directory}/review.docx`, "--json", "--limit", "serializedOutput=6000"].map(value => encoder.encode(value)),
      cwd: "/work", filesystem: fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 4);
    assert.deepEqual(await readFuseDirectory(volume, directory), []);
  } finally { await shell.dispose(); }
});
