import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const pixels = new Uint8Array(80 * 40 * 4);
for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) {
  const offset = (y * 80 + x) * 4;
  pixels[offset + (x < 40 ? 0 : 2)] = 255; pixels[offset + 3] = 255;
}
const media = encodePng({width: 80, height: 40, data: pixels});
function document(rotation?: string, scale = 1, extra = "") {
  return createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
      '<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline distL="0" distR="0">' +
      `<wp:extent cx="${1828800 * scale}" cy="${914400 * scale}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill><pic:spPr><a:xfrm${rotation === undefined ? "" : ` rot="${rotation}"`}><a:off x="0" y="0"/><a:ext cx="${1828800 * scale}" cy="${914400 * scale}"/></a:xfrm>${extra}</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` +
      '<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": media
  });
}

for (const mode of ["sync", "async", "retained", "soffice", "libreoffice"] as const) {
  it(`preserves clockwise picture rotation, inline bounds, media and size controls (${mode})`, async () => {
    let control: readonly number[] | undefined;
    for (const [rotation, scale, degrees] of [[undefined, 1, 0], ["0", 1, 0], ["21600000", 1, 0], [undefined, 0.5, 0], ["5400000", 1, 90], ["5400000", 0.5, 90], ["-5400000", 1, -90], ["2700000", 1, 45], ["10800000", 1, 180], [" +&#53;400000 ", 1, 90]] as const) {
      // Both renderers cover every transform; wrappers retain the baseline and scaled rotation.
      if (mode !== "sync" && mode !== "soffice" &&
          !(rotation === undefined && scale === 1 || rotation === "5400000" && scale === 0.5)) continue;
      const input = document(rotation, scale), original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
      const entries = readZipArchiveEntries(input);
      assert.deepEqual(entries.get("word/media/image.png"), media);
      if (rotation !== undefined) assert.ok(new TextDecoder().decode(entries.get("word/document.xml")).includes(`rot="${rotation}"`));
      try {
        await writeFuseFile(fs, "/input.docx", input);
        const args = ["--headless", "--convert-to", "pdf:writer_pdf_Export", "--outdir", "/", "/input.docx"];
        const command = mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand();
        const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
          : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}})
          : await command.execute({command: command.name, cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
        assert.equal(result.exitCode, 0);
        const pdf = PdfDocument.load(mode === "sync" || mode === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.pageCount, 1);
        const display = pdf.getPage(0).evaluateDisplayList();
        assert.equal(display.images.length, 1);
        assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeAfter");
        const matrix = display.images[0]!.matrix;
        if (!control) control = matrix;
        const [a, b, c, d, e, f] = control as readonly [number, number, number, number, number, number];
        const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
        // Writer anchors transformed image-only lines at the line-box top.
        assert.deepEqual(control, [144, 0, 0, 72, 72, 634.55]);
        const angle = ((degrees % 180) + 180) % 180;
        const left = e + (angle >= 45 && angle < 135 ? (d - a) * scale / 2 : 0);
        const occupiedHeight = Math.round((Math.abs(a * sin) + Math.abs(d * cos)) * scale * 20) / 20;
        const bottom = f + d * (1 - scale) - (occupiedHeight - d * scale) / 2;
        const cx = left + (a + c) * scale / 2, cy = bottom + (b + d) * scale / 2;
        const expected = [scale * (cos * a + sin * b), scale * (-sin * a + cos * b), scale * (cos * c + sin * d), scale * (-sin * c + cos * d), cx + cos * (left - cx) + sin * (bottom - cy), cy - sin * (left - cx) + cos * (bottom - cy)];
        for (let i = 0; i < 6; i++) assert.ok(Math.abs(matrix[i]! - expected[i]!) < 0.001, `${rotation}, scale ${scale}: matrix ${matrix}, expected ${expected}`);
        assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
      } finally { await fs.destroy(); }
    }
  });
}

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`rejects multiple picture transforms without replacing output (${convert.name})`, async () => {
    const input = document("5400000", 1, '<a:xfrm rot="0"/>'), previous = encode("existing PDF");
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Unsupported DOCX image rotation/);
    assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(files.get("/input.docx"), input);
  });
  for (const rotation of ["", "NaN", "Infinity", "1.5", "0x10", "1e6", "2147483648", "-2147483649", "9".repeat(65)]) {
    it(`rejects invalid picture rotation atomically (${convert.name}, ${rotation})`, async () => {
      const input = document(rotation), previous = encode("existing PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
      const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /DOCX image rotation/);
      assert.deepEqual(files.get("/input.pdf"), previous);
      assert.deepEqual(files.get("/input.docx"), input);
    });
  }
}

for (const failure of ["output limit", "cancel publication"] as const) it(`preserves rotated picture source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = document("5400000"), previous = encode("existing PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel rotation publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
