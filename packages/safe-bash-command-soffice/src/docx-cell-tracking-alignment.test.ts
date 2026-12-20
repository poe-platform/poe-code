import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
function fixture(tracking: number, alignment: string, split = false) {
  const entries = readZipArchiveEntries(source);
  const runs = (split ? ["HH ", "HH"] : ["HH HH"]).map(text => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:spacing w:val="${tracking}"/><w:sz w:val="16"/><w:u w:val="none"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  entries.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${runs}</w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Compact recorded actual converter 2.7.2 / LibreOfficeDev 24.8.8 WASM
// measurements. Six ordinary-space, single-run inputs; no native/live oracle.
// Explanatory core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// portxt.cxx, porrst.cxx (SwKernPortion), fntcache.cxx and itradj.cxx.
// The second paragraph stays at (90.1, 104.5) in top-down page coordinates.
for (const route of ["command", "sync"] as const)
for (const [tracking, origins, offsets] of [
  [0, [90.1, 222.05, 354], [0, 5.776, 11.552, 13.768, 19.544]],
  [-40, [90.1, 224, 357.9], [0, 4.472, 8.952, 9.872, 14.352]]
] as const)
for (const [index, alignment] of ["left", "center", "right"].entries())
it(`aligns ordinary tracked cell text against recorded WASM: ${tracking} ${alignment} (${route})`, async () => {
  const {glyphs} = await convert(fixture(tracking, alignment), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "HH HHSecond body paragraph.");
  for (const [i, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, i < 5 ? 8 : 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.baselineY - (792 - (i < 5 ? 79.5 : 104.5))) < 0.0001);
    // Recorded PDF integer text adjustments differ by at most 0.008pt after
    // the first glyph. Keep the alignment origin itself exact.
    if (i < 5) assert.ok(Math.abs(glyph.matrix[4] - origins[index]! - offsets[i]!) < (i === 0 ? 0.0001 : 0.009),
      `glyph ${i}: x=${glyph.matrix[4]}, expected ${origins[index]! + offsets[i]!}`);
  }
  assert.ok(Math.abs(glyphs[5]!.matrix[4] - 90.1) < 0.0001);
  assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] - 218.14) < 0.0001);
});

for (const tracking of [-40, 0, 40])
it(`preserves same-format XML continuity and signed alignment controls: ${tracking}`, async () => {
  const left = await convert(fixture(tracking, "left"), "sync");
  for (const [alignment, expected] of [["center", tracking === -40 ? 224 : tracking === 0 ? 222.05 : 218.05],
    ["right", tracking === -40 ? 357.9 : tracking === 0 ? 354 : 346]] as const) {
    // Positive-spacing controls follow the pinned Writer kern/layout source:
    // four 2pt inter-glyph gaps, with no positive terminal kern at line end.
    const whole = await convert(fixture(tracking, alignment), "sync");
    const split = await convert(fixture(tracking, alignment, true), "sync");
    assert.deepEqual(split.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.baselineY]),
      whole.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.baselineY]));
    for (const [i, glyph] of split.glyphs.entries())
      assert.ok(Math.abs(glyph.matrix[4] - whole.glyphs[i]!.matrix[4]) < (i === 0 ? 0.0001 : 0.009));
    assert.ok(Math.abs(whole.glyphs[0]!.matrix[4] - expected) < 0.0001);
    assert.deepEqual(whole.paths, left.paths);
    assert.deepEqual(whole.glyphs.slice(5), left.glyphs.slice(5));
    for (const [i, glyph] of whole.glyphs.slice(0, 5).entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - expected - left.glyphs[i]!.matrix[4] + 90.1) < 0.0001);
      assert.ok(Math.abs(glyph.advanceWidth - left.glyphs[i]!.advanceWidth) < 1e-9);
    }
  }
});

for (const failure of ["output limit", "cancel publication"])
it(`keeps source, existing output and scratch ownership on tracked cell ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<Parameters<typeof backing.release>[1]>();
  const input = fixture(-40, "center"), saved = new TextEncoder().encode("existing PDF");
  const reason = new Error("cancel tracked cell");
  let publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; if (failure === "cancel publication") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.equal(publishing, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
