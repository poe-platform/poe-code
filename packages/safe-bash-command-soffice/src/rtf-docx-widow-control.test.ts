import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-widow-control-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Enabled XML hashes are the
// property-only repairs whose WASM rereads match reference pixels at 72/144/288 DPI.
// Disabled hashes retain the matching control output. No live oracle in tests.
// Hashes include explicit complex-script defaults and preserved XML spaces;
// native rereads of all 16 updated controls retain identical pixels and glyphs.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, documentHash?: string) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const document = parts.get("word/document.xml")!;
  if (documentHash) assert.equal(hash(document), documentHash, "only the recorded widow property changes the document");
  return [...elements(parseXml(new TextDecoder().decode(document)))].filter(node => node.localName === "p").map(paragraph => {
    const props = paragraph.children.filter(node => node.localName === "pPr");
    assert.ok(props.length <= 1);
    assert.ok(!props[0]?.children.some(node => ["keepNext", "keepLines", "pageBreakBefore"].includes(node.localName)));
    const flags = props[0]?.children.filter(node => node.localName === "widowControl") ?? [];
    assert.ok(flags.length <= 1);
    return {text: [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join(""), widowControl: flags.length === 1 && flags[0]!.attributes.find(attr => attr.localName === "val")?.value !== "0"};
  });
}

// One matrix per writer; the command and asynchronous wrapper share the file writer.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded DOCX widow/orphan protection: ${sample.name} (${route})`, async () => {
  const input = encode(sample.input), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(hash(input), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
    assert.deepEqual(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample.documentSHA256), [...Array.from({length: sample.fillerParagraphs}, (_, i) => `FILL ${String(i + 1).padStart(2, "0")}.`), sample.bodyText, "END."].map((text, index) => ({text, widowControl: sample.protectedParagraphs.includes(index)})));
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync", "command", "async"] as const)
it(`preserves widow state across groups, plain and pard (${route})`, async () => {
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}}\f0\fs22\nowidctlpar Before\par{\widctlpar Enabled\par{\nowidctlpar Disabled\par}Restored\par}\nowidctlpar After\par\widctlpar\pard Reset\par\widctlpar\plain Plain\par}`);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", "docx", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "sync" || route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), ["Before", "Enabled", "Disabled", "Restored", "After", "Reset", "Plain"].map((text, index) => ({text, widowControl: [1, 3, 6].includes(index)})));
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" || route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel", "publish"] as const)
it(`bounds protected DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === "widows-on-tight")!;
  const input = encode(sample.input), previous = encode("previous DOCX"), scratch = new Set<unknown>();
  let serialized = false, opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes("w:widowControl")) {serialized = true; if (mode === "cancel") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); opened++; scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", previous);
    const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await execution).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx"), sample.documentSHA256), [...Array.from({length: sample.fillerParagraphs}, (_, i) => `FILL ${String(i + 1).padStart(2, "0")}.`), sample.bodyText, "END."].map((text, index) => ({text, widowControl: sample.protectedParagraphs.includes(index)})));
    } else {
      await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    }
    assert.equal(serialized, mode !== "input limit");
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const route of ["file", "sync"] as const) it(`combines widow protection with existing keep and spacing properties (${route})`, async () => {
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}}\f0\fs22\widctlpar\keep1\keepn1\sa240\sl-280\slmult0 Combined\par\pard Reset\par}`);
  const args = ["--convert-to", "docx", "/input.rtf"], files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
    assert.equal(paragraphs.length, 2);
    const props = paragraphs[0]!.children.filter(node => node.localName === "pPr");
    assert.equal(props.length, 1);
    assert.deepEqual(props[0]!.children.map(node => node.localName), ["keepNext", "keepLines", "widowControl", "spacing"]);
    assert.deepEqual(Object.fromEntries(props[0]!.children.find(node => node.localName === "spacing")!.attributes.map(attr => [attr.localName, attr.value])), {after: "240", line: "280", lineRule: "exact"});
    assert.ok(!paragraphs[1]!.children.some(node => node.localName === "pPr"));
  } finally {await fs.destroy();}
});
