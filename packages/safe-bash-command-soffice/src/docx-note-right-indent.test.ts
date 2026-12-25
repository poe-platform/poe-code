import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const words = "Note text with enough words to wrap across several lines. ".repeat(2).trim();
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const style = (id: string, properties: string, base = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
function fixture(kind: "footnote" | "endnote", properties: string, styles = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="8640" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${properties}</w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:t>${words}</w:t></w:r></w:p><w:p><w:r><w:t>Reset ${words}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>${styles}</w:styles>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync", failure = false) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), original = input.slice();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) { assert.deepEqual(output, previous); return []; }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.slice(5);
    return [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  } finally { await fs.destroy(); }
}
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  for (const [name, properties, styles, right] of [
    ["direct", '<w:ind w:right="1440"/>', "", 72],
    ["named style chain", '<w:pStyle w:val="Child"/>', style("Base", '<w:ind w:right="1440"/>') + style("Child", "", "Base"), 72],
    ["direct zero override", '<w:pStyle w:val="Base"/><w:ind w:right="0"/>', style("Base", '<w:ind w:right="1440"/>'), 0],
    ["style zero override", '<w:pStyle w:val="Child"/>', style("Base", '<w:ind w:right="1440"/>') + style("Child", '<w:ind w:right="0"/>', "Base"), 0]
  ] as const) it(`${kind} retains ${name} right indentation and restores next paragraph (${mode})`, async () => {
    const lines = await convert(fixture(kind, properties, styles), mode);
    const plain = await convert(fixture(kind, ""), mode);
    const text = (line: typeof lines[number]) => line.map(g => g.unicode).join("");
    const reset = lines.findIndex(line => text(line).startsWith("Reset"));
    const plainReset = plain.findIndex(line => text(line).startsWith("Reset"));
    assert.ok(reset > 0);
    assert.deepEqual(lines.slice(reset).map(text), plain.slice(plainReset).map(text));
    assert.equal(lines.slice(0, reset).map(text).join("").split(" ").join(""), (kind === "footnote" ? "1" : "i") + words.split(" ").join(""));
    for (const line of lines.slice(0, reset)) {
      assert.equal(line[0]!.matrix[4], 72.1);
      assert.ok(Math.max(...line.map(g => g.matrix[4]! + g.advanceWidth)) <= 360 - right + 0.01);
    }
    assert.ok(lines.slice(reset).some(line => line.some(g => g.matrix[4]! > 288)));
    if (right) assert.ok(text(lines[0]!).length < text(plain[0]!).length);
    else assert.deepEqual(lines.map(text), plain.map(text));
  });
  for (const right of ["invalid", "5760"])
    it(`${kind} invalid or exhausted right indent preserves source and output (${mode}, ${right})`, async () => {
      await convert(fixture(kind, `<w:ind w:right="${right}"/>`), mode, true);
    });
}

// Recorded LibreOffice WASM 24.8.8 wrapping from the supplied PDFs, omitting trailing spaces.
const reference = [
  "Before note text note text note text note text note text note text",
  "note text note text note text note text note text note text note text",
  "note text note text note text note text note text end.",
  "Second paragraph"
];
for (const kind of ["footnote", "endnote"] as const) for (const form of ["next", "style"])
it(`${kind} matches supplied ${form} right-indent reference wrapping`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-right-indent/docx-note-paragraph-${form}-${kind}-indent-right.docx`, import.meta.url)));
  const lines = await convert(input, "command");
  const text = (line: typeof lines[number]) => line.map(g => g.unicode).join("");
  const marker = kind === "footnote" ? "1" : "i";
  const start = lines.findIndex(line => text(line).startsWith(marker + "Before"));
  assert.ok(start >= 0);
  const note = lines.slice(start);
  assert.deepEqual(note.map(line => text(line).trimEnd()), [marker + reference[0], ...reference.slice(1)]);
  for (const line of note) assert.ok(Math.abs(line[0]!.matrix[4]! - 90.1) <= 0.15);
  for (const line of note.slice(0, 3)) assert.ok(Math.max(...line.map(g => g.matrix[4]! + g.advanceWidth)) <= 450.1);
});
