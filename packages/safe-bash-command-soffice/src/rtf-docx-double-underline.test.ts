import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import recorded from "./rtf-docx-double-underline-cases.json" with {type: "json"};

// Recorded WASM DOCX exports; direct RTF and saved DOCX rereads agree at
// 72/144/288 DPI for these double-underline cases. No live reference tool.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function inspectXml(xml: string) {
  // These Latin controls predate explicit complex-script defaults.
  // Compare every other property, including any nondefault complex-script value.
  const latinProperties = (nodes: readonly XmlElement[]) => nodes.flatMap(node => {
    if (node.name === "w:szCs" && attr(node, "w:val") === "24") return [];
    if (["w:bCs", "w:iCs"].includes(node.name) && attr(node, "w:val") === "0") return [];
    if (node.name !== "w:rFonts" || attr(node, "w:cs") !== "Noto Sans") return [node];
    const attributes = node.attributes.filter(a => a.name !== "w:cs");
    return attributes.length ? [{...node, attributes}] : [];
  });
  const body = parseXml(xml).children.find(n => n.name === "w:body")!;
  return {
    paragraphs: body.children.filter(n => n.name === "w:p").map(p => ({
      properties: p.children.filter(n => n.name !== "w:r"),
      characters: p.children.filter(n => n.name === "w:r").flatMap(run => {
        const props = run.children.find(n => n.name === "w:rPr")?.children ?? [];
        const underlines = props.filter(p => p.name === "w:u");
        assert.ok(underlines.length <= 1);
        const underline = attr(underlines[0], "w:val") ?? "none";
        const properties = latinProperties(props.filter(p => p.name !== "w:u"));
        return run.children.filter(n => n.name !== "w:rPr").flatMap(n => {
          assert.ok(["w:t", "w:br", "w:tab"].includes(n.name));
          return [...(n.name === "w:br" ? "\n" : n.name === "w:tab" ? "\t" : n.text)].map(text => ({text, underline, properties}));
        });
      })
    })),
    other: body.children.filter(n => n.name !== "w:p")
  };
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(docxMetadata)].sort());
  for (const [name, value] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(value));
  return inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of recorded.cases)
it(`preserves recorded DOCX double underline: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const actual = inspect(bytes), before = inspectXml(sample.baselineXml);
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => [c.text, c.underline])),
      sample.paragraphs.map(p => p.flatMap(run => [...run.text].map(c => [c, run.underline]))));
    const other = (paragraphs: typeof actual.paragraphs) => paragraphs.map(p => ({...p, characters: p.characters.map(({underline: _underline, ...c}) => c)}));
    assert.deepEqual(other(actual.paragraphs), other(before.paragraphs), "all other properties and text remain exact");
    assert.deepEqual(actual.other, before.other);
    if (route === "file" && ["plain", "off"].includes(sample.name)) assert.equal(hash(bytes), sample.baselineFileSHA256);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const)
it(`exposes DOCX double underline through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "mixed-off")!;
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const output = route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    assert.deepEqual(inspect(output).paragraphs.map(p => p.characters.map(c => [c.text, c.underline])),
      sample.paragraphs.map(p => p.flatMap(run => [...run.text].map(c => [c, run.underline]))));
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds double-underline DOCX I/O and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === "mixed-off")!.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let serializedDouble = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:u w:val="double"/>')) {serializedDouble = true; if (mode === "cancel serialization") controller.abort(failure);}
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
  if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.ok(inspect(await readFuseFile(backing, "/input.docx")).paragraphs[0]!.characters.some(c => c.underline === "double"));}
  else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
  assert.equal(serializedDouble, mode !== "input limit"); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const)
it(`keeps double, single and reset runs distinct across UTF-8 stream edges (${route})`, async () => {
  const prefix = "A".repeat(16383), suffix = "界é😀";
  const input = encode("{\\rtf1\\ansi\\uc1{\\uldb " + prefix + "\\u30028?\\u233?\\u-10179?\\u-8704?\\line{\\ul Z}Y{\\ulnone N}Q}P}"), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    const characters = actual.paragraphs.flatMap(p => p.characters);
    assert.equal(characters.map(c => c.text).join(""), prefix + suffix + "\nZYNQP");
    assert.ok(characters.slice(0, -5).every(c => c.underline === "double"));
    assert.deepEqual(characters.slice(-5).map(c => [c.text, c.underline]), [["Z", "single"], ["Y", "double"], ["N", "none"], ["Q", "double"], ["P", "none"]]);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});
