import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createDocxInspectionCommandEngine, readArchive } from "../../src/sdk.js";
import { textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";

const properties = '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>';
const grid = '<w:tblGrid><w:gridCol w:w="1440"/></w:tblGrid>';
const row = '<w:tr><w:tc><w:p><w:r><w:t>Keep 日本 🌊</w:t></w:r></w:p></w:tc></w:tr>';
const nested = `<w:tbl>${properties}${grid}${row}</w:tbl>`;
const rows = `<w:tr><w:tc>${nested}<w:p/></w:tc></w:tr>${row}`;
const body = `<w:tbl>${properties}${grid}${rows}</w:tbl>`;
const encode = (text: string) => new TextEncoder().encode(text);

async function command(args: string[], source: Uint8Array, replacement = "") {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const sentinel = encode("Keep existing destination");
  await writeFuseFile(filesystem, "/source.docx", source);
  await writeFuseFile(filesystem, "/existing.docx", sentinel);
  await writeFuseFile(filesystem, "/replacement.xml", encode(replacement));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(encode), filesystem, cwd: "/", signal: textContext.signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  return { result, filesystem, sentinel, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

it.each([true, false])("validates table order through the command: valid=%s", async valid => {
  const source = await textFixture(valid ? body : `<w:tbl>${rows}${properties}${grid}</w:tbl>`);
  const { result, stdout } = await command(["validate", "/source.docx", "--json"], source);
  expect(result.exitCode).toBe(valid ? 0 : 1);
  const report = JSON.parse(stdout.toString());
  expect(report.ok).toBe(valid);
  if (valid) expect(report.data.valid).toBe(true);
  else expect(report.errors).toContainEqual(expect.objectContaining({ code: "invalid-package", part: "/word/document.xml", location: expect.stringContaining("/tbl[") }));
});

it("exposes the missing-properties compatibility warning through public validation", async () => {
  const source = await textFixture(`<w:tbl>${grid}${row}</w:tbl>`);
  const { result, stdout } = await command(["validate", "/source.docx", "--json"], source);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(stdout.toString()).warnings).toContainEqual({
    code: "partial-validation",
    message: "core-v1 accepts missing tblPr for compatibility; Strict and Transitional schemas require exactly one tblPr before tblGrid."
  });
});

it.each([
  ["--output", "/new.docx", "--json"],
  ["--output", "/existing.docx", "--force", "--json"],
  ["--in-place", "--json"],
  ["--output", "-"]
])("rejects invalid XML atomically with output options %j", async (...output) => {
  const source = await textFixture(body);
  const replacement = `<w:document xmlns:w="${w}"><w:body><w:tbl>${rows}${properties}${grid}</w:tbl></w:body></w:document>`;
  const { result, filesystem, sentinel, stdout } = await command(["xml", "set", "/source.docx", "--part", "/word/document.xml", "--file", "/replacement.xml", ...output], source, replacement);
  expect(result.exitCode).toBe(1);
  expect(await readFuseFile(filesystem, "/source.docx")).toEqual(source);
  expect(await readFuseFile(filesystem, "/existing.docx")).toEqual(sentinel);
  await expect(readFuseFile(filesystem, "/new.docx")).rejects.toMatchObject({ code: "ENOENT" });
  if (output.includes("--json")) expect(JSON.parse(stdout.toString()).ok).toBe(false);
  else expect(stdout.length).toBe(0);
});

it("publishes admitted XML bytes without rewriting table properties, rows or nested content", async () => {
  const source = await textFixture(body);
  const replacement = `<w:document xmlns:w="${w}"><w:body>${body}<w:p/></w:body></w:document>`;
  const { result, filesystem, stderr } = await command(["xml", "set", "/source.docx", "--part", "/word/document.xml", "--file", "/replacement.xml", "--output", "/new.docx"], source, replacement);
  expect(result.exitCode, stderr).toBe(0);
  const before = await readArchive(source, textContext);
  const after = await readArchive(await readFuseFile(filesystem, "/new.docx"), textContext);
  for (const member of before.members) {
    expect(after.members.find(candidate => candidate.name === member.name)?.bytes).toEqual(member.name === "word/document.xml" ? encode(replacement) : member.bytes);
  }
});
