import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-style-first-line/spans.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: Route, invalid = false) {
  const original = input.slice(), previous = encode("existing PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, invalid ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const bytes = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (invalid) { assert.deepEqual(bytes, previous); return; }
    const pdf = await PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.15, `${actual} != ${expected}`);
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
// The existing table-origin rounding differs by 0.1 pt; the authored indent is 18 pt.
for (const route of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(cases))
it(`inherits table first-line indentation and wrapping: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-first-line/${name}.docx`, import.meta.url)));
  const page = (await convert(input, route))!;
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => String(s[0]).trimEnd()).join(""));
  let index = 0;
  for (const [rawText, x, y] of expected) {
    const text = String(rawText).trimEnd();
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (let offset = 0; offset < text.length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});

function authored(paragraph = "", styles = "", firstLine = "360", derived = "", region = "") {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const indent = `<w:pPr><w:ind w:firstLine="${firstLine}"/></w:pPr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Child"/><w:tblCellMar><w:left w:w="0"/><w:right w:w="0"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>Before</w:t><w:br/><w:t>After</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:styleId="Base">${region ? `<w:tblStylePr w:type="${region}">${indent}</w:tblStylePr>` : indent}</w:style><w:style w:type="table" w:styleId="Child"><w:basedOn w:val="Base"/>${derived}</w:style>${styles}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${ns}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:firstLine="180"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`)
  });
}
const style = '<w:style w:type="paragraph" w:styleId="P"><w:pPr><w:ind w:firstLine="180"/></w:pPr></w:style>';
const defaults = '<w:docDefaults><w:pPrDefault><w:pPr><w:ind w:firstLine="0"/></w:pPr></w:pPrDefault></w:docDefaults>';
const numbering = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
for (const route of ["command", "sync"] as const) {
  for (const [name, paragraph, styles, first, continuation, derived] of [
    ["basedOn", "", "", 108, 90, ""],
    ["derived zero", "", "", 90, 90, '<w:pPr><w:ind w:firstLine="0"/></w:pPr>'],
    ["direct zero", '<w:ind w:firstLine="0"/>', "", 90, 90, ""],
    ["partial direct left", '<w:ind w:left="120"/>', "", 114, 96, ""],
    ["paragraph style", '<w:pStyle w:val="P"/>', style, 99, 90, ""],
    ["paragraph hanging", '<w:pStyle w:val="P"/>', '<w:style w:type="paragraph" w:styleId="P"><w:pPr><w:ind w:hanging="120"/></w:pPr></w:style>', 84, 90, ""],
    ["document defaults", "", '<w:docDefaults><w:pPrDefault><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:pPrDefault></w:docDefaults>', 126, 90, ""],
    ["numbering", numbering, "", 135, 126, ""]
  ] as const) it(`preserves table first-line precedence: ${name} (${route})`, async () => {
    const page = (await convert(authored(paragraph, styles, "360", derived), route))!;
    const before = page.glyphs.find(g => g.unicode === "B")!, after = page.glyphs.find(g => g.unicode === "A")!;
    // Numbering places the marker at the indent; its text follows the marker tab.
    assert.equal((name === "numbering" ? page.glyphs[0]! : before).matrix[4], first + 0.1);
    assert.equal(after.matrix[4], continuation + 0.1);
  });
  for (const region of ["wholeTable", "firstRow"]) it(`inherits conditional first-line indentation over document defaults: ${region} (${route})`, async () => {
    const page = (await convert(authored("", defaults, "360", '<w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr>', region), route))!;
    assert.equal(page.glyphs[0]!.matrix[4], 108.1);
    assert.equal(page.glyphs.find(g => g.unicode === "A")!.matrix[4], 90.1);
  });
  for (const value of ["bad", "-1", "90000"]) it(`rejects unusable table first-line indentation atomically: ${value} (${route})`, async () => {
    await convert(authored("", "", value), route, true);
  });
}
for (const route of ["file", "async"] as const) it(`exposes table first-line indentation through ${route}`, async () => {
  const page = (await convert(authored("", defaults), route))!;
  assert.equal(page.glyphs[0]!.matrix[4], 90.1);
  assert.equal(page.glyphs.find(g => g.unicode === "A")!.matrix[4], 90.1);
  await convert(authored("", "", "bad"), route, true);
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table first-line indentation bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored("", defaults);
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(" 12 Tf")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("indent storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "indent paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
