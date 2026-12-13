import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0.
const original = readFileSync(new URL("./fixtures/chart_hyperlink.xlsx", import.meta.url));
function workbook(rgb: boolean, transforms = false) {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  for (const [name, bytes] of entries) {
    let xml = decode.decode(bytes);
    // Isolate chart paints from the drawing hyperlink support.
    if (name === "xl/drawings/drawing1.xml") xml = xml.replace('<a:hlinkClick r:id="rId3"/>', '');
    if (name === "xl/drawings/_rels/drawing1.xml.rels") {
      const start = xml.indexOf('<Relationship Id="rId3"');
      if (start >= 0) xml = xml.slice(0, start) + xml.slice(xml.indexOf('/>', start) + 2);
    }
    if (name === "xl/theme/theme1.xml") xml = xml.replace('val="4472C4"', 'val="FF0000"').replace('val="ED7D31"', 'val="00AA00"');
    if (name.startsWith("xl/charts/chart") && name.endsWith(".xml")) {
      for (const [slot, color] of [["accent1", transforms ? "800000" : "FF0000"], ["accent2", "00AA00"]]) {
        xml = xml.replaceAll(`<a:schemeClr val="${slot}"/>`, rgb ? `<a:srgbClr val="${color}"/>` : transforms && slot === "accent1" ? `<a:schemeClr val="${slot}"><a:lumMod val="50000"/></a:schemeClr>` : `<a:schemeClr val="${slot}"/>`);
      }
    }
    if (xml !== decode.decode(bytes)) entries.set(name, encode.encode(xml));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}
for (const transforms of [false, true]) it(`resolves theme series colors on all three charts through both APIs (transforms: ${transforms})`, async () => {
  let reference: Uint8Array | undefined;
  // Compare RGB and theme paints once, with command parity for each theme transform mode.
  for (const rgb of [true, false]) for (const route of rgb ? ["buffered"] : ["buffered", "command"]) {
    const input = workbook(rgb, transforms), files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    let charts = 0;
    for (let page = 0; page < 3; page++) {
      const images = pdf.getPage(page).evaluateDisplayList().images;
      charts += images.length;
      for (const image of images) {
        const pixels = image.decodedRgba!;
        for (const color of [[transforms ? 128 : 255, 0, 0], [0, 170, 0]]) {
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4) if (color.every((c, offset) => pixels[i + offset] === c)) count++;
          assert.ok(count > 100, `page ${page + 1} contains series color ${color}`);
        }
      }
    }
    assert.equal(charts, 5, "three charts retain their cross-page fragments");
    if (reference) assert.deepEqual(output, reference, "theme and explicit RGB render identically");
    reference = output;
  }
});
