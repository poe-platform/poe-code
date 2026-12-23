import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-right-cases.json" with {type: "json"};
import firstCases from "./rtf-docx-first-cases.json" with {type: "json"};
import leftCases from "./rtf-docx-left-cases.json" with {type: "json"};
import paragraphs from "./rtf-docx-alignment-cases.json" with {type: "json"};
import controls from "./rtf-docx-alignment-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM paragraph and list exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("word/document.xml")), {retainContent: true});
  const values = [...elements(root)].filter(node => node.name === "w:p").map(node => {
    const properties = node.children.find(node => node.name === "w:pPr");
    return {text: [...elements(node)].filter(node => node.name === "w:t" || node.name === "w:br" || node.name === "w:tab").map(node => node.name === "w:br" ? "\n" : node.name === "w:tab" ? "\t" : node.text).join(""),
      firstLine: Number(attr(properties?.children.find(node => node.name === "w:ind") ?? node, "w:firstLine") ?? 0) - Number(attr(properties?.children.find(node => node.name === "w:ind") ?? node, "w:hanging") ?? 0),
      right: Number(attr(properties?.children.find(node => node.name === "w:ind") ?? node, "w:right") ?? 0),
      left: Number(attr(properties?.children.find(node => node.name === "w:ind") ?? node, "w:left") ?? 0),
      alignment: attr(properties?.children.find(node => node.name === "w:jc") ?? node, "w:val") ?? "left"};
  });
  for (const node of elements(root)) if (node.name === "w:ind") {
    assert.ok(attr(node, "w:firstLine") === undefined || attr(node, "w:hanging") === undefined);
    for (const name of ["w:firstLine", "w:hanging"]) if (attr(node, name) !== undefined) assert.ok(Number(attr(node, name)) >= 0);
  }
  return {parts, root, values};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string) {
  assert.deepEqual([...actual.parts.keys()].sort(), ["word/document.xml", ...Object.keys(controls.parts)].sort());
  for (const [name, value] of Object.entries(controls.parts)) assert.equal(hash(actual.parts.get(name)!), value, name);
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    // The recorded Latin-only baseline predates explicit complex-script defaults.
    if (node.name === "w:t" && node.text === node.text.trim()) node = {...node, attributes: node.attributes.filter(a => a.name !== "xml:space")};
    if (node.name === "w:szCs") {assert.equal(attr(node, "w:val"), "24"); return "";}
    if (node.name === "w:rFonts" && attr(node, "w:cs") !== undefined) {
      assert.equal(attr(node, "w:cs"), "Noto Sans");
      node = {...node, attributes: node.attributes.filter(a => a.name !== "w:cs")};
      if (!node.attributes.length) return "";
    }
    const attributes = node.name === "w:ind" ? node.attributes.filter(a => a.name !== "w:right") : node.attributes;
    if (node.name === "w:ind" && !attributes.length) return "";
    const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if ((node.name === "w:pPr" || node.name === "w:rPr") && !content) return "";
    return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "only right indent may change; preserve left/first-line, alignment, numbering limitations, geometry and character properties");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

// Native list metadata and paragraph overrides are covered together in rtf-list-indent.test.ts.
for (const route of ["sync", "file"] as const) for (const sample of cases)
it(`preserves recorded DOCX right indent and pard reset: ${sample.name} (${route})`, async () => {
  const source = leftCases.find(input => input.name === sample.name && input.rtf) ?? paragraphs.find(input => input.name === sample.name)!;
  const input = encode(source.rtf!), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), source.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.values.map(value => value.right), sample.right);
    assert.deepEqual(actual.values.map(value => value.left), leftCases.find(input => input.name === sample.name)!.left);
    assert.deepEqual(actual.values.map(value => value.firstLine), firstCases.find(input => input.name === sample.name)!.firstLine);
    if (!sample.name.startsWith("list-") || sample.name === "list-plain") unchangedProperties(actual, sample.baselineContentSHA256);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const) for (const [name, body, expected] of [
  ["signed twips and explicit zero", String.raw`\ri-37 A\par\ri1 B\par\ri0 C\par\ri721 D\par\pard E`, [-37, 1, 0, 721, 0]],
  ["plain keeps RI, pard resets", String.raw`\ri720 A\plain B\par C\par\pard D`, [720, 720, 0]],
  ["group restoration", String.raw`\ri720 A{\ri-360 B\par}C\par\pard D`, [-360, 720, 0]],
  ["last paragraph control", String.raw`\ri720 A\ri-360 B\ri181\par\pard C`, [181, 0]],
  ["Unicode and blank paragraphs", String.raw`\ri720\par\par <&\u233?\par\pard \u-10179?\u-8704?`, [720, 720, 720, 0]],
  ["independent LI and FI", String.raw`\li720\fi-360\ri540 A\par\li360\fi180\ri720 B\par\li0 C\par\ri0 D\par\pard E`, [540, 720, 720, 0, 0]],
  ["positive negative switching", String.raw`\ri360 A\par\ri-360 B\par\ri180 C\par\ri-180 D\par\ri0 E`, [360, -360, 180, -180, 0]],
  ["whitespace across emphasis", String.raw`\ri360  A {\b B } C\tab D\line E\par\pard F`, [360, 0]]
] as const)
it(`preserves right-indent ${name} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ${body}}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.values.map(value => value.right), expected);
    assert.deepEqual(actual.values.map(value => value.left), name === "independent LI and FI" ? [720, 360, 0, 0, 0] : expected.map(() => 0));
    assert.deepEqual(actual.values.map(value => value.firstLine), name === "independent LI and FI" ? [-360, 180, 180, 180, 0] : expected.map(() => 0));
    // A manual line stays inside the paragraph and keeps its indent.
    if (name === "whitespace across emphasis") {
      assert.deepEqual(actual.values.map(value => value.text), [" A B  C\tD\nE", "F"]);
      assert.deepEqual([...elements(actual.root)].filter(node => node.name === "w:p").map(node => [...elements(node)].filter(node => node.name === "w:br").length), [1, 0]);
      assert.deepEqual([...elements(actual.root)].filter(node => node.name === "w:p").map(node => [...elements(node)].filter(node => node.name === "w:tab").length), [1, 0]);
    }
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const)
it(`exposes right paragraph indents through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "indent-right")!, input = encode(paragraphs.find(sample => sample.name === "indent-right")!.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.values.map(value => value.right), sample.right); unchangedProperties(actual, sample.baselineContentSHA256);
  } finally {await fs.destroy();}
});

for (const sampleName of ["indent-right", "indent-combined"] as const)
for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds right-indented DOCX IO and preserves atomic output on ${mode} (${sampleName})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(paragraphs.find(sample => sample.name === sampleName)!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes(sampleName === "indent-right" ? 'w:right="720"' : 'w:right="540"')) {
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
    assert.deepEqual(actual.values.map(value => value.right), cases.find(sample => sample.name === sampleName)!.right);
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
it(`keeps authored character properties inside right-indented aligned paragraphs (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red0\green0\blue0;\red204\green0\blue0;}\qc\li731\fi-181\ri-37\fs23\cf1 A{\f1\b\i\fs37\cf2 B{\cf0 C}}D\par\pard\plain\f0\fs22 E}`);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.values, [{text: "ABCD", alignment: "center", left: 731, firstLine: -181, right: -37}, {text: "E", alignment: "left", left: 0, firstLine: 0, right: 0}]);
    const characters = [...elements(actual.root)].filter(node => node.name === "w:r").flatMap(run => {
      const properties = run.children.find(node => node.name === "w:rPr");
      const value = (name: string, key = "w:val") => {const node = properties?.children.find(node => node.name === name); return node ? attr(node, key) : undefined;};
      const text = run.children.filter(node => node.name === "w:t").map(node => node.text).join("");
      return [...text].map(character => [character, value("w:rFonts", "w:ascii") ?? "Calibri", Number(value("w:sz") ?? 22) / 2, value("w:color") ?? "auto", properties?.children.some(node => node.name === "w:b") ?? false, properties?.children.some(node => node.name === "w:i") ?? false]);
    });
    assert.deepEqual(characters, [["A", "Calibri", 11.5, "000000", false, false], ["B", "Arial", 18.5, "cc0000", true, true], ["C", "Arial", 18.5, "auto", true, true], ["D", "Calibri", 11.5, "000000", false, false], ["E", "Calibri", 11, "auto", false, false]]);
  } finally {await fs.destroy();}
});
