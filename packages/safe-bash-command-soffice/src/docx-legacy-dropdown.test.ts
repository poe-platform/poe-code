import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-legacy-dropdown/expected.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Legacy dropdowns paint static
// selected text without widgets. Missing result selects entry zero, not default.
// Compare glyph positions within 0.2pt for independent font-layout rounding.
for (const reference of references) it(`paints the legacy dropdown selection: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-legacy-dropdown/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.equal(page.extractText().trim(), reference.text.trim());
  assert.equal((await PDFDocument.load(files.get("/source.pdf")!)).getForm().getFields().length, 0);
  const glyphs = page.evaluateDisplayList().glyphs;
  const chars = reference.glyphs;
  assert.equal(glyphs.length, chars.length);
  for (const [i, glyph] of glyphs.entries()) {
    const expected = chars[i]!;
    assert.equal(glyph.unicode, expected.c);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.2, `${expected.c}: x ${glyph.matrix[4]}`);
    assert.ok(Math.abs(glyph.matrix[5] - (792 - expected.y)) < 0.2, `${expected.c}: y ${glyph.matrix[5]}`);
  }
  assert.equal(createHash("sha256").update(files.get("/source.docx")!).digest("hex"), reference.inputSHA256);
});

for (const route of ["file", "command"] as const) it(`resolves the dropdown through the ${route} route`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-legacy-dropdown/dropdown.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const format = `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: String(route === "command")}})}`;
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const signal = new AbortController().signal;
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, signal, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.getPage(0).extractText().trim(), references[0]!.text.trim());
    assert.equal((await PDFDocument.load(await readFuseFile(fs, "/output/source.pdf"))).getForm().getFields().length, 0);
    assert.equal(createHash("sha256").update(await readFuseFile(fs, "/source.docx")).digest("hex"), references[0]!.inputSHA256);
  } finally {await fs.destroy();}
});

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function dropdown(instruction: string, entries: string, cache: string, result = '<w:result w:val="0"/>') {
  return `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:ddList>${result}${entries}</w:ddList></w:ffData></w:fldChar></w:r>`
    + `<w:r><w:instrText>${instruction.slice(0, 6)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(6)}</w:instrText></w:r>`
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
}
async function bodyPdf(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]), result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return PdfDocument.load(files.get("/input.pdf")!).getPage(0).extractText().trim();
}
it("handles split instructions, empty caches and selections, and adjacent field boundaries", async () => {
  assert.equal(await bodyPdf(run("Before ")
    + dropdown(" formdropdown ".padEnd(256), '<w:listEntry w:val="A&amp;B"/>', "")
    + dropdown("FORMDROPDOWN", '<w:listEntry w:val=""/>', run("STALE"))
    + dropdown("FORMDROPDOWN", '<w:listEntry w:val=" Sam"/>', run("OLD") + dropdown("UNKNOWN", "", run("NESTED")) + run(" CACHE"))
    + run(" After")), "Before A&B Sam After");
});
it("keeps unknown instructions and unresolved dropdown metadata as cached text", async () => {
  const entry = '<w:listEntry w:val="Selected"/>';
  assert.equal(await bodyPdf(
    dropdown("UNKNOWN", entry, run("Unknown "))
    + dropdown("FORMDROPDOWN extra", entry, run("Extra "))
    + dropdown("FORMDROPDOWN".padEnd(257), entry, run("Long "))
    + dropdown("FORMDROPDOWN", "", run("Missing "))
    + dropdown("FORMDROPDOWN", entry, run("Range"), '<w:result w:val="9"/>')), "Unknown Extra Long Missing Range");
});
for (const format of ["odt", "txt"]) it(`preserves the existing ${format} dropdown cache behavior`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-legacy-dropdown/dropdown.docx", import.meta.url)));
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  if (format === "txt") assert.ok(new TextDecoder().decode(files.get("/source.txt")).includes("STALE"));
  else {
    const pdf = await runSofficeCli(["--convert-to", "pdf", "/source.odt"], files);
    assert.equal(pdf.exitCode, 0, pdf.stderr);
    assert.ok(PdfDocument.load(files.get("/source.pdf")!).getPage(0).extractText().includes("STALE"));
  }
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`keeps dropdown export atomic and releases storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-legacy-dropdown/dropdown.docx", import.meta.url)));
  const reason = new Error("dropdown storage failed"), saved = encode("previous PDF");
  let injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode !== "budget" && new TextDecoder().decode(bytes) === "Sam") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw reason;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.pdf", saved);
    let diagnostic = "";
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(pending, error => error === reason);
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});
