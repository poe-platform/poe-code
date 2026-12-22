import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-checkbox.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attribute(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], fields = nodes.filter(node => node.name === "field:fieldmark");
  if (fields.length) assert.equal(attribute(root, "xmlns:field"), "urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0");
  return {
    fields: fields.map(node => ({type: attribute(node, "field:type"), parameters: node.children.map(param => ({name: attribute(param, "field:name"), value: attribute(param, "field:value")}))})),
    paragraphs: nodes.filter(node => node.name === "text:p").map(text)
  };
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "bytes" | "file" | "command") {
  const backing = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.equal(scratch.size, 0);
    return route === "bytes" ? files.get("/output/input.odt")! : await readFuseFile(fs, "/output/input.odt");
  } finally {await backing.destroy();}
}

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// All five ODT exports were reread by WASM. Only the independent ffres0/ffres1
// inputs qualify state: the older exported inputs are all unchecked.
// Changing only Checkbox_Checked in the recorded ODT to true matched the
// checked RTF's pixels at 72/144/288 DPI. Compare structure/state and surrounding
// text here; names, defaults and ordinary page-layout differences are excluded.
for (const reference of references) it(`retains recorded ODT checkbox ${reference.name}`, async () => {
  const input = encode(reference.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.deepEqual(inspect(await convert(input, "bytes")), {fields: reference.fields, paragraphs: reference.paragraphs});
});

for (const route of ["file", "command"] as const) it(`keeps the ODT checkbox editable through the ${route} API`, async () => {
  const output = await convert(encode(references[0]!.rtf), route);
  assert.deepEqual(inspect(output), {fields: references[0]!.fields, paragraphs: references[0]!.paragraphs});
  const entries = readZipArchiveEntries(output), original = new Map(entries);
  const xml = decode(entries.get("content.xml"));
  assert.ok(xml.includes("</field:fieldmark>"));
  entries.set("content.xml", encode(xml.replace("</field:fieldmark>", '<field:param field:name="Checkbox_Checked" field:value="true"/></field:fieldmark>')));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  for (const [name, bytes] of readZipArchiveEntries(edited)) if (name !== "content.xml") assert.deepEqual(bytes, original.get(name));
  assert.deepEqual(inspect(edited).fields, references[1]!.fields);
  const files = new Map([["/edited.odt", edited]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.docx")!).get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.name === "w:checkBox").length, 1);
  assert.equal(nodes.filter(node => node.name === "w:checked").length, 1);
});

const checkbox = (state: number, cache = "", instruction = "FORMCHECKBOX") => String.raw`{\field{\*\fldinst ${instruction} {\*\formfield{\fftype1\ffres${state}\ffdefres0}}}{\fldrslt ${cache}}}`;
it("retains adjacent, standalone and boundary-spanning ODT checkboxes without cached glyphs", async () => {
  const prefix = "a".repeat(16383) + "<&";
  const actual = inspect(await convert(encode(String.raw`{\rtf1 ${checkbox(1)}${prefix}${checkbox(0)}${checkbox(1, "STALE")} After\par ${checkbox(0)}}`), "bytes"));
  assert.deepEqual(actual.fields, [references[1]!.fields[0], references[0]!.fields[0], references[1]!.fields[0], references[0]!.fields[0]]);
  assert.deepEqual(actual.paragraphs, [prefix + " After", ""]);
});

it("does not turn literal glyphs or unrelated field instructions into ODT checkboxes", async () => {
  const actual = inspect(await convert(encode(String.raw`{\rtf1 FORMCHECKBOX \u9745? ${checkbox(1, "Opaque", "FORMCHECKBOX extra")}${checkbox(1, "Other", "FORMDROPDOWN")}${checkbox(1)} After}`), "bytes"));
  assert.deepEqual(actual.fields, references[1]!.fields);
  assert.deepEqual(actual.paragraphs, ["FORMCHECKBOX ☑ OpaqueOther After"]);
});

it("retains standalone checkboxes immediately after a page break", async () => {
  const actual = inspect(await convert(encode(String.raw`{\rtf1 Before\page ${checkbox(1)}\par After}`), "bytes"));
  assert.deepEqual(actual.fields, references[1]!.fields);
  assert.deepEqual(actual.paragraphs, ["Before", "", "After"]);
});

it("keeps authored links distinct from internal checkbox carriers", async () => {
  const output = await convert(encode(String.raw`{\rtf1 {\field{\*\fldinst HYPERLINK "rtf-checkbox:0:0"}{\fldrslt Link}}${checkbox(1)} After}`), "bytes");
  assert.deepEqual(inspect(output), {fields: references[1]!.fields, paragraphs: ["Link After"]});
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  assert.equal(nodes.find(node => node.name === "text:a")?.attributes.find(a => a.name === "xlink:href")?.value, "rtf-checkbox:0:0");
});

for (const mode of ["input limit", "output limit", "cancellation", "write failure"] as const) it(`keeps checkbox ODT publication atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(references[1]!.rtf), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false;
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1]?.access === "write") {
        reached = true;
        if (mode === "cancellation") controller.abort(failure);
        if (mode === "write failure") throw failure;
      }
      return fs.open(...args);
    },
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);},
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}, stdout: sinks.stdout, stderr: {async write() {}}});
    if (mode === "input limit" || mode === "output limit") await assert.rejects(pending, RangeError);
    else {await assert.rejects(pending, error => error === failure); assert.ok(reached);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
