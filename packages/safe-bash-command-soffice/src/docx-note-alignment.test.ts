import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "command"] as const)
for (const kind of ["footnote", "endnote"])
for (const alignment of ["left", "center", "right"])
for (const inherited of [false, true])
it(`${mode} ${kind} retains ${inherited ? "inherited" : "direct"} ${alignment} alignment per paragraph and wrapped line`, async () => {
  const p = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r>${text}</w:r></w:p>`;
  const jc = `<w:jc w:val="${alignment}"/>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p(`<w:t>Body</w:t><w:${kind}Reference w:id="1"/>`)}<w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1">${p(`<w:${kind}Ref/><w:t>Aligned note with enough words to wrap onto several lines.</w:t>`, inherited ? '<w:pStyle w:val="Child"/>' : jc)}${p('<w:t>Following.</w:t>')}${p('<w:t>Reset.</w:t>', '<w:pStyle w:val="Child"/><w:jc w:val="left"/>')}</w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr>${jc}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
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
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const start = text.indexOf("Aligned"), end = text.indexOf("Following.");
    assert.ok(start > 0 && end > start, text);
    assert.equal(glyphs[start - 1]!.unicode, kind === "footnote" ? "1" : "i");
    const note = glyphs.slice(start - 1, end);
    const baselines = [...new Set(note.map(g => g.baselineY))];
    assert.ok(baselines.length > 1, "wrapped control");
    for (const y of baselines) {
      // Wrapped blanks paint after the aligned content, outside its width.
      const line = note.filter(g => g.baselineY === y && g.unicode.trim());
      const left = line[0]!.matrix[4], last = line.at(-1)!;
      const right = last.matrix[4] + last.advanceWidth;
      const actual = alignment === "center" ? (left + right) / 2 : alignment === "right" ? right : left;
      const expected = alignment === "center" ? 150 : alignment === "right" ? 228 : 72;
      assert.ok(Math.abs(actual - expected) < 0.2, `${actual} vs ${expected}`);
    }
    for (const label of ["Following.", "Reset."]) assert.ok(Math.abs(glyphs[text.indexOf(label)]!.matrix[4] - 72) < 0.1, label);
  } finally { await fs.destroy(); }
});
