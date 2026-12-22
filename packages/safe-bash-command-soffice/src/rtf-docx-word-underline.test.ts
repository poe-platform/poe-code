import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import recorded from "./fixtures/rtf-docx-word-underline.json" with {type: "json"};

// Recorded WASM direct RTF and repaired DOCX agree at 72/144/288 DPI.
// Its own DOCX export writes single, losing word-only gaps over spaces.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function inspectXml(xml: string) {
  const body = parseXml(xml).children.find(n => n.name === "w:body")!;
  return body.children.filter(n => n.name === "w:p").map(p => p.children.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr")?.children ?? [];
    const underline = attr(props.find(n => n.name === "w:u"), "w:val") ?? "none";
    return run.children.filter(n => n.name === "w:t" || n.name === "w:br").flatMap(n =>
      [...(n.name === "w:br" ? "\n" : n.text)].map(text => ({text, underline})));
  }));
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(docxMetadata)].sort());
  for (const [name, value] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(value));
  const xml = new TextDecoder().decode(parts.get("word/document.xml"));
  return inspectXml(xml);
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of recorded.cases)
it(`preserves recorded scoped DOCX word underline: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const actual = inspect(output), expected = inspectXml(sample.expectedXml);
    assert.deepEqual(actual, expected, "preserve every character, space, nested reset and plain SECOND paragraph");
    assert.deepEqual(inspectXml(sample.referenceXml), expected.map(p => p.map(c => ({...c, underline: c.underline === "words" ? "single" : c.underline}))), "reference DOCX limitation remains explicit");
    if (sample.name === "plain" || sample.name === "off") {
      if (route === "file") assert.equal(hash(output), sample.baselineFileSHA256);
      else {
        const plain = recorded.cases.find(c => c.name === "plain")!;
        const plainFiles = new Map([["/plain.rtf", encode(plain.rtf)]]);
        assert.equal(runSofficeCliSync(["--convert-to", "docx", "/plain.rtf"], plainFiles).exitCode, 0);
        assert.deepEqual(output, plainFiles.get("/plain.docx"));
      }
    }
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const) for (const name of ["off", "mixed-off"])
it(`exposes DOCX word underline through ${route}: ${name}`, async () => {
  const sample = recorded.cases.find(c => c.name === name)!, input = encode(sample.rtf);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), inspectXml(sample.expectedXml));
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds word-underlined DOCX I/O and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = recorded.cases.find(c => c.name === "mixed-off")!;
  const input = encode(sample.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let serializedWords = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:u w:val="words"/>')) {serializedWords = true; if (mode === "cancel serialization") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")), inspectXml(sample.expectedXml));}
  else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
  assert.equal(serializedWords, mode !== "input limit"); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const)
it(`preserves word/single/reset boundaries, UTF-8 and breaks at stream edges (${route})`, async () => {
  const prefix = "A".repeat(16383), suffix = "界é😀";
  const input = encode("{\\rtf1\\ansi\\uc1{\\ulw " + prefix + "\\u30028?\\u233?\\u-10179?\\u-8704?\\line{\\ul Z}Y{\\ulnone N}W}P}"), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const characters = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).flat();
    assert.equal(characters.map(c => c.text).join(""), prefix + suffix + "\nZYNWP");
    assert.ok(characters.slice(0, -5).every(c => c.underline === "words"));
    assert.deepEqual(characters.slice(-5).map(c => [c.text, c.underline]), [["Z", "single"], ["Y", "words"], ["N", "none"], ["W", "words"], ["P", "none"]]);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});
