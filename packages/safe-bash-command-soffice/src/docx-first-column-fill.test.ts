import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import origins from "./fixtures/docx-first-column-fill/origins.json" with {type: "json"};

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
const cases: [string, number[], string?][] = [
  ["table-conditional-more-firstCol-enabled", [0]],
  ["table-conditional-more-firstCol-disabled", []],
  ["table-conditional-more-firstCol-base", [0], "base"],
  ["table-conditional-more-firstCol-override", [0], "override"]
];
async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-first-column-fill/${name}.docx`, import.meta.url)));
}
for (const route of ["command", "file", "async", "sync"] as const)
it(`selects first-column fills with unchanged geometry (${route})`, async () => {
  const plain = await convert(await fixture(cases[1]![0]), route);
  const control = plain.getPage(0).evaluateDisplayList();
  for (const [name, selected, kind] of cases) {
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
    for (let row = 0; row < 4; row++) for (let column = 0; column < 3; column++) {
      const x = 160 + column * 80, y = 792 - (95 + row * 30);
      const path = page.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "rect" && x > segment.x && x < segment.x + segment.width && y > segment.y && y < segment.y + segment.height)).at(-1);
      const expected = kind === "override" && row === 0 && column === 0 ? [1, 1, 1]
        : selected.includes(column) ? [1, 0.8, 0.4] : kind === "base" ? [238 / 255, 238 / 255, 238 / 255] : undefined;
      assert.deepEqual(path?.fillColor && Object.values(path.fillColor).map(n => Math.round(n * 255)), expected?.map(n => Math.round(n * 255)), `${name}: row ${row}, column ${column}`);
    }
  }
});

function authored({look = 'w:val="0680"', base = "", derived = "", tables = 1, repeated = false, merged = false} = {}) {
  const shade = '<w:shd w:fill="FFCC66"/>';
  const table = (index: number) => `<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/>${merged ? '<w:tblLayout w:type="fixed"/><w:tblW w:w="4800" w:type="dxa"/>' : ""}${look ? `<w:tblLook ${index === 0 ? look : 'w:val="0600"'}/>` : ""}</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${repeated && row === 0 ? "<w:tblHeader/>" : ""}</w:trPr>${(merged && row === 0 ? [0] : [0, 1]).map(column => `<w:tc>${merged && row === 0 ? '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' : ""}<w:p><w:r><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: tables}, (_, index) => table(index)).join('<w:p/>')}<w:sectPr>${repeated ? '<w:pgSz w:w="12240" w:h="4800"/>' : ""}<w:pgMar w:left="1800" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Base">${base}<w:tblStylePr w:type="firstCol"><w:tcPr>${shade}</w:tcPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [look, count] of [['w:val="0600" w:firstColumn="1"', 4], ['w:val="0680" w:firstColumn="0"', 0], ['w:firstColumn="true"', 4], ['w:firstColumn="off"', 0]] as const)
  it(`honors explicit firstColumn over the mask and inherits the conditional style (${route}, ${look})`, async () => {
    const pdf = await convert(authored({look}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, count);
  });
  it(`inherits the first-column switch from the base table style (${route})`, async () => {
    const pdf = await convert(authored({look: "", base: '<w:tblPr><w:tblLook w:val="0680"/></w:tblPr>'}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, 4);
  });
  it(`keeps conditional inheritance independent of whole-table shading (${route})`, async () => {
    const pdf = await convert(authored({derived: '<w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr>'}), route);
    const colors = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255)));
    assert.deepEqual(colors, Array.from({length: 4}, () => [[255, 204, 102], [238, 238, 238]]).flat());
  });
  it(`lets a derived conditional clear its base fill (${route})`, async () => {
    const pdf = await convert(authored({base: '<w:tcPr><w:shd w:fill="EEEEEE"/></w:tcPr>', derived: '<w:tblStylePr w:type="firstCol"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>'}), route);
    const paths = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
    assert.equal(paths.length, 4);
    assert.ok(paths.every(path => path.segments.every(segment => segment.kind === "rect" && segment.x >= 210)));
  });
  it(`ignores unsupported shading in an unselected first-column style (${route})`, async () => {
    const pdf = await convert(authored({look: 'w:val="0600"', derived: '<w:tblStylePr w:type="firstCol"><w:tcPr><w:shd w:themeFill="accent1"/></w:tcPr></w:tblStylePr>'}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, 0);
  });
  it(`keeps first-column shading above horizontal bands (${route})`, async () => {
    const pdf = await convert(authored({look: 'w:val="0480"', derived: '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="112233"/></w:tcPr></w:tblStylePr><w:tblStylePr w:type="band2Horz"><w:tcPr><w:shd w:fill="445566"/></w:tcPr></w:tblStylePr>'}), route);
    const colors = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255)));
    assert.deepEqual(colors, [[255, 204, 102], [17, 34, 51], [255, 204, 102], [68, 85, 102], [255, 204, 102], [17, 34, 51], [255, 204, 102], [68, 85, 102]]);
  });
  it(`keeps selection local to each table (${route})`, async () => {
    const pdf = await convert(authored({tables: 2}), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).length, 4);
  });
  if (route === "command") it(`shades the complete first merged cell without changing glyph geometry (${route})`, async () => {
    const pdf = await convert(authored({merged: true}), route);
    const plain = await convert(authored({merged: true, look: 'w:val="0600"'}), route);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, plain.getPage(0).evaluateDisplayList().glyphs);
    const rectangles = page.paths.filter(path => path.fillColor).flatMap(path => path.segments);
    assert.equal(rectangles.length, 4);
    assert.deepEqual(rectangles.map(segment => segment.kind === "rect" && segment.width), [240, 120, 120, 120]);
  });
  it(`lets first-row shading take precedence at the corner (${route})`, async () => {
    const pdf = await convert(authored({look: 'w:val="06A0"', derived: '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="112233"/></w:tcPr></w:tblStylePr>'}), route);
    const colors = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255)));
    assert.deepEqual(colors, [[17, 34, 51], [17, 34, 51], ...Array.from({length: 3}, () => [255, 204, 102])]);
  });
  it(`repeats the selected header fill with unchanged pagination (${route})`, async () => {
    const pdf = await convert(authored({repeated: true}), route);
    const plain = await convert(authored({repeated: true, look: 'w:val="0600"'}), route);
    assert.ok(pdf.pageCount > 1);
    assert.equal(pdf.pageCount, plain.pageCount);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index).evaluateDisplayList();
      assert.deepEqual(page.glyphs, plain.getPage(index).evaluateDisplayList().glyphs);
      assert.equal(page.paths.filter(path => path.fillColor).length, page.glyphs.length / 8);
    }
  });
}
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps conditional column fills bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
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
