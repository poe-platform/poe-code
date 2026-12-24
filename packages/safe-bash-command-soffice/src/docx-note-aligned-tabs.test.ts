import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0).
// Positions are label/After starts for short/long prefixes, in points.
const positions = {
  left: [[90.1, 162.1], [90.1, 234.1]],
  center: [[257.45, 329.45], [221.45, 365.45]],
  right: [[424.8, 496.8], [352.8, 496.8]]
} as const;
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

for (const mode of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const alignment of ["left", "center", "right"] as const)
for (const long of [false, true])
for (const inherited of [false, true])
it(`preserves ${alignment} ${kind} tab advances (${mode}, long=${long}, inherited=${inherited})`, async () => {
  const prefix = long ? "Before a longer phrase" : "Before";
  const jc = `<w:jc w:val="${alignment}"/>`;
  const properties = inherited ? '<w:pStyle w:val="Child"/>' : jc;
  const reset = inherited ? '<w:pPr><w:pStyle w:val="Child"/><w:jc w:val="left"/></w:pPr>' : "";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r><w:r><w:t>after.</w:t></w:r></w:p><w:p><w:r><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${properties}</w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:t xml:space="preserve">${prefix}</w:t><w:tab/><w:t>After</w:t></w:r></w:p><w:p>${reset}<w:r><w:t>Second paragraph</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:basedOn w:val="Normal"/><w:pPr>${jc}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`,
    "word/settings.xml": `<w:settings ${ns}><w:defaultTabStop w:val="720"/></w:settings>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    const marker = kind === "footnote" ? "1" : "i";
    assert.equal(text, `Before ${marker}after.Second body paragraph.${marker}${prefix}AfterSecond paragraph`);
    const note = text.lastIndexOf(`${marker}${prefix}`), after = text.lastIndexOf("After"), second = text.lastIndexOf("Second paragraph");
    const [labelX, afterX] = positions[alignment][long ? 1 : 0];
    const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) < 0.16, `${label}: ${actual} vs ${expected}`);
    close(glyphs[note]!.matrix[4], labelX, "note number");
    close(glyphs[note + 1]!.matrix[4], labelX + (kind === "footnote" ? 6.65 : 2.65), "Before");
    close(glyphs[after]!.matrix[4], afterX, "After");
    close(glyphs[second]!.matrix[4], 90.1, "following left-aligned paragraph");
    const baseline = kind === "footnote" ? 691.6 : 136.7;
    for (const glyph of glyphs.slice(note, second)) close(792 - glyph.baselineY, baseline, "note baseline");
    for (const glyph of glyphs.slice(second)) close(792 - glyph.baselineY, baseline + 25.85, "following baseline");
  } finally { await fs.destroy(); }
});
