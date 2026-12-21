import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-emphasis/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Command and sync cover both renderers; file and async share the retained renderer.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" ||
  sample.name === "emphasis-context-next-footnote-direct" ||
  sample.name === "emphasis-script-context-endnote-superscript-underDot"))
it(`retains DOCX character emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-emphasis/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), sample.text.replaceAll(" ", ""));
  const marked = glyphs.filter(g => g.unicode === "H");
  assert.equal(marked.length, 4);
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.hs[index]!.size);
    close(glyph.matrix[4], sample.hs[index]!.x, "glyph origin", 0.3);
    close(glyph.baselineY, sample.hs[index]!.y, "note baseline", 0.15);
  }
  const following = glyphs.filter(g => g.unicode === "S");
  assert.equal(following.length, sample.next.length);
  for (const [index, glyph] of following.entries()) close(glyph.baselineY, sample.next[index]!, "following paragraph baseline", 0.15);
  const marks = paths.filter(p => p.fillColor && p.segments.length > 5);
  assert.equal(marks.length, sample.marks.length, "one mark per visible glyph, none over spaces or resets");
  assert.deepEqual(marks.map(p => p.fillColor), sample.colors);
  for (const [index, mark] of marks.entries()) {
    const points = mark.segments.flatMap(segment => "x" in segment ? [[segment.x, segment.y]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "mark ink bounds", 0.3);
    assert.equal(mark.segments.filter(s => s.kind === "close").length, sample.name.endsWith("circle") ? 2 : 1);
  }
});

for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"] as const) it(`keeps ${kind} emphasis conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-emphasis/emphasis-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const)
it(`preserves neighboring emphasis resets and foreground color (${kind}, ${route})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text: string, properties: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("HH HH", '<w:em w:val="circle"/><w:color w:val="CC0000"/><w:outline/>')}${run("Reset", '<w:em w:val="none"/>')}${run("HH", '<w:rStyle w:val="Emphasis"/><w:color w:val="0000FF"/>')}${run("Reset", '<w:rStyle w:val="Emphasis"/><w:em w:val="none"/>')}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/><w:rPr><w:em w:val="underDot"/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.filter(g => g.unicode === "H").length, 6);
  const marks = paths.filter(p => p.fillColor && p.segments.length > 5);
  assert.deepEqual(marks.map(p => p.fillColor), [...Array(4).fill({r: 0.8, g: 0, b: 0}), ...Array(2).fill({r: 0, g: 0, b: 1})]);
});
