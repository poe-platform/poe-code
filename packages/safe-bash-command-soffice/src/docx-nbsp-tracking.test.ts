import assert from "node:assert/strict";
import { it } from "node:test";
import { docxBidiText } from "./docx-bidi.js";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Story = "body" | "footnote" | "endnote";
type Route = "command" | "sync" | "file" | "async";
function fixture(kind: Story, content: string, definitions = "", paragraph = "", width = 12240) {
  const body = `<w:p><w:pPr>${paragraph}</w:pPr>${content}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${kind === "body" ? body : `<w:p>${run("Body", '<w:u w:val="none"/>')}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>${kind === "body" ? "" : `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>`}</Relationships>`,
    ...(kind === "body" ? {} : {[`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1">${body}</w:${kind}></w:${kind}s>`}),
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, route: Route) {
  input = new Uint8Array(input);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  await fs.destroy();
  return display;
}
import measurements from "./fixtures/docx-nbsp-tracking/metrics.json" with {type: "json"};

// LibreOffice WASM 24.8.8 / converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Authored nonspace glyphs only: decorated reference PDFs paint synthetic spaces.
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of measurements)
if (route === "command" || route === "sync" || sample.id === "nbsp-single--20")
it(`preserves hard-blank portion advances: ${sample.id} (${route})`, async () => {
  const [space, underline, ...tracking] = sample.id.split("-");
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/docx-nbsp-tracking/body.docx", import.meta.url)));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replace('<w:spacing w:val="-20"/>', `<w:spacing w:val="${tracking.join("-")}"/>`)
    .replace('<w:u w:val="none"/>', `<w:u w:val="${underline}"/>`)
    .replace("HH&#160;HH", space === "ordinary" ? "HH HH" : "HH\u00a0HH");
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  if (space === "nbsp" && underline === "single" && Number(tracking.join("-")) < 0) {
    const ends = actual.paths.flatMap(path => path.segments.flatMap(segment => segment.kind === "line" ? [segment.x] : []));
    const expected = tracking.join("-") === "-20" ? 164.7 : 162.7;
    assert.ok(Math.abs(Math.max(...ends) - expected) < 0.15);
  }
  const glyphs = actual.glyphs.filter(g => g.unicode.trim());
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), space === "ordinary" ? "Before HH HH after" : "Before HH\u00a0HH after");
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeHHHHafter");
  assert.equal(glyphs.length, sample.x.length);
  // Isolate spacing from the reference page origin's separate 0.1pt rounding.
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - sample.x[0]!) < 0.21);
  for (const [index, glyph] of glyphs.entries()) {
    const relative = glyph.matrix[4] - glyphs[0]!.matrix[4], expected = sample.x[index]! - sample.x[0]!;
    assert.ok(Math.abs(relative - expected) < 0.15, `${glyph.unicode} relative x ${relative}, expected ${expected}`);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.001);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

for (const [story, route] of [["body", "command"], ["footnote", "file"], ["endnote", "sync"]] as const)
for (const [text, shifts] of [
  ["\u00a0HH", [0, 0, -0.996]],
  ["HH\u00a0", [0, -0.996, -0.996]],
  ["H\u00a0\u00a0H", [0, 0, 0, 0]],
  ["\u00a0H\u00a0H\u00a0", [0, 0, 0, 0, 0]]
] as const)
it(`keeps repeated and edge hard blanks in ${story}: ${JSON.stringify(text)}`, async () => {
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const input = (tracking: number) => fixture(story, run("Z", font)
    + run(text, font + `<w:spacing w:val="${tracking}"/><w:u w:val="single"/>`)
    + run("Q", font));
  const plain = await convert(input(0), route), tracked = await convert(input(-20), route);
  assert.equal(tracked.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  const start = tracked.glyphs.findIndex(g => g.unicode === "Z") + 1;
  for (const [index, shift] of [...shifts, shifts.at(-1)!].entries()) {
    assert.ok(Math.abs(tracked.glyphs[start + index]!.matrix[4] - plain.glyphs[start + index]!.matrix[4] - shift) < 0.03);
    assert.equal(tracked.glyphs[start + index]!.baselineY, plain.glyphs[start + index]!.baselineY);
  }
});

for (const route of ["command", "sync"] as const)
it(`wraps the whole hard-blank word using its corrected width (${route})`, async () => {
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const actual = await convert(fixture("body", run("Z ", font)
    + run("HH\u00a0HH", font + '<w:spacing w:val="-20"/>'), "", "", 3790), route);
  const lines = new Map<number, string>();
  for (const glyph of actual.glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  // Retained painting keeps the soft-wrap space for decoration.
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), ["Z", "HH\u00a0HH"]);
});

for (const [text, shifts] of [
  ["HH\u00a0HH", [0, -1, -1, -1, -2]],
  ["H\u00a0\u00a0H", [0, 0, 0, 0]],
  ["HH HH", [0, -1, -2, -3, -4]]
] as const)
it(`preserves hard-blank boundaries in shaped text: ${JSON.stringify(text)}`, () => {
  const length = new TextEncoder().encode(text).length;
  const style = {start: 0, length, bold: false, italic: false, size: 12, fontFamily: "Arial" as const, autoKerning: true};
  const plain = docxBidiText(text, [style], false, new AbortController().signal)!.line(0, length);
  const tracked = docxBidiText(text, [{...style, characterSpacing: -20}], false, new AbortController().signal)!.line(0, length);
  assert.equal(tracked.glyphs.map(g => g.unicode).join(""), text);
  for (const [index, shift] of shifts.entries()) assert.equal(tracked.glyphs[index]!.x - plain.glyphs[index]!.x, shift);
});
