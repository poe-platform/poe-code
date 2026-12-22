import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-subscript.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const characters = (node: XmlElement, position = "0% 100%", size = "12pt"): {text: string; position: string; size: string}[] => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties");
    if (properties) {position = attr(properties, "style:text-position") ?? position; size = attr(properties, "fo:font-size") ?? size;}
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => ({text: " ", position, size}));
    return node.content.flatMap(c => c.kind === "element" ? characters(c, position, size) : c.kind === "text" ? [...c.text].map(text => ({text, position, size})) : []);
  };
  return {parts, paragraphs: nodes.filter(n => n.name === "text:p").map(n => characters(n))};
}
const expected = (paragraphs: typeof recorded.cases[number]["paragraphs"]) => paragraphs.map(p => p.flatMap(run => [...run.text].map(text => ({...run, text}))));
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

// These five compact cases come from recorded WASM exports, including nested
// NOSUPERSUB, restored outer SUB and the following plain paragraph.
for (const sample of recorded.cases) it(`preserves recorded ODT subscript and authored font size: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, expected(sample.paragraphs));
  const control = new Map([["/input.rtf", encode(recorded.cases[0]!.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], control)).exitCode, 0);
  const baseline = inspect(control.get("/input.odt")!);
  assert.deepEqual([...actual.parts.keys()], [...baseline.parts.keys()]);
  for (const [name, bytes] of actual.parts) if (name !== "content.xml") assert.deepEqual(bytes, baseline.parts.get(name), name);
  assert.deepEqual(files.get("/input.rtf"), original);
});

for (const route of ["command", "file"] as const) it(`preserves nested ODT subscript through ${route}`, async t => {
  const sample = recorded.cases.find(c => c.name === "subscript-mixed-off")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt")).paragraphs, expected(sample.paragraphs));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
});

it("keeps small baseline text distinct from subscript across explicit resets", async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 BEFORE {\fs12 SMALL} {\sub DOWN}\sub STILL\nosupersub BASE\sub LOW\plain\f0\fs24 RESET\par SECOND.}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!).paragraphs, expected([
    [{text: "BEFORE ", size: "12pt", position: "0% 100%"}, {text: "SMALL", size: "6pt", position: "0% 100%"},
      {text: " ", size: "12pt", position: "0% 100%"}, {text: "DOWNSTILL", size: "12pt", position: "sub 58%"},
      {text: "BASE", size: "12pt", position: "0% 100%"}, {text: "LOW", size: "12pt", position: "sub 58%"},
      {text: "RESET", size: "12pt", position: "0% 100%"}], [{text: "SECOND.", size: "12pt", position: "0% 100%"}]
  ]));
});

for (const mode of ["input limit", "output limit", "cancel", "output open"] as const)
it(`keeps subscript ODT output atomic and releases handles on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === "subscript-mixed-off")!.rtf), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
  await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks}),
  error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
  assert.equal(handles.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
});

it("keeps synchronous ODT rejection atomic with subscript", () => {
  const input = encode(recorded.cases.find(c => c.name === "subscript-mixed-off")!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files).exitCode, 1);
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});
