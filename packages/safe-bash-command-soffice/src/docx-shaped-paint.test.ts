import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-shaped-paint/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(sample: typeof reference[number]) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/><w:tabs><w:tab w:val="left" w:pos="2400"/></w:tabs></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="${sample.size * 2}"/><w:szCs w:val="${sample.size * 2}"/><w:kern w:val="${sample.kern}"/></w:rPr><w:t>א</w:t>${sample.tab ? "<w:tab/>" : ""}<w:t>${sample.text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8.
// Wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. RTL origins and relative
// Latin X are qualified; the joined first-Latin boundary remains separate.
for (const route of ["sync", "command"] as const)
for (const sample of reference)
it(`paints shaped portions: ${sample.size}pt kern${sample.kern} ${sample.tab ? "tab" : "joined"} ${sample.text} (${route})`, async () => {
  const input = fixture(sample), original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "א" + sample.text);
    for (const [i, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.replaceAll("-", ""), i ? "LiberationSans" : "DejaVuSans");
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.baseline) < 0.00004);
      if (i === 0) assert.ok(Math.abs(glyph.matrix[4] - sample.referenceX[0]!) < 0.00004, "rounded RTL origin");
      if (i === 1) assert.ok(Math.abs(glyph.matrix[4] - sample.originalOrigins[1]!) < 0.00004, "first-Latin origin unchanged");
      if (i > 1) {
        const actual = glyph.matrix[4] - glyphs[1]!.matrix[4];
        const expected = sample.referenceX[i]! - sample.referenceX[1]!;
        assert.ok(Math.abs(actual - expected) < 0.00004, `relative glyph ${i}: ${actual}, expected ${expected}`);
      }
    }
    // Joined text retains its independent first-Latin boundary residual.
    const residual = glyphs[1]!.matrix[4] - sample.referenceX[1]!;
    assert.ok(Math.abs(residual - (sample.originalOrigins[1]! - sample.referenceX[1]!)) < 0.00004);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps tabbed kerned publication bounded and atomic on ${failure}`, async t => {
  const input = fixture(reference.find(sample => sample.size === 11 && sample.tab && sample.kern === 1 && sample.text === "AVAV")!);
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("DejaVuSans")) {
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
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
