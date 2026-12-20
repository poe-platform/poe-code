import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-cell-relief/wasm.json" with {type: "json"};

const base = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-cell-relief/plain.docx", import.meta.url))));
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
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
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 0.0001, `${label}: ${actual}, expected ${expected}`);
}
function input(sample: (typeof reference)[number]) {
  const part = "word/document.xml";
  const family = {arial: "Arial", times: "Times New Roman", courier: "Courier New"}[sample.family];
  const xml = new TextDecoder().decode(base[part])
    .replaceAll('="Arial"', `="${family}"`)
    .replace('<w:color w:val="000000"/>', `${sample.effect === "plain" ? "" : `<w:${sample.effect}/>`}<w:color w:val="${sample.color}"/>`);
  return createStoredZipArchive({...base, [part]: new TextEncoder().encode(xml)});
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Target cell glyph records only; the independently corrected cell origin stays unchanged.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.filter(sample => sample.family === "arial" && sample.color === "000000"))
it(`paints cell ${sample.family} ${sample.color} ${sample.effect} with font glyphs (${route})`, async () => {
  const pdf = await convert(input(sample), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const note = display.glyphs.filter(g => g.fontSize === 11 && g.unicode === "t");
  assert.equal(note.length, sample.effect === "plain" ? 1 : 2, "shadow uses font glyphs");
  assert.equal(display.paths.length, 0, "relief uses font rasterization");
  assert.equal(note.filter(g => g.actualText !== "").map(g => g.unicode).join(""), "t");
  assert.equal(page.extractText().split("t").length, 2, "one semantic text copy");
  for (const [i, glyph] of note.entries()) {
    const [font, size, color, origin] = sample.glyphs[i]! as [string, number, number[], number[]];
    assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
    for (const [j, value] of Object.values(glyph.color).entries()) close(value, color[j]!, "color");
    close(glyph.matrix[4], origin[0]!, "paint origin");
    close(page.height - glyph.baselineY, origin[1]!, "baseline");
    assert.ok(glyph.outline?.segments.length);
    assert.equal(glyph.actualText === "", sample.effect !== "plain" && i < 1, "all shadows precede foreground");
    if (i < note.length - 1) assert.equal(glyph.charCode, note[i + 1]!.charCode, "same encoded glyph");
  }
});

function mixedCell(effect: string, direction = "") {
  const runs = [
    ["tt", "Arial", 11, '000000', '<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>'],
    ["ff", "Times New Roman", 16, '3466A3', '<w:b/><w:i/>'],
    ["AA", "Courier New", 9, 'FFFFFF', '<w:b/>'],
    ["tt", "Arial", 12, '3466A3', '<w:i/><w:vertAlign w:val="superscript"/>'],
    ["ff", "Arial", 11, '3466A3', '<w:spacing w:val="-10"/><w:w w:val="80"/>'],
    ["AA", "Arial", 11, '000000', '<w:spacing w:val="20"/>']
  ] as const;
  const xml = new TextDecoder().decode(base["word/document.xml"]);
  const start = xml.indexOf("<w:r>"), end = xml.indexOf("</w:r>", start) + "</w:r>".length;
  const runsXml = runs.map(([text, font, size, color, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>${effect ? `<w:${effect}/>` : ""}<w:color w:val="${color}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("");
  const document = (xml.slice(0, start) + runsXml + xml.slice(end)).replace("<w:tcPr>", `<w:tcPr>${direction ? `<w:textDirection w:val="${direction}"/>` : ""}`);
  return createStoredZipArchive({...base, "word/document.xml": new TextEncoder().encode(document)});
}
for (const route of ["command", "sync"] as const)
for (const direction of ["", "tbRl", "btLr"])
for (const effect of ["emboss", "imprint"])
it(`preserves mixed cell ${direction} fonts, tracking and decoration geometry (${route}, ${effect})`, async () => {
  const plainPage = (await convert(mixedCell("", direction), route)).getPage(0), plain = plainPage.evaluateDisplayList();
  const page = (await convert(mixedCell(effect, direction), route)).getPage(0), display = page.evaluateDisplayList();
  const main = display.glyphs.filter(g => g.actualText !== ""), shadow = display.glyphs.filter(g => g.actualText === "");
  assert.equal(shadow.length, 12);
  assert.equal(main.length, plain.glyphs.length);
  assert.equal(page.extractText(), plainPage.extractText(), "one semantic copy with unchanged layout");
  for (const [i, glyph] of main.entries()) {
    const original = plain.glyphs[i]!;
    assert.equal(glyph.fontName, original.fontName); assert.equal(glyph.fontSize, original.fontSize);
    for (const [j, value] of glyph.matrix.entries()) close(value, original.matrix[j]!, "foreground origin and scale stay unchanged");
  }
  const notes = main, offset = effect === "emboss" ? 0.3 : -0.3;
  for (const [i, glyph] of shadow.entries()) {
    const foreground = notes[i]!;
    assert.equal(glyph.fontName, foreground.fontName); assert.equal(glyph.fontSize, foreground.fontSize);
    assert.equal(glyph.charCode, foreground.charCode);
    close(glyph.matrix[4] - foreground.matrix[4], direction === "tbRl" ? -offset : offset, "relief x offset");
    close(glyph.baselineY - foreground.baselineY, direction === "btLr" ? offset : -offset, "relief y offset");
  }
  // Ordinary horizontal underlines use the 0.1pt paint origin and twip endpoints;
  // relief underlines retain the layout origin and unrounded width.
  for (const path of plain.paths) {
    const deviceUnderline = !direction && path.segments.every(segment => (segment.kind === "move" || segment.kind === "line") && segment.y < main[0]!.baselineY);
    assert.ok(display.paths.some(candidate => candidate.segments.length === path.segments.length
    && path.segments.every((segment, i) => Object.entries(segment).every(([key, value]) => {
      const actual = (candidate.segments[i]! as unknown as Record<string, unknown>)[key];
      return typeof value === "number" ? typeof actual === "number" && Math.abs(actual + (deviceUnderline && key === "x" ? 0.1 : 0) - value) < (deviceUnderline && key === "x" && segment.kind === "line" ? 0.025 : 0.0001) : actual === value;
    }))), "preserve decoration geometry");
  }
});

for (const failure of ["none", "storage failure", "cancel publication", "output limit"] as const)
it(`keeps cell relief storage bounded and output atomic: ${failure}`, async () => {
  const source = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(mixedCell("imprint"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), original = source.slice(), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage failure") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const run = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none") {
      assert.equal((await run()).exitCode, 0); assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(run, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
