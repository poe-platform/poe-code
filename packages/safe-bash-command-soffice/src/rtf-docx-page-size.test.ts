import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-page-size-cases.json" with {type: "json"};
import controls from "./rtf-docx-alignment-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, expectedMargins = {left: 1440, right: 1440, top: 1440, bottom: 1440}) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("word/document.xml")), {retainContent: true});
  const all = [...elements(root)], sizes = all.filter(n => n.name === "w:pgSz"), sections = all.filter(n => n.name === "w:sectPr"), margins = all.filter(n => n.name === "w:pgMar");
  assert.ok(sizes.length <= 1);
  if (sizes.length || margins.length) {
    assert.equal(sections.length, 1);
    assert.deepEqual(sections[0]!.children, [...sizes, ...margins]);
    if (sizes.length) assert.deepEqual(sizes[0]!.attributes.map(a => a.name).sort(), ["w:h", "w:w"]);
    assert.equal(all.find(n => n.name === "w:body")!.children.at(-1), sections[0]);
  }
  assert.equal(margins.length, Object.values(expectedMargins).some(value => value !== 1440) ? 1 : 0);
  if (margins.length) assert.deepEqual(Object.fromEntries(margins[0]!.attributes.map(a => [a.name, Number(a.value)])),
    Object.fromEntries(Object.entries(expectedMargins).map(([side, value]) => ["w:" + side, value])));
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(controls.parts)].sort());
  for (const [name, digest] of Object.entries(controls.parts)) assert.equal(hash(parts.get(name)!), digest, name);
  return {root, width: sizes[0] ? Number(attr(sizes[0], "w:w")) : 12240, height: sizes[0] ? Number(attr(sizes[0], "w:h")) : 15840,
    text: all.filter(n => n.name === "w:p").map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")).join("\n")};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string) {
  const escape = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    if (node.name === "w:pgSz" || node.name === "w:pgMar") return "";
    const content = node.content.map(c => c.kind === "element" ? canonical(c) : c.kind === "text" ? escape(c.text) : "").join("");
    if (node.name === "w:sectPr" && !content && !node.attributes.length) return "";
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "preserve text, fonts, paragraph properties and other XML; page dimensions and margins are checked separately");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["sync", "file"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX page dimensions: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), actual = inspect(bytes, sample.margins);
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    assert.equal(hash(actual.text), sample.textSHA256);
    unchangedProperties(actual, sample.baselineContentSHA256);
    if (sample.width === 12240 && sample.height === 15840 && Object.values(sample.margins).every(value => value === 1440)) assert.equal(hash(bytes), route === "file" ? sample.baselineFileSHA256 : sample.baselineSHA256, "default/margin controls remain byte-identical");
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) for (const name of ["half-letter", "landscape"])
it(`exposes DOCX page dimensions through ${route}: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
    unchangedProperties(actual, sample.baselineContentSHA256);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`preserves styled paragraphs independently of DOCX page dimensions (${route})`, async () => {
  const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red0\green0\blue0;\red204\green0\blue0;}\qc\li731\fi-181\ri37\fs23\cf1 A{\f1\b\i\fs37\cf2 B{\cf0 C}}D\par\pard\plain\f0\fs22 E}`;
  const fs = createMemoryFuseFileSystem(), outputs: ReturnType<typeof inspect>[] = [];
  try {
    for (const dimensions of ["", String.raw`\paperw7001\paperh10003`]) {
      const input = encode(rtf.replace("\\rtf1", "\\rtf1" + dimensions)), files = new Map([["/input.rtf", input]]);
      await writeFuseFile(fs, "/input.rtf", input);
      const args = ["--convert-to", "docx", "/input.rtf"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
      assert.equal(result.exitCode, 0);
      outputs.push(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")));
      assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
    }
    assert.deepEqual([outputs[1]!.width, outputs[1]!.height], [7001, 10003]);
    const paragraphs = (root: XmlElement) => [...elements(root)].filter(n => n.name === "w:p");
    assert.deepEqual(paragraphs(outputs[1]!.root), paragraphs(outputs[0]!.root));
  } finally {await fs.destroy();}
});

for (const sampleName of ["half-letter", "landscape"] as const)
for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds page-sized DOCX IO and preserves atomic output on ${mode} (${sampleName})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(cases.find(sample => sample.name === sampleName)!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('w:pgSz')) {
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


for (const route of ["sync", "file"] as const) for (const control of ["\\paperw0", "\\paperh-1", "\\paperw288001"])
it(`keeps invalid page-dimension rejection atomic: ${control} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1${control} Text}`), saved = encode("previous DOCX"), files = new Map([["/input.rtf", input], ["/input.docx", saved]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    let stderr = "";
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(b: Uint8Array) {stderr += new TextDecoder().decode(b);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(("stderr" in result ? result.stderr : stderr).includes("Invalid RTF page dimension"));
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("keeps retained DOCX dimensions separate across inputs and repeated empty sources", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["landscape", "dimensions-empty", "dimensions-omitted"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode(cases.find(c => c.name === name)!.rtf));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", ...[...names, "dimensions-empty"].map(name => `/${name}.rtf`)]), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    for (const name of names) {
      const sample = cases.find(c => c.name === name)!, actual = inspect(await readFuseFile(fs, `/${name}.docx`));
      assert.deepEqual([actual.width, actual.height], [sample.width, sample.height]);
      unchangedProperties(actual, sample.baselineContentSHA256);
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), encode(sample.rtf));
    }
  } finally {await fs.destroy();}
});
