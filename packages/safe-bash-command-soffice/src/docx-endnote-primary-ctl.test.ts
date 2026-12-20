import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import recorded from "./fixtures/docx-endnote-primary-ctl/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Baselines recorded from @matbee/libreoffice-converter 2.7.2 WASM.
// Existing output supplies the independent paint/font/advance controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of recorded.filter(sample => route === "command" || sample.name.endsWith("hebrew-11")))
it(`retains primary CTL endnote metrics: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-endnote-primary-ctl/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const before = sample.glyphs[index]!;
    assert.equal(glyph.unicode, before.char);
    assert.equal(glyph.fontName.split("+").at(-1), before.font);
    if (index >= glyphs.length - 2) assert.ok(Math.abs(glyph.fontSize - before.size) < 0.01, `size ${index}: ${glyph.fontSize} vs ${before.size}`);

    assert.ok(Math.abs(glyph.matrix[4] - before.xy[0]!) < 0.01, `${index} x: ${glyph.matrix[4]} vs ${before.xy[0]}`);
    const baseline = index < glyphs.length - 2 ? before.xy[1]! : sample.baseline;
    assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.06,
      `${index}: expected ${baseline}, got ${792 - glyph.baselineY}`);
  }
});

for (const failure of ["output limit", "cancel publication"] as const)
for (const route of ["command", "file"] as const)
it(`preserves primary CTL source and existing output on ${failure} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-endnote-primary-ctl/note-hebrew-linebox-endnote-ltr-hebrew-11.docx", import.meta.url)));
  const original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error("cancel publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file"
      ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io}),
    failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

// The 11pt Noto ascent (11.75) and 12pt Courier descent (3.6) make a
// 15.35pt band. Proportional spacing truncates to twips (23pt at 150%);
// fixed/minimum 20pt spacing absorbs the font change. The citation raises
// the mapped fallback ascent to 10.7pt, leaving a 1.05pt first-baseline difference.
// Explicit CTL fonts govern the line band even when both draw the same fallback.
for (const route of ["sync", "file"] as const)
for (const reverse of [false, true])
for (const [rule, line, gap] of [["auto", 240, 15.35], ["auto", 360, 23], ["exact", 400, 20], ["atLeast", 400, 20]] as const)
it(`combines primary CTL and Latin metrics with ${rule}/${line} spacing (reversed=${reverse}, ${route})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const results = [];
  for (const family of ["Noto Sans", "DejaVu Sans"]) {
    const runs = [
      `<w:r><w:rPr><w:rFonts w:cs="${family}"/><w:szCs w:val="22"/></w:rPr><w:t>א</w:t></w:r>`,
      '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/></w:rPr><w:t>M</w:t></w:r>'
    ];
    if (reverse) runs.reverse();
    const paragraph = `<w:p><w:pPr><w:spacing w:line="${line}" w:lineRule="${rule}"/></w:pPr>${runs.join("")}</w:p>`;
    const entries = {
      "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr/></w:body></w:document>`,
      "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
      "word/endnotes.xml": `<w:endnotes xmlns:w="${w}"><w:endnote w:id="1">${paragraph}${paragraph}</w:endnote></w:endnotes>`
    };
    const input = createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const pdf = await convert(input, route);
    results.push(pdf.getPage(0).evaluateDisplayList().glyphs);
  }
  const primary = results[0]!, fallback = results[1]!;
  assert.equal(primary.map(glyph => glyph.unicode).join(""), fallback.map(glyph => glyph.unicode).join(""));
  for (const [index, glyph] of primary.entries()) {
    const other = fallback[index]!;
    assert.deepEqual([glyph.fontName, glyph.fontSize, glyph.matrix[4]], [other.fontName, other.fontSize, other.matrix[4]]);
    if (index < 5) assert.equal(glyph.baselineY, other.baselineY, "body is unaffected");
  }
  const notes = primary.filter(glyph => glyph.unicode === "א");
  assert.equal(notes.length, 2);
  assert.ok(Math.abs(notes[0]!.baselineY - notes[1]!.baselineY - gap) < 0.001,
    `expected gap ${gap}, got ${notes[0]!.baselineY - notes[1]!.baselineY}`);
  const otherNotes = fallback.filter(glyph => glyph.unicode === "א");
  assert.ok(Math.abs(otherNotes[0]!.baselineY - notes[0]!.baselineY - (rule === "auto" ? 1.05 : 0)) < 0.001,
    `primary ascent delta: ${otherNotes[0]!.baselineY - notes[0]!.baselineY}`);
});
