import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-font-size/glyphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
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
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const [name, expected] of Object.entries(cases))
for (const route of name.startsWith("table-text-style-next-sz-") ? ["command", "file", "async", "sync"] as const : ["command", "sync"] as const)
it(`resolves table font size and layout: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-font-size/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.length, expected.length);
  page.glyphs.forEach((glyph, index) => {
    const [text, x, y, size] = expected[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontSize, size);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11, `x ${glyph.matrix[4]} != ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11, `y ${792 - glyph.baselineY} != ${y}`);
  });
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const size = (points: number) => `<w:sz w:val="${points * 2}"/>`;
function authored({region = "firstRow", columns = 1, normal = 11, paragraph = "", content = run("Table"), derived = "", look = 'w:firstRow="1"', compat = "", defaultsOnly = false, headers = false, after = ""} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns)}</w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${headers ? '<w:trPr><w:tblHeader/></w:trPr>' : ""}${`<w:tc><w:p>${paragraph}${row === 0 ? content : run("Body")}</w:p></w:tc>`.repeat(columns)}</w:tr>`).join("")}</w:tbl>${after}<w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${size(normal)}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">${defaultsOnly ? "" : `<w:rPr>${size(normal)}</w:rPr>`}</w:style><w:style w:type="paragraph" w:styleId="ParaBase"><w:rPr>${size(11)}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="character" w:styleId="Char"><w:name w:val="Char"/><w:rPr>${size(14)}</w:rPr></w:style><w:style w:type="table" w:styleId="Base"><w:rPr>${size(18)}</w:rPr><w:tblStylePr w:type="${region}"><w:rPr>${size(20)}</w:rPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style></w:styles>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:compat>${compat}</w:compat></w:settings>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [look, selected] of [['w:val="0600" w:firstRow="1"', true], ['w:val="0620" w:firstRow="0"', false]] as const)
  it(`inherits conditional sizes above each table style default (${route}, ${selected})`, async () => {
    const page = (await convert(authored({look, normal: 12}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => [g.unicode, g.fontSize]), [["Outside", 12], ["Table", selected ? 20 : 12], ["BodyBodyBody", 12], ["After", 12]].flatMap(([text, points]) => Array.from(String(text), c => [c, points])));
  });
  it(`preserves paragraph, character, direct and explicit reset sizes (${route})`, async () => {
    const content = run("Para") + run("Char", '<w:rStyle w:val="Char"/>') + run("Direct", '<w:rStyle w:val="Char"/>' + size(12)) + run("Reset", size(11));
    const page = (await convert(authored({paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>', content}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => [g.unicode, g.fontSize]), [["OutsidePara", 11], ["Char", 14], ["Direct", 12], ["ResetBodyBodyBodyAfter", 11]].flatMap(([text, points]) => Array.from(String(text), c => [c, points])));
  });
  it(`keeps direct run overrides above the selected table size (${route})`, async () => {
    const content = run("A", '<w:rStyle w:val="Char"/>') + run("B", size(11)) + run("C");
    const page = (await convert(authored({content}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.slice(7, 10).map(g => g.fontSize), [14, 11, 20]);
  });
  it(`uses table sizes above document defaults even with the compatibility flag (${route})`, async () => {
    const compat = '<w:compatSetting w:name="overrideTableStyleFontSizeAndJustification" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/>';
    const page = (await convert(authored({normal: 13, defaultsOnly: true, compat}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => g.fontSize), [Array(7).fill(13), Array(5).fill(20), Array(12).fill(13), Array(5).fill(13)].flat());
  });
  it(`keeps derived resets and neighboring tables independent (${route})`, async () => {
    const after = `<w:tbl><w:tblPr/><w:tr><w:tc><w:p>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl>`;
    const page = (await convert(authored({derived: `<w:rPr>${size(11)}</w:rPr><w:tblStylePr w:type="firstRow"><w:rPr>${size(12)}</w:rPr></w:tblStylePr>`, after}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => [g.unicode, g.fontSize]), [["Outside", 11], ["Table", 12], ["BodyBodyBodyNeighborAfter", 11]].flatMap(([text, points]) => Array.from(String(text), c => [c, points])));
  });
  it(`wraps selected large text without losing words (${route})`, async () => {
    const text = "Wrapped table text keeps every word at its selected font size";
    const page = (await convert(authored({content: run(text)}), route)).getPage(0).evaluateDisplayList();
    const glyphs = page.glyphs.slice(7, -17);
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""));
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
    assert.ok(glyphs.every(g => g.fontSize === 20));
  });
  it(`uses first-row size for interior repeated headers (${route})`, async () => {
    const page = (await convert(authored({look: 'w:firstRow="0"', headers: true}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.slice(7, -5).map(g => g.fontSize), [Array(5).fill(11), Array(8).fill(20), Array(4).fill(11)].flat());
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [region, look] of [["lastRow", 'w:val="0640" w:lastRow="0"'], ["firstCol", 'w:val="0680" w:firstColumn="0"'], ["lastCol", 'w:val="0700" w:lastColumn="0"'], ["band1Horz", 'w:val="0400" w:noHBand="1"'], ["band2Vert", 'w:val="0200" w:noVBand="1"'], ["seCell", 'w:val="0740" w:lastColumn="0"']] as const)
  it(`disables table font-size region ${region} with explicit flags (${route})`, async () => {
    const page = (await convert(authored({region, columns: 2, look}), route)).getPage(0).evaluateDisplayList();
    assert.ok(page.glyphs.every(g => g.fontSize === 11));
  });
  it(`inherits column sizes while preserving paragraph, character and direct overrides (${route})`, async () => {
    const content = run("A", '<w:rStyle w:val="Char"/>') + run("B", size(11)) + run("C");
    const input = authored({region: "lastCol", columns: 2, look: 'w:val="0700"', content});
    const page = (await convert(input, route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.slice(7, -5).map(g => g.fontSize), [14,11,11,14,11,20,...Array.from({length: 3}, () => [Array(4).fill(11), Array(4).fill(20)].flat()).flat()]);
    const overridden = (await convert(authored({region: "lastCol", columns: 2, look: 'w:val="0700"', paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>'}), route)).getPage(0).evaluateDisplayList();
    assert.ok(overridden.glyphs.every(g => g.fontSize === 11));
  });
  it(`orders whole, band, edge and corner sizes with derived resets (${route})`, async () => {
    const derived = `<w:rPr>${size(14)}</w:rPr><w:tblStylePr w:type="wholeTable"><w:rPr>${size(15)}</w:rPr></w:tblStylePr><w:tblStylePr w:type="band1Horz"><w:rPr>${size(16)}</w:rPr></w:tblStylePr><w:tblStylePr w:type="lastCol"><w:rPr>${size(17)}</w:rPr></w:tblStylePr><w:tblStylePr w:type="seCell"><w:rPr>${size(11)}</w:rPr></w:tblStylePr>`;
    const page = (await convert(authored({columns: 2, region: "lastRow", look: 'w:val="0540"', derived, content: run("Body")}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => g.fontSize), [Array(7).fill(11), ...[16,17,15,17,16,17,20,11].map(n => Array(4).fill(n)), Array(5).fill(11)].flat());
  });
  it(`wraps column-selected text and keeps adjacent cells and text unchanged (${route})`, async () => {
    const text = "Wrapped table text keeps every word at its selected font size";
    const after = `<w:tbl><w:tblPr/><w:tr><w:tc><w:p>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl>`;
    const page = (await convert(authored({columns: 2, region: "lastCol", look: 'w:val="0700"', content: run(text), after}), route)).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(g => g.unicode).join("").split(" ").join(""), ("Outside" + text.repeat(2) + "Body".repeat(6) + "NeighborAfter").split(" ").join(""));
    const selected = page.glyphs.filter(g => g.fontSize === 20);
    assert.equal(selected.map(g => g.unicode).join("").split(" ").join(""), (text + "Body".repeat(3)).split(" ").join(""));
    assert.ok(new Set(selected.map(g => g.baselineY)).size > 4);
    assert.ok(page.glyphs.slice(-13).every(g => g.fontSize === 11));
  });
}
for (const route of ["file", "async"] as const)
it(`exposes table font sizes through the ${route} entry point`, async () => {
  const page = (await convert(authored(), route)).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs[7]!.fontSize, 20);
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table font sizes bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(" 20 Tf")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("font size storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "font size paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
