import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-odt-keep-lines-cases.json" with {type: "json"};
import {rtfOdtFonts} from "./rtf-odt-fonts.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)], styles = new Map(nodes.filter(n => n.name === "style:style" && attr(n, "style:family") === "paragraph").map(n => [attr(n, "style:name"), n]));
  const properties = (node: XmlElement) => styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  const paragraphs = nodes.filter(n => n.name === "text:p");
  const canonical = (node: XmlElement): unknown => {
    if (node.name === "style:style" && styles.has(attr(node, "style:name"))) return undefined;
    const style = properties(node);
    const attributes = node.attributes.filter(a => !style || a.name !== "text:style-name").map(a => [a.name, a.value]);
    attributes.push(...(style?.attributes ?? []).filter(a => a.name !== "fo:keep-together").map(a => [a.name, a.value]));
    return [node.name, attributes.sort(), node.content.flatMap(c => {
      if (c.kind !== "element") return c.kind === "text" ? [c.text] : [];
      if (c.name === "text:section") return c.children.map(canonical);
      const child = canonical(c); return child === undefined ? [] : [child];
    }), style?.children.map(canonical) ?? []];
  };
  return {parts, canonical: canonical(root), paragraphs: paragraphs.map(text),
    keeps: paragraphs.map(p => properties(p) && attr(properties(p)!, "fo:keep-together") === "always" || false),
    sections: nodes.filter(n => n.name === "text:section").length,
    breaks: nodes.filter(n => attr(n, "fo:break-before") === "page" || attr(n, "fo:break-after") === "page").length};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// Paragraph ownership and source hashes recorded from LibreOffice WASM 2.7.2.
// The recorded reread diagnostics require ordinary paragraph flow as well as keep-together.
for (const sample of recorded.cases) it(`preserves recorded ODT keep-lines and reset: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.deepEqual(actual.keeps, sample.keepLines);
  if (sample.keepLines.some(Boolean)) assert.equal(actual.sections, 0, "generated paragraph wrappers must not interrupt ordinary flow");
  assert.equal(actual.breaks, 0, "keep-together must not become an unconditional page break");
  assert.deepEqual(files.get("/input.rtf"), original);
  const control = new Map([["/input.rtf", encode(recorded.cases.find(c => c.name === sample.name.replace("-on-", "-off-").replace("-reset-", "-off-"))!.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], control)).exitCode, 0);
  const baseline = inspect(control.get("/input.odt")!);
  assert.deepEqual(actual.canonical, baseline.canonical, "only keep-together changes");
  assert.deepEqual([...actual.parts.keys()], [...baseline.parts.keys()]);
  for (const [name, bytes] of actual.parts) if (name !== "content.xml") assert.deepEqual(bytes, baseline.parts.get(name), name);
});

for (const route of ["command", "file"] as const) it(`preserves ODT keep-lines through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "keep-lines-on-tight")!, input = encode(sample.rtf);
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.deepEqual(actual.keeps, sample.keepLines);
    assert.deepEqual(actual.paragraphs, sample.paragraphs);
    assert.equal(actual.sections, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.rtf", "output"]);
  } finally {await fs.destroy();}
});

it("keeps synchronous ODT rejection atomic with keep-lines", () => {
  const input = encode(recorded.cases.find(c => c.name === "keep-lines-on-tight")!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"));
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

it("restores grouped keep-lines, retains character resets and isolates later inputs", async () => {
  const rtf = String.raw`{\rtf1\keep A\plain B\par{\pard C\par}D\par\pard E\par\keep0 F\par\pard LAST.}`;
  const files = new Map([["/input.rtf", encode(rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, ["AB", "C", "D", "E", "F", "LAST."]);
  assert.deepEqual(actual.keeps, [true, false, true, false, true, false]);
  files.set("/input.rtf", encode(String.raw`{\rtf1 Ordinary}`));
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.odt")!).keeps, [false]);
});

it("preserves authored sections while removing generated paragraph wrappers", async () => {
  const output = await rtfOdtFonts(encode('<html><body><div id="authored"><p>Section paragraph</p></div><p data-rtf-keep-lines="true">Kept paragraph</p><p data-rtf-keep-lines="false">Reset paragraph</p></body></html>'), new AbortController().signal, [{kind: "paragraph", keepLines: true}]);
  const actual = inspect(output);
  assert.equal(actual.sections, 1);
  assert.deepEqual(actual.paragraphs, ["Section paragraph", "Kept paragraph", "Reset paragraph"]);
  assert.deepEqual(actual.keeps, [false, true, false]);
});

for (const mode of ["input limit", "output limit", "cancellation", "output open"] as const) it(`keeps ODT keep-lines conversion bounded and atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.cases.find(c => c.name === "keep-lines-on-tight")!.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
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
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: tracked, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks}), error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
