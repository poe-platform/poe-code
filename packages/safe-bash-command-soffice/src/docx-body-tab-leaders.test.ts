import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const tab = (position = 2880, alignment = "left", leader = "hyphen") => `<w:tab w:val="${alignment}" w:pos="${position}" w:leader="${leader}"/>`;
const run = (text: string, font = "Arial") => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/></w:rPr><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r>`;
const paragraph = (runs: string, stops = "", style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:tabs>${stops}</w:tabs><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${runs}</w:p>`;
const document = (body: string, styles = "") => createStoredZipArchive({
  "word/document.xml": encode(`<w:document ${ns}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
});
const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number, tolerance = 0.011) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// Recorded Matbee LibreOffice WASM 2.7.2 controls: 12pt, 144pt stop,
// 90pt left margin, Alpha<TAB>Beta. Courier-right dot's existing rounding
// boundary is separate; its current ten dots must not change here.
for (const route of ["sync", "file"] as const) for (const [font, alignment, count, dotCount, beta, y] of [
  ["Arial", "left", 28, 33, 234, 708.75],
  ["Arial", "right", 22, 26, 209.316, 708.75],
  ["Courier New", "left", 15, 15, 234, 710],
  ["Courier New", "right", 11, 10, 205.2, 710]
] as const) it(`fills ${font} ${alignment} body tabs with hyphens/middle dots and preserves none/dot controls (${route})`, async () => {
  const plain = await convert(document(paragraph(run("Alpha\tBeta", font), tab(2880, alignment, "none"))), route);
  for (const [leader, character, expected] of [["hyphen", "-", count], ["middleDot", "·", count], ["dot", ".", dotCount]] as const) {
    const glyphs = await convert(document(paragraph(run("Alpha\tBeta", font), tab(2880, alignment, leader))), route);
    const fill = glyphs.filter(g => g.unicode === character), words = glyphs.filter(g => g.unicode !== character);
    assert.equal(fill.length, expected);
    const appearance = (items: typeof glyphs) => items.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color, g.baselineY]);
    assert.deepEqual(appearance(words), appearance(plain));
    assert.equal(words.map(g => g.unicode).join(""), "AlphaBeta");
    near(words[0]!.matrix[4], 90); near(words[5]!.matrix[4], beta); near(words[0]!.baselineY, y);
    const gapStart = words[4]!.matrix[4] + words[4]!.advanceWidth, gapEnd = words[5]!.matrix[4];
    for (const glyph of fill) {
      assert.equal(glyph.fontName, font === "Arial" ? "LiberationSans" : "LiberationMono");
      assert.equal(glyph.fontSize, 12); assert.equal(glyph.baselineY, words[0]!.baselineY);
      assert.deepEqual(glyph.color, words[0]!.color);
      assert.ok(glyph.matrix[4] >= gapStart - 0.011 && glyph.matrix[4] + glyph.advanceWidth <= gapEnd + 0.011);
    }
    const last = fill.at(-1)!;
    assert.ok(gapEnd - last.matrix[4] - last.advanceWidth < last.advanceWidth + 0.011);
    if (leader === "middleDot") for (let index = 1; index < fill.length; index++)
      near(fill[index]!.matrix[4] - fill[index - 1]!.matrix[4], (gapEnd - gapStart) / expected);
  }
});

for (const route of routes) for (const [leader, character] of [["hyphen", "-"], ["middleDot", "·"]] as const) it(`inherits ${leader} stops and resets adjacent none/dot stops without leakage (${route})`, async () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${tab(1440, "left", leader)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  const body = paragraph(run("A\tB"), "", "Child")
    + paragraph(run("C\tD"), tab(1440, "left", "none"), "Child")
    + paragraph(run("E\tF"), tab(1440, "clear"), "Child")
    + paragraph(run("G\tH\tI\tJ"), tab(1440, "left", leader) + tab(2880, "left", "dot") + tab(4320, "left", "none"))
    + paragraph(run("K\tL"));
  const glyphs = await convert(document(body, styles), route);
  for (const [first, last, offset, fillCharacter] of [["A", "B", 72, character], ["C", "D", 72, ""], ["E", "F", 36, ""], ["G", "H", 72, character], ["H", "I", 72, "."], ["I", "J", 72, ""], ["K", "L", 36, ""]] as const) {
    const start = glyphs.find(g => g.unicode === first)!, end = glyphs.find(g => g.unicode === last)!;
    near(end.matrix[4] - start.matrix[4], offset);
    const fill = glyphs.filter(g => g.baselineY === start.baselineY && g.matrix[4] > start.matrix[4] && g.matrix[4] < end.matrix[4]);
    assert.equal(fill.length > 0, !!fillCharacter);
    assert.ok(fill.every(g => g.unicode === fillCharacter));
  }
});

for (const failure of ["none", "input limit", "output limit", "storage", "cancel publication", "too many stops"] as const) it(`keeps middle-dot conversion bounded and atomic on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  let largestRead = 0, largestWrite = 0, painted = false, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).endsWith(" Tc\n")) {
      painted = true;
      await this.prepare();
      if (failure === "storage") throw new Error("middle-dot storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    const input = document(paragraph(run("Alpha\tBeta"), Array.from({length: failure === "too many stops" ? 65 : 1}, (_, i) => tab(2880 + i, "left", "middleDot")).join("")));
    const previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, RangeError);
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit" && failure !== "too many stops") {
      assert.ok(painted, "middle-dot painting reached");
      assert.ok(opened > 0, "caller-owned storage used");
    }
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
