import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-page-margins-cases.json" with {type: "json"};
import {docxTabMetadata} from "./docx-parts.js";
import controls from "./rtf-docx-alignment-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, hasTabs = false) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("word/document.xml")), {retainContent: true});
  const all = [...elements(root)], sizes = all.filter(n => n.name === "w:pgSz"), margins = all.filter(n => n.name === "w:pgMar"), sections = all.filter(n => n.name === "w:sectPr");
  assert.ok(sizes.length <= 1 && margins.length <= 1 && sections.length <= 1);
  if (sections.length) {
    assert.deepEqual(sections[0]!.children, [...sizes, ...margins]);
    assert.equal(all.find(n => n.name === "w:body")!.children.at(-1), sections[0]);
  }
  if (sizes.length) assert.deepEqual(sizes[0]!.attributes.map(a => a.name).sort(), ["w:h", "w:w"]);
  if (margins.length) assert.deepEqual(margins[0]!.attributes.map(a => a.name).sort(), ["w:bottom", "w:left", "w:right", "w:top"]);
  const metadata = hasTabs ? Object.fromEntries(Object.entries(docxTabMetadata).map(([name, value]) => [name, hash(value)])) : controls.parts;
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(metadata)].sort());
  for (const [name, digest] of Object.entries(metadata)) assert.equal(hash(parts.get(name)!), digest, name);
  return {root, width: sizes[0] ? Number(attr(sizes[0], "w:w")) : 12240, height: sizes[0] ? Number(attr(sizes[0], "w:h")) : 15840,
    margins: Object.fromEntries(["left", "right", "top", "bottom"].map(side => [side, margins[0] ? Number(attr(margins[0], "w:" + side)) : 1440])),
    text: all.filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")).join("\n")};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string) {
  const escape = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    if (node.name === "w:pgMar") return "";
    const content = node.content.map(c => c.kind === "element" ? canonical(c) : c.kind === "text" ? escape(c.text) : "").join("");
    if (node.name === "w:sectPr" && !content && !node.attributes.length) return "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "only page margins may change; preserve dimensions, text, fonts, paragraph properties and other XML");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["sync", "file"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX page margins: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), actual = inspect(bytes);
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.deepEqual(actual.margins, sample.margins);
    assert.equal(hash(actual.text), sample.textSHA256);
    unchangedProperties(actual, sample.baselineContentSHA256);
    if (Object.values(sample.margins).every(value => value === 1440)) assert.equal(hash(bytes), route === "file" ? sample.baselineFileSHA256 : sample.baselineSHA256, "default/dimension controls remain byte-identical");
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) for (const name of ["left", "right-tight"])
it(`exposes DOCX page margins through ${route}: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.deepEqual(actual.margins, sample.margins);
    unchangedProperties(actual, sample.baselineContentSHA256);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`preserves styled paragraphs independently of DOCX page margins (${route})`, async () => {
  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red0\green0\blue0;\red204\green0\blue0;}\qc\li731\fi-181\ri37\fs23\cf1 A{\f1\b\i\fs37\cf2 B{\cf0 C}}D\par\pard\plain\f0\fs22 E  \u945?\tab\~\par\par\trowd\cellx2000\intbl Z\cell\row}`;
  const fs = createMemoryFuseFileSystem(), outputs: ReturnType<typeof inspect>[] = [];
  try {
    for (const margins of ["", String.raw`\margl731\margr181\margt37\margb0`]) {
      const input = encode(rtf.replace("\\rtf1", "\\rtf1\\paperw7001\\paperh10003" + margins)), files = new Map([["/input.rtf", input]]);
      await writeFuseFile(fs, "/input.rtf", input);
      const args = ["--convert-to", "docx", "/input.rtf"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
      assert.equal(result.exitCode, 0);
      outputs.push(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), true));
      assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
    }
    assert.deepEqual([outputs[1]!.width, outputs[1]!.height], [7001, 10003]);
    assert.deepEqual(outputs[1]!.margins, {left: 731, right: 181, top: 37, bottom: 0});
    const paragraphs = (root: XmlElement) => [...elements(root)].filter(n => n.name === "w:p");
    assert.deepEqual(paragraphs(outputs[1]!.root), paragraphs(outputs[0]!.root));
  } finally {await fs.destroy();}
});

for (const sampleName of ["left", "right-tight"] as const)
for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds page-margined DOCX IO and preserves atomic output on ${mode} (${sampleName})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(cases.find(sample => sample.name === sampleName)!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('w:pgMar')) {
      serializedProperty = true;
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
    const actual = inspect(await readFuseFile(backing, "/input.docx"));
    const sample = cases.find(c => c.name === sampleName)!;
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.deepEqual(actual.margins, sample.margins);
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedProperty, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), original);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["sync", "file"] as const)
it(`returns explicit zero margins to defaults without changing default DOCX bytes (${route})`, async () => {
  const sample = cases.find(c => c.name === "margins-default")!, fs = createMemoryFuseFileSystem(), outputs: Uint8Array[] = [];
  try {
    for (const reset of ["", String.raw`\margl0\margr0\margt0\margb0\pard\plain`]) {
      const input = encode(sample.rtf.replace("\\rtf1", "\\rtf1" + reset)), files = new Map([["/input.rtf", input]]);
      await writeFuseFile(fs, "/input.rtf", input);
      const args = ["--convert-to", "docx", "/input.rtf"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
      assert.equal(result.exitCode, 0);
      outputs.push(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
      assert.deepEqual(inspect(outputs.at(-1)!).margins, sample.margins);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {await fs.destroy();}
});

it("keeps retained DOCX margins separate across inputs and repeated empty sources", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["margins-zero", "margins-default", "margins-combined-size", "margins-empty"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode(cases.find(c => c.name === name)!.rtf));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", ...[...names, "margins-empty"].map(name => `/${name}.rtf`)]), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    for (const name of names) {
      const sample = cases.find(c => c.name === name)!, actual = inspect(await readFuseFile(fs, `/${name}.docx`));
      assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
      assert.deepEqual(actual.margins, sample.margins);
      unchangedProperties(actual, sample.baselineContentSHA256);
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), encode(sample.rtf));
    }
  } finally {await fs.destroy();}
});
