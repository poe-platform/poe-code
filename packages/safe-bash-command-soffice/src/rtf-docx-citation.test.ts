import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-citation/expected.json" with {type: "json"};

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
    return inspect(route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Inputs are original RTF
// exports; the oracle records field instructions, boundaries and visible text.
// Formatting/layout parity is outside this regression's scope.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`retains recorded RTF citations ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-citation/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = await convert(input, route);
  assert.deepEqual(actual.fields.map(field => field.instruction), reference.fields);
  assert.deepEqual(actual.markers, reference.fieldMarkers);
  assert.deepEqual(actual.paragraphs.filter(Boolean), reference.paragraphs.filter(Boolean));
  assert.deepEqual(actual.fields.map(field => field.cache), reference.name.endsWith("plain") ? []
    : reference.name.startsWith("odt-") ? reference.name.endsWith("two-citations") ? ["[Ada2020]", "[Grace2021]"] : ["[Ada2020]"]
      : reference.name.endsWith("two-citations") ? ["Analytical Notes", "Compiler Notes"] : ["Analytical Notes"]);
});

for (const route of ["async", "file"] as const) it(`exposes citation fields through the ${route} API`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-citation/docx-two-citations.rtf", import.meta.url)));
  const actual = await convert(input, route);
  assert.deepEqual(actual.fields.map(field => field.cache), ["Analytical Notes", "Compiler Notes"]);
});

for (const route of ["command", "sync"] as const) it(`keeps split caches, escapes and adjacent field identities (${route})`, async () => {
  const cache = "a".repeat(16383) + "🚀<&";
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst CITATION "R&D" \\l 1033}{\fldrslt {\b ${"a".repeat(16383)}}\u-10179?\u-8576?<&}}{\field{\*\fldinst CITATION "R&D" \\l 1033}{\fldrslt Other}} After\par SECOND.}`);
  const actual = await convert(input, route);
  assert.deepEqual(actual.fields, [{instruction: 'CITATION "R&D" \\l 1033', cache}, {instruction: 'CITATION "R&D" \\l 1033', cache: "Other"}]);
  assert.deepEqual(actual.paragraphs, [`Before ${cache}Other After`, "SECOND."]);
});

for (const route of ["command", "sync"] as const) it(`keeps unsupported instructions opaque and metadata bounded (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst CITATION "${"x".repeat(300)}"}{\fldrslt Plain}}{\field{\*\fldinst CITATION}{\fldrslt Bare}} After}`);
  const actual = await convert(input, route);
  assert.deepEqual(actual.fields, []);
  assert.deepEqual(actual.paragraphs, ["Before PlainBare After"]);
});

it("cancels citation serialization without publishing or leaking scratch files", async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel citation");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-citation/docx-book.rtf", import.meta.url)));
  const saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:instrText")) {serialized = true; controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write() {}}}), error => error === failure);
    assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
