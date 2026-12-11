import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// Synthetic red photo workbook; reference conversion: LibreOffice WASM 24.8.8.
const original = readFileSync(new URL("./fixtures/sheet-photo.xlsx", import.meta.url));
for (const variant of ["one-cell", "two-cell", "moved", "missing", "missing-relation", "external", "no-image"]) it(`prints XLSX worksheet photos (${variant}) through both APIs`, async () => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  let drawing = decode.decode(entries.get("xl/drawings/drawing1.xml"));
  if (variant === "two-cell") drawing = drawing.split("oneCellAnchor").join("twoCellAnchor")
    .replace('<ext cx="381000" cy="381000"/>', '<to><col>2</col><colOff>381000</colOff><row>2</row><rowOff>0</rowOff></to>');
  if (variant === "moved") drawing = drawing.replace("<colOff>0</colOff>", "<colOff>114300</colOff>")
    .replace("<row>0</row>", "<row>3</row>").replace("<rowOff>0</rowOff>", "<rowOff>76200</rowOff>");
  if (variant === "no-image") drawing = drawing.slice(0, drawing.indexOf("<oneCellAnchor>")) + "</wsDr>";
  entries.set("xl/drawings/drawing1.xml", encode.encode(drawing));
  if (variant === "missing") entries.delete("xl/media/image1.png");
  if (variant === "missing-relation") entries.delete("xl/drawings/_rels/drawing1.xml.rels");
  if (variant === "external") entries.set("xl/drawings/_rels/drawing1.xml.rels", encode.encode(decode.decode(entries.get("xl/drawings/_rels/drawing1.xml.rels"))
    .replace('Target="/xl/media/image1.png"', 'Target="https://example.invalid/image.png" TargetMode="External"')));
  const fails = ["missing", "missing-relation", "external"].includes(variant);
  const input = createStoredZipArchive(Object.fromEntries(entries)), snapshot = input.slice(), previous = encode.encode("previous PDF");
  for (const route of ["buffered", "command"]) {
    const files = new Map([["/sheet.xlsx", input], ["/sheet.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sheet.xlsx", input);
    await writeFuseFile(fs, "/sheet.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/sheet.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    const error = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, fails ? 1 : 0, error);
    const output = route === "buffered" ? files.get("/sheet.pdf")! : await readFuseFile(fs, "/sheet.pdf");
    if (fails) {
      assert.ok(error.includes("Missing XLSX worksheet photo"), error);
      assert.deepEqual(output, previous);
    } else {
      const pdf = PdfDocument.load(output), page = pdf.getPage(0);
      assert.equal(pdf.pageCount, 1);
      assert.ok(page.extractText().includes("SHEET marker"));
      assert.ok(page.extractText().includes("42"));
      const images = page.evaluateDisplayList().images;
      assert.equal(images.length, variant === "no-image" ? 0 : 1);
      if (images.length) {
        const image = images[0]!;
        assert.ok(Math.abs(image.matrix[0] - 30) < 0.1);
        assert.ok(Math.abs(image.matrix[3] - 30) < 0.1);
        assert.ok(Math.abs(image.matrix[4] - (161.6 + (variant === "moved" ? 9 : 0))) < 0.1, `photo starts at column C: ${image.matrix}`);
        assert.ok(Math.abs(image.matrix[5] + 30 - (page.getSize().height - 72.5 - (variant === "moved" ? 51 : 0))) < 0.1, "photo starts at row 1");
        assert.deepEqual(Array.from(image.decodedRgba!.slice(0, 4)), [220, 20, 20, 255]);
      }
    }
    assert.deepEqual(input, snapshot);
    assert.deepEqual(await readFuseFile(fs, "/sheet.xlsx"), snapshot);
  }
});

for (const mode of ["output-limit", "cancel"]) it(`keeps XLSX photo output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel photo conversion");
  const previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/sheet.xlsx", original);
  await writeFuseFile(fs, "/sheet.pdf", previous);
  const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/sheet.xlsx"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? { maxOutputBytes: 10 } : {},
    inputBudget: { check() { if (mode === "cancel") controller.abort(failure); } },
    stdout: { async write() {} }, stderr: { async write() {} }
  });
  await assert.rejects(operation, error => mode === "output-limit" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/sheet.xlsx"), Uint8Array.from(original));
  assert.deepEqual(await readFuseFile(fs, "/sheet.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sheet.pdf", "sheet.xlsx"]);
});
