import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-wave-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdocumentimpl.cxx dispatchToggle(ULWAVE), pushState/popState.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  const characters = nodes.filter(node => node.localName === "r").flatMap(run => {
    const props = run.children.find(node => node.localName === "rPr");
    // Wave controls retain the explicit complex-script defaults.
    assert.deepEqual(props?.children.filter(node => node.localName !== "u").map(node => [node.name, node.attributes.map(a => [a.name, a.value])]), [
      ["w:rFonts", [["w:cs", "Noto Sans"]]], ["w:szCs", [["w:val", "24"]]]
    ]);
    const underline = props?.children.find(node => node.localName === "u")?.attributes.find(a => a.localName === "val")?.value ?? null;
    return run.children.filter(node => node.localName === "t").flatMap(node => [...node.text].map(char => [char, underline]));
  });
  return {characters, paragraphs: paragraphs.map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}

// This fixture contains only wavy underlining; the separate word-only reference
// DOCX export loses word-only semantics and is not an oracle for that feature.
// One full matrix per writer: retained file and buffered synchronous byte routes.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`retains recorded RTF DOCX wavy underline ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file export");
  const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  const actual = inspect(output);
  assert.deepEqual(actual.paragraphs, ["BEFORE SAMPLE AFTER.", "SECOND."]);
  assert.deepEqual(actual.characters, sample.runs.flatMap(({text, underline}) => [...text].map(char => [char, underline])));
  if (sample.name === "plain" || sample.name === "off")
    assert.equal(createHash("sha256").update(readZipArchiveEntries(output).get("word/document.xml")!).digest("hex"), "f4391a61da88c0a2393f1f3068786a7fe3238f46b4f8eb96bbbb57adbca2fb1c", "unchanged plain document XML");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["command", "async"] as const) it(`exposes scoped RTF DOCX wavy underline through ${route}`, async () => {
  const input = encode(cases.find(sample => sample.name === "mixed-off")!.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.equal(actual.characters.filter(([, underline]) => underline === "wave").map(([char]) => char).join(""), "BEFORE  AFTER.");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["file", "sync"] as const) it(`preserves nested wave resets across paged and escaped text (${route})`, async () => {
  const prefix = "a".repeat(4095);
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}}\fs22\kerning1 ${prefix}{\ulwave \u233?<&\u-10179?\u-8704?{\ulwave0 X{\ulwave Y}Z}W{\plain\fs22\kerning1 P}Q}After\par\plain\fs22\kerning1 SECOND.}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, [prefix + "é<&😀XYZWPQAfter", "SECOND."]);
  assert.equal(actual.characters.filter(([, underline]) => underline === "wave").map(([char]) => char).join(""), "é<&😀YWQ");
  assert.deepEqual(input, original);
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds styled DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "mixed-on")!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedWave = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:u w:val="wave"/>')) {
      serializedWave = true;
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
    assert.equal(inspect(await readFuseFile(backing, "/input.docx")).characters.filter(([, underline]) => underline === "wave").map(([char]) => char).join(""), "SAMPLE");
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedWave, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

it("keeps byte API source and previous DOCX on cancellation", async () => {
  const input = encode(cases[1]!.rtf), original = input.slice(), saved = encode("previous DOCX"), controller = new AbortController();
  const files = new Map([["/input.rtf", input], ["/input.docx", saved]]);
  controller.abort();
  await assert.rejects(runSofficeCli(["--convert-to", "docx", "/input.rtf"], files, "/", {signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(input, original); assert.deepEqual(files.get("/input.docx"), saved);
});
