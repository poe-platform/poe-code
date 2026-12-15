import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "soffice"] as const;
const p = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string, margins: string) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${margins}</w:sectPr></w:body></w:document>`)
});
async function convert(input: Uint8Array, route: typeof routes[number] | "bytes" | "file" | "libreoffice") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = await (route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? runSofficeCli(args, files) : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io}) :
    (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io}));
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  if (result.exitCode) assert.deepEqual(output, previous, "failure preserves the destination");
  return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : diagnostic};
}

for (const route of ["bytes", "file", "libreoffice"] as const) {
  it(`preserves multipage DOCX margins through the ${route} wrapper`, async () => {
    const input = document(p("Before") + '<w:p><w:r><w:t>First</w:t><w:br w:type="page"/><w:t>Second</w:t></w:r></w:p>' + p("After"),
      '<w:pgMar w:left="1800" w:right="1200" w:top="720" w:bottom="1440"/>');
    const actual = await convert(input, route), expected = await convert(input, "soffice");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const pdf = PdfDocument.load(actual.output), reference = PdfDocument.load(expected.output);
    assert.equal(pdf.pageCount, 2);
    assert.equal(reference.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      assert.equal(pdf.getPage(page).width, reference.getPage(page).width);
      assert.equal(pdf.getPage(page).height, reference.getPage(page).height);
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), reference.getPage(page).evaluateDisplayList());
    }
  });
  it(`rejects invalid DOCX margins atomically through the ${route} wrapper`, async () => {
    const result = await convert(document(p("Preserve me"), '<w:pgMar w:left="bad"/>'), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("margin"), result.stderr);
  });
}

for (const route of routes) {
  // Native DOCX edits of the same source: all four margins to 1.5in, or a break before paragraph 2.
  for (const variant of ["baseline", "margins", "page-break"]) it(`honors native DOCX section margins and neighboring paragraphs (${route}, ${variant})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/page-margins-${variant}.docx`, import.meta.url)));
    const result = await convert(input, route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), margin = variant === "margins" ? 108 : 72;
    assert.equal(pdf.pageCount, variant === "page-break" ? 2 : 1);
    const lines = ["Anchor before", "Target paragraph", "Continuation line", "Anchor after"];
    for (let page = 0; page < pdf.pageCount; page++) {
      const sheet = pdf.getPage(page), glyphs = sheet.evaluateDisplayList().glyphs;
      assert.equal(sheet.width, 21001 * 72 / 2540); assert.equal(sheet.height, 29700 * 72 / 2540);
      const expected = variant === "page-break" ? page ? lines.slice(1) : lines.slice(0, 1) : lines;
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.join(""));
      // Carlito's 1950/2048 ascent at 11pt rounds to 1257 MSO1 pixels,
      // then 210 twips (10.5pt); rounding directly to twips loses one twip.
      let offset = 0, y = sheet.height - margin - 10.5;
      for (const line of expected) {
        const run = glyphs.slice(offset, offset + line.length); offset += line.length;
        assert.equal(run[0]!.matrix[4], margin + 0.1);
        assert.ok(run.every(g => Math.abs(g.baselineY - y) < 0.001));
        // The font descriptor keeps fractional metrics; Writer rounds ascent to the nearest twip.
        assert.ok(run.every(g => g.bbox[0] >= margin && g.bbox[2] <= sheet.width - margin && g.bbox[1] >= margin && g.bbox[3] <= sheet.height - margin + 0.025));
        // Carlito's 269-twip height gains 40 whole twips at 115%, giving 15.45pt.
        // The fixtures also specify 200 twips after each paragraph.
        y -= 15.45 + (line === "Target paragraph" ? 0 : 10);
      }
    }
  });
  for (const [name, margins, left, top] of [
    ["absent", "", 72, 708.75],
    ["empty", "<w:pgMar/>", 72, 708.75],
    ["zero", '<w:pgMar w:left="0" w:right="0" w:top="0" w:bottom="0"/>', 0, 780.75],
    ["partial", '<w:pgMar w:left="2160"/>', 108, 708.75],
    ["asymmetric", '<w:pgMar w:left="1800" w:right="1200" w:top="720" w:bottom="1440"/>', 90, 744.75]
  ] as const) it(`handles ${name} section margins (${route})`, async () => {
    const result = await convert(document(p("Before") + p("Target") + p("After"), margins), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeTargetAfter");
    for (const [index, offset] of [0, 6, 12].entries()) {
      assert.equal(glyphs[offset]!.matrix[4], left + 0.1);
      assert.ok(Math.abs(glyphs[offset]!.baselineY - (top - index * 13.8)) < 0.002);
    }
  });
  it(`wraps and paginates inside all four margins (${route})`, async () => {
    const text = "WWWW wide words ".repeat(4) + "W".repeat(100);
    const body = p(text).repeat(2), margins = '<w:pgMar w:left="2160" w:right="2880" w:top="2160" w:bottom="12000"/>';
    const result = await convert(document(body, margins), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.ok(pdf.pageCount > 1);
    let painted = "";
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      assert.equal(glyphs[0]!.matrix[4], 108.1);
      assert.equal(glyphs[0]!.baselineY, 672.75);
      for (const g of glyphs) assert.ok(g.bbox[0] >= 108 && g.bbox[2] <= 468 && g.bbox[1] >= 600 && g.bbox[3] <= 684, JSON.stringify(g.bbox));
      painted += glyphs.map(g => g.unicode).join("");
    }
    assert.equal(painted.split(" ").join(""), text.repeat(2).split(" ").join(""));
  });
  for (const margins of [
    '<w:pgMar w:left="bad"/>', '<w:pgMar w:top="-1"/>', '<w:pgMar w:right="288001"/>',
    '<w:pgMar w:left="12240"/>', '<w:pgMar w:bottom="15840"/>', '<w:pgMar/><w:pgMar/>'
  ]) it(`rejects invalid page margins atomically (${route}, ${margins})`, async () => {
    const result = await convert(document(p("Preserve me"), margins), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("margin") || result.stderr.includes("body area"), result.stderr);
  });
}
