import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "command"] as const)
for (const kind of ["footnote", "endnote"])
for (const inherited of [false, true])
for (const spaces of ["plain", "trailing", "leading", "separate"] as const)
for (const manualBreak of [false, true, "unexpanded"] as const)
it(`${mode} ${kind} justifies ${inherited ? "inherited" : "direct"} non-final ${manualBreak === "unexpanded" ? "unexpanded manual" : manualBreak ? "manual" : "wrapped"} lines with ${spaces} run spaces and resets to left`, async () => {
  const p = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r>${text}</w:r></w:p>`;
  const long = "Aligned note with enough words to wrap onto several lines.";
  const remaining = manualBreak ? "note" : long.slice("Aligned ".length);
  const formatted = `<w:t xml:space="preserve">Aligned${spaces === "trailing" ? "  " : ""}</w:t></w:r>${spaces === "separate" ? '<w:r><w:t xml:space="preserve">  </w:t></w:r>' : ""}<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${spaces === "leading" ? "  " : ""}${remaining}</w:t>${manualBreak ? '<w:br/><w:t>Final line.</w:t>' : ""}`;
  const content = spaces === "plain" ? (manualBreak ? '<w:t>Aligned note</w:t><w:br/><w:t>Final line.</w:t>' : `<w:t>${long}</w:t>`) : formatted;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p(`<w:t>Body</w:t><w:${kind}Reference w:id="1"/>`)}<w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1">${p(`<w:${kind}Ref/>${content}`, (inherited ? '<w:pStyle w:val="Child"/>' : '<w:jc w:val="both"/>') + '<w:ind w:left="120" w:right="240" w:firstLine="120"/>')}${p('<w:t>Following.</w:t>')}${p(`<w:t>Reset ${long}</w:t>`, '<w:pStyle w:val="Child"/><w:jc w:val="left"/>')}${p('<w:t>Short final.</w:t>', inherited ? '<w:pStyle w:val="Child"/>' : '<w:jc w:val="both"/>')}</w:${kind}></w:${kind}s>`,
    "word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat>${manualBreak === "unexpanded" ? "<w:doNotExpandShiftReturn/>" : ""}</w:compat></w:settings>`,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="both"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>'
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const start = text.indexOf("Aligned"), end = text.indexOf("Following.");
    assert.ok(start > 0 && end > start, text);
    assert.equal(glyphs[start - 1]!.unicode, kind === "footnote" ? "1" : "i");
    const note = glyphs.slice(start - 1, end);
    if (spaces !== "plain") {
      assert.ok(text.slice(start, end).startsWith("Aligned  note"), "retains repeated spaces across formatting runs");
      const regular = glyphs[start]!, bold = glyphs[text.indexOf("note", start)]!;
      assert.notEqual(bold.fontName, regular.fontName, "retains mixed run formatting");
    }
    const baselines = [...new Set(note.map(g => g.baselineY))];
    assert.ok(baselines.length > 1, "non-final control line");
    for (const [index, y] of baselines.entries()) {
      const line = note.filter(g => g.baselineY === y && g.unicode.trim());
      const last = line.at(-1)!;
      const right = last.matrix[4] + last.advanceWidth;
      assert.ok(Math.abs(line[0]!.matrix[4] - (index === 0 ? 84 : 78)) < 0.1, "retains first-line/left indentation");
      // Whole-twip spacing and integer PDF adjustments slightly shorten the ink edge.
      if (index < baselines.length - 1 && manualBreak !== "unexpanded") assert.ok(Math.abs(right - 216) < 0.3, `non-final right edge ${right} vs 216`);
      else assert.ok(right < 210, `final line must stay short: ${right}`);
    }
    for (const label of ["Following.", "Reset", "Short final."]) assert.ok(Math.abs(glyphs[text.indexOf(label)]!.matrix[4] - 72) < 0.1, label);
    const reset = glyphs.slice(text.indexOf("Reset"), text.indexOf("Short final."));
    assert.ok(new Set(reset.map(g => g.baselineY)).size > 1, "reset wraps");
    for (let i = 1; i < reset.length; i++) {
      const previous = reset[i - 1]!, next = reset[i]!;
      if (next.baselineY === previous.baselineY)
        assert.ok(Math.abs(next.matrix[4] - previous.matrix[4] - previous.advanceWidth) < 0.02, "reset has natural spacing");
    }
    const short = glyphs.slice(text.indexOf("Short final."));
    assert.ok(short.at(-1)!.matrix[4] < 140, "short justified paragraph stays unstretched");
    if (kind === "footnote") assert.ok(short[0]!.baselineY < 90 && short[0]!.baselineY > 70, "footnote stays bottom anchored");
  } finally { await fs.destroy(); }
});
