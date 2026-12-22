import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-user-variables/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-user-variables/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; docVars: {name: string; val: string}[]}[];
};

async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
  } finally {await backing.destroy();}
}

function inspect(parts: Map<string, Uint8Array>, expected: {name: string; val: string}[]) {
  const settings = parseXml(decode(parts.get("word/settings.xml")));
  const variables = settings.children.filter(node => node.name === "w:docVars");
  assert.equal(variables.length, expected.length ? 1 : 0);
  assert.deepEqual(variables.flatMap(node => node.children.map(variable => ({name: attr(variable, "w:name"), val: attr(variable, "w:val")}))), expected);
  const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children;
  const settingsRelationships = relationships.filter(node => attr(node, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings");
  assert.equal(settingsRelationships.length, 1);
  assert.equal(attr(settingsRelationships[0]!, "Target"), "settings.xml");
  assert.equal(new Set(relationships.map(node => attr(node, "Id"))).size, relationships.length);
  const types = parseXml(decode(parts.get("[Content_Types].xml"))).children.filter(node => attr(node, "PartName") === "/word/settings.xml");
  assert.equal(types.length, 1);
  assert.equal(attr(types[0]!, "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml");
  return settings;
}

for (const expected of reference.cases) it(`preserves recorded WASM document variables (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const settings = inspect(await convert(input), expected.docVars);
  assert.ok(settings.children.some(node => node.name === "w:defaultTabStop"));
});

it("keeps large escaped declarations bounded, resolves namespaces, and retains other settings", async () => {
  const entries = readZipArchiveEntries(fixture("string-arial-plain"));
  const name = 'A & "B"', value = '🙂<&"\t\n\r'.repeat(2048);
  const escaped = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\t", "&#9;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;");
  entries.set("content.xml", encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:wrong="urn:wrong"><office:body><office:text><t:user-field-decls><wrong:user-field-decl t:name="Wrong" office:value-type="string" office:string-value="ignored"/><t:user-field-decl t:name="A &amp; &quot;B&quot;" office:value-type="string" office:string-value="${escaped}"/><t:user-field-decl t:name="Empty" office:value-type="string" office:string-value=""/><t:user-field-decl t:name="Numeric" office:value-type="float" office:value="17.25"/></t:user-field-decls><t:p>Plain body</t:p></office:text></office:body></office:document-content>`));
  entries.set("styles.xml", encode(decode(entries.get("styles.xml")).replace('<office:styles>', '<office:styles><style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="36pt"/></style:default-style>').replace('fo:page-width="612pt"', 'fo:background-color="#123456" fo:page-width="612pt"')));
  const settings = inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), [{name, val: value}, {name: "Empty", val: ""}, {name: "Numeric", val: "17.25"}]);
  assert.equal(attr(settings.children.find(node => node.name === "w:defaultTabStop")!, "w:val"), "720");
  assert.equal(settings.children.filter(node => node.name === "w:displayBackgroundShape").length, 1);
});
