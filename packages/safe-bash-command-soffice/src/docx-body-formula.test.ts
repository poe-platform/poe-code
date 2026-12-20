import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {docxArithmeticInstruction} from "./docx-body-fields.js";
import references from "./fixtures/docx-body-formula/wasm.json" with {type: "json"};
import pdfReference from "./fixtures/docx-body-formula/wasm-pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {root, nodes, fields: nodes.filter(node => node.name === "text:table-formula"), body: text(nodes.find(node => node.name === "office:text")!)};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, embedded LibreOfficeDev 24.8.8.0.0.
// Standalone fields keep cache 77 in ODT/PDF/TXT. Actual ODT-to-DOCX rereads
// restore the recorded instructions, including Writer's | separators for SUM,
// not the original Word commas. Text assertions do not establish PDF pixel parity.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl::convertFieldFormula/handleFieldFormula and txtflde FIELD_ID_TABLE_FORMULA.
// The arithmetic and comparison WASM PDFs have the same recorded glyph metrics. Formula fields
// create separate Writer portions: their cache and following text have their own
// origins, even though the visible cache is unchanged. Number-switch recordings
// retain N0 and 77 and reread without the ignored switch. No live oracle runs here.
for (const reference of references) it(`retains standalone arithmetic identity and cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-formula/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, fields, body} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), [[reference.formula, reference.dataStyle, reference.cache]]);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(body, reference.txt.split("\n").join(""));
    assert.equal(fields[0]!.children.length, 0, "Writer imports the presentation as direct character data");
    const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-family"), reference.font);
    assert.equal(attr(properties, "fo:font-size"), reference.size);
    const dataStyle = nodes.find(node => node.name === "number:number-style" && attr(node, "style:name") === reference.dataStyle)!;
    assert.equal(attr(dataStyle.children[0]!, "number:min-integer-digits"), "1");
    const files = new Map([["/source.docx", input]]);
    for (const format of ["txt", "pdf"]) {
      const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(decode(files.get("/source.txt")), reference.txt);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText().trim()), reference.txt.trim().split("\n"));
    assert.equal(pdf.pageCount, pdfReference.pages.length);
    for (const [index, expected] of pdfReference.pages.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.equal(page.width, expected.width); assert.equal(page.height, expected.height);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
      assert.equal(glyphs.length, expected.x.length);
      for (const [at, glyph] of glyphs.entries()) {
        assert.equal(glyph.fontName.split("+").at(-1), expected.font);
        assert.equal(glyph.fontSize, expected.size);
        assert.ok(Math.abs(glyph.baselineY - expected.baselineY) < 0.0001, `page ${index + 1}, glyph ${at}: baseline`);
        assert.ok(Math.abs(glyph.matrix[4] - expected.x[at]!) < 0.0001,
          `page ${index + 1}, glyph ${at}: x ${glyph.matrix[4]} vs WASM ${expected.x[at]}`);
      }
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="224466"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string, settings = "") {
  return createStoredZipArchive({...(settings ? {"word/settings.xml": encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${settings}</w:settings>`)} : {}), "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string, settings = "") {
  const files = new Map([["/source.docx", document(body, settings)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(files.get("/source.odt")!);
}
for (const formula of [" (2 + 3) * 4", " ABS(-2)", " SUM(2,3)"])
for (const complex of [false, true]) it(`preserves split caches, closure style and distinct adjacent fields (${formula}, ${complex})`, async () => {
  const cache = "a".repeat(16383) + "🚀 & <old>  tail";
  const {nodes, fields, body} = await convert(run("Before ") + field(`=${formula}`, run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), '<w:i/><w:color w:val="663399"/>'), complex) + field("= 2 + 3", run("77"), complex) + run(" After"));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node), node.children.length]), [[`ooow:${formula.replaceAll(",", "|")}`, cache, 0], ["ooow: 2 + 3", "77", 0]]);
  assert.equal(body, `Before ${cache}77 After`);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), complex ? "bold" : "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  assert.equal(attr(properties, "fo:color"), complex ? "#224466" : "#663399");
});
for (const complex of [false, true]) it(`retains function operands and operator-only syntax verbatim (${complex})`, async () => {
  const formulas = [" ABS(-2)", " abs ( -2 )", " -2 + ABS(.5 * -4)", " ABS(-ABS(2))", " +.5 / -2^3", " 2 * ((3 + 4) - 5)", " " + "ABS(".repeat(50) + "-2" + ")".repeat(50)];
  const {fields, body} = await convert(formulas.map(formula => field(`=${formula}`, run("77"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), formulas.map(formula => [`ooow:${formula}`, "77"]));
  assert.equal(body, "77".repeat(formulas.length));
});
// handleFieldFormula strips everything from the first backslash-hash before
// parsing; the suffix is neither validated nor interpreted as a number format.
for (const complex of [false, true]) it(`ignores number switches while retaining operands, separators and neighboring text (${complex})`, async () => {
  const formulas = [
    ['= 2 / 3 \\# "0.00"', " 2 / 3"],
    ['= 2 + 3 \\# "$0.00"', " 2 + 3"],
    ['= ABS(-2)\\#0', " ABS(-2)"],
    ['= SUM(2,5;3,5) \\# "0,00"', " SUM(2.5|3.5)"],
    ['= ROUND(2,125;2) \\# "0.00"', " ((2.125) ROUND (2))"],
    ['= 2,5 <= 3,5 \\# "0.0"', " 2.5 LEQ 3.5"],
    ['= 2 + 3 \\#', " 2 + 3"],
    ['= 2 + 3 \\# "unfinished', " 2 + 3"],
    ['= 2 + 3 \\# "0" \\* MERGEFORMAT \\# "other"', " 2 + 3"]
  ];
  const literal = 'Literal \\# "0.00"; 2,5';
  const {fields, nodes, body} = await convert(run(literal) + formulas.map(([instruction]) => field(instruction!, run("7") + run("7"), complex)).join("") +
    field('FILLIN "Prompt \\# unchanged"', run(literal), complex) + field("= 3 + 4", run("88"), complex),
    '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]),
    [...formulas.map(([, formula]) => [`ooow:${formula}`, "N0", "77"]), ["ooow: 3 + 4", "N0", "88"]]);
  assert.equal(body, literal + "77".repeat(formulas.length) + literal + "88");
  assert.equal(attr(nodes.find(node => node.name === "text:text-input")!, "text:description"), "Prompt \\# unchanged");
});
for (const complex of [false, true]) it(`does not repair malformed operands before a number switch (${complex})`, async () => {
  const malformed = ["=", "= 2 +", "= (2 + 3", "= 2 3", "= 2.3.4", "= 2,5.6", "= A1 + 2", "= SUM(ABOVE)", "= SUM(2;;3)", "= ABS(2)3", "= 2<=", '= 2 + 3 \\* MERGEFORMAT'];
  const {fields, body} = await convert(field('= 2 / 3 \\# "0.00"', run(""), complex) +
    malformed.map(instruction => field(instruction + ' \\# "0.00"', run("Cache"), complex)).join("") +
    field('= 2 + 3 \\# "0.00"', run(" 77 "), complex), '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: 2 / 3", ""], ["ooow: 2 + 3", " 77 "]]);
  assert.equal(body, "Cache".repeat(malformed.length) + " 77 ");
});
it("bounds the complete instruction before discarding the number-format suffix", () => {
  const instruction = '= 2 / 3 \\# "0.00"';
  assert.equal(docxArithmeticInstruction(instruction.padEnd(256)), " 2 / 3");
  assert.equal(docxArithmeticInstruction(instruction.padEnd(257)), undefined);
  assert.equal(docxArithmeticInstruction('= 2 + 3 # "0.00"'), undefined);
});
for (const complex of [false, true]) it(`bounds instructions and leaves unsupported formulas opaque (${complex})`, async () => {
  const unsupported = ["= SUM(ABOVE)", "= A1 + 2", '= A1 + 3 \\# "0.00"', "= 2 + 3".padEnd(257), "=", "= (2 + 3", "= 2 3", "= 2 +", "= 2.3.4", "= ABS(-2)".padEnd(257), "= ABS", "= ABS -2", "= ABS()", "= ABS(-2", "= ABS(-2))", "= ABS(2+)", "= ABS(2)3", "= ABS(2)(3)"];
  const {fields, body} = await convert(field("= (2 + 3) * 4".padEnd(256), run("77"), complex) + field("= ABS(-2)".padEnd(256), run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: (2 + 3) * 4", "77"], ["ooow: ABS(-2)", "77"]]);
  assert.equal(body, "7777" + "Cache".repeat(unsupported.length));
});
for (const complex of [false, true]) it(`translates comparisons without changing operands, grouping or whitespace (${complex})`, async () => {
  // DomainMapper_Impl::convertFieldFormula translates compound operators first,
  // preserves existing spaces on both sides, and otherwise inserts both spaces.
  const formulas = [
    [" 2<=3", " 2 LEQ 3"], [" 2 <= 3", " 2 LEQ 3"],
    [" 2  <=  3", " 2  LEQ  3"], [" 2 <=3", " 2  LEQ 3"],
    [" 2<= 3", " 2 LEQ  3"],
    [" -(2 + .5)<=+3.00^2", " -(2 + .5) LEQ +3.00^2"],
    [" (2<3) + (3>=2) = (2<>3)", " (2 L 3) + (3 GEQ 2) EQ (2 NEQ 3)"],
    [" SUM(ABS(-2),3)>ROUND(2.125,2)", " SUM(ABS(-2)|3) G ((2.125) ROUND (2))"],
    [" AND(2<3,NOT(3=2))", " ((2 L 3) AND (NOT(3 EQ 2)))"]
  ];
  const {fields, body} = await convert(formulas.map(([source]) => field(`=${source}`, run("77"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), formulas.map(([, writer]) => [`ooow:${writer}`, "N0", "77"]));
  assert.equal(body, "77".repeat(formulas.length));
});
it("preserves comparison instruction whitespace and bounds input before translation", () => {
  assert.equal(docxArithmeticInstruction("= 2\t<=\t3"), " 2\t LEQ \t3");
  assert.equal(docxArithmeticInstruction("= 2<=3".padEnd(256)), " 2 LEQ 3");
  assert.equal(docxArithmeticInstruction("= 2<=3".padEnd(257)), undefined);
});
for (const complex of [false, true]) it(`bounds comparison instructions and keeps malformed operands opaque (${complex})`, async () => {
  const unsupported = ["= <2", "= 2<=", "= 2<>", "= 2==3", "= 2!=3", "= 2><3", "= 2< =3", "= 2<<3", "= 2<+", "= (2<3", "= 2<A1", "= SUM(ABOVE)<3", "= 2<=3".padEnd(257)];
  const deep = "= " + "(".repeat(120) + "2<=3" + ")".repeat(120);
  const {fields, body} = await convert(field("= 2=3".padEnd(256), run("77"), complex) + field(deep, run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: 2 EQ 3", "77"], [`ooow: ${"(".repeat(120)}2 LEQ 3${")".repeat(120)}`, "77"]]);
  assert.equal(body, "7777" + "Cache".repeat(unsupported.length));
});
for (const complex of [false, true]) it(`maps function argument separators without evaluating the cache (${complex})`, async () => {
  // ROUND's infix spelling is also recorded by the same actual WASM converter.
  const formulas = [
    [" SUM(2,3)", " SUM(2|3)"], [" sum ( 2, 3 )", " sum ( 2| 3 )"],
    [" SUM(2|3)", " SUM(2|3)"], [" SUM(ABS(-2),3+4, SUM(.5,6))", " SUM(ABS(-2)|3+4| SUM(.5|6))"],
    [" ROUND(2.125,2)", " ((2.125) ROUND (2))"],
    [" round ( 2.125 , 2 )", " ((2.125 ) round (2 ))"],
    [" AND(1,0)", " ((1) AND (0))"], [" or(0,1)", " ((0) or (1))"]
  ];
  const {fields, body} = await convert(formulas.map(([source]) => field(`=${source}`, run("77"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), formulas.map(([, writer]) => [`ooow:${writer}`, "N0", "77"]));
  assert.equal(body, "77".repeat(formulas.length));
});
for (const complex of [false, true]) it(`bounds argument lists and keeps malformed lists opaque (${complex})`, async () => {
  const unsupported = ["= SUM(2,3)".padEnd(257), "= SUM(,2)", "= SUM(2,)", "= SUM(2,,3)", "= SUM(2,+)", "= 2,3", "= (2,3)", "= SUM((2,3))", "= SUM(2,3", "= SUM(2,3))", "= SUM(2,3)4", "= SUM(2,A1)"];
  const deep = "= " + "SUM(1,".repeat(35) + "2" + ")".repeat(35);
  const {fields, body} = await convert(field("= SUM(2,3)".padEnd(256), run("77"), complex) + field(deep, run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(2|3)", "77"], [`ooow:${deep.slice(1).replaceAll(",", "|")}`, "77"]]);
  assert.equal(body, "7777" + "Cache".repeat(unsupported.length));
});
for (const complex of [false, true]) it(`uses the document list separator for function arguments and infix conversion (${complex})`, async () => {
  const formulas = [
    [" SUM(2;3)", " SUM(2|3)"], [" SUM(2|3)", " SUM(2|3)"],
    [" SUM(ABS(-2);3+4; SUM(.5;6))", " SUM(ABS(-2)|3+4| SUM(.5|6))"],
    [" ROUND(2.125;2)", " ((2.125) ROUND (2))"],
    [" round ( 2.125 ; 2 )", " ((2.125 ) round (2 ))"],
    [" AND(2<3;NOT(3=2))", " ((2 L 3) AND (NOT(3 EQ 2)))"],
    [" OR(2<=3;3>=2)", " ((2 LEQ 3) OR (3 GEQ 2))"],
    [" SUM(2>3;2<>3)", " SUM(2 G 3|2 NEQ 3)"]
  ];
  const {fields, body, nodes} = await convert(run("Before; ") + formulas.map(([source]) => field(`=${source}`, run("7") + run("7"), complex)).join("") +
    field('FILLIN "Prompt; unchanged"', run("answer;"), complex) + run(" After;"), '<w:listSeparator w:val="&#59;"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), formulas.map(([, writer]) => [`ooow:${writer}`, "N0", "77"]));
  assert.equal(body, "Before; " + "77".repeat(formulas.length) + "answer; After;");
  const input = nodes.find(node => node.name === "text:text-input")!;
  assert.equal(attr(input, "text:description"), "Prompt; unchanged");
});
for (const complex of [false, true]) it(`bounds document-separated argument lists without changing opaque caches (${complex})`, async () => {
  const unsupported = ["= SUM(2;3)".padEnd(257), "= SUM(;2)", "= SUM(2;)", "= SUM(2;;3)", "= SUM(2;+)", "= 2;3", "= (2;3)", "= SUM((2;3))", "= SUM(2;3", "= SUM(2;3))", "= SUM(2;3)4", "= SUM(2;A1)"];
  const deep = "= " + "SUM(1;".repeat(35) + "2" + ")".repeat(35);
  const {fields, body} = await convert(field("= SUM(2;3)".padEnd(256), run("77"), complex) + field(deep, run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache;"), complex)).join(""), '<w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(2|3)", "77"], [`ooow:${deep.slice(1).replaceAll(";", "|")}`, "77"]]);
  assert.equal(body, "7777" + "Cache;".repeat(unsupported.length));
  assert.equal((await convert(field("= SUM(2;3)", run("77"), complex))).fields.length, 0, "an absent setting uses Word's comma default");
});
// Recorded WASM decimal-literals and decimal-dot-control inputs use en-US,
// list separator ;, and independently configured decimal symbols. Both field
// encodings export ooow: 2.5 + 3.5 / N0 / 77; fresh ODT-to-DOCX rereads
// restore =2.5 + 3.5. These compact in-memory cases preserve that stale cache.
for (const complex of [false, true]) for (const symbol of [",", "."])
it(`retains recorded configured decimal operands (${symbol}, ${complex})`, async () => {
  const {fields, body} = await convert(run("Answer: ") + field(`= 2${symbol}5 + 3${symbol}5`, run("7") + run("7"), complex) + run(" End."),
    `<w:decimalSymbol w:val="${symbol}"/><w:listSeparator w:val=";"/>`);
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), [["ooow: 2.5 + 3.5", "N0", "77"]]);
  assert.equal(body, "Answer: 77 End.");
});
// Compact recorded Matbee 2.7.2 cases: both encodings preserve N0/cache 77.
// Fresh actual WASM ODT-to-DOCX rereads retain each scientific instruction;
// ordinary decimal-comma en-US/de-DE/fr-FR controls also retain their fields.
for (const [instruction, writer, language, comma] of [
  ["= 1e3 + 2", " 1e3 + 2", "en-US", false],
  ["= 1E-3 + 2", " 1E-3 + 2", "en-US", false],
  ["= 2.5e+2 + 1", " 2.5e+2 + 1", "en-US", false],
  ["= 2,5e-2 + 1", " 2.5e-2 + 1", "en-US", true],
  ["= 2,5 + 3,5", " 2.5 + 3.5", "en-US", true],
  ["= 2,5 + 3,5", " 2.5 + 3.5", "de-DE", true],
  ["= 2,5 + 3,5", " 2.5 + 3.5", "fr-FR", true]
] as const) for (const complex of [false, true])
it(`retains recorded scientific operands and locale controls (${instruction}, ${language}, ${complex})`, async () => {
  const parts = readZipArchiveEntries(document(run("Answer: ") + field(instruction, run("7") + run("7"), complex) + run(" End."),
    comma ? '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>' : ""));
  parts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="${language}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {fields, body} = inspect(files.get("/source.odt")!);
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), [[`ooow:${writer}`, "N0", "77"]]);
  assert.equal(body, "Answer: 77 End.");
});
for (const complex of [false, true]) it(`preserves scientific spelling and existing formula translations (${complex})`, async () => {
  const formulas = [
    ["=1e3+2", "1e3+2"],
    ["= -01.50E+003 + .5e-02", " -01.50E+003 + .5e-02"],
    ["= SUM(2,5e-2;1E+3)", " SUM(2.5e-2|1E+3)"],
    ["= ROUND(2,5e+2;1)", " ((2.5e+2) ROUND (1))"],
    ["= 2E-3<=3e+2", " 2E-3 LEQ 3e+2"],
    ['= 2,5e-2 + 1 \\# "0.00"', " 2.5e-2 + 1"]
  ] as const;
  const {fields, body} = await convert(formulas.map(([instruction]) => field(instruction, run("77"), complex)).join(""),
    '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), formulas.map(([, writer]) => [`ooow:${writer}`, "77"]));
  assert.equal(body, "77".repeat(formulas.length));
  assert.equal(docxArithmeticInstruction("= SUM(1e2,3E-4)", ",", ","), " SUM(1e2|3E-4)");
  assert.equal(docxArithmeticInstruction("= 2,5e2", ";", "."), undefined);
});
for (const complex of [false, true]) it(`bounds scientific operands and rejects incomplete exponent suffixes (${complex})`, async () => {
  // No numeric conversion: even this exponent retains its authored digits.
  const bounded = "=1E+" + "9".repeat(252);
  const unsupported = [bounded + "9", "= 1e", "= 1E+", "= 1e-", "= e3", "= .e3", "= 1e+-2", "= 1e--2", "= 1e 2", "= 1e+ 2", "= 1 e2", "= 1e2e3", "= 1e2.3", "= 1e2,3", "= 1E+3A", "= 1e2 +", "= SUM(1e;2)"];
  const {fields, body} = await convert(field(bounded, run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache"), complex)).join(""),
    '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [[`ooow:${bounded.slice(1)}`, "77"]]);
  assert.equal(body, "77" + "Cache".repeat(unsupported.length));
});
for (const complex of [false, true]) it(`normalizes configured decimals independently of argument separators (${complex})`, async () => {
  const formulas = [
    [" SUM(2,5;3,5)", " SUM(2.5|3.5)"],
    [" SUM(ABS(-2,5);3,5)", " SUM(ABS(-2.5)|3.5)"],
    [" ROUND(2,125;2)", " ((2.125) ROUND (2))"],
    [" AND(2,5<3,5;3,5>2,5)", " ((2.5 L 3.5) AND (3.5 G 2.5))"],
    [" -2,50 + +3,500", " -2.50 + +3.500"],
    [" 2.5 + 3.5", " 2.5 + 3.5"]
  ];
  const {fields, nodes, body} = await convert(run("Before 2,5; ") + formulas.map(([source]) => field(`=${source}`, run("77"), complex)).join("") +
    field('FILLIN "Prompt 2,5; unchanged"', run("answer 3,5;"), complex), '<w:decimalSymbol w:val="&#44;"/><w:listSeparator w:val=";"/>');
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), formulas.map(([, writer]) => [`ooow:${writer}`, "N0", "77"]));
  assert.equal(body, "Before 2,5; " + "77".repeat(formulas.length) + "answer 3,5;");
  assert.equal(attr(nodes.find(node => node.name === "text:text-input")!, "text:description"), "Prompt 2,5; unchanged");
});
for (const complex of [false, true]) it(`bounds decimal operands and leaves unsupported syntax opaque (${complex})`, async () => {
  const unsupported = ["= ,5 + 2", "= 2, + 3", "= 2,,5 + 3", "= 2,5,6", "= 2.5,6", "= 2,5.6", "= 2, 5", "= 2,5e", '= 2,5 + \\# "0.00"', "= 2,5 + 3,5".padEnd(257)];
  const settings = '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>';
  const {fields, body} = await convert(field("= 2,5 + 3,5".padEnd(256), run("77"), complex) + unsupported.map(instruction => field(instruction, run("Cache 2,5;"), complex)).join(""), settings);
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: 2.5 + 3.5", "77"]]);
  assert.equal(body, "77" + "Cache 2,5;".repeat(unsupported.length));
});
for (const suffix of ["", ' \\# "0.00"']) it(`passes decimal settings and ignored number switches to header and footer formulas (${suffix})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/><w:footerReference w:type="default" r:id="f"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${r}/header" Target="header.xml"/><Relationship Id="f" Type="${r}/footer" Target="footer.xml"/></Relationships>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="${w}"><w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/></w:settings>`),
    "word/header.xml": encode(`<w:hdr xmlns:w="${w}"><w:p>${field("= 2,5 + 3,5" + suffix, run("77"), false)}</w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr xmlns:w="${w}"><w:p>${field("= SUM(2,5;3,5)" + suffix, run("77"), true)}</w:p></w:ftr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const styles = parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml")), {retainContent: true});
  const fields = [...elements(styles)].filter(node => node.name === "text:table-formula");
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: 2.5 + 3.5", "77"], ["ooow: SUM(2.5|3.5)", "77"]]);
});
it("requires the declared decimal comma and preserves list-separator precedence", async () => {
  for (const symbol of ["", '<w:decimalSymbol w:val="."/>', '<w:decimalSymbol w:val="x"/>']) {
    const {fields, body} = await convert(field("= 2,5 + 3,5", run("77"), false), symbol + '<w:listSeparator w:val=";"/>');
    assert.equal(fields.length, 0); assert.equal(body, "77");
  }
  const {fields} = await convert(field("= SUM(2,3)", run("77"), false), '<w:decimalSymbol w:val=","/>');
  assert.deepEqual(fields.map(node => attr(node, "text:formula")), ["ooow: SUM(2|3)"]);
});
for (const formula of ["= (2 + 3) * 4", "= ABS(-2)", "= SUM(2,3)", "= 2<=3", "= SUM(2;3)", "= 2,5 + 3,5", '= 2 / 3 \\# "0.00"', "= SUM(2,5;3,5)", "= 2,5e-2 + 1"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps formula output atomic and releases scratch storage (${formula}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(formula, run("77"), true), formula.includes("2,5") ? '<w:decimalSymbol w:val=","/><w:listSeparator w:val=";"/>' : formula.includes(";") ? '<w:listSeparator w:val=";"/>' : "");
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:table-formula ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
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
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const complex of [false, true]) it(`keeps empty formulas and existing numbered field types independent (${complex})`, async () => {
  const {fields, nodes, body} = await convert(field("= ABS(-2)", run(""), complex) + field("= (2 + 3) * 4", run(""), complex) +
    ["ROMAN", "alphabetic", "ARABIC"].map(format => field(`SEQ Figure \\* ${format}`, run("77"), complex)).join("") +
    field("TITLE", run("Title cache"), complex) + field("= 2 + 3", run(""), complex));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: ABS(-2)", ""], ["ooow: (2 + 3) * 4", ""], ["ooow: 2 + 3", ""]]);
  assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => [attr(node, "style:num-format"), text(node)]), [["I", "77"], ["a", "77"], ["1", "77"]]);
  assert.equal(text(nodes.find(node => node.name === "text:title")!), "Title cache");
  assert.equal(body, "777777Title cache");
});

for (const setting of ["listSeparator", "decimalSymbol"]) it(`bounds the document ${setting} setting before replacing output`, async () => {
  const input = document(field("= SUM(2;3)", run("77"), true), `<w:${setting} w:val="${";".repeat(4097)}"/>`);
  const saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("attribute"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.odt"), saved);
});
