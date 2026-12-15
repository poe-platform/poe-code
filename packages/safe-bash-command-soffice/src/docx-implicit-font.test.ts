import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const definitions = {
  missing: undefined,
  empty: "",
  defaults: "<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>",
  normal: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr/></w:style>'
};
function source(styles: string | undefined, family?: string) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${family ? `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>` : ""}<w:sz w:val="24"/></w:rPr><w:t>Sample text</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
    ...(styles === undefined ? {} : {"word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)})
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], original = input.slice();
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
// Recorded LibreOffice WASM 2.7.2 controls: explicit 12pt, 54pt margins, Sample text.
// Carlito's existing 0.2pt baseline residual also occurs with authored Calibri;
// selection must match that authored control without recalibrating the font.
const faces = {
  Arial: ["LiberationSans", 65.25],
  "Times New Roman": ["LiberationSerif", 65.2],
  "DejaVu Sans": ["DejaVuSans", 65.15],
  Calibri: ["Carlito-Regular", 65.45]
} as const;
for (const route of ["command", "sync"] as const) for (const [name, styles] of Object.entries(definitions)) {
  for (const family of [undefined, "Arial", "Times New Roman", "DejaVu Sans", ...(name === "defaults" ? [] : ["Calibri" as const])] as const) {
    it(`selects the ${family ?? "implicit"} Western face with ${name} styles (${route})`, async () => {
      const selected = family ?? (name === "defaults" ? "Times New Roman" : "Calibri");
      const [font, top] = faces[selected];
      const pdf = await convert(source(styles, family), route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(pdf.pageCount, 1);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Sample text");
      assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith(font)), glyphs[0]?.fontName);
      assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
      assert.ok(Math.abs(792 - glyphs[0]!.baselineY - top) < 0.001);
      if (family === undefined) {
        const explicit = await convert(source(styles, selected), route);
        assert.deepEqual(glyphs, explicit.getPage(0).evaluateDisplayList().glyphs);
      }
    });
  }
}
for (const [styles, font] of [["<w:docDefaults/>", "Carlito-Regular"], ["<w:docDefaults><w:rPrDefault/></w:docDefaults>", "LiberationSerif"]] as const) {
  it(`distinguishes an empty defaults container from rPrDefault (${font}, file)`, async () => {
    const glyphs = (await convert(source(styles), "file")).getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith(font)));
  });
}
for (const mode of ["success", "input limit", "output limit", "storage", "cancel", "publish"] as const) {
  it(`keeps implicit-font file conversion bounded and atomic (${mode})`, async t => {
    const backing = createMemoryFuseFileSystem(), signal = new AbortController(), failure = new Error(mode);
    const input = source(definitions.defaults), previous = encode("existing PDF"), scratch = new Set<unknown>();
    let opened = 0, stderr = "", reached = false;
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      await this.prepare();
      if (new TextDecoder().decode(bytes) === "Times New Roman") {
        reached = true;
        if (mode === "storage") throw failure;
        if (mode === "cancel") signal.abort(failure);
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
      async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
      async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
    };
    try {
      await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
      const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
        filesystem: fs, signal: signal.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      if (mode === "success" || mode === "storage") assert.equal((await pending).exitCode, mode === "success" ? 0 : 1, stderr);
      else await assert.rejects(pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      if (mode !== "success") assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
      if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reached);}
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await backing.destroy();}
  });
}
