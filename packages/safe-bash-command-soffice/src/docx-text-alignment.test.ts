import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-text-alignment/recorded.json" with {type: "json"};

const inputs = new Map(await Promise.all(recorded.cases.map(async entry => [entry.variant,
  new Uint8Array(await readFile(new URL(`./fixtures/docx-text-alignment/${entry.variant}.docx`, import.meta.url)))] as const)));
async function convert(variant: string | Uint8Array, route: "sync" | "async" | "file" | "command") {
  const input = typeof variant === "string" ? inputs.get(variant)! : variant, original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map<string, Uint8Array>([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {stderr += new TextDecoder().decode(value);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
  return page.evaluateDisplayList();
}
function check(display: Awaited<ReturnType<typeof convert>>, entry: typeof recorded.cases[number]) {
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), entry.spans.map(span => span.text).join(""));
  let offset = 0;
  for (const span of entry.spans) {
    for (const glyph of display.glyphs.slice(offset, offset + span.text.length)) {
      assert.equal(glyph.fontSize, span.size);
      assert.ok(glyph.fontName.endsWith(`${span.font}-Regular`), glyph.fontName);
      const baseline = span.origin[1]!;
      assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.001,
        `${entry.variant} ${span.text}: baseline ${792 - glyph.baselineY}, expected ${baseline}`);
    }
    offset += span.text.length;
  }
}
for (const route of ["sync", "file"] as const)
it(`matches recorded DOCX paragraph textAlignment and style resets (${route})`, async () => {
  const baseline = await convert("baseline", route);
  const uniform = await convert("uniform-plain", route);
  for (const entry of recorded.cases) {
    const display = await convert(entry.variant, route);
    check(display, entry);
    if (["plain", "auto", "inherited-reset"].includes(entry.variant) || entry.variant.endsWith("-removed")) assert.deepEqual(display, baseline);
    if (entry.variant === "uniform-top") assert.deepEqual(display, uniform);
    if (!["uniform-top", "uniform-plain"].includes(entry.variant)) {
      assert.deepEqual(display.glyphs.slice(17), baseline.glyphs.slice(17));
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.equal(glyph.matrix[4], baseline.glyphs[index]!.matrix[4]);
        assert.equal(glyph.advanceWidth, baseline.glyphs[index]!.advanceWidth);
      }
    }
  }
});
for (const route of ["async", "command"] as const)
it(`honors DOCX top alignment through the ${route} wrapper`, async () => {
  check(await convert("top", route), recorded.cases.find(entry => entry.variant === "top")!);
});
for (const failure of ["output limit", "cancel publication"])
it(`keeps aligned DOCX input, existing output and scratch ownership on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<Parameters<typeof backing.release>[1]>();
  const input = inputs.get("top")!, saved = new TextEncoder().encode("existing PDF"), reason = new Error("cancel aligned paragraph");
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

for (const route of ["sync", "file"] as const)
it(`resolves paragraph defaults and auto/baseline resets using each line's own metrics (${route})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = (inherited: string, direct = "") => createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:pPrDefault><w:pPr><w:textAlignment w:val="${inherited}"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr>${direct ? `<w:textAlignment w:val="${direct}"/>` : ""}</w:pPr>${([["Small ", 11], ["LARGE", 30], [" tail.", 11]] as const).map(([text, size]) => `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="${size * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr><w:br/><w:t>Next</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
  });
  const baseline = await convert(input("baseline"), route);
  assert.equal(baseline.glyphs.map(glyph => glyph.unicode).join(""), "Small LARGE tail.Next");
  for (const [alignment, rise] of [["top", 18.45], ["center", 6.85], ["bottom", -4.75]] as const) {
    const display = await convert(input(alignment), route);
    for (const [index, glyph] of display.glyphs.entries()) {
      const expectedRise = index < 6 || index >= 11 && index < 17 ? rise : 0;
      assert.ok(Math.abs(glyph.baselineY - baseline.glyphs[index]!.baselineY - expectedRise) < 0.001);
      assert.equal(glyph.fontSize, baseline.glyphs[index]!.fontSize);
      assert.equal(glyph.matrix[4], baseline.glyphs[index]!.matrix[4]);
    }
    assert.deepEqual(display.glyphs.slice(17), baseline.glyphs.slice(17));
  }
  for (const reset of ["auto", "baseline"]) assert.deepEqual(await convert(input("top", reset), route), baseline);
});
