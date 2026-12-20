import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "left") => `<w:tab w:val="${alignment}" w:pos="${position}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="22"/><w:kern w:val="0"/>${properties}</w:rPr><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs></w:pPr>${runs}</w:p>`;
function document(kind: string, story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph(run("body marker"))}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgMar w:left="1800" w:right="1440" w:top="1440" w:bottom="1440" w:header="480" w:footer="600"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${story}</w:${kind === "header" ? "hdr" : "ftr"}>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
const routes = ["command", "file", "sync", "bytes"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const buffered = route === "sync" || route === "bytes";
    const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.011, `${actual} != ${expected}`);

for (const route of routes) for (const kind of ["header", "footer"]) {
  it(`places supplied ${kind} left tabs relative to the story origin (${route})`, async () => {
    let control: Awaited<ReturnType<typeof convert>> | undefined;
    for (const name of ["default", "left72", "left144", "inherited144"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-${kind}-tab-stop-${name}.docx`, import.meta.url)));
      const glyphs = await convert(input, route);
      control ??= glyphs;
      const story = glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
      assert.equal(story.map(g => g.unicode).join(""), "LeftRight");
      // Recorded LibreOffice WASM 24.8.8: Left X90.1; Right X126.1/162.1/234.1.
      const offset = name === "default" ? 36 : name === "left72" ? 72 : 144;
      near(story[4]!.matrix[4] - story[0]!.matrix[4], offset);
      for (const glyph of story) near(glyph.baselineY, story[0]!.baselineY);
      // The fixtures have different paragraph-mark metrics; absolute story Y
      // belongs to footer anchoring. Text paint and body placement stay intact.
      const unchanged = (items: typeof glyphs) => items.map(g => ({text: g.unicode, size: g.fontSize, font: g.fontName, color: g.color}));
      assert.deepEqual(unchanged(glyphs), unchanged(control));
      assert.deepEqual(glyphs.filter(g => g.baselineY >= 72 && g.baselineY <= 720), control.filter(g => g.baselineY >= 72 && g.baselineY <= 720));
    }
  });
  it(`merges, clears and resets ${kind} left tabs across formatted fields (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1441)}${tab(2883)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const split = run("A\tB", '<w:b/><w:color w:val="FF0000"/>') + run("C\tD", '<w:i/><w:color w:val="00FF00"/>');
    const paragraphs = [paragraph(split, "", "Child"), paragraph(run("E\tF")),
      paragraph(run("G\tH\tI"), tab(1441, "clear") + tab(2160), "Child"),
      paragraph(run("J\tK"), tab(1441, "clear") + tab(2883, "clear"), "Child"),
      paragraph(run("L\tM\tN"), tab(1440))];
    const glyphs = await convert(document(kind, paragraphs.join(""), styles), route);
    const glyph = (text: string) => glyphs.find(g => g.unicode === text)!;
    for (const [start, following, offset] of [["A", "B", 72.05], ["A", "D", 144.15], ["E", "F", 36], ["G", "H", 108], ["G", "I", 144.15], ["J", "K", 36], ["L", "M", 72], ["L", "N", 108]] as const)
      near(glyph(following).matrix[4] - glyph(start).matrix[4], offset);
    assert.equal(glyph("B").fontName, "Helvetica-Bold");
    assert.equal(glyph("C").fontName, "Helvetica-Oblique");
    assert.deepEqual(glyph("B").color, {r: 1, g: 0, b: 0});
    assert.deepEqual(glyph("C").color, {r: 0, g: 1, b: 0});
    near(glyph("C").matrix[4], glyph("B").matrix[4] + glyph("B").advanceWidth);
  });
}

for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"]) for (const defaults of [true, false])
it(`resolves ${kind} tabs from ${defaults ? "document defaults" : "the default paragraph style"} (${route})`, async () => {
  const properties = `<w:pPr><w:tabs>${tab(2880)}</w:tabs></w:pPr>`;
  const styles = defaults ? `<w:docDefaults><w:pPrDefault>${properties}</w:pPrDefault></w:docDefaults>` : `<w:style w:type="paragraph" w:styleId="Normal" w:default="1">${properties}</w:style>`;
  const glyphs = await convert(document(kind, paragraph(run("A\tZ")), styles), route);
  near(glyphs.find(g => g.unicode === "Z")!.matrix[4] - glyphs.find(g => g.unicode === "A")!.matrix[4], 144);
});
