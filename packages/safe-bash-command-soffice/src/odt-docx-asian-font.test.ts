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
function inspect(output: Uint8Array, expected: [string, string, string | undefined][]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(decode(bytes));
  const runs = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  const actual: [string, string | undefined, string | undefined][] = [];
  for (const run of runs) {
    const fonts = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "rFonts");
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    assert.equal(attr(fonts, "hAnsi"), attr(fonts, "ascii"));
    assert.equal(attr(fonts, "cs"), undefined);
    actual.push(...Array.from(text, character => [character, attr(fonts, "ascii"), attr(fonts, "eastAsia")] as [string, string | undefined, string | undefined]));
  }
  assert.deepEqual(actual, expected.flatMap(([text, western, asian]) => Array.from(text, character => [character, western, asian])));
}
async function convert(input: Uint8Array, failure?: "output limit" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous DOCX"), reason = new Error("cancel Asian font conversion");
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

// Recorded Matbee LibreOffice WASM 2.7.2 exports with Noto CJK fonts loaded.
// Reference DOCX Normal/docDefaults and direct run overrides resolve to these
// independent families. The aliases change only svg:font-family, not style:name.
// Source SHA-256: plain 3000b3728136d06b2900f334a38261381f562a9b6bfa71323393bdcb9fa3e510;
// serif a8baca845b25eec9701b405b04bfa143b0755f30c0c167ea9cf3872baaab96dc;
// arial c5fe74bb6b3823ca0c41000b808665f48fdcfff0b1c201ca142bfb42ae381311.
for (const [name, family] of [["plain", "Noto Sans CJK SC"], ["serif-alias", "Noto Serif CJK SC"], ["arial-alias", "Arial"]])
it(`retains the recorded independent East Asian family from ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-asian-font/${name}.odt`, import.meta.url)));
  inspect(await convert(input), [["中文中文中文中文ABCD1234中文AB中文12", "Arial", family]]);
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
function document(body: string, automatic: string, named = "", contentFaces = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:font-face-decls>${contentFaces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:font-face-decls><style:font-face style:name="CJK" svg:font-family="'Noto Serif CJK SC'"/></office:font-face-decls><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
it("inherits Asian families independently through default, named, automatic and nested styles", async () => {
  const input = document('<text:p>甲</text:p><text:p text:style-name="Child">乙<text:span text:style-name="Asian">丙<text:span text:style-name="Western">丁</text:span>戊</text:span>己<text:span text:style-name="Asian"/>庚</text:p><text:p>辛</text:p>',
    style("Child", "paragraph", "", "Parent") + style("Asian", "text", 'style:font-name-asian="CJK"') + style("Western", "text", 'fo:font-family="Courier New"'),
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" style:font-family-asian="Default CJK" style:font-family-complex="Complex"/></style:default-style>' + style("Parent", "paragraph", 'style:font-name-asian="CJK"'),
    '<style:font-face style:name="CJK" svg:font-family="&quot;Family, One&quot;, serif"/>');
  inspect(await convert(input), [["甲", "Arial", "Default CJK"], ["乙", "Arial", "Noto Serif CJK SC"], ["丙", "Arial", "Family, One"], ["丁", "Courier New", "Family, One"], ["戊", "Arial", "Family, One"], ["己庚", "Arial", "Noto Serif CJK SC"], ["辛", "Arial", "Default CJK"]]);
});
it("keeps absent Asian families absent and streams long escaped explicit families", async () => {
  const family = "字".repeat(5500) + '&quot; Face';
  const input = document('<text:p>前</text:p><text:p text:style-name="Long">中</text:p><text:p>後</text:p>',
    style("Long", "paragraph", `style:font-name-asian="Missing" style:font-family-asian="${family.replaceAll("&", "&amp;")}"`));
  inspect(await convert(input), [["前", "Liberation Serif", undefined], ["中", "Liberation Serif", family], ["後", "Liberation Serif", undefined]]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`keeps Asian-family conversion atomic on ${failure}`, async () => {
  await convert(document('<text:p text:style-name="Asian">中文</text:p>', style("Asian", "paragraph", 'style:font-family-asian="Noto Sans CJK SC"')), failure);
});
