import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-after-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdispatchvalue.cxx maps SA to CT_Spacing_after.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  return nodes.filter(node => node.localName === "p").map(paragraph => {
    const props = paragraph.children.find(node => node.localName === "pPr");
    assert.ok(props?.children.every(node => node.localName === "spacing") ?? true);
    assert.ok((props?.children.length ?? 0) <= 1, "one spacing element combines paragraph properties");
    const spacing = props?.children.find(node => node.localName === "spacing");
    assert.ok(spacing?.attributes.every(attr => attr.localName === "after" || attr.localName === "before" && attr.value === "0") ?? true);
    const after = spacing?.attributes.find(attr => attr.localName === "after")?.value;
    return {text: [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join(""), after: Number(after ?? 0)};
  });
}

// One matrix per implementation: retained file and buffered synchronous byte writers.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX paragraph ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file export");
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.map(({text, after}) => ({text, after})), sample.paragraphs);
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["command", "async"] as const) it(`exposes RTF DOCX after-spacing through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "after-reset")!;
  const input = encode(sample.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).map(({text, after}) => ({text, after})), sample.paragraphs);
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds spaced DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === "after-24")!;
  const input = encode(sample.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedSpacing = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('w:after="480"')) {
      serializedSpacing = true;
      if (mode === "cancel serialization") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); opened++; scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
    filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
  });
  if (mode === "success") {
    assert.equal((await execution).exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")).map(({text, after}) => ({text, after})), sample.paragraphs);
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedSpacing, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const) it(`combines after-spacing with existing paragraph properties (${route})`, async () => {
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}}\f0\fs22\pard\sb240\sa480\sl360\slmult1\qc\li120 FIRST.\par\pard LAST.\par}`);
  const args = ["--convert-to", "docx", "/input.rtf"], files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const parts = readZipArchiveEntries(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
  assert.equal(paragraphs.length, 2);
  const props = paragraphs[0]!.children.find(node => node.localName === "pPr")!;
  const spacings = props.children.filter(node => node.localName === "spacing");
  assert.equal(spacings.length, 1);
  assert.deepEqual(Object.fromEntries(spacings[0]!.attributes.map(attr => [attr.localName, attr.value])), {before: "240", after: "480", line: "360", lineRule: "auto"});
  assert.equal(props.children.find(node => node.localName === "jc")?.attributes.find(attr => attr.localName === "val")?.value, "center");
  assert.equal(props.children.find(node => node.localName === "ind")?.attributes.find(attr => attr.localName === "left")?.value, "120");
  assert.ok(!paragraphs[1]!.children.some(node => node.localName === "pPr"), "pard restores the zero-spacing defaults");
});
