import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-checkbox/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const fields: {instruction: string; cache: string; checked?: boolean}[] = [], markers: string[] = [];
  let active: typeof fields[number] | undefined, result = false;
  for (const node of nodes) {
    if (node.localName === "fldChar") {
      const marker = attribute(node, "fldCharType")!;
      markers.push(marker);
      if (marker === "begin") {
        assert.equal(active, undefined); active = {instruction: "", cache: ""}; result = false;
        const checkbox = node.children.find(child => child.localName === "ffData")?.children.find(child => child.localName === "checkBox");
        if (checkbox) {
          assert.ok(checkbox.children.some(child => child.localName === "sizeAuto"));
          const checked = checkbox.children.find(child => child.localName === "checked");
          active.checked = !!checked && !["0", "false", "off"].includes(attribute(checked, "val") ?? "1");
        }
      } else if (marker === "separate") {assert.ok(active); result = true;}
      else if (marker === "end") {assert.ok(active); assert.ok(result); fields.push(active); active = undefined;}
    } else if (node.localName === "instrText") {assert.ok(active); assert.equal(result, false); active.instruction += node.text;}
    else if (node.localName === "t" && active && result) active.cache += node.text;
  }
  assert.equal(active, undefined);
  return {fields, markers, paragraphs: nodes.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All five reference DOCX files
// were reopened by WASM; the reduced ffres0/ffres1 controls qualify state.
// The older exported RTF files are ALL unchecked, regardless of filename.
// A document.xml-only edit toggled the reference checkbox to checked, matching
// the direct checked RTF at 72/144/288 DPI. Only field structure/state and
// surrounding text are compared here, not names/defaults or page layout.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`retains recorded RTF checkbox ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-checkbox/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = inspect(await convert(input, route));
  assert.deepEqual(actual.fields.map(field => field.instruction.trim()), reference.instructions);
  assert.deepEqual(actual.markers, reference.markers);
  assert.deepEqual(actual.fields.map(field => field.checked), reference.checked);
  assert.deepEqual(actual.fields.map(field => field.cache), [""]);
  assert.deepEqual(actual.paragraphs, reference.paragraphs);
});

for (const route of ["async", "file"] as const) it(`keeps checkbox state editable through the ${route} API`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-checkbox/minimal-checkbox-off.rtf", import.meta.url)));
  const output = await convert(input, route), entries = readZipArchiveEntries(output), original = new Map(entries);
  assert.deepEqual(inspect(output).fields, [{instruction: "FORMCHECKBOX", cache: "", checked: false}]);
  const xml = decode(entries.get("word/document.xml")), closing = "</w:checkBox>";
  assert.ok(xml.includes(closing));
  entries.set("word/document.xml", encode(xml.replace(closing, '<w:checked w:val="1"/>' + closing)));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  for (const [name, bytes] of readZipArchiveEntries(edited)) if (name !== "word/document.xml") assert.deepEqual(bytes, original.get(name));
  assert.deepEqual(inspect(edited).fields, [{instruction: "FORMCHECKBOX", cache: "", checked: true}]);
});

const checkbox = (state: number, cache = "", instruction = "FORMCHECKBOX") => String.raw`{\field{\*\fldinst ${instruction} {\*\formfield{\fftype1\ffres${state}\ffdefres0}}}{\fldrslt ${cache}}}`;
for (const route of ["command", "sync"] as const) {
  it(`retains adjacent and standalone checkbox fields across storage pages (${route})`, async () => {
    const prefix = "a".repeat(16383) + "<&";
    const input = encode(String.raw`{\rtf1 ${checkbox(1)}${prefix}${checkbox(0)}${checkbox(1)} After\par ${checkbox(0)}}`);
    const actual = inspect(await convert(input, route));
    assert.deepEqual(actual.fields.map(field => field.checked), [true, false, true, false]);
    assert.deepEqual(actual.fields.map(field => field.cache), ["", "", "", ""]);
    assert.deepEqual(actual.paragraphs, [prefix + " After", ""]);
  });
  it(`uses checkbox state instead of stale cache and ignores unrelated controls (${route})`, async () => {
    const input = encode(String.raw`{\rtf1 ${checkbox(1, "STALE")}${checkbox(0, "STALE")}${checkbox(1, "Other", "FORMDROPDOWN")}${checkbox(1, "Opaque", "FORMCHECKBOX extra")}}`);
    const actual = inspect(await convert(input, route));
    assert.deepEqual(actual.fields.map(field => field.checked), [true, false]);
    assert.deepEqual(actual.fields.map(field => field.cache), ["", ""]);
    assert.deepEqual(actual.paragraphs, ["OtherOpaque"]);
  });
  it(`keeps checkbox ownership separate from text fields and citations (${route})`, async () => {
    const input = encode(String.raw`{\rtf1 ${checkbox(1)}{\field{\*\fldinst FORMTEXT}{\fldrslt Alex}}${checkbox(0)}{\field{\*\fldinst CITATION Book}{\fldrslt [Book]}}}`);
    assert.deepEqual(inspect(await convert(input, route)).fields, [
      {instruction: "FORMCHECKBOX", cache: "", checked: true}, {instruction: "FORMTEXT", cache: "Alex"},
      {instruction: "FORMCHECKBOX", cache: "", checked: false}, {instruction: "CITATION Book", cache: "[Book]"}
    ]);
  });
}

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps checkbox DOCX publication atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(String.raw`{\rtf1 Before ${checkbox(1)} After}`), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  const output = await convert(input, "file");
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<w:checkBox>")) {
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
    await writeFuseFile(backing, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.rtf"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: output.length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else if (mode === "output limit") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
