import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./odt-docx-complex-size-cases.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: (string | undefined)[][][]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const paragraphs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  const actual = paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr");
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return Array.from(text, character => [character, attr(properties?.children.find(node => node.localName === "sz"), "val"), attr(properties?.children.find(node => node.localName === "szCs"), "val")]);
  }));
  assert.deepEqual(actual, expected.map(paragraph => paragraph.flatMap(([text, ...sizes]) => Array.from(text!, character => [character, ...sizes]))));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel complex-script size conversion");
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

for (const entry of recorded.cases) it(`preserves recorded independent complex-script size: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-complex-size/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs);
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, automatic: string, named = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("restores independent sizes through default, named, automatic, nested and empty spans", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Reset">C<text:span text:style-name="Western">D</text:span>E</text:span>F<text:span text:style-name="Reset"/>G中</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Reset", "text", 'style:font-size-complex="12pt"') + style("Western", "text", 'fo:font-size="18pt"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="14pt" style:font-size-asian="16pt" style:font-size-complex="10pt"/></style:default-style>' + style("Parent", "paragraph", 'style:font-size-complex="24pt"'));
  inspect(await convert(input), [[["A", "28", "20"]], [["B", "28", "48"], ["C", "28", "24"], ["D", "36", "24"], ["E", "28", "24"], ["FG", "28", "48"], ["中", "32", "48"]], [["H", "28", "20"]]]);
});
it("keeps absent complex sizes absent and converts explicit length units to half-points", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Half">B<text:span text:style-name="Inch">C</text:span>D</text:p><text:p>E</text:p>',
    style("Half", "paragraph", 'style:font-size-complex="18.5pt"') + style("Inch", "text", 'style:font-size-complex="0.5in"'));
  inspect(await convert(input), [[["A", "24", undefined]], [["B", "24", "37"], ["C", "24", "72"], ["D", "24", "37"]], [["E", "24", undefined]]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps complex-size conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="Complex">سلام</text:p>', style("Complex", "paragraph", 'style:font-size-complex="24pt"')), failure);
});
it("preserves text and unrelated output while adding a complex size across UTF-8 pages", async () => {
  const text = "é".repeat(8200) + "&amp;&lt;سلامZ";
  const properties = 'fo:font-family="Arial" style:font-family-complex="DejaVu Sans" fo:font-weight="bold" fo:font-style="italic" fo:font-size="14pt" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single"';
  const plain = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties)));
  const complex = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties + ' style:font-size-complex="24pt"')));
  inspect(complex, [[["é".repeat(8200) + "&<سلامZ", "28", "48"]]]);
  const before = readZipArchiveEntries(plain), after = readZipArchiveEntries(complex);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, bytes] of before) if (name !== "word/document.xml") assert.deepEqual(after.get(name), bytes, name);
  const withoutComplexSize = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes, text: node.text, children: node.children.filter(child => child.localName !== "szCs").map(withoutComplexSize)});
  assert.deepEqual(withoutComplexSize(parseXml(decode(after.get("word/document.xml")))), withoutComplexSize(parseXml(decode(before.get("word/document.xml")))));
});
