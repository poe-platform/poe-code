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
import boldCases from "./rtf-docx-bold-cases.json" with {type: "json"};
import italicCases from "./rtf-docx-italic-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdocumentimpl.cxx dispatchToggle(B/I), pushState/popState; rtfdispatchflag.cxx PLAIN.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, property: "bold" | "italic") {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  const characters = nodes.filter(node => node.localName === "r").flatMap(run => {
    const props = run.children.find(node => node.localName === "rPr");
    // Retain the existing character properties, including scoped kerning.
    assert.ok(props?.children.every(node => ["b", "i", "bCs", "iCs", "rFonts", "sz", "szCs", "color", "kern", "u", "strike"].includes(node.localName)) ?? true);
    for (const sizeCs of props?.children.filter(node => node.localName === "szCs") ?? []) assert.equal(sizeCs.attributes.find(a => a.localName === "val")?.value, "24");
    for (const emphasisCs of props?.children.filter(node => node.localName === "bCs" || node.localName === "iCs") ?? []) assert.ok(["0", "false"].includes(emphasisCs.attributes.find(a => a.localName === "val")?.value ?? "true"));
    const enabled = props?.children.some(node => node.localName === (property === "bold" ? "b" : "i") && !node.attributes.some(a => a.localName === "val" && ["0", "false"].includes(a.value))) ?? false;
    return run.children.filter(node => node.localName === "t").flatMap(node => [...node.text].map(char => [char, enabled]));
  });
  return {characters, paragraphs: paragraphs.map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}

for (const property of ["bold", "italic"] as const) {
  const cases = property === "bold" ? boldCases : italicCases;

  // One full matrix per writer: retained file and buffered synchronous byte routes.
  for (const route of ["file", "sync"] as const) for (const sample of cases)
  it(`retains recorded RTF DOCX ${property} ${sample.name} (${route})`, async () => {
    const input = encode(sample.rtf), original = input.slice();
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file export");
    const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const actual = inspect(output, property);
    assert.deepEqual(actual.paragraphs, ["BEFORE SAMPLE AFTER.", "SECOND."]);
    assert.deepEqual(actual.characters, sample.runs.flatMap(run => [...run.text].map(char => [char, "bold" in run ? run.bold : run.italic])));
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  });

  for (const route of ["command", "async"] as const) it(`exposes scoped RTF DOCX ${property} through ${route}`, async () => {
    const input = encode(cases.find(sample => sample.name === "mixed-off")!.rtf), original = input.slice();
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), property);
    assert.equal(actual.characters.filter(([, enabled]) => enabled).map(([char]) => char).join(""), "BEFORE  AFTER.");
    assert.deepEqual(input, original);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  });


  for (const format of ["html", "odt"]) it(`preserves the passing scoped RTF ${format} ${property} control`, async () => {
    const input = encode(cases.find(sample => sample.name === "mixed-off")!.rtf), original = input.slice();
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.rtf", input);
    assert.equal((await runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
    const output = await readFuseFile(fs, `/input.${format}`);
    let characters: (string | boolean)[][];
    if (format === "odt") {
      const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
      const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
      const styles = new Map([...elements(root)].filter(node => node.localName === "style").map(node => {
        const properties = node.children.find(child => child.localName === "text-properties");
        const value = properties && attr(properties, property === "bold" ? "font-weight" : "font-style");
        return [attr(node, "name"), value === undefined ? undefined : value === (property === "bold" ? "bold" : "italic")];
      }));
      function read(node: XmlElement, inherited = false): (string | boolean)[][] {
        const enabled = styles.get(attr(node, "style-name")) ?? inherited;
        if (node.localName === "s") return Array.from({length: Number(attr(node, "c") ?? 1)}, () => [" ", enabled]);
        return node.content.flatMap(part => part.kind === "element" ? read(part, enabled) : part.kind === "text" ? [...part.text].map(char => [char, enabled]) : []);
      }
      const paragraphs = [...elements(root)].filter(node => node.localName === "p").map(node => read(node));
      assert.deepEqual(paragraphs.map(p => p.map(([char]) => char).join("")), ["BEFORE SAMPLE AFTER.", "SECOND."]);
      characters = paragraphs.flat();
    } else {
      const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
      assert.deepEqual(blocks.map(block => block.text), ["BEFORE SAMPLE AFTER.", "SECOND."]);
      characters = blocks.flatMap(block => (block.styles ?? []).flatMap(style => [...block.text!.slice(style.start, style.end)].map(char => [char, style[property]])));
    }
    assert.equal(characters.filter(([, enabled]) => enabled).map(([char]) => char).join(""), "BEFORE  AFTER.");
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  });

  for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
  it(`bounds styled DOCX IO and preserves atomic ${property} output on ${mode}`, async t => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
    const input = encode(cases.find(sample => sample.name === "mixed-on")!.rtf), original = input.slice(), saved = encode("previous DOCX");
    const scratch = new Set<unknown>(); let opened = 0, serializedStyle = false;
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      await this.prepare();
      if (new TextDecoder().decode(bytes).includes(property === "bold" ? "<w:b/>" : "<w:i/>")) {
        serializedStyle = true;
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
      assert.equal(inspect(await readFuseFile(backing, "/input.docx"), property).characters.filter(([, enabled]) => enabled).map(([char]) => char).join(""), "SAMPLE");
    } else {
      await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
    }
    assert.equal(serializedStyle, mode !== "input limit");
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  });

  it(`keeps byte API source and previous ${property} DOCX on cancellation`, async () => {
    const input = encode(cases[1]!.rtf), original = input.slice(), saved = encode("previous DOCX"), controller = new AbortController();
    const files = new Map([["/input.rtf", input], ["/input.docx", saved]]);
    controller.abort();
    await assert.rejects(runSofficeCli(["--convert-to", "docx", "/input.rtf"], files, "/", {signal: controller.signal}), {name: "AbortError"});
    assert.deepEqual(input, original); assert.deepEqual(files.get("/input.docx"), saved);
  });
}

for (const route of ["file", "sync"] as const) it(`keeps escaped and paged bold text, scoped metadata and plain resets (${route})`, async () => {
  const prefix = "a".repeat(4095);
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red255;}${prefix}{\b\i \u233?<&\u-10179?\u-8704?{\f1\fs36\cf1\kerning0 X}{\i0\ul\strike Y}\plain Plain}After\par SECOND.}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  const actual = inspect(output, "bold");
  assert.deepEqual(actual.paragraphs, [prefix + "é<&😀XYPlainAfter", "SECOND."]);
  assert.equal(actual.characters.filter(([, enabled]) => enabled).map(([char]) => char).join(""), "é<&😀XY");
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "r").length, 6, "bold, italic and font family transitions split runs");
  assert.equal(nodes.filter(node => node.localName === "r" && node.children.some(p => p.localName === "rPr" && p.children.some(k => k.localName === "kern" && k.attributes.some(a => a.localName === "val" && a.value === "0")))).flatMap(run => run.children.filter(node => node.localName === "t").map(node => node.text)).join(""), "X");
  assert.equal(nodes.filter(node => node.localName === "r" && node.children.some(p => p.localName === "rPr" && p.children.some(u => u.localName === "u" && u.attributes.some(a => a.localName === "val" && a.value === "single")))).flatMap(run => run.children.filter(node => node.localName === "t").map(node => node.text)).join(""), "Y");
  assert.equal(nodes.filter(node => node.localName === "r" && node.children.some(p => p.localName === "rPr" && p.children.some(s => s.localName === "strike"))).flatMap(run => run.children.filter(node => node.localName === "t").map(node => node.text)).join(""), "Y");
  assert.equal(inspect(output, "italic").characters.filter(([, italic]) => italic).map(([char]) => char).join(""), "é<&😀X");
  assert.deepEqual(input, original);
});

for (const route of ["file", "sync"] as const) it(`restores nested italic and bold independently (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\b\i A{\b0 B}{\i0 C}{\plain D}E\i0 F\b0 G\par\plain SECOND.}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  assert.deepEqual(inspect(output, "italic").paragraphs, ["ABCDEFG", "SECOND."]);
  for (const [property, expected] of [["bold", "ACEF"], ["italic", "ABE"]] as const)
    assert.equal(inspect(output, property).characters.filter(([, enabled]) => enabled).map(([char]) => char).join(""), expected);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});
