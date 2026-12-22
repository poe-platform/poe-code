import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-dropdown/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  return {
    fields: nodes.filter(node => node.localName === "ddList").map(node => ({
      selection: Number(attr(node.children.find(child => child.localName === "result")!, "val")),
      choices: node.children.filter(child => child.localName === "listEntry").map(child => attr(child, "val"))
    })),
    instructions: nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()),
    markers: nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "fldCharType")),
    paragraphs: nodes.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))
  };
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

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Unchanged exported/reduced
// RTF inputs retain ordered ddList entries and result indices 1/2. Reference
// rereads display Sam/Taylor; ordinary font and paragraph layout is out of scope.
for (const reference of references) it(`retains editable RTF dropdown ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-dropdown/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const actual = inspect(await convert(input, "command"));
  assert.deepEqual(actual.fields, [{choices: reference.choices, selection: reference.selection}]);
  assert.deepEqual(actual.instructions, ["FORMDROPDOWN"]);
  assert.deepEqual(actual.markers, ["begin", "separate", "end"]);
  assert.deepEqual(actual.paragraphs.filter(Boolean), reference.paragraphs);
});
for (const route of ["sync", "async", "file"] as const) it(`preserves the dropdown through the ${route} API`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-dropdown/stale.rtf", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)).fields, [{choices: ["Alex", "Sam", "Taylor"], selection: 1}]);
});

function dropdown(entries: string, selection = 0, instruction = "FORMDROPDOWN") {
  return String.raw`{\field{\*\fldinst ${instruction} {\*\formfield{\fftype2\ffres${selection}${entries}}}}{\fldrslt {\b STALE}}}`;
}
it("retains long, escaped, Unicode and empty choices across adjacent fields", async () => {
  const large = "a".repeat(16383) + "🚀<&";
  const input = encode(String.raw`{\rtf1 ${dropdown(String.raw`{\*\ffl ${"a".repeat(16383)}\u-10179?\u-8576?<&}{\*\ffl A\'26B \{yes\} "quote"}`)}${dropdown(String.raw`{\*\ffl }`)} After\par Ordinary}`);
  const actual = inspect(await convert(input, "command"));
  assert.deepEqual(actual.fields, [{choices: [large, 'A&B {yes} "quote"'], selection: 0}, {choices: [""], selection: 0}]);
  assert.deepEqual(actual.markers, ["begin", "separate", "end", "begin", "separate", "end"]);
  assert.deepEqual(actual.paragraphs, [large + " After", "Ordinary"]);
});
it("preserves field-only paragraphs and unsupported cached results", async () => {
  const entries = String.raw`{\*\ffl Sam}`;
  const input = encode(String.raw`{\rtf1 ${dropdown(entries)}\par ${dropdown(entries, 9)}${dropdown(entries, 0, "UNKNOWN")} After}`);
  const actual = inspect(await convert(input, "command"));
  assert.deepEqual(actual.fields, [{choices: ["Sam"], selection: 0}]);
  assert.deepEqual(actual.paragraphs, ["Sam", "STALESTALE After"]);
});
it("reopens an independently changed stored selection as Taylor", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-dropdown/stale.rtf", import.meta.url)));
  const parts = readZipArchiveEntries(await convert(input, "command"));
  const before = decode(parts.get("word/document.xml"));
  assert.ok(before.includes('<w:result w:val="1"/>'));
  parts.set("word/document.xml", encode(before.replace('<w:result w:val="1"/>', '<w:result w:val="2"/>')));
  const files = new Map([["/edited.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = PdfDocument.load(files.get("/edited.pdf")!).getPage(0).extractText();
  assert.ok(text.includes("Taylor"), text);
  assert.ok(!text.includes("Sam") && !text.includes("STALE"), text);
});
for (const mode of ["cancel", "storage", "budget"] as const) it(`keeps output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-dropdown/stale.rtf", import.meta.url)));
  const reason = new Error("dropdown storage failed"), saved = encode("previous DOCX");
  let injected = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode !== "budget" && decode(bytes).includes("<w:ddList>")) {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw reason;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    let diagnostic = "";
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(pending, error => error === reason);
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.equal(scratch.size, 0);
  } finally {await fs.destroy();}
});
