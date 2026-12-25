import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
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
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      const engraved = display.glyphs.filter(g => g.actualText !== "" && g.color?.r === 1);
      const relief = display.glyphs.filter(g => g.actualText === "");
      assert.equal(display.paths.length, 0);
      assert.equal(relief.length, engraved.length, "one relief glyph per engraved glyph, including spaces");
      relief.forEach((shadow, index) => {
        const glyph = engraved[index]!, path = shadow.outline!, foreground = glyph.outline!;
        assert.equal(shadow.unicode, glyph.unicode);
        assert.equal(shadow.charCode, glyph.charCode);
        assert.equal(shadow.fontName, glyph.fontName);
        assert.equal(shadow.fontSize, glyph.fontSize);
        assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
        assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] + 0.3) < 1e-9);
        assert.ok(Math.abs(shadow.matrix[5] - glyph.matrix[5] - 0.3) < 1e-9);
        assert.deepEqual(shadow.color, {r: 0, g: 0, b: 0});
        assert.deepEqual(path.fillColor, shadow.unicode === " " ? undefined : {r: 0, g: 0, b: 0});
        assert.equal(path.segments.length, foreground.segments.length);
        path.segments.forEach((point, i) => {
          const main = foreground.segments[i]!;
          assert.equal(point.kind, main.kind);
          for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
            if (key in point && key in main) {
              const actual = (point as unknown as Record<string, number>)[key]!;
              const expected = (main as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? -0.3 : 0.3);
              assert.ok(Math.abs(actual - expected) < 0.00001);
            }
          }
        });
        assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === glyph));
      });
    }
    return pdf;
  } finally { await fs.destroy(); }
}
// Selected cells recorded from LibreOffice WASM 24.8.8, converter 2.7.2.
for (const route of ["command", "sync"] as const)
it(`renders supplied table-style imprint controls (${route})`, async () => {
  for (const [name, selected] of [
    ["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]],
    ["disabled", []], ["reset", [1]], ["direct-all", [0,1,2,3,4,5,6,7]]
  ] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-imprint/table-effects-more-next-imprint-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== "");
    assert.equal(glyphs.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    glyphs.forEach((glyph, index) => {
      paint(glyph, (selected as readonly number[]).includes(Math.floor(index / 8)));
      assert.equal(glyph.fontSize, 12);
    });
  }
});

function paint(glyph: PdfPlacedGlyph, engraved: boolean) {
  assert.deepEqual(glyph.color, engraved ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
}

function authored({base = '<w:rPr><w:imprint/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Target', header = false, columns = 1, rows = 3, otherTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns)}</w:tblGrid>${Array.from({length: rows}, () => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${otherTable ? `<w:tbl><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults ? `<w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>` : ""}<w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
const conditional = (value: string) => `<w:tblStylePr w:type="firstRow"><w:rPr><w:imprint w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ['command', 'sync'] as const) {
  for (const [label, options, imprint] of [
    ['base whole', {}, [true,true,true]],
    ['default reset', {defaults: '<w:imprint w:val="0"/>'}, [false,false,false]],
    ['default false reset', {defaults: '<w:imprint w:val="false"/>'}, [false,false,false]],
    ['derived off reset', {derived: '<w:rPr><w:imprint w:val="off"/></w:rPr>'}, [false,false,false]],
    ['direct false reset', {run: '<w:imprint w:val="false"/>'}, [false,false,false]],
    ['default keeps conditional inheritance', {defaults: '<w:imprint w:val="0"/>', base: conditional('1')}, [true,false,false]],
    ['direct overrides default', {defaults: '<w:imprint w:val="0"/>', run: '<w:imprint/>'}, [true,true,true]],
    ['paragraph overrides default', {defaults: '<w:imprint w:val="0"/>', paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:imprint/></w:rPr></w:style>'}, [true,true,true]],
    ['character overrides default', {defaults: '<w:imprint w:val="0"/>', run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:imprint/></w:rPr></w:style>'}, [true,true,true]],
    ['base first row', {base: conditional('1')}, [true,false,false]],
    ['explicit selection', {base: conditional('1'), look: 'w:val="0600" w:firstRow="true"'}, [true,false,false]],
    ['explicit disabled', {base: conditional('1'), look: 'w:val="0620" w:firstRow="off"'}, [false,false,false]],
    ['conditional reset', {derived: conditional('0')}, [false,true,true]],
    ['whole reset', {derived: '<w:rPr><w:imprint w:val="0"/></w:rPr>'}, [false,false,false]],
    ['direct reset', {run: '<w:imprint w:val="0"/>'}, [false,false,false]],
    ['direct enable', {base: '', run: '<w:imprint/>'}, [true,true,true]],
    ['paragraph reset', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:imprint w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['paragraph imprint', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:imprint/></w:rPr></w:style>'}, [true,true,true]],
    ['character reset', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:imprint w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['character imprint', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:imprint/></w:rPr></w:style>'}, [true,true,true]],
    ['interior header selection', {base: conditional('1'), header: true, look: 'w:firstRow="0"'}, [false,true,false]],
    ['wrapped text', {text: 'Long words wrap over several lines'}, [true,true,true]]
  ] as const) it(`resolves ${label} without leaking table imprint (${route})`, async () => {
    const pdf = await convert(authored(options), route);
    const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat().filter(g => g.actualText !== "");
    const text = 'text' in options ? options.text : 'Target';
    assert.equal(glyphs.map(g => g.unicode).join('').split(' ').join(''), `Before${text.repeat(3)}After`.split(' ').join(''));
    const expected = [['Before', false], ...imprint.map(b => [text, b] as const), ['After', false]] as const;
    let offset = 0;
    for (const [value, b] of expected) {
      for (let index = 0; index < value.length;) {
        if (value[index] === ' ' && glyphs[offset]?.unicode !== ' ') { index++; continue; }
        const glyph = glyphs[offset++]!;
        assert.equal(glyph.unicode, value.slice(index, index + glyph.unicode.length));
        index += glyph.unicode.length;
        assert.equal(glyph.fontName, 'defaults' in options ? 'LiberationSerif' : 'Carlito-Regular', label);
        paint(glyph, b);
      }
    }
  });
}

for (const route of ["command", "sync"] as const)
it(`keeps imprint region precedence scoped to its own table (${route})`, async () => {
  const base = '<w:rPr><w:imprint/></w:rPr><w:tblStylePr w:type="firstCol"><w:rPr><w:imprint w:val="0"/></w:rPr></w:tblStylePr><w:tblStylePr w:type="nwCell"><w:rPr><w:imprint/></w:rPr></w:tblStylePr>';
  const pdf = await convert(authored({base, columns: 2, rows: 4, otherTable: true, look: 'w:val="06a0"'}), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== "");
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before${"Target".repeat(8)}OtherAfter`);
  [...glyphs.slice(0, 6), ...glyphs.slice(54)].forEach(g => paint(g, false));
  for (let cell = 0; cell < 8; cell++)
    glyphs.slice(6 + cell * 6, 12 + cell * 6).forEach(g => paint(g, cell === 0 || cell % 2 === 1));
});

const regions = [
  ["wholeTable", "0600", [0,1,2,3,4,5,6,7]], ["firstRow", "0620", [0,1]], ["lastRow", "0640", [6,7]],
  ["firstCol", "0680", [0,2,4,6]], ["lastCol", "0700", [1,3,5,7]],
  ["band1Horz", "0400", [0,1,4,5]], ["band2Horz", "0400", [2,3,6,7]],
  ["band1Vert", "0200", [0,2,4,6]], ["band2Vert", "0200", [1,3,5,7]],
  ["nwCell", "06a0", [0]], ["neCell", "0720", [1]], ["swCell", "06c0", [6]], ["seCell", "0740", [7]]
] as const;
for (const route of ["command", "sync"] as const)
for (const mode of ["inherited", "disabled", "direct reset", "paragraph reset", "character reset", "conditional reset", "derived reset", "wrapped"] as const)
it(`resolves imprint regions with ${mode} (${route})`, async () => {
  for (const [region, mask, selected] of regions) {
    if (mode !== "inherited" && mode !== "conditional reset" && region !== "firstRow"
      && !(mode === "disabled" && region === "wholeTable")
      && !(mode === "wrapped" && region === "band1Vert")) continue;
    const conditional = (value: string) => `<w:tblStylePr w:type="${region}"><w:rPr><w:imprint w:val="${value}"/></w:rPr></w:tblStylePr>`;
    const reset = mode === "conditional reset";
    const text = mode === "wrapped" ? "Long words wrap over several lines" : "Target";
    const input = authored({
      columns: 2, rows: 4, text,
      base: reset ? '<w:rPr><w:imprint/></w:rPr>' + conditional("0") : conditional("1"),
      derived: mode === "derived reset" ? conditional("0") : "",
      defaults: reset ? "" : '<w:imprint w:val="0"/>',
      look: `w:val="${mode === "disabled" ? "0600" : mask}"`,
      paragraph: mode === "paragraph reset" ? '<w:pStyle w:val="P"/>' : "",
      run: mode === "direct reset" ? '<w:imprint w:val="0"/>' : mode === "character reset" ? '<w:rStyle w:val="C"/>' : "",
      definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:imprint w:val="0"/></w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:imprint w:val="0"/></w:rPr></w:style>'
    });
    const pdf = await convert(input, route);
    const display = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList());
    const glyphs = display.flatMap(page => page.glyphs).filter(g => g.actualText !== "" && g.unicode !== " ");
    const compact = text.split(" ").join("");
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before${compact.repeat(8)}After`);
    const family = reset ? "Carlito" : "LiberationSerif";
    let offset = 0;
    for (let cell = -1; cell <= 8; cell++) {
      const value = cell === -1 ? "Before" : cell === 8 ? "After" : compact;
      const selectedCell = (selected as readonly number[]).includes(cell);
      const enabled = cell >= 0 && cell < 8 && (reset ? !selectedCell : mode === "inherited" || mode === "wrapped" ? selectedCell : mode === "disabled" && region === "wholeTable");
      for (let index = 0; index < value.length;) {
        const glyph = glyphs[offset++]!;
        assert.equal(glyph.unicode, value.slice(index, index + glyph.unicode.length));
        index += glyph.unicode.length;
        assert.equal(glyph.fontName, reset ? "Carlito-Regular" : family);
        paint(glyph, enabled);
      }
    }
    assert.equal(offset, glyphs.length);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style imprint bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:imprint/></w:rPr></w:tblStylePr>', look: 'w:val="0200"', columns: 2, rows: 4});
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
