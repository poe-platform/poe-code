import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-custom-properties/metadata-only.docx", import.meta.url)));
const parts = readZipArchiveEntries(fixture);
function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  const meta = parseXml(decode(entries.get("meta.xml")), {retainContent: true}).children[0]!;
  const custom = meta.children.filter(node => node.name === "meta:user-defined").map(node => ({
    name: attr(node, "meta:name"), type: attr(node, "meta:value-type") ?? "string",
    value: node.content.map(part => part.kind === "text" ? part.text : "").join("")
  })).sort((a, b) => a.name!.localeCompare(b.name!));
  const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
  assert.equal(manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml" && attr(node, "manifest:media-type") === "text/xml").length, 1);
  return {entries, custom, core: meta.children.filter(node => node.name !== "meta:user-defined")};
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Actual Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Metadata-only input SHA-256:
// 2f7826965983533a296391f0e68b57686702bca937d52e38f970f4f511fae13a.
// Recorded ODT SHA-256: 22259da22ca5cdbac99de1c4a95c16d5c35c16555de8241e6a5a935d7f8e6987.
// Generated AppVersion is excluded; integers normalize to float, dates omit Z.
const expected = [
  {name: "Approved", type: "boolean", value: "true"},
  {name: "Client Name", type: "string", value: "Ada Lovelace"},
  {name: "ContractCount", type: "float", value: "42"},
  {name: "ReviewDate", type: "date", value: "2024-05-17T09:30:00"},
  {name: "UnitPrice", type: "float", value: "12.5"}
];
it("preserves recorded typed DOCX custom metadata without changing core metadata or body parts", async () => {
  const baselineParts = new Map(parts); baselineParts.delete("docProps/custom.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(baselineParts))));
  const actual = inspect(await convert(fixture));
  assert.deepEqual(actual.custom, expected);
  assert.deepEqual(actual.core, baseline.core);
  for (const [name, bytes] of baseline.entries) if (name !== "meta.xml") assert.deepEqual(actual.entries.get(name), bytes, name);
  assert.ok(!decode(actual.entries.get("content.xml")).includes("text:user-defined"));
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
function customDocument(properties: string, core = parts.get("docProps/core.xml")) {
  const entries = new Map(parts);
  entries.set("docProps/custom.xml", encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${properties}</c:Properties>`));
  if (core?.length) entries.set("docProps/core.xml", core); else entries.delete("docProps/core.xml");
  return createStoredZipArchive(Object.fromEntries(entries));
}
function property(name: string, type: string, value: string) {
  return `<c:property name="${escape(name)}"><v:${type}>${escape(value)}</v:${type}></c:property>`;
}

// Compact values from actual Matbee WASM 2.7.2 ODT exports (same wrapper above).
// Input / ODT SHA-256 pairs, in row order:
// d5bc07e1f83176fa886b84d880e5e53c83e17a3087e2d399df830d7114b59cbc / 3e71bd9d9b1dc6ff51d9c35bdd432963543f2a00bf903c1c46ec8413031b180d
// bbac6eccd9d281bd06c8bd956da90c19421ccf5141bacac83855291873f2c212 / 4a6f39eb59b2b1bf1b19aca46d86f1257ccc018f32af26d4ed14827f3657a29f
// 32c84e4dca0da68cdfe894b732dd78a6cd7239afb23757abd52b11435f8cd041 / 95bbdf42f5e4853a8f6251275bf7ab01141b4095130d8037c860620c7cbb1c4e
// 2bd73ac7cf95499bad3172148b55b3192c646eedbc39f50618ec3331fa9efcdf / 3f7cfd5e80d7a308ead468c693ecd87196236db71800a0448e16a440e30f7071
it("decodes recorded custom string escapes once before ODT serialization", async () => {
  const recorded = [
    ["Ada_x000D_Lovelace", "Ada\rLovelace"], ["_x0041_da", "Ada"],
    ["_x005F_x0041_da", "_x0041_da"], ["", ""]
  ];
  const rows = ["bstr", "lpstr", "lpwstr"].flatMap(type => recorded.map(([input, value], index) => ({
    name: `${type} ${index} _x0041_`, input: property(`${type} ${index} _x0041_`, type, input!), value
  })));
  const actual = inspect(await convert(customDocument(rows.map(row => row.input).join(""))));
  assert.deepEqual(actual.custom, rows.map(({name, value}) => ({name, type: "string", value})));
});

// Recorded actual WASM custom-date exports and ODT-to-DOCX rereads use the
// same oracle as above. Offset ODT dates reread as filetime 07:30:00Z/15:00:00Z;
// the previous offset-bearing ODT values reread with no value child.
// Fractional .125 versus .125000000 is a passing semantic control, not a defect.
for (const [input, value] of [
  ["2024-05-17T09:30:00+02:00", "2024-05-17T07:30:00"],
  ["2024-05-17T09:30:00-05:30", "2024-05-17T15:00:00"],
  ["2024-05-17T09:30:00.125Z", "2024-05-17T09:30:00.125"],
  ["2024-05-17T09:30:00Z", "2024-05-17T09:30:00"]
]) it(`retains the recorded reloadable ODT custom date for ${input}`, async () => {
  const actual = inspect(await convert(customDocument(property("ReviewDate", "filetime", input!))));
  assert.deepEqual(actual.custom, [{name: "ReviewDate", type: "date", value}]);
});

it("normalizes both custom date types across calendar boundaries without losing fractional precision", async () => {
  const cases = [
    ["previous year", "filetime", "2024-01-01T00:15:00.123456789+02:00", "2023-12-31T22:15:00.123456789"],
    ["next year", "date", "2024-12-31T23:45:59.999999999-05:30", "2025-01-01T05:15:59.999999999"],
    ["leap day", "date", "2024-03-01T00:15:00+00:30", "2024-02-29T23:45:00"],
    ["month end", "filetime", "2023-03-01T00:15:00+00:30", "2023-02-28T23:45:00"],
    ["zero offset", "filetime", "2024-05-17T09:30:00.1200+00:00", "2024-05-17T09:30:00.1200"],
    ["negative zero", "date", "2024-05-17T09:30:00-00:00", "2024-05-17T09:30:00"],
    ["no offset", "date", "2024-05-17T09:30:00.123456789", "2024-05-17T09:30:00.123456789"]
  ];
  const actual = inspect(await convert(customDocument(cases.map(([name, type, input]) => property(name!, type!, input!)).join(""))));
  assert.deepEqual(actual.custom, cases.map(([name, , , value]) => ({name, type: "date", value})).sort((a, b) => a.name!.localeCompare(b.name!)));
});

it("keeps typed values, empty strings and custom Title separate from core metadata with alternate prefixes", async () => {
  const name = '  R&D <名> "draft" \t\n\r🚀  ', value = "  Résumé 中文 🚀 & <draft>\r\n\t  ";
  const input = customDocument(property(name, "lpwstr", value) + property("Empty", "lpwstr", "") + property("False", "bool", "false") + property("Zero", "i4", "0") + property("Title", "lpwstr", "Custom title"),
    encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Built-in title</dc:title></cp:coreProperties>'));
  const actual = inspect(await convert(input));
  assert.deepEqual(actual.custom, [
    {name, type: "string", value}, {name: "Empty", type: "string", value: ""},
    {name: "False", type: "boolean", value: "false"}, {name: "Title", type: "string", value: "Custom title"},
    {name: "Zero", type: "float", value: "0"}
  ]);
  assert.equal(actual.core[0]!.name, "dc:title");
  assert.deepEqual(actual.core[0]!.content, [{kind: "text", text: "Built-in title"}]);
  assert.equal(inspect(await convert(customDocument(property("Only custom", "lpwstr", "kept"), new Uint8Array()))).custom[0]!.value, "kept");
});

it("ignores unrelated namespaces and unsupported custom types without inventing properties", async () => {
  const extra = '<c:property name="Wrong type"><v:lpwstr xmlns:v="urn:unrelated">wrong</v:lpwstr></c:property>'
    + '<c:property xmlns:c="urn:unrelated" name="Wrong property"><v:lpwstr>wrong</v:lpwstr></c:property>'
    + '<c:property name="Vector"><v:vector><v:lpwstr>wrong</v:lpwstr></v:vector></c:property>'
    + '<c:property><v:lpwstr>unnamed</v:lpwstr></c:property>';
  assert.deepEqual(inspect(await convert(customDocument(extra))).custom, []);
});

it("retains many properties across storage pages", async () => {
  const expected = Array.from({length: 300}, (_, index) => ({name: `Property ${index}`, type: "string", value: `Value ${index}`}));
  const output = await convert(customDocument(expected.map(value => property(value.name, "lpwstr", value.value)).join("")));
  assert.deepEqual(inspect(output).custom, expected.sort((a, b) => a.name.localeCompare(b.name)));
});

for (const mode of ["file", "command", "storage", "cancel import", "cancel publication", "input limit", "output limit"] as const)
it(`keeps custom metadata bounded, cleans scratch and preserves atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const name = "n".repeat(16383) + "🚀<&\t\n", value = "a".repeat(16383) + "🚀 &<\r".repeat(3000);
  const input = mode === "command" ? fixture : customDocument(property(name, "lpwstr", value.replaceAll("\r", "_x000D_"))), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).startsWith('<meta:user-defined meta:name="')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel import") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")).custom, mode === "command" ? expected : [{name, type: "string", value}]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
