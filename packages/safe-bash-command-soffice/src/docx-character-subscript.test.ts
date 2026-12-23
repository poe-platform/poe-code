import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-character-subscript/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-character-subscript/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function odtRuns(output: Uint8Array, story: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const root = nodes.find(node => node.localName === story)!;
  assert.ok(root, story);
  return [...elements(root)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {text: text(span), position: attr(properties, "text-position"), font: attr(properties, "font-family"), size: attr(properties, "font-size")};
  });
}
type Route = "command" | "sync" | "async" | "file";
async function convert(input: Uint8Array, format: "pdf" | "odt", route: Route = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
function glyphs(output: Uint8Array) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 0.051, `${label}: ${actual}, expected ${expected}`);
}

// Exact inputs and compact recorded measurements from the supplied WASM packet.
// The packet's zero-position story failures were independent of style position;
// their original reference measurements remain authoritative after that repair.
for (const row of recorded.cases) for (const route of ["command", "sync"] as const)
it(`preserves negative character position: ${row.story}/${row.mode} (${route})`, async () => {
  const input = fixture(row.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const actual = glyphs(await convert(input, "pdf", route));
  const allText = actual.map(g => g.unicode).join("");
  const start = allText.indexOf("Mixed Case");
  assert.ok(start >= 0, allText);
  const mixed = actual.slice(start, start + 10), normal = actual.slice(start + 10, start + 17);
  assert.equal(normal.map(g => g.unicode).join(""), " Normal");
  for (const g of mixed) {close(g.fontSize, row.size, "script size"); assert.equal(g.fontName, "LiberationSans");}
  for (const g of normal) {close(g.fontSize, 18, "normal size"); close(g.baselineY, normal[0]!.baselineY, "normal baseline");}
  close(792 - mixed[0]!.baselineY, row.y, "script baseline");
  close(792 - normal[0]!.baselineY, row.normalY, "normal baseline");
});

for (const row of recorded.cases.filter(row => row.mode.startsWith("inherited")))
it(`retains editable automatic subscript in ODT: ${row.story}/${row.mode}`, async () => {
  const runs = odtRuns(await convert(fixture(row.name), "odt"), row.story);
  assert.equal(runs.map(run => run.text).join(""), "Mixed Case Normal");
  for (const run of runs) {assert.equal(run.font, "Arial"); assert.equal(run.size, "18pt");}
  assert.deepEqual(runs.map(run => [run.text, run.position]), [["Mixed Case", "sub 58%"], [" Normal", undefined]]);
});

for (const route of ["async", "file"] as const) it(`preserves the named header fixture through ${route}`, async () => {
  const input = fixture("editable-story-position-lower-header-inherited");
  const actual = glyphs(await convert(input, "pdf", route));
  close(actual.find(g => g.unicode === "M")!.fontSize, 10.4, "subscript size");
  assert.equal(odtRuns(await convert(input, "odt", route), "header")[0]!.position, "sub 58%");
});

const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, properties: string, parent = "") => `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${id}"/>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
for (const route of ["command", "sync"] as const)
it(`resolves negative position and alignment in nearest style order (${route})`, async () => {
  const cases = [
    ["A", "Lower", "", 10.4], ["B", "Child", "", 10.4], ["C", "Zero", "", 10.4],
    ["D", "Far", "", 10.4], ["E", "Reset", "", 18], ["F", "LowerReset", "", 10.4],
    ["G", "Lower", '<w:vertAlign w:val="baseline"/>', 18],
    ["H", "Lower", '<w:position w:val="-6"/>', 18], ["I", "Lower", '<w:position w:val="0"/>', 10.4],
    ["J", "", "", 18]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${w}><w:body><w:p>${cases.map(([value, id, direct]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${id ? `<w:rStyle w:val="${id}"/>` : ""}${direct}</w:rPr><w:t>${value}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${w}>${style("Lower", '<w:position w:val="-6"/>')}${style("Child", "", "Lower")}${style("Zero", '<w:position w:val="0"/>', "Lower")}${style("Far", '<w:position w:val="-20"/>')}${style("Reset", '<w:vertAlign w:val="baseline"/>', "Lower")}${style("LowerReset", '<w:position w:val="-2"/>', "Reset")}</w:styles>`)
  });
  const actual = glyphs(await convert(input, "pdf", route));
  assert.equal(actual.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  for (const [index, [value, , , size]] of cases.entries()) close(actual[index]!.fontSize, size, `${value} size`);
  close(actual[7]!.baselineY - actual[9]!.baselineY, -3.5, "direct fixed offset");
});
