import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-sequence-nonpositive/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

// Actual Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0: nonpositive Roman/letter SEQ displays are empty;
// Arabic zero and positional letters Z/AA/AB, az/ba/bb remain numeric/formatted.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: expfld.cxx 894–917
// calls FormatNumber; defaultnumberingprovider.cxx 644–731 rejects nonpositive
// formatted numbering. This is source context, not exact-build attestation.
// Expectations below were extracted from recorded PDF/ODT, never a live oracle.
for (const reference of references) it(`matches recorded SEQ boundaries without changing editable caches: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-sequence-nonpositive/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    for (const format of ["pdf", "odt"]) {
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      const output = await readFuseFile(fs, `/output/source.${format}`);
      if (format === "pdf") {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, reference.pages.length);
        for (const [index, expected] of reference.pages.entries()) {
          const page = pdf.getPage(index);
          assert.equal(page.extractText().trim(), expected.text);
          const ends = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "E");
          assert.equal(ends.length, expected.ends.length);
          for (const [line, position] of expected.ends.entries()) {
            assert.ok(Math.abs(ends[line]!.matrix[4] - position[0]!) < 0.051, `trailing literal x: ${reference.name}/${index}/${line}`);
            assert.ok(Math.abs(page.height - ends[line]!.baselineY - position[1]!) < 0.051, `trailing literal y: ${reference.name}/${index}/${line}`);
          }
        }
      } else {
        const entries = readZipArchiveEntries(output);
        const fields = ["content.xml", "styles.xml"].flatMap(part => [...elements(parseXml(decode(entries.get(part)), {retainContent: true}))])
          .filter(node => node.name === "text:sequence")
          .map(node => [attr(node, "text:name"), attr(node, "text:formula"), attr(node, "style:num-format"), node.content.map(part => part.kind === "text" ? part.text : "").join("")]);
        assert.deepEqual(fields, reference.fields);
      }
    }
  } finally {await fs.destroy();}
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function field(instruction: string, complex: boolean) {
  const cache = run("77") + run(" stale");
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function document(body: string, story: string) {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const section = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="2400" w:right="1800" w:bottom="2400" w:left="1800" w:header="720" w:footer="720"/>';
  return createStoredZipArchive(story === "body" ? {
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}<w:sectPr>${section}</w:sectPr></w:body></w:document>`)
  } : {
    "word/document.xml": encode(`<w:document ${namespace} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:${story}Reference w:type="default" r:id="story"/>${section}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${story === "header" ? "hdr" : "ftr"} ${namespace}>${body}</w:${story === "header" ? "hdr" : "ftr"}>`)
  });
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return PdfDocument.load(files.get("/source.pdf")!);
}

// Extend the recorded boundary behavior across both encodings and all four
// supported Roman/letter formats, including adjacent fields and literal spaces.
for (const story of ["body", "header", "footer"]) for (const complex of [false, true])
it(`keeps empty SEQ spacing and increments through negative/zero in ${story} (${complex})`, async () => {
  let body = "", control = "";
  for (const [format, one] of [["ROMAN", "I"], ["roman", "i"], ["ALPHABETIC", "A"], ["alphabetic", "a"], ["ARABIC", "1"]]) {
    const sequence = `SEQ ${format} \\* ${format}`;
    body += `<w:p>${run("L[ ")}${field(`${sequence} \\r -1`, complex)}${field(sequence, complex)}${run(" ]R ")}${field(sequence, complex)}${run(" End")}</w:p>`;
    control += `<w:p>${run(`L[ ${format === "ARABIC" ? "-10" : ""} ]R ${one} End`)}</w:p>`;
  }
  const actual = await convert(document(body, story)), expected = await convert(document(control, story));
  assert.equal(actual.pageCount, expected.pageCount);
  const glyphs = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(({unicode, matrix, fontSize}) => ({unicode, matrix: matrix.map(value => Number(value.toFixed(6))), fontSize}));
  const painted = glyphs(actual), literal = glyphs(expected);
  assert.deepEqual(painted.map(({unicode, fontSize}) => ({unicode, fontSize})), literal.map(({unicode, fontSize}) => ({unicode, fontSize})));
  for (const [index, glyph] of painted.entries()) {
    assert.equal(glyph.matrix[5], literal[index]!.matrix[5]);
    // Three fields introduce separately rounded portions; literal text has one.
    // The recorded cases above check the actual field origins within one twip.
    assert.ok(Math.abs(glyph.matrix[4]! - literal[index]!.matrix[4]!) < 0.151);
  }
});

it("keeps blank Roman AUTONUM separate from page and shared list/note formatting", async () => {
  const {renderDocxStory} = await import("./docx-stories.js");
  const {formatCounter, formatDocxCounter} = await import("./retained-docx-numbering.js");
  for (const value of [-1, 0]) {
    for (const format of ["upperRoman", "lowerRoman", "upperLetter", "lowerLetter", "decimal"]) {
      assert.equal(formatCounter(value, format), String(value));
      assert.equal(formatDocxCounter(value, format), String(value));
    }
    const parts = [{text: "cache", sequence: "AutoNr", sequenceValue: value, numberFormat: "I", formulaFromCache: true as const}];
    const actual = renderDocxStory([...parts, {text: "\n"}], 200, 792, value, 1);
    assert.ok(actual.every(line => line.runs.every(run => !("text" in run) || run.text === "")));
    const page = renderDocxStory([{field: "PAGE", numberFormat: "ROMAN"}, {text: "\n"}], 200, 792, value, 1);
    assert.equal(page.flatMap(line => line.runs.map(run => "text" in run ? run.text : "")).join(""), String(value));
    assert.equal(parts[0]!.text, "cache");
  }
});
