import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const modes = ["sync", "async", "soffice", "file"] as const;
async function convert(input: Uint8Array, mode: typeof modes[number]) {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  const original = input.slice();
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}})
    : await createSofficeCommand().execute({
      command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  const command = mode === "soffice" || mode === "file";
  assert.deepEqual(command ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), command ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
  const pdf = PdfDocument.load(command ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  await fs.destroy();
  return pdf;
}

const paragraph = (text: string, level = 0, properties = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
for (const mode of modes) for (const [name, levelIndent, override, first, continuation] of [
  ["level left", 'w:left="720" w:hanging="360"', "", 108, 126],
  ["larger left", 'w:left="1440" w:hanging="360"', "", 144, 162],
  ["larger hanging", 'w:left="1440" w:hanging="720"', "", 126, 162],
  ["first line", 'w:start="1440" w:firstLine="360"', "", 180, 162],
  ["paragraph override", 'w:left="1440" w:hanging="360"', 'w:left="2160" w:hanging="360"', 180, 198],
  ["partial left", 'w:left="1440" w:hanging="360"', 'w:left="720"', 108, 126],
  ["zero left", 'w:left="1440" w:hanging="360"', 'w:left="0"', 72, 90],
  ["zero hanging", 'w:left="1440" w:hanging="360"', 'w:hanging="0"', 162, 162],
  ["zero first line", 'w:left="1440" w:hanging="360"', 'w:firstLine="0"', 162, 162],
  ["first overrides hanging", 'w:left="1440" w:hanging="360"', 'w:firstLine="360"', 180, 162],
] as const) if (mode === "sync" || mode === "soffice" || name === "level left")
it(`inherits list indentation: ${name} (${mode})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Word ".repeat(30), 0, override ? `<w:ind ${override}/>` : "")}${paragraph("Independent", 1)}${paragraph("Continued")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/numbering.xml": new TextEncoder().encode(`<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/><w:pPr><w:ind ${levelIndent}/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/><w:suff w:val="space"/><w:pPr><w:ind w:left="2160" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
  const pdf = await convert(input, mode);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs[0]!.matrix[4], first + 0.1);
  const words = glyphs.filter(g => g.unicode === "W");
  const lines = [...new Set(words.map(g => g.baselineY))];
  assert.ok(lines.length > 1, "list wraps");
  for (const y of lines.slice(1)) assert.equal(words.find(g => g.baselineY === y)!.matrix[4], continuation + 0.1);
  const independent = glyphs.find(g => g.unicode === "I")!;
  assert.equal(glyphs.find(g => g.baselineY === independent.baselineY)!.matrix[4], 180.1);
  const text = pdf.extractText();
  assert.ok(text.includes("1.1. Independent"), text);
  assert.ok(text.includes("2. Continued"), text);
  assert.equal(words.length, 30);
});

for (const mode of ["sync", "soffice"] as const) it(`resolves style, level override and default indentation (${mode})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Styled", 0, "", "Child")}${paragraph("Reset", 0, '<w:ind w:firstLine="0"/>', "Child")}${paragraph("Level")}<w:p><w:pPr><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>Plain</w:t></w:r></w:p><w:sectPr><w:pgMar w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:ind w:left="360" w:firstLine="720"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:ind w:left="2160" w:hanging="720"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:ind w:firstLine="360"/></w:pPr></w:style></w:styles>'),
    "word/numbering.xml": new TextEncoder().encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:lvlOverride></w:num></w:numbering>')
  });
  const pdf = await convert(input, mode);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  for (const [initial, x] of [["S", 144], ["R", 162], ["L", 144], ["P", 144]] as const) {
    const text = glyphs.find(g => g.unicode === initial)!;
    assert.equal(glyphs.find(g => g.baselineY === text.baselineY)!.matrix[4], x + 0.1);
  }
});

for (const mode of ["sync", "soffice"] as const) it(`distinguishes direct and style numbering indentation (${mode})`, async () => {
  const cases = [
    {direct: true, override: "", first: 144, continuation: 162},
    {direct: false, override: "", first: 216, continuation: 198},
    {direct: true, override: 'w:left="720"', first: 108, continuation: 126},
    {direct: false, override: 'w:left="720"', first: 144, continuation: 126},
    {direct: true, override: 'w:left="0"', first: 72, continuation: 90},
    {direct: false, override: 'w:left="0"', first: 108, continuation: 90},
    {direct: true, override: 'w:hanging="0"', first: 162, continuation: 162},
    {direct: false, override: 'w:hanging="0"', first: 198, continuation: 198},
    {direct: true, override: 'w:firstLine="0"', first: 162, continuation: 162},
    {direct: false, override: 'w:firstLine="0"', first: 198, continuation: 198},
    {direct: true, override: 'w:firstLine="360"', first: 180, continuation: 162},
    {direct: false, override: 'w:hanging="360"', first: 180, continuation: 198}
  ];
  const text = "Word ".repeat(20).trim();
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${cases.map(({direct, override}) => `<w:p><w:pPr><w:pStyle w:val="Child"/>${direct ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '<w:numPr><w:ilvl w:val="0"/></w:numPr>'}${override ? `<w:ind ${override}/>` : ""}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="31680"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:ind w:left="2160" w:hanging="720"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:ind w:firstLine="360"/></w:pPr></w:style></w:styles>'),
    "word/numbering.xml": new TextEncoder().encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="space"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
  });
  const pdf = await convert(input, mode);
  assert.equal(pdf.getPageCount(), 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const words = glyphs.filter(g => g.unicode === "W");
  assert.equal(words.length, cases.length * 20);
  for (const [index, {direct, override, first, continuation}] of cases.entries()) {
    const lines = [...new Set(words.slice(index * 20, (index + 1) * 20).map(g => g.baselineY))];
    const label = `${direct ? "direct" : "style"} numbering ${override}`;
    assert.ok(lines.length > 1, label);
    assert.equal(glyphs.find(g => g.baselineY === lines[0])!.matrix[4], first + 0.1, label);
    for (const y of lines.slice(1)) assert.equal(words.find(g => g.baselineY === y)!.matrix[4], continuation + 0.1, label);
    const firstLine = glyphs.filter(g => g.baselineY === lines[0]).map(g => g.unicode).join("");
    assert.ok(firstLine.startsWith(`${index + 1}. Word`), firstLine);
  }
});

for (const mode of ["sync", "soffice"] as const) it(`clears numbered style indentation when numbering is disabled (${mode})`, async () => {
  const cases = [
    {style: "Child", override: "", first: 90, continuation: 90},
    {style: "Child", override: 'w:left="720"', first: 126, continuation: 126},
    {style: "Child", override: 'w:firstLine="360"', first: 108, continuation: 90},
    {style: "Child", override: 'w:left="0" w:hanging="0"', first: 90, continuation: 90},
    {style: "Base", override: "", first: 162, continuation: 198}
  ];
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${cases.map(({style, override}) => `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:numPr><w:numId w:val="0"/></w:numPr>${override ? `<w:ind ${override}/>` : ""}</w:pPr><w:r><w:t>${"Word ".repeat(20).trim()}</w:t></w:r></w:p>`).join("")}<w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:ind w:left="2160" w:hanging="720"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:ind w:firstLine="360"/></w:pPr></w:style></w:styles>'),
    "word/numbering.xml": new TextEncoder().encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
  });
  const pdf = await convert(input, mode);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.extractText().split("Word").length - 1, 100);
  assert.ok(glyphs.every(g => g.unicode === "W" || g.unicode === "o" || g.unicode === "r" || g.unicode === "d" || g.unicode === " "));
  const words = glyphs.filter(g => g.unicode === "W");
  for (const [index, {first, continuation}] of cases.entries()) {
    const lines = [...new Set(words.slice(index * 20, (index + 1) * 20).map(g => g.baselineY))];
    assert.ok(lines.length > 1);
    assert.equal(words.find(g => g.baselineY === lines[0])!.matrix[4], first + 0.1);
    for (const y of lines.slice(1)) assert.equal(words.find(g => g.baselineY === y)!.matrix[4], continuation + 0.1);
  }
});
