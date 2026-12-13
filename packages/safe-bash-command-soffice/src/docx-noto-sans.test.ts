import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { it } from "node:test";
import { PdfDocument, type PdfPathSegment } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, runSofficeCliSync, runSofficeCli, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], original = input.slice();
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), original), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Actual LibreOffice WASM 24.8.8 PDFs, @matbee/libreoffice-converter 2.7.2.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of ["family-arial", "family-direct", "family-inherited", "family-reset", "family-small", "family-large",
  "face-next-italic-direct", "face-next-italic-inherited", "face-next-italic-reset"].filter(name => route === "command" || route === "sync" || ["family-inherited", "face-next-italic-inherited"].includes(name))) {
  it(`matches Noto Sans family reference ${name} (${route})`, async () => {
    const input = readFileSync(new URL(`./fixtures/noto-sans/noto-${name}.docx`, import.meta.url));
    const pdf = await convert(input, route);
    const reference = PdfDocument.load(readFileSync(new URL(`./fixtures/noto-sans/noto-${name}.pdf`, import.meta.url)));
    assert.equal(pdf.pageCount, 1);
    const actual = pdf.getPage(0).evaluateDisplayList().glyphs;
    const expected = reference.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(actual.map(g => g.unicode).join(""), "HH ii MW 123");
    assert.equal(actual.length, expected.length);
    for (const [i, glyph] of actual.entries()) {
      const oracle = expected[i]!;
      assert.equal(glyph.fontName.split("+").at(-1), oracle.fontName.split("+").at(-1));
      assert.equal(glyph.fontSize, oracle.fontSize);
      assert.ok(Math.abs(glyph.baselineY - oracle.baselineY) < 0.051, `baseline ${glyph.baselineY} vs ${oracle.baselineY}`);
      assert.ok(Math.abs(glyph.matrix[4] - oracle.matrix[4]) < 0.15, `x ${glyph.matrix[4]} vs ${oracle.matrix[4]}`);
      assert.ok(Math.abs(glyph.advanceWidth - oracle.advanceWidth) < 0.025);
      if (!glyph.unicode.trim()) continue;
      assert.ok(glyph.outline && oracle.outline);
      assert.equal(glyph.outline.segments.length, oracle.outline.segments.length);
      for (const [index, segment] of glyph.outline.segments.entries()) {
        const oracleSegment: PdfPathSegment = oracle.outline.segments[index]!;
        assert.equal(segment.kind, oracleSegment.kind);
        for (const coordinate of ["x", "x1", "x2", "y", "y1", "y2"]) {
          if (!(coordinate in segment)) continue;
          const axis = coordinate.startsWith("x") ? 4 : 5;
          const actualCoordinate = (segment as unknown as Record<string, number>)[coordinate]! - glyph.matrix[axis]!;
          const expectedCoordinate = (oracleSegment as unknown as Record<string, number>)[coordinate]! - oracle.matrix[axis]!;
          assert.ok(Math.abs(actualCoordinate - expectedCoordinate) < 0.002, `outline ${glyph.unicode} segment ${index} ${coordinate}`);
        }
      }
    }
  });
}

// Noto Sans hmtx: H=741 regular / 680 italic, space=260, 1000 UPEM.
// Three HH regular / HHH italic words occupy 59.592pt / 79.68pt at 12pt. Adjacent twip widths
// must choose different wraps, using the actual face rather than synthetic slant.
for (const route of ["command", "sync"] as const)
for (const italic of [false, true])
for (const width of italic ? [79.65, 79.7] : [59.55, 59.6]) it(`wraps inherited Noto Sans on its actual advances (${route}, italic=${italic}, ${width})`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>${italic ? "HHH HHH HHH HHH" : "HH HH HH HH"}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="${10800 - width * 20}"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Noto Sans" w:hAnsi="Noto Sans"/><w:sz w:val="24"/>${italic ? "<w:i/>" : ""}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  const lines = baselines.map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trim());
  const word = italic ? "HHH" : "HH";
  assert.deepEqual(lines, (width < (italic ? 79.68 : 59.592) ? [2, 2] : [3, 1]).map(count => Array(count).fill(word).join(" ")));
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - 16.35) < 0.002);
});

for (const italic of [false, true])
for (const failure of ["limit", "cancel", "storage"] as const) it(`Noto Sans italic=${italic} ${failure} preserves source and published output`, async t => {
  const name = italic ? "noto-face-next-italic-direct" : "noto-family-direct";
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/noto-sans/${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), write = PagedStorage.prototype.write, read = PagedStorage.prototype.read;
  let injected = false, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(italic ? "NotoSans-Italic" : "NotoSans-Regular")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("Noto Sans font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected, "failure occurs during font publication");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
