import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: [string, boolean][]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const runs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  const actual: [string, boolean][] = [];
  for (const run of runs) {
    const properties = run.children.find(node => node.localName === "rPr");
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    actual.push(...Array.from(text, character => [character, !!properties?.children.find(node => node.localName === "i" && !["0", "false", "off"].includes(attr(node, "val") ?? "true"))] as [string, boolean]));
  }
  assert.deepEqual(actual, expected.flatMap(([text, italic]) => Array.from(text, character => [character, italic])));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel Asian italic conversion");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.odt", input); await writeFuseFile(backing, "/source.docx", previous);
    let diagnostic = "";
    const pending = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(""),
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/source.odt"]),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (failure) {
      await assert.rejects(async () => await pending, failure === "output limit" ? {message: "Output byte limit exceeded"} : error => error === reason);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), previous);
    } else assert.equal((await pending).exitCode, 0, diagnostic);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    return await readFuseFile(backing, "/source.docx");
  } finally {await backing.destroy();}
}


const {cases} = JSON.parse(await readFile(new URL("./odt-docx-asian-italic-cases.json", import.meta.url), "utf8")) as {cases: {name: string; runs: [string, boolean][]}[]};
for (const entry of cases) it(`preserves recorded independent East Asian postures: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-italic/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.runs);
});
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, automatic: string, named = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("inherits postures independently and restores nested spans and paragraphs", async () => {
  // Inheritance is a semantic regression, not claimed reference-export parity.
  const input = document('<text:p>甲A</text:p><text:p text:style-name="Child">乙B<text:span text:style-name="Asian">丙C<text:span text:style-name="Western">丁D</text:span>戊E</text:span>己F<text:span text:style-name="Asian"/>庚G</text:p><text:p>辛H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Asian", "text", 'style:font-style-asian="normal"') + style("Western", "text", 'fo:font-style="italic"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="normal" style:font-style-asian="normal" style:font-style-complex="italic"/></style:default-style>' + style("Parent", "paragraph", 'style:font-style-asian="italic"'));
  const output = await convert(input);
  inspect(output, [["甲A", false], ["乙", true], ["B丙C丁", false], ["D", true], ["戊E", false], ["己", true], ["F", false], ["庚", true], ["G辛H", false]]);
  const runs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(node => node.localName === "r");
  for (const run of runs) assert.ok(run.children.find(node => node.localName === "rPr")?.children.some(node => node.localName === "iCs" && !["0", "false", "off"].includes(attr(node, "val") ?? "true")));
});
it("keeps CJK neutral when only Western posture is authored", async () => {
  inspect(await convert(document('<text:p text:style-name="P">中文AB</text:p>', style("P", "paragraph", 'fo:font-style="italic"'))), [["中文", false], ["AB", true]]);
});
it("keeps UTF-8 and escaped text intact across bounded reads and script boundaries", async () => {
  const latin = "a".repeat(16383), asian = "𠀀中かなカナ한글".repeat(800);
  inspect(await convert(document(`<text:p text:style-name="P">${latin}${asian}&amp;&lt;Z</text:p>`, style("P", "paragraph", 'fo:font-style="normal" style:font-style-asian="italic"'))), [[latin, false], [asian, true], ["&<Z", false]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps Asian-italic conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="P">中文AB</text:p>', style("P", "paragraph", 'style:font-style-asian="italic"')), failure);
});
it("keeps unrelated formatting and independent sizes when splitting mixed scripts", async () => {
  const output = await convert(document('<text:p text:style-name="P">中文AB中文12</text:p>', style("P", "paragraph", 'fo:font-style="italic" style:font-style-asian="normal" fo:font-size="12pt" style:font-size-asian="24pt" fo:font-weight="bold" style:font-weight-asian="bold" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single" style:letter-kerning="false" fo:letter-spacing="1pt"')));
  inspect(output, [["中文", false], ["AB", true], ["中文", false], ["12", true]]);
  const runs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(node => node.localName === "r");
  assert.equal(runs.length, 4);
  assert.deepEqual(runs.map(run => attr(run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "sz"), "val")), ["48", "24", "48", "24"]);
  for (const run of [runs[0]!, runs[2]!]) assert.equal(attr(run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "i"), "val"), "0");
  const properties = runs.map(run => run.children.find(node => node.localName === "rPr")!.children.filter(node => node.localName !== "sz" && node.localName !== "i").map(node => [node.localName, node.attributes.map(attribute => [attribute.localName, attribute.value])]));
  for (const value of properties) assert.deepEqual(value, properties[0]);
  for (const name of ["b", "u", "color", "spacing"]) assert.ok(properties[0]!.some(property => property[0] === name));
});
