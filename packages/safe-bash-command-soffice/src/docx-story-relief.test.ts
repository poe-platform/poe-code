import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-relief/wasm.json" with {type: "json"};

const bases = Object.fromEntries(await Promise.all(["header", "footer"].map(async story => [story, Object.fromEntries(readZipArchiveEntries(await readFile(new URL(`./fixtures/docx-story-relief/${story}.docx`, import.meta.url))))])));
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
  const base = bases[sample.story]!, part = `word/parity-${sample.story}.xml`;
  const family = {arial: "Arial", times: "Times New Roman", courier: "Courier New"}[sample.family];
  const xml = new TextDecoder().decode(base[part])
    .replaceAll('="Arial"', `="${family}"`)
    .replace('<w:color w:val="000000"/>', `${sample.effect === "plain" ? "" : `<w:${sample.effect}/>`}<w:color w:val="${sample.color}"/>`);
  return createStoredZipArchive({...base, [part]: new TextEncoder().encode(xml)});
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Target story glyph records only; body content and all twelve plain controls stay unchanged.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.filter(sample => sample.family === "arial" && sample.color === "000000"))
it(`paints ${sample.story} ${sample.family} ${sample.color} ${sample.effect} with font glyphs (${route})`, async () => {
  const pdf = await convert(input(sample), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const note = display.glyphs.filter(g => g.fontSize === 11 && g.unicode === "t");
  assert.equal(note.length, sample.effect === "plain" ? 8 : 16, "shadow uses font glyphs");
  assert.equal(display.paths.length, 0, "relief uses font rasterization");
  assert.equal(display.glyphs.filter(g => !note.includes(g)).map(g => g.unicode).join(""), "BODY marker");
  assert.equal(note.filter(g => g.actualText !== "").map(g => g.unicode).join(""), "tttttttt");
  assert.equal(page.extractText().split("tttttttt").length, 2, "one semantic text copy");
  for (const [i, glyph] of note.entries()) {
    const [font, size, color, origin] = sample.glyphs[i]! as [string, number, number[], number[]];
    assert.equal(glyph.fontName, font); assert.equal(glyph.fontSize, size);
    for (const [j, value] of Object.values(glyph.color).entries()) close(value, color[j]!, "color");
    close(glyph.matrix[4], origin[0]!, "paint origin");
    close(page.height - glyph.baselineY, origin[1]!, "baseline");
    assert.ok(glyph.outline?.segments.length);
    assert.equal(glyph.actualText === "", sample.effect !== "plain" && i < 8, "all shadows precede foreground");
    if (i < note.length - 8) assert.equal(glyph.charCode, note[i + 8]!.charCode, "same encoded glyph");
  }
});

function mixedStory(story: string, effect: string) {
  const runs = [
    ["tt", "Arial", 11, '000000', '<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>'],
    ["ff", "Times New Roman", 16, '3466A3', '<w:b/><w:i/>'],
    ["AA", "Courier New", 9, 'FFFFFF', '<w:b/>'],
    ["tt", "Arial", 12, '3466A3', '<w:i/><w:vertAlign w:val="superscript"/>'],
    ["ff", "Arial", 11, '3466A3', '<w:spacing w:val="-10"/><w:w w:val="80"/>'],
    ["AA", "Arial", 11, '000000', '<w:spacing w:val="20"/>']
  ] as const;
  const tag = story === "header" ? "hdr" : "ftr";
  const xml = `<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>${runs.map(([text, font, size, color, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>${effect ? `<w:${effect}/>` : ""}<w:color w:val="${color}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:${tag}>`;
  return createStoredZipArchive({...bases[story], [`word/parity-${story}.xml`]: new TextEncoder().encode(xml)});
}
for (const route of ["command", "sync"] as const)
for (const story of ["header", "footer"])
for (const effect of ["emboss", "imprint"])
it(`preserves mixed ${story} fonts, tracking and decoration geometry (${route}, ${effect})`, async () => {
  const plainPage = (await convert(mixedStory(story, ""), route)).getPage(0), plain = plainPage.evaluateDisplayList();
  const page = (await convert(mixedStory(story, effect), route)).getPage(0), display = page.evaluateDisplayList();
  const main = display.glyphs.filter(g => g.actualText !== ""), shadow = display.glyphs.filter(g => g.actualText === "");
  assert.equal(shadow.length, 12);
  assert.equal(main.length, plain.glyphs.length);
  assert.equal(page.extractText(), plainPage.extractText(), "one semantic copy with unchanged layout");
  for (const [i, glyph] of main.entries()) {
    const original = plain.glyphs[i]!;
    assert.equal(glyph.fontName, original.fontName); assert.equal(glyph.fontSize, original.fontSize);
    assert.deepEqual(glyph.matrix, original.matrix, "foreground origin and scale stay unchanged");
  }
  const notes = main.filter(g => story === "header" ? g.baselineY > 730 : g.baselineY < 70), offset = effect === "emboss" ? 0.3 : -0.3;
  for (const [i, glyph] of shadow.entries()) {
    const foreground = notes[i]!;
    assert.equal(glyph.fontName, foreground.fontName); assert.equal(glyph.fontSize, foreground.fontSize);
    assert.equal(glyph.charCode, foreground.charCode);
    close(glyph.matrix[4] - foreground.matrix[4], offset, "relief x offset");
    close(glyph.baselineY - foreground.baselineY, -offset, "relief y offset");
  }
  // Relief adds an offset underline, but all original decoration bounds remain.
  for (const path of plain.paths) assert.ok(display.paths.some(candidate => candidate.segments.length === path.segments.length
    && path.segments.every((segment, i) => Object.entries(segment).every(([key, value]) => {
      const actual = (candidate.segments[i]! as unknown as Record<string, unknown>)[key];
      return typeof value === "number" ? typeof actual === "number" && Math.abs(actual - value) < 0.0001 : actual === value;
    }))), "preserve decoration geometry");
});

for (const story of ["header", "footer"])
for (const failure of ["none", "storage failure", "cancel publication", "output limit"] as const)
it(`keeps ${story} relief storage bounded and output atomic: ${failure}`, async () => {
  const source = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(mixedStory(story, "imprint"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), original = source.slice(), saved = new TextEncoder().encode("previous PDF");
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
