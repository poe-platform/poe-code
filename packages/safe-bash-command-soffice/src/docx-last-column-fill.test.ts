import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const shading = (fill: string) => `<w:shd w:fill="${fill}"/>`;
const conditional = (fill: string) => `<w:tblStylePr w:type="lastCol"><w:tcPr>${shading(fill)}</w:tcPr></w:tblStylePr>`;
const style = (id: string, content: string) => `<w:style w:type="table" w:styleId="${id}">${content}</w:style>`;
function table(look = 'w:val="0700" w:lastColumn="1"', direct = "", merged = false, header = false, rows = 4, columns = 3) {
  return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${Array.from({length: columns}, (_, column) => column).map(() => '<w:gridCol w:w="1600"/>').join("")}</w:tblGrid>${Array.from({length: rows}, (_, row) =>
    `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${header && row === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${Array.from({length: columns}, (_, column) => column).flatMap(column => {
      if (merged && row === 3 && column === 2) return [];
      return [`<w:tc><w:tcPr>${merged && row === 3 && column === 1 ? '<w:gridSpan w:val="2"/>' : ''}${row === 0 && column === 2 ? direct : ''}</w:tcPr><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`];
    }).join("")}</w:tr>`).join("")}</w:tbl>`;
}
function document(tables = table(), styles = style("Grid", conditional("FFCC66")), pageHeight = 15840) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${tables}<w:sectPr><w:pgSz w:w="12240" w:h="${pageHeight}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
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
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList());
  } finally {await fs.destroy();}
}
const fills = (page: Awaited<ReturnType<typeof convert>>[number]) => page.paths.filter(path => path.fillColor).map(path => ({
  rgb: Object.values(path.fillColor!).map(value => Math.round(value * 255)), rects: path.segments
}));

// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
import origins from "./fixtures/docx-last-column-fill/origins.json" with {type: "json"};
for (const route of ["command", "file", "async", "sync"] as const) {
  it(`matches the four recorded last-column shading controls (${route})`, async () => {
    const fixture = async (variant: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-last-column-fill/${variant}.docx`, import.meta.url)));
    const control = (await convert(await fixture("disabled"), route))[0]!;
    assert.deepEqual(fills(control), []);
    for (const variant of ["enabled", "base", "override"] as const) {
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
      const expected = Array.from({length: 12}, (_, cell) => {
        const selected = cell % 3 === 2;
        const rgb = selected ? variant === "override" && cell === 2 ? [255, 255, 255] : [255, 204, 102] : variant === "base" ? [238, 238, 238] : undefined;
        return rgb ? [{rgb, rects: [{kind: "rect", x: 90 + cell % 3 * 80, y: 720 - (Math.floor(cell / 3) + 1) * 30, width: 80, height: 30}]}] : [];
      }).flat();
      assert.deepEqual(fills(actual), expected, variant);
    }
  });
}

for (const route of ["command", "sync"] as const) {
  it(`keeps first- and last-column selection independent (${route})`, async () => {
    const styles = style("Grid", conditional("FFCC66") + '<w:tblStylePr w:type="firstCol"><w:tcPr><w:shd w:fill="1234AB"/></w:tcPr></w:tblStylePr>');
    const tables = table('w:val="0780"') + table('w:val="0780"', "", false, false, 4, 1);
    const actual = (await convert(document(tables, styles), route))[0]!;
    assert.deepEqual(fills(actual).map(fill => fill.rgb), [
      ...Array.from({length: 4}, () => [[18, 52, 171], [255, 204, 102]]).flat(),
      ...Array.from({length: 4}, () => [18, 52, 171])
    ]);
  });

  it(`honors explicit flags, inheritance and shading resets (${route})`, async () => {
    const styles = style("Base", `<w:tcPr>${shading("EEEEEE")}</w:tcPr>${conditional("1234AB")}`) + style("Grid", '<w:basedOn w:val="Base"/>');
    for (const [look, enabled] of [['w:val="0700"', true], ['w:val="0600" w:lastColumn="true"', true], ['w:val="0700" w:lastColumn="off"', false], ['', false]] as const) {
      const actual = (await convert(document(table(look), styles), route))[0]!;
      assert.deepEqual(fills(actual).map(fill => fill.rgb), Array.from({length: 12}, (_, cell) => enabled && cell % 3 === 2 ? [18, 52, 171] : [238, 238, 238]));
    }
    const overridden = style("Base", conditional("1234AB")) + style("Grid", `<w:basedOn w:val="Base"/><w:tcPr>${shading("EEEEEE")}</w:tcPr>${conditional("000000")}`);
    assert.deepEqual(fills((await convert(document(table(), overridden), route))[0]!).map(fill => fill.rgb), Array.from({length: 12}, (_, cell) => cell % 3 === 2 ? [0, 0, 0] : [238, 238, 238]));
    const reset = styles + style("Grid", '<w:basedOn w:val="Base"/><w:tblStylePr w:type="lastCol"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>');
    assert.deepEqual(fills((await convert(document(table(), reset), route))[0]!).map(fill => fill.rgb), Array.from({length: 8}, () => [238, 238, 238]));
    assert.equal(fills((await convert(document(table(undefined, '<w:shd w:val="nil" w:fill="auto"/>')), route))[0]!).length, 3);
    assert.deepEqual(fills((await convert(document(table(undefined, "", false, false, 4, 1)), route))[0]!), [], "Writer treats a single cell as the first column");
    assert.deepEqual(fills((await convert(document(table('w:lastColumn="0"'), style("Grid", conditional("invalid"))), route))[0]!), [], "disabled conditional shading is not evaluated");
    const inheritedLook = style("Grid", `<w:tblPr><w:tblLook w:lastColumn="1"/></w:tblPr>${conditional("FFCC66")}`);
    assert.equal(fills((await convert(document(table().replace('<w:tblLook w:val="0700" w:lastColumn="1"/>', ''), inheritedLook), route))[0]!).length, 4);
  });

  it(`keeps row-style precedence above last-column shading (${route})`, async () => {
    const styles = style("Grid", conditional("FFCC66") + '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="1234AB"/></w:tcPr></w:tblStylePr>');
    const actual = (await convert(document(table('w:val="0720"'), styles), route))[0]!;
    assert.deepEqual(fills(actual).map(fill => fill.rgb), [...Array.from({length: 3}, () => [18, 52, 171]), ...Array.from({length: 3}, () => [255, 204, 102])]);
    const lastRow = style("Grid", conditional("FFCC66") + '<w:tblStylePr w:type="lastRow"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>');
    assert.equal(fills((await convert(document(table('w:val="0740"'), lastRow), route))[0]!).length, 3, "last-row reset clears the column fill");
    const bands = style("Grid", conditional("FFCC66") + '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="1234AB"/></w:tcPr></w:tblStylePr>');
    assert.deepEqual(fills((await convert(document(table('w:val="0500"'), bands), route))[0]!).map(fill => fill.rgb), [
      [18, 52, 171], [18, 52, 171], [255, 204, 102], [255, 204, 102],
      [18, 52, 171], [18, 52, 171], [255, 204, 102], [255, 204, 102]
    ], "last-column shading overrides row bands");
  });

  it(`keeps last-column fills local to merged cells and repeated headers on each page (${route})`, async () => {
    const tables = table(undefined, "", true, true) + table('w:lastColumn="0"');
    const actual = await convert(document(tables, undefined, 4680), route);
    const control = await convert(document(tables, "", 4680), route);
    assert.ok(actual.length > 1);
    assert.equal(actual.length, control.length);
    actual.forEach((page, index) => {
      assert.equal(page.glyphs.length, control[index]!.glyphs.length);
      page.glyphs.forEach((glyph, offset) => assert.deepEqual(glyph, control[index]!.glyphs[offset]));
    });
    const painted = actual.flatMap(page => fills(page));
    assert.ok(painted.length > 4, "header shading repeats at page boundaries");
    assert.ok(painted.every(fill => fill.rgb.join() === "255,204,102"));
    const rects = painted.flatMap(fill => fill.rects);
    assert.equal(rects.filter(rect => rect.kind === "rect" && rect.x === 170 && rect.width === 160).length, 1);
    assert.ok(rects.every(rect => rect.kind === "rect" && (rect.x === 170 && rect.width === 160 || rect.x === 250 && rect.width === 80)));
    assert.deepEqual(fills(actual.at(-1)!), [], "the disabled second table stays unshaded");
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancel", "storage", "publication"] as const)
it(`keeps last-column conversion bounded and atomic on ${failure} (${route})`, async t => {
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
