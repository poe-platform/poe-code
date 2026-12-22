import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-superscript-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Grouped/explicitly reset superscript
// avoids the oracle's text loss on top-level SUPER followed directly by PLAIN.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function characters(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(docxMetadata)].sort());
  for (const [name, value] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(value));
  const body = parseXml(new TextDecoder().decode(parts.get("word/document.xml"))).children.find(n => n.name === "w:body")!;
  return body.children.filter(n => n.name === "w:p").map(p => p.children.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr")?.children ?? [];
    const superscript = attr(props.find(n => n.name === "w:vertAlign"), "w:val") === "superscript";
    const size = Number(attr(props.find(n => n.name === "w:sz"), "w:val") ?? 22) / 2;
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, superscript, size})));
  }));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of cases) for (const route of ["sync", "file", "async", "command"] as const) {
  if ((route === "async" || route === "command") && sample.name !== "superscript-group-mixed-off") continue;
  it(`preserves recorded DOCX superscript scope and font size: ${sample.name} (${route})`, async t => {
    const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const output = buffered ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    assert.deepEqual(characters(output), sample.paragraphs.map(p => p.flatMap(run => [...run.text].map(text => ({...run, text})))));
    assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  });
}

for (const route of ["sync", "file"] as const)
it(`keeps small baseline text distinct from superscript and preserves text after PLAIN (${route})`, async t => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 BEFORE {\fs12 SMALL} {\super UP}\super STILL\plain\f0\fs22 BASE\par SECOND.}`);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const expected = [[{text: "BEFORE ", size: 11, superscript: false}, {text: "SMALL", size: 6, superscript: false},
    {text: " ", size: 11, superscript: false}, {text: "UPSTILL", size: 11, superscript: true}, {text: "BASE", size: 11, superscript: false}],
  [{text: "SECOND.", size: 11, superscript: false}]];
  assert.deepEqual(characters(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")),
    expected.map(p => p.flatMap(run => [...run.text].map(text => ({...run, text})))));
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"])
it(`keeps superscript DOCX conversion bounded and atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(c => c.name === "superscript-group-mixed-off")!, input = encode(sample.rtf), saved = encode("previous output");
  const scratch = new Set<unknown>();
  let serialized = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:vertAlign w:val="superscript"/>')) {
      serialized = true; if (mode === "cancel serialization") controller.abort(failure);
    }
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
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(characters(await readFuseFile(backing, "/input.docx")), sample.paragraphs.map(p => p.flatMap(run => [...run.text].map(text => ({...run, text})))));
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serialized, mode !== "input limit"); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
