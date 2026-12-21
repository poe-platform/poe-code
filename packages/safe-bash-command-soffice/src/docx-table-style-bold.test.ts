import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
// Selected fonts recorded from LibreOffice WASM 24.8.8.0, converter 2.7.2.
for (const [name, selected] of [
  ["table-run-regions-next-b-plain", []],
  ["table-run-regions-next-b-firstRow", [0,1]],
  ["table-run-regions-next-b-lastRow", [6,7]],
  ["table-run-regions-next-b-firstCol", [0,2,4,6]],
  ["table-run-regions-next-b-lastCol", [1,3,5,7]],
  ["table-run-regions-next-b-band1Horz", [0,1,4,5]],
  ["table-run-regions-next-b-band2Horz", [2,3,6,7]],
  ["table-run-regions-next-b-band1Vert", [0,2,4,6]],
  ["table-run-regions-next-b-band2Vert", [1,3,5,7]],
  ["table-run-regions-next-b-nwCell", [0]],
  ["table-run-regions-next-b-neCell", [1]],
  ["table-run-regions-next-b-swCell", [6]],
  ["table-run-regions-next-b-seCell", [7]],
  ["table-text-style-next-b-plain", []],
  ["table-text-style-next-b-whole", [0,1,2,3,4,5,6,7]],
  ["table-text-style-next-b-firstRow", [0,1]],
  ["table-text-style-next-b-disabled", []],
  ["table-text-style-next-b-override", [1]],
  ["table-default-more-next-b-inherited", []],
  ["table-default-more-next-b-explicit-derived", [0,1,2,3,4,5,6,7]],
  ["table-default-more-next-b-no-default", [0,1,2,3,4,5,6,7]],
  ["table-default-more-next-b-matching-default", [0,1,2,3,4,5,6,7]],
  ["table-default-more-next-b-direct-reset", []],
  ["table-default-more-next-b-no-docdefaults", [0,1,2,3,4,5,6,7]]
] as const)
for (const route of name.startsWith("table-run-regions-next-b-") ? ["command", "sync"] as const : ["command", "file", "async", "sync"] as const)
it(`resolves table-style bold for ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-bold/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2");
  glyphs.forEach((g, i) => {
    assert.equal(g.fontSize, 12);
    assert.deepEqual(g.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(792 - g.baselineY - (88.25 + Math.floor(i / 8) * 30)) < 0.001);
    if (i % 4 === 0) assert.ok(Math.abs(g.matrix[4] - (95.1 + (Math.floor(i / 4) % 2) * 120)) < 0.11);
    assert.equal(g.fontName, (selected as readonly number[]).includes(Math.floor(i / 4)) ? "LiberationSans-Bold" : "LiberationSans", `${name}: glyph ${i}`);
  });
});

function authored({base = '<w:rPr><w:b/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Target', header = false, columns = 1, secondTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${Array.from({length: columns}, () => '<w:gridCol w:w="1800"/>').join('')}</w:tblGrid>${[0,1,2].map(() => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${secondTable ? `<w:tbl><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults}<w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
const regularDefault = '<w:docDefaults><w:rPrDefault><w:rPr><w:b w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>';
const conditional = (value: string) => `<w:tblStylePr w:type="firstRow"><w:rPr><w:b w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ['command', 'sync'] as const) {
  for (const [label, options, bold] of [
    ['base whole', {}, [true,true,true]],
    ['default before parent', {defaults: regularDefault}, [false,false,false]],
    ['conditional before default', {defaults: regularDefault, base: conditional('1')}, [true,false,false]],
    ['derived before default', {defaults: regularDefault, derived: '<w:rPr><w:b/></w:rPr>'}, [true,true,true]],
    ['direct before default', {defaults: regularDefault, run: '<w:b/>'}, [true,true,true]],
    ['paragraph before default', {defaults: regularDefault, paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b/></w:rPr></w:style>'}, [true,true,true]],
    ['character before default', {defaults: regularDefault, run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:b/></w:rPr></w:style>'}, [true,true,true]],
    ['base first row', {base: conditional('1')}, [true,false,false]],
    ['explicit selection', {base: conditional('1'), look: 'w:val="0600" w:firstRow="true"'}, [true,false,false]],
    ['explicit disabled', {base: conditional('1'), look: 'w:val="0620" w:firstRow="off"'}, [false,false,false]],
    ['conditional reset', {derived: conditional('0')}, [false,true,true]],
    ['whole reset', {derived: '<w:rPr><w:b w:val="0"/></w:rPr>'}, [false,false,false]],
    ['direct reset', {run: '<w:b w:val="0"/>'}, [false,false,false]],
    ['direct enable', {base: '', run: '<w:b/>'}, [true,true,true]],
    ['paragraph reset', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['paragraph bold', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b/></w:rPr></w:style>'}, [true,true,true]],
    ['character reset', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['character bold', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:b/></w:rPr></w:style>'}, [true,true,true]],
    ['interior header selection', {base: conditional('1'), header: true, look: 'w:firstRow="0"'}, [false,true,false]],
    ['wrapped text', {text: 'Long words wrap over several lines'}, [true,true,true]]
  ] as const) it(`resolves ${label} without leaking table bold (${route})`, async () => {
    const pdf = await convert(authored(options), route);
    const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
    const text = 'text' in options ? options.text : 'Target';
    assert.equal(glyphs.map(g => g.unicode).join('').split(' ').join(''), `Before${text.repeat(3)}After`.split(' ').join(''));
    const expected = [['Before', false], ...bold.map(b => [text, b] as const), ['After', false]] as const;
    let offset = 0;
    for (const [value, b] of expected) {
      for (const char of value as string) {
        if (char === ' ' && glyphs[offset]?.unicode !== ' ') continue;
        assert.equal(glyphs[offset++]?.fontName, b ? 'LiberationSans-Bold' : 'LiberationSans', label);
      }
    }
  });
}

const regionBold = (region: string, value = "1") => `<w:tblStylePr w:type="${region}"><w:rPr><w:b w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ["command", "sync"] as const)
for (const [label, options, selected] of [
  ["inherited column", {base: regionBold("lastCol"), look: 'w:val="0700"'}, [1,3,5]],
  ["derived conditional reset", {base: regionBold("lastCol"), derived: regionBold("lastCol", "0"), look: 'w:val="0700"'}, []],
  ["conditional before whole", {derived: regionBold("lastCol", "0"), look: 'w:val="0700"'}, [0,2,4]],
  ["wholeTable conditional", {base: regionBold("wholeTable")}, [0,1,2,3,4,5]],
  ["conditional before seeded default", {base: regionBold("lastCol"), defaults: regularDefault, look: 'w:val="0700"'}, [1,3,5]],
  ["column disabled", {base: regionBold("lastCol"), look: 'w:val="0600"'}, []],
  ["column explicitly disabled", {base: regionBold("lastCol"), look: 'w:val="0700" w:lastColumn="0"'}, []],
  ["last row disabled", {base: regionBold("lastRow"), look: 'w:val="0600"'}, []],
  ["horizontal bands disabled", {base: regionBold("band1Horz") + regionBold("band2Horz"), look: 'w:val="0600"'}, []],
  ["vertical bands disabled", {base: regionBold("band1Vert") + regionBold("band2Vert"), look: 'w:val="0600"'}, []],
  ["corner requires both edges", {base: regionBold("seCell"), look: 'w:val="0640"'}, []],
  ["corner before row and column", {base: regionBold("lastRow") + regionBold("lastCol") + regionBold("seCell", "0"), look: 'w:val="0740"'}, [1,3,4]],
  ["row before column", {base: regionBold("lastRow", "0") + regionBold("lastCol"), look: 'w:val="0740"'}, [1,3]],
  ["vertical before horizontal band", {base: regionBold("band1Vert") + regionBold("band1Horz", "0"), look: 'w:val="0000"'}, [0,2,4]],
  ["regional direct reset", {base: regionBold("lastCol"), look: 'w:val="0700"', run: '<w:b w:val="0"/>'}, []],
  ["regional paragraph reset", {base: regionBold("lastCol"), look: 'w:val="0700"', paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b w:val="0"/></w:rPr></w:style>'}, []],
  ["regional character reset", {base: regionBold("lastCol"), look: 'w:val="0700"', run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>'}, []],
  ["regional wrapping", {base: regionBold("lastCol"), look: 'w:val="0700"', text: 'Long words wrap over several lines'}, [1,3,5]]
] as const)
it(`resolves ${label} per cell (${route})`, async () => {
  const pdf = await convert(authored({...options, columns: 2, secondTable: true}), route);
  const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat().filter(g => g.unicode !== ' ');
  const text = ('text' in options ? options.text : 'Target').split(' ').join('');
  assert.equal(glyphs.map(g => g.unicode).join(''), `Before${text.repeat(6)}OtherAfter`);
  const expected = [['Before', false], ...Array.from({length: 6}, (_, cell) => [text, (selected as readonly number[]).includes(cell)] as const), ['OtherAfter', false]] as const;
  let offset = 0;
  for (const [value, bold] of expected) for (const ignored of value) {
    assert.equal(glyphs[offset++]?.fontName, bold ? 'LiberationSans-Bold' : 'LiberationSans', label);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style bold bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: regionBold("lastCol"), look: 'w:val="0700"', columns: 2});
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
