import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import origins from "./fixtures/docx-first-row-fill/origins.json" with {type: "json"};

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
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
// Only interior tblHeader rows acquire firstRow independently of tblLook.
const cases: [string, number[], string?][] = [
  ["table-conditional-next-firstRow-enabled", [0]],
  ["table-conditional-next-firstRow-disabled", []],
  ["table-conditional-next-firstRow-base", [0], "base"],
  ["table-conditional-next-firstRow-override", [0], "override"],
  ["table-header-style-next-plain", []],
  ["table-header-style-next-enabled", [0]],
  ["table-header-style-next-second", [1]],
  ["table-header-style-next-second-enabled", [0, 1]],
  ["table-header-style-next-last", []],
  ["table-header-style-next-multi", [1, 2]],
  ["table-header-style-next-false", []],
  ["table-header-style-next-first", []]
];
async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-first-row-fill/${name}.docx`, import.meta.url)));
}

async function cellShading(base: string, enabled: boolean, shading: string, selected = 0) {
  const entries = readZipArchiveEntries(await fixture("table-conditional-next-firstRow-base"));
  const cells = new TextDecoder().decode(entries.get("word/document.xml")!).split("</w:tcPr>");
  cells[selected] += shading;
  entries.set("word/document.xml", encode(cells.join("</w:tcPr>")
    .replace('w:firstRow="1"', `w:firstRow="${enabled ? 1 : 0}"`)
    .replace('w:val="0620"', `w:val="${enabled ? "0620" : "0600"}"`)));
  entries.set("word/styles.xml", encode(new TextDecoder().decode(entries.get("word/styles.xml")!)
    .replace('<w:shd w:val="clear" w:fill="EEEEEE"/>', base ? `<w:shd w:val="clear" w:fill="${base}"/>` : "")));
  return createStoredZipArchive(Object.fromEntries(entries));
}

// The absent/gray × firstRow off/on × omitted/nil/auto/white/blue results were
// recorded with @matbee/libreoffice-converter 2.7.2. Bare nil preserves the cell
// fill; explicit auto reveals the table background beneath conditional cell fills.
for (const route of ["command", "sync"] as const)
it(`distinguishes inherited, transparent and explicit cell fills without moving glyphs (${route})`, async () => {
  const control = (await convert(await cellShading("", false, ""), route)).getPage(0).evaluateDisplayList();
  for (const [base, selected] of [["", 0], ["EEEEEE", 0], ["339966", 5]] as const)
  for (const enabled of [false, true])
  for (const [shading, direct] of [["", undefined], ['<w:shd w:val="nil"/>', undefined], ['<w:shd w:val="clear" w:fill="auto"/>', "auto"], ['<w:shd w:val="clear" w:fill="FFFFFF"/>', "FFFFFF"], ['<w:shd w:val="clear" w:fill="99CCFF"/>', "99CCFF"]] as const) {
    const label = `${base || "plain"}/${enabled}/${shading || "omitted"}/cell ${selected}`;
    const pdf = await convert(await cellShading(base, enabled, shading, selected), route);
    assert.equal(pdf.pageCount, 1, label);
    const page = pdf.getPage(0).evaluateDisplayList();
    const geometry = (glyph: typeof page.glyphs[number]) => ({...glyph, color: undefined, outline: glyph.outline?.segments});
    assert.deepEqual(page.glyphs.map(geometry), control.glyphs.map(geometry), `${label}: unchanged glyph geometry`);
    assert.equal(page.glyphs.length, origins.length);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = origins[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.10001, `${label}: reference x`);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.001, `${label}: reference y`);
    });
    for (let cell = 0; cell < 8; cell++) {
      const x = 200 + cell % 2 * 120, y = 792 - (95 + Math.floor(cell / 2) * 30);
      const path = page.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && x > segment.x && x < segment.x + segment.width && y > segment.y && y < segment.y + segment.height)).at(-1);
      const expected = Number.parseInt(cell === selected && direct ? direct === "auto" ? base || "FFFFFF" : direct : enabled && cell < 2 ? "FFCC66" : base || "FFFFFF", 16);
      assert.deepEqual(path?.fillColor ? Object.values(path.fillColor).map(n => Math.round(n * 255)) : [255, 255, 255],
        [expected >> 16, expected >> 8 & 255, expected & 255], `${label}: cell ${cell} interior RGB`);
      for (const glyph of page.glyphs.slice(cell * 4, cell * 4 + 4))
        assert.deepEqual(glyph.color, expected === 0x339966 ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0}, `${label}: cell ${cell} text contrast`);
    }
  }
});

for (const route of ["command", "sync"] as const)
it(`resolves explicit nil attributes by background precedence (${route})`, async () => {
  for (const [attribute, expected] of [
    ['w:fill="auto"', [238, 238, 238]], ['w:fill="FFFFFF"', [255, 255, 255]],
    ['w:color="auto"', [255, 204, 102]], ['w:color=""', [255, 204, 102]],
    ['w:color="99CCFF"', [255, 204, 102]], ['w:themeFill="accent1"', undefined]
  ] as const) {
    const pdf = await convert(await cellShading("EEEEEE", true, `<w:shd w:val="nil" ${attribute}/>`), route);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.paths.filter(path => path.fillColor).length, expected ? 8 : 7, attribute);
    const target = page.paths.find(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && 200 > segment.x && 200 < segment.x + segment.width && 697 > segment.y && 697 < segment.y + segment.height));
    assert.deepEqual(target?.fillColor && Object.values(target.fillColor).map(value => Math.round(value * 255)), expected, attribute);
  }
});

for (const route of ["command", "file", "async", "sync"] as const)
it(`selects first-row fills and header masks with unchanged geometry (${route})`, async () => {
  const plain = await convert(await fixture(cases[1]![0]), route);
  const control = plain.getPage(0).evaluateDisplayList();
  for (const [name, selected, kind] of cases.filter(([name]) => route === "command" || route === "sync"
    || name === "table-conditional-next-firstRow-override" || name === "table-header-style-next-multi")) {
    const pdf = await convert(await fixture(name), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, control.glyphs, `${name}: unchanged glyph geometry`);
    assert.equal(page.glyphs.length, origins.length);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = origins[index]!;
      assert.equal(glyph.unicode, text);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.001);
    });
    for (let row = 0; row < 4; row++) for (let column = 0; column < 2; column++) {
      const x = 200 + column * 120, y = 792 - (95 + row * 30);
      const path = page.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && x > segment.x && x < segment.x + segment.width && y > segment.y && y < segment.y + segment.height)).at(-1);
      const expected = kind === "override" && row === 0 && column === 0 ? [1, 1, 1]
        : selected.includes(row) ? name.startsWith("table-header") ? [1, 0.6, 0] : [1, 0.8, 0.4] : kind === "base" ? [238 / 255, 238 / 255, 238 / 255] : undefined;
      assert.deepEqual(path?.fillColor && Object.values(path.fillColor).map(n => Math.round(n * 255)), expected?.map(n => Math.round(n * 255)), `${name}: row ${row}, column ${column}`);
    }
  }
});

function authored({look = 'w:val="0620"', base = "", derived = "", tables = 1, repeated = false} = {}) {
  const shade = '<w:shd w:fill="FFCC66"/>';
  const table = (index: number) => `<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${index === 0 ? look : 'w:val="0600"'}/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${repeated && row === 0 ? "<w:tblHeader/>" : ""}</w:trPr>${[0, 1].map(column => `<w:tc><w:p><w:r><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: tables}, (_, index) => table(index)).join('<w:p/>')}<w:sectPr>${repeated ? '<w:pgSz w:w="12240" w:h="4800"/>' : ""}<w:pgMar w:left="1800" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base">${base}<w:tblStylePr w:type="firstRow"><w:tcPr>${shade}</w:tcPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [look, count] of [['w:val="0600" w:firstRow="1"', 2], ['w:val="0620" w:firstRow="0"', 0], ['w:firstRow="true"', 2], ['w:firstRow="off"', 0]] as const)
  it(`honors explicit firstRow over the mask and inherits the conditional style (${route}, ${look})`, async () => {
    const pdf = await convert(authored({look}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, count);
  });
  it(`keeps conditional inheritance independent of whole-table shading (${route})`, async () => {
    const pdf = await convert(authored({derived: '<w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr>'}), route);
    const colors = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255)));
    assert.deepEqual(colors, [[255, 204, 102], [255, 204, 102], ...Array.from({length: 6}, () => [238, 238, 238])]);
  });
  it(`lets a derived conditional clear its base fill (${route})`, async () => {
    const pdf = await convert(authored({base: '<w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr>', derived: '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>'}), route);
    const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
    assert.equal(paths.length, 6);
    assert.ok(paths.every(path => path.segments.every(segment => segment.kind === "rect" && segment.y + segment.height <= 690)));
  });
  it(`ignores unsupported shading in an unselected first-row style (${route})`, async () => {
    const pdf = await convert(authored({look: 'w:val="0600"', derived: '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:themeFill="accent1"/></w:tcPr></w:tblStylePr>'}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, 0);
  });
  it(`keeps selection local to each table (${route})`, async () => {
    const pdf = await convert(authored({tables: 2}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, 2);
  });
  it(`repeats the selected header fill with unchanged pagination (${route})`, async () => {
    const pdf = await convert(authored({repeated: true}), route);
    const plain = await convert(authored({repeated: true, look: 'w:val="0600"'}), route);
    assert.ok(pdf.pageCount > 1);
    assert.equal(pdf.pageCount, plain.pageCount);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index).evaluateDisplayList();
      assert.deepEqual(page.glyphs, plain.getPage(index).evaluateDisplayList().glyphs);
      assert.equal(page.paths.filter(path => path.fillColor).length, 2);
    }
  });
}
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps conditional row fills bounded and atomic on ${failure} (${route})`, async t => {
  const input = await cellShading("EEEEEE", true, '<w:shd w:val="clear" w:fill="auto"/>');
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 0.8 0.4 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "background paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
