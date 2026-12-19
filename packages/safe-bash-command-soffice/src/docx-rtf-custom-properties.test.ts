import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/docx-custom-properties/metadata-only.docx", import.meta.url)));
const parts = readZipArchiveEntries(fixture);
const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
function property(name: string, type: string, value: string) {
  return `<c:property name="${escapeXml(name)}"><v:${type}>${escapeXml(value)}</v:${type}></c:property>`;
}
function customDocument(properties?: string) {
  const entries = new Map(parts);
  if (properties === undefined) entries.delete("docProps/custom.xml");
  else entries.set("docProps/custom.xml", encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${properties}</c:Properties>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return decode(files.get("/source.rtf"));
}
// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Metadata-only DOCX SHA-256:
// 2f7826965983533a296391f0e68b57686702bca937d52e38f970f4f511fae13a.
// RTF SHA-256: 310909d21b9b250841e82dcaf8ddecab8d0c7f3ad1b0413c26535369ae42b83e.
// Generated AppVersion omitted. Actual WASM RTF reread restores the five values,
// with date 2024-05-17T00:00:00Z and integer normalized to r8 in DOCX.
const recorded = [
  "{\\propname Approved}\\proptype11{\\staticval 1}",
  "{\\propname Client Name}\\proptype30{\\staticval Ada Lovelace}",
  "{\\propname ContractCount}\\proptype3{\\staticval 42}",
  "{\\propname ReviewDate}\\proptype64{\\staticval 2024. 05. 17.}",
  "{\\propname UnitPrice}\\proptype5{\\staticval 12.5}"
];
it("retains recorded typed RTF userprops independently of visible fields", async () => {
  const output = await convert(fixture), baseline = await convert(customDocument());
  for (const entry of recorded) assert.ok(output.includes(entry), entry);
  const start = output.indexOf("{\\*\\userprops");
  const entries: string[] = [];
  let end = start + "{\\*\\userprops".length;
  while (end < output.length && output[end] !== "}") {
    const entryStart = end;
    assert.equal(output[end], "{");
    end = output.indexOf("}", end) + 1;
    end = output.indexOf("}", end) + 1;
    entries.push(output.slice(entryStart, end));
  }
  assert.deepEqual(entries.sort(), [...recorded].sort());
  assert.equal(output.slice(0, start) + output.slice(end + 1), baseline);
  assert.ok(!output.includes("\\field"));
});

it("keeps the day-only RTF date contract after offset normalization crosses midnight", async () => {
  const output = await convert(customDocument(property("ReviewDate", "filetime", "2024-01-01T00:15:00.123456789+02:00")));
  assert.ok(output.includes("{\\propname ReviewDate}\\proptype64{\\staticval 2023. 12. 31.}"), output);
});

it("preserves integer versus float, false, empty and escaped custom names and values", async () => {
  const output = await convert(customDocument(property("Integer", "i4", "42") + property("Float", "r8", "42")
    + property("False", "bool", "0") + property("Empty", "lpwstr", "") + property("Title", "lpwstr", "Custom title")
    + property("R&D {名} \\", "lpwstr", "Résumé 🚀 {x} \\ &<>\t\n\r")));
  for (const entry of [
    "{\\propname Integer}\\proptype3{\\staticval 42}", "{\\propname Float}\\proptype5{\\staticval 42}",
    "{\\propname False}\\proptype11{\\staticval 0}", "{\\propname Empty}\\proptype30{\\staticval }",
    "{\\propname Title}\\proptype30{\\staticval Custom title}",
    "{\\propname R&D \\{\\u21517?\\} \\\\}\\proptype30{\\staticval R\\u233?sum\\u233? \\u-10179?\\u-8576? \\{x\\} \\\\ &<>\\tab \\line \\u13?}"
  ]) assert.ok(output.includes(entry), entry);
});

it("uses the common one-pass custom string decoder for RTF userprops", async () => {
  const output = await convert(customDocument(property("_x0041_", "lpwstr", "_x0041_da_x000D__x005F_x0041_da")));
  assert.ok(output.includes("{\\propname _x0041_}\\proptype30{\\staticval Ada\\u13?_x0041_da}"));
});

it("retains custom metadata without changing a stale visible custom-property field cache", async () => {
  const entries = new Map(parts);
  entries.set("word/document.xml", encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Decision: </w:t></w:r><w:fldSimple w:instr="DOCPROPERTY &quot;Client Name&quot; \\* MERGEFORMAT"><w:r><w:t>Old value</w:t></w:r></w:fldSimple><w:r><w:t> End.</w:t></w:r></w:p></w:body></w:document>'));
  const actual = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  entries.delete("docProps/custom.xml");
  const baseline = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const start = actual.indexOf("{\\*\\userprops"), end = actual.indexOf("}}", start) + 2;
  assert.ok(start >= 0 && end > start);
  assert.equal(actual.slice(0, start) + actual.slice(end), baseline);
  assert.ok(actual.includes("Old value"));
  for (const entry of recorded) assert.ok(actual.includes(entry), entry);
});

it("retains many RTF properties across storage pages", async () => {
  const properties = Array.from({length: 300}, (_, index) => property(`Property ${index}`, "i4", String(index)));
  const output = await convert(customDocument(properties.join("")));
  for (let index = 0; index < properties.length; index++)
    assert.ok(output.includes(`{\\propname Property ${index}}\\proptype3{\\staticval ${index}}`));
});

it("does not invent userprops for unsupported or unrelated custom property elements", async () => {
  const input = customDocument('<c:property name="Wrong"><v:lpwstr xmlns:v="urn:other">wrong</v:lpwstr></c:property>'
    + '<c:property xmlns:c="urn:other" name="Wrong"><v:i4>1</v:i4></c:property>'
    + '<c:property name="Vector"><v:vector><v:lpwstr>wrong</v:lpwstr></v:vector></c:property>'
    + '<c:property><v:lpwstr>unnamed</v:lpwstr></c:property>' + property("Invalid", "bool", "invalid"));
  assert.equal(await convert(input), await convert(customDocument()));
});

for (const mode of ["file", "command", "storage", "cancel metadata", "cancel publication", "input limit", "output limit"] as const)
it(`bounds custom RTF metadata and preserves atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const name = "n".repeat(16383) + "🚀", value = "a".repeat(16383) + "🚀 {\\}".repeat(3000);
  const input = mode === "command" ? fixture : customDocument(property(name, "lpwstr", value.replaceAll("🚀", "_xD83D__xDE80_")));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).startsWith("{\\*\\userprops")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel metadata") controller.abort(failure);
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.rtf", saved);
    const args = ["--headless", "--convert-to", "rtf:Rich Text Format", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 1000} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = decode(await readFuseFile(backing, "/source.rtf"));
      if (mode === "command") for (const entry of recorded) assert.ok(output.includes(entry), entry);
      else assert.ok(output.includes(`{\\propname ${"n".repeat(16383)}\\u-10179?\\u-8576?}\\proptype30{\\staticval ${"a".repeat(16383)}${"\\u-10179?\\u-8576? \\{\\\\\\}".repeat(3000)}}`));
    } else {
      if (mode === "storage" || mode === "output limit") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode === "storage" ? "conversion failed: storage" : "outputBytes"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
