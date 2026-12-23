import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const indents = {
  hanging: 'w:left="720" w:hanging="720"',
  zero: 'w:left="0" w:firstLine="0"'
};
function fixture(kind: "header" | "footer", font: string, indent: string, explicitReset = true) {
  const paragraph = (text: string, attributes: string, family = font, color = "3466A3") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>${attributes ? `<w:ind ${attributes}/>` : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:color w:val="${color}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const target = paragraph("Alpha beta gamma delta epsilon zeta eta theta.", indent);
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${paragraph("Body before", indents.zero, "Courier New", "000000")}${paragraph("Body after", indents.zero, "Courier New", "000000")}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="3600" w:bottom="3600" w:header="360" w:footer="360"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="story" Type="${r}/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}">${target}${paragraph("Reset", explicitReset ? indents.zero : "")}${target}</w:${tag}>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync" = "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: story-indent-geometry PDFs.
// Coordinates are in points from the page's top left. Hanging is authored
// without firstLine; the separate precedence check supplies both attributes.
const references = [
  {font: "Courier New", top: 28, bottom: 770.4, pitch: 13.6,
    lines: ["Alpha beta gamma delta", "epsilon zeta eta", "theta."]},
  {font: "Arial", top: 29.25, bottom: 771.45, pitch: 13.8,
    lines: ["Alpha beta gamma delta epsilon", "zeta eta theta."]},
  {font: "Times New Roman", top: 29.2, bottom: 771.4, pitch: 13.8,
    lines: ["Alpha beta gamma delta epsilon zeta", "eta theta."]}
];
for (const kind of ["header", "footer"] as const)
for (const sample of references)
it(`matches recorded ${kind} ${sample.font} hanging line origins, wrapping and resets`, async () => {
  const glyphs = await convert(fixture(kind, sample.font, indents.hanging));
  const story = glyphs.filter(g => g.color.b > g.color.r);
  const rows = [...new Set(story.map(g => g.baselineY))].map(y => story.filter(g => g.baselineY === y));
  const expected = [...sample.lines, "Reset", ...sample.lines];
  assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("").trimEnd()), expected);
  for (const [index, row] of rows.entries()) {
    const first = index === 0 || index === sample.lines.length + 1;
    const reset = index === sample.lines.length;
    const x = first || reset ? 54.1 : 90.1;
    const y = kind === "header" ? sample.top + index * sample.pitch : sample.bottom - (rows.length - index - 1) * sample.pitch;
    assert.ok(Math.abs(row[0]!.matrix[4] - x) < 0.001, `line ${index} x`);
    assert.ok(Math.abs(792 - row[0]!.baselineY - y) < 0.001, `line ${index} y`);
  }
  const body = glyphs.filter(g => g.color.b === 0);
  assert.equal(body.map(g => g.unicode).join(""), "Body beforeBody after");
  for (const [index, text] of ["Body before", "Body after"].entries()) {
    const row = body.filter(g => Math.abs(792 - g.baselineY - (190 + index * 13.6)) < 0.001);
    assert.equal(row.map(g => g.unicode).join(""), text);
    assert.ok(Math.abs(row[0]!.matrix[4] - 54.1) < 0.001);
  }
});

for (const kind of ["header", "footer"] as const)
it(`keeps ${kind} hanging precedence, omitted reset and synchronous rendering equivalent`, async () => {
  const input = fixture(kind, "Courier New", indents.hanging);
  const control = await convert(input);
  assert.deepEqual(await convert(fixture(kind, "Courier New", `${indents.hanging} w:firstLine="1440"`)), control);
  assert.deepEqual(await convert(fixture(kind, "Courier New", indents.hanging, false)), control);
  // The synchronous PDF paints the body before the story and subsets fonts.
  // Compare displayed glyphs and geometry independently of content-stream order.
  const geometry = (glyphs: typeof control) => [...glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4])
    .map(g => [g.unicode, g.matrix[4].toFixed(3), g.baselineY.toFixed(3), g.advanceWidth.toFixed(3), g.fontSize]);
  assert.deepEqual(geometry(await convert(input, "sync")), geometry(control));
});
