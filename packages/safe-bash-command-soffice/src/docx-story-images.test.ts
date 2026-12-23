import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = Uint8Array.from({length: 80 * 40 * 4}, (_, index) => index % 4 === 3 || index % 4 === (Math.floor(index / 4) % 80 < 40 ? 0 : 2) ? 255 : 0);
const png = encodePng({width: 80, height: 40, data: pixels.slice()});
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const namespaces = `xmlns:w="${w}" xmlns:r="${r}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
function document(kinds: readonly string[], problem = "", crowded = false) {
  const entries: Record<string, Uint8Array> = {"word/media/image.png": png};
  const body = crowded ? Array.from({length: 70}, (_, index) => `<w:p><w:r><w:t>Body ${index}</w:t></w:r></w:p>`).join("")
    : [1, 2, 3].map(page => `<w:p>${page > 1 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ""}<w:r><w:t>Body ${page}</w:t></w:r></w:p>`).join("");
  entries["word/document.xml"] = encode(`<w:document ${namespaces}><w:body>${body}<w:sectPr>${kinds.map(kind => `<w:${kind}Reference w:type="default" r:id="${kind}"/>`).join("")}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="0" w:bottom="0" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`);
  entries["word/_rels/document.xml.rels"] = encode(`<Relationships>${kinds.map(kind => `<Relationship Id="${kind}" Type="${r}/${kind}" Target="stories/${kind}.xml"/>`).join("")}<Relationship Id="rId7" Type="${r}/image" Target="missing-body-image.png"/></Relationships>`);
  for (const kind of kinds) {
    const tag = kind === "header" ? "hdr" : "ftr";
    const drawing = `<w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="1828800" cy="${problem === "oversized" ? 100000000 : 914400}"/><a:graphic><a:graphicData><a:blip r:embed="rId7"/></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    entries[`word/stories/${kind}.xml`] = encode(`<w:${tag} ${namespaces}><w:p><w:r><w:t>Before${problem === "wrap" ? " Wide".repeat(14) : ""}</w:t>${drawing}<w:t>After</w:t></w:r></w:p><w:p><w:r><w:t>Company ${kind}</w:t></w:r></w:p></w:${tag}>`);
    if (problem !== "missing-rels") entries[`word/stories/_rels/${kind}.xml.rels`] = encode(`<Relationships><Relationship Id="rId7" Type="${r}/${problem === "wrong-type" ? "header" : "image"}" Target="${problem === "missing-media" ? "missing.png" : "../media/image.png"}"${problem === "external" ? ' TargetMode="External"' : ""}/></Relationships>`);
  }
  if (problem === "bad-image") entries["word/media/image.png"] = encode("not an image");
  return createStoredZipArchive(entries);
}

for (const mode of ["sync", "async", "retained", "soffice", "libreoffice"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("previous output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let diagnostic = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    const buffered = mode === "sync" || mode === "async";
    const output = buffered ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(buffered ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, diagnostic: "stderr" in result ? result.stderr : diagnostic, output};
  }
  for (const kinds of [["header"], ["footer"], ["header", "footer"]]) {
    for (const crowded of [false, true])
    if (mode !== "libreoffice" || kinds.length === 1 && kinds[0] === "header" && !crowded) it(`renders inline ${kinds.join("/")} images on ${crowded ? "automatic" : "explicit"} pages (${mode})`, async () => {
      const result = await convert(document(kinds, "", crowded));
      assert.equal(result.exitCode, 0, result.diagnostic);
      const pdf = PdfDocument.load(result.output);
      if (crowded) assert.ok(pdf.pageCount > 1); else assert.equal(pdf.pageCount, 3);
      for (let index = 0; index < pdf.pageCount; index++) {
        const page = pdf.getPage(index), display = page.evaluateDisplayList();
        assert.equal(display.images.length, kinds.length);
        for (const image of display.images) {
          assert.deepEqual(image.decodedRgba, pixels);
          assert.equal(image.matrix[0], 144); assert.equal(image.matrix[3], 72);
          const bottom = image.matrix[5], top = bottom + 72;
          assert.ok(bottom >= 36 && top <= 756);
          assert.ok(bottom > 600 || top < 150);
          const before = display.glyphs.filter(glyph => glyph.unicode === "B" && Math.abs(glyph.baselineY - bottom) < 0.01);
          assert.equal(before.length, 1, "text before the image shares its baseline");
        }
        const text = page.extractText();
        for (const kind of kinds) assert.ok(text.includes(`Company ${kind}`));
        assert.ok(text.includes("Before")); assert.ok(text.includes("After"));
        const bodies = display.glyphs.filter(glyph => glyph.unicode === "B" && !display.images.some(image => Math.abs(image.matrix[5] - glyph.baselineY) < 0.01));
        assert.ok(bodies.length);
        for (const glyph of bodies) {
          if (kinds.includes("header")) assert.ok(glyph.bbox[3] < Math.max(...display.images.map(image => image.matrix[5])) - 15, "body stays below the header");
          if (kinds.includes("footer")) assert.ok(glyph.bbox[1] > Math.min(...display.images.map(image => image.matrix[5] + 72)), "body stays above the footer");
        }
      }
    });
  }
  if (mode !== "libreoffice") it(`wraps an inline picture to the next line when preceding text fills the width (${mode})`, async () => {
    const result = await convert(document(["header"], "wrap"));
    assert.equal(result.exitCode, 0, result.diagnostic);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const image = display.images[0]!;
    assert.equal(image.matrix[4], 72);
    assert.ok(display.glyphs.some(glyph => glyph.unicode === "B" && glyph.baselineY > image.matrix[5] + 72));
    // Writer paints LTR text one 720dpi device pixel past its layout origin.
    assert.ok(display.glyphs.some(glyph => glyph.unicode === "A" && Math.abs(glyph.matrix[4] - 216.1) < 0.01 && glyph.baselineY === image.matrix[5]), JSON.stringify({image: image.matrix, after: display.glyphs.filter(glyph => glyph.unicode === "A").map(glyph => glyph.matrix)}));
  });
  if (mode !== "libreoffice") it(`combines table pictures, page fields, and body image resources (${mode})`, async () => {
    const entries = readZipArchiveEntries(document(["header", "footer"]));
    for (const kind of ["header", "footer"]) {
      const tag = kind === "header" ? "hdr" : "ftr", path = `word/stories/${kind}.xml`;
      const xml = new TextDecoder().decode(entries.get(path));
      entries.set(path, encode(xml.replace("<w:p>", '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="9360"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="9360"/></w:tcPr><w:p>')
        .replace("<w:t>Before</w:t>", '<w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr="PAGE"/><w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr="NUMPAGES"/><w:r>')
        .replace(`</w:${tag}>`, `</w:tc></w:tr></w:tbl></w:${tag}>`)));
      if (kind === "header") {
        const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
        entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("<w:t>Body 1</w:t>", `<w:t>Body 1</w:t>${drawing}`)));
        entries.set("word/_rels/document.xml.rels", encode(new TextDecoder().decode(entries.get("word/_rels/document.xml.rels")).replace("missing-body-image.png", "media/image.png")));
      }
    }
    const result = await convert(createStoredZipArchive(Object.fromEntries(entries)));
    assert.equal(result.exitCode, 0, result.diagnostic);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < 3; index++) {
      const page = pdf.getPage(index), images = page.evaluateDisplayList().images;
      assert.equal(images.length, index === 0 ? 3 : 2);
      for (const image of images) assert.deepEqual(image.decodedRgba, pixels);
      assert.equal(page.extractText().split(`Page ${index + 1} of 3`).length - 1, 2);
      assert.ok(page.extractText().includes(`Body ${index + 1}`));
    }
  });
  for (const problem of ["missing-rels", "wrong-type", "missing-media", "external", "oversized", "bad-image"])
    if (mode !== "libreoffice" || problem === "missing-media") it(`rejects story image ${problem} atomically (${mode})`, async () => {
      const result = await convert(document(["header", "footer"], problem));
      assert.equal(result.exitCode, 1);
      assert.ok(result.diagnostic.includes("DOCX"), result.diagnostic);
    });
}

for (const mode of ["write", "finish", "publish", "cancel", "budget"] as const) it(`preserves story picture input/output and cleans retained storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(["header", "footer"]), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      if (mode === "publish") throw failure;
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
        if (mode === "finish") throw failure;
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});
