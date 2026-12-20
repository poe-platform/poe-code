import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const shading = (fill: string) => `<w:shd w:fill="${fill}"/>`;
const conditional = (fill: string) => `<w:tblStylePr w:type="lastRow"><w:tcPr>${shading(fill)}</w:tcPr></w:tblStylePr>`;
const style = (id: string, content: string) => `<w:style w:type="table" w:styleId="${id}">${content}</w:style>`;
// Keep shading controls at the same size when their table style is removed.
function table(look = 'w:val="0640" w:lastRow="1"', direct = "", merged = false, header = false, rows = 4) {
  return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${[0, 1, 2].map(() => '<w:gridCol w:w="1600"/>').join("")}</w:tblGrid>${Array.from({length: rows}, (_, row) =>
    `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${header && row === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${[0, 1, 2].flatMap(column => {
      if (merged && row === 3 && column === 1) return [];
      return [`<w:tc><w:tcPr>${merged && row === 3 && column === 0 ? '<w:gridSpan w:val="2"/>' : ''}${row === 3 && column === 0 ? direct : ''}</w:tcPr><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`];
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

for (const route of ["command", "file", "async", "sync"] as const) {
  it(`selects last-row shading with base and direct-cell precedence (${route})`, async () => {
    const control = (await convert(document(table('w:val="0600" w:lastRow="0"')), route))[0]!;
    assert.deepEqual(fills(control), []);
    for (const variant of ["enabled", "base", "override"] as const) {
      const actual = (await convert(document(table(undefined, variant === "override" ? shading("FFFFFF") : ""),
        style("Grid", (variant === "base" ? `<w:tcPr>${shading("EEEEEE")}</w:tcPr>` : "") + conditional("FFCC66"))), route))[0]!;
      assert.deepEqual(actual.glyphs, control.glyphs, "shading preserves glyph geometry");
      const expected = Array.from({length: variant === "base" ? 12 : 3}, (_, index) => {
        const cell = variant === "base" ? index : index + 9;
        return {rgb: cell < 9 ? [238, 238, 238] : variant === "override" && cell === 9 ? [255, 255, 255] : [255, 204, 102],
          rects: [{kind: "rect", x: 90 + cell % 3 * 80, y: 720 - (Math.floor(cell / 3) + 1) * 30, width: 80, height: 30}]};
      });
      assert.deepEqual(fills(actual), expected);
    }
  });

  it(`honors table-look bits, explicit flags, and inherited last-row shading (${route})`, async () => {
    const styles = style("Base", `<w:tcPr>${shading("EEEEEE")}</w:tcPr>${conditional("1234AB")}`) + style("Grid", '<w:basedOn w:val="Base"/>');
    for (const [look, enabled] of [['w:val="0640"', true], ['w:val="0600" w:lastRow="true"', true], ['w:val="0640" w:lastRow="off"', false], ['', false]] as const) {
      const actual = (await convert(document(table(look), styles), route))[0]!;
      assert.deepEqual(fills(actual).map(fill => fill.rgb), Array.from({length: 12}, (_, cell) => enabled && cell >= 9 ? [18, 52, 171] : [238, 238, 238]));
    }
    const overridden = styles + style("Grid", `<w:basedOn w:val="Base"/>${conditional("000000")}`);
    assert.deepEqual(fills((await convert(document(table(), overridden), route))[0]!).slice(-3).map(fill => fill.rgb), [[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    const reset = style("Base", conditional("FFCC66")) + style("Grid", '<w:basedOn w:val="Base"/><w:tblStylePr w:type="lastRow"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr>');
    assert.deepEqual(fills((await convert(document(table(), reset), route))[0]!), []);
    assert.deepEqual(fills((await convert(document(table(undefined, "", false, false, 1)), route))[0]!), [], "Writer treats a single row as the first row");
    assert.deepEqual(fills((await convert(document(table('w:lastRow="0"'), style("Grid", conditional("invalid"))), route))[0]!), [], "disabled conditional shading is not evaluated");
    const inheritedLook = style("Grid", `<w:tblPr><w:tblLook w:lastRow="1"/></w:tblPr>${conditional("FFCC66")}`);
    assert.equal(fills((await convert(document(table().replace('<w:tblLook w:val="0640" w:lastRow="1"/>', ''), inheritedLook), route))[0]!).length, 3);
  });

  it(`keeps last-row fills local to each table and merged cell across page boundaries (${route})`, async () => {
    const tables = table(undefined, "", true, true) + table('w:lastRow="0"');
    const actual = await convert(document(tables, undefined, 4680), route);
    const control = await convert(document(tables, "", 4680), route);
    assert.ok(actual.length > 1);
    assert.deepEqual(actual.map(page => page.glyphs), control.map(page => page.glyphs));
    const painted = actual.flatMap(page => fills(page));
    assert.equal(painted.length, 2);
    assert.deepEqual(painted.map(fill => fill.rgb), [[255, 204, 102], [255, 204, 102]]);
    assert.deepEqual(painted.map(fill => fill.rects.map(rect => rect.kind === "rect" ? rect.width : undefined)), [[160], [80]]);
    assert.deepEqual(fills(actual[0]!), [], "a page's last row is not the table's last row");
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancel", "storage"] as const)
it(`keeps last-row conversion bounded and atomic on ${failure} (${route})`, async t => {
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
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--convert-to", "pdf", "/doc.docx"], limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...io, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...io, fs, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancel") await assert.rejects(async () => operation, {name: "AbortError"});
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
