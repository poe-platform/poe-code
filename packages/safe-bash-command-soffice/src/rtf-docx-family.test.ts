import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-family-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdispatchvalue.cxx F/FS/CF; PLAIN and group restoration.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content));
  const xml = parts.get("word/document.xml")!;
  const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
  const sizes: (string | number)[][] = [], colors: string[][] = [];
  const characters = nodes.filter(node => node.localName === "r").flatMap(run => {
    const props = run.children.find(node => node.localName === "rPr");
    assert.ok(props?.children.every(node => ["rFonts", "b", "i", "bCs", "iCs", "sz", "szCs", "color"].includes(node.localName)) ?? true, "other run properties stay unchanged");
    for (const node of props?.children.filter(n => ["bCs", "iCs", "szCs"].includes(n.localName)) ?? []) {
      assert.equal(node.attributes.find(a => a.localName === "val")?.value, node.localName === "szCs" ? "24" : "0");
    }
    const fonts = props?.children.find(node => node.localName === "rFonts");
    assert.equal(fonts?.attributes.find(a => a.localName === "cs")?.value, "Noto Sans");
    const family = fonts?.attributes.find(a => a.localName === "ascii")?.value ?? "Calibri";
    assert.equal(fonts?.attributes.find(a => a.localName === "hAnsi")?.value ?? "Calibri", family);
    const size = Number(props?.children.find(node => node.localName === "sz")?.attributes.find(a => a.localName === "val")?.value ?? 22) / 2;
    const color = props?.children.find(node => node.localName === "color")?.attributes.find(a => a.localName === "val")?.value ?? "auto";
    return run.children.filter(node => node.localName === "t").flatMap(node => [...node.text].map(char => {sizes.push([char, size]); colors.push([char, color]); return [char, family];}));
  });
  return {xml, characters, sizes, colors, paragraphs: nodes.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join(""))};
}

// One recorded character-property matrix per writer.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`retains recorded RTF DOCX family, size and color ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file export");
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, ["BEFORE SAMPLE AFTER.", "SECOND."]);
  assert.deepEqual(actual.characters, sample.runs.flatMap(run => [...run.text].map(char => [char, run.family])));
  assert.deepEqual(actual.sizes, sample.runs.flatMap(run => [...run.text].map(char => [char, run.size])));
  assert.deepEqual(actual.colors, sample.runs.flatMap(run => [...run.text].map(char => [char, run.color])));
  if (sample.name === "plain")
    assert.equal(createHash("sha256").update(actual.xml).digest("hex"), "f4391a61da88c0a2393f1f3068786a7fe3238f46b4f8eb96bbbb57adbca2fb1c");
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const [property, name] of [["family", "family-mixed"], ["size", "size-mixed"], ["color", "color-mixed"], ["explicit black", "color-explicit-black"]] as const)
for (const route of ["command", "async"] as const) it(`exposes scoped RTF DOCX ${property} through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === name)!, input = encode(sample.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.characters, sample.runs.flatMap(run => [...run.text].map(char => [char, run.family])));
  assert.deepEqual(actual.sizes, sample.runs.flatMap(run => [...run.text].map(char => [char, run.size])));
  assert.deepEqual(actual.colors, sample.runs.flatMap(run => [...run.text].map(char => [char, run.color])));
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["file", "sync"] as const) it(`preserves authored names, aliases, default selection and nested resets (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff1{\fonttbl{\f0 Calibri;}{\f1 Arial;}{\f2 Courier New;}{\f3 Liberation Mono;}{\f4 ACME & "Sans" <One>;}}\plain A{\f2 B{\f3 C}\plain D}E\f4 F\f0 G\par\plain H\par}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, ["ABCDEFG", "H"]);
  assert.deepEqual(actual.characters, [["A", "Arial"], ["B", "Courier New"], ["C", "Liberation Mono"], ["D", "Arial"], ["E", "Arial"], ["F", 'ACME & "Sans" <One>'], ["G", "Calibri"], ["H", "Arial"]]);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const property of ["family", "size", "color"] as const) for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds ${property} DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === `${property}-mixed`)!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes(property === "family" ? '<w:rFonts w:ascii="Arial"' : property === "size" ? '<w:sz w:val="36"' : '<w:color w:val="cc0000"')) {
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
    const selected = property === "family" ? actual.characters.filter(([, family]) => family === "Arial") : property === "size" ? actual.sizes.filter(([, size]) => size === 18) : actual.colors.filter(([, color]) => color === "cc0000");
    assert.equal(selected.map(([char]) => char).join(""), "SAMPLE");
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

it("keeps retained font names isolated across inputs sharing font indexes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one.rtf", encode(String.raw`{\rtf1{\fonttbl{\f0 Arial;}}\f0 ONE}`));
  await writeFuseFile(fs, "/two.rtf", encode(String.raw`{\rtf1{\fonttbl{\f0 Courier New;}}\f0 TWO}`));
  assert.equal((await runSofficeFileCli(["--convert-to", "docx", "/one.rtf", "/two.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
  for (const [name, text, family] of [["one", "ONE", "Arial"], ["two", "TWO", "Courier New"]])
    assert.deepEqual(inspect(await readFuseFile(fs, `/${name}.docx`)).characters, [...text!].map(char => [char, family]));
});

for (const route of ["file", "sync"] as const) it(`preserves RGB colors and half-point sizes with nested family/emphasis and resets (${route})`, async () => {
  const prefix = "x".repeat(4095);
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red1\green2\blue3;\red254\green128\blue7;}\cf1\fs23 ${prefix}A{\f1\b\i\cf2\fs37 \u233?{\cf0\fs18 C}\fs22 D\plain E}F\par\plain\fs22 SECOND.\par}`);
  const original = input.slice(), args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.paragraphs, [prefix + "AéCDEF", "SECOND."]);
  assert.deepEqual(actual.sizes, [...prefix + "A"].map(char => [char, 11.5]).concat([["é", 18.5], ["C", 9], ["D", 11], ["E", 12], ["F", 11.5]], [..."SECOND."].map(char => [char, 11])));
  assert.deepEqual(actual.colors, [...prefix + "A"].map(char => [char, "010203"]).concat([["é", "fe8007"], ["C", "auto"], ["D", "fe8007"], ["E", "auto"], ["F", "010203"]], [..."SECOND."].map(char => [char, "auto"])));
  assert.equal(actual.characters.filter(([, family]) => family === "Arial").map(([char]) => char).join(""), "éCD");
  const runs = [...elements(parseXml(new TextDecoder().decode(actual.xml)))].filter(node => node.localName === "r");
  for (const property of ["b", "i"])
    assert.equal(runs.filter(run => run.children.some(node => node.localName === "rPr" && node.children.some(p => p.localName === property))).flatMap(run => run.children.filter(node => node.localName === "t").map(node => node.text)).join(""), "éCD");
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["file", "sync"] as const) for (const nested of [false, true])
it(`preserves explicit black through ${nested ? "nested automatic and plain resets" : "an otherwise default run"} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}{\colortbl;\red0\green0\blue0;}\f0\fs22 `
    + (nested ? String.raw`A{\cf1\b\i\fs27 B{\cf0 C}{\plain D}E}F` : String.raw`\cf1 A`) + "}");
  const original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.colors, nested ? [["A", "auto"], ["B", "000000"], ["C", "auto"], ["D", "auto"], ["E", "000000"], ["F", "auto"]] : [["A", "000000"]]);
    assert.deepEqual(actual.sizes, nested ? [["A", 11], ["B", 13.5], ["C", 13.5], ["D", 12], ["E", 13.5], ["F", 11]] : [["A", 11]]);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally { await fs.destroy(); }
});
