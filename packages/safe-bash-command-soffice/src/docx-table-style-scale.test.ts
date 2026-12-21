import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import referenceAdvances from "./fixtures/docx-table-style-scale/advances.json" with {type: "json"};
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
// Compare glyph origins, including the authored blank; extraction may synthesize spaces.
function advances(glyphs: readonly PdfPlacedGlyph[]) {
  return glyphs.map(g => Math.round((g.matrix[4] - glyphs[0]!.matrix[4]) * 1000) / 1000);
}
// Recorded @matbee/libreoffice-converter 2.7.2 glyph advances; no reference converter runs in tests.
for (const route of ["command", "sync"] as const)
it(`renders supplied table-style horizontal scaling (${route})`, async () => {
  const documents = new Map<string, PdfDocument>();
  for (const name of ["plain", "whole", "firstRow", "disabled", "reset", "direct-all"] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-scale/table-effects-more-next-w-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    glyphs.forEach((g, i) => assert.ok(Math.abs(g.matrix[4] - glyphs[Math.floor(i / 8) * 8]!.matrix[4] - referenceAdvances[name][i]!) < 0.1, `${name} reference glyph ${i}`));
    documents.set(name, pdf);
  }
  const plain = documents.get("plain")!.getPage(0).evaluateDisplayList().glyphs;
  const direct = documents.get("direct-all")!.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(direct[7]!.matrix[4] - direct[0]!.matrix[4] < (plain[7]!.matrix[4] - plain[0]!.matrix[4]) * 0.71);
  const points = (g: PdfPlacedGlyph) => g.outline!.segments.flatMap(s => s.kind === "move" || s.kind === "line" ? [[s.x - g.matrix[4], s.y - g.baselineY]] : []);
  const normalOutline = points(plain[0]!), compressedOutline = points(direct[0]!);
  assert.ok(normalOutline.length > 0);
  compressedOutline.forEach((p, i) => {
    assert.ok(Math.abs(p[0]! - normalOutline[i]![0]! * 0.7) < 0.00001, "horizontal outline compression");
    assert.ok(Math.abs(p[1]! - normalOutline[i]![1]!) < 0.00001, "vertical size preserved");
  });
  for (const [name, selected] of [["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["reset", [1]]] as const) {
    const glyphs = documents.get(name)!.getPage(0).evaluateDisplayList().glyphs;
    for (let cell = 0; cell < 8; cell++) {
      const expected = (selected as readonly number[]).includes(cell) ? direct : plain;
      const actualCell = glyphs.slice(cell * 8, cell * 8 + 8), expectedCell = expected.slice(cell * 8, cell * 8 + 8);
      assert.deepEqual(advances(actualCell), advances(expectedCell), `${name} cell ${cell}`);
      assert.deepEqual(actualCell.map(g => ({outline: g.outline, matrix: g.matrix, size: g.fontSize})), expectedCell.map(g => ({outline: g.outline, matrix: g.matrix, size: g.fontSize})), `${name} outline cell ${cell}`);
    }
  }
});

const scale = (value: number) => `<w:w w:val="${value}"/>`;
const conditional = (region: string, value: number) => `<w:tblStylePr w:type="${region}"><w:rPr>${scale(value)}</w:rPr></w:tblStylePr>`;
function authored({base = `<w:rPr>${scale(70)}</w:rPr>`, derived = '', defaults = '', look = '0600', run = '', paragraph = '', definitions = '', text = 'Mix Ab12', directCells = undefined as number[] | undefined} = {}) {
  // Document run defaults also change font/kerning fallbacks; compare scale with those fixed.
  const p = (value: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:kern w:val="0"/><w:sz w:val="24"/>${runProperties}</w:rPr><w:t>${value}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook w:val="${look}"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${Array.from({length: 2}, (_, col) => `<w:tc>${p(text, paragraph, run + (directCells ? scale(directCells[row * 2 + col]!) : ''))}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults ? `<w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>` : ''}<w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
function positions(pdf: PdfDocument) {
  return Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: g.matrix[5], size: g.fontSize})));
}
const regions = [
  ["wholeTable", "0600", [0,1,2,3,4,5,6,7]], ["firstRow", "0620", [0,1]], ["lastRow", "0640", [6,7]],
  ["firstCol", "0680", [0,2,4,6]], ["lastCol", "0700", [1,3,5,7]],
  ["band1Horz", "0400", [0,1,4,5]], ["band2Horz", "0400", [2,3,6,7]],
  ["band1Vert", "0200", [0,2,4,6]], ["band2Vert", "0200", [1,3,5,7]],
  ["nwCell", "06a0", [0]], ["neCell", "0720", [1]], ["swCell", "06c0", [6]], ["seCell", "0740", [7]]
] as const;
for (const route of ["command", "sync"] as const) {
  it(`resolves scaling inheritance, defaults and overrides before wrapping (${route})`, async () => {
    for (const [options, value] of [
      [{}, 70], [{defaults: scale(100)}, 100], [{derived: `<w:rPr>${scale(150)}</w:rPr>`}, 150],
      [{derived: `<w:rPr>${scale(0)}</w:rPr>`}, 100], [{run: scale(0)}, 100], [{run: scale(100)}, 100], [{run: scale(150)}, 150],
      [{paragraph: '<w:pStyle w:val="P"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:rPr>${scale(100)}</w:rPr></w:style>`}, 100],
      [{run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${scale(100)}</w:rPr></w:style>`}, 100],
      [{paragraph: '<w:pStyle w:val="P"/>', run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:rPr>${scale(100)}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${scale(150)}</w:rPr></w:style>`}, 150]
    ] as const) {
      const text = 'Mix Ab12 wraps across several lines';
      const actual = await convert(authored({...options, text}), route);
      const expected = await convert(authored({base: '', text, directCells: Array(8).fill(value)}), route);
      assert.deepEqual(positions(actual), positions(expected), JSON.stringify(options));
    }
  });
  it(`selects scaling across edges, bands and corners with baseline resets (${route})`, async () => {
    const controls = new Map<number, ReturnType<typeof positions>>();
    for (const value of [100, 70, 150]) controls.set(value, positions(await convert(authored({base: '', directCells: Array(8).fill(value)}), route)));
    for (const [region, look, selected] of regions) for (const value of [70]) {
      for (const mode of ['inherited', 'disabled', 'conditional reset', 'derived reset'] as const) {
        if (mode !== 'inherited' && mode !== 'conditional reset' && region !== 'firstRow'
          && !(mode === 'disabled' && region === 'wholeTable')) continue;
        const reset = mode === 'conditional reset';
        const actual = await convert(authored({
          base: reset ? `<w:rPr>${scale(value)}</w:rPr>` + conditional(region, 100) : conditional(region, value),
          derived: mode === 'derived reset' ? conditional(region, 100) : '',
          defaults: reset ? '' : scale(100), look: mode === 'disabled' ? '0600' : look
        }), route);
        const directCells = Array.from({length: 8}, (_, cell) => {
          const enabled = (selected as readonly number[]).includes(cell);
          return reset ? enabled ? 100 : value : mode === 'inherited' ? enabled ? value : 100 : mode === 'disabled' && region === 'wholeTable' ? value : 100;
        });
        const expected = controls.get(100)!.map(page => page.map((glyph, index) => {
          const cell = Math.floor((index - 6) / 8);
          return cell >= 0 && cell < 8 ? controls.get(directCells[cell]!)![0]![index]! : glyph;
        }));
        assert.deepEqual(positions(actual), expected, `${region} ${mode} ${value}`);
      }
    }
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style scaling bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: conditional('band1Vert', 70), look: '0200'});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > input.length + 2048) {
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
