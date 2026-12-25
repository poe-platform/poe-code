import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata, docxTabMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-line-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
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
  const nodes = [...elements(parseXml(xml))];
  const paragraphs = nodes.filter(n => n.name === "w:p").map(p => {
    const characters = [...elements(p)].filter(n => n.name === "w:r").flatMap(run => {
      const properties = latinProperties(run.children.find(n => n.name === "w:rPr")?.children ?? []);
      return run.children.filter(n => n.name !== "w:rPr").flatMap(n => {
        assert.ok(["w:t", "w:br", "w:tab"].includes(n.name));
        return [...(n.name === "w:br" ? "\n" : n.name === "w:tab" ? "\t" : n.text)].map(text => ({text, properties}));
      });
    });
    return {text: characters.map(c => c.text).join(""), characters, properties: p.children.filter(n => n.name !== "w:r")};
  });
  const breakStyles = nodes.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr")?.children ?? [], get = (name: string) => props.find(n => n.name === name);
    const style = {family: attr(get("w:rFonts"), "w:ascii") ?? "Calibri", size: Number(attr(get("w:sz"), "w:val") ?? 22) / 2,
      bold: !!get("w:b") && attr(get("w:b"), "w:val") !== "0", italic: !!get("w:i") && attr(get("w:i"), "w:val") !== "0",
      underline: attr(get("w:u"), "w:val") ?? "none", strike: !!get("w:strike") && attr(get("w:strike"), "w:val") !== "0",
      autoKerning: attr(get("w:kern"), "w:val") !== "0", color: (attr(get("w:color"), "w:val") ?? "auto").toLowerCase()};
    return run.children.filter(n => n.name === "w:br").map(() => style);
  });
  return {paragraphs, breakStyles, breaks: nodes.filter(n => n.name === "w:br").length, tabs: nodes.filter(n => n.name === "w:tab").length,
    literalLineFeeds: nodes.filter(n => n.name === "w:t").some(n => n.text.includes("\n")), sections: nodes.filter(n => n.name === "w:sectPr")};
}
function inspect(bytes: Uint8Array, hasTabs = false) {
  const parts = readZipArchiveEntries(bytes), metadata = hasTabs ? docxTabMetadata : docxMetadata;
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(metadata)].sort());
  for (const [name, value] of Object.entries(metadata)) assert.deepEqual(parts.get(name), encode(value));
  return inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of cases.filter(c => c.format === "docx"))
it(`preserves recorded RTF DOCX manual-line scope: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const tabTarget = ["tab-single", "tab-repeat", "tab-leading", "tab-trailing", "tab-line-mixed", "line-line-tab-edges"].includes(sample.name);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const story = sample.name === "line-story-line-exclusion";
    // Default stories now have their own DOCX parts; this control owns body lines.
    const actual = story ? inspectXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml"))) : inspect(bytes, tabTarget);
    const before = inspectXml(route === "file" ? sample.baselineFileXml : sample.baselineXml);
    if (sample.name === "line-table-line-exclusion") {
      assert.deepEqual(actual.paragraphs.map(p => p.text), sample.paragraphs, "cell lines keep their paragraph and following body text");
      assert.deepEqual(actual.paragraphs.slice(1), before.paragraphs.slice(1), "body paragraphs remain unchanged");
      assert.equal(actual.breaks, 2);
      assert.equal(actual.literalLineFeeds, false);
    } else if (["line-empty-real-paragraph-control", "line-story-line-exclusion"].includes(sample.name)) {
      if (story) assert.deepEqual(actual.paragraphs, before.paragraphs);
      else assert.equal(hash(bytes), route === "file" ? sample.baselineFileSHA256 : sample.baselineSHA256, "empty real paragraph controls retain baseline bytes");
    } else {
      if (sample.name === "line-line-tab-edges") {
        assert.deepEqual(sample.paragraphs, ["\t\n\tBEFORE\t\nAFTER.\n\t", "SECOND."]);
        assert.deepEqual(actual.paragraphs.map(p => p.text), sample.paragraphs, "preserve qualified edge TAB and inline LF ownership");
      } else assert.deepEqual(actual.paragraphs.map(p => p.text), sample.paragraphs);
      assert.equal(actual.breaks, sample.breakElements);
      assert.equal(actual.literalLineFeeds, false);
      assert.deepEqual(actual.breakStyles, sample.referenceBreakStyles);
    }
    assert.equal(actual.tabs, tabTarget ? sample.paragraphs.join("").split("\t").length - 1 : before.tabs);
    const componentWhitespace = sample.name === "line-whitespace-line" || sample.name === "line-line-tab-edges";
    const baselineCharacters = actual.paragraphs.map(p => p.characters);
    if (sample.name === "tab-leading") {
      assert.deepEqual(baselineCharacters[0]![0], {text: "\t", properties: []}, "qualified default Calibri11 TAB, enabled kerning and no emphasis");
      baselineCharacters[0] = baselineCharacters[0]!.slice(1);
    } else if (sample.name === "tab-trailing") {
      assert.deepEqual(baselineCharacters[0]!.at(-1), {text: "\t", properties: []}, "qualified default Calibri11 TAB, enabled kerning and no emphasis");
      baselineCharacters[0] = baselineCharacters[0]!.slice(0, -1);
    } else if (sample.name === "line-line-tab-edges") {
      assert.deepEqual([baselineCharacters[0]![0], baselineCharacters[0]!.at(-1)], [{text: "\t", properties: []}, {text: "\t", properties: []}], "qualified edge TAB properties remain exact alongside the named whitespace component");
    }
    assert.deepEqual(baselineCharacters.flatMap(characters => characters.filter(c => componentWhitespace ? c.text.trim() : c.text !== "\n")),
      before.paragraphs.flatMap(p => p.characters.filter(c => componentWhitespace ? c.text.trim() : c.text !== "\n")));
    if (!story) assert.deepEqual(actual.sections, before.sections);
    if (!story && sample.breakElements === 0 && !tabTarget) assert.equal(hash(bytes), route === "file" ? sample.baselineFileSHA256 : sample.baselineSHA256);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) for (const name of ["plain", "line-middle", "line-leading"])
it(`exposes scoped DOCX manual lines through ${route}: ${name}`, async () => {
  const sample = cases.find(c => c.name === name && c.format === "docx")!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    assert.deepEqual(inspect(bytes).paragraphs.map(p => p.text), sample.paragraphs);
    assert.equal(inspect(bytes).breaks, sample.breakElements);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async"] as const) for (const sample of cases.filter(c => c.format === "odt"))
it(`preserves existing ODT line/tab output: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt");
    assert.equal(hash(bytes), route === "file" ? sample.baselineFileSHA256 : sample.baselineSHA256);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds manual-line DOCX I/O and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(c => c.name === "line-repeat" && c.format === "docx")!, input = encode(sample.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedBreak = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:br/>')) {
      serializedBreak = true;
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
    assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")).paragraphs.map(p => p.text), sample.paragraphs);
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serializedBreak, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});


for (const route of ["file", "sync"] as const) it(`preserves manual lines and UTF-8 across retained buffer boundaries (${route})`, async () => {
  const prefix = "A".repeat(16383), suffix = "界é😀", expected = prefix + suffix + "\n\n" + "B\n".repeat(2000);
  const input = encode("{\\rtf1\\ansi\\uc1 " + prefix + "\\u30028?\\u233?\\u-10179?\\u-8704?{\\b\\ul\\strike\\kerning0\\line\\line}" + "B\\line ".repeat(2000) + "}"), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.paragraphs.map(p => p.text), [expected]);
    assert.equal(actual.breaks, 2002);
    assert.ok(actual.breakStyles.slice(0, 2).every(s => s.bold && s.underline === "single" && s.strike && !s.autoKerning));
    assert.ok(actual.breakStyles.slice(2).every(s => !s.bold && s.underline === "none" && !s.strike && s.autoKerning));
    assert.equal(actual.literalLineFeeds, false);
  } finally {await fs.destroy();}
});

// Exact host bytes, including current Markdown heading style definitions. Plain-text LF
// remains a block boundary and must never acquire RTF manual-line semantics.
const plainInputs = ["\nBEFORE\n\nAFTER\n", "BEFORE\t\nAFTER\t\n", "# Heading\n\n**bold**  \nsoft\n\nnext", "\n" + "界é😀\n".repeat(4000)];
const plainHashes = [
  [
    "txt",
    "fbf5abee781173316a7565b82c87d77d0929096dba951e1d8a35f28db374b34c",
    "c553005fdbc718b3c8091fc626254f8238b1dbd57a89d0cc75e201d8dad2898b"
  ],
  [
    "txt",
    "23e07b05a67370d9ec47a7a9013f6f8116d945018330e910de9bff5dbb80f413",
    "52eca72ed8b55b527f1a1942476200f251766a72df1c8f8d80a2d8d7c536002a"
  ],
  [
    "txt",
    "a38a75fa4ed52c3822bcc2d2dcf567fdc9a96b241d91605e6b5dc66eb804ae5b",
    "ed1be264e1cce1d2e0422b943e29a9e72fda4cc95d12583d052c2972426caed1"
  ],
  [
    "txt",
    "64d78b5bc9dac1fd7f26129dcc68107f2ab912ee5b83d537e58f9177d961b860",
    "7ff3618d522897ba1f369582f01268e15c157a975494fda8a86f015ffc6071f1"
  ],
  [
    "md",
    "fbf5abee781173316a7565b82c87d77d0929096dba951e1d8a35f28db374b34c",
    "c553005fdbc718b3c8091fc626254f8238b1dbd57a89d0cc75e201d8dad2898b"
  ],
  [
    "md",
    "23e07b05a67370d9ec47a7a9013f6f8116d945018330e910de9bff5dbb80f413",
    "52eca72ed8b55b527f1a1942476200f251766a72df1c8f8d80a2d8d7c536002a"
  ],
  [
    "md",
    "4e342db8aa0f6a349c809ec0edcfe4f90bbcf2afbb01577f97ab248caabc3112",
    "2a17a9cdba1d28a70320dad7a1f68933262e89ba04503563e2166734f0478d09"
  ],
  [
    "md",
    "64d78b5bc9dac1fd7f26129dcc68107f2ab912ee5b83d537e58f9177d961b860",
    "7ff3618d522897ba1f369582f01268e15c157a975494fda8a86f015ffc6071f1"
  ]
];
for (const [i, [extension, buffered, retained]] of plainHashes.entries()) for (const route of ["sync", "file"] as const)
it(`preserves ${extension} DOCX host bytes (${i}, ${route})`, async () => {
  const input = encode(plainInputs[i % plainInputs.length]!), path = "/input." + extension, files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--convert-to", "docx", path];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.equal(hash(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), route === "sync" ? buffered : retained);
  } finally {await fs.destroy();}
});
