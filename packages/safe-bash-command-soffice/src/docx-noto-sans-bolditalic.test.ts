import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, runSofficeCliSync, runSofficeCli, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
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
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Actual LibreOffice WASM 24.8.8 PDFs, @matbee/libreoffice-converter 2.7.2.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of ["face-next-bolditalic-direct", "face-next-bolditalic-inherited", "face-next-bolditalic-reset", "family-direct"]) {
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
      for (const [j, segment] of glyph.outline.segments.entries()) {
        const expectedSegment: typeof segment = oracle.outline.segments[j]!;
        assert.equal(segment.kind, expectedSegment.kind);
        for (const coordinate of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
          if (!(coordinate in segment)) continue;
          const origin = coordinate.startsWith("x") ? glyph.matrix[4] : glyph.baselineY;
          const expectedOrigin = coordinate.startsWith("x") ? oracle.matrix[4] : oracle.baselineY;
          const value = (segment as unknown as Record<string, number>)[coordinate]! - origin;
          const expectedValue = (expectedSegment as unknown as Record<string, number>)[coordinate]! - expectedOrigin;
          assert.ok(Math.abs(value - expectedValue) < 0.002, `outline ${glyph.unicode} segment ${j} ${coordinate}`);
        }
      }
    }
  });
}

// BoldItalic hmtx: H=701, space=260 at 1000 UPEM. Three HH words
// occupy 56.712pt at 12pt, between adjacent twip widths.
for (const route of ["command", "file", "async", "sync"] as const)
for (const width of [56.7, 56.75]) it(`wraps inherited Noto Sans on its actual advances (${route}, BoldItalic, ${width})`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>HH HH HH HH</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="${10800 - width * 20}"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Noto Sans" w:hAnsi="Noto Sans"/><w:sz w:val="24"/><w:b/><w:i/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  const lines = baselines.map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trim());
  assert.deepEqual(lines, width < 56.712 ? ["HH HH", "HH HH"] : ["HH HH HH", "HH"]);
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - 16.35) < 0.002);
});

for (const failure of ["limit", "cancel", "storage"] as const) it(`Noto Sans BoldItalic ${failure} preserves source and published output`, async t => {
  const name = "noto-face-next-bolditalic-direct";
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/noto-sans/${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), write = PagedStorage.prototype.write, read = PagedStorage.prototype.read;
  let injected = false, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("NotoSans-BoldItalic")) {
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
