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
function authored({base = '<w:rPr><w:shd w:val="clear" w:fill="99CCFF"/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Target', header = false, columns = 1, rows = 3, otherTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns)}</w:tblGrid>${Array.from({length: rows}, () => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${otherTable ? `<w:tbl><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults ? `<w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>` : ""}<w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
const regions = [
  ["wholeTable", "0600", [0,1,2,3,4,5,6,7]], ["firstRow", "0620", [0,1]], ["lastRow", "0640", [6,7]],
  ["firstCol", "0680", [0,2,4,6]], ["lastCol", "0700", [1,3,5,7]],
  ["band1Horz", "0400", [0,1,4,5]], ["band2Horz", "0400", [2,3,6,7]],
  ["band1Vert", "0200", [0,2,4,6]], ["band2Vert", "0200", [1,3,5,7]],
  ["nwCell", "06a0", [0]], ["neCell", "0720", [1]], ["swCell", "06c0", [6]], ["seCell", "0740", [7]]
] as const;

const shade = '<w:shd w:val="clear" w:fill="99CCFF"/>', reset = '<w:shd w:val="nil" w:fill="auto"/>';
function paint(pdf: PdfDocument, selected: readonly number[], length = 6, prefix = 6) {
  assert.equal(pdf.pageCount, 1);
  const {paths, glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(paths.length, selected.length, 'one text-portion background per selected cell');
  for (const [index, path] of paths.entries()) {
    assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), [153,204,255]);
    assert.equal(path.segments.length, 1);
    const rect = path.segments[0]!;
    assert.equal(rect.kind, 'rect');
    if (rect.kind !== 'rect') throw new Error('expected background rectangle');
    const first = prefix + selected[index]! * length, target = glyphs.slice(first, first + length);
    const covered = glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > rect.x && g.matrix[4] + g.advanceWidth / 2 < rect.x + rect.width && g.baselineY > rect.y && g.baselineY < rect.y + rect.height);
    assert.deepEqual(covered, target, 'background covers only the selected text portion');
    // Text origins and inclusive background edges round separately on the 720-DPI grid.
    assert.ok(Math.abs(rect.x - target[0]!.matrix[4]) <= .101);
    assert.ok(Math.abs(rect.width - (target.at(-1)!.matrix[4] + target.at(-1)!.advanceWidth - target[0]!.matrix[4])) <= .101);
  }
}
// Selected cells recorded from the supplied @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ['command', 'sync'] as const)
it(`renders supplied table-style run shading controls (${route})`, async () => {
  const reference: {variants: Record<string, {cell: number; bounds: number[]}[]>} = JSON.parse(await readFile(new URL('./fixtures/docx-table-style-run-shading/reference.json', import.meta.url), 'utf8'));
  const plainInput = new Uint8Array(await readFile(new URL('./fixtures/docx-table-style-run-shading/table-effects-more-next-shd-plain.docx', import.meta.url)));
  const plain = (await convert(plainInput, route)).getPage(0).evaluateDisplayList();
  for (const [name, rectangles] of Object.entries(reference.variants)) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-run-shading/table-effects-more-next-shd-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, plain.glyphs, 'shading preserves text and layout');
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(''), 'Mix Ab12'.repeat(8));
    paint(pdf, rectangles.map(rectangle => rectangle.cell), 8, 0);
    for (const [index, path] of pdf.getPage(0).evaluateDisplayList().paths.entries()) {
      const rect = path.segments[0]!;
      assert.equal(rect.kind, 'rect');
      if (rect.kind !== 'rect') throw new Error('expected background rectangle');
      [rect.x, rect.y, rect.width, rect.height].forEach((value, dimension) =>
        assert.ok(Math.abs(value - rectangles[index]!.bounds[dimension]!) < .1, 'matches recorded WASM text-portion bounds'));
    }
  }
});

// Recorded Matbee LibreOffice WASM 2.7.2 reset controls: a bare nil in a
// style supplies no background; direct bare nil clears, and explicit fill wins.
for (const route of ['command', 'sync'] as const)
for (const placement of ['defaults', 'derived', 'paragraph', 'character', 'direct'] as const)
it(`resolves omitted, automatic and explicit table run fills in ${placement} (${route})`, async () => {
  for (const [property, blue] of [
    ['<w:shd w:val="nil"/>', placement !== 'direct'],
    ['<w:shd w:val="nil" w:fill="auto"/>', false],
    ['<w:shd w:val="nil" w:fill="99CCFF"/>', true],
    ['<w:shd w:val="clear" w:fill="auto"/>', false],
    ['<w:shd w:val="clear" w:fill="99CCFF"/>', true]
  ] as const) {
    const options = placement === 'defaults' ? {defaults: property}
      : placement === 'derived' ? {derived: `<w:rPr>${property}</w:rPr>`}
      : placement === 'paragraph' ? {paragraph: '<w:pStyle w:val="P"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:name w:val="Paragraph"/><w:rPr>${property}</w:rPr></w:style>`}
      : placement === 'character' ? {run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="character" w:styleId="C"><w:name w:val="Character"/><w:rPr>${property}</w:rPr></w:style>`}
      : {run: property};
    // Explicit default fills also paint surrounding paragraphs, so compare the
    // entire output with the same defaults and an explicit table-level control.
    const actual = await convert(authored(options), route);
    const expected = await convert(authored({...options, run: blue ? shade : reset}), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList(), expected.getPage(0).evaluateDisplayList(), property);
  }
});

for (const route of ['command', 'sync'] as const) {
  it(`keeps wrapped shading identical to direct formatting (${route})`, async () => {
    const text = 'Long words wrap across several lines in this narrow cell';
    const inherited = await convert(authored({text}), route);
    const direct = await convert(authored({text, base: '', run: shade}), route);
    assert.deepEqual(inherited.getPage(0).evaluateDisplayList(), direct.getPage(0).evaluateDisplayList());
    assert.ok(inherited.getPage(0).evaluateDisplayList().paths.length > 3, 'one background per wrapped portion');
  });
  it(`keeps solid black and highlight precedence identical to direct formatting (${route})`, async () => {
    const solid = '<w:shd w:val="solid" w:color="000000" w:fill="99CCFF"/>';
    for (const run of ['', '<w:highlight w:val="yellow"/>', '<w:highlight w:val="none"/>']) {
      const inherited = await convert(authored({base: `<w:rPr>${solid}</w:rPr>`, run}), route);
      const direct = await convert(authored({base: '', run: solid + run}), route);
      assert.deepEqual(inherited.getPage(0).evaluateDisplayList(), direct.getPage(0).evaluateDisplayList());
      assert.equal(inherited.getPage(0).evaluateDisplayList().paths.length, 3);
    }
  });

  for (const [label, options, selected] of [
    ['parent inheritance', {}, [0,1,2]],
    ['document default shadows parent', {defaults: reset}, []],
    ['derived reset', {derived: `<w:rPr>${reset}</w:rPr>`}, []],
    ['transparent auto', {derived: '<w:rPr><w:shd w:val="clear" w:fill="auto"/></w:rPr>'}, []],
    ['explicit derived overrides default', {defaults: reset, derived: `<w:rPr>${shade}</w:rPr>`}, [0,1,2]],
    ['direct reset', {run: reset}, []],
    ['paragraph reset', {paragraph: '<w:pStyle w:val="P"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:rPr>${reset}</w:rPr></w:style>`}, []],
    ['character reset', {run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${reset}</w:rPr></w:style>`}, []],
    ['direct wins over character', {run: `<w:rStyle w:val="C"/>${shade}`, definitions: `<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${reset}</w:rPr></w:style>`}, [0,1,2]],
    ['character wins over paragraph', {paragraph: '<w:pStyle w:val="P"/>', run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:rPr>${reset}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${shade}</w:rPr></w:style>`}, [0,1,2]]
  ] as const) it(`resolves ${label} for table run shading (${route})`, async () => {
    const pdf = await convert(authored(options), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(''), 'BeforeTargetTargetTargetAfter');
    paint(pdf, selected);
  });
  for (const mode of ['inherited', 'disabled', 'derived reset', 'conditional reset', 'derived bare nil', 'conditional bare nil'] as const)
  it(`resolves run shading regions with ${mode} (${route})`, async () => {
    for (const [region, mask, selected] of regions) {
      if (mode !== 'inherited' && mode !== 'conditional reset' && region !== 'firstRow'
        && !(mode === 'disabled' && region === 'wholeTable')
        && !((mode === 'derived bare nil' || mode === 'conditional bare nil') && region === 'wholeTable')) continue;
      const conditional = (value: string) => `<w:tblStylePr w:type="${region}"><w:rPr>${value}</w:rPr></w:tblStylePr>`;
      const pdf = await convert(authored({columns: 2, rows: 4, otherTable: true,
        defaults: mode.startsWith('conditional') ? '' : reset,
        base: mode.startsWith('conditional') ? `<w:rPr>${shade}</w:rPr>${conditional(mode === 'conditional reset' ? reset : '<w:shd w:val="nil"/>')}` : conditional(shade),
        derived: mode === 'derived reset' ? conditional(reset) : mode === 'derived bare nil' ? conditional('<w:shd w:val="nil"/>') : '',
        look: `w:val="${mode === 'disabled' ? '0600' : mask}"`
      }), route);
      assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(''), `Before${'Target'.repeat(8)}OtherAfter`);
      paint(pdf, mode === 'conditional bare nil' ? [0,1,2,3,4,5,6,7] : mode === 'conditional reset' ? [0,1,2,3,4,5,6,7].filter(i => !(selected as readonly number[]).includes(i))
        : mode === 'inherited' || mode === 'derived bare nil' || mode === 'disabled' && region === 'wholeTable' ? selected : []);
    }
  });
}
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style run shading bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:shd w:val="clear" w:fill="99CCFF"/></w:rPr></w:tblStylePr>', look: 'w:val="0200"', columns: 2, rows: 4});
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
