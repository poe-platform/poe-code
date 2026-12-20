import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-carlito-portions.json" with {type: "json"};

function fixture(family: string, size: number, properties = "", split = false, prefix = "plain ", suffix = " end") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, style: string) => (split ? [...text] : [text]).map(value => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${style}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:p>${run(prefix, "")}${run("XX", properties)}${run(suffix, "")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.0001, `${actual}, expected ${expected}`);
}

// Compact recorded Matbee converter 2.7.2 / LibreOffice WASM 24.8.8.0.0
// geometry. Glyphs, spaces, advances, baseline, font and underline extent are kept;
// no native or live reference runtime is required.
const styles = {plain: "", underline: '<w:u w:val="single"/>', color: '<w:color w:val="FF0000"/>', bold: "<w:b/>"};
for (const route of ["command", "sync"] as const) for (const sample of reference)
it(`matches ordinary ${sample.family} ${sample.size}pt ${sample.mode} portions, split=${sample.split} (${route})`, async () => {
  const actual = await convert(fixture(sample.family, sample.size, styles[sample.mode as keyof typeof styles], sample.split), route);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "plain XX end");
  const glyphs = actual.glyphs;
  assert.equal(glyphs.length, sample.x.length);
  for (const [index, glyph] of glyphs.entries()) {
    close(glyph.matrix[4], sample.x[index]!);
    close(glyph.advanceWidth, sample.advances[index]!);
    close(792 - glyph.baselineY, sample.y);
    const target = glyph.unicode === "X";
    assert.equal(glyph.fontName.split("+").at(-1), sample.font === "Carlito" ? sample.mode === "bold" && target ? "Carlito-Bold" : "Carlito-Regular" : sample.font);
    assert.deepEqual(glyph.color, {r: sample.mode === "color" && target ? 1 : 0, g: 0, b: 0});
    assert.equal(glyph.fontSize, sample.size);
  }
  assert.equal(actual.paths.length, sample.lines.length);
  actual.paths.forEach((path, index) => {
    const [start, end] = path.segments, line = sample.lines[index]!;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    close(start.x, line[0]!); close(end.x, line[1]!);
    close(792 - start.y, line[2]!); close(start.y, end.y); close(path.strokeWidth!, line[3]!);
  });
});

for (const route of ["command", "sync"] as const) for (const size of [12, 24])
it(`completes Carlito color and bold portions across equivalent runs at ${size}pt (${route})`, async () => {
  const underlined = await convert(fixture("Calibri", size, '<w:u w:val="single"/>'), route);
  for (const properties of ["", '<w:color w:val="FF0000"/>', "<w:b/>", '<w:u w:val="single"/>']) {
    const joined = await convert(fixture("Calibri", size, properties), route);
    const split = await convert(fixture("Calibri", size, properties, true), route);
    assert.deepEqual(split, joined, "equivalent XML runs, including spaces, are not new portions");
    if (!properties) continue;
    const xs = joined.glyphs.filter(g => g.unicode === "X");
    close(xs[0]!.matrix[4], underlined.glyphs[6]!.matrix[4]);
    const isolated = await convert(fixture("Calibri", size, properties, false, "", ""), route);
    close(xs[1]!.matrix[4] - xs[0]!.matrix[4], isolated.glyphs[1]!.matrix[4] - isolated.glyphs[0]!.matrix[4]);
    assert.equal(joined.paths.length, properties.includes("w:u") ? 1 : 0);
    for (const glyph of joined.glyphs) {
      close(glyph.baselineY, underlined.glyphs[0]!.baselineY);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.split("+").at(-1), properties === "<w:b/>" && glyph.unicode === "X" ? "Carlito-Bold" : "Carlito-Regular");
    }
    assert.deepEqual(joined.glyphs.slice(0, 6), underlined.glyphs.slice(0, 6), "first origin, prefix and space stay unchanged");
    if (properties.includes("color")) {
      assert.deepEqual(joined.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.advanceWidth]), underlined.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.advanceWidth]), "color completes the same portion as underline");
      for (const glyph of joined.glyphs) assert.deepEqual(glyph.color, {r: glyph.unicode === "X" ? 1 : 0, g: 0, b: 0});
    }
  }
  // Exercise a boundary before spaces as well as the one after the prefix space.
  const spaces = await convert(fixture("Calibri", size, '<w:color w:val="FF0000"/>', false, "plain  ", "  end"), route);
  assert.equal(spaces.glyphs.map(g => g.unicode).join(""), "plain  XX  end");
  assert.deepEqual(await convert(fixture("Calibri", size, '<w:color w:val="FF0000"/>', true, "plain  ", "  end"), route), spaces);
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps Carlito source and previous output atomic on ${failure}`, async t => {
  const input = fixture("Calibri", 12, '<w:u w:val="single"/>'), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("Carlito")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
