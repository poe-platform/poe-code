import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-keep-lines.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The on cases match property-only
// DOCX repairs whose WASM rereads matched both reference pages at 72/144/288 DPI.
// Off/reset controls already matched. Hash every ZIP member to retain that proof
// without invoking a reference tool or introducing unrelated document changes.
// Hashes include explicit complex-script defaults and preserved XML spaces;
// native rereads of all 16 updated controls retain identical pixels and glyphs.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, sample: typeof cases[number]) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.flatMap((p, index) => p.children.find(n => n.localName === "pPr")?.children.some(n => n.localName === "keepLines" && !n.attributes.some(a => a.localName === "val" && ["0", "false", "off"].includes(a.value))) ? [index] : []), sample.keptParagraphs);
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), [
    ...Array.from({length: sample.fillerParagraphs}, (_, i) => `FILL ${String(i + 1).padStart(2, "0")}.`), sample.bodyText, "END."
  ]);
  assert.ok(!nodes.some(n => ["pageBreakBefore", "br", "keepNext"].includes(n.localName)), "keep-lines must not become an unconditional page break or keep-next");
  assert.deepEqual(Object.fromEntries([...parts].map(([name, bytes]) => [name, hash(bytes)])), sample.partSHA256);
}

// One matrix per writer: retained files and synchronous buffered bytes.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX keep-lines ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
    inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const) it(`preserves keep-lines through the ${route} API`, async () => {
  const sample = cases.find(c => c.name === "on-tight")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample);
    assert.equal(hash(route === "async" ? files.get("/input.rtf")! : await readFuseFile(fs, "/input.rtf")), sample.inputSHA256);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`retains bounded IO, cleanup and atomic keep-lines output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(c => c.name === "on-tight")!, input = encode(sample.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serialized = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes("<w:keepLines")) {
      serialized = true;
      if (mode === "cancel serialization") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
    const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
    });
    if (mode === "success") {assert.equal((await execution).exitCode, 0); inspect(await readFuseFile(backing, "/input.docx"), sample);}
    else {await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
    assert.equal(serialized, mode !== "input limit");
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
