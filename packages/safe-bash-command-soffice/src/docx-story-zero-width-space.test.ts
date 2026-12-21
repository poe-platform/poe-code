import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { docxRunFont } from "./docx-run-font.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const kinds = ["header", "footer", "footnote", "endnote"] as const;
type Story = typeof kinds[number];
function fixture(kind: Story, width = 504, font = "Courier New", text = "Keep Alpha\u200bBeta") {
  const pageStory = kind === "header" || kind === "footer";
  const part = pageStory ? kind : kind + "s", tag = kind === "header" ? "hdr" : kind === "footer" ? "ftr" : part;
  const run = (value: string) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:kern w:val="0"/><w:color w:val="3466A3"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const paragraph = `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${run(text)}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>Body</w:t></w:r>${pageStory ? "" : `<w:r><w:${kind}Reference w:id="1"/></w:r>`}</w:p><w:sectPr>${pageStory ? `<w:${kind}Reference w:type="default" r:id="story"/>` : ""}<w:pgSz w:w="${(width + 108) * 20}" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1800" w:bottom="1800" w:header="360" w:footer="360"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="story" Type="${r}/${part}" Target="${part}.xml"/></Relationships>`,
    [`word/${part}.xml`]: `<w:${tag} xmlns:w="${w}">${pageStory ? paragraph : `<w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r></w:p>${paragraph}</w:${kind}>`}</w:${tag}>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, route = "sync", failure?: "cancel" | "limit") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const execute = () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? runSofficeCli(args, files)
      : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io})
      : createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(async () => execute(), failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) {assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return [];}
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.color.b > glyph.color.r);
  } finally {await fs.destroy();}
}

// Recorded Matbee 2.7.2 WASM story controls: Courier 85pt, Arial 65pt,
// Times 60pt break after Alpha; at 504pt the control has no painted advance.
for (const kind of kinds) for (const [font, narrow] of [["Courier New", 85], ["Arial", 65], ["Times New Roman", 60]] as const)
for (const width of [504, narrow]) it(`lays out U+200B in ${kind}, ${font}, ${width}pt`, async () => {
  const glyphs = await convert(fixture(kind, width, font));
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], width === 504 ? ["Keep AlphaBeta"] : ["Keep Alpha", "Beta"]);
  if (width === 504) {
    const plain = await convert(fixture(kind, width, font, "Keep AlphaBeta"));
    assert.equal(glyphs.length, plain.length);
    glyphs.forEach((glyph, index) => {
      assert.equal(glyph.unicode, plain[index]!.unicode);
      assert.equal(glyph.baselineY, plain[index]!.baselineY);
      assert.ok(Math.abs(glyph.matrix[4] - plain[index]!.matrix[4]) < 0.06);
    });
  }
});

for (const route of ["async", "file", "command"]) for (const kind of kinds)
it(`exports a narrow ${kind} with U+200B through ${route}`, async () => {
  const glyphs = await convert(fixture(kind, 85), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Keep AlphaBeta");
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 2);
});

for (const kind of kinds) it(`retains editable U+200B in ${kind}`, async () => {
  const input = fixture(kind), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "--outdir", "/editable", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/editable/input.docx")!);
  assert.ok([...entries].some(([name, bytes]) => name.includes(kind) && new TextDecoder().decode(bytes).includes("Keep Alpha\u200bBeta")));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["cancel", "limit"] as const) it(`keeps story U+200B output atomic on ${failure}`, async () => {
  await convert(fixture("header", 85), "command", failure);
});

for (const split of [false, true]) it(`keeps the U+200B wrap point across styled chunks (${split})`, () => {
  const content = new DocxStoryContent(85, 200), style = {size: 12, fontFamily: docxRunFont("Courier New")};
  content.add("\u200bKeep Alpha", style);
  content.add("\u200b\u200b", split ? {...style, color: "ff0000"} : style);
  content.add("Beta\u200b", split ? {...style, color: "0000ff"} : style);
  content.endLine();
  const lines = renderDocxStory(content.parts, 85, 200, 1, 1);
  assert.deepEqual(lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep Alpha", "Beta"]);
  assert.equal(content.parts.map(part => "text" in part ? part.text : "").join(""), "\u200bKeep Alpha\u200b\u200bBeta\u200b\n");
});

it("measures a tab field containing U+200B without visible advance", () => {
  const style = {size: 12, fontFamily: docxRunFont("Courier New")};
  const render = (text: string) => renderDocxStory([{alignment: "left", tabStops: [{position: 180, alignment: "right"}]}, {text, ...style}, {text: "\n", paragraphEnd: true}], 504, 200, 1, 1);
  const actual = render("\tKeep Alpha\u200bBeta"), expected = render("\tKeep AlphaBeta");
  assert.equal(actual[0]!.runs[0]!.x, expected[0]!.runs[0]!.x);
  assert.equal(actual[0]!.runs.map(run => "text" in run ? run.text : "").join(""), "Keep AlphaBeta");
});

it("keeps the physical story height limit with U+200B breaks", () => {
  const lines = new DocxStoryLines(85, 15);
  assert.throws(() => {lines.add("Keep Alpha\u200bBeta", {size: 12, fontFamily: docxRunFont("Courier New")}); lines.endLine();}, /does not fit/);
});

it("keeps kerned Western story controls on the bounded line builder", () => {
  const style = {size: 12, fontFamily: docxRunFont("Courier New"), autoKerning: true};
  const lines = new DocxStoryLines(85, 200);
  lines.addParagraphText("Keep Alpha\u200bBeta", style);
  lines.endParagraph(new AbortController().signal);
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep Alpha", "Beta"]);
  const pageStory = renderDocxStory([{alignment: "left"}, {text: "Keep Alpha\u200bBeta\n", ...style}], 85, 200, 1, 1);
  assert.deepEqual(pageStory.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep Alpha", "Beta"]);
});
