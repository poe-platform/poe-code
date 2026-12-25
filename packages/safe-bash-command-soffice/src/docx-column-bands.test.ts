import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import origins from "./fixtures/docx-column-bands/origins.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const shade = (fill: string) => `<w:shd w:fill="${fill}"/>`;
const conditional = (type: string, shading: string) => `<w:tblStylePr w:type="${type}"><w:tcPr>${shading}</w:tcPr></w:tblStylePr>`;
const bands = conditional("band1Vert", shade("FFCC66")) + conditional("band2Vert", shade("99CCFF"));
const style = (id: string, content: string) => `<w:style w:type="table" w:styleId="${id}">${content}</w:style>`;
function table(look = 'w:val="0200"', direct = "", merged = false, header = false, rows = 4) {
  return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/>${look === "" ? "" : `<w:tblLook ${look}/>`}</w:tblPr><w:tblGrid>${[0, 1, 2].map(() => '<w:gridCol w:w="1600"/>').join("")}</w:tblGrid>${Array.from({length: rows}, (_, row) =>
    `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${header && row === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${[0, 1, 2].flatMap(column => {
      if (merged && row === 3 && column === 1) return [];
      return [`<w:tc><w:tcPr>${merged && row === 3 && column === 0 ? '<w:gridSpan w:val="2"/>' : ''}${row === 0 && column === 0 ? direct : ''}</w:tcPr><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`];
    }).join("")}</w:tr>`).join("")}</w:tbl>`;
}
function document(tables = table(), styles = style("Grid", bands), pageHeight = 15840) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${tables}<w:sectPr><w:pgSz w:w="12240" w:h="${pageHeight}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, exitCode = 0) {
  const original = input.slice(), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    if (result.exitCode) assert.deepEqual(output, previous);
    assert.equal(result.exitCode, exitCode, "stderr" in result ? result.stderr : stderr);
    if (exitCode) return [];
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList());
  } finally {await fs.destroy();}
}
const fills = (page: Awaited<ReturnType<typeof convert>>[number]) => page.paths.filter(path => path.fillColor).map(path => ({
  rgb: Object.values(path.fillColor!).map(value => Math.round(value * 255)), rects: path.segments
}));
const orange = [255, 204, 102], blue = [153, 204, 255], gray = [238, 238, 238];

// Exact inputs and compact glyph origins recorded from LibreOffice WASM 24.8.8.0.
for (const route of ["command", "sync"] as const) {
  it(`matches the four recorded vertical column-band controls (${route})`, async () => {
    const fixture = async (variant: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-column-bands/${variant}.docx`, import.meta.url)));
    const control = (await convert(await fixture("disabled"), route))[0]!;
    for (const variant of ["enabled", "disabled", "base", "override"] as const) {
      const pages = await convert(await fixture(variant), route);
      assert.equal(pages.length, 1);
      const actual = pages[0]!;
      assert.deepEqual(actual.glyphs, control.glyphs, "shading preserves glyph geometry");
      assert.equal(actual.glyphs.length, origins.length);
      actual.glyphs.forEach((glyph, index) => {
        const [text, x, y] = origins[index]!;
        assert.equal(glyph.unicode, text);
        assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
        assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.001);
      });
      const expected = variant === "disabled" ? [] : Array.from({length: 12}, (_, cell) => ({
        rgb: variant === "override" && cell === 0 ? [255, 255, 255] : cell % 3 === 1 ? blue : orange,
        rects: [{kind: "rect", x: 90 + cell % 3 * 80, y: 720 - (Math.floor(cell / 3) + 1) * 30, width: 80, height: 30}]
      }));
      assert.deepEqual(fills(actual), expected, variant);
    }
  });
}

for (const route of ["command", "sync"] as const) {
  it(`honors explicit flags, style inheritance and shading resets (${route})`, async () => {
    const base = style("Base", `<w:tcPr>${shade("EEEEEE")}</w:tcPr>${bands}`);
    const styles = base + style("Grid", '<w:basedOn w:val="Base"/>');
    for (const [look, enabled] of [['w:val="0200"', true], ['w:val="0600" w:noVBand="off"', true], ['w:val="0200" w:noVBand="on"', false], ['', false]] as const) {
      const actual = (await convert(document(table(look), styles), route))[0]!;
      assert.deepEqual(fills(actual).map(fill => fill.rgb), Array.from({length: 12}, (_, cell) => enabled ? cell % 3 === 1 ? blue : orange : gray));
    }
    const overridden = base + style("Grid", '<w:basedOn w:val="Base"/>' + conditional("band1Vert", shade("1234AB")));
    assert.deepEqual(fills((await convert(document(table(), overridden), route))[0]!).map(fill => fill.rgb), Array.from({length: 12}, (_, cell) => cell % 3 === 1 ? blue : [18, 52, 171]));
    const reset = base + style("Grid", '<w:basedOn w:val="Base"/>' + conditional("band1Vert", '<w:shd w:val="nil"/>'));
    assert.deepEqual(fills((await convert(document(table(), reset), route))[0]!).map(fill => fill.rgb), Array.from({length: 4}, () => blue));
    assert.equal(fills((await convert(document(table(undefined, '<w:shd w:val="nil" w:fill="auto"/>')), route))[0]!).length, 11);
    const inheritedLook = style("Grid", `<w:tblPr><w:tblLook w:val="0200"/></w:tblPr>${bands}`);
    assert.equal(fills((await convert(document(table(""), inheritedLook), route))[0]!).length, 12);
    const invalid = style("Grid", conditional("band1Vert", shade("invalid")));
    assert.deepEqual(fills((await convert(document(table('w:noVBand="1"'), invalid), route))[0]!), []);
    await convert(document(table(), invalid), route, 1);
  });

  it(`respects row precedence and first/last column masks (${route})`, async () => {
    const styles = style("Grid", bands + conditional("band1Horz", shade("1234AB")) + conditional("firstRow", shade("FFFFFF")));
    const actual = (await convert(document(table('w:val="0020"'), styles), route))[0]!;
    assert.deepEqual(fills(actual).map(fill => fill.rgb), [...Array.from({length: 3}, () => [255, 255, 255]), ...Array.from({length: 9}, (_, cell) => cell % 3 === 1 ? blue : orange)]);
    for (const look of ['w:val="0380"', 'w:val="0200" w:firstColumn="true" w:lastColumn="1"']) {
      const actual = (await convert(document(table(look)), route))[0]!;
      assert.deepEqual(fills(actual).map(fill => fill.rgb), Array.from({length: 4}, () => orange));
      assert.ok(fills(actual).every(fill => fill.rects.every(rect => rect.kind === "rect" && rect.x === 170)));
    }
    const reset = (await convert(document(table('w:val="0380" w:firstColumn="0" w:lastColumn="off"')), route))[0]!;
    assert.equal(fills(reset).length, 12);
    const firstColumn = style("Grid", bands + conditional("firstCol", shade("1234AB")) + conditional("firstRow", shade("FFFFFF")));
    const columns = (await convert(document(table('w:val="02A0"'), firstColumn), route))[0]!;
    assert.deepEqual(fills(columns).map(fill => fill.rgb), [...Array.from({length: 3}, () => [255, 255, 255]), ...Array.from({length: 9}, (_, cell) => cell % 3 === 0 ? [18, 52, 171] : cell % 3 === 1 ? orange : blue)]);
  });

  it(`keeps column bands on merged cells, repeated headers and separate tables (${route})`, async () => {
    const tables = table(undefined, "", true, true) + table('w:noVBand="1"');
    const actual = await convert(document(tables, undefined, 4680), route);
    const control = await convert(document(tables, "", 4680), route);
    assert.ok(actual.length > 1);
    assert.equal(actual.length, control.length);
    actual.forEach((page, index) => {
      assert.equal(page.glyphs.length, control[index]!.glyphs.length);
      page.glyphs.forEach((glyph, offset) => assert.deepEqual(glyph, control[index]!.glyphs[offset]));
    });
    const painted = actual.flatMap(page => fills(page));
    assert.ok(painted.length > 11, "header fills repeat at page boundaries");
    for (const page of actual) for (const fill of fills(page)) for (const rect of fill.rects) {
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") continue;
      const mergedRow = fills(page).some(fill => fill.rects.some(other => other.kind === "rect" && other.y === rect.y && other.width === 160));
      // Writer counts cells, including a spanning cell, rather than grid columns.
      assert.deepEqual(fill.rgb, rect.x === 90 ? orange : rect.x === 170 || mergedRow ? blue : orange);
    }
    const merged = painted.filter(fill => fill.rects.some(rect => rect.kind === "rect" && rect.width === 160));
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0]!.rgb, orange);
    assert.deepEqual(fills(actual.at(-1)!), [], "the disabled second table stays unshaded");
    const restarted = await convert(document(table(undefined, "", false, false, 1) + table(undefined, "", false, false, 1)), route);
    assert.deepEqual(fills(restarted[0]!).map(fill => fill.rgb), [orange, blue, orange, orange, blue, orange]);
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancel", "storage", "publication"] as const)
it(`keeps column-band conversion bounded and atomic on ${failure} (${route})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(), previous = encode("previous PDF"), scratch = new Set<unknown>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let painted = false, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 0.8 0.4 rg")) {
      await this.prepare(); painted = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--convert-to", "pdf", "/doc.docx"], limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...io, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...io, fs, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancel" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted);
    assert.equal(scratch.size, 0);
    assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await backing.destroy();}
});
