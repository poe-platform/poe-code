import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { OfficeXml } from "./retained-office-xml.js";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createSofficeCommand } from "./index.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { docxRunFont } from "./docx-run-font.js";
import wjReference from "./fixtures/docx-story-word-joiner/reference.json" with {type: "json"};
import feffReference from "./fixtures/docx-story-feff/reference.json" with {type: "json"};

const references = [
  {control: "\u2060", directory: "docx-story-word-joiner", reference: wjReference},
  {control: "\ufeff", directory: "docx-story-feff", reference: feffReference}
];

// Recorded actual Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: original wide/narrow stories
// and separate/colored WJ and literal FEFF runs. Only colored target text is compared;
// the endnote prefix and its absolute vertical placement are separate behavior.
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.b !== g.color.r || g.color.g !== g.color.r);
  } finally {await fs.destroy();}
}

function check(glyphs: Awaited<ReturnType<typeof convert>>, sample: typeof wjReference[number]) {
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines.map(line => line.trimEnd()));
  const visible = glyphs.filter(g => g.unicode !== " "), expected = sample.glyphs.filter(g => g[0] !== " ");
  assert.equal(visible.length, expected.length);
  visible.forEach((g, index) => {
    const e = expected[index]! as [string, string, number, number, number, number, number, number];
    assert.equal(g.unicode, e[0]);
    assert.equal(g.fontName.split("+").at(-1), e[1]);
    assert.equal(g.fontSize, e[2]);
    assert.ok(Math.abs(g.matrix[4] - e[3]) < 0.06, `${sample.file}: ${g.unicode} x=${g.matrix[4]}, expected ${e[3]}`);
    for (const [actual, value] of [[g.color.r, e[5]], [g.color.g, e[6]], [g.color.b, e[7]]] as const) assert.ok(Math.abs(actual - value) < 0.001);
  });
}

for (const {control, directory, reference} of references) {
  for (const route of ["command", "sync"] as const) for (const sample of reference)
  it(`joins story hyphens through U+${control.codePointAt(0)!.toString(16).toUpperCase()}: ${sample.file} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.file}`, import.meta.url)));
    check(await convert(input, route), sample);
  });

  for (const route of ["async", "file"] as const) it(`exports story U+${control.codePointAt(0)!.toString(16).toUpperCase()} through ${route}`, async () => {
    const sample = reference.find(s => s.story === "endnote" && s.font === "Arial" && s.mode === "colored")!;
    check(await convert(new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.file}`, import.meta.url))), route), sample);
  });

  for (const split of [false, true]) it(`keeps U+${control.codePointAt(0)!.toString(16).toUpperCase()} across styled character chunks (${split})`, () => {
    const content = new DocxStoryContent(85, 200), style = {size: 12, fontFamily: docxRunFont("Courier New")};
    const text = `${control}Keep Alpha-${control}${control}Beta${control}`;
    for (const [index, char] of [...text].entries()) content.add(char, split ? {...style, color: index < 14 ? "ff0000" : "0000ff"} : style);
    content.endLine();
    content.add("Reset", style); content.endLine();
    const lines = renderDocxStory(content.parts, 85, 200, 1, 1);
    assert.deepEqual(lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep", "Alpha-Beta", "Reset"]);
    assert.equal(content.parts.map(part => "text" in part ? part.text : "").join(""), text + "\nReset\n");
    if (split) assert.equal(lines[1]!.runs.filter(run => "text" in run && run.color === "0000ff").map(run => "text" in run ? run.text : "").join(""), "Beta");
  });

  it(`keeps kerned U+${control.codePointAt(0)!.toString(16).toUpperCase()} story paragraphs and tab fields on the ordinary layout path`, () => {
    const style = {size: 12, fontFamily: docxRunFont("Courier New"), autoKerning: true};
    const lines = new DocxStoryLines(85, 200);
    lines.addParagraphText(`Keep Alpha-${control}Beta`, style); lines.endParagraph(new AbortController().signal);
    assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep", "Alpha-Beta"]);
    const render = (text: string) => renderDocxStory([{alignment: "left", tabStops: [{position: 180, alignment: "right"}]}, {text, ...style}, {text: "\n", paragraphEnd: true}], 504, 200, 1, 1);
    assert.deepEqual(render(`\tKeep Alpha-${control}Beta`).map(line => line.runs.map(run => run.x)), render("\tKeep Alpha-\u200bBeta").map(line => line.runs.map(run => run.x)));
  });

  it(`preserves literal U+${control.codePointAt(0)!.toString(16).toUpperCase()} at the start of a styled paragraph chunk`, () => {
    const lines = new DocxStoryLines(85, 200), style = {size: 12, fontFamily: docxRunFont("Courier New"), autoKerning: true};
    lines.addParagraphText("Keep Alpha-", style);
    lines.addParagraphText(control, {...style, color: "ff0000"});
    lines.addParagraphText("Beta", style);
    lines.endParagraph(new AbortController().signal);
    assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["Keep", "Alpha-Beta"]);
  });

  it(`keeps physical story height limits with U+${control.codePointAt(0)!.toString(16).toUpperCase()}`, () => {
    const lines = new DocxStoryLines(85, 15);
    assert.throws(() => {lines.add(`Keep Alpha-${control}Beta`, {size: 12, fontFamily: docxRunFont("Courier New")}); lines.endLine();}, /does not fit/);
  });

  for (const route of ["sync", "file"] as const) for (const story of ["header", "footer", "footnote", "endnote"])
  it(`decodes U+${control.codePointAt(0)!.toString(16).toUpperCase()} across UTF-8 storage chunks and retains editable ${story} (${route})`, async t => {
    const sample = reference.find(s => s.story === story && s.font === "Courier New" && s.mode === "colored")!;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.file}`, import.meta.url)));
    const stream = RetainedOfficeBlocks.prototype.streamBlock, retain = OfficeXml.prototype.retain;
    const read = PagedStorage.prototype.read, close = PagedStorage.prototype.close;
    const opened = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
    let split = false;
    t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
      for await (const bytes of stream.call(this, ...args)) {
        if (bytes.includes(new TextEncoder().encode(control)[0]!)) split = true;
        for (const byte of bytes) yield Uint8Array.of(byte);
      }
    });
    t.mock.method(OfficeXml.prototype, "retain", async function(this: OfficeXml, ...args: Parameters<typeof retain>) {
      const xml = this.xml;
      Object.defineProperty(this, "xml", {value: {...xml, async *read(...args: Parameters<typeof xml.read>) {
        for await (const bytes of xml.read(...args)) {
          if (bytes.includes(new TextEncoder().encode(control)[0]!)) {split = true; for (const byte of bytes) yield Uint8Array.of(byte);}
          else yield bytes;
        }
      }}});
      return retain.call(this, ...args);
    });
    t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
      opened.add(this); assert.ok(length <= 16384); return read.call(this, position, length);
    });
    t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {closed.add(this); return close.call(this);});
    check(await convert(input, route), sample);
    if (route === "file") {
      assert.ok(split); assert.ok(opened.size);
      for (const storage of opened) assert.ok(closed.has(storage));
    }
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "docx", "--outdir", "/editable", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const retained = readZipArchiveEntries(files.get("/editable/input.docx")!);
    for (const [name, bytes] of readZipArchiveEntries(input)) assert.deepEqual(retained.get(name), bytes);
  });

  for (const failure of ["input", "output", "cancel", "storage"] as const)
  it(`keeps story U+${control.codePointAt(0)!.toString(16).toUpperCase()} output atomic and cleans up on ${failure}`, async t => {
    const sample = reference.find(s => s.story === "endnote" && s.font === "Arial" && s.mode === "colored")!;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${directory}/${sample.file}`, import.meta.url)));
    const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
        const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    const previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
    const write = PagedStorage.prototype.write;
    let injected = false;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 65536);
      if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
        injected = true;
        if (failure === "cancel") controller.abort();
        if (failure === "storage") throw new Error("font storage failed");
      }
      return write.call(this, position, bytes);
    });
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const operation = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(async () => operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
      if (failure !== "input") assert.ok(injected);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      assert.equal(scratch.size, 0);
    } finally {await fs.destroy();}
  });
}
