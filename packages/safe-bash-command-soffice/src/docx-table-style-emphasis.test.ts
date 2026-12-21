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
function authored({base = '<w:rPr><w:em w:val="dot"/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Mix Ab12', columns = 1, rows = 3} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(columns)}</w:tblGrid>${Array.from({length: rows}, () => `<w:tr>${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${p('After')}</w:body></w:document>`),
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
function check(pdf: PdfDocument, selected: readonly number[], surrounding = false) {
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(''), (surrounding ? 'Before' : '') + 'Mix Ab12'.repeat(8) + (surrounding ? 'After' : ''));
  assert.ok(display.glyphs.every(g => g.fontSize === 12));
  const cells = surrounding ? display.glyphs.slice(6, -5) : display.glyphs;
  assert.equal(display.paths.length, selected.length * 7, 'seven marks per selected cell');
  for (let cell = 0; cell < 8; cell++) {
    const glyphs = cells.slice(cell * 8, (cell + 1) * 8), first = glyphs[0]!, last = glyphs[7]!;
    const marks = display.paths.filter(path => {
      const point = path.segments.find(segment => 'x' in segment);
      return point && 'x' in point && point.x >= first.matrix[4] && point.x < last.matrix[4] + 10
        && point.y > first.baselineY && point.y < first.baselineY + 20;
    });
    assert.equal(marks.length, selected.includes(cell) ? 7 : 0, `cell ${cell}`);
  }
  return display;
}
// Counts and baselines recorded from the supplied LibreOffice WASM converter 2.7.2 PDFs.
for (const route of ['command', 'sync'] as const)
it(`matches supplied table emphasis controls (${route})`, async () => {
  const displays = new Map<string, ReturnType<typeof check>>();
  for (const [name, selected] of [['plain', []], ['whole', [0,1,2,3,4,5,6,7]], ['firstRow', [0,1]], ['disabled', []], ['reset', [1]], ['direct-all', [0,1,2,3,4,5,6,7]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-emphasis/table-effects-more-next-em-${name}.docx`, import.meta.url)));
    const display = check(await convert(input, route), selected);
    displays.set(name, display);
    for (let cell = 0; cell < 8; cell++) {
      const baseline = 792 - display.glyphs[cell * 8]!.baselineY;
      const expected = 88.25 + Math.floor(cell / 2) * 30 + ((selected as readonly number[]).includes(cell) ? 3.35 : 0);
      assert.ok(Math.abs(baseline - expected) < 0.051, `${name} cell ${cell}: ${baseline} vs ${expected}`);
    }
  }
  assert.deepEqual(displays.get('whole'), displays.get('direct-all'));
  assert.deepEqual(displays.get('plain'), displays.get('disabled'));
});
for (const route of ['command', 'sync'] as const)
it(`selects all table emphasis regions and conditional resets (${route})`, async () => {
  for (const [region, mask, selected] of regions) for (const reset of [false, true]) {
    const conditional = `<w:tblStylePr w:type="${region}"><w:rPr><w:em w:val="${reset ? 'none' : 'dot'}"/></w:rPr></w:tblStylePr>`;
    const pdf = await convert(authored({columns: 2, rows: 4, base: (reset ? '<w:rPr><w:em w:val="dot"/></w:rPr>' : '') + conditional,
      defaults: '<w:sz w:val="24"/>', look: `w:val="${mask}"`}), route);
    check(pdf, reset ? [0,1,2,3,4,5,6,7].filter(i => !(selected as readonly number[]).includes(i)) : selected, true);
  }
});
for (const route of ['command', 'sync'] as const)
it(`preserves table emphasis inheritance and stronger resets (${route})`, async () => {
  for (const mode of ['inherit', 'default reset', 'derived enable', 'derived reset', 'paragraph reset', 'character reset', 'direct reset', 'direct enable']) {
    const enabled = ['inherit', 'derived enable', 'direct enable'].includes(mode);
    const pdf = await convert(authored({columns: 2, rows: 4,
      defaults: '<w:sz w:val="24"/>' + (['default reset', 'derived enable'].includes(mode) ? '<w:em w:val="none"/>' : ''),
      derived: mode === 'derived enable' ? '<w:rPr><w:em w:val="dot"/></w:rPr>' : mode === 'derived reset' ? '<w:rPr><w:em w:val="none"/></w:rPr>' : '',
      paragraph: ['paragraph reset', 'direct enable'].includes(mode) ? '<w:pStyle w:val="P"/>' : '',
      run: mode === 'character reset' ? '<w:rStyle w:val="C"/>' : mode === 'direct reset' ? '<w:em w:val="none"/>' : mode === 'direct enable' ? '<w:rStyle w:val="C"/><w:em w:val="dot"/>' : '',
      definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:em w:val="none"/></w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:em w:val="none"/></w:rPr></w:style>'
    }), route);
    check(pdf, enabled ? [0,1,2,3,4,5,6,7] : [], true);
  }
});
for (const route of ['command', 'sync'] as const)
it(`applies table emphasis metrics before wrapping (${route})`, async () => {
  const options = {text: 'Mixed words wrap across several lines Ab12', defaults: '<w:sz w:val="24"/>'};
  const styled = await convert(authored(options), route);
  const direct = await convert(authored({...options, base: '', run: '<w:em w:val="dot"/>'}), route);
  assert.equal(styled.pageCount, direct.pageCount);
  for (let page = 0; page < styled.pageCount; page++) assert.deepEqual(styled.getPage(page).evaluateDisplayList(), direct.getPage(page).evaluateDisplayList());
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table emphasis bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:em w:val="dot"/></w:rPr></w:tblStylePr>', look: 'w:val="0200"', columns: 2, rows: 4});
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
