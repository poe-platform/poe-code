import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { docxMathBox } from "./docx-math.js";

const samples = [
  // Recorded LibreOffice WASM PDF origins, relative to the first digit.
  {text: "111", origins: [0, 5.5558, 11.3276], width: 17.109375},
  {text: "123", origins: [0, 5.9998, 11.9995], width: 18},
  {text: "222", origins: [0, 5.9998, 11.9995], width: 18},
  // Decimal controls recorded from @matbee/libreoffice-converter 2.7.2 WASM.
  {text: "1.11", origins: [0, 5.9998, 8.9997, 14.7834], width: 20.5546875},
  {text: "11.1", origins: [0, 5.5558, 11.5556, 14.5554], width: 20.5546875},
  {text: "11.11", origins: [0, 5.5558, 11.5556, 14.5554, 20.3392], width: 26.109375},
  {text: "11,1", origins: [0, 5.5558, 11.5556, 14.5554], width: 20.5546875},
  {text: "0.001", origins: [0, 5.9998, 8.9997, 14.9994, 20.9992], width: 27},
  {text: "12345", origins: [0, 5.9998, 11.9995, 17.9993, 23.9991], width: 30},
  // Longer token exercises each pair, rather than a special case for 111.
  {text: "11111", origins: [0, 5.5546875, 11.109375, 16.6640625, 22.44140625], width: 28.21875}
];

for (const sample of samples) it(`measures shaped numeral ${sample.text}`, () => {
  const box = docxMathBox({localName: "t", text: sample.text, children: [], attributes: []});
  assert.ok(Math.abs(box.width * 12 - sample.width) < 0.001);
});

for (const mode of ["command", "async", "sync"] as const)
for (const literal of [false, true])
for (const fraction of [false, true])
for (const sample of samples)
it(`positions ${sample.text} (${mode}, literal=${literal}, fraction=${fraction})`, async () => {
  const run = `<m:r>${literal ? '<m:rPr><m:lit/></m:rPr>' : ''}<m:t>${sample.text}</m:t></m:r>`;
  const expression = fraction ? `<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${run}</m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>` : run;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<m:oMath>${expression}<m:r><m:t>+3</m:t></m:r></m:oMath></w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    assert.equal(pdf.extractText("raw").trim(), `${sample.text}${fraction ? "/2" : ""}+3`);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, start = glyphs[0]!.matrix[4];
    for (const [index, origin] of sample.origins.entries())
      assert.ok(Math.abs(glyphs[index]!.matrix[4] - start - origin) < 0.02, `digit ${index}: ${glyphs[index]!.matrix[4] - start}, expected ${origin}`);
    assert.ok(glyphs.slice(0, sample.text.length).every(glyph => glyph.baselineY === glyphs[0]!.baselineY), "numeric token keeps its baseline");
    if (!fraction) assert.ok(Math.abs(glyphs[sample.text.length]!.matrix[4] - start - sample.width - 0.65) < 0.002, "operator follows shaped expression width");
    else assert.ok(glyphs[sample.text.length]!.matrix[4] > start + sample.width, "fraction slash clears numerator");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
