import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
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
// Recorded LibreOffice WASM 24.8.8.0 (converter 2.7.2): two strokes per
// selected cell, 0.4pt wide, 3.5/2.2pt above the Arial 12pt baseline.
for (const route of ["command", "sync"] as const)
it(`preserves supplied table-style double-strike pairs (${route})`, async () => {
  for (const [name, selected] of [["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["reset", [1]], ["direct-all", [0,1,2,3,4,5,6,7]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-double-strike/table-run-effects-next-dstrike-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    assert.equal(paths.length, selected.length * 2, name);
    for (let cell = 0; cell < 8; cell++) {
      const target = glyphs.slice(cell * 8, (cell + 1) * 8);
      for (const glyph of target) {
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, "LiberationSans");
        assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        assert.ok(Math.abs(glyph.baselineY - (703.75 - Math.floor(cell / 2) * 30)) < 0.001);
        assert.equal(hasStrike(glyph, paths), (selected as readonly number[]).includes(cell), `${name} cell ${cell}`);
      }
    }
    paths.forEach((path, i) => {
      const cell = selected[Math.floor(i / 2)]!;
      const points = path.segments.filter(p => p.kind === "move" || p.kind === "line");
      assert.equal(points.length, 2);
      assert.equal(path.strokeWidth, 0.4);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(points[0]!.x - glyphs[cell * 8]!.matrix[4]) < 0.001);
      // Native strikes span 50pt in device units; embedded glyph advances end slightly earlier.
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - 50) < 0.001);
      assert.ok(points.every(p => Math.abs(p.y - glyphs[cell * 8]!.baselineY - [3.5, 2.2][i % 2]!) < 0.001));
    });
  }
});

function authored({base = '<w:rPr><w:dstrike/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Target', header = false, columns = 1, rows = 3, otherTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns)}</w:tblGrid>${Array.from({length: rows}, () => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${otherTable ? `<w:tbl><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults ? `<w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>` : ""}<w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
const conditional = (value: string) => `<w:tblStylePr w:type="firstRow"><w:rPr><w:dstrike w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ['command', 'sync'] as const) {
  for (const [label, options, strike] of [
    ['base whole', {}, [true,true,true]],
    ['default reset', {defaults: '<w:dstrike w:val="0"/>'}, [false,false,false]],
    ['default keeps conditional inheritance', {defaults: '<w:dstrike w:val="0"/>', base: conditional('1')}, [true,false,false]],
    ['direct overrides default', {defaults: '<w:dstrike w:val="0"/>', run: '<w:dstrike/>'}, [true,true,true]],
    ['paragraph overrides default', {defaults: '<w:dstrike w:val="0"/>', paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:dstrike/></w:rPr></w:style>'}, [true,true,true]],
    ['character overrides default', {defaults: '<w:dstrike w:val="0"/>', run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:dstrike/></w:rPr></w:style>'}, [true,true,true]],
    ['base first row', {base: conditional('1')}, [true,false,false]],
    ['explicit selection', {base: conditional('1'), look: 'w:val="0600" w:firstRow="true"'}, [true,false,false]],
    ['explicit disabled', {base: conditional('1'), look: 'w:val="0620" w:firstRow="off"'}, [false,false,false]],
    ['conditional reset', {derived: conditional('0')}, [false,true,true]],
    ['whole reset', {derived: '<w:rPr><w:dstrike w:val="0"/></w:rPr>'}, [false,false,false]],
    ['false reset', {derived: '<w:rPr><w:dstrike w:val="false"/></w:rPr>'}, [false,false,false]],
    ['off default', {defaults: '<w:dstrike w:val="off"/>'}, [false,false,false]],
    ['direct reset', {run: '<w:dstrike w:val="0"/>'}, [false,false,false]],
    ['direct enable', {base: '', run: '<w:dstrike/>'}, [true,true,true]],
    ['paragraph reset', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:dstrike w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['paragraph strike', {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:dstrike/></w:rPr></w:style>'}, [true,true,true]],
    ['character reset', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:dstrike w:val="0"/></w:rPr></w:style>'}, [false,false,false]],
    ['character strike', {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:dstrike/></w:rPr></w:style>'}, [true,true,true]],
    ['interior header selection', {base: conditional('1'), header: true, look: 'w:firstRow="0"'}, [false,true,false]],
    ['wrapped text', {text: 'Long words wrap over several lines'}, [true,true,true]]
  ] as const) it(`resolves ${label} without leaking table double strike (${route})`, async () => {
    const pdf = await convert(authored(options), route);
    const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
    const text = 'text' in options ? options.text : 'Target';
    assert.equal(glyphs.map(g => g.unicode).join('').split(' ').join(''), `Before${text.repeat(3)}After`.split(' ').join(''));
    const expected = [['Before', false], ...strike.map(b => [text, b] as const), ['After', false]] as const;
    const paths = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().paths).flat();
    let offset = 0;
    for (const [value, b] of expected) {
      for (let index = 0; index < value.length;) {
        if (value[index] === ' ' && glyphs[offset]?.unicode !== ' ') { index++; continue; }
        const glyph = glyphs[offset++]!;
        assert.equal(value.slice(index, index + glyph.unicode.length), glyph.unicode);
        index += glyph.unicode.length;
        assert.equal(glyph.fontName, 'defaults' in options && options.defaults ? 'LiberationSerif' : 'Carlito-Regular', label);
        assert.equal(hasStrike(glyph, paths), b, label);
      }
    }
  });
}

function hasStrike(glyph: PdfPlacedGlyph, paths: readonly PdfEvaluatedPath[]) {
  const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
  return paths.filter(path => {
    const start = path.segments[0]!, end = path.segments[1]!;
    return "x" in start && "y" in start && "x" in end && start.x <= middle && end.x >= middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
  }).length === 2;
}

for (const route of ["command", "sync"] as const)
it(`keeps double-strike region precedence scoped to its own table (${route})`, async () => {
  const base = '<w:rPr><w:dstrike/></w:rPr><w:tblStylePr w:type="firstCol"><w:rPr><w:dstrike w:val="0"/></w:rPr></w:tblStylePr><w:tblStylePr w:type="nwCell"><w:rPr><w:dstrike/></w:rPr></w:tblStylePr>';
  const pdf = await convert(authored({base, columns: 2, rows: 4, otherTable: true, look: 'w:val="06a0"'}), route);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before${"Target".repeat(8)}OtherAfter`);
  const following = glyphs.slice(6 + 8 * 6);
  assert.equal(following.map(g => g.unicode).join(""), "OtherAfter");
  assert.ok([...glyphs.slice(0, 6), ...following].every(g => !hasStrike(g, paths)));
  for (let cell = 0; cell < 8; cell++)
    assert.ok(glyphs.slice(6 + cell * 6, 12 + cell * 6).every(g => hasStrike(g, paths) === (cell === 0 || cell % 2 === 1)));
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
it(`resolves double-strike regions with ${mode} (${route})`, async () => {
  for (const [region, mask, selected] of regions) {
    if (mode !== "inherited" && mode !== "conditional reset" && region !== "firstRow"
      && !(mode === "disabled" && region === "wholeTable")
      && !(mode === "wrapped" && region === "band1Vert")) continue;
    const conditional = (value: string) => `<w:tblStylePr w:type="${region}"><w:rPr><w:dstrike w:val="${value}"/></w:rPr></w:tblStylePr>`;
    const reset = mode === "conditional reset";
    const text = mode === "wrapped" ? "Long words wrap over several lines" : "Target";
    const input = authored({
      columns: 2, rows: 4, text,
      base: reset ? '<w:rPr><w:dstrike/></w:rPr>' + conditional("0") : conditional("1"),
      derived: mode === "derived reset" ? conditional("0") : "",
      defaults: reset ? "" : '<w:dstrike w:val="0"/>',
      look: `w:val="${mode === "disabled" ? "0600" : mask}"`,
      paragraph: mode === "paragraph reset" ? '<w:pStyle w:val="P"/>' : "",
      run: mode === "direct reset" ? '<w:dstrike w:val="0"/>' : mode === "character reset" ? '<w:rStyle w:val="C"/>' : "",
      definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:dstrike w:val="0"/></w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:dstrike w:val="0"/></w:rPr></w:style>'
    });
    const pdf = await convert(input, route);
    const display = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList());
    const glyphs = display.flatMap(page => page.glyphs).filter(g => g.unicode !== " ");
    const paths = display.flatMap(page => page.paths);
    const compact = text.split(" ").join("");
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before${compact.repeat(8)}After`);
    assert.ok(glyphs.every(g => g.fontName === (reset ? "Carlito-Regular" : "LiberationSerif")));
    const following = glyphs.filter(g => g.baselineY === glyphs.at(-1)!.baselineY);
    assert.equal(following.map(g => g.unicode).join(""), "After");
    assert.ok([...glyphs.slice(0, 6), ...following].every(g => !hasStrike(g, paths)));
    for (let cell = 0; cell < 8; cell++) {
      const enabled = (selected as readonly number[]).includes(cell);
      const strike = reset ? !enabled : mode === "inherited" || mode === "wrapped" ? enabled : mode === "disabled" && region === "wholeTable";
      assert.ok(glyphs.slice(6 + cell * compact.length, 6 + (cell + 1) * compact.length).every(g => hasStrike(g, paths) === strike), `${region} cell ${cell}`);
    }
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style double strike bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:dstrike/></w:rPr></w:tblStylePr>', look: 'w:val="0200"', columns: 2, rows: 4});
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

for (const route of ["command", "sync"] as const)
it(`keeps double and single strikes distinct, using the run color (${route})`, async () => {
  // Either direct reset clears the shared table strike mode.
  for (const [run, count, width] of [["", 2, 0.4], ['<w:strike/>', 1, 0.6], ['<w:dstrike w:val="0"/>', 0, 0], ['<w:strike w:val="0"/>', 0, 0]] as const) {
    const pdf = await convert(authored({rows: 1, base: '<w:rPr><w:dstrike/><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr>', run: run + '<w:sz w:val="24"/><w:color w:val="FF0000"/>'}), route);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(paths.length, count);
    for (const path of paths) {
      assert.equal(path.strokeWidth, width);
      assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    }
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeTargetAfter");
    const following = glyphs.filter(g => g.baselineY === glyphs.at(-1)!.baselineY);
    assert.equal(following.map(g => g.unicode).join(""), "After");
    assert.ok([...glyphs.slice(0, 6), ...following].every(g => !hasStrike(g, paths)));
  }
});
