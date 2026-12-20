import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";
import baselines from "./fixtures/docx-note-boundary-spaces/baselines.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync" | "async" | "file", failure?: "output limit" | "cancellation") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"], controller = new AbortController();
    if (failure === "cancellation") controller.abort();
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), ...streams
    });
    if (failure) await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) : await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" || mode === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) { assert.deepEqual(output, previous); return; }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 PDFs.
// Compare visible line contents and geometry; fitted trailing spaces are immaterial.
for (const mode of ["command", "sync", "async", "file"] as const) for (const [name, reference] of Object.entries(baselines))
it(`${mode} matches WASM boundary-space wrapping: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-boundary-spaces/${name}.docx`, import.meta.url)));
  const display = (await convert(input, mode))!;
  const lines: {text: string; top: number; x: number}[] = [];
  for (const glyph of display.glyphs) {
    const top = 792 - glyph.baselineY;
    if (!lines.length || Math.abs(lines.at(-1)!.top - top) > 0.1) lines.push({text: "", top, x: glyph.matrix[4]});
    lines.at(-1)!.text += glyph.unicode;
  }
  const note = lines.slice(lines.findIndex(line => line.text.includes("HH")));
  assert.deepEqual(note.map(line => line.text.trimEnd()), reference.lines.map(line => line.text));
  note.forEach((line, index) => {
    const expected = reference.lines[index]!;
    assert.ok(Math.abs(line.top - expected.top) < 0.15, `baseline ${line.top} vs ${expected.top}`);
    assert.ok(Math.abs(line.x - expected.x) < 0.15, `origin ${line.x} vs ${expected.x}`);
  });
  const separator = display.paths.find(path => path.fillColor)!;
  const points = separator.segments.flatMap(segment => segment.kind === "rect" ? [{x: segment.x, y: segment.y}, {x: segment.x + segment.width, y: segment.y + segment.height}]
    : segment.kind === "move" || segment.kind === "line" ? [segment] : []);
  const actual = [Math.min(...points.map(p => p.x)), 792 - Math.max(...points.map(p => p.y)), Math.max(...points.map(p => p.x)), 792 - Math.min(...points.map(p => p.y))];
  actual.forEach((value, index) => assert.ok(Math.abs(value - reference.separator[index]!) < 0.15, `separator ${value} vs ${reference.separator[index]}`));
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) for (const inherited of [false, true])
it(`${mode} ${kind} wraps with ${inherited ? "inherited" : "direct"} indentation and preserves authored spaces`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const indent = '<w:ind w:left="120" w:firstLine="0" w:right="7220"/>';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${indent}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${inherited ? '<w:pStyle w:val="Child"/>' : indent}</w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t xml:space="preserve">HH HH   HH HH</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">${kind === "footnote" ? "  HH  HH" : "Reset  HH"}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const glyphs = (await convert(input, mode))!.glyphs.slice(5);
  const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(rows.map(row => row.map(g => g.unicode).join("").trimEnd()), [(kind === "footnote" ? "1" : "i") + "HH HH", "HH HH", kind === "footnote" ? "  HH  HH" : "Reset  HH"]);
  // Writer paints LTR note frames one 720-DPI device pixel after the layout origin.
  assert.equal(rows[0]![0]!.matrix[4], 96.1);
  assert.equal(rows[1]![0]!.matrix[4], 96.1);
  assert.equal(rows[2]![0]!.matrix[4], 90.1);
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves source and prior output on boundary-space ${failure}`, async () => {
  await convert(new Uint8Array(await readFile(new URL("./fixtures/docx-note-boundary-spaces/note-space-wrap-footnote-three-spaces.docx", import.meta.url))), "command", failure);
});

for (const split of [false, true]) for (const ending of ["HH", "\n  HH", ""])
it(`discards only overflowing ordinary spaces across ${split ? "separate" : "one"} runs before ${JSON.stringify(ending)}`, () => {
  const lines = new DocxStoryLines(65, 100);
  lines.add("1", {size: 12});
  if (split) {
    lines.add("HH HH ", {size: 18});
    lines.add("  ", {size: 18, bold: true});
    lines.add(ending, {size: 18});
  } else lines.add("HH HH   " + ending, {size: 18});
  lines.endLine();
  const texts = lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join(""));
  assert.deepEqual(texts, ending ? ["1HH HH", ending.startsWith("\n") ? "  HH" : "HH"] : ["1HH HH"]);
});

it("preserves nonbreaking spaces and bounds content after an overflowing space run", () => {
  const lines = new DocxStoryLines(65, 100);
  lines.add("HH\u00a0HH"); lines.endLine();
  assert.equal(lines.lines[0]!.runs.map(run => "text" in run ? run.text : "").join(""), "HH\u00a0HH");
  const bounded = new DocxStoryLines(65, 21);
  bounded.add("1", {size: 12}); bounded.add("HH HH   ", {size: 18});
  assert.throws(() => bounded.add("HH", {size: 18}), /does not fit/);
});
