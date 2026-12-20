import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position: number, alignment = "left", leader = "dot") => `<w:tab w:val="${alignment}" w:pos="${position}" w:leader="${leader}"/>`;
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs></w:pPr>${runs}</w:p>`;
function document(kind: string, story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph(run("zzzz"))}<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgMar w:left="1800" w:right="1440" w:top="1440" w:bottom="1440" w:header="480" w:footer="600"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${story}</w:${kind === "header" ? "hdr" : "ftr"}>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="22"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`)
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
  it(`paints supplied ${kind} dotted leaders without changing source glyphs or body layout (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-story-tabs-${kind}-dots.docx`, import.meta.url)));
    const glyphs = await convert(input, route);
    const control = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-tabs/docx-rtf-${kind}-tab-stop-default.docx`, import.meta.url))), route);
    const story = glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
    const defaultStory = control.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
    const dots = story.filter(g => g.unicode === "."), text = story.filter(g => g.unicode !== ".");
    assert.equal(text.map(g => g.unicode).join(""), "LeftRight");
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: 37 dots;
    // Left X90.1pt, Right X234.1pt. Absolute story Y is outside this contract.
    assert.equal(dots.length, 37);
    near(text[4]!.matrix[4] - text[0]!.matrix[4], 144);
    near(defaultStory[4]!.matrix[4] - defaultStory[0]!.matrix[4], 36);
    const appearance = (items: typeof glyphs) => items.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, y: g.baselineY}));
    assert.deepEqual(appearance(text), appearance(defaultStory));
    for (const dot of dots) {
      // The fixture authors Arial, rendered by the bundled compatible face.
      assert.equal(dot.fontName, "LiberationSans");
      assert.equal(dot.fontSize, text[0]!.fontSize);
      assert.deepEqual(dot.color, text[0]!.color);
      assert.equal(dot.baselineY, text[0]!.baselineY);
      assert.ok(dot.matrix[4] >= text[3]!.matrix[4] + text[3]!.advanceWidth - 0.011);
      assert.ok(dot.matrix[4] + dot.advanceWidth <= text[4]!.matrix[4] + 0.011);
    }
    const body = (items: typeof glyphs) => items.filter(g => g.baselineY >= 72 && g.baselineY <= 720).map(g => ({text: g.unicode, matrix: g.matrix, advance: g.advanceWidth}));
    assert.deepEqual(body(glyphs), body(control));
  });

  it(`resolves ${kind} dotted leader inheritance, clear, none reset and successive stops (${route})`, async () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
    const story = paragraph(run("A\tB"), "", "Child")
      + paragraph(run("C\tD"), tab(1440, "left", "none"), "Child")
      + paragraph(run("E\tF"), tab(1440, "clear"), "Child")
      + paragraph(run("G\tH"))
      + paragraph(run("I\tJ\tK\tL"), tab(1440) + tab(2880, "left", "none") + tab(4320));
    const glyphs = await convert(document(kind, story, styles), route);
    const text = glyphs.filter(g => g.unicode !== ".");
    const glyph = (char: string) => text.find(g => g.unicode === char)!;
    for (const [start, end, offset, dotted] of [["A", "B", 72, true], ["C", "D", 72, false], ["E", "F", 36, false], ["G", "H", 36, false], ["I", "J", 72, true], ["J", "K", 72, false], ["K", "L", 72, true]] as const) {
      const first = glyph(start), last = glyph(end);
      near(last.matrix[4] - first.matrix[4], offset);
      const dots = glyphs.filter(g => g.unicode === "." && g.baselineY === first.baselineY && g.matrix[4] >= first.matrix[4] && g.matrix[4] < last.matrix[4]);
      assert.equal(dots.length > 0, dotted);
      for (const dot of dots) {
        assert.ok(dot.matrix[4] >= first.matrix[4] + first.advanceWidth - 0.011);
        assert.ok(dot.matrix[4] + dot.advanceWidth <= last.matrix[4] + 0.011);
      }
    }
  });

  it(`uses ${kind} tab formatting and complete split fields for dotted aligned stops (${route})`, async () => {
    for (const alignment of ["left", "right", "center", "decimal"]) {
      const runs = run("A") + run("\t", '<w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/><w:b/><w:color w:val="FF0000"/>')
        + run("B", '<w:b/>') + run("C.2", '<w:i/><w:color w:val="00FF00"/>');
      const dotted = await convert(document(kind, paragraph(runs, tab(2880, alignment))), route);
      const plain = await convert(document(kind, paragraph(runs, tab(2880, alignment, "none"))), route);
      const first = dotted.find(g => g.unicode === "A")!, field = dotted.filter(g => "BC.2".includes(g.unicode) && g.matrix[4] >= dotted.find(g => g.unicode === "B")!.matrix[4]);
      const dots = dotted.filter(g => g.unicode === "." && g.matrix[4] < field[0]!.matrix[4]);
      assert.ok(dots.length > 5);
      // The larger leader font affects vertical metrics; compare horizontal placement
      // and source paint here, leaving absolute story Y to its separate contract.
      const visible = (items: typeof plain) => items.map(g => ({text: g.unicode, x: g.matrix[4], advance: g.advanceWidth, font: g.fontName, size: g.fontSize, color: g.color}));
      assert.deepEqual(visible(dotted.filter(g => !dots.includes(g))), visible(plain));
      const end = field.at(-1)!.matrix[4] + field.at(-1)!.advanceWidth;
      const anchor = alignment === "right" ? end : alignment === "center" ? (field[0]!.matrix[4] + end) / 2 : alignment === "decimal" ? field.find(g => g.unicode === ".")!.matrix[4] : field[0]!.matrix[4];
      near(anchor - first.matrix[4], 144);
      for (const dot of dots) {
        assert.equal(dot.fontName, "LiberationMono-Bold");
        assert.equal(dot.fontSize, 18);
        assert.deepEqual(dot.color, {r: 1, g: 0, b: 0});
        assert.ok(dot.matrix[4] >= first.matrix[4] + first.advanceWidth - 0.011);
        assert.ok(dot.matrix[4] + dot.advanceWidth <= field[0]!.matrix[4] + 0.011);
      }
    }
  });

  it(`bounds ${kind} dots to the available gap and leaves sub-glyph gaps empty (${route})`, async () => {
    for (const stop of [160, 20000]) {
      const runs = run("A") + run("\t", '<w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/>') + run("B");
      const dotted = await convert(document(kind, paragraph(runs, tab(stop))), route);
      const plain = await convert(document(kind, paragraph(runs, tab(stop, "left", "none"))), route);
      const dots = dotted.filter(g => g.unicode === ".");
      assert.equal(dots.length > 0, stop === 20000);
      assert.ok(dots.every(g => g.matrix[4] >= 90 && g.matrix[4] + g.advanceWidth <= 540.011));
      assert.deepEqual(dotted.filter(g => g.unicode !== ".").map(g => [g.unicode, g.matrix[4]]), plain.map(g => [g.unicode, g.matrix[4]]));
    }
  });
}

for (const kind of ["header", "footer"]) for (const failure of ["output limit", "cancel publication", "too many stops"] as const)
it(`preserves dotted-tabbed ${kind} source and existing PDF on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    const input = document(kind, paragraph(run("Left\tRight"), Array.from({length: failure === "too many stops" ? 65 : 1}, (_, index) => tab(2880 + index, "left", "dot")).join("")));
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
