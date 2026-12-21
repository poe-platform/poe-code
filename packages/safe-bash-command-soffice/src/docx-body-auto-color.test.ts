import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(background: string, color: string, extra = "", styles = "") {
  const shading = background === "plain" ? "" : `<w:shd w:val="clear" w:fill="${background}"/>`;
  const foreground = color === "omitted" ? "" : `<w:color w:val="${color}"/>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${shading}${foreground}${extra}</w:rPr><w:t>Mix Ab12</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}
const rgb = (color: string) => [0, 2, 4].map(offset => parseInt(color.slice(offset, offset + 2), 16));

for (const route of ["sync", "file", "async", "command"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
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
      const pdf = PdfDocument.load(route === "file" || route === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
      assert.equal(pdf.getPageCount(), 1);
      return pdf.getPage(0).evaluateDisplayList();
    } finally {await fs.destroy();}
  }

  it(`uses the run background for automatic body text (${route})`, async () => {
    // Recorded @matbee/libreoffice-converter 2.7.2 WASM, gitHead
    // b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Include integer threshold
    // boundaries and Writer's special default-shape blue, not WCAG contrast.
    const backgrounds = route === "sync" || route === "file" ? [
      ["000000", "FFFFFF"], ["333333", "FFFFFF"], ["7F7F7F", "FFFFFF"],
      ["808080", "FFFFFF"], ["818181", "FFFFFF"], ["FFFFFF", "000000"],
      ["99CCFF", "000000"], ["0000FF", "FFFFFF"], ["CC3300", "FFFFFF"],
      ["9B9B9B", "FFFFFF"], ["9C9C9C", "FFFFFF"], ["9D9D9D", "000000"],
      ["729FCF", "000000"], ["729FCE", "FFFFFF"], ["plain", "000000"]
    ] : [["000000", "FFFFFF"]];
    const plain = await convert(document("plain", "omitted"));
    for (const [background, automatic] of backgrounds) for (const color of ["omitted", "auto", "000000", "FFFFFF", "00FF00"]) {
      const display = await convert(document(background!, color)), label = `${background}/${color}`;
      const expected = rgb(color === "omitted" || color === "auto" ? automatic! : color);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Mix Ab12", label);
      assert.deepEqual(display.glyphs.map(glyph => [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255))), Array(8).fill(expected), label);
      assert.deepEqual(display.glyphs.map(({unicode, fontName, fontSize, matrix, advanceWidth}) => ({unicode, fontName, fontSize, matrix, advanceWidth})), plain.glyphs.map(({unicode, fontName, fontSize, matrix, advanceWidth}) => ({unicode, fontName, fontSize, matrix, advanceWidth})), `${label}: unchanged layout`);
      const fills = display.paths.filter(path => path.fillColor);
      assert.equal(fills.length > 0, background !== "plain", label);
      for (const fill of fills) assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(channel => Math.round(channel * 255)), rgb(background!), label);
    }
  });

  if (route === "sync" || route === "file") it(`uses shading beneath highlights and inherited automatic colors (${route})`, async () => {
    for (const color of ["auto", "000000", "00FF00"]) {
      const styles = `<w:style w:type="character" w:styleId="Shade"><w:name w:val="Shade"/><w:rPr><w:shd w:val="clear" w:fill="000000"/><w:color w:val="${color}"/></w:rPr></w:style>`;
      const display = await convert(document("plain", "omitted", '<w:rStyle w:val="Shade"/><w:highlight w:val="yellow"/>', styles));
      const expected = rgb(color === "auto" ? "FFFFFF" : color);
      for (const glyph of display.glyphs) assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), expected);
      const fills = display.paths.filter(path => path.fillColor);
      assert.ok(fills.length);
      for (const fill of fills) assert.deepEqual(fill.fillColor, {r: 1, g: 1, b: 0});
    }
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps body automatic contrast bounded and atomic on ${failure} (${route})`, async t => {
  const input = document("000000", "auto"), previous = encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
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
      if (failure === "storage") throw new Error("contrast storage failed");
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
