import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

// Column-flow controls retain their measured 5pt paragraph gap explicitly.
const p = (text: string) => `<w:p><w:pPr><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const section = (cols: string) => `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1440" w:top="1440" w:bottom="1440"/>${cols}</w:sectPr>`;
const columns = '<w:cols w:num="2" w:equalWidth="1" w:space="720"/>';
const document = (body: string, cols = columns) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${section(cols)}</w:body></w:document>`)});
const routes = ["sync", "bytes"] as const;
async function convert(input: Uint8Array, route: typeof routes[number] | "file" | "soffice" | "libreoffice") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = await (route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? runSofficeCli(args, files) : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io}) :
    (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io}));
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  if (result.exitCode) assert.deepEqual(output, previous, "failure preserves existing destination");
  return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
}

for (const route of ["file", "soffice", "libreoffice"] as const) {
  it(`preserves DOCX columns through the ${route} wrapper`, async () => {
    const body = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr>' + ["First", "Second", "Third", "Fourth"].map(text => `<w:t>${text}</w:t>`).join('<w:br w:type="column"/>') + '</w:r></w:p>';
    const input = document(body);
    const actual = await convert(input, route), expected = await convert(input, "bytes");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const pdf = PdfDocument.load(actual.output), reference = PdfDocument.load(expected.output);
    assert.equal(pdf.pageCount, 2);
    assert.equal(reference.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), reference.getPage(page).evaluateDisplayList());
    }
  });
  it(`rejects unsupported DOCX columns atomically through the ${route} wrapper`, async () => {
    const result = await convert(document(p("Body"), '<w:cols w:num="0"/>'), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.toLowerCase().includes("column"), result.stderr);
  });
}

for (const route of routes) {
  // The reproduction retains its marker and layout; row labels were shortened to C0–C44.
  it(`renders the three-column reproduction once in reading order (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/three-columns.docx", import.meta.url)));
    const result = await convert(input, route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Three-column marker" + Array.from({length: 45}, (_, i) => `C${i}`).join(""));
    for (const glyph of glyphs) {
      const column = Math.floor((glyph.bbox[0] - 90) / 156);
      assert.ok(column >= 0 && column < 3);
      assert.ok(glyph.bbox[2] <= 90 + column * 156 + 120);
    }
  });
  for (const gap of [0, 720, 1200]) it(`flows across three equal columns and pages with gap ${gap} (${route})`, async () => {
    const paragraphs = Array.from({length: 110}, (_, i) => `Row ${i}`);
    const result = await convert(document(paragraphs.map(p).join(""), `<w:cols w:num="3" w:space="${gap}"/>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), width = (486 - 2 * gap / 20) / 3;
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const expected = paragraphs.slice(page * 108, (page + 1) * 108);
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.join(""));
      let offset = 0;
      for (const [index, text] of expected.entries()) {
        const run = glyphs.slice(offset, offset + text.length); offset += text.length;
        const left = 54 + Math.floor(index / 36) * (width + gap / 20);
        assert.ok(Math.abs(run[0]!.matrix[4] - (left + 0.1)) < 0.01);
        assert.ok(run.every(g => Math.abs(g.baselineY - (709.7 - index % 36 * 17.65)) < 0.002));
        assert.ok(run.every(g => g.bbox[2] <= left + width));
      }
    }
  });
  for (const count of [1, 2, 3]) it(`honors explicit breaks across ${count} columns (${route})`, async () => {
    const body = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr>' + ["First", "Second", "Third", "Fourth"].map(text => `<w:t>${text}</w:t>`).join('<w:br w:type="column"/>') + '</w:r></w:p>';
    const result = await convert(document(body, `<w:cols w:num="${count}" w:space="720"/>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), width = (486 - (count - 1) * 36) / count;
    assert.equal(pdf.pageCount, Math.ceil(4 / count));
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const labels = ["First", "Second", "Third", "Fourth"].slice(page * count, (page + 1) * count);
      assert.equal(glyphs.map(g => g.unicode).join(""), labels.join(""));
      let offset = 0;
      for (const [column, label] of labels.entries()) {
        assert.equal(glyphs[offset]!.matrix[4], 54 + column * (width + 36) + 0.1);
        assert.equal(glyphs[offset]!.baselineY, 709.7);
        offset += label.length;
      }
    }
  });
  // Synthetic Pandoc paragraphs; the two-column copy was edited with `docx sections set --columns 2`.
  // BodyText inherits 12pt, 276/240 auto line spacing and 160 twips after each paragraph.
  // Theme Aptos uses the reference Noto Serif fallback: 16.35pt (twip-rounded)
  // at 115% adds 49 whole twips; + 8pt after = 26.8pt per paragraph, or 25 per column.
  // Its 12.85pt ascent + leading sets the baseline below the 54pt top margin.
  for (const variant of ["one", "two"]) it(`preserves native ${variant}-column geometry (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/columns-${variant}.docx`, import.meta.url)));
    const result = await convert(input, route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), perPage = variant === "one" ? 25 : 50;
    assert.equal(pdf.pageCount, Math.ceil(80 / perPage));
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const paragraphs = Array.from({length: Math.min(perPage, 80 - page * perPage)}, (_, i) => `P${String(page * perPage + i + 1).padStart(3, "0")}`);
      assert.equal(glyphs.map(g => g.unicode).join(""), paragraphs.join(""));
      for (const [index, paragraph] of paragraphs.entries()) {
        const run = glyphs.slice(index * paragraph.length, (index + 1) * paragraph.length);
        const left = variant === "one" || index < 25 ? 72 : 324;
        assert.equal(run[0]!.matrix[4], left + 0.1);
        assert.ok(run.every(g => g.fontSize === 12));
        assert.ok(run.every(g => Math.abs(g.baselineY - (725.15 - index % 25 * 26.8)) < 0.002));
        assert.ok(run.every(g => g.bbox[0] >= left && g.bbox[2] <= left + (variant === "one" ? 468 : 216)));
      }
    }
  });
  for (const gap of [undefined, 0, 1200]) it(`honors landscape geometry and gap ${gap ?? "default"} (${route})`, async () => {
    const body = Array.from({length: 40}, (_, i) => p(`Row ${i + 1}`)).join("");
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}<w:sectPr><w:pgSz w:w="15840" w:h="12240"/><w:pgMar w:left="1800" w:right="1200" w:top="720" w:bottom="1440"/><w:cols w:num="2"${gap === undefined ? "" : ` w:space="${gap}"`}/></w:sectPr></w:body></w:document>`)});
    const result = await convert(input, route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1); assert.equal(page.width, 792); assert.equal(page.height, 612);
    const glyphs = page.evaluateDisplayList().glyphs, right = 90 + (642 + (gap === undefined ? 36 : gap / 20)) / 2;
    let offset = 0;
    for (let i = 0; i < 40; i++) {
      const run = glyphs.slice(offset, offset + `Row ${i + 1}`.length); offset += run.length;
      assert.equal(run[0]!.matrix[4], (i < 28 ? 90 : right) + 0.1);
      assert.ok(run.every(g => Math.abs(g.baselineY - (565.7 - i % 28 * 17.65)) < 0.002));
    }
  });
  it(`starts explicit page breaks in the first column of a new page (${route})`, async () => {
    const body = p("Before") + '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:br w:type="page"/><w:t>After</w:t></w:r></w:p>';
    const result = await convert(document(body), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (const [index, text] of ["Before", "After"].entries()) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), text);
      assert.equal(glyphs[0]!.matrix[4], 54.1); assert.equal(glyphs[0]!.baselineY, 709.7);
    }
  });
  for (const count of [3, 80]) it(`flows ${count} paragraphs through two columns (${route})`, async () => {
    const paragraphs = Array.from({length: count}, (_, i) => `Paragraph ${String(i + 1).padStart(3, "0")}.`);
    const result = await convert(document(paragraphs.map(p).join("")), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, Math.ceil(count / 72));
    let offset = 0;
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), paragraphs.slice(page * 72, (page + 1) * 72).join(""));
      let position = 0;
      for (let index = 0; index < 72 && offset < count; index++, offset++) {
        const run = glyphs.slice(position, position + paragraphs[offset]!.length); position += run.length;
        assert.equal(run[0]!.matrix[4], index < 36 ? 54.1 : 315.1);
        assert.ok(run.every(g => Math.abs(g.baselineY - (709.7 - index % 36 * 17.65)) < 0.002));
        assert.ok(run.every(g => g.bbox[0] >= (index < 36 ? 54 : 315) && g.bbox[2] <= (index < 36 ? 279 : 540)));
      }
    }
    assert.equal(offset, count);
  });
  it(`preserves the one-column control (${route})`, async () => {
    const paragraphs = Array.from({length: 80}, (_, i) => `Paragraph ${String(i + 1).padStart(3, "0")}.`);
    const result = await convert(document(paragraphs.map(p).join(""), '<w:cols w:space="720"/>'), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 3);
    for (let page = 0; page < 3; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), paragraphs.slice(page * 36, (page + 1) * 36).join(""));
      assert.equal(glyphs[0]!.matrix[4], 54.1);
      assert.equal(glyphs[0]!.baselineY, 709.7);
    }
  });
  it(`wraps wide text and unbroken words within column boundaries (${route})`, async () => {
    const text = `${"WWW wide words ".repeat(30)}${"W".repeat(100)}`;
    const result = await convert(document(p(text)), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    let painted = "";
    for (let page = 0; page < pdf.pageCount; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      painted += glyphs.map(g => g.unicode).join("");
      for (const g of glyphs) assert.ok(g.bbox[0] >= 54 && g.bbox[2] <= (g.bbox[0] < 315 ? 279 : 540), JSON.stringify(g.bbox));
    }
    assert.equal(painted.split(" ").join(""), text.split(" ").join(""));
  });
  for (const [name, body, cols] of [
    ["unequal widths", p("Body"), '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="2000"/><w:col w:w="4000"/></w:cols>'],
    ["zero columns", p("Body"), '<w:cols w:num="0"/>'],
    ["invalid separator", p("Body"), '<w:cols w:num="2" w:sep="invalid"/>'],
    ["invalid gap", p("Body"), '<w:cols w:num="2" w:space="99999"/>'],
    ["odd-page section", p("Body"), `${columns}<w:type w:val="oddPage"/>`],
    ["explicit column widths", p("Body"), '<w:cols w:num="2"><w:col w:w="4000"/><w:col w:w="4000"/></w:cols>'],
    ["negative gap", p("Body"), '<w:cols w:num="2" w:space="-20"/>'],
    ["duplicate columns", p("Body"), columns + columns],
    ["drawing", `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:drawing/></w:r></w:p>`, columns],
    ["paragraph bidi", '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>Body</w:t></w:r></w:p>', columns]
  ]) it(`rejects unsupported ${name} atomically (${route})`, async () => {
    const result = await convert(document(body!, cols!), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.toLowerCase().includes("column"), result.stderr);
  });
}
