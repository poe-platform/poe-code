import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseHtmlBlocks} from "./html.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-bold-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdocumentimpl.cxx dispatchToggle(B), pushState/popState.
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
    // Bold is the only new run property: keep current kerning, fonts, size and color.
    assert.ok(props?.children.every(node => node.localName === "b") ?? true);
    const bold = props?.children.some(node => node.localName === "b" && !node.attributes.some(a => a.localName === "val" && ["0", "false"].includes(a.value))) ?? false;
    return run.children.filter(node => node.localName === "t").flatMap(node => [...node.text].map(char => [char, bold]));
  });
  return {characters, paragraphs: paragraphs.map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}

// One full matrix per writer: retained file and buffered synchronous byte routes.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`retains recorded RTF DOCX bold ${sample.name} (${route})`, async () => {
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
  assert.deepEqual(actual.characters, sample.runs.flatMap(({text, bold}) => [...text].map(char => [char, bold])));
  if (sample.name === "plain" || sample.name === "off")
    assert.equal(createHash("sha256").update(readZipArchiveEntries(output).get("word/document.xml")!).digest("hex"), "956c260b8e8d5eaf583f8a172cc11f980fb7b62d65157845780c3f70ee6687a3", "unchanged plain document XML");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["command", "async"] as const) it(`exposes scoped RTF DOCX bold through ${route}`, async () => {
  const input = encode(cases.find(sample => sample.name === "mixed-off")!.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.equal(actual.characters.filter(([, bold]) => bold).map(([char]) => char).join(""), "BEFORE  AFTER.");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["file", "sync"] as const) it(`keeps escaped and paged bold text, scoped metadata and plain resets (${route})`, async () => {
  const prefix = "a".repeat(4095);
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red255;}${prefix}{\b \u233?<&\u-10179?\u-8704?{\f1\fs36\cf1\kerning0 X}{\i\ul\strike Y}\plain Plain}After\par SECOND.}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  const actual = inspect(output);
  assert.deepEqual(actual.paragraphs, [prefix + "é<&😀XYPlainAfter", "SECOND."]);
  assert.equal(actual.characters.filter(([, bold]) => bold).map(([char]) => char).join(""), "é<&😀XY");
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "r").length, 4, "unrelated style changes do not split a bold run");
  assert.deepEqual(input, original);
});

for (const format of ["html", "odt"]) it(`preserves the passing scoped RTF ${format} bold control`, async () => {
  const input = encode(cases.find(sample => sample.name === "mixed-off")!.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.rtf", input);
  assert.equal((await runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
  const output = await readFuseFile(fs, `/input.${format}`);
  let characters: (string | boolean)[][];
  if (format === "odt") {
    const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
    const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
    const styles = new Map([...elements(root)].filter(node => node.localName === "style").map(node =>
      [attr(node, "name"), node.children.some(child => attr(child, "font-weight") === "bold")]));
    function read(node: XmlElement, inherited = false): (string | boolean)[][] {
      const bold = styles.get(attr(node, "style-name")) ?? inherited;
      if (node.localName === "s") return Array.from({length: Number(attr(node, "c") ?? 1)}, () => [" ", bold]);
      return node.content.flatMap(part => part.kind === "element" ? read(part, bold) : part.kind === "text" ? [...part.text].map(char => [char, bold]) : []);
    }
    const paragraphs = [...elements(root)].filter(node => node.localName === "p").map(node => read(node));
    assert.deepEqual(paragraphs.map(p => p.map(([char]) => char).join("")), ["BEFORE SAMPLE AFTER.", "SECOND."]);
    characters = paragraphs.flat();
  } else {
    const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
    assert.deepEqual(blocks.map(block => block.text), ["BEFORE SAMPLE AFTER.", "SECOND."]);
    characters = blocks.flatMap(block => (block.styles ?? []).flatMap(style => [...block.text!.slice(style.start, style.end)].map(char => [char, style.bold])));
  }
  assert.equal(characters.filter(([, bold]) => bold).map(([char]) => char).join(""), "BEFORE  AFTER.");
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds styled DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "mixed-on")!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedBold = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes("<w:b/>")) {
      serializedBold = true;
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
    assert.equal(inspect(await readFuseFile(backing, "/input.docx")).characters.filter(([, bold]) => bold).map(([char]) => char).join(""), "SAMPLE");
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedBold, mode !== "input limit");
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
