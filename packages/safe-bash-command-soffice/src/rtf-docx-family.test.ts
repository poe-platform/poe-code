import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-family-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdispatchvalue.cxx F; PLAIN and group restoration.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const xml = parts.get("word/document.xml")!;
  const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
  const characters = nodes.filter(node => node.localName === "r").flatMap(run => {
    const props = run.children.find(node => node.localName === "rPr");
    assert.ok(props?.children.every(node => ["rFonts", "b", "i"].includes(node.localName)) ?? true, "size, color and other properties stay unchanged");
    const fonts = props?.children.find(node => node.localName === "rFonts");
    const family = fonts?.attributes.find(a => a.localName === "ascii")?.value ?? "Calibri";
    assert.equal(fonts?.attributes.find(a => a.localName === "hAnsi")?.value ?? "Calibri", family);
    return run.children.filter(node => node.localName === "t").flatMap(node => [...node.text].map(char => [char, family]));
  });
  return {xml, characters, paragraphs: nodes.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}

// One matrix per writer; size/color cases remain controls with unchanged serialization.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`retains recorded RTF DOCX family ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file export");
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, ["BEFORE SAMPLE AFTER.", "SECOND."]);
  assert.deepEqual(actual.characters, sample.runs.flatMap(run => [...run.text].map(char => [char, run.family])));
  if (!sample.name.startsWith("family-"))
    assert.equal(createHash("sha256").update(actual.xml).digest("hex"), "956c260b8e8d5eaf583f8a172cc11f980fb7b62d65157845780c3f70ee6687a3");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["command", "async"] as const) it(`exposes scoped RTF DOCX family through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "family-mixed")!, input = encode(sample.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.characters, sample.runs.flatMap(run => [...run.text].map(char => [char, run.family])));
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["file", "sync"] as const) it(`preserves authored names, aliases, default selection and nested resets (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff1{\fonttbl{\f0 Calibri;}{\f1 Arial;}{\f2 Courier New;}{\f3 Liberation Mono;}{\f4 ACME & "Sans" <One>;}}\plain A{\f2 B{\f3 C}\plain D}E\f4 F\f0 G\par\plain H\par}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, ["ABCDEFG", "H"]);
  assert.deepEqual(actual.characters, [["A", "Arial"], ["B", "Courier New"], ["C", "Liberation Mono"], ["D", "Arial"], ["E", "Arial"], ["F", 'ACME & "Sans" <One>'], ["G", "Calibri"], ["H", "Arial"]]);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds family DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "family-mixed")!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedFamily = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:rFonts w:ascii="Arial"')) {
      serializedFamily = true;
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
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
    filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
  });
  if (mode === "success") {
    assert.equal((await execution).exitCode, 0);
    assert.equal(inspect(await readFuseFile(backing, "/input.docx")).characters.filter(([, family]) => family === "Arial").map(([char]) => char).join(""), "SAMPLE");
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedFamily, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

// Existing ODT output is a control, including its separately owned family loss.
for (const [name, digest] of [["plain", "4c5fbc61a118c0b6753c1726fea47ec6bcf7a62f91ff432770c443d9e2f0e71a"], ["family-mixed", "4c5fbc61a118c0b6753c1726fea47ec6bcf7a62f91ff432770c443d9e2f0e71a"]]) it(`leaves RTF ODT ${name} unchanged`, async () => {
  const input = encode(cases.find(sample => sample.name === name)!.rtf), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  assert.equal((await runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
  assert.equal(createHash("sha256").update(await readFuseFile(fs, "/input.odt")).digest("hex"), digest);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
});

it("keeps retained font names isolated across inputs sharing font indexes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one.rtf", encode(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}\f0 ONE}`));
  await writeFuseFile(fs, "/two.rtf", encode(String.raw`{\rtf1{\fonttbl{\f0 Courier New;}}\f0 TWO}`));
  assert.equal((await runSofficeFileCli(["--convert-to", "docx", "/one.rtf", "/two.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
  for (const [name, text, family] of [["one", "ONE", "Arial"], ["two", "TWO", "Courier New"]])
    assert.deepEqual(inspect(await readFuseFile(fs, `/${name}.docx`)).characters, [...text!].map(char => [char, family]));
});
