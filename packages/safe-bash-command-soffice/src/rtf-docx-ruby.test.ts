import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-ruby/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-ruby/${name}.rtf`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");
const val = (node: XmlElement, name: string) => [...elements(node)].find(node => node.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  const rubies = [...elements(root)].filter(node => node.localName === "ruby").map(node => {
    assert.deepEqual(node.children.map(child => child.localName), ["rubyPr", "rt", "rubyBase"]);
    const annotation = node.children[1]!, base = node.children[2]!;
    assert.equal(Number(val(annotation, "sz")), Number(val(node, "hps")));
    assert.equal(Number(val(base, "sz")), Number(val(node, "hpsBaseText")));
    return {annotation: text(annotation), base: text(base), alignment: val(node, "rubyAlign"), size: Number(val(node, "hps")), baseSize: Number(val(node, "hpsBaseText"))};
  });
  return {text: text(root), rubies};
}
async function convert(input: Uint8Array, route: "command" | "sync" | "bytes" | "file") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return inspect(route === "sync" || route === "bytes" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded DOCX structure from LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Saved DOCX can substitute
// annotation fonts; these references establish editable structure, not PDF parity.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`retains recorded RTF ruby ${reference.name} (${route})`, async () => {
  const input = fixture(reference.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSha256);
  const actual = await convert(input, route);
  assert.deepEqual(actual, {text: reference.text, rubies: reference.rubies});
});
for (const route of ["bytes", "file"] as const) it(`keeps independent ruby pairs through ${route}`, async () => {
  const reference = references.find(ref => ref.name === "pair-edited")!;
  assert.deepEqual(await convert(fixture(reference.name), route), {text: reference.text, rubies: reference.rubies});
});

const field = (annotation: string, base: string, cached = "") => String.raw`{\field{\*\fldinst EQ \\* jc0 \\* hps12 \\o(\\s\\up 11(${annotation}),${base})}{\fldrslt ${cached}}}`;
for (const route of ["command", "sync"] as const) it(`scopes terminal ruby, Unicode, escaped text and neighboring fields (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Courier New;}}\f0\fs24 Before {\field{\*\fldinst HYPERLINK "https://example.test"}{\fldrslt Link}}{\f1\fs36\b ${field("\\u-10179?\\u-8576?<>&", "Word", "STALE")}} after ${field("last", "End")}}`);
  assert.deepEqual(await convert(input, route), {text: "Before Link🚀<>&WordSTALE after lastEnd", rubies: [
    {annotation: "🚀<>&", base: "Word", alignment: "center", size: 12, baseSize: 36},
    {annotation: "last", base: "End", alignment: "center", size: 12, baseSize: 24}
  ]});
});
for (const route of ["command", "sync"] as const) it(`leaves unsupported equations opaque and bounds instruction storage (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 ${field("x".repeat(65537), "SECRET", "Oversize")}{\field{\*\fldinst EQ \\f(1,2)}{\fldrslt Fraction}}${field("nested(a)", "SECRET", "Unsupported")}${field("next", "Base")}}`);
  assert.deepEqual(await convert(input, route), {text: "OversizeFractionUnsupportednextBase", rubies: [{annotation: "next", base: "Base", alignment: "center", size: 12, baseSize: 24}]});
});
for (const route of ["command", "sync"] as const) it(`retains a split annotation and separate identical pairs (${route})`, async () => {
  const annotation = "a".repeat(4095) + "\\u-10179?\\u-8576?<>&";
  const input = encode(String.raw`{\rtf1 ${field(annotation, "Base")}${field("same", "Base")}${field("same", "Base")}}`);
  const actual = await convert(input, route);
  assert.deepEqual(actual.rubies.map(ruby => [ruby.annotation, ruby.base]), [["a".repeat(4095) + "🚀<>&", "Base"], ["same", "Base"], ["same", "Base"]]);
});

for (const mode of ["cancel", "storage", "output-limit"] as const) it(`keeps ruby output atomic and cleans scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("ruby serialization failed");
  const input = fixture("minimal-empty"), saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:ruby>")) {
      serialized = true;
      if (mode === "cancel") controller.abort(failure);
      if (mode === "storage") throw failure;
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    let stderr = "";
    const result = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal,
      ...(mode === "output-limit" ? {limits: {maxOutputBytes: 200}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(result, error => error === failure);
    else if (mode === "output-limit") await assert.rejects(result, {message: "Output byte limit exceeded"});
    else {assert.notEqual((await result).exitCode, 0); assert.ok(stderr.includes(failure.message));}
    if (mode !== "output-limit") assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});

it("keeps base and annotation formatting inside the ruby field", () => {
  const input = encode(String.raw`{\rtf1\deff0{\fonttbl{\f0 Arial;}{\f1 Courier New;}}\fs22 Before {\f1\fs36\b ${field("hint", "Base")}} after}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files).exitCode, 0);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml")));
  const runs = [...elements(root)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t"));
  assert.deepEqual(runs.map(run => ({text: text(run), size: val(run, "sz") ?? "22", bold: [...elements(run)].some(node => node.localName === "b"),
    font: [...elements(run)].find(node => node.localName === "rFonts")?.attributes.find(attr => attr.localName === "ascii")?.value})), [
    {text: "Before ", size: "22", bold: false, font: "Arial"},
    {text: "hint", size: "12", bold: true, font: "Courier New"},
    {text: "Base", size: "36", bold: true, font: "Courier New"},
    {text: " after", size: "22", bold: false, font: "Arial"}
  ]);
});
