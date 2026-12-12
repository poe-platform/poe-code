import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "command"] as const)
for (const kind of ["footnote", "endnote"])
for (const hanging of [0, 360, 1080])
for (const inherited of [false, true])
it(`${mode} ${kind} retains ${inherited ? "inherited" : "direct"} hanging=${hanging} indentation per paragraph and wrapped line`, async () => {
  const p = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r>${text}</w:r></w:p>`;
  const jc = `<w:ind w:left="720" w:hanging="${hanging}"/>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p(`<w:t>Body</w:t><w:${kind}Reference w:id="1"/>`)}<w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:id="1">${p(`<w:${kind}Ref/><w:t>Aligned note with enough words to wrap onto several lines.</w:t>`, inherited ? '<w:pStyle w:val="Child"/>' : jc)}${p('<w:t>Following.</w:t>')}${p('<w:t>Reset.</w:t>', '<w:pStyle w:val="Child"/><w:ind w:left="0" w:hanging="0"/>')}</w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${jc}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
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
      const line = note.filter(g => g.baselineY === y);
      const left = line[0]!.matrix[4], last = line.at(-1)!;
      const expected = 108 - (y === baselines[0] ? hanging / 20 : 0);
      assert.ok(Math.abs(left - expected) < 0.2, `${left} vs ${expected}`);
      assert.ok(last.matrix[4] + last.advanceWidth <= 228.2, "wrap inside the right margin");
    }
    for (const label of ["Following.", "Reset."]) assert.ok(Math.abs(glyphs[text.indexOf(label)]!.matrix[4] - 72) < 0.1, label);
  } finally { await fs.destroy(); }
});

// Recorded LibreOffice WASM 24.8.8 line breaks from the reproduction documents.
for (const kind of ["footnote", "endnote"])
for (const variant of ["next", "style"])
it(`command matches recorded WASM hanging ${variant} ${kind} origins and wrapping`, async () => {
  const {readFile} = await import("node:fs/promises");
  const input = await readFile(new URL(`./fixtures/docx-note-hanging-indent/docx-note-paragraph-${variant}-${kind}-indent-hanging.docx`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const start = text.indexOf("Before note") - 1;
    assert.ok(start > 0);
    const note = glyphs.slice(start);
    const rows = [...new Set(note.map(g => g.baselineY))].map(y => note.filter(g => g.baselineY === y));
    const expected = kind === "footnote" ? [
      "1Before " + "note text ".repeat(7).trimEnd(),
      "note text ".repeat(8).trimEnd(),
      "note text note text note text end.", "Second paragraph"
    ] : [
      "iBefore " + "note text ".repeat(7) + "note",
      "text " + "note text ".repeat(7) + "note",
      "text note text note text end.", "Second paragraph"
    ];
    assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("").trimEnd()), expected);
    for (const [index, x] of [108.1, 126.1, 126.1, 90.1].entries())
      assert.ok(Math.abs(rows[index]![0]!.matrix[4] - x) < 0.15);
  } finally { await fs.destroy(); }
});
