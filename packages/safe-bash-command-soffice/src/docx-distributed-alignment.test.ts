import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-distributed-alignment/glyphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (alignment: string, text = "One two three", styles = "") => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr>${alignment}<w:ind w:right="6240"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
async function convert(input: Uint8Array, mode: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = mode === "file" || mode === "command";
    if (retained) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const glyphs = page.evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(glyph => glyph.fontSize === 12 && glyph.fontName?.includes("LiberationSans")));
    return glyphs;
  } finally { await fs.destroy(); }
}

// Recorded Matbee LibreOfficeWASM 2.7.2 glyph origins, in top-down page coordinates.
// Font metric rounding and the reference's 0.1pt left offset are below 0.2pt.
for (const mode of ["sync", "command"] as const) {
  for (const {name, glyphs: expected} of reference) test(`DOCX distributed alignment matches ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-distributed-alignment/${name}.docx`, import.meta.url)));
    const glyphs = await convert(input, mode);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.map(glyph => glyph[0]).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      if (glyph.unicode !== " ") assert.ok(Math.abs(glyph.matrix[4] - Number(expected[index]![1])) < 0.2, `${name}: glyph ${index} x=${glyph.matrix[4]}, expected ${expected[index]![1]}`);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(expected[index]![2])) < 0.001);
    }
  });

  test(`DOCX inherits distributed alignment and honors a direct left reset (${mode})`, async () => {
    const styles = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="distribute"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
    const inherited = await convert(fixture('<w:pStyle w:val="Child"/>', "One two three", styles), mode);
    const direct = await convert(fixture('<w:jc w:val="distribute"/>'), mode);
    assert.deepEqual(inherited, direct);
    assert.ok(inherited[8]!.matrix[4] > 182);
    const reset = await convert(fixture('<w:pStyle w:val="Child"/><w:jc w:val="left"/>', "One two three", styles), mode);
    assert.deepEqual(reset, await convert(fixture('<w:jc w:val="left"/>'), mode));
  });

  test(`DOCX distributes a wrapped final line without changing ordinary justification (${mode})`, async () => {
    const text = "One two three four five six seven eight nine ten.";
    const both = await convert(fixture('<w:jc w:val="both"/>', text), mode);
    const distributed = await convert(fixture('<w:jc w:val="distribute"/>', text), mode);
    const lines = [...new Set(both.map(glyph => glyph.baselineY))];
    assert.ok(lines.length > 1);
    const last = lines.at(-1)!;
    assert.deepEqual(distributed.filter(glyph => glyph.baselineY !== last), both.filter(glyph => glyph.baselineY !== last));
    const original = both.filter(glyph => glyph.baselineY === last), expanded = distributed.filter(glyph => glyph.baselineY === last);
    assert.ok(original.some(glyph => glyph.unicode === " "));
    assert.equal(expanded.map(glyph => glyph.unicode).join(""), original.map(glyph => glyph.unicode).join(""));
    assert.equal(expanded[0]!.matrix[4], 90.1);
    assert.ok(expanded.at(-1)!.matrix[4] > original.at(-1)!.matrix[4] + 20);
    assert.ok(Math.abs(expanded.at(-1)!.matrix[4] + expanded.at(-1)!.advanceWidth - 210.1) < 0.08 * expanded.filter(glyph => glyph.unicode === " ").length);
  });
}

for (const mode of ["async", "file"] as const) test(`DOCX distributed alignment through ${mode} API`, async () => {
  const input = fixture('<w:jc w:val="distribute"/>');
  const glyphs = await convert(input, mode);
  assert.ok(glyphs[8]!.matrix[4] > 182);
  assert.deepEqual(glyphs, await convert(input, "command"));
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const) test(`DOCX distributed alignment preserves atomic output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture('<w:jc w:val="distribute"/>'), previous = encode("Previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => error instanceof Error && (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
