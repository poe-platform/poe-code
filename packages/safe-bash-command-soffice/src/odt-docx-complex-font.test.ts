import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import recorded from "./odt-docx-complex-font-cases.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: (string | undefined)[][][]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const paragraphs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  const actual = paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.localName === "r").flatMap(run => {
    const fonts = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "rFonts");
    assert.equal(attr(fonts, "hAnsi"), attr(fonts, "ascii"));
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return Array.from(text, character => [character, attr(fonts, "ascii"), attr(fonts, "eastAsia"), attr(fonts, "cs")]);
  }));
  assert.deepEqual(actual, expected.map(paragraph => paragraph.flatMap(([text, ...families]) => Array.from(text!, character => [character, ...families]))));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel complex-script family conversion");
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

for (const entry of recorded.cases) it(`preserves recorded independent complex-script family: ${entry.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-complex-font/${entry.name}.odt`, import.meta.url)));
  inspect(await convert(input), entry.paragraphs);
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
function document(body: string, automatic: string, named = "", contentFaces = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:font-face-decls>${contentFaces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:font-face-decls><style:font-face style:name="CTL" svg:font-family="'DejaVu Sans Mono'"/></office:font-face-decls><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("restores independent families through default, named, automatic, nested and empty spans", async () => {
  const input = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Complex">C<text:span text:style-name="Western">D</text:span>E</text:span>F<text:span text:style-name="Complex"/>G</text:p><text:p>H</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Complex", "text", 'style:font-name-complex="CTL"') + style("Western", "text", 'fo:font-family="Courier New"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" style:font-family-asian="Asian" style:font-family-complex="DejaVu Sans"/></style:default-style>' + style("Parent", "paragraph", 'style:font-name-complex="CTL"'),
    '<style:font-face style:name="CTL" svg:font-family="&quot;Family, One&quot;, serif"/>');
  inspect(await convert(input), [[["A", "Arial", "Asian", "DejaVu Sans"]], [["B", "Arial", "Asian", "DejaVu Sans Mono"], ["C", "Arial", "Asian", "Family, One"], ["D", "Courier New", "Asian", "Family, One"], ["E", "Arial", "Asian", "Family, One"], ["FG", "Arial", "Asian", "DejaVu Sans Mono"]], [["H", "Arial", "Asian", "DejaVu Sans"]]]);
});
it("keeps absent complex families absent and streams long escaped explicit families", async () => {
  const family = "字".repeat(5500) + '&quot; Face';
  const input = document('<text:p>前</text:p><text:p text:style-name="Long">中</text:p><text:p>後</text:p>',
    style("Long", "paragraph", `style:font-name-complex="Missing" style:font-family-complex="${family.replaceAll("&", "&amp;")}"`));
  inspect(await convert(input), [[["前", "Liberation Serif", undefined, undefined]], [["中", "Liberation Serif", undefined, family]], [["後", "Liberation Serif", undefined, undefined]]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps complex-family conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="Complex">سلام</text:p>', style("Complex", "paragraph", 'style:font-family-complex="DejaVu Sans Mono"')), failure);
});
it("preserves text and unrelated output while adding a complex family across UTF-8 pages", async () => {
  const text = "é".repeat(8200) + "&amp;&lt;سلام中Z";
  const properties = 'fo:font-family="Arial" style:font-family-asian="Asian" fo:font-weight="bold" fo:font-style="italic" fo:font-size="14pt" fo:color="#123456" style:text-underline-style="solid" style:text-underline-type="single"';
  const plain = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties)));
  const complex = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", "paragraph", properties + ' style:font-family-complex="DejaVu Sans Mono"')));
  inspect(complex, [[["é".repeat(8200) + "&<سلام中Z", "Arial", "Asian", "DejaVu Sans Mono"]]]);
  const before = readZipArchiveEntries(plain), after = readZipArchiveEntries(complex);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, bytes] of before) if (name !== "word/document.xml") assert.deepEqual(after.get(name), bytes, name);
  const withoutComplexFamily = (node: XmlElement): unknown => ({name: node.name, attributes: node.attributes.filter(attribute => node.localName !== "rFonts" || attribute.localName !== "cs"), text: node.text, children: node.children.map(withoutComplexFamily)});
  assert.deepEqual(withoutComplexFamily(parseXml(decode(after.get("word/document.xml")))), withoutComplexFamily(parseXml(decode(before.get("word/document.xml")))));
});
