import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function document(kind: "footnote" | "endnote", start: string, global = false) {
  const properties = `<w:${kind}Pr><w:numStart w:val="${start}"/></w:${kind}Pr>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[8, 3].map(id => `<w:p><w:r><w:t>Before</w:t><w:${kind}Reference w:id="${id}"/><w:t>after.</w:t></w:r></w:p>`).join("")}<w:sectPr>${global ? "" : properties}</w:sectPr></w:body></w:document>`,
    "word/settings.xml": `<w:settings xmlns:w="${w}">${global ? properties : ""}</w:settings>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}">${[3, 8].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Note${id}.</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const start of [1, 5]) it(`${kind} section starting number ${start} (${route})`, async () => {
  const glyphs = await convert(document(kind, String(start)), route);
  const labels = kind === "footnote" ? [String(start), String(start + 1)] : start === 1 ? ["i", "ii"] : ["v", "vi"];
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before${labels[0]}after.Before${labels[1]}after.${labels[0]}Note8.${labels[1]}Note3.`);
  const after = glyphs[6 + labels[0]!.length]!;
  assert.equal(after.baselineY, glyphs[0]!.baselineY);
  assert.equal(after.fontSize, glyphs[0]!.fontSize);
  assert.ok(after.matrix[4] > glyphs[6]!.matrix[4]);
});
for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`${kind} retains authored global start (${route})`, async () => {
  const glyphs = await convert(document(kind, "5", true), route);
  assert.ok(glyphs.map(g => g.unicode).join("").startsWith(`Before${kind === "footnote" ? "5" : "v"}after.`));
});

// LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2:
// recorded section starts 1/5 produce 1,2 / 5,6 and i,ii / v,vi.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const start of [1, 5]) it(`recorded ${kind} start ${start} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-start/note-numbering-${kind}-start-${start}-section.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const text = glyphs.map(g => g.unicode).join("");
  const labels = kind === "footnote" ? [String(start), String(start + 1)] : start === 1 ? ["i", "ii"] : ["v", "vi"];
  assert.equal(text, `Before ${labels[0]}after.Before ${labels[1]}after.Second body paragraph.${labels[0]}Before Abc xyz AfterSecond paragraph${labels[1]}Before Note two AfterSecond paragraph`);
});
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["invalid start", "output limit", "cancellation"] as const)
it(`${kind} starting number preserves source and previous output on ${failure}`, async () => {
  const input = document(kind, failure === "invalid start" ? "1.5" : "5");
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    let stderr = "";
    const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
      failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes(`Invalid DOCX ${kind} starting number`), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const kind of ["footnote", "endnote"] as const)
it(`${kind} starting number keeps retained storage reads and writes bounded`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    return write.call(this, position, bytes);
  });
  await convert(document(kind, "5"), "command");
  assert.ok(largestRead > 0 && largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite > 0 && largestWrite <= 16384, `write ${largestWrite}`);
});
