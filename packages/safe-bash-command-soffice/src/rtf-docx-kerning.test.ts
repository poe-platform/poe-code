import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata, docxTabMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-kerning-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspectXml(xml: string) {
  // These Latin-only recordings predate explicit complex-script defaults.
  // Normalize only the known defaults; keep all other authored properties exact.
  function properties(nodes: readonly XmlElement[]): XmlElement[] {
    return nodes.flatMap(node => {
      if (node.name === "w:szCs" && attr(node, "w:val") === "24") return [];
      if (node.name !== "w:rFonts" || attr(node, "w:cs") !== "Noto Sans") return [node];
      const attributes = node.attributes.filter(a => a.name !== "w:cs");
      return attributes.length ? [{...node, attributes}] : [];
    });
  }
  const root = parseXml(xml), nodes = [...elements(root)];
  const paragraphs = nodes.filter(n => n.name === "w:p").map(p => {
    const characters = [...elements(p)].filter(n => n.name === "w:r").flatMap(run => {
      const props = run.children.find(n => n.name === "w:rPr");
      const kerning = props?.children.find(n => n.name === "w:kern");
      assert.ok(props?.children.every(n => ["w:rFonts", "w:b", "w:i", "w:sz", "w:szCs", "w:color", "w:kern"].includes(n.name)) ?? true);
      const runProperties = properties(props?.children.filter(n => n.name !== "w:kern") ?? []);
      return run.children.filter(n => n.name === "w:t" || n.name === "w:tab").flatMap(n => [...(n.name === "w:tab" ? "\t" : n.text)].map(text => ({text, kerning: kerning === undefined || Number(attr(kerning, "w:val")) > 0, properties: runProperties})));
    });
    return {characters, properties: p.children.filter(n => n.name !== "w:r")};
  });
  return {paragraphs, sections: nodes.filter(n => n.name === "w:sectPr")};
}
function inspect(bytes: Uint8Array, hasTabs = false) {
  const parts = readZipArchiveEntries(bytes), metadata = hasTabs ? docxTabMetadata : docxMetadata;
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(metadata)].sort());
  for (const [name, value] of Object.entries(metadata)) assert.deepEqual(parts.get(name), encode(value));
  return inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX automatic kerning: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), actual = inspect(bytes), before = inspectXml(sample.baselineXml);
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.map(c => [c.text, c.kerning])), sample.runs.flatMap(r => [...r.text].map(c => [c, r.kerning])));
    assert.deepEqual(actual.paragraphs.map(p => ({...p, characters: p.characters.map(({text, properties}) => ({text, properties}))})), before.paragraphs.map(p => ({...p, characters: p.characters.map(({text, properties}) => ({text, properties}))})));
    assert.deepEqual(actual.sections, before.sections);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) for (const name of ["absent", "false", "mixed-false-true"])
it(`exposes scoped DOCX kerning through ${route}: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    assert.deepEqual(inspect(bytes).paragraphs.flatMap(p => p.characters.map(c => [c.text, c.kerning])), sample.runs.flatMap(r => [...r.text].map(c => [c, r.kerning])));
    if (name === "absent") assert.deepEqual(inspect(bytes), inspectXml(sample.baselineXml));
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const) for (const prefix of ["", "x".repeat(4095)])
it(`preserves Unicode, whitespace and font boundaries with DOCX kerning (${route}, prefix ${prefix.length})`, async () => {
  const fs = createMemoryFuseFileSystem(), outputs: ReturnType<typeof inspect>[] = [];
  try {
    for (const value of [1, 0]) {
      const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red1\green2\blue3;}\qc\li731\fi-181\ri37\f0\fs22\kerning` + value + " " + prefix + String.raw`  A{\f1\b\i\fs23\cf1 B}  \u233?\u-10179?\u-8704?\~D\tab E\line F\par}`);
      const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
      await writeFuseFile(fs, "/input.rtf", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
      assert.equal(result.exitCode, 0);
      const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), true);
      assert.equal(actual.paragraphs.flatMap(p => p.characters).filter(c => c.text === "\t").length, 1);
      assert.ok(actual.paragraphs.flatMap(p => p.characters).every(c => c.kerning === !!value));
      outputs.push(actual);
      assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
    }
    for (const output of outputs) for (const p of output.paragraphs) for (const c of p.characters) c.kerning = true;
    assert.deepEqual(outputs[1], outputs[0], "only kerning changes; retain normalization, character properties, paragraphs and geometry");
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds kerned DOCX I/O and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(c => c.name === "mixed-false-true")!, input = encode(sample.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedKerning = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:kern w:val="0"/>')) {
      serializedKerning = true;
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
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")).paragraphs.flatMap(p => p.characters.map(c => [c.text, c.kerning])), sample.runs.flatMap(r => [...r.text].map(c => [c, r.kerning])));
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedKerning, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

it("keeps DOCX kerning isolated across inputs and repeated empty sources", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["false", "absent", "empty-source", "mixed-true-false"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode(cases.find(c => c.name === name)!.rtf));
    assert.equal((await runSofficeFileCli(["--convert-to", "docx", ...[...names, "empty-source"].map(name => `/${name}.rtf`)], {filesystem: fs, ...sinks})).exitCode, 0);
    for (const name of names) {
      const sample = cases.find(c => c.name === name)!, bytes = await readFuseFile(fs, `/${name}.docx`);
      assert.deepEqual(inspect(bytes).paragraphs.flatMap(p => p.characters.map(c => [c.text, c.kerning])), sample.runs.flatMap(r => [...r.text].map(c => [c, r.kerning])));
      if (name === "absent" || name === "empty-source") assert.deepEqual(inspect(bytes), inspectXml(sample.baselineXml));
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), encode(sample.rtf));
    }
  } finally {await fs.destroy();}
});
