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
function inspect(output: Uint8Array, expected: [string, number][], complexSize?: string) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const runs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  const actual: [string, number][] = [];
  for (const run of runs) {
    const properties = run.children.find(node => node.localName === "rPr");
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    assert.equal(attr(properties?.children.find(node => node.localName === "szCs"), "val"), complexSize);
    actual.push(...Array.from(text, character => [character, Number(attr(properties?.children.find(node => node.localName === "sz"), "val"))] as [string, number]));
  }
  assert.deepEqual(actual, expected.flatMap(([text, size]) => Array.from(text, character => [character, size])));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel Asian size conversion");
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


const {cases} = JSON.parse(await readFile(new URL("./odt-docx-asian-size-cases.json", import.meta.url), "utf8")) as {cases: {name: string; runs: [string, number][]}[]};
for (const entry of cases) it(`preserves recorded independent East Asian sizes: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-size/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.runs, "24");
});
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, automatic: string, named = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("inherits sizes independently and restores nested spans and paragraphs", async () => {
  const input = document('<text:p>甲A</text:p><text:p text:style-name="Child">乙B<text:span text:style-name="Asian">丙C<text:span text:style-name="Western">丁D</text:span>戊E</text:span>己F<text:span text:style-name="Asian"/>庚G</text:p><text:p>辛H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Asian", "text", 'style:font-size-asian="12pt"') + style("Western", "text", 'fo:font-size="20pt"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="10pt" style:font-size-asian="16pt" style:font-size-complex="30pt"/></style:default-style>' + style("Parent", "paragraph", 'style:font-size-asian="24pt"'));
  inspect(await convert(input), [["甲", 32], ["A", 20], ["乙", 48], ["B", 20], ["丙", 24], ["C", 20], ["丁", 24], ["D", 40], ["戊", 24], ["E", 20], ["己", 48], ["F", 20], ["庚", 48], ["G", 20], ["辛", 32], ["H", 20]], "60");
});
it("keeps CJK at its own default when only Western size is authored", async () => {
  inspect(await convert(document('<text:p text:style-name="P">中文AB</text:p>', style("P", "paragraph", 'fo:font-size="24pt"'))), [["中文", 24], ["AB", 48]]);
});
it("keeps UTF-8 and escaped text intact across bounded reads and script boundaries", async () => {
  const latin = "a".repeat(16383), asian = "𠀀中かなカナ한글".repeat(800);
  inspect(await convert(document(`<text:p text:style-name="P">${latin}${asian}&amp;&lt;Z</text:p>`, style("P", "paragraph", 'fo:font-size="12pt" style:font-size-asian="24pt"'))), [[latin, 24], [asian, 48], ["&<Z", 24]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps Asian-size conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="P">中文AB</text:p>', style("P", "paragraph", 'style:font-size-asian="24pt"')), failure);
});

it("keeps unrelated run formatting when splitting mixed scripts", async () => {
  const output = await convert(document('<text:p text:style-name="P">中文AB中文12</text:p>', style("P", "paragraph", 'fo:font-size="12pt" style:font-size-asian="24pt" fo:font-weight="bold" style:font-weight-asian="bold" fo:font-style="italic" style:font-style-asian="italic" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single" style:letter-kerning="false" fo:letter-spacing="1pt"')));
  inspect(output, [["中文", 48], ["AB", 24], ["中文", 48], ["12", 24]]);
  const runs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(node => node.localName === "r");
  const properties = runs.map(run => run.children.find(node => node.localName === "rPr")!.children.filter(node => node.localName !== "sz").map(node => [node.localName, node.attributes.map(attribute => [attribute.localName, attribute.value])]));
  assert.equal(properties.length, 4);
  for (const value of properties) assert.deepEqual(value, properties[0]);
  for (const name of ["b", "i", "u", "color", "spacing"]) assert.ok(properties[0]!.some(property => property[0] === name));
});
