import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-docx-tabs.json" with {type: "json"};

// Recorded Matbee converter 2.7.2 WASM: full reference tokens, styles and settings.
// The tab-only styled run has a qualified direct-versus-saved layout difference.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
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
  const body = parseXml(xml).children.find(n => n.name === "w:body")!;
  return {
    paragraphs: body.children.filter(n => n.name === "w:p").map(p => ({
      properties: p.children.filter(n => n.name !== "w:r"),
      characters: p.children.filter(n => n.name === "w:r").flatMap(run => {
        const runProperties = properties(run.children.find(n => n.name === "w:rPr")?.children ?? []);
        return run.children.filter(n => n.name !== "w:rPr").flatMap(n => {
          assert.ok(["w:t", "w:br", "w:tab"].includes(n.name));
          return [...(n.name === "w:br" ? "\n" : n.name === "w:tab" ? "\t" : n.text)].map(text => ({text, kind: n.name.slice(2), properties: runProperties}));
        });
      })
    })),
    other: body.children.filter(n => n.name !== "w:p")
  };
}
function tabStyle(properties: XmlElement[]) {
  const property = (name: string) => properties.find(n => n.name === "w:" + name);
  const enabled = (name: string) => !!property(name) && !["0", "false", "off"].includes(attr(property(name), "w:val") ?? "");
  const color = attr(property("color"), "w:val") ?? "auto";
  return {font: attr(property("rFonts"), "w:ascii") ?? "Calibri", size: Number(attr(property("sz"), "w:val") ?? 22) / 2,
    color: color === "auto" ? color : color.toUpperCase(), kerning: attr(property("kern"), "w:val") !== "0",
    bold: enabled("b"), italic: enabled("i"), underline: attr(property("u"), "w:val") ?? "none",
    strike: enabled("dstrike") ? "double" : enabled("strike") ? "single" : "none"};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of recorded.records)
it(`preserves recorded editable RTF tabs: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const parts = readZipArchiveEntries(bytes), baseline = sample[route], before = inspectXml(baseline.xml), actual = inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
    if (sample.name === "docx-tab-story-exclusion") {
      assert.deepEqual(actual.paragraphs, before.paragraphs, "story tabs leave body paragraphs unchanged");
      assert.equal(parts.has("word/settings.xml"), false, "story-only tabs do not add body tab settings");
      return;
    }
    if (sample.name === "docx-tab-table-exclusion") {
      assert.deepEqual(actual.paragraphs, inspectXml(sample.sync.xml).paragraphs, "cell tabs leave body paragraphs unchanged");
      assert.equal(parts.has("word/settings.xml"), false, "cell-only tabs do not add body tab settings");
      const table = actual.other.find(node => node.name === "w:tbl")!;
      const cells = table.children.find(node => node.name === "w:tr")!.children.filter(node => node.name === "w:tc");
      const runs = cells.map(cell => cell.children.find(node => node.name === "w:p")!.children.find(node => node.name === "w:r")!);
      assert.deepEqual(runs.map(run => run.children.map(node => node.name === "w:tab" ? "\t" : node.text).join("")), ["A\tB", "C"]);
      return;
    }
    const expected = sample.reference.paragraphs.map(p => p.characters.map(c => c.text).join(""));
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), expected);
    const tabs = actual.paragraphs.flatMap(p => p.characters.filter(c => c.kind === "tab"));
    assert.equal(tabs.length, sample.referenceTabStyles.length);
    assert.ok(actual.paragraphs.every(p => p.characters.every(c => c.text !== "\t" || c.kind === "tab")), "no literal TAB remains inside w:t");
    assert.deepEqual(tabs.map(c => tabStyle(c.properties)), sample.referenceTabStyles);
    if (sample.name === "docx-tab-tab-whitespace-component") {
      const characters = before.paragraphs[0]!.characters;
      characters.unshift({...characters[0]!, text: " "});
      characters.push({...characters.at(-1)!, text: " "});
    }
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.filter(c => c.text !== "\t")), before.paragraphs.flatMap(p => p.characters.filter(c => c.text !== "\t")), "all non-tab characters and properties remain exact");
    if (sample.name === "docx-tab-authored-stop-control") before.paragraphs[0]!.properties.push(parseXml('<w:root xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr></w:root>').children[0]!);
    assert.deepEqual(actual.paragraphs.filter(p => p.characters.some(c => c.text !== "\t")).map(p => p.properties), before.paragraphs.filter(p => p.characters.some(c => c.text !== "\t")).map(p => p.properties));
    assert.deepEqual(actual.other, before.other, "sections and other body structures remain exact");
    if (!tabs.length) {
      for (const [name, value] of parts) if (name !== "word/document.xml") assert.equal(hash(value), baseline.parts[name as keyof typeof baseline.parts]);
    } else {
      assert.deepEqual([...parts.keys()].sort(), [...Object.keys(baseline.parts), "word/settings.xml", "word/_rels/document.xml.rels"].sort());
      assert.equal(hash(parts.get("_rels/.rels")!), baseline.parts["_rels/.rels"]);
      const settings = parseXml(new TextDecoder().decode(parts.get("word/settings.xml")));
      assert.equal(attr(settings.children.find(n => n.name === "w:defaultTabStop"), "w:val"), "720");
      assert.equal(settings.children.length, 1, "no unrelated settings or layout compensation");
      const types = parseXml(new TextDecoder().decode(parts.get("[Content_Types].xml")));
      assert.equal(attr(types.children.find(n => attr(n, "PartName") === "/word/settings.xml"), "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml");
      const rels = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
      assert.equal(rels.children.length, 1);
      assert.equal(attr(rels.children[0], "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings");
      assert.equal(attr(rels.children[0], "Target"), "settings.xml");
    }
    if (sample.name === "docx-tab-nondefault1080-control") assert.equal(sample.referenceDefaultTabStopTwips, "1080", "native tabs/default720 are only a component fix; custom default1080 is still unsupported");
    else assert.equal(sample.referenceDefaultTabStopTwips, "720");
    if (sample.name === "docx-tab-authored-stop-control") {
      assert.ok(JSON.stringify(sample.reference.paragraphs).includes("1440"), "retain the raw authored reference stop");
      assert.ok(actual.paragraphs.some(p => JSON.stringify(p.properties).includes("1440")), "authored left paragraph stops remain editable");
    }
  } finally {await fs.destroy();}
});

it("retains the tab-only styled-run direct/saved oracle limitation", () => {
  const sample = recorded.records.find(c => c.name === "docx-tab-tab-style-only")!;
  assert.equal(sample.directSavedPixelsEqual, false);
  assert.deepEqual(recorded.oracleLimitation.directBaselineY, [89.3499755859375, 103.95001220703125]);
  assert.deepEqual(recorded.oracleLimitation.savedBaselineY, [82.70001220703125, 96.1500244140625]);
  assert.equal(recorded.records.filter(c => c.directSavedPixelsEqual).length, 30);
});

for (const route of ["command", "async"] as const) for (const name of ["rtf-breaks-tabs-docx-tab-repeat", "rtf-breaks-tabs-docx-tab-leading", "docx-tab-tab-style-only"])
it(`exposes semantic RTF tabs through ${route}: ${name}`, async () => {
  const sample = recorded.records.find(c => c.name === name)!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    const actual = inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.filter(c => c.kind === "tab").map(c => tabStyle(c.properties))), sample.referenceTabStyles);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel scan", "cancel serialization", "publish"] as const)
it(`bounds DOCX tab scanning/serialization and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = recorded.records.find(c => c.name === "rtf-breaks-tabs-docx-tab-repeat")!, input = encode(sample.rtf.replace("BEFORE", "X".repeat(8192) + "BEFORE")), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let documentStarted = false, scanChunks = 0, serialized = false;
  const stream = RetainedRtfText.prototype.streamBlock, write = PagedStorage.prototype.write;
  t.mock.method(RetainedRtfText.prototype, "streamBlock", async function*(this: RetainedRtfText, ...args: Parameters<RetainedRtfText["streamBlock"]>) {
    for await (const bytes of stream.apply(this, args)) {
      assert.ok(bytes.length <= 4096);
      if (!documentStarted) {scanChunks++; if (mode === "cancel scan" && scanChunks === 2) controller.abort(failure);}
      yield bytes;
    }
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    const text = new TextDecoder().decode(bytes);
    if (text.includes("<w:document")) documentStarted = true;
    if (text.includes("<w:tab/>")) {serialized = true; if (mode === "cancel serialization") controller.abort(failure);}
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
  if (mode === "success") assert.equal((await operation).exitCode, 0);
  else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
  assert.equal(scanChunks, mode === "input limit" ? 0 : mode === "cancel scan" ? 2 : 3);
  assert.equal(serialized, mode !== "input limit" && mode !== "cancel scan");
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const)
it(`preserves TAB/LF and UTF-8 at retained stream boundaries (${route})`, async () => {
  const prefix = "A".repeat(16383), input = encode("{\\rtf1\\ansi\\uc1\\tab " + prefix + "\\u30028?\\u233?\\u-10179?\\u-8704?\\tab\\line " + "\\tab B".repeat(256) + "\\tab}"), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), actual = inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), ["\t" + prefix + "界é😀\t\n" + "\tB".repeat(256) + "\t"]);
    assert.equal(actual.paragraphs.flatMap(p => p.characters.filter(c => c.kind === "tab")).length, 259);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});
