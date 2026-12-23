import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-fitting-wrap-space/wasm-metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper b72a3d5.
// Decode PDF glyphs: blank glyphs are invisible but must remain in the text.
for (const route of ["sync", "async", "file", "command"])
for (const sample of reference)
it(`preserves fitting wrap text: ${sample.name} (${route})`, async () => {
  const page = (await convert(sample.name, route))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
  const visible = page.glyphs.filter(g => g.unicode.trim());
  const expected = sample.glyphs.filter(g => g[0] !== " ");
  assert.equal(visible.length, expected.length);
  visible.forEach((glyph, index) => {
    const target = expected[index]!;
    const position = target.at(-1) as number[];
    // Existing center/right origin rounding is independent of wrap-space text.
    const tolerance = sample.name.includes("align-center") || sample.name.includes("align-right") ? 0.31 : 0.001;
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < tolerance);
    assert.ok(Math.abs(glyph.baselineY - (792 - position[1]!)) < 0.001);
    assert.equal(glyph.fontSize, 12);
  });
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps wrap-space output atomic on ${failure}`, async () => {
  await convert("body-wrap-spaces-three-w385", "command", failure);
});

async function convert(name: string | Uint8Array, route: string, failure?: "cancellation" | "output limit", tagged = false) {
  const input = typeof name === "string" ? new Uint8Array(await readFile(new URL(`./fixtures/docx-fitting-wrap-space/${name}.docx`, import.meta.url))) : name;
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const controller = new AbortController(), args = ["--headless", "--convert-to", tagged ? 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":true}}' : "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) { assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return; }
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "command"])
for (const [scale, tracking] of [[100, 0], [150, -20], [100, 40]])
for (const width of [227, 385])
it(`preserves split gap styles at width ${width}, scale ${scale}, tracking ${tracking} (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const run = (text: string, color: string) => `<w:hyperlink r:id="${color}"><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:color w:val="${color}"/><w:w w:val="${scale}"/><w:spacing w:val="${tracking}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:hyperlink>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr><w:ind w:right="${8640 - width!}"/><w:spacing w:line="360" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>A</w:t></w:r>${run(" ", "FF0000")}${run(" ", "0000FF")}<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1800" w:bottom="1800" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`), "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["FF0000", "0000FF"].map(color => `<Relationship Id="${color}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/${color}" TargetMode="External"/>`).join("")}</Relationships>`)});
  const page = (await convert(input, route, undefined, true))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), width === 385 || scale === 100 ? "A  A" : "A A");
  if (width === 385) {
    const spaces = page.glyphs.filter(g => g.unicode === " ");
    assert.deepEqual(spaces.map(g => g.color), [{r: 1, g: 0, b: 0}, {r: 0, g: 0, b: 1}]);
    assert.ok(spaces.every(g => g.mcid !== undefined), "spaces remain in the paragraph tag");
    assert.equal(page.annotations.length, 2);
    spaces.forEach((glyph, index) => {
      const link = page.annotations[index]!;
      assert.equal(link.uri, `https://example.org/${index ? "0000FF" : "FF0000"}`);
      // Selection bounds use physical layout metrics, independently of PDF
      // glyph rounding. The link must still contain its owned blank's origin.
      assert.ok(link.rect[0] <= glyph.matrix[4] && link.rect[2] > glyph.matrix[4]);
      assert.ok(link.rect[2] > link.rect[0]);
    });
    assert.ok(spaces[1]!.matrix[4] > spaces[0]!.matrix[4]);
    assert.ok(Math.abs(spaces[0]!.matrix[0] - scale! / 100) < 0.001);
  }
});
