import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-highlight-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// sw/source/writerfilter/rtftok/rtfdispatchvalue.cxx HIGHLIGHT (0 = automatic).
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const characters = (node: XmlElement, highlight: string | null = null): [string, string | null][] => {
    const style = styles.get(attr(node, "text:style-name"));
    const properties = style?.children.find(node => node.name === "style:text-properties");
    const background = properties && attr(properties, "fo:background-color");
    if (background) highlight = background === "transparent" ? null : background.toLowerCase();
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => [" ", highlight]);
    return node.content.flatMap(part => part.kind === "element" ? characters(part, highlight) : part.kind === "text" ? [...part.text].map(char => [char, highlight] as [string, string | null]) : []);
  };
  return nodes.filter(node => node.name === "text:p").map(node => characters(node));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of cases) it(`preserves recorded RTF ODT ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/source.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const paragraphs = inspect(files.get("/source.odt")!);
  assert.deepEqual(paragraphs.map(p => p.map(([char]) => char).join("")), ["BEFORE SAMPLE AFTER.", "SECOND."]);
  assert.deepEqual(paragraphs.flat(), sample.runs.flatMap(({text, highlight}) => [...text].map(char => [char, highlight])));
  assert.deepEqual(files.get("/source.rtf"), original);
});

for (const route of ["command", "file"] as const) it(`preserves nested highlight and resets through the ${route} API`, async () => {
  const sample = cases.find(sample => sample.name === "highlight-mixed-off")!, input = encode(sample.rtf), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt")).flat(), sample.runs.flatMap(({text, highlight}) => [...text].map(char => [char, highlight])));
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
  } finally {await fs.destroy();}
});

it("retains nested colors and UTF-8 across storage pages without leaking highlight", async () => {
  const prefix = "a".repeat(4095);
  const input = encode(String.raw`{\rtf1{\fonttbl{\f0 Times New Roman;}}{\colortbl;\red255\green255\blue0;\red0\green255\blue255;\red0\green0\blue0;\red18\green52\blue86;}${prefix}{\highlight1\b \u233?<&\u-10179?\u-8704?{\highlight2 Cyan}{\highlight3 Black}{\highlight4 Custom}Yellow\highlight0 Reset\highlight1 Again\plain Plain}After\par SECOND.}`);
  const files = new Map([["/source.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const paragraphs = inspect(files.get("/source.odt")!);
  assert.deepEqual(paragraphs.map(p => p.map(([char]) => char).join("")), [prefix + "é<&😀CyanBlackCustomYellowResetAgainPlainAfter", "SECOND."]);
  for (const [color, text] of [["#ffff00", "é<&😀YellowAgain"], ["#00ffff", "Cyan"], ["#000000", "Black"], ["#123456", "Custom"]])
    assert.equal(paragraphs.flat().filter(([, highlight]) => highlight === color).map(([char]) => char).join(""), text);
  assert.deepEqual(files.get("/source.rtf"), input);
});

it("changes only document content when highlighting is applied", async () => {
  let baseline: Map<string, Uint8Array> | undefined;
  for (const sample of cases) {
    const files = new Map([["/source.rtf", encode(sample.rtf)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(files.get("/source.odt")!);
    if (!baseline) baseline = parts;
    else {
      assert.deepEqual([...parts.keys()], [...baseline.keys()]);
      for (const [name, bytes] of baseline) if (name !== "content.xml") assert.deepEqual(parts.get(name), bytes, `${sample.name}: ${name}`);
    }
  }
});

for (const mode of ["success", "input limit", "output limit", "cancellation", "output open"] as const) it(`keeps highlighted ODT IO bounded and atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === "highlight-mixed-on")!, input = encode(sample.rtf), saved = encode("previous ODT");
  const handles = new Set<unknown>();
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancellation") controller.abort(failure);
      }
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") assert.equal((await pending).exitCode, 0);
    else await assert.rejects(pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    const output = await readFuseFile(fs, "/source.odt");
    if (mode === "success") assert.deepEqual(inspect(output).flat(), sample.runs.flatMap(({text, highlight}) => [...text].map(char => [char, highlight])));
    else assert.deepEqual(output, saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("rejects synchronous ODT conversion without modifying input or output", () => {
  const input = encode(cases.find(sample => sample.name === "highlight-on")!.rtf), saved = encode("previous ODT");
  const files = new Map([["/source.rtf", input], ["/source.odt", saved]]);
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/source.rtf"], files).exitCode, 1);
  assert.deepEqual([...files], [["/source.rtf", input], ["/source.odt", saved]]);
});
