import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-alignment-cases.json" with {type: "json"};
import controls from "./rtf-docx-alignment-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("word/document.xml")), {retainContent: true});
  const paragraphs = [...elements(root)].filter(node => node.name === "w:p").map(node => ({
    text: [...elements(node)].filter(node => node.name === "w:t").map(node => node.text).join(""),
    alignment: attr(node.children.find(node => node.name === "w:pPr")?.children.find(node => node.name === "w:jc") ?? node, "w:val") ?? "left"
  }));
  return {parts, root, paragraphs};
}
function unchangedProperties(actual: ReturnType<typeof inspect>) {
  assert.deepEqual([...actual.parts.keys()].sort(), ["word/document.xml", ...Object.keys(controls.parts)].sort());
  for (const [name, digest] of Object.entries(controls.parts)) assert.equal(hash(actual.parts.get(name)!), digest, name);
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    // The historical baseline predates explicit default complex-script state.
    // Check those defaults before removing them from this alignment comparison.
    if (node.name === "w:szCs") {assert.equal(attr(node, "w:val"), "24"); return "";}
    if (node.name === "w:rFonts" && node.attributes.length === 1 && attr(node, "w:cs")) {
      assert.equal(attr(node, "w:cs"), "Noto Sans"); return "";
    }
    if (node.name === "w:jc" || node.name === "w:ind" && node.attributes.every(a => ["w:left", "w:firstLine", "w:hanging", "w:right"].includes(a.name))) return "";
    const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if ((node.name === "w:pPr" || node.name === "w:rPr") && !content) return "";
    const attributes = node.attributes.filter(a => {
      if (node.name !== "w:t" || a.name !== "xml:space") return true;
      assert.equal(a.value, "preserve");
      assert.equal(node.text.trim(), node.text);
      assert.ok(!node.text.includes("  "));
      return false;
    });
    return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), controls.contentSHA256, "only paragraph alignment and indents may change; preserve geometry and text properties");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["sync", "file"] as const) for (const sample of cases)
it(`preserves recorded DOCX alignment and pard reset: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.paragraphs, sample.paragraphs);
    unchangedProperties(actual);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const) for (const [name, body, paragraphs] of [
  ["explicit left and pard", String.raw`\qc A\par\ql B\par\qr C\par\pard D`, [{text: "A", alignment: "center"}, {text: "B", alignment: "left"}, {text: "C", alignment: "right"}, {text: "D", alignment: "left"}]],
  ["plain preserves paragraph alignment", String.raw`\qj A\plain B\par C\par\pard D`, [{text: "AB", alignment: "both"}, {text: "C", alignment: "both"}, {text: "D", alignment: "left"}]],
  ["group restoration", String.raw`\qc A{\qr B\par}C\par\pard D`, [{text: "AB", alignment: "right"}, {text: "C", alignment: "center"}, {text: "D", alignment: "left"}]],
  ["last paragraph control", String.raw`\ql A\qc B\qr\par\pard C`, [{text: "AB", alignment: "right"}, {text: "C", alignment: "left"}]],
  ["Unicode and empty paragraphs", String.raw`\qc\par\par <&\u233?\par\pard \u-10179?\u-8704?`, [{text: "", alignment: "center"}, {text: "", alignment: "center"}, {text: "<&é", alignment: "center"}, {text: "😀", alignment: "left"}]]
] as const)
it(`preserves ${name} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ${body}}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).paragraphs, paragraphs);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const)
it(`exposes paragraph alignment through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "align-justify")!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.paragraphs, sample.paragraphs); unchangedProperties(actual);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`keeps authored character properties inside aligned paragraphs (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red0\green0\blue0;\red204\green0\blue0;}\qc\fs23\cf1 A{\f1\b\i\fs37\cf2 B{\cf0 C}}D\par\pard\plain\f0\fs22 E}`);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.paragraphs, [{text: "ABCD", alignment: "center"}, {text: "E", alignment: "left"}]);
    const characters = [...elements(actual.root)].filter(node => node.name === "w:r").flatMap(run => {
      const properties = run.children.find(node => node.name === "w:rPr");
      const value = (name: string, key = "w:val") => {const node = properties?.children.find(node => node.name === name); return node ? attr(node, key) : undefined;};
      const text = run.children.filter(node => node.name === "w:t").map(node => node.text).join("");
      return [...text].map(character => [character, value("w:rFonts", "w:ascii") ?? "Calibri", Number(value("w:sz") ?? 22) / 2, value("w:color") ?? "auto", properties?.children.some(node => node.name === "w:b") ?? false, properties?.children.some(node => node.name === "w:i") ?? false]);
    });
    assert.deepEqual(characters, [["A", "Calibri", 11.5, "000000", false, false], ["B", "Arial", 18.5, "cc0000", true, true], ["C", "Arial", 18.5, "auto", true, true], ["D", "Calibri", 11.5, "000000", false, false], ["E", "Calibri", 11, "auto", false, false]]);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds aligned DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "align-center")!.rtf), original = input.slice(), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:jc w:val="center"/>')) {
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
    assert.deepEqual(actual.paragraphs, cases.find(sample => sample.name === "align-center")!.paragraphs);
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
