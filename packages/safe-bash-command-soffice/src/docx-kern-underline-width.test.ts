import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const run = (text: string, family: string, kern: number | undefined, kind = "none", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>${kern === undefined ? "" : `<w:kern w:val="${kern}"/>`}<w:u w:val="${kind}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
async function convert(body: string, route: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p>${body}</w:p><w:sectPr><w:pgMar w:left="1440"/></w:sectPr></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM widths at 12pt.
// These words contain no kerning pairs; both painters retain the device span.
for (const route of ["command", "sync"]) for (const [family, widths, offset, thickness] of [
  ["Arial", [10.6, 33.3], 1.3, 0.6],
  ["Times New Roman", [13.3, 30], 1.4, 0.7],
  ["Courier New", [28.8, 36], 1.9, 0.8]
] as const) for (const [index, text] of ["iiii", "nnnnn"].entries()) for (const kern of [0, 24])
it(`retains ${family} ${text} underline widths with kern=${kern} (${route})`, async () => {
  const plain = await convert(run(text, family, kern), route);
  assert.equal(plain.paths.length, 0);
  for (const kind of ["single", "dotted"]) {
    const actual = await convert(run(text, family, kern, kind), route);
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.equal(actual.paths.length, 1);
    const path = actual.paths[0]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - widths[index]!) < 1e-6, `${kind} width ${end.x - start.x}, expected ${widths[index]}`);
    assert.equal(start.x, actual.glyphs[0]!.matrix[4]);
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - offset) < 1e-6);
    assert.equal(path.strokeWidth, thickness);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, actual.glyphs[0]!.baselineY]);
    assert.deepEqual(path.dashArray ?? [], kind === "dotted" ? [thickness] : []);
    assert.equal(path.dashPhase ?? 0, 0);
  }
});

for (const route of ["async", "file"]) it(`retains enabled-kerning underline widths through ${route}`, async () => {
  for (const kind of ["single", "dotted"]) {
    const actual = await convert(run("iiii", "Arial", 24, kind), route);
    const command = await convert(run("iiii", "Arial", 24, kind), "command");
    assert.deepEqual(actual, command);
    const [start, end] = actual.paths[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - 10.6) < 1e-6);
  }
});

for (const route of ["command", "sync"]) for (const kind of ["single", "dotted"])
it(`keeps genuine pair advances in ${kind} underline width (${route})`, async () => {
  const plain = await convert(run("AVAVAV", "Arial", 24), route);
  const actual = await convert(run("AVAVAV", "Arial", 24, kind), route);
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(actual.paths.length, 1);
  // Embedded font: (8196 advance units - 760 pair units) * 12pt / 2048 UPEM.
  // Its 43.5703125pt layout span truncates to 43.5pt, rather than 48pt.
  const [start, end] = actual.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - 43.5) < 1e-6, `${kind}: ${end.x - start.x}`);
});

for (const route of ["command", "sync"]) for (const kind of ["single", "dotted"])
it(`preserves equivalent kerning run splits in ${kind} underlines (${route})`, async () => {
  const whole = await convert(run("AVAVAV", "Arial", 24, kind), route);
  const split = await convert(run("AV", "Arial", 24, kind) + run("AVAV", "Arial", 24, kind), route);
  assert.deepEqual(split.paths, whole.paths);
  assert.deepEqual(split.glyphs, whole.glyphs);
});

for (const route of ["command", "sync"]) for (const kind of ["single", "dotted"])
it(`preserves explicit gaps and text color boundaries in ${kind} underlines (${route})`, async () => {
  const actual = await convert(run("iiii", "Arial", 24, kind) + run(" ", "Arial", 0)
    + run("nnnnn", "Arial", 24, kind, '<w:color w:val="CC0000"/>'), route);
  const gap = actual.glyphs[4]!.matrix[4], next = actual.glyphs[5]!.matrix[4];
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "iiii nnnnn");
  assert.ok(actual.paths.length >= 2);
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(end.x <= gap || start.x >= next - 0.1 - 1e-6, "an explicit plain gap stays open");
    assert.deepEqual(path.strokeColor, {r: end.x <= gap ? 0 : 0.8, g: 0, b: 0});
  }
});

for (const route of ["command", "sync"]) for (const family of ["Arial", "Courier New"]) for (const kern of [0, 20])
it(`keeps dotted spans continuous across ordinary spaces in ${family} kern=${kern} (${route})`, async () => {
  const properties = '<w:color w:val="0000FF"/>';
  for (const [text, count] of [["HH HH", 1], ["HH\u00a0HH HH", 3]] as const) {
    const body = (kind: string) => run("Before ", family, kern) + run(text, family, kern, kind, properties) + run(" after", family, kern);
    const plain = await convert(body("none"), route);
    const actual = await convert(body("dotted"), route);
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(actual.paths.length, count, "only hard blanks and formatting restart the pattern");
    for (const path of actual.paths) {
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
      assert.equal(path.dashPhase ?? 0, 0);
    }
  }
});

for (const route of ["command", "sync"]) it(`retains dotted font, paint, baseline and line boundaries (${route})`, async () => {
  for (const [family, properties, separator] of [
    ["Courier New", "", ""],
    ["Arial", '<w:color w:val="0000FF"/>', ""],
    ["Arial", '<w:position w:val="4"/>', ""],
    ["Arial", "", "</w:p><w:p>"]
  ]) {
    const body = (kind: string) => run("HH HH", "Arial", 20, kind) + separator + run("HH HH", family!, 20, kind, properties);
    const actual = await convert(body("dotted"), route);
    assert.deepEqual(actual.glyphs, (await convert(body("none"), route)).glyphs);
    assert.equal(actual.paths.length, 2);
  }
});
