import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function fixture(kind: "header" | "footer", font: string, width: number, physical: boolean, reset = "Reset", explicitReset = true) {
  const paragraph = (text: string, right?: number) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>${right === undefined ? "" : `<w:ind w:right="${right * 20}"/>`}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:color w:val="3466A3"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const target = paragraph("Keep Alpha Beta", physical ? 0 : 504 - width);
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="${(physical ? width + 108 : 612) * 20}" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1800" w:bottom="1800" w:header="360" w:footer="360"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="story" Type="${r}/${kind}" Target="${kind}.xml"/></Relationships>`,
    [`word/${kind}.xml`]: `<w:${tag} xmlns:w="${w}">${target}${paragraph(reset, explicitReset ? 0 : undefined)}${target}</w:${tag}>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, mode: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem();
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
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => g.color.b === 0).map(g => g.unicode).join(""), "Body");
    const story = glyphs.filter(g => g.color.b > g.color.r);
    return [...new Set(story.map(g => g.baselineY))].map(y => story.filter(g => g.baselineY === y).map(g => g.unicode).join("").trimEnd());
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM line membership for
// story-controls-isolated-{header,footer}-{Courier-New,Arial,Times-New-Roman}-narrow-space-{indent,physical}.
// Reference wrapper: b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Both 504pt content minus the right indent and the narrow physical page produce these lines.
const reference = ["Keep Alpha", "Beta", "Reset", "Keep Alpha", "Beta"];
for (const mode of ["command", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const [font, width] of [["Courier New", 85], ["Arial", 65], ["Times New Roman", 60]] as const)
for (const physical of [false, true])
it(`matches recorded ${kind} ${font} wrapping with ${physical ? "physical width" : "right indent"} (${mode})`, async () => {
  assert.deepEqual(await convert(fixture(kind, font, width, physical), mode), reference);
});

for (const kind of ["header", "footer"] as const)
for (const explicit of [false, true])
it(`clears ${kind} right indent with ${explicit ? "explicit zero" : "omitted indent"}`, async () => {
  assert.deepEqual(await convert(fixture(kind, "Courier New", 85, false, "Reset Alpha Beta", explicit), "command"), [
    "Keep Alpha", "Beta", "Reset Alpha Beta", "Keep Alpha", "Beta"
  ]);
});
