import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, type PdfEvaluatedPath} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxShading} from "./docx-shading.js";
import percentages from "./docx-body-percentage-colors.json" with {type: "json"};
import hatches from "./docx-body-hatch-colors.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
// Pin authored black so this background matrix is independent of automatic contrast.
function document(name: string) {
  const [kind, palette, blend] = name.split("-");
  const fill = blend === "blend" ? palette === "red" ? "A999AA" : "6688AA" : "99CCFF";
  const shading = kind === "plain" ? "" : `<w:shd w:val="${kind}" w:fill="${fill}" w:color="${palette === "auto" ? "auto" : "CC3300"}"/>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="000000"/><w:kern w:val="0"/>${shading}</w:rPr><w:t>Mix Ab12</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
}
function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), 792 - Math.max(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), 792 - Math.min(...points.map(p => p[1]!))];
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, gitHead
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: all 23 percentages with
// CC3300/auto foreground and 99CCFF background, plus controls.
// The twelve hatch/stripe names have the same measured blended backgrounds.
for (const route of ["sync", "file", "async", "command"] as const)
it(`matches body percentage and hatch run backgrounds and preserves glyphs (${route})`, async () => {
  async function convert(name: string) {
    const input = document(name), original = input.slice(), files = new Map([["/doc.docx", input]]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/doc.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      const retained = route === "file" || route === "command";
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
      const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
      assert.equal(pdf.getPageCount(), 1);
      return pdf.getPage(0).evaluateDisplayList();
    } finally {await fs.destroy();}
  }
  const plain = await convert("plain"), clear = await convert("clear");
  assert.equal(plain.glyphs.map(glyph => glyph.unicode).join(""), "Mix Ab12");
  const samples = [...percentages, ...hatches] as [string, number[] | null][];
  for (const [name, rgb] of samples) {
    // The wrappers share these renderers; exercise the full matrix once per renderer.
    if ((route === "async" || route === "command") && !["pct50-red", "horzStripe-red", "horzStripe-auto"].includes(name)) continue;
    const display = await convert(name);
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, rgb ? 1 : 0, name);
    if (rgb) {
      const fill = fills[0]!;
      assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(channel => Math.round(channel * 255)), rgb, name);
      // Reference text-portion bounds within the existing 0.1pt font-metric tolerance.
      bounds(fill).forEach((value, i) => assert.ok(Math.abs(value - [90, 72, 139.95, 85.75][i]!) < 0.1, `${name}: ${bounds(fill)}`));
      assert.deepEqual(fill.segments, clear.paths.find(path => path.fillColor)!.segments, "same text portion as clear shading, including the internal space");
    }
    assert.deepEqual(display.glyphs.map(({outline, ...glyph}) => ({...glyph, outline: outline?.segments})), plain.glyphs.map(({outline, ...glyph}) => ({...glyph, outline: outline?.segments})), `${name}: unchanged fonts, text color, and positions`);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps body hatch shading bounded and atomic on ${failure} (${route})`, async t => {
  const input = document("horzStripe-red"), previous = encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  let largestRead = 0, largestWrite = 0, written = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("shading storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "publication") controller.abort(); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--convert-to", "pdf", "/doc.docx"], limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {filesystem: fs, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(written > 2048);
    if (failure === "none") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await backing.destroy();}
});

it("distinguishes omitted and automatic colors in percentage run shading", () => {
  for (const fill of [undefined, "auto", "FFFFFF"]) {
    assert.equal(docxShading("pct50", fill, undefined, false, "run"), "ffffff");
    assert.equal(docxShading("pct50", fill, "auto", false, "run"), "7f7f7f");
  }
  assert.equal(docxShading("pct50", "99CCFF", undefined, false, "run"), "cce5ff");
  assert.equal(docxShading("pct50", "99CCFF", "auto", false, "run"), "4c667f");
  assert.equal(docxShading("nil", undefined, undefined, false, "run"), undefined);
  assert.equal(docxShading("nil", "auto", undefined, false, "run"), undefined);
  assert.equal(docxShading("nil", "99CCFF", undefined, false, "run"), "99CCFF");
});
