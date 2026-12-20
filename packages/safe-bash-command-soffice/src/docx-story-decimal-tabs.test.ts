import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "decimal", leader = "none") => `<w:tab w:val="${alignment}" w:pos="${position}" w:leader="${leader}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="22"/><w:kern w:val="0"/>${properties}</w:rPr><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs></w:pPr>${runs}</w:p>`;
function document(kind: string, story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph(run("zzzz"))}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgMar w:left="1800" w:right="1440" w:top="1440" w:bottom="1440" w:header="480" w:footer="600"/></w:sectPr></w:body></w:document>`),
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
  it(`places supplied ${kind} decimal tabs relative to the story origin (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-decimal.docx`, import.meta.url)));
    const glyphs = await convert(input, route);
    const story = glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
    assert.equal(story.map(g => g.unicode).join(""), "Left123.45");
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: Left X90.1; 123.45 X214.1; decimal point X234.1.
    assert.ok(Math.abs(story[4]!.matrix[4] - story[0]!.matrix[4] - 124) < 0.16);
    const control = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-${kind}-tab-stop-default.docx`, import.meta.url))), route);
    const defaultStory = control.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
    near(defaultStory[4]!.matrix[4] - defaultStory[0]!.matrix[4], 36);
    const appearance = (items: typeof glyphs) => items.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, y: g.baselineY}));
    assert.deepEqual(appearance(story.slice(0, 4)), appearance(defaultStory.slice(0, 4)));
    for (const glyph of story) {
      assert.equal(glyph.fontName, defaultStory[0]!.fontName);
      assert.equal(glyph.fontSize, defaultStory[0]!.fontSize);
      assert.deepEqual(glyph.color, defaultStory[0]!.color);
      assert.equal(glyph.baselineY, defaultStory[0]!.baselineY);
    }
    const body = (items: typeof glyphs) => items.filter(g => g.baselineY >= 72 && g.baselineY <= 720).map(g => ({text: g.unicode, matrix: g.matrix, advance: g.advanceWidth}));
    assert.deepEqual(body(glyphs), body(control));
    near(story.find(g => g.unicode === ".")!.matrix[4] - story[0]!.matrix[4], 144);
  });
  it(`measures complete formatted ${kind} fields and resolves inherited, cleared and reset decimal tabs (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440)}${tab(2880)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const split = run("a\tB", '<w:b/><w:color w:val="FF0000"/>') + run("C.2\tD.3", '<w:i/><w:color w:val="00FF00"/>');
    const paragraphs = [paragraph(split, "", "Child"), paragraph(run("e\tF")),
      paragraph(run("g\tH.4\tI.5"), tab(1440, "clear") + tab(2160), "Child"),
      paragraph(run("j\tK"), tab(1440, "clear") + tab(2880, "clear"), "Child"),
      paragraph(run("l\tM.6\tN"), tab(1440)),
      paragraph(run("o\tP"), tab(1440, "left"), "Child")];
    const glyphs = await convert(document(kind, paragraphs.join(""), styles), route);
    const glyph = (text: string) => glyphs.find(g => g.unicode === text)!;
    for (const [start, last, offset] of [["a", "C", 72], ["a", "D", 144], ["g", "H", 108], ["g", "I", 144], ["l", "M", 72]] as const)
      near(glyph(last).matrix[4] + glyph(last).advanceWidth - glyph(start).matrix[4], offset);
    for (const [start, following, offset] of [["e", "F", 36], ["j", "K", 36], ["l", "N", 108], ["o", "P", 72]] as const)
      near(glyph(following).matrix[4] - glyph(start).matrix[4], offset);
    assert.equal(glyph("B").fontName, "Helvetica-Bold");
    assert.equal(glyph("C").fontName, "Helvetica-Oblique");
    assert.deepEqual(glyph("B").color, {r: 1, g: 0, b: 0});
    assert.deepEqual(glyph("C").color, {r: 0, g: 1, b: 0});
    near(glyph("C").matrix[4], glyph("B").matrix[4] + glyph("B").advanceWidth);
  });
  it(`fills only the available ${kind} decimal-tab gap with dots (${route})`, async () => {
    const plain = await convert(document(kind, paragraph(run("Left\t123.45"), tab(2880))), route);
    const dotted = await convert(document(kind, paragraph(run("Left\t123.45"), tab(2880, "decimal", "dot"))), route);
    const number = dotted.find(g => g.unicode === "1")!;
    const dots = dotted.filter(g => g.unicode === "." && g.matrix[4] < number.matrix[4]);
    assert.ok(dots.length > 10);
    const visible = (items: typeof plain) => items.map(g => ({text: g.unicode, matrix: g.matrix, advance: g.advanceWidth, font: g.fontName, size: g.fontSize, color: g.color}));
    assert.deepEqual(visible(dotted.filter(g => !dots.includes(g))), visible(plain));
    const start = dotted.find(g => g.unicode === "L")!, preceding = dotted.find(g => g.unicode === "t")!;
    for (const dot of dots) {
      assert.equal(dot.baselineY, start.baselineY);
      assert.ok(dot.matrix[4] >= preceding.matrix[4] + preceding.advanceWidth - 0.011);
      assert.ok(dot.matrix[4] + dot.advanceWidth <= number.matrix[4] + 0.011);
    }
  });
  it(`includes page fields and stops measurement at breaks in ${kind} decimal tabs (${route})`, async () => {
    const text = run("A\t") + '<w:fldSimple w:instr="PAGE"><w:r><w:t>999</w:t></w:r></w:fldSimple>' + run("B") + '<w:r><w:br/><w:t>C</w:t><w:tab/><w:t>D</w:t></w:r>';
    const glyphs = await convert(document(kind, paragraph(text, tab(2880))), route);
    const glyph = (text: string) => glyphs.find(g => g.unicode === text)!;
    near(glyph("B").matrix[4] + glyph("B").advanceWidth - glyph("A").matrix[4], 144);
    near(glyph("D").matrix[4] + glyph("D").advanceWidth - glyph("C").matrix[4], 144);
    near(glyph("B").matrix[4], glyph("1").matrix[4] + glyph("1").advanceWidth);
  });
}

for (const route of ["command", "sync"] as const) for (const kind of ["header", "footer"]) for (const defaults of [true, false])
it(`resolves ${kind} decimal tabs from ${defaults ? "document defaults" : "the default paragraph style"} (${route})`, async () => {
  const properties = `<w:pPr><w:tabs>${tab(2880)}</w:tabs></w:pPr>`;
  const styles = defaults ? `<w:docDefaults><w:pPrDefault>${properties}</w:pPrDefault></w:docDefaults>` : `<w:style w:type="paragraph" w:styleId="Normal" w:default="1">${properties}</w:style>`;
  const glyphs = await convert(document(kind, paragraph(run("A\tZ")), styles), route);
  const last = glyphs.find(g => g.unicode === "Z")!;
  near(last.matrix[4] + last.advanceWidth - glyphs.find(g => g.unicode === "A")!.matrix[4], 144);
});

for (const kind of ["header", "footer"]) for (const failure of ["output limit", "cancel publication", "too many stops"] as const)
it(`preserves decimal-tabbed ${kind} source and existing PDF on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    const input = document(kind, paragraph(run("Left\tRight"), Array.from({length: failure === "too many stops" ? 65 : 1}, (_, index) => tab(2880 + index, "decimal", "dot")).join("")));
    const previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "output limit") await assert.rejects(operation, RangeError);
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
