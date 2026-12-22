import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/odt-rtf-checkbox/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-rtf-checkbox/${name}.odt`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const text = [""], checked: boolean[] = [], markers: string[] = [], instructions: string[] = [];
  for (const node of nodes) {
    if (node.localName === "fldChar") {
      const type = attr(node, "fldCharType")!;
      markers.push(type);
      if (type === "begin") {
        const checkbox = [...elements(node)].find(child => child.localName === "checkBox");
        assert.ok(checkbox, "each restored field must be a typed checkbox");
        const state = checkbox.children.find(child => child.localName === "checked");
        checked.push(!!state && !["0", "false", "off"].includes(attr(state, "val") ?? "1"));
        text.push("");
      }
    } else if (node.localName === "instrText") instructions.push(node.text.trim());
    else if (node.localName === "t") text[text.length - 1] += node.text;
  }
  return {text: text.map(value => value.trim()), checked, markers, instructions};
}
async function reread(rtf: Uint8Array) {
  const files = new Map([["/output.rtf", rtf]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/output.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/output.docx")!;
}
async function convert(input: Uint8Array, route: "command" | "bytes" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "bytes" ? files.get("/output/input.rtf")! : await readFuseFile(fs, "/output/input.rtf");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Unchanged ODT inputs and compact
// RTF-to-DOCX reference results qualify checkbox identity, count and placement.
// Reference RTF loses state and original names; neither loss is required here.
// Trim only text edges at fields: raw-space parity is a separate property.
for (const reference of references) it(`retains editable ODT-to-RTF checkboxes: ${reference.name}`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const rtf = await convert(input), actual = inspect(await reread(rtf));
  assert.equal(decode(rtf).split("FORMCHECKBOX").length - 1, reference.fields);
  assert.deepEqual(actual.instructions, Array(reference.fields).fill("FORMCHECKBOX"));
  assert.deepEqual(actual.markers, Array.from({length: reference.fields}, () => ["begin", "separate", "end"]).flat());
  assert.deepEqual(actual.text, reference.text);
  assert.ok(!decode(rtf).includes("\\u-4?"), "object placeholders must not leak into RTF text");
});
for (const route of ["bytes", "file"] as const) it(`retains paired checkboxes through the ${route} API`, async () => {
  const actual = inspect(await reread(await convert(fixture("paired"), route)));
  assert.deepEqual(actual.instructions, ["FORMCHECKBOX", "FORMCHECKBOX"]);
  assert.deepEqual(actual.text, references[3]!.text);
});

it("keeps adjacent and paragraph-edge checkboxes across text storage pages", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const field = '<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMCHECKBOX"/>';
  const prefix = "a".repeat(16383) + "🚀";
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"><office:body><office:text><text:p>${field}${prefix}${field}${field}</text:p><text:p>${field}</text:p></office:text></office:body></office:document-content>`)});
  const rtf = await convert(input), actual = inspect(await reread(rtf));
  assert.deepEqual(actual.instructions, Array(4).fill("FORMCHECKBOX"));
  assert.deepEqual(actual.text, ["", prefix, "", "", ""]);
});

it("edits the first restored checkbox without changing the second field or surrounding text", async () => {
  const output = await reread(await convert(fixture("paired"))), parts = readZipArchiveEntries(output);
  const xml = decode(parts.get("word/document.xml")), closing = "</w:checkBox>";
  assert.ok(xml.includes(closing));
  const editedXml = xml.replace(closing, '<w:checked w:val="1"/>' + closing);
  // The remainder includes the entire second field and must remain byte-identical.
  assert.equal(editedXml.slice(editedXml.indexOf(closing)), xml.slice(xml.indexOf(closing)));
  parts.set("word/document.xml", encode(editedXml));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  assert.deepEqual(inspect(edited).checked, [true, inspect(output).checked[1]]);
  for (const [name, bytes] of readZipArchiveEntries(output)) if (name !== "word/document.xml") assert.deepEqual(parts.get(name), bytes);
  const displays = [];
  for (const input of [output, edited]) {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    displays.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList());
  }
  assert.equal(displays[1]!.paths.length, displays[0]!.paths.length + 2);
  assert.deepEqual(displays[0]!.paths[0], displays[1]!.paths[0]);
  assert.deepEqual(displays[0]!.paths.slice(1), displays[1]!.paths.slice(3));
  assert.deepEqual(displays[0]!.glyphs, displays[1]!.glyphs);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps checkbox RTF output atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode);
  const input = fixture("paired"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const output = await convert(input, "file");
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("FORMCHECKBOX")) {
      reached = true;
      if (mode === "storage failure") throw reason;
      if (mode === "cancel storage") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: output.length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else if (mode === "output limit") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else await assert.rejects(pending, error => error === reason);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
