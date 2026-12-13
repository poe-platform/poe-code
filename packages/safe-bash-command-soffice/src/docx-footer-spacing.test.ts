import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxStoryLayout} from "./docx-stories.js";
import measurements from "./fixtures/docx-footer-spacing.json" with {type: "json"};

// Paired baselines from actual LibreOffice WASM 24.8.8 / converter 2.7.2
// (wrapper b72a3d5, self-reported core d1c9e0e4). Font anchoring is separate:
// this regression compares spacing deltas, text, font and body geometry.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-footer-spacing.docx", import.meta.url)));
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.011, `${actual} != ${expected}`);
function input(family: string, size: number, after?: number, before = 0, paragraphs = 1) {
  const entries = readZipArchiveEntries(source);
  const paragraph = `<w:p><w:pPr><w:spacing w:before="${before * 20}"${after === undefined ? "" : ` w:after="${after * 20}"`}/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>HH HH</w:t></w:r></w:p>`;
  entries.set("word/footer-script.xml", new TextEncoder().encode(`<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${paragraph.repeat(paragraphs)}</w:ftr>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: Math.round(g.baselineY * 1000000) / 1000000, font: g.fontName, size: g.fontSize}));
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "bytes"]) for (const family of ["Arial", "Times New Roman", "Courier New"]) for (const size of [8, 12, 24])
if (route !== "bytes" || family === "Arial" && size === 24)
it(`retains inherited and direct final-footer spacing for ${family} ${size}pt (${route})`, async () => {
  const zero = await convert(input(family, size, 0), route);
  const reference = measurements.find(m => m.family === family && m.size === size && m.spacing === "zero")!;
  const footer = zero.filter(g => g.y < 100), body = zero.filter(g => g.y >= 100);
  assert.equal(footer.map(g => g.text).join(""), "HH HH");
  assert.equal(body.map(g => g.text).join(""), "Before X AfterSecond body paragraph.");
  for (const spacing of ["default", "after10"]) {
    const expected = measurements.find(m => m.family === family && m.size === size && m.spacing === spacing)!;
    near(reference.baseline - expected.baseline, 10);
    const actual = await convert(input(family, size, spacing === "default" ? undefined : 10), route);
    assert.deepEqual(actual.filter(g => g.y >= 100), body);
    assert.deepEqual(actual.filter(g => g.y < 100).map(g => ({...g, y: Math.round((g.y - 10) * 100) / 100})),
      footer.map(g => ({...g, y: Math.round(g.y * 100) / 100})));
  }
});

for (const route of ["command", "sync"]) it(`anchors a two-paragraph footer and keeps before-spacing distinct (${route})`, async () => {
  const zero = await convert(input("Arial", 12, 0, 0, 2), route);
  const spaced = await convert(input("Arial", 12, 10, 0, 2), route);
  const before = await convert(input("Arial", 12, 10, 6, 2), route);
  const footer = (glyphs: typeof zero) => glyphs.filter(g => g.y < 100);
  near(footer(spaced)[0]!.y - footer(zero)[0]!.y, 20);
  near(footer(spaced)[5]!.y - footer(zero)[5]!.y, 10);
  assert.deepEqual(footer(before), footer(spaced));
  assert.deepEqual(spaced.filter(g => g.y >= 100), zero.filter(g => g.y >= 100));
  const single = await convert(input("Arial", 12, 10, 6), route);
  const control = await convert(input("Arial", 12, 10), route);
  assert.deepEqual(single, control);
});

it("includes footer paragraph spacing in the occupied area and page bound", () => {
  const layout = (before: number, after: number) => docxStoryLayout(612, 792, {
    header: [], footer: [{alignment: "left", before, after}, {text: "Footer\n", size: 12}],
    margins: {left: 72, right: 72, top: 72, bottom: 20, header: 36, footer: 36}
  });
  const zero = layout(0, 0), after = layout(0, 10), before = layout(6, 10);
  near(after.bottom - zero.bottom, 10);
  near(before.bottom - after.bottom, 6);
  assert.throws(() => layout(0, 792), /does not fit|no usable body/);
});
