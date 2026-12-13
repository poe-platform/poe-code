import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-style-left/spans.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = await PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.15, `${actual} != ${expected}`);
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const [name, expected] of Object.entries(cases))
for (const route of !name.includes("-") ? ["command", "sync", "file", "async"] as const : ["command", "sync"] as const)
it(`inherits table paragraph left indentation with selection and direct resets: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-left/${name.includes("-") ? "table-paragraph-returned-next-left" : "table-style-indent-next-left"}-${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => String(s[0]).trimEnd()).join(""));
  let index = 0;
  for (const [rawText, x, y] of expected) {
    const text = String(rawText).trimEnd();
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (let offset = 0; offset < String(text).length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});


function authored({conditional = "", defaults = "120", whole = "360", derived = "", normal = "", paragraph = "", direct = "", numbering = "", styleNumbering = false, table = true} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const indent = (value: string) => value === "" ? "" : `<w:ind w:left="${value}"/>`;
  const list = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr>${table ? '<w:tblStyle w:val="Derived"/>' : ""}<w:tblLook w:val="0620"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr>${paragraph || styleNumbering ? '<w:pStyle w:val="Para"/>' : ""}${indent(direct)}${numbering && !styleNumbering ? list : ""}</w:pPr>${run("Alpha beta gamma delta epsilon zeta")}</w:p></w:tc></w:tr></w:tbl><w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr>${indent(defaults)}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr>${indent(normal)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="ParaBase"><w:pPr>${indent(paragraph)}${styleNumbering ? list : ""}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="table" w:styleId="Base">${conditional ? `<w:tblStylePr w:type="${conditional}"><w:pPr>${indent(whole)}</w:pPr></w:tblStylePr>` : `<w:pPr>${indent(whole)}</w:pPr>`}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/><w:pPr>${indent(derived)}</w:pPr></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${ns}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="none"/><w:pPr>${indent(numbering)}</w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
}

for (const route of ["command", "sync"] as const)
it(`resolves inherited table left indentation below paragraph and numbering overrides (${route})`, async () => {
  const control = await convert(authored({table: false, direct: "0"}), route);
  const firstX = control.glyphs.find(g => g.unicode === "A")!.matrix[4];
  for (const [label, options, expected] of [
    ["document defaults seed derived table style", {}, "120"],
    ["inherited wholeTable conditional over default", {conditional: "wholeTable", defaults: "0"}, "360"],
    ["inherited firstRow conditional over default", {conditional: "firstRow", defaults: "0"}, "360"],
    ["parent inheritance without competing default", {defaults: ""}, "360"],
    ["parent matches document default", {defaults: "360"}, "360"],
    ["explicit derived value over default", {derived: "360"}, "360"],
    ["derived table zero", {derived: "0"}, "0"],
    ["signed table indentation", {derived: "-120"}, "-120"],
    ["Normal paragraph style zero", {normal: "0"}, "0"],
    ["paragraph basedOn", {paragraph: "240"}, "240"],
    ["direct zero", {direct: "0"}, "0"],
    ["direct over paragraph", {direct: "180", paragraph: "240"}, "180"],
    ["direct numbering over table", {numbering: "180"}, "180"],
    ["direct numbering over paragraph", {numbering: "180", paragraph: "240"}, "180"],
    ["paragraph over inherited numbering", {numbering: "180", paragraph: "240", styleNumbering: true}, "240"],
    ["inherited numbering over table", {numbering: "180", styleNumbering: true}, "180"],
    ["direct zero over numbering", {numbering: "180", direct: "0"}, "0"],
    ["document fallback", {whole: ""}, "120"]
  ] as const) {
    const page = await convert(authored(options), route);
    const direct = await convert(authored({...options, table: false, direct: expected}), route);
    assert.deepEqual(page, direct, label);
    // A real authored shift is required, including every continuation line.
    const glyphs = page.glyphs;
    const start = glyphs.findIndex(g => g.unicode === "A"), end = glyphs.length - "After".length;
    const cell = glyphs.slice(start, end), baselines = [...new Set(cell.map(g => g.baselineY))];
    assert.ok(baselines.length >= 2, label);
    for (const y of baselines) close(cell.find(g => g.baselineY === y)!.matrix[4], firstX + Number(expected) / 20);
  }
});
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table paragraph left indentation bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("table style storage failed");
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
