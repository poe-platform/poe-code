import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import metrics from "./fixtures/docx-table-style-scripts/metrics.json" with {type: "json"};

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
function authored({base = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', text = 'Mix Ab12', columns = 1, rows = 3} = {}) {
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
// Cell font sizes and baselines recorded from LibreOffice WASM converter 2.7.2.
function check(glyphs: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"], selected: readonly number[], surrounding = false) {
  const visible = glyphs.filter(g => g.unicode !== " ");
  if (surrounding) {
    assert.equal(visible.slice(0, 6).map(g => g.unicode).join(""), "Before");
    assert.equal(visible.slice(-5).map(g => g.unicode).join(""), "After");
    for (const glyph of [...visible.slice(0, 6), ...visible.slice(-5)]) assert.equal(glyph.fontSize, 12);
  }
  const cells = surrounding ? visible.slice(6, -5) : visible;
  assert.equal(cells.length, 8 * 7);
  for (let cell = 0; cell < 8; cell++) {
    const enabled = selected.includes(cell), run = cells.slice(cell * 7, (cell + 1) * 7);
    assert.equal(run.map(g => g.unicode).join(""), "MixAb12");
    run.forEach((g, i) => assert.ok(Math.abs(g.fontSize - (enabled ? 7 : 12)) < 0.001, `cell ${cell} glyph ${i}: ${g.fontSize}`));
  }
}
for (const route of ["command", "sync"] as const)
for (const script of ["vertAlign", "subscript"])
it(`matches supplied table script controls (${route}, ${script})`, async () => {
  for (const [name, selected] of [["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["reset", [1]], ["direct-all", [0,1,2,3,4,5,6,7]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-scripts/table-run-effects-next-${script}-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    check(glyphs, selected);
    const expected = metrics[`table-run-effects-next-${script}-${name}` as keyof typeof metrics];
    glyphs.filter(g => g.unicode.trim()).forEach((glyph, index) => {
      const cell = expected[Math.floor(index / 7)]!;
      assert.equal(glyph.fontSize, cell.size);
      assert.ok(Math.abs(glyph.baselineY - cell.baseline) < 0.02, `${name} cell ${Math.floor(index / 7)} baseline`);
    });
  }
});
for (const route of ["command", "sync"] as const)
for (const script of ["superscript", "subscript"])
for (const mode of ["inherit", "disabled", "derived reset", "conditional reset", "direct reset", "paragraph reset", "character reset"] as const)
it(`selects table script regions with ${mode} (${route}, ${script})`, async () => {
  for (const [region, mask, selected] of regions) {
    if (mode !== "inherit" && mode !== "conditional reset" && region !== "firstRow"
      && !(mode === "disabled" && region === "wholeTable")) continue;
    const conditional = (value: string) => `<w:tblStylePr w:type="${region}"><w:rPr><w:vertAlign w:val="${value}"/></w:rPr></w:tblStylePr>`;
    const reset = mode === "conditional reset";
    const pdf = await convert(authored({columns: 2, rows: 4,
      base: reset ? `<w:rPr><w:vertAlign w:val="${script}"/></w:rPr>` + conditional("baseline") : conditional(script),
      derived: mode === "derived reset" ? conditional("baseline") : "",
      defaults: '<w:sz w:val="24"/>' + (reset ? "" : '<w:vertAlign w:val="baseline"/>'),
      look: `w:val="${mode === "disabled" ? "0600" : mask}"`,
      paragraph: mode === "paragraph reset" ? '<w:pStyle w:val="P"/>' : "",
      run: mode === "direct reset" ? '<w:vertAlign w:val="baseline"/>' : mode === "character reset" ? '<w:rStyle w:val="C"/>' : "",
      definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:style>'
    }), route);
    const expected = reset ? [0,1,2,3,4,5,6,7].filter(i => !(selected as readonly number[]).includes(i)) : mode === "inherit" || mode === "disabled" && region === "wholeTable" ? selected : [];
    check(pdf.getPage(0).evaluateDisplayList().glyphs, expected, true);
  }
});
for (const route of ["command", "sync"] as const)
it(`seeds each table script style before parent inheritance (${route})`, async () => {
  for (const [defaults, derived, selected] of [["", "", true], ['<w:vertAlign w:val="baseline"/>', "", false], ['<w:vertAlign w:val="baseline"/>', '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>', true], ["", '<w:rPr><w:vertAlign w:val="baseline"/></w:rPr>', false]] as const) {
    const pdf = await convert(authored({columns: 2, rows: 4, defaults: '<w:sz w:val="24"/>' + defaults, derived}), route);
    check(pdf.getPage(0).evaluateDisplayList().glyphs, selected ? [0,1,2,3,4,5,6,7] : [], true);
  }
});
for (const route of ["command", "sync"] as const)
for (const script of ["superscript", "subscript"])
it(`applies table script before wrapping and preserves stronger run formatting (${route}, ${script})`, async () => {
  for (const run of ["", '<w:vertAlign w:val="baseline"/>', '<w:rStyle w:val="C"/>']) {
    const options = {base: `<w:rPr><w:vertAlign w:val="${script}"/></w:rPr>`, text: "Mixed words wrap across several lines Ab12", defaults: '<w:sz w:val="24"/>', run,
      definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:style>'};
    const styled = await convert(authored(options), route);
    const direct = await convert(authored({...options, base: "", run: run || `<w:vertAlign w:val="${script}"/>`}), route);
    const glyphs = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs);
    assert.deepEqual(glyphs(styled), glyphs(direct));
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table script bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:tblStylePr>', look: 'w:val="0200"', columns: 2, rows: 4});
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
