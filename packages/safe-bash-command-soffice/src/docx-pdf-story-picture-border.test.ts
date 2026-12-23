import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-picture-border/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function source(story: string, mode: string) {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-picture-shadow/${story}.docx`, import.meta.url))));
  const path = `word/audit-${story === "alpha" ? "header" : story}.xml`;
  const width = mode === "half" ? 6350 : mode === "one" ? 12700 : mode === "zero" ? 0 : 38100;
  const color = ["half", "one", "three", "zero"].includes(mode) ? "000000" : "D02030";
  const line = mode.endsWith("plain") ? "" : mode === "empty" ? "<a:ln/>" : mode === "no-fill" ? '<a:ln w="38100"><a:noFill/></a:ln>'
    : `<a:ln w="${width}"><a:solidFill><a:srgbClr val="${color}">${mode === "transparent" ? '<a:alpha val="0"/>' : ""}</a:srgbClr></a:solidFill><a:prstDash val="${mode === "dashed" ? "dash" : "solid"}"/></a:ln>`;
  entries.set(path, encode(decode(entries.get(path)).replace("</pic:spPr>", `${line}</pic:spPr>`)));
  if (mode.startsWith("tight")) entries.set("word/document.xml", encode(decode(entries.get("word/document.xml")).replace('w:w="12240"', 'w:w="6400"')));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const story of ["header", "footer", "alpha"]) it(`paints ${story} picture borders on both PDF pages without changing text or source pixels`, async () => {
  const baselines = new Map<boolean, {bytes: Uint8Array; pages: PdfDisplayList[]}>();
  const cases = reference.cases.filter(sample => sample.story === story);
  // The 140pt content width still fits this line; dash and alpha import as
  // ordinary opaque borders. Exercise the same invariants in both stories.
  if (story === "footer") for (const mode of ["dashed", "transparent", "tightplain", "tightred"])
    cases.push({...cases.find(sample => sample.mode === (mode === "tightplain" ? "plain" : "red"))!, name: `story-border-footer-${mode}`, mode});
  for (const sample of cases) {
    const input = source(story, sample.mode), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = files.get("/source.pdf")!, pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 2);
    const pages = [pdf.getPage(0).evaluateDisplayList(), pdf.getPage(1).evaluateDisplayList()];
    const narrow = sample.mode.startsWith("tight");
    if (sample.mode.endsWith("plain")) baselines.set(narrow, {bytes, pages});
    const baseline = baselines.get(narrow)!;
    const pixels = decodePng([...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1]).data;
    for (const [index, display] of pages.entries()) {
      const size = pdf.getPage(index).getSize();
      assert.equal(size.height, 792);
      assert.ok(Math.abs(size.width - (narrow ? 320 : 612)) < 0.01, "page width rounded through hundredths of a millimeter");
      assert.deepEqual(display.glyphs, baseline.pages[index]!.glyphs, `${sample.name}: text and line positions`);
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      assert.deepEqual(image.decodedRgba, pixels, `${sample.name}: original colors and alpha hole`);
      // Direct DOCX text advances differ from Writer by fractions of a twip.
      for (const [i, value] of sample.matrix.entries()) assert.ok(Math.abs(image.matrix[i]! - value) <= 0.051, `${sample.name}: image matrix ${i}: ${image.matrix[i]} vs ${value}`);
      assert.equal(display.paths.length, sample.strokes.length, `${sample.name}: only four outer frame edges`);
      for (const [i, expected] of sample.strokes.entries()) {
        const path = display.paths[i]!, [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        const rect = [Math.min(start.x, end.x), Math.min(start.y, end.y), Math.max(start.x, end.x), Math.max(start.y, end.y)];
        for (let j = 0; j < 4; j++) assert.ok(Math.abs(rect[j]! - expected.rect[j]!) < 0.1, `${sample.name}: edge ${i}: ${rect} vs ${expected.rect}`);
        assert.equal(path.strokeWidth, expected.width);
        assert.equal(path.strokeAlpha, 1);
        for (const [j, value] of Object.values(path.strokeColor!).entries()) assert.ok(Math.abs(value - expected.color[j]!) < 1e-9);
      }
      for (const {x, y, rgba} of sample.probes) {
        const actual = pdf.getPage(index).renderToBitmap({dpi: 72, cropRect: {x, y, width: 1, height: 1}}).data;
        for (const [channel, value] of rgba.entries()) assert.ok(Math.abs(actual[channel]! - value) <= 1, `${sample.name}: pixel ${x},${y} channel ${channel}: ${actual[channel]} vs ${value}`);
      }
    }
    if (!sample.strokes.length) assert.deepEqual(bytes, baseline.bytes, `${sample.name}: no-border controls`);
    assert.deepEqual(input, original);
  }
});

for (const mode of ["command", "input limit", "output limit", "cancel", "publish"] as const) it(`keeps bordered story PDF IO bounded and publication atomic (${mode})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = source("footer", "red"), saved = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io});
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/source.pdf"));
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 4);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
