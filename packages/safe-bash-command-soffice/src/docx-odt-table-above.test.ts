import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {docxTableAbove} from "./docx-table-above.js";
import {OfficeXml} from "./retained-office-xml.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(complex: boolean, instruction = "= SUM(ABOVE)", cache = run("77", '<w:i/><w:color w:val="663399"/>')) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 7))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(7))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="224466"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
const cell = (content: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p>${content}</w:p></w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
function document(rows: string, tail = "") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr/>${rows}</w:tbl><w:p><w:r><w:br w:type="page"/></w:r>${run("Body page two.")}${tail}</w:p></w:body></w:document>`)});
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {root, nodes, fields: nodes.filter(node => node.name === "text:table-formula"), cells: nodes.filter(node => node.name === "table:table-cell").map(text)};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return inspect(files.get("/source.odt")!);
}

// Compact actual @matbee/libreoffice-converter 2.7.2 recordings (wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, reported LibreOfficeDev 24.8.8.0.0).
// Simple and complex = SUM(ABOVE), inputs 2/3, cache 77: ODT formula below,
// display 5, two pages. Actual original/edited ODT PDF reopenings display 5/13
// after editing only input 2 to 10; reverse DOCX restores =SUM(A2:A1).
// Explanatory d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 source is not build
// attestation. No live oracle runs here; fresh external reopenings are separate.
for (const label of ["", "1 Item", "-1 Item", "0 Item", "12 Item"])
for (const complex of [false, true]) it(`retains the recorded live table formula and surrounding content (${complex}, ${label})`, async () => {
  const input = document((label ? row(cell(run(label))) : "") + row(cell(run("2"))) + row(cell(run("3"))) + row(cell(run("Answer: ") + field(complex) + run(" End."))));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, fields, cells} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), attr(node, "style:data-style-name"), text(node)]), [[`ooow: SUM(<A${label ? 3 : 2}:A1>)`, "N0", "5"]]);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(fields[0]!.children.length, 0);
    assert.deepEqual(cells, [...(label ? [label] : []), "2", "3", "Answer: 5 End."]);
    assert.ok(text(root).includes("Body page two."));
    assert.equal(nodes.filter(node => attr(node, "fo:break-before") === "page").length, 1);
    const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), complex ? "bold" : "normal");
    assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
    assert.equal(attr(properties, "fo:color"), complex ? "#224466" : "#663399");
  } finally {await fs.destroy();}
});
for (const complex of [false, true]) it(`uses the owning column, refreshes split caches and keeps literal/standalone controls (${complex})`, async () => {
  const input = document(row(cell(run("100")), cell(run("10"))) + row(cell(run("200")), cell(run("3"))) +
    row(cell(run("SUM(ABOVE) 77")), cell(field(complex, "= SUM(ABOVE)", run("7") + run("7")) + field(complex))),
    run("SUM(ABOVE) 77") + field(complex, "= 2 + 3") + field(complex));
  const {fields, cells, root} = await convert(input);
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<B2:B1>)", "13"], ["ooow: SUM(<B2:B1>)", "13"], ["ooow: 2 + 3", "77"]]);
  assert.deepEqual(cells, ["100", "10", "200", "3", "SUM(ABOVE) 77", "1313"]);
  assert.ok(text(root).includes("Body page two.SUM(ABOVE) 777777"));
});

for (const complex of [false, true]) it(`bounds instructions and keeps unqualified table fields opaque (${complex})`, async () => {
  const instructions = ["= SUM(ABOVE)".padEnd(257), "= SUM(ABOVE)+1", "=SUM(AB OVE)", "=SUM(LEFT)", "=SUM(A1:A2)", "=2+3"];
  const {fields, cells} = await convert(document(row(cell(run("2"))) + row(cell(run("3"))) +
    row(cell(instructions.map(instruction => field(complex, instruction)).join("")))));
  assert.equal(fields.length, 0);
  assert.deepEqual(cells, ["2", "3", "77".repeat(instructions.length)]);
});
it("keeps the nearest contiguous numeric range and skips ordinary header text", async () => {
  const {fields, cells} = await convert(document(row(cell(run("100"))) + row(cell(run("Header"))) + row(cell(run("-2"))) + row(cell(run("0") + run("3"))) + row(cell(field(false)))));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A4:A3>)", "1"]]);
  assert.deepEqual(cells, ["100", "Header", "-2", "03", "1"]);
});
// Recorded ODT ranges and displays from the same actual WASM runtime above.
// The nearest cell belongs to the range even when blank; an all-text range
// reaches the table border and sums to zero.
for (const sample of [
  {name: "base", values: ["2", "3"], range: "A2:A1", result: "5"},
  {name: "label", values: ["Label", "2", "3"], range: "A3:A2", result: "5"},
  {name: "separator", values: ["7", "", "2", "3"], range: "A4:A3", result: "5"},
  {name: "nearblank", values: ["2", "3", ""], range: "A3:A1", result: "5"},
  {name: "alltext", values: ["one", "two"], range: "A2:A1", result: "0"},
  // Recorded digit-bearing labels remain nonvalues. Nearby labels are retained
  // while searching for the numeric block; all-label ranges reach the border.
  {name: "top digit label", values: ["Item 1", "2", "3"], range: "A3:A2", result: "5"},
  {name: "middle digit label", values: ["7", "Item 1", "3"], range: "A3:A3", result: "3"},
  {name: "near digit label", values: ["2", "3", "Item 1"], range: "A3:A1", result: "5"},
  {name: "all digit labels", values: ["Item 1", "Item 2"], range: "A2:A1", result: "0"},
  // Recorded Unicode labels use the same text boundary, including uncased letters.
  {name: "accented digit label", values: ["Étage 1", "2", "3"], range: "A3:A2", result: "5"},
  {name: "CJK digit label", values: ["項目 1", "2", "3"], range: "A3:A2", result: "5"},
  {name: "Arabic digit label", values: ["بند 1", "2", "3"], range: "A3:A2", result: "5"},
  {name: "accented label control", values: ["Étage", "2", "3"], range: "A3:A2", result: "5"},
  {name: "CJK label control", values: ["項目", "2", "3"], range: "A3:A2", result: "5"},
  {name: "Arabic label control", values: ["بند", "2", "3"], range: "A3:A2", result: "5"},
  // Recorded integer-prefix labels classify into the range but contribute zero.
  // All four reference ODTs reopen with 5; changing only A1 to 10 gives 15.
  {name: "integer-prefix one label", values: ["1 Item", "2", "3"], range: "A3:A1", result: "5"},
  {name: "integer-prefix negative label", values: ["-1 Item", "2", "3"], range: "A3:A1", result: "5"},
  {name: "integer-prefix zero label", values: ["0 Item", "2", "3"], range: "A3:A1", result: "5"},
  {name: "integer-prefix twelve label", values: ["12 Item", "2", "3"], range: "A3:A1", result: "5"},
  {name: "integer-prefix letter control", values: ["Item 1", "2", "3"], range: "A3:A2", result: "5"},
  {name: "integer-prefix one control", values: ["1", "2", "3"], range: "A3:A1", result: "6"},
  {name: "integer-prefix negative control", values: ["-1", "2", "3"], range: "A3:A1", result: "4"},
  {name: "integer-prefix twelve control", values: ["12", "2", "3"], range: "A3:A1", result: "17"},
  {name: "negative", values: ["-2", "3"], range: "A2:A1", result: "1"},
  // Actual ODT/PDF reopening retains 25% and displays 3.25, not cache 77.
  {name: "percent", values: ["25%", "3"], range: "A2:A1", result: "3.25"},
  {name: "negative percent", values: ["-25%", "3"], range: "A2:A1", result: "2.75"},
  {name: "whole percent", values: ["100%", "3"], range: "A2:A1", result: "4"},
  {name: "zero percent", values: ["0%", "3"], range: "A2:A1", result: "3"},
  {name: "fractional percent", values: ["12.5%", "3"], range: "A2:A1", result: "3.13"},
  {name: "spaced percent", values: ["25 %", "3"], range: "A2:A1", result: "3.25"},
  {name: "two percentages", values: ["25%", "10%"], range: "A2:A1", result: "0.35"},
  {name: "integer control", values: ["25", "3"], range: "A2:A1", result: "28"},
  // Actual WASM English/default document recordings distinguish range membership
  // from numeric evaluation: decimal commas contribute zero, thousands do not.
  {name: "decimal comma", values: ["2,5", "3"], range: "A2:A1", result: "3"},
  {name: "negative comma", values: ["-2,5", "3"], range: "A2:A1", result: "3"},
  {name: "zero comma", values: ["0,5", "3"], range: "A2:A1", result: "3"},
  {name: "thousands", values: ["2,500", "3"], range: "A2:A1", result: "2503"},
  {name: "grouped fraction", values: ["1,234.5", "3"], range: "A2:A1", result: "1237.5"},
  {name: "ungrouped integer", values: ["2500", "3"], range: "A2:A1", result: "2503"},
  // Recorded plain decimals retain the same live range; only the total's display
  // is rounded. Input spelling, including trailing zeroes, stays unchanged.
  {name: "decimal half", values: ["2.5", "3"], range: "A2:A1", result: "5.5"},
  {name: "negative decimal", values: ["-2.5", "3"], range: "A2:A1", result: "0.5"},
  {name: "decimal eighth", values: ["0.125", "3"], range: "A2:A1", result: "3.13"},
  {name: "decimal precision", values: ["1.2345", "3"], range: "A2:A1", result: "4.23"},
  {name: "decimal tie", values: ["2.555", "3"], range: "A2:A1", result: "5.56"},
  {name: "decimal trailing zero", values: ["2.50", "3"], range: "A2:A1", result: "5.5"},
  // Recorded input-only ODT edits recalculate on actual WASM reopening.
  {name: "edited percent", values: ["50%", "3"], range: "A2:A1", result: "3.5"},
  {name: "edited negative", values: ["-50%", "3"], range: "A2:A1", result: "2.5"},
  {name: "edited two percentages", values: ["50%", "10%"], range: "A2:A1", result: "0.6"}
]) it(`retains the recorded table range and result: ${sample.name}`, async () => {
  const {fields, cells} = await convert(document(sample.values.map(value => row(cell(run(value)))).join("") + row(cell(field(false)))));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [[`ooow: SUM(<${sample.range}>)`, sample.result]]);
  assert.deepEqual(cells, [...sample.values, sample.result]);
});
it("keeps leading-letter labels split across runs and preserves the live field", async () => {
  // Additional spelling/field-encoding checks, not fresh reference recordings.
  for (const label of ["Item1", "item2.5", "Item 1,2", "Item 25%", " Item 1 ", "Étage 1", "項目 1", "بند 1", "𠀀 1", "Étage 1"]) {
    const {fields, cells, root} = await convert(document(row(cell(run("2"))) + row(cell(run("3"))) +
      row(cell(run(label.slice(0, 2)) + run(label.slice(2)))) +
      row(cell(run("Answer: ") + field(true) + run(" End.")))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A3:A1>)", "5"]]);
    assert.deepEqual(cells, ["2", "3", label, "Answer: 5 End."]);
    assert.ok(text(root).includes("Body page two."));
  }
});
it("preserves integer-prefix labels across runs, range boundaries and input edits", async () => {
  // Supplemental source checks; fresh WASM input-edit reopening stays external.
  for (const [values, range, total] of [
    [[" 12 Item ", "2", "3"], "A3:A1", "5"],
    [["+12 Item", "2", "3"], "A3:A1", "5"],
    [["7", "1 Item", "3"], "A3:A1", "10"],
    [["2", "3", "-1 Item"], "A3:A1", "5"],
    [["1 Item", "12 Item"], "A2:A1", "0"],
    [["7", "Item 1", "1 Item", "3"], "A4:A3", "3"],
    [["10", "2", "3"], "A3:A1", "15"]
  ] as const) {
    const {fields, cells} = await convert(document(values.map(value => row(cell(run(value.slice(0, 2)) + run(value.slice(2))))).join("") +
      row(cell(run("Answer: ") + field(true) + run(" End.")))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [[`ooow: SUM(<${range}>)`, total]]);
    assert.deepEqual(cells, [...values, `Answer: ${total} End.`]);
  }
});
it("keeps integer-prefix labels within the complete split-run value bound", async () => {
  for (const length of [256, 257]) {
    const label = "1 " + "I".repeat(length - 2);
    const {fields, cells} = await convert(document(row(cell(run(label.slice(0, 128)) + run(label.slice(128)))) +
      row(cell(run("2"))) + row(cell(run("3"))) + row(cell(field(false)))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), length === 256 ? [["ooow: SUM(<A3:A1>)", "5"]] : []);
    assert.deepEqual(cells, [label, "2", "3", length === 256 ? "5" : "77"]);
  }
});
it("keeps Unicode label qualification within the existing value bound", async () => {
  for (const length of [254, 255]) {
    const label = "É" + "1".repeat(length);
    const {fields, cells} = await convert(document(row(cell(run(label))) + row(cell(run("2"))) +
      row(cell(run("3"))) + row(cell(field(false)))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]),
      length === 254 ? [["ooow: SUM(<A3:A2>)", "5"]] : []);
    assert.deepEqual(cells, [label, "2", "3", length === 254 ? "5" : "77"]);
  }
});
it("does not broaden qualification to unsupported numeric-leading or nonletter labels", async () => {
  // These remain outside the qualified subset, not recorded parity claims.
  for (const value of ["1Item", "1.5 Item", "1,5 Item", "1e2 Item", "1 Item 2", "1  Item", "1 Item!", "9007199254740992 Item", "1 項目", "١ Item 1", "１ Item 1", "① Item 1", "Ⅰ Item 1", "€2.50", "😀 1", "_Item 1", "́Item 1"]) {
    const {fields, cells} = await convert(document(row(cell(run(value))) + row(cell(run("2"))) +
      row(cell(run("3"))) + row(cell(field(false)))));
    assert.equal(fields.length, 0, value);
    assert.deepEqual(cells, [value, "2", "3", "77"]);
  }
});
it("recalculates decimal inputs without changing the instruction or stale cache", async () => {
  // These arithmetic checks supplement the recorded matrix; actual ODT
  // reopenings are verified separately, not simulated by this converter.
  for (const [first, second, result] of [
    ["+2.50", "3", "5.5"], ["-2.50", "3", "0.5"], ["10.50", "3", "13.5"],
    ["0.125", "0.125", "0.25"], ["-0.125", "-0.125", "-0.25"]
  ] as const) {
    const {fields, cells} = await convert(document(row(cell(run(first.slice(0, 2)) + run(first.slice(2)))) +
      row(cell(run(second))) + row(cell(run("Answer: ") + field(true) + run(" End.")))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A2:A1>)", result]]);
    assert.deepEqual(cells, [first, second, `Answer: ${result} End.`]);
  }
});
it("sums signed percentage text split across runs without changing its spelling", async () => {
  for (const [value, result] of [["25", "3.25"], ["-25", "2.75"], ["+100", "4"], ["0", "3"], ["12.5", "3.13"], ["25 ", "3.25"]] as const) {
    const {fields, cells, root} = await convert(document(row(cell(run(value) + run("%"))) + row(cell(run("3"))) +
      row(cell(run("Answer: ") + field(true) + run(" End.")))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A2:A1>)", result]]);
    assert.deepEqual(cells, [value + "%", "3", `Answer: ${result} End.`]);
    assert.ok(text(root).includes("Body page two."));
  }
});
it("retains a complex formula over comma text split across runs", async () => {
  const {fields, cells, root} = await convert(document(row(cell(run("1,") + run("234.5"))) + row(cell(run("3"))) +
    row(cell(run("Answer: ") + field(true) + run(" End.")))));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A2:A1>)", "1237.5"]]);
  assert.deepEqual(cells, ["1,234.5", "3", "Answer: 1237.5 End."]);
  assert.ok(text(root).includes("Body page two."));
});
it("rounds the percentage sum only after accumulating its inputs", async () => {
  for (const [values, result] of [
    [["12.5%", "12.5%"], "0.25"],
    [["12.5%", "-3"], "-2.88"],
    [["14.5%"], "0.15"],
    [["-0.1%"], "0"]
  ] as const) {
    const {fields, cells} = await convert(document(values.map(value => row(cell(run(value)))).join("") + row(cell(field(false)))));
    assert.deepEqual(fields.map(text), [result]);
    assert.deepEqual(cells, [...values, result]);
  }
});
it("refreshes the retained near-blank range after editing only the input", async () => {
  for (const [input, result] of [["2", "5"], ["10", "13"]] as const) {
    const {fields, cells} = await convert(document(row(cell(run(input))) + row(cell(run("3"))) + row(cell("")) + row(cell(field(true)))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<A3:A1>)", result]]);
    assert.deepEqual(cells, [input, "3", "", result]);
  }
});
it("keeps trailing nonvalues with the nearest numeric block and uses the border without numbers", async () => {
  for (const [values, range, result] of [
    [["7", "", "2", "3", "tail", ""], "A6:A3", "5"],
    [["", ""], "A2:A1", "0"],
    [["text"], "A1:A1", "0"],
    [[], "", "77"]
  ] as const) {
    const {fields, cells} = await convert(document(values.map(value => row(cell(run(value)))).join("") + row(cell(field(false)))));
    assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), range ? [[`ooow: SUM(<${range}>)`, result]] : []);
    assert.equal(cells.at(-1), result);
  }
});
for (const value of ["1".repeat(257), "text".repeat(65), "I" + "1".repeat(256), "1e309", "1.2.5", "2-5", "2.5kg", "$2.50", "2026-12-20", "9007199254740992", "9,007,199,254,740,992", "1,2,3", "2,,500", "2,500.5.1", "2,5%", "1.2.5%", "1e2%", "2 5%", "25%%", "9007199254740992%", "0".repeat(254) + "25%"])
it(`does not calculate from unqualified numeric input (${value.length})`, async () => {
  const {fields, cells} = await convert(document(row(cell(run(value))) + row(cell(field(false)))));
  assert.equal(fields.length, 0);
  assert.equal(cells.at(-1), "77");
});
it("keeps merged table ranges opaque", async () => {
  const {fields, cells} = await convert(document(row(cell(run("2"), '<w:vMerge w:val="restart"/>')) + row(cell(run(""), '<w:vMerge/>')) + row(cell(field(false)))));
  assert.equal(fields.length, 0);
  assert.equal(cells.at(-1), "77");
});
it("keeps sums outside the safe numeric bounds opaque", async () => {
  for (const values of [["9,007,199,254,740,991", "1"], ["9007199254740991", "1"], ["-9007199254740991", "-1"], ["9007199254740991", "100%"]]) {
    const {fields, cells} = await convert(document(values.map(value => row(cell(run(value)))).join("") + row(cell(field(false)))));
    assert.equal(fields.length, 0);
    assert.deepEqual(cells, [...values, "77"]);
  }
});
it("uses column names beyond Z without retaining a whole table", async () => {
  const inputs = Array.from({length: 26}, () => cell(run("100")));
  const {fields} = await convert(document(row(...inputs, cell(run("2"))) + row(...inputs, cell(run("3"))) + row(...inputs, cell(field(false)))));
  assert.deepEqual(fields.map(node => [attr(node, "text:formula"), text(node)]), [["ooow: SUM(<AA2:AA1>)", "5"]]);
});
for (const complex of [false, true]) it(`replaces a complete large cache once, including multibyte chunk boundaries (${complex})`, async () => {
  const {fields, cells} = await convert(document(row(cell(run("2"))) + row(cell(run("3"))) +
    row(cell(run("Answer: ") + field(complex, "= SUM(ABOVE)", run("x".repeat(16383) + "🚀") + run("stale")) + run(" End.")))));
  assert.deepEqual(fields.map(text), ["5"]);
  assert.equal(cells.at(-1), "Answer: 5 End.");
});
for (const inputKind of ["integer", "percentage", "comma", "decimal", "digit label", "Unicode label", "integer-prefix label"]) for (const mode of ["cancel range", "storage failure", "cancel publication", "output limit"] as const)
it(`keeps table formula output atomic and releases scratch storage (${mode}, ${inputKind})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const values = inputKind === "integer-prefix label" ? ["1 Item", "2", "3"] : inputKind === "Unicode label" ? ["2", "3", "項目 1"] : inputKind === "digit label" ? ["2", "3", "Item 1"] : inputKind === "decimal" ? ["-2.5", "0.125", "2.50"] : inputKind === "comma" ? ["2,5", "2,500", "1,234.5"] : inputKind === "percentage" ? ["12.5%", "25 %", "3"] : mode === "cancel range" || mode === "storage failure" ? ["2", "3", ""] : ["one", "two"];
  const input = document(values.map(value => row(cell(run(value)))).join("") + row(cell(field(true))));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "", rangeRows = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:table-formula ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const elements = OfficeXml.prototype.elements;
  t.mock.method(OfficeXml.prototype, "elements", async function*(this: OfficeXml, ...args: Parameters<OfficeXml["elements"]>) {
    yield* elements.apply(this, args);
    if (mode === "cancel range" && args[2].includes("gridBefore") && ++rangeRows === values.length) { reached = true; controller.abort(failure); }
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
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const value of ["1", "1 Item", "", "text", "Item 1", "項目 1", "25%", "12.5 %", "2,5", "2,500", "0.125"]) it(`bounds range lookup at 1024 rows and 63 columns (${value})`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const source = `<w:tbl>${row(cell(run(value))).repeat(1023)}${row(cell(field(false))).repeat(2)}</w:tbl>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const tables = indexed.elements(0, indexed.count, ["tbl"]);
    const table = (await tables.next()).value!;
    let count = 0;
    for await (const target of indexed.elements(table.open + 1, table.end, ["tc"])) {
      if (++count < 1024) continue;
      assert.deepEqual(await docxTableAbove(indexed, table, target, 0), count === 1024 ? {range: "<A1023:A1>", result: value === "0.125" ? "127.88" : value === "2,500" ? "2557500" : value === "1" ? "1023" : value === "25%" ? "255.75" : value === "12.5 %" ? "127.88" : "0"} : undefined);
      assert.equal(await docxTableAbove(indexed, table, target, 63), undefined);
    }
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
