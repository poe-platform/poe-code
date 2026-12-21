import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet, parseTrueTypeFont, resolvePageFonts } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { calcFontData } from "./calc-font-data.js";
import { calcMonoFontData } from "./calc-mono-font-data.js";
import { calcSerifFontData } from "./calc-serif-font-data.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-font-paint/metrics.json" with {type: "json"};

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
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.05) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

const bundled = Object.fromEntries(Object.entries({LiberationSans: calcFontData, LiberationSerif: calcSerifFontData, LiberationMono: calcMonoFontData})
  .map(([name, data]) => [name, parseTrueTypeFont(readZipArchiveEntries(Uint8Array.from(atob(data.Regular.zip), char => char.charCodeAt(0))).get("font.ttf")!)]));

// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Preserve original document,
// story, style and theme XML; omit unused package metadata. No runtime oracle.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(value => route === "command" || route === "sync" || value.font === "LiberationSerif" && value.size === 12))
it(`embeds authored story glyphs for ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-font-paint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
  assert.equal(story.map(g => g.unicode).join(""), "HH HH");
  assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  const resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
  const fonts = [...resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined).values()];
  const font = fonts.find(font => font.baseFont === sample.font)?.embeddedTrueType;
  assert.ok(font, `${sample.font} must be embedded`);
  assert.deepEqual(font.getGlyphOutline(72), bundled[sample.font]!.getGlyphOutline(72), "H uses the resolved face's real outline");
  for (const [index, glyph] of story.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    close(glyph.baselineY, sample.baseline, "first/last story baseline", 0.051);
    // The document's unrelated 0.1pt left-margin discrepancy is excluded.
    close(glyph.matrix[4] - story[0]!.matrix[4], sample.x[index]!, "relative glyph X");
    if (glyph.unicode !== " ") assert.ok(glyph.outline?.segments.length, "the embedded outline is painted");
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function styledStory(kind: string) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
  const story = `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("HH")}${run("H", '<w:vertAlign w:val="superscript"/>')}${run("H", '<w:vertAlign w:val="baseline"/>')}${run("H", '<w:rStyle w:val="Mono"/>')}${run("H", '<w:rStyle w:val="Mono"/>' + face("Arial"))}${run("H", '<w:b/>')}${run("H", '<w:i/>')}${run("H", '<w:b/><w:i/>')}${run("H", '<w:b w:val="0"/><w:i w:val="0"/>')}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/></Relationships>`,
    "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${story}</w:${kind === "header" ? "hdr" : "ftr"}>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Parent"><w:rPr>${face("Times New Roman")}<w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style><w:style w:type="character" w:styleId="Mono"><w:name w:val="Mono"/><w:rPr>${face("Courier New")}</w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"])
it(`keeps inherited, overridden and script ${kind} fonts continuous (${route})`, async () => {
  const pdf = await convert(styledStory(kind), route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, story = glyphs.filter(g => g.unicode === "H");
  assert.equal(glyphs.filter(g => g.unicode !== "H").map(g => g.unicode).join(""), "Body");
  assert.deepEqual(story.map(g => g.fontName), ["LiberationSerif", "LiberationSerif", "LiberationSerif", "LiberationSerif", "LiberationMono", "LiberationSans", "LiberationSerif-Bold", "LiberationSerif-Italic", "LiberationSerif-BoldItalic", "LiberationSerif"]);
  for (const [index, glyph] of story.entries()) {
    assert.equal(glyph.fontSize, index === 2 ? 7 : 12);
    close(glyph.baselineY - story[0]!.baselineY, index === 2 ? 4.7 : 0, "script/reset baseline", 0.051);
    assert.ok(glyph.outline?.segments.length);
    if (index) {
      // Plain portions use rounded hmtx widths: HH = 17.35pt, H =
      // 8.65pt (regular/italic) or 9.35pt (bold). The script retains its
      // existing 5.0179pt advance and the second H its integer PDF width.
      const origins = [0, 8.664, 17.35, 22.3679, 31.0179, 38.2179, 46.8679, 56.2179, 64.8679, 74.2179];
      close(glyph.matrix[4] - story[0]!.matrix[4], origins[index]!, "adjacent runs retain the layout origin", 0.00001);
    }
  }
});

for (const failure of ["output limit", "cancellation"] as const)
it(`keeps embedded story font output atomic on ${failure}`, async () => {
  const input = styledStory("header"), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel story fonts");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
