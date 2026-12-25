import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
import measurements from "./fixtures/docx-note-caps/metrics.json" with {type: "json"};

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
// Recorded LibreOffice WASM 24.8.8 glyphs from the issue's converter 2.7.2 outputs.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(value => route === "command" || route === "sync" || ["caps-context-next-footnote-inherited", "caps-context-next-endnote-reset"].includes(value.name)))
it(`preserves ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-caps/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const visible = glyphs.filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.text.trim());
  assert.equal(visible.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  // Compare the formatted run and its following text; unrelated body placement is out of scope.
  const start = expected.reduce((last, g, i) => g.text === "B" && expected.slice(i, i + 6).map(g => g.text).join("") === "Before" ? i : last, -1);
  for (let i = start; i < start + 17; i++) {
    const actual = visible[i]!, reference = expected[i]!;
    assert.equal(actual.fontSize, reference.size);
    assert.ok(Math.abs(actual.matrix[4] - reference.x) < 0.3, `x ${actual.matrix[4]} expected ${reference.x}`);
    assert.ok(Math.abs(actual.baselineY - reference.y) < 0.15, `y ${actual.baselineY} expected ${reference.y}`);
    assert.ok(Math.abs(actual.advanceWidth - reference.width) < 0.1, `${actual.unicode} advance ${actual.advanceWidth} expected ${reference.width}`);
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", content: string, size = 24, width = 12240) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${content}</w:p><w:p>${run("Next", size)}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Caps"><w:name w:val="Caps"/><w:rPr><w:caps/></w:rPr></w:style><w:style w:type="character" w:styleId="Small"><w:name w:val="Small"/><w:rPr><w:smallCaps/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
function run(text: string, size: number, properties = "") {
  return `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const size of [12, 24]) for (const small of [false, true])
it(`${kind} ${small ? "small caps" : "caps"} measures painted glyphs and preserves line boxes at ${size}pt (${route})`, async () => {
  const source = "Abc xyz éß ".repeat(4), effect = small ? "smallCaps" : "caps", style = small ? "Small" : "Caps";
  const content = run(source, size, `<w:${effect}/>`)
    + run("Abc xyz ", size, `<w:rStyle w:val="${style}"/>`)
    + run("Mixed reset", size, `<w:rStyle w:val="${style}"/><w:${effect} w:val="false"/>`);
  const display = (text: string, properties = "") => [...text].map(char => run(small ? char : char.replaceAll("ß", "ẞ").toUpperCase(), size, properties + (small ? "<w:smallCaps/>" : ""))).join("");
  const control = display(source) + display("Abc xyz ", `<w:rStyle w:val="${style}"/>`) + run("Mixed reset", size, `<w:rStyle w:val="${style}"/><w:${effect} w:val="false"/>`);
  const pdf = await convert(note(kind, content, size, 5200), route), expected = await convert(note(kind, control, size, 5200), route);
  const geometry = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix.map(n => Math.round(n * 1e6) / 1e6), g.baselineY]));
  assert.deepEqual(geometry(pdf), geometry(expected));
  if (small) {
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const a = glyphs.findIndex(g => g.unicode === "A");
    assert.deepEqual(glyphs.slice(a, a + 7).map(g => [g.unicode, Math.round(g.fontSize * 100) / 100]), [["A", size], ["B", size * 8 / 10], ["C", size * 8 / 10], [" ", size], ["X", size * 8 / 10], ["Y", size * 8 / 10], ["Z", size * 8 / 10]]);
  }
  // All-lowercase small caps still reserve the original paragraph height.
  if (small) {
    const lower = await convert(note(kind, run("abcxyz", size, '<w:smallCaps/>'), size), route);
    const plain = await convert(note(kind, run("abcxyz", size), size), route);
    assert.deepEqual(lower.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY), plain.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY));
  }
});
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"] as const)
it(`${kind} caps preserves input and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = note(kind, run("Abc xyz", 24, "<w:caps/>")), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
