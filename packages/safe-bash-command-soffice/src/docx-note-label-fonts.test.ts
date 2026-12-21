import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;

for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  test(`DOCX ${kind} label uses its own resolved run family (${route})`, async () => {
    // Inherited Courier selects Mono; Courier on the following body run
    // leaves the default Carlito label unchanged.
    const notes = [
      {id: 7, text: "Inherited", paragraph: true, label: "", body: "", expected: "LiberationMono"},
      {id: 2, text: "BodyOnly", paragraph: false, label: "", body: font("Courier New"), expected: "Carlito-Regular"},
      {id: 9, text: "Override", paragraph: true, label: font("Times New Roman"), body: "", expected: "LiberationSerif"},
      {id: 4, text: "Character", paragraph: true, label: '<w:rStyle w:val="Serif"/>', body: "", expected: "LiberationSerif"}
    ];
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r>${notes.map(note => `<w:r><w:${kind}Reference w:id="${note.id}"/></w:r>`).join("")}</w:p></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
      "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="NoteBase"><w:name w:val="NoteBase"/><w:rPr>${font("Courier New")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="NoteFont"><w:name w:val="NoteFont"/><w:basedOn w:val="NoteBase"/></w:style><w:style w:type="character" w:styleId="Serif"><w:name w:val="Serif"/><w:rPr>${font("Times New Roman")}</w:rPr></w:style></w:styles>`),
      [`word/${kind}s.xml`]: encode(`<w:${kind}s ${ns}>${[...notes].reverse().map(note => `<w:${kind} w:id="${note.id}"><w:p>${note.paragraph ? '<w:pPr><w:pStyle w:val="NoteFont"/></w:pPr>' : ""}<w:r><w:rPr>${note.label}</w:rPr><w:${kind}Ref/></w:r><w:r><w:rPr>${note.body}</w:rPr><w:t>${note.text}</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`)
    });
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const glyphs = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs).flat();
    const text = glyphs.map(glyph => glyph.unicode).join("");
    const markers = kind === "footnote" ? ["1", "2", "3", "4"] : ["i", "ii", "iii", "iv"];
    assert.equal(text, "Body" + markers.join("") + notes.map((note, index) => `${markers[index]}${note.text}`).join(""));
    for (const [index, note] of notes.entries()) {
      const marker = markers[index]!, start = text.indexOf(`${marker}${note.text}`);
      assert.deepEqual(glyphs.slice(start, start + marker.length).map(glyph => glyph.fontName), Array(marker.length).fill(note.expected), note.text);
      const body = glyphs.slice(start + marker.length, start + marker.length + note.text.length);
      assert.ok(body.every(glyph => glyph.fontName === "LiberationMono"), note.text);
    }
  });
}
