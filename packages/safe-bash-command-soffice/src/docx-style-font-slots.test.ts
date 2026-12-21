import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: Route, failure?: string) {
  const original = input.slice(), previous = encode("existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if ("stderr" in result) stderr = result.stderr;
    assert.equal(result.exitCode, failure ? 1 : 0, stderr);
    if (failure) assert.ok(stderr.includes(failure), stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) assert.deepEqual(output, previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return output;
  } finally { await fs.destroy(); }
}

// Exact inputs and glyph positions recorded from LibreOffice WASM 24.8.8.0,
// @matbee/libreoffice-converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// Run each renderer's full matrix once, with focused checks for retained wrappers.
for (const fixtures of ["docx-style-font-slots", "docx-run-font-slots", "docx-paragraph-table-font-slots"]) {
  const expected = JSON.parse(await readFile(new URL(`./fixtures/${fixtures}/expected.json`, import.meta.url), "utf8")) as Record<string, [string, string, number, number, number][]>;
  for (const route of ["command", "sync", "file", "async"] as const)
  for (const [name, reference] of Object.entries(expected)) {
    if ((route === "file" || route === "async") && !name.endsWith("hansi-only") && !name.endsWith("ascii-only")) continue;
    it(`inherits DOCX font slots: ${name} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixtures}/${name}.docx`, import.meta.url)));
      const pdf = PdfDocument.load(await convert(input, route));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.length, reference.length);
      glyphs.forEach((glyph, index) => {
        const [text, family, size, x, y] = reference[index]!;
        assert.equal(glyph.unicode, text);
        assert.equal(glyph.fontName, family);
        assert.equal(glyph.fontSize, size);
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        assert.ok(Math.abs(glyph.matrix[4] - x) <= 0.11, `${name}: glyph ${index} x`);
        assert.ok(Math.abs(glyph.baselineY - y) <= 0.11, `${name}: glyph ${index} baseline`);
      });
    });
  }
}

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function authored(parent: string, child: string, text = "ASCII FONT 123") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Parent"><w:name w:val="Parent"/><w:rPr><w:rFonts ${parent}/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Middle"><w:name w:val="Middle"/><w:basedOn w:val="Parent"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Middle"/><w:rPr><w:rFonts ${child}/></w:rPr></w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const) {
  it(`inherits ASCII through an empty intermediate style without resolving unused hAnsi (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(authored('w:ascii="Times New Roman"', 'w:hAnsiTheme="unresolved"'), route));
    assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(g => g.fontName === "LiberationSerif"));
  });
  it(`honors a child ASCII override without resolving the parent theme (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(authored('w:asciiTheme="unresolved"', 'w:ascii="Courier New"'), route));
    assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(g => g.fontName === "LiberationMono"));
  });
  it(`keeps inherited hAnsi available for non-ASCII validation (${route})`, async () => {
    await convert(authored('w:ascii="Times New Roman" w:hAnsi="Courier New"', 'w:ascii="Times New Roman"', "caf&#233;"), route, "mixed ASCII and hAnsi families");
    await convert(authored('w:ascii="Times New Roman"', 'w:hAnsiTheme="unresolved"', "caf&#233;"), route, "unresolved Latin theme selection");
    const pdf = PdfDocument.load(await convert(authored('w:hAnsi="Times New Roman"', 'w:ascii="Times New Roman"', "caf&#233;"), route));
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "café");
  });
}

for (const route of ["command", "sync"] as const)
for (const [name, paragraph, character, direct, text, family, failure] of [
  ["unused run theme over character hAnsi", 'w:ascii="Times New Roman" w:hAnsi="Times New Roman"', 'w:hAnsi="Courier New"', 'w:hAnsiTheme="unresolved"', "ASCII FONT 123", "LiberationSerif", undefined],
  ["character ASCII over paragraph font", 'w:ascii="Times New Roman" w:hAnsi="Times New Roman"', 'w:ascii="Courier New"', 'w:hAnsiTheme="unresolved"', "ASCII FONT 123", "LiberationMono", undefined],
  ["used run hAnsi override", 'w:ascii="Times New Roman" w:hAnsi="Times New Roman"', 'w:hAnsi="Arial"', 'w:hAnsi="Times New Roman"', "caf&#233;", "LiberationSerif", undefined],
  ["used character hAnsi conflict", 'w:ascii="Times New Roman" w:hAnsi="Times New Roman"', 'w:hAnsi="Courier New"', "", "caf&#233;", undefined, "mixed ASCII and hAnsi families"],
  ["used run hAnsi theme", 'w:ascii="Times New Roman" w:hAnsi="Times New Roman"', "", 'w:hAnsiTheme="unresolved"', "caf&#233;", undefined, "unresolved Latin theme selection"]
] as const) it(`merges run font slots before validating ${name} (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:pStyle w:val="P"/></w:pPr><w:r><w:rPr><w:rStyle w:val="C"/><w:rFonts ${direct}/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr><w:rFonts ${paragraph}/></w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:rFonts ${character}/></w:rPr></w:style></w:styles>`)
  });
  const output = await convert(input, route, failure);
  if (failure) return;
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text === "caf&#233;" ? "café" : text);
  assert.ok(glyphs.every(glyph => glyph.fontName === family));
});

for (const route of ["command", "sync"] as const)
for (const [selection, text, failure] of [
  ['w:hAnsiTheme="unresolved"', "ASCII FONT 123", undefined],
  ['w:hAnsi="Courier New"', "caf&#233;", "mixed ASCII and hAnsi families"],
  ['w:hAnsiTheme="unresolved"', "caf&#233;", "unresolved Latin theme selection"]
] as const) it(`validates only used paragraph slots over table ASCII: ${selection}, ${text} (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="T"/></w:tblPr><w:tblGrid><w:gridCol w:w="3600"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:pStyle w:val="P"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="T"><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr><w:rFonts ${selection}/></w:rPr></w:style></w:styles>`)
  });
  const output = await convert(input, route, failure);
  if (!failure) assert.ok(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.every(glyph => glyph.fontName === "LiberationSerif"));
});

for (const fixture of ["docx-style-font-slots/paragraph-parent-hansi-only", "docx-run-font-slots/direct-table-hansi-only", "docx-paragraph-table-font-slots/paragraph-table-hansi-only"])
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps DOCX font slots bounded and atomic on ${failure} (${route}, ${fixture})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > input.byteLength + 2048) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("style font storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "retained storage reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
