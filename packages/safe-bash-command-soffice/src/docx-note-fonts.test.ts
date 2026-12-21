import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
for (const mode of ["sync", "command"] as const) for (const kind of ["footnote", "endnote"] as const) {
  for (const inherited of [false, true]) it(`preserves mixed ${kind} families and defaults (${mode}, inherited=${inherited})`, async () => {
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="7"/></w:r><w:r><w:${kind}Reference w:id="2"/></w:r>${run("After")}</w:p></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${face("Times New Roman")}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="NoteBase"><w:name w:val="NoteBase"/><w:rPr>${face("Arial")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="NoteText"><w:name w:val="NoteText"/><w:basedOn w:val="NoteBase"/></w:style><w:style w:type="character" w:styleId="Mono"><w:name w:val="Mono"/><w:rPr>${face("Courier New")}</w:rPr></w:style></w:styles>`),
      [`word/${kind}s.xml`]: encode(`<w:${kind}s ${ns}><w:${kind} w:id="2"><w:p><w:r><w:${kind}Ref/></w:r>${run("Default")}</w:p></w:${kind}><w:${kind} w:id="7"><w:p>${inherited ? '<w:pPr><w:pStyle w:val="NoteText"/></w:pPr>' : ''}<w:r><w:${kind}Ref/></w:r>${run("Sans", inherited ? "" : face("Arial"))}${run("Mono", inherited ? '<w:rStyle w:val="Mono"/>' : face("Courier New"))}${run("Reset", inherited ? "" : face("Arial"))}</w:p></w:${kind}></w:${kind}s>`)
    });
    const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let diagnostic = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(mode === "sync" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").startsWith(kind === "footnote" ? "Body12After" : "BodyiiiAfter"));
    const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.ok(text.indexOf("SansMonoReset") < text.indexOf("Default"), text);
    const mono = text.indexOf("Mono"), reset = text.indexOf("Reset");
    for (let index = mono; index < reset; index++)
      assert.ok(Math.abs(glyphs[index + 1]!.matrix[4] - glyphs[index]!.matrix[4] - glyphs[index]!.fontSize * 0.6) < 0.002, "Courier advances must determine the next run position");
    for (const [word, family] of [["Sans", "LiberationSans"], ["Mono", "LiberationMono"], ["Reset", "LiberationSans"], ["Default", "LiberationSerif"]]) {
      const start = text.indexOf(word!);
      assert.ok(start >= 0, text);
      assert.ok(glyphs.slice(start, start + word!.length).every(g => g.fontName === family), `${word}: ${glyphs.slice(start, start + word!.length).map(g => g.fontName)}`);
    }
  });
}
