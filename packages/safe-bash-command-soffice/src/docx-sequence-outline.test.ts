import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import {docxSequenceInstruction, docxSequenceFormulaInstruction} from "./docx-body-fields.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const run = (value: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
function document(complex: boolean, outline = true) {
  const instruction = `SEQ Figure${outline ? " \\s 1" : ""} \\* ARABIC`;
  const field = (cache: string) => complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction.slice(0, 13)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(13)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(cache)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${run(cache)}</w:fldSimple>`;
  const caption = (index: number, cache: string) => `<w:p>${run(`Caption ${index}: `)}${field(cache)}${run(" End.")}</w:p>`;
  const heading = (value: string) => `<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>${run(value)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${heading("First heading")}${caption(1, "77")}${caption(2, "88")}${heading("Second heading")}${caption(3, "99")}<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Body page two.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>')
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Simple and complex fields, with and without \\s 1, have identical reference
// PDF pixels at 144 DPI. Real outline-level-0 headings do not reset Figure.
// ODT keeps Figure+1 with 77/88/99 caches; RTF drops \\s; TXT keeps caches.
// Explanatory DomainMapper_Impl.cxx 8197–8248 at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// explicitly TODOs heading resets; this is not exact-build attestation. No live oracle.
for (const complex of [false, true]) for (const format of ["pdf", "odt", "rtf", "txt"])
it(`retains body SEQ across headings with the ignored outline switch (${complex}, ${format})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const outputs: Uint8Array[] = [];
    for (const outline of [false, true]) {
      const input = document(complex, outline);
      await writeFuseFile(fs, "/source.docx", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      const output = await readFuseFile(fs, `/output/source.${format}`);
      outputs.push(output);
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 2);
        assert.deepEqual([0, 1].map(index => pdf.getPage(index).extractText().trim()), [
          "First heading\nCaption 1: 1 End.\nCaption 2: 2 End.\nSecond heading\nCaption 3: 3 End.", "Body page two."]);
        for (const [index, baselines] of [[83.25, 109.1, 134.95, 160.8, 186.65], [83.25]].entries()) {
          const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
          const starts = glyphs.filter(glyph => Math.abs(glyph.matrix[4] - 90.1) < 0.051);
          assert.equal(starts.length, baselines.length);
          for (const [line, baseline] of baselines.entries()) assert.ok(Math.abs(page.height - starts[line]!.baselineY - baseline) < 0.051);
          assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
          const ends = glyphs.filter(glyph => glyph.unicode === "E");
          assert.equal(ends.length, index ? 0 : 3);
          for (const end of ends) assert.ok(Math.abs(end.matrix[4] - 158.124) < 0.051);
        }
      } else if (format === "odt") {
        const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
        assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), node.content.map(part => part.kind === "text" ? part.text : "").join("")]),
          ["77", "88", "99"].map(cache => ["Figure", "ooow:Figure+1", "1", cache]));
        assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => [attr(node, "text:name"), attr(node, "text:display-outline-level")]), [["Figure", "0"]]);
      } else if (format === "rtf") {
        const rtf = decode(output);
        assert.deepEqual(rtf.split("\\fldinst ").slice(1).map(part => part.split("}")[0]), Array(3).fill("SEQ Figure \\\\* ARABIC"));
        for (const cache of ["77", "88", "99"]) assert.ok(rtf.includes(cache));
        assert.ok(!rtf.includes("\\fldlock"));
        assert.equal(rtf.split("\\page\n").length - 1, 1);
      } else assert.equal(decode(output), "First heading\nCaption 1: 77 End.\nCaption 2: 88 End.\nSecond heading\nCaption 3: 99 End.\nBody page two.\n");
    }
    assert.deepEqual(outputs[1], outputs[0], "ignoring the outline switch must preserve the entire control output");
  } finally {await fs.destroy();}
});

it("ignores one outline level without changing existing names, formulas or first numeric formats", () => {
  for (const instruction of ['SEQ Figure', 'SEQ Caption_2 \\* ARABIC', 'SEQ Figure \\* ROMAN', 'SEQ Figure \\r 7 \\* roman', 'SEQ Figure \\* ALPHABETIC \\c', 'SEQ Figure \\c \\* MERGEFORMAT \\* ROMAN', 'SEQ Figure \\r -1 \\* ARABIC \\* MERGEFORMAT']) {
    for (const level of ["1", "9"]) for (const position of [instruction.indexOf(" ", 4), instruction.length]) {
      const at = position < 0 ? instruction.length : position;
      const withOutline = `${instruction.slice(0, at)} \\s ${level}${instruction.slice(at)}`.padEnd(256);
      assert.deepEqual(docxSequenceInstruction(withOutline), docxSequenceInstruction(instruction), withOutline);
      assert.deepEqual(docxSequenceFormulaInstruction(withOutline), docxSequenceFormulaInstruction(instruction), withOutline);
    }
  }
});

it("keeps malformed, repeated, oversized and unrelated SEQ switches opaque", () => {
  for (const suffix of ['\\s', '\\s 0', '\\s 10', '\\s -1', '\\s +1', '\\s 1.0', '\\s "1"', '\\s heading', '\\s 1 extra', '\\s 1 \\s 2', '\\s 1 \\h', '\\s 1 \\* Unknown']) {
    for (const instruction of [`SEQ Figure ${suffix}`, `SEQ Figure \\r 7 \\* ROMAN ${suffix}`]) {
      assert.equal(docxSequenceInstruction(instruction), undefined, instruction);
      assert.equal(docxSequenceFormulaInstruction(instruction), undefined, instruction);
    }
  }
  for (const instruction of ['SEQ Figure \\* \\s 1 ROMAN', 'SEQ Figure \\r \\s 1 7', 'SEQ "Figure" \\s 1', 'SEQ Figure \\s 1'.padEnd(257), 'SEQ Figure \\s 1 \\r 7 \\* ROMAN'.padEnd(257)]) {
    assert.equal(docxSequenceInstruction(instruction), undefined, instruction);
    assert.equal(docxSequenceFormulaInstruction(instruction), undefined, instruction);
  }
});

for (const format of ["pdf", "odt", "rtf"]) for (const mode of ["storage failure", "cancel publication", "output limit"])
it(`keeps outline SEQ output atomic and releases bounded scratch storage (${format}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(true), saved = encode("previous output"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('"name":"sequence"') || decode(bytes).includes('"sequence":"Figure"')) {
      reached = true;
      if (mode === "storage failure") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, `/source.${format}`, saved);
    const pending = runSofficeFileCli(["--convert-to", format, "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 64}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel publication") await assert.rejects(async () => await pending, error => error === failure);
    else if (mode === "output limit" && format !== "rtf") await assert.rejects(pending, {message: "Output byte limit exceeded"});
    else {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    }
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, `/source.${format}`), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", `source.${format}`]);
  } finally {await backing.destroy();}
});
