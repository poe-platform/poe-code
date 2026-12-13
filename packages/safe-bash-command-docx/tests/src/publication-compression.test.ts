import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseFile, statFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { readArchive, type ArchiveContext, type DocumentArchive } from "safe-bash-docx-engine/archive";
import { writeArchive } from "safe-bash-docx-engine/archive-write";
import { createDocxCommand } from "../../src/index.js";
import { paragraph, table, textFixture } from "../engine-fixtures/fixtures/text.js";

const encoder = new TextEncoder();
const context = { signal: new AbortController().signal } satisfies ArchiveContext;
const attachmentCap = 10 * 1024 * 1024;
const input = new Uint8Array(readFileSync(new URL("../fixtures/compression/input.docx", import.meta.url)));

function filesystem(maxFileBytes = attachmentCap) {
  const backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, { maxFileBytes, maxBytes: 64 * 1024 * 1024 });
  onTestFinished(async () => { await fs.destroy(); await backing.destroy(); });
  return fs;
}
async function command(fs: FuseFileSystem, args: string[], signal = context.signal) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDocxCommand().execute({
    command: "docx", args, cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}
async function encode(archive: DocumentArchive) {
  const chunks: Uint8Array[] = [];
  await writeArchive(archive, { async write(bytes) { chunks.push(bytes); } }, { order: "input", compression: "deflate" }, context);
  return new Uint8Array(Buffer.concat(chunks));
}
const title = ["properties", "set", "/input.docx", "--name", "title", "--value", "Reviewed"];

it("keeps the attached title-only edit compact and preserves source and untouched XML", async () => {
  const fs = filesystem();
  await writeFuseFile(fs, "/input.docx", input);
  expect(await command(fs, ["validate", "/input.docx"])).toMatchObject({ exitCode: 0 });
  expect(await command(fs, [...title, "-o", "/output.docx"])).toMatchObject({ exitCode: 0, stderr: "" });
  const output = await readFuseFile(fs, "/output.docx");
  expect(output.length).toBeLessThan(input.length * 3);
  const reopened = await readArchive(output, context);
  for (const member of (await readArchive(input, context)).members) {
    if (member.name === "[Content_Types].xml" || member.name === "_rels/.rels") continue;
    expect(reopened.members.find(item => item.name === member.name)!.bytes).toEqual(member.bytes);
  }
  expect(await readFuseFile(fs, "/input.docx")).toEqual(input);
  expect(await command(fs, ["validate", "/output.docx"])).toMatchObject({ exitCode: 0 });
  expect((await command(fs, ["properties", "get", "/output.docx", "--name", "title"])).stdout.toString()).toContain("Reviewed");
});

it.each([
  ["text", "replace", "/input.docx", "--find", "Coast", "--with", "Harbor", "--first"],
  ["tables", "set", "/input.docx", "--table", "1", "--cell", "A1", "--text", "Harbor"]
])("compresses native edits: %s %s", async (...args) => {
  const fs = filesystem();
  const source = await textFixture(paragraph("Coast ".repeat(500)) + table([paragraph("Coast")]));
  await writeFuseFile(fs, "/input.docx", source);
  expect(await command(fs, [...args, "-o", "/output.docx"])).toMatchObject({ exitCode: 0, stderr: "" });
  const output = await readFuseFile(fs, "/output.docx");
  expect(output.length).toBeLessThan(source.length / 2);
  expect((await command(fs, ["text", "/output.docx"])).stdout.toString()).toContain("Harbor");
  expect(await command(fs, ["validate", "/output.docx"])).toMatchObject({ exitCode: 0 });
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source);
});

it("compresses create and extract/pack output through quota-backed publication", async () => {
  const fs = filesystem();
  const content = { version: 1, blocks: [{ kind: "paragraph", text: "Coastal observations. ".repeat(1000) }] };
  expect(await command(fs, ["create", "--content-json", JSON.stringify(content), "-o", "/created.docx"])).toMatchObject({ exitCode: 0 });
  const created = await readFuseFile(fs, "/created.docx");
  expect(created.length).toBeLessThan(5000);
  expect(await command(fs, ["extract", "/created.docx", "--output-dir", "/tree", "--allow-partial-output"])).toMatchObject({ exitCode: 0 });
  expect(await command(fs, ["pack", "/tree/manifest.json", "-o", "/packed.docx"])).toMatchObject({ exitCode: 0 });
  const packed = await readFuseFile(fs, "/packed.docx");
  expect(packed.length).toBeLessThan(5000);
  expect((await readArchive(packed, context)).members).toEqual((await readArchive(created, context)).members);
  expect(await command(fs, ["validate", "/packed.docx"])).toMatchObject({ exitCode: 0 });
});

it("keeps an expanded package larger than the configured file cap deliverable and preserves binary content", async () => {
  const fileCap = 64 * 1024;
  const fs = filesystem(fileCap);
  const archive = await readArchive(await textFixture(paragraph("Coast")), context);
  const media = new Uint8Array(fileCap + 1024);
  for (let i = 0; i < media.length; i++) media[i] = i % 256;
  const members = archive.members.map(member => member.name === "[Content_Types].xml" ? {
    ...member, bytes: encoder.encode(new TextDecoder().decode(member.bytes).replace("</Types>", '<Default Extension="bin" ContentType="application/octet-stream"/></Types>'))
  } : member);
  members.push({ name: "word/media/payload.bin", bytes: media, directory: false, modified: new Date("1980-01-01T00:00:00Z") });
  const source = await encode({ ...archive, members });
  await writeFuseFile(fs, "/input.docx", source);
  expect(await command(fs, [...title, "-o", "/output.docx"])).toMatchObject({ exitCode: 0, stderr: "" });
  const output = await readFuseFile(fs, "/output.docx");
  expect(output.length).toBeLessThan(fileCap);
  expect(output.length).toBeLessThan(source.length * 3);
  const reopened = await readArchive(output, context);
  expect(Buffer.from(reopened.members.find(member => member.name === "word/media/payload.bin")!.bytes).equals(Buffer.from(media))).toBe(true);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source);
});

it("preserves conflicts, atomic in-place edits, cancellation, and output quotas", async () => {
  const fs = filesystem();
  const source = await textFixture(paragraph("Coast ".repeat(500)));
  await writeFuseFile(fs, "/input.docx", source);
  await writeFuseFile(fs, "/output.docx", encoder.encode("keep"));
  expect(await command(fs, [...title, "-o", "/output.docx"])).toMatchObject({ exitCode: 1 });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/output.docx"))).toBe("keep");
  expect(await command(fs, [...title, "--in-place", "--limit", "retainedBytes=1000"])).toMatchObject({ exitCode: 4 });
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source);
  expect(await command(fs, [...title, "--in-place"])).toMatchObject({ exitCode: 0 });
  expect((await readFuseFile(fs, "/input.docx")).length).toBeLessThan(source.length / 2);
  expect(await command(fs, ["validate", "/input.docx"])).toMatchObject({ exitCode: 0 });
  const cancelled = new AbortController(); cancelled.abort();
  await expect(command(fs, [...title, "-o", "/cancelled.docx"], cancelled.signal)).rejects.toThrow();
  await expect(statFusePath(fs, "/cancelled.docx")).rejects.toMatchObject({ code: "ENOENT" });
  const limited = filesystem(1000);
  expect(await command(limited, ["create", "-o", "/too-large.docx"])).toMatchObject({ exitCode: 3 });
  await expect(statFusePath(limited, "/too-large.docx")).rejects.toMatchObject({ code: "ENOENT" });
});

it("leaves the original intact when cancellation interrupts compressed in-place publication", async () => {
  const fs = filesystem();
  const source = await textFixture(paragraph("Coast ".repeat(500)));
  await writeFuseFile(fs, "/input.docx", source);
  const controller = new AbortController();
  const publish = fs.publish!.bind(fs);
  let attempted = false;
  fs.publish = async (...args) => {
    attempted = true;
    controller.abort();
    return publish(...args);
  };
  await expect(command(fs, [...title, "--in-place"], controller.signal)).rejects.toThrow();
  expect(attempted).toBe(true);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(source);
});
