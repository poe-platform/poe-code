import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryContent, renderDocxStory } from "./docx-stories.js";
import { docxRunWidth } from "./docx-run-size.js";
import measurements from "./fixtures/docx-story-caps/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let largestRead = 0;
  const filesystem = {...fs,
    async read(...args: Parameters<typeof fs.read>) {largestRead = Math.max(largestRead, args[3]); return fs.read(...args); }
  };
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs: filesystem, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    if (route === "command" || route === "file") {
      assert.ok(largestRead > 0 && largestRead <= 16384, `bounded source reads: ${largestRead}`);
    }
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Inputs omit only the unused stylesWithEffects part. "small" is 12pt all-caps.
for (const sample of measurements) it(`matches recorded DOCX case formatting: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-caps/${sample.name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, "command");
  const row = glyphs.filter(g => Math.abs(g.baselineY - sample.baseline) < 0.051);
  assert.equal(row.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of row.entries()) {
    assert.equal(glyph.fontSize, sample.sizes[index]);
    close(glyph.matrix[4], sample.x[index]!, "glyph advance", 0.15);
  }
});

for (const route of ["file", "async", "sync"] as const) it(`preserves case formatting through ${route}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-caps/header-inherited.docx", import.meta.url)));
  const {glyphs} = await convert(input, route);
  const row = glyphs.filter(g => Math.abs(g.baselineY - 733.45) < 0.051);
  assert.equal(row.map(g => g.unicode).join(""), "Before ABC XYZ After");
  close(row[14]!.matrix[4], 231.5, "following text position", 0.15);
});
for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancellation", "mid-conversion cancellation"] as const) it(`keeps story case formatting conversion atomic on ${failure} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-caps/header-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const filesystem = {...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      if (failure === "mid-conversion cancellation") controller.abort();
      return bytes;
    }};
    const options = failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], context = {cwd: "/", signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {...context, ...options, filesystem})
      : createSofficeCommand(options).execute({...context, command: "soffice", env: {}, fs: filesystem,
        ...createCommandArguments(args), stdin: toByteSource("")
      }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});


const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, properties = "", size = 24) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function storyDocx(kind: "header" | "footer", paragraphs: string, styles = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="${rels}"><w:body><w:p>${run("Body", "", 12)}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${rels}/${kind}" Target="story.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}">${styles}</w:styles>`,
    "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${ns}">${paragraphs}</w:${kind === "header" ? "hdr" : "ftr"}>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"] as const) for (const size of [12, 24])
it(`keeps caps, small caps, inheritance and resets separate in ${kind} at ${size}pt (${route})`, async () => {
  const styles = '<w:style w:type="character" w:styleId="Caps"><w:name w:val="Caps"/><w:rPr><w:caps/></w:rPr></w:style><w:style w:type="character" w:styleId="Small"><w:name w:val="Small"/><w:rPr><w:smallCaps/></w:rPr></w:style>';
  const cases = [
    ["<w:caps/>", "AB C", [1, 1, 1, 1]],
    ['<w:rStyle w:val="Caps"/>', "AB C", [1, 1, 1, 1]],
    ['<w:rStyle w:val="Caps"/><w:caps w:val="false"/>', "Ab c", [1, 1, 1, 1]],
    ["<w:smallCaps/>", "AB C", [1, 0.8, 1, 0.8]],
    ['<w:rStyle w:val="Small"/>', "AB C", [1, 0.8, 1, 0.8]],
    ['<w:rStyle w:val="Small"/><w:smallCaps w:val="off"/>', "Ab c", [1, 1, 1, 1]],
    ["<w:smallCaps/><w:caps/>", "AB C", [1, 1, 1, 1]]
  ] as const;
  const input = storyDocx(kind, cases.map(([properties]) => `<w:p>${run("Ab c", properties, size)}${run(" Tail", "", 12)}</w:p>`).join(""), styles);
  const {glyphs} = await convert(input, route);
  const story = glyphs.filter(g => g.baselineY !== glyphs.find(g => g.unicode === "o")!.baselineY);
  assert.equal(story.map(g => g.unicode).join(""), cases.map(([, text]) => text + " Tail").join(""));
  for (const [index, [, , scales]] of cases.entries()) {
    const row = story.slice(index * 9, index * 9 + 9);
    for (const [i, expected] of [...scales.map(scale => size * scale), 12, 12, 12, 12, 12].entries())
      close(row[i]!.fontSize, expected, "paint size");
    assert.ok(row.every(g => g.baselineY === row[0]!.baselineY));
  }
});

for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"] as const)
it(`preserves original paragraph height for lowercase-only small caps in ${kind} (${route})`, async () => {
  const results = [];
  for (const property of ["", "<w:smallCaps/>"]) {
    const {glyphs} = await convert(storyDocx(kind, `<w:p>${run("abc", property)}</w:p><w:p>${run("Next", "", 12)}</w:p>`), route);
    results.push(glyphs.map(g => g.baselineY));
  }
  assert.deepEqual(results[0], results[1]);
});

it("wraps all-caps from displayed glyphs without changing retained text", () => {
  const original = "Abc xyz ".repeat(6);
  const content = new DocxStoryContent(110, 792);
  content.add(original, {caps: true, size: 24}); content.endLine();
  assert.equal(content.parts.filter(part => "text" in part).map(part => part.text).join(""), original + "\n");
  const actual = renderDocxStory(content.parts, 110, 792, 1, 1, "decimal", true);
  const expected = renderDocxStory([{text: original.replaceAll("ß", "ẞ").toUpperCase() + "\n", size: 24}], 110, 792, 1, 1, "decimal", true);
  assert.ok(actual.length > 1);
  assert.deepEqual(actual, expected);
});

for (const smallCaps of [false, true]) it(`measures displayed case across right tabs and preserves wrapped sizes (smallCaps=${smallCaps})`, () => {
  const text = "Ab éß", size = 24;
  const parts = [{alignment: "left" as const, tabStops: [{position: 200, alignment: "right" as const}]},
    {text: "\t" + text + "\n", size, caps: !smallCaps, smallCaps}];
  const lines = renderDocxStory(parts, 250, 792, 1, 1, "decimal", true);
  const runs = lines[0]!.runs.filter(run => "text" in run);
  assert.equal(runs.map(run => run.text).join(""), "AB Éẞ");
  const width = smallCaps ? docxRunWidth("A ", 24, false, false) + (docxRunWidth("BÉ", 19.2, false, false) + docxRunWidth("ẞ", 19.2, false, false)) : (docxRunWidth("AB É", 24, false, false) + docxRunWidth("ẞ", 24, false, false));
  close(runs[0]!.x, 200 - width, "right-aligned field origin");
  const last = runs.at(-1)!;
  close(last.x + [...last.text].reduce((width, char) => width + docxRunWidth(char, last.size!, false, false), 0), 200, "right-aligned field end");
  const wrapped = renderDocxStory([{text: "ab ".repeat(8) + "\n", size, smallCaps: true}], 55, 792, 1, 1, "decimal", true);
  assert.ok(wrapped.length > 1);
  for (const line of wrapped) for (const run of line.runs) if ("text" in run) {
    assert.equal(run.text, run.text.toUpperCase());
    close(run.size!, run.text.trim() ? 19.2 : 24, "wrapped paint size");
    assert.ok(run.x + docxRunWidth(run.text, run.size!, false, false) <= 55.001);
  }
});
