import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata, docxTabMetadata} from "./docx-parts.js";
import recorded from "./fixtures/rtf-docx-double-strike.json" with {type: "json"};
import parserCases from "./fixtures/rtf-strike-mode-state.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2 DOCX modes.
// Direct RTF and saved DOCX reference rereads agree at 72/144/288 DPI.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function inspectXml(xml: string) {
  const body = parseXml(xml).children.find(n => n.name === "w:body")!;
  return {
    paragraphs: body.children.filter(n => n.name === "w:p").map(p => ({
      properties: p.children.filter(n => n.name !== "w:r"),
      characters: p.children.filter(n => n.name === "w:r").flatMap(run => {
        const props = run.children.find(n => n.name === "w:rPr")?.children ?? [];
        const enabled = (name: string) => props.some(p => p.name === name && !["0", "false", "off"].includes(attr(p, "w:val") ?? ""));
        assert.ok(!(enabled("w:strike") && enabled("w:dstrike")), "one effective strike mode per run");
        const strike = enabled("w:dstrike") ? "double" : enabled("w:strike") ? "single" : "none";
        const properties = props.filter(p => p.name !== "w:strike" && p.name !== "w:dstrike");
        return run.children.filter(n => n.name !== "w:rPr").flatMap(n => {
          assert.ok(["w:t", "w:br", "w:tab"].includes(n.name));
          return [...(n.name === "w:br" ? "\n" : n.name === "w:tab" ? "\t" : n.text)].map(text => ({text, kind: n.name.slice(2), strike, properties}));
        });
      })
    })),
    other: body.children.filter(n => n.name !== "w:p")
  };
}
function inspect(bytes: Uint8Array, hasTabs = false) {
  const parts = readZipArchiveEntries(bytes), metadata = hasTabs ? docxTabMetadata : docxMetadata;
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(metadata)].sort());
  for (const [name, value] of Object.entries(metadata)) assert.deepEqual(parts.get(name), encode(value));
  return inspectXml(new TextDecoder().decode(parts.get("word/document.xml")));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["file", "sync"] as const) for (const sample of recorded.records)
it(`preserves recorded DOCX double-strike tokens: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const tabs = sample.name === "docx-double-unicode-spaces-on" || sample.name === "docx-double-unicode-spaces-off";
    const baseline = sample[route === "sync" ? "sync" : "command"], actual = inspect(bytes, tabs), before = inspectXml(baseline.xml);
    const reference = sample.reference.map(p => p.flatMap(run => run.tokens.flatMap(token => [...token.text].map(text => [text, token.kind, token.strike]))));
    const modes = actual.paragraphs.map(p => p.characters.map(c => [c.text, c.kind, c.strike]));
    if (tabs) {
      const mode = sample.name.endsWith("-on") ? "double" : "none";
      assert.deepEqual(reference, [
        [["BEFORE ", "none"], ["A\u2006 \u2006 é😀\u00a0B", mode]].flatMap(([text, strike]) => [...text!].map(c => [c, "t", strike])).concat([["\t", "tab", mode]], [..."C"].map(c => [c, "t", mode]), [..." AFTER."].map(c => [c, "t", "none"])),
        [..."SECOND."].map(c => [c, "t", "none"])
      ]);
      // The exact Unicode cases now retain semantic TAB; the recorded
      // U+2006 versus authored two-space difference remains a named residual.
      assert.deepEqual(modes, [
        [["BEFORE ", "none"], ["A  é😀\u00a0B", mode]].flatMap(([text, strike]) => [...text!].map(c => [c, "t", strike])).concat([["\t", "tab", mode]], [..."C"].map(c => [c, "t", mode]), [..." AFTER."].map(c => [c, "t", "none"])),
        [..."SECOND."].map(c => [c, "t", "none"])
      ]);
    } else assert.deepEqual(modes, reference);
    assert.deepEqual(actual.paragraphs.map(p => ({...p, characters: p.characters.map(({strike: _strike, ...c}) => c)})),
      before.paragraphs.map(p => ({...p, characters: p.characters.map(({strike: _strike, ...c}) => tabs && c.text === "\t" ? {...c, kind: "tab"} : c)})), "all non-strike properties and text remain exact; only the two qualified TAB token kinds change");
    assert.deepEqual(actual.other, before.other);
    if (!tabs && reference.every(p => p.every(c => c[2] !== "double"))) assert.equal(hash(bytes), baseline.sha256);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const) for (const sample of parserCases)
it(`exports qualified RTF strike state to DOCX: ${sample.name} (${route})`, async () => {
  const input = encode(sample.input), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const bytes = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    const baseline = recorded.parserBaselines.find(c => c.name === sample.name)![route === "sync" ? "sync" : "command"];
    const story = sample.name.includes("-header-") || sample.name.includes("-footer-");
    // Default stories now survive DOCX export; their own regressions cover those parts.
    const actual = story ? inspectXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml"))) : inspect(bytes);
    const before = inspectXml(baseline.xml);
    const tableFlow = sample.name === "single-table-flow" || sample.name === "double-table-flow";
    let expected = sample.states.body.flatMap(([text, mode]) => [...text!].map(c => [c, mode]));
    if (tableFlow) {
      const mode = sample.name === "single-table-flow" ? "single" : "double";
      assert.deepEqual(sample.states.body, [["CELLONE", mode === "single" ? "double" : "single"], ["CELLTWO", mode], ["AFTER", mode], ["CLEAR.", "none"], ["SECOND.", "none"]]);
      expected = [["AFTER", mode], ["CLEAR.SECOND.", "none"]].flatMap(([text, strike]) => [...text!].map(c => [c, strike]));
      if (route === "file") {
        assert.deepEqual(before.paragraphs[0]!.characters.map(c => [c.text, c.strike]), [..."CELLONE\tCELLTWO"].map(c => [c, "none"]));
        before.paragraphs.shift();
      }
      const table = actual.other.find(node => node.name === "w:tbl")!;
      const cells = table.children.find(node => node.name === "w:tr")!.children.filter(node => node.name === "w:tc");
      assert.deepEqual(cells.map(cell => cell.children.find(node => node.name === "w:p")!.children.find(node => node.name === "w:r")!.children.map(node => node.text).join("")), ["CELLONE", "CELLTWO"]);
      assert.deepEqual(actual.other.filter(node => node.name !== "w:tbl"), before.other.filter(node => node.name !== "w:tbl"));
    }
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.map(c => [c.text, c.strike])), expected);
    assert.deepEqual(actual.paragraphs.map(p => ({...p, characters: p.characters.map(({strike: _strike, ...c}) => c)})),
      before.paragraphs.map(p => ({...p, characters: p.characters.map(({strike: _strike, ...c}) => c)})));
    if (!story && !tableFlow) assert.deepEqual(actual.other, before.other, "section XML is unchanged");
    if (!story && !tableFlow && expected.every(c => c[1] !== "double")) assert.equal(hash(bytes), baseline.sha256);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const) for (const mode of ["on", "off", "mixed-off"])
it(`exposes DOCX double strike through ${route}: ${mode}`, async () => {
  const sample = recorded.records.find(c => c.name === "rtf-complex-decoration-docx-double-strike-" + mode)!;
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const output = route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    assert.deepEqual(inspect(output).paragraphs.flatMap(p => p.characters.map(c => [c.text, c.strike])),
      sample.reference.flatMap(p => p.flatMap(run => run.tokens.flatMap(token => [...token.text].map(c => [c, token.strike])))));
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds double-strike DOCX I/O and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = recorded.records.find(c => c.name === "rtf-complex-decoration-docx-double-strike-mixed-off")!;
  const input = encode(sample.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let serializedDouble = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    if (new TextDecoder().decode(bytes).includes("<w:dstrike/>")) {serializedDouble = true; if (mode === "cancel serialization") controller.abort(failure);}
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
  if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.ok(inspect(await readFuseFile(backing, "/input.docx")).paragraphs[0]!.characters.some(c => c.strike === "double"));}
  else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
  assert.equal(serializedDouble, mode !== "input limit"); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const route of ["file", "sync"] as const)
it(`retains double-strike UTF-8 and manual breaks at bounded stream edges (${route})`, async () => {
  const prefix = "A".repeat(16383), suffix = "界é😀";
  const input = encode("{\\rtf1\\ansi\\uc1{\\striked1 " + prefix + "\\u30028?\\u233?\\u-10179?\\u-8704?\\line}{\\strike Z}\\line{\\striked1 Y}}"), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    const characters = actual.paragraphs.flatMap(p => p.characters);
    assert.equal(characters.map(c => c.text).join(""), prefix + suffix + "\nZ\nY");
    assert.ok(characters.slice(0, -3).every(c => c.strike === "double"));
    assert.deepEqual(characters.slice(-3).map(c => [c.text, c.strike]), [["Z", "single"], ["\n", "none"], ["Y", "double"]]);
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.filter(c => c.kind === "br").map(c => c.strike)), ["double", "none"]);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});
