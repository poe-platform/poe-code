import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";
import { docxRunWidth } from "./docx-run-size.js";
import reference from "./fixtures/docx-story-boundaries/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM; no live reference runtime.
const sources = {
  header: await readFile(new URL("./fixtures/docx-story-boundaries/header.docx", import.meta.url)),
  footer: await readFile(new URL("./fixtures/docx-story-boundaries/footer.docx", import.meta.url))
};
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(sample.story === "header" ? sources.header : sources.footer);
  entries.set(`word/parity-${sample.story}.xml`, new TextEncoder().encode(sample.xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return [...pdf.getPage(0).evaluateDisplayList().glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  } finally {await fs.destroy();}
}


for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || ["story-untracked-boundary-13", "story-untracked-boundary-28", "story-untracked-boundary-15", "story-untracked-boundary-30"].includes(sample.id))
it(`rounds untracked story formatting portions: ${sample.id} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, expected[2]);
    const color = expected[3] as number[];
    [glyph.color.r, glyph.color.g, glyph.color.b].forEach((value, channel) => assert.ok(Math.abs(value - color[channel]!) < 0.001));
    const origin = expected[4] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});

for (const failure of ["limit", "cancel", "storage"] as const)
it(`preserves untracked story formatting source and output on ${failure}`, async t => {
  const input = fixture(reference.find(sample => sample.id === "story-untracked-boundary-13")!), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : {}
    });
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async", "file", "command"] as const)
for (const story of ["header", "footer"])
it(`joins equivalent story XML runs before rounding (${story}, ${route})`, async () => {
  const sample = reference.find(value => value.id === (story === "header" ? "story-untracked-boundary-13" : "story-untracked-boundary-28"))!;
  const glyphs = (await convert(fixture({...sample, xml: sample.xml.replace('w:val="FF0000"', 'w:val="000000"')}), route))
    .filter(glyph => glyph.unicode === "A");
  // Three Times 12pt A advances form one 26pt portion; neither 3 * 8.65
  // nor the individual glyph's integer PDF width determines the next origin.
  assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[0]!.matrix[4] - 26) < 0.0001);
});

it("rounds distinct styles and mixed sizes without changing the line band", () => {
  const lines = new DocxStoryLines(432, 200, 0, false, docxRunWidth, true);
  lines.add("AAA", {fontFamily: "Times New Roman", size: 12});
  lines.add("A", {fontFamily: "Times New Roman", size: 9, italic: true});
  lines.add("A", {fontFamily: "Arial", size: 12, bold: true});
  lines.add("A", {fontFamily: "Courier", size: 12});
  lines.endLine();
  // Original hmtx: 26.001953125, 5.49755859375, 8.666015625.
  assert.deepEqual(lines.lines[0]!.runs.map(run => Math.round(run.x * 100) / 100), [0, 26, 31.5, 40.15]);
  assert.equal(lines.lines.length, 1);
});

for (const anchor of ["tab", "image", "justification"] as const)
it(`preserves story ${anchor} geometry`, () => {
  const layout = (pageStory: boolean) => {
    const lines = new DocxStoryLines<string>(100, 200, 0, false, docxRunWidth, pageStory);
    lines.alignment = anchor === "justification" ? "both" : "left";
    lines.add("A A", {fontFamily: "Times New Roman", size: 12});
    if (anchor === "tab") lines.tab({});
    if (anchor === "image") lines.addImage("image", 10, 10);
    lines.add("A", {fontFamily: "Times New Roman", size: 12, color: "FF0000"});
    lines.endLine(undefined, anchor === "justification");
    return lines.lines;
  };
  assert.deepEqual(layout(true), layout(false));
});
