import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-formtext/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const fields: {instruction: string; cache: string}[] = [], markers: string[] = [];
  let active: typeof fields[number] | undefined, result = false;
  for (const node of nodes) {
    if (node.localName === "fldChar") {
      const marker = node.attributes.find(attribute => attribute.localName === "fldCharType")!.value;
      markers.push(marker);
      if (marker === "begin") {assert.equal(active, undefined); active = {instruction: "", cache: ""}; result = false;}
      else if (marker === "separate") {assert.ok(active); result = true;}
      else if (marker === "end") {assert.ok(active); assert.ok(result); fields.push(active); active = undefined;}
    } else if (node.localName === "instrText") {assert.ok(active); assert.equal(result, false); active.instruction += node.text;}
    else if (node.localName === "t" && active && result) active.cache += node.text;
  }
  assert.equal(active, undefined);
  return {fields, markers, textInputs: nodes.filter(node => node.localName === "ffData").flatMap(node => node.children.filter(child => child.localName === "textInput")).length, paragraphs: nodes.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original WASM RTF exports and
// independently authored controls were converted to DOCX and actually reopened.
// An independent document.xml-only result edit reopened as Ada. These compact
// records qualify field identity/current result, not names/prompts/defaults or
// page layout. No live reference tool runs in tests.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`retains recorded RTF text fields ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-formtext/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = inspect(await convert(input, route));
  assert.deepEqual(actual.fields.map(field => field.instruction.trim()), reference.instructions);
  assert.deepEqual(actual.markers, reference.markers);
  assert.equal(actual.textInputs, reference.textInputs);
  assert.equal(actual.paragraphs.join(""), reference.text);
  assert.deepEqual(actual.fields.map(field => field.cache), reference.instructions.map(() => reference.result));
});

for (const route of ["async", "file"] as const) it(`exposes editable text fields through the ${route} API`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-formtext/minimal-text.rtf", import.meta.url)));
  const output = await convert(input, route);
  assert.equal(inspect(output).textInputs, 1);
  const entries = readZipArchiveEntries(output), original = new Map(entries);
  const xml = decode(entries.get("word/document.xml"));
  assert.ok(xml.includes("Alex"));
  entries.set("word/document.xml", encode(xml.replace("Alex", "Ada")));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  for (const [name, bytes] of readZipArchiveEntries(edited)) if (name !== "word/document.xml") assert.deepEqual(bytes, original.get(name));
  assert.deepEqual(inspect(edited).fields, [{instruction: "FORMTEXT", cache: "Ada"}]);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(decode(files.get("/edited.txt")).includes("Before Ada After"));
});

const field = (cache: string, instruction = "FORMTEXT") => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt ${cache}}}`;
for (const route of ["command", "sync"] as const) {
  it(`retains adjacent empty and styled text fields across storage pages (${route})`, async () => {
    const cache = "a".repeat(16383) + "🚀<&";
    const input = encode(String.raw`{\rtf1 ${field("")}Before ${field(String.raw`{\b ${"a".repeat(16383)}}\u-10179?\u-8576?<&`)}${field("")}${field("Other")} After${field("")}\par SECOND.}`);
    const actual = inspect(await convert(input, route));
    assert.deepEqual(actual.fields.map(field => field.cache), ["", cache, "", "Other", ""]);
    assert.equal(actual.textInputs, 5);
    assert.deepEqual(actual.paragraphs, [`Before ${cache}Other After`, "SECOND."]);
  });
  it(`retains a paragraph containing only an empty field (${route})`, async () => {
    const actual = inspect(await convert(encode(String.raw`{\rtf1 ${field("")}}`), route));
    assert.deepEqual(actual.fields, [{instruction: "FORMTEXT", cache: ""}]);
    assert.equal(actual.textInputs, 1);
  });
  it(`keeps unrelated and oversized instructions as cached text (${route})`, async () => {
    const input = encode(String.raw`{\rtf1 ${["FORMCHECKBOX extra", "FORMDROPDOWN", "FORMTEXT extra", "FORMTEXT".padEnd(300)].map(instruction => field("Cache", instruction)).join("")}}`);
    const actual = inspect(await convert(input, route));
    assert.deepEqual(actual.fields, []);
    assert.deepEqual(actual.paragraphs, ["Cache".repeat(4)]);
  });
}

for (const route of ["command", "sync"] as const) it(`preserves whitespace-only field values and formatting (${route})`, async () => {
  const output = await convert(encode(String.raw`{\rtf1\dntblnsbdb ${field("  ")}${field(String.raw`A{\b B}{\i C}`)}${field(" ")}}`), route);
  assert.deepEqual(inspect(output).fields.map(field => field.cache), ["  ", "ABC", " "]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  for (const [property, value] of [["b", "B"], ["i", "C"]]) {
    const styled = nodes.filter(node => node.localName === "r" && [...elements(node)].some(child => child.localName === property));
    assert.equal(styled.flatMap(node => [...elements(node)].filter(child => child.localName === "t").map(child => child.text)).join(""), value);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps text-field DOCX publication atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(String.raw`{\rtf1 Before ${field("Alex")}${field("")} After}`);
  const saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const output = await convert(input, "file"), outputLimit = output.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<w:textInput/>")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.rtf", input);
    if (mode === "output limit") {
      const exact = await runSofficeFileCli(["--convert-to", "docx", "/source.rtf"], {filesystem: fs, signal: controller.signal,
        limits: {maxOutputBytes: outputLimit + 1 + encode("convert /source.rtf -> /source.docx using filter : docx_Export\n").length}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(exact.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), output);
    }
    await writeFuseFile(backing, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.rtf"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else if (mode === "output limit") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});

for (const route of ["command", "sync"] as const) it(`keeps text fields distinct from adjacent citations (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 ${field("Alex")}${field("[Book]", "CITATION Book")}${field("")}}`);
  assert.deepEqual(inspect(await convert(input, route)).fields, [
    {instruction: "FORMTEXT", cache: "Alex"}, {instruction: "CITATION Book", cache: "[Book]"}, {instruction: "FORMTEXT", cache: ""}
  ]);
});
