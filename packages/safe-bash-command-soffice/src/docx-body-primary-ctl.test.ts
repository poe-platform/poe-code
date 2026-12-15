import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import recorded from "./fixtures/docx-body-primary-ctl/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Baselines recorded from @matbee/libreoffice-converter 2.7.2 WASM.
// Own-output glyph/font/size/horizontal controls include the integer RTL
// origin correction verified independently by docx-bidi-width-origin.test.ts.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of recorded.filter(sample => route === "command" || sample.name.includes("hebrew-11")))
it(`retains primary CTL body metrics: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-primary-ctl/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected.char);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.ok(Math.abs(glyph.fontSize - expected.size) < 0.01);
    assert.equal(glyph.advanceWidth, expected.advance);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.01, `x: ${glyph.matrix[4]} vs ${expected.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected.baseline) < 0.01,
      `${index}: expected ${expected.baseline}, got ${792 - glyph.baselineY}`);
  }
});

for (const failure of ["output limit", "cancel publication"] as const)
for (const route of ["command", "file"] as const)
it(`preserves primary CTL source and existing output on ${failure} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-body-primary-ctl/body-ctl-linebox-ltr-hebrew-11-noto.docx", import.meta.url)));
  const original = input.slice(), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stopped = new Error("cancel publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file"
      ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io}),
    failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

// The mixed line combines Noto's 11.75pt ascent and Courier's 3.6pt
// descent. Automatic leading uses that 15.35pt band; fixed/minimum 20pt
// spacing absorbs it. Reversing the runs must not change the line band.
for (const reverse of [false, true])
for (const [rule, line, gap] of [["auto", 240, 15.35], ["auto", 360, 23], ["exact", 400, 20], ["atLeast", 400, 20]] as const)
it(`combines primary CTL body metrics with ${rule}/${line} spacing (reversed=${reverse})`, async () => {
  const results = [];
  for (const family of ["Noto Sans", "DejaVu Sans"]) {
    const runs = [
      `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="${family}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t>א</w:t></w:r>`,
      '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/></w:rPr><w:t>M</w:t></w:r>'
    ];
    if (reverse) runs.reverse();
    const paragraph = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr>${runs.join("")}</w:p>`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph}${paragraph}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
    const pdf = await convert(input, "sync");
    results.push(pdf.getPage(0).evaluateDisplayList().glyphs);
  }
  const primary = results[0]!, fallback = results[1]!;
  assert.equal(primary.length, 4);
  for (const [index, glyph] of primary.entries()) {
    const other = fallback[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.matrix[4]],
      [other.unicode, other.fontName, other.fontSize, other.matrix[4]]);
  }
  const lines = primary.filter(glyph => glyph.unicode === "א");
  assert.ok(Math.abs(lines[0]!.baselineY - lines[1]!.baselineY - gap) < 0.001,
    `expected gap ${gap}, got ${lines[0]!.baselineY - lines[1]!.baselineY}`);
});
