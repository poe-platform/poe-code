import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
function fixture(size: number, tracking: number, alignment: string, split = false) {
  const entries = readZipArchiveEntries(source);
  const runs = (split ? ["HH ", "HH"] : ["HH HH"]).map(text => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:spacing w:val="${tracking}"/><w:sz w:val="${size * 2}"/><w:u w:val="none"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  entries.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${runs}</w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`));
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

// Recorded converter 2.7.2 / LibreOfficeDev 24.8.8 WASM positions.
// First-line visible glyph offsets and whole-line origins in page points.
// The 8pt -40twip request is clamped to -26twips before alignment.
for (const route of ["command", "sync"] as const)
for (const [size, tracking, origins, offsets] of [
  [8, -40, [90.1, 295.4, 500.7], [0, 4.472, 9.872, 14.352]],
  [8, -20, [90.1, undefined, 499.8], [0, 4.776, 10.776, 15.56]],
  [8, 0, [90.1, undefined, 496.8], [0, 5.776, 13.768, 19.544]],
  [8, 20, [90.1, undefined, 492.8], [0, 6.768, 16.752, 23.528]],
  [12, -40, [90.1, 290.1, 490.15], [0, 6.672, 14.676, 21.348]],
  [12, -20, [90.1, undefined, 487.15], [0, 7.668, 17.664, 25.332]],
  [12, 0, [90.1, undefined, 484.15], [0, 8.664, 20.652, 29.316]],
  [12, 20, [90.1, undefined, 480.15], [0, 9.66, 23.64, 33.3]]
] as const)
for (const [index, alignment] of ["left", "center", "right"].entries()) {
  const origin = origins[index];
  if (origin === undefined) continue;
  it(`aligns body terminal tracking against recorded WASM: ${size}pt ${tracking} ${alignment} (${route})`, async () => {
    const {glyphs} = await convert(fixture(size, tracking, alignment), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "HH HHSecond body paragraph.");
    const letters = glyphs.filter(g => g.unicode === "H");
    for (const [i, glyph] of letters.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - origin - offsets[i]!) < 0.001,
        `glyph ${i}: x=${glyph.matrix[4]}, expected ${origin + offsets[i]!}`);
      assert.equal(glyph.fontSize, size);
    }
    for (const [i, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      const top = i < 5 ? size === 8 ? 79.5 : 83.25 : size === 8 ? 103.8 : 109.1;
      assert.ok(Math.abs(glyph.baselineY - (792 - top)) < 0.001);
    }
    assert.ok(Math.abs(glyphs[5]!.matrix[4] - 90.1) < 0.001);
    assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] - 218.14) < 0.001);
  });
}

for (const route of ["command", "sync"] as const)
for (const tracking of [-40, 0, 20])
it(`keeps body glyph advances and equal-style boundaries when aligning ${tracking} (${route})`, async () => {
  const left = await convert(fixture(8, tracking, "left"), route);
  for (const alignment of ["center", "right"]) {
    const whole = await convert(fixture(8, tracking, alignment), route);
    const split = await convert(fixture(8, tracking, alignment, true), route);
    assert.deepEqual(split, whole);
    assert.deepEqual(whole.glyphs.slice(5), left.glyphs.slice(5));
    for (const [i, glyph] of whole.glyphs.slice(0, 5).entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - whole.glyphs[0]!.matrix[4]
        - left.glyphs[i]!.matrix[4] + left.glyphs[0]!.matrix[4]) < 0.001);
      assert.ok(Math.abs(glyph.advanceWidth - left.glyphs[i]!.advanceWidth) < 1e-9);
    }
  }
});

for (const failure of ["output limit", "cancel publication"])
it(`keeps source, existing output and scratch ownership on aligned body ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<Parameters<typeof backing.release>[1]>();
  const input = fixture(8, -40, "center"), saved = new TextEncoder().encode("existing PDF");
  const reason = new Error("cancel aligned body");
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
