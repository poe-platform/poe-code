import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-shaped-paint/reference.json" with {type: "json"};

import joined from "./fixtures/docx-shaped-paint/joined-width.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(sample: {size: number; kern: number; tab: boolean; text: string; prefix?: string}, alignment = "left", pageWidth = 12240) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="${alignment}"/><w:tabs><w:tab w:val="left" w:pos="2400"/></w:tabs></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="${sample.size * 2}"/><w:szCs w:val="${sample.size * 2}"/><w:kern w:val="${sample.kern}"/></w:rPr><w:t>${sample.prefix ?? "א"}</w:t>${sample.tab ? "<w:tab/>" : ""}<w:t>${sample.text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${pageWidth}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8.
// Wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Completed RTL widths
// and every painted glyph origin are compared with recorded actual output.
for (const route of ["sync", "command"] as const)
for (const sample of [...reference.map(sample => ({...sample, prefix: "א", previousRtlX: sample.referenceX.slice(0, 1)})), ...joined])
it(`paints shaped portions: ${sample.size}pt kern${sample.kern} ${sample.prefix} ${sample.tab ? "tab" : "joined"} ${sample.text} (${route})`, async () => {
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
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.prefix + sample.text);
    for (const [i, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.replaceAll("-", ""), i < sample.prefix.length ? "DejaVuSans" : "LiberationSans");
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.baseline) < 0.00004);
      // The boundary correction must preserve the accepted Hebrew paint.
      // Multi-letter kerned RTL paint has a separate recorded residual.
      const expected = i < sample.prefix.length ? sample.previousRtlX[i]! : sample.referenceX[i]!;
      assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.00004,
        `glyph ${i}: ${glyph.matrix[4]}, expected ${expected}`);
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const tab of [false, true])
for (const failure of ["limit", "cancel", "storage"] as const)
it(`keeps ${tab ? "tabbed" : "joined"} kerned publication bounded and atomic on ${failure}`, async t => {
  const input = fixture(reference.find(sample => sample.size === 11 && sample.tab === tab && sample.kern === 1 && sample.text === "AVAV")!);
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

for (const route of ["sync", "command"] as const)
it(`keeps joined run wrapping and left/center/right alignment consistent (${route})`, async () => {
  const sample = joined.find(sample => sample.size === 11 && sample.kern === 1 && sample.prefix === "אב" && sample.text === "One two")!;
  const pages = [];
  const fs = createMemoryFuseFileSystem();
  try {
    for (const alignment of ["left", "center", "right"]) {
      const input = fixture(sample, alignment, 3680), files = new Map([["/input.docx", input]]);
      const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
      await writeFuseFile(fs, "/input.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "אבOnetwo");
      assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 2);
      pages.push(glyphs);
    }
    const [left, center, right] = pages;
    for (const [i, glyph] of left!.entries()) {
      const first = left!.findIndex(other => other.baselineY === glyph.baselineY);
      const centerShift = center![first]!.matrix[4] - left![first]!.matrix[4];
      const rightShift = right![first]!.matrix[4] - left![first]!.matrix[4];
      assert.ok(centerShift > 0 && rightShift > centerShift);
      assert.ok(Math.abs(centerShift - Math.floor(rightShift * 20 / 2 + 0.00001) / 20) < 0.00001);
      for (const [page, shift] of [[center!, centerShift], [right!, rightShift]] as const) {
        assert.equal(page[i]!.baselineY, glyph.baselineY);
        assert.ok(Math.abs(page[i]!.advanceWidth - glyph.advanceWidth) < 1e-10);
        assert.ok(Math.abs(page[i]!.matrix[4] - glyph.matrix[4] - shift) < 0.00001, "alignment shifts the entire line together");
      }
    }
  } finally {await fs.destroy();}
});
